'use strict';

// =========================================================
// 1. IndexedDB úložiště (mapa, závod, aktivní běh i fotky)
// =========================================================
const DB = {
  dbPromise: null,
  open() {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open('orientak_offline_db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbPromise;
  },
  async get(key) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  },
  async set(key, value) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
  async del(key) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
};

// =========================================================
// 2. Pomocné funkce (Web Mercator, GPS, komprese, formát)
// =========================================================
const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function latToMercY(lat) {
  const rad = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function mercYToLat(y) {
  return ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;
}

function gpsToFrac(lat, lon, bounds) {
  const [nwLat, nwLon] = bounds.nw;
  const [seLat, seLon] = bounds.se;
  const fx = (lon - nwLon) / (seLon - nwLon);
  const yNW = latToMercY(nwLat);
  const ySE = latToMercY(seLat);
  const fy = (yNW - latToMercY(lat)) / (yNW - ySE);
  return { fx, fy };
}

function fracToGps(fx, fy, bounds) {
  const [nwLat, nwLon] = bounds.nw;
  const [seLat, seLon] = bounds.se;
  const lon = nwLon + fx * (seLon - nwLon);
  const yNW = latToMercY(nwLat);
  const ySE = latToMercY(seLat);
  const lat = mercYToLat(yNW - fy * (yNW - ySE));
  return { lat, lon };
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseCoords(raw) {
  if (!raw) return null;
  const text = raw.trim();

  // Formát DMS: 49°32'14.0"N, 15°21'33.1"E
  const dmsRe = /(\d+)\s*°\s*(\d+)\s*['′]\s*(\d+(?:[.,]\d+)?)\s*["″]?\s*([NS])[\s,;]+(\d+)\s*°\s*(\d+)\s*['′]\s*(\d+(?:[.,]\d+)?)\s*["″]?\s*([EW])/i;
  let m = text.match(dmsRe);
  if (m) {
    let lat = Number(m[1]) + Number(m[2]) / 60 + Number(m[3].replace(',', '.')) / 3600;
    let lon = Number(m[5]) + Number(m[6]) / 60 + Number(m[7].replace(',', '.')) / 3600;
    if (m[4].toUpperCase() === 'S') lat = -lat;
    if (m[8].toUpperCase() === 'W') lon = -lon;
    return isValidLatLon(lat, lon) ? [lat, lon] : null;
  }

  // Formát z Mapy.com: 49.5372156N, 15.3592044E
  const hemiRe = /(-?\d+(?:[.,]\d+)?)\s*([NS])[\s,;]+(-?\d+(?:[.,]\d+)?)\s*([EW])/i;
  m = text.match(hemiRe);
  if (m) {
    let lat = Number(m[1].replace(',', '.'));
    let lon = Number(m[3].replace(',', '.'));
    if (m[2].toUpperCase() === 'S') lat = -Math.abs(lat);
    if (m[4].toUpperCase() === 'W') lon = -Math.abs(lon);
    return isValidLatLon(lat, lon) ? [lat, lon] : null;
  }

  // Desetinný formát: 49.537215, 15.359204 nebo 49,5372; 15,3592
  m = text.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) {
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    return isValidLatLon(lat, lon) ? [lat, lon] : null;
  }

  m = text.match(/^\s*(-?\d+(?:[.,]\d+)?)\s*(?:;|\s+)\s*(-?\d+(?:[.,]\d+)?)\s*$/);
  if (m) {
    const lat = Number(m[1].replace(',', '.'));
    const lon = Number(m[2].replace(',', '.'));
    return isValidLatLon(lat, lon) ? [lat, lon] : null;
  }

  return null;
}

function isValidLatLon(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -85 && lat <= 85 && lon >= -180 && lon <= 180;
}

function isValidBounds(bounds) {
  if (!bounds || !Array.isArray(bounds.nw) || !Array.isArray(bounds.se)) return false;
  const [nwLat, nwLon] = bounds.nw;
  const [seLat, seLon] = bounds.se;
  return isValidLatLon(nwLat, nwLon) && isValidLatLon(seLat, seLon) && nwLat > seLat && seLon > nwLon;
}

function calibrateFromTwoPoints(pA, pB) {
  const dfx = pB.fx - pA.fx;
  const dfy = pB.fy - pA.fy;
  if (Math.abs(dfx) < 0.05 || Math.abs(dfy) < 0.05) {
    return { error: 'Body A a B musí být od sebe dál šikmo (vodorovně i svisle).' };
  }
  const lonSpan = (pB.lon - pA.lon) / dfx;
  const yA = latToMercY(pA.lat);
  const yB = latToMercY(pB.lat);
  const ySpan = (yA - yB) / dfy;
  if (lonSpan <= 0 || ySpan <= 0) {
    return { error: 'Souřadnice neodpovídají poloze bodů na mapě (sever musí být nahoře, východ vpravo).' };
  }
  const nwLon = pA.lon - pA.fx * lonSpan;
  const seLon = nwLon + lonSpan;
  const yNW = yA + pA.fy * ySpan;
  const ySE = yNW - ySpan;
  const nwLat = mercYToLat(yNW);
  const seLat = mercYToLat(ySE);
  const bounds = { nw: [round6(nwLat), round6(nwLon)], se: [round6(seLat), round6(seLon)] };
  return isValidBounds(bounds) ? { bounds } : { error: 'Vypočtené rohy jsou mimo platný rozsah GPS.' };
}

function round6(n) { return Math.round(n * 1e6) / 1e6; }

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (v) => String(v).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

async function compressImage(fileOrBlob, maxSide = 1024, quality = 0.7) {
  let width, height, drawSource, cleanup = () => {};
  try {
    if (!window.createImageBitmap) throw new Error('no-bitmap');
    const bmp = await createImageBitmap(fileOrBlob);
    width = bmp.width;
    height = bmp.height;
    drawSource = bmp;
    cleanup = () => bmp.close && bmp.close();
  } catch {
    const url = URL.createObjectURL(fileOrBlob);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    width = img.naturalWidth;
    height = img.naturalHeight;
    drawSource = img;
    cleanup = () => URL.revokeObjectURL(url);
  }
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(drawSource, 0, 0, canvas.width, canvas.height);
  cleanup();
  return canvas.toDataURL('image/jpeg', quality);
}

function downloadFile(filename, content, mime) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function slugify(str) {
  return String(str || 'zavod')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'zavod';
}

let toastTimer = null;
function showToast(msg, ms = 3200) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function setBusy(text) {
  if (!text) {
    $('busy-overlay').classList.add('hidden');
    return;
  }
  $('busy-text').textContent = text;
  $('busy-overlay').classList.remove('hidden');
}

function getFreshGps(timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve({ error: 'Prohlížeč nepodporuje GPS' });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        timestamp: pos.timestamp
      }),
      (err) => resolve({ error: err.message || 'GPS signál nedostupný' }),
      { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs }
    );
  });
}

// =========================================================
// 3. Interaktivní offline mapa (pan, kolečko, pinch-to-zoom)
// =========================================================
class MapViewer {
  constructor(stageEl, viewportEl, imgEl, markersLayerEl, onClick) {
    this.stage = stageEl;
    this.viewport = viewportEl;
    this.img = imgEl;
    this.layer = markersLayerEl;
    this.onClick = onClick;
    this.tx = 0;
    this.ty = 0;
    this.scale = 1;
    this.minScale = 0.08;
    this.maxScale = 8;
    this.pointers = new Map();
    this.lastPinch = null;
    this.downStart = null;
    this.moved = false;
    this.bind();
  }

  setImage(src, onReady) {
    this.img.onload = () => {
      this.img.style.width = `${this.img.naturalWidth}px`;
      this.img.style.height = `${this.img.naturalHeight}px`;
      this.fit();
      if (onReady) onReady();
    };
    this.img.src = src;
  }

  apply() {
    this.viewport.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
    this.viewport.style.setProperty('--inv-scale', String(1 / this.scale));
  }

  fit() {
    const natW = this.img.naturalWidth;
    const natH = this.img.naturalHeight;
    if (!natW || !natH) return;
    const sw = this.stage.clientWidth || 320;
    const sh = this.stage.clientHeight || 320;
    const s = Math.min(sw / natW, sh / natH);
    this.minScale = Math.max(0.04, s * 0.5);
    this.scale = Math.max(this.minScale, Math.min(4, s));
    this.tx = (sw - natW * this.scale) / 2;
    this.ty = (sh - natH * this.scale) / 2;
    this.apply();
  }

  zoomAt(clientX, clientY, newScale) {
    const clamped = Math.max(this.minScale, Math.min(this.maxScale, newScale));
    const rect = this.stage.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const wx = (sx - this.tx) / this.scale;
    const wy = (sy - this.ty) / this.scale;
    this.scale = clamped;
    this.tx = sx - wx * clamped;
    this.ty = sy - wy * clamped;
    this.apply();
  }

  zoomCenter(factor) {
    const rect = this.stage.getBoundingClientRect();
    this.zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, this.scale * factor);
  }

  centerOnFrac(fx, fy, targetScale) {
    const natW = this.img.naturalWidth;
    const natH = this.img.naturalHeight;
    if (!natW || !natH) return;
    const sw = this.stage.clientWidth;
    const sh = this.stage.clientHeight;
    if (targetScale) this.scale = Math.max(this.minScale, Math.min(this.maxScale, targetScale));
    this.tx = sw / 2 - fx * natW * this.scale;
    this.ty = sh / 2 - fy * natH * this.scale;
    this.apply();
  }

  bind() {
    this.stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      this.zoomAt(e.clientX, e.clientY, this.scale * factor);
    }, { passive: false });

    this.stage.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      this.stage.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 1) {
        this.downStart = { x: e.clientX, y: e.clientY };
        this.moved = false;
        this.lastPinch = null;
      } else if (this.pointers.size === 2) {
        this.moved = true;
        this.lastPinch = this.getPinchState();
      }
    });

    this.stage.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      const prev = this.pointers.get(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.pointers.size === 1) {
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        if (this.downStart && Math.hypot(e.clientX - this.downStart.x, e.clientY - this.downStart.y) > 6) {
          this.moved = true;
        }
        this.tx += dx;
        this.ty += dy;
        this.apply();
      } else if (this.pointers.size === 2) {
        const cur = this.getPinchState();
        if (this.lastPinch && this.lastPinch.dist > 10) {
          this.tx += cur.mx - this.lastPinch.mx;
          this.ty += cur.my - this.lastPinch.my;
          this.zoomAt(cur.mx, cur.my, this.scale * (cur.dist / this.lastPinch.dist));
        }
        this.lastPinch = cur;
      }
    });

    const onUp = (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      const wasSingle = this.pointers.size === 1;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.lastPinch = null;

      if (wasSingle && !this.moved && this.onClick && this.img.naturalWidth) {
        const rect = this.img.getBoundingClientRect();
        const fx = (e.clientX - rect.left) / rect.width;
        const fy = (e.clientY - rect.top) / rect.height;
        if (fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1) {
          this.onClick(fx, fy);
        }
      }
    };

    this.stage.addEventListener('pointerup', onUp);
    this.stage.addEventListener('pointercancel', onUp);
  }

  getPinchState() {
    const [a, b] = Array.from(this.pointers.values());
    return {
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2,
      dist: Math.hypot(b.x - a.x, b.y - a.y)
    };
  }
}

// =========================================================
// 4. Stav aplikace a přepínání pohledů
// =========================================================
let currentRace = null;
let currentMapDataUrl = null;
let activeRun = null;
let pendingControlId = null;
let timerInterval = null;
let gpsWatchId = null;
let lastGps = null;
let wakeLock = null;
let deferredInstallPrompt = null;

const editorState = {
  title: 'Nový orientační běh',
  code: 'TRAT-1',
  mode: 'ordered',
  defaultRadiusMeters: 30,
  showPlayerGps: true,
  mapFile: 'mapa.jpg',
  mapDataUrl: null,
  bounds: null,
  controls: [],
  tool: 'calA',
  calA: null, // { fx, fy }
  calB: null  // { fx, fy }
};

let raceMap = null;
let editorMap = null;

function showView(viewId) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(viewId).classList.add('active');
  if (viewId !== 'view-race') {
    stopRaceSensors();
  }
  if (viewId === 'view-race') {
    requestAnimationFrame(() => raceMap.fit());
  }
  if (viewId === 'view-editor') {
    requestAnimationFrame(() => editorMap.fit());
  }
}

// =========================================================
// 5. Inicializace a načtení závodu z GitHub Pages / IDB
// =========================================================
async function init() {
  raceMap = new MapViewer($('race-map-stage'), $('race-map-viewport'), $('race-map-img'), $('race-markers-layer'), null);
  editorMap = new MapViewer($('ed-map-stage'), $('ed-map-viewport'), $('ed-map-img'), $('ed-markers-layer'), onEditorMapClick);

  bindEvents();
  registerServiceWorker();

  // Načtení lokálně uloženého stavu
  const [savedNick, savedRace, savedMap, savedRun] = await Promise.all([
    DB.get('nickname'),
    DB.get('raceConfig'),
    DB.get('mapDataUrl'),
    DB.get('activeRun')
  ]);
  if (savedNick) $('nickname').value = savedNick;
  if (savedRace) currentRace = savedRace;
  if (savedMap) currentMapDataUrl = savedMap;
  if (savedRun) activeRun = savedRun;

  renderHome();

  // Pokud jsme online, zkus potichu načíst ./race.json z GitHub Pages
  if (navigator.onLine) {
    await fetchHostedRace(false);
  }
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

async function fetchHostedRace(manual) {
  try {
    const res = await fetch('./race.json', { cache: 'no-store' });
    if (!res.ok) {
      if (manual) showToast('Soubor race.json zatím na webu není.');
      return;
    }
    const cfg = await res.json();
    if (!isValidBounds(cfg.bounds) || !Array.isArray(cfg.controls)) {
      if (manual) showToast('Soubor race.json má neplatný formát.');
      return;
    }
    const sameVersion =
      currentRace &&
      currentRace.code === cfg.code &&
      currentRace.updatedAt &&
      currentRace.updatedAt === cfg.updatedAt &&
      currentMapDataUrl;

    if (!sameVersion || manual) {
      setBusy('Stahuji mapu závodu do mobilu…');
      let mapUrlData = cfg.mapDataUrl || null;
      if (!mapUrlData && cfg.mapFile) {
        const q = cfg.updatedAt ? `?v=${encodeURIComponent(cfg.updatedAt)}` : '';
        const imgRes = await fetch(`./${cfg.mapFile}${q}`);
        if (!imgRes.ok) throw new Error(`Nepodařilo se stáhnout mapu (${cfg.mapFile}).`);
        const blob = await imgRes.blob();
        mapUrlData = await blobToDataUrl(blob);
      }
      if (!mapUrlData) throw new Error('V race.json chybí odkaz na obrázek mapy.');

      const cleanCfg = { ...cfg };
      delete cleanCfg.mapDataUrl;
      currentRace = cleanCfg;
      currentMapDataUrl = mapUrlData;
      await DB.set('raceConfig', currentRace);
      await DB.set('mapDataUrl', currentMapDataUrl);
      if (manual) showToast('Závod a mapa jsou uložené offline.');
    }
  } catch (err) {
    if (manual) showToast(err.message || 'Nepodařilo se stáhnout závod.');
  } finally {
    setBusy(null);
    renderHome();
  }
}

function renderHome() {
  const ready = Boolean(currentRace && currentMapDataUrl);
  const badge = $('race-badge');
  if (ready) {
    badge.className = 'badge badge-ok';
    badge.textContent = 'Připraveno offline';
    $('race-title-home').textContent = currentRace.title;
    const modeLbl = currentRace.mode === 'scorelauf' ? 'libovolné pořadí' : 'pevné pořadí';
    $('race-meta-home').textContent = `${currentRace.controls.length} kontrol • ${modeLbl} • tolerance ${currentRace.defaultRadiusMeters} m`;
  } else {
    badge.className = 'badge badge-muted';
    badge.textContent = 'Chybí mapa';
    $('race-title-home').textContent = 'Žádný závod zatím nenačten';
    $('race-meta-home').textContent = 'Nahraj race.json + mapu na GitHub Pages, nebo si vytvoř závod v Editoru trati.';
  }

  const hasNick = $('nickname').value.trim().length > 0;
  $('btn-start').disabled = !(ready && hasNick);

  if (activeRun && !activeRun.finishedAt) {
    $('btn-resume').classList.remove('hidden');
    $('btn-resume').textContent = `Pokračovat (${activeRun.nickname} • ${activeRun.checkins.length}/${activeRun.race.controls.length})`;
  } else {
    $('btn-resume').classList.add('hidden');
  }
}

// =========================================================
// 6. Režim běžce (mapa, GPS, focení, Wake Lock)
// =========================================================
async function startNewRun() {
  const nickname = $('nickname').value.trim();
  if (!nickname) {
    showToast('Zadej nejdřív svoji přezdívku.');
    return;
  }
  if (!currentRace || !currentMapDataUrl) {
    showToast('Nejdřív načti závod s mapou.');
    return;
  }
  if (activeRun && !activeRun.finishedAt) {
    const ok = confirm('Máš rozběhnutý předchozí závod. Chceš ho zahodit a začít znovu?');
    if (!ok) return;
  }
  await DB.set('nickname', nickname);
  activeRun = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    nickname,
    race: JSON.parse(JSON.stringify(currentRace)),
    startedAt: new Date().toISOString(),
    finishedAt: null,
    checkins: []
  };
  await DB.set('activeRun', activeRun);
  openRaceView();
}

function openRaceView() {
  if (!activeRun || !currentMapDataUrl) return;
  showView('view-race');
  raceMap.setImage(currentMapDataUrl, () => {
    renderRaceMarkers();
  });
  renderRaceControls();
  startRaceSensors();
}

function startRaceSensors() {
  stopRaceSensors();
  updateTimer();
  timerInterval = setInterval(updateTimer, 1000);

  if (navigator.geolocation) {
    gpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        lastGps = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracy: pos.coords.accuracy
        };
        const acc = Math.round(pos.coords.accuracy);
        const badge = $('gps-badge');
        badge.textContent = activeRun?.race?.showPlayerGps ? `GPS ±${acc} m` : 'GPS OK';
        badge.className = `badge ${acc <= 30 ? 'badge-ok' : 'badge-warn'}`;
        renderRaceMarkers();
      },
      () => {
        $('gps-badge').textContent = 'Bez GPS';
        $('gps-badge').className = 'badge badge-warn';
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );
  } else {
    $('gps-badge').textContent = 'GPS chybí';
  }
}

function stopRaceSensors() {
  if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
  if (gpsWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(gpsWatchId);
    gpsWatchId = null;
  }
  releaseWakeLock();
}

async function toggleWakeLock() {
  if (!('wakeLock' in navigator)) {
    showToast('Tento prohlížeč nepodporuje trvalé rozsvícení.');
    return;
  }
  if (wakeLock) {
    await releaseWakeLock();
    showToast('Displej se může zhasínat.');
  } else {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      $('btn-wakelock').classList.add('active');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
        $('btn-wakelock').classList.remove('active');
      });
      showToast('Displej zůstane zapnutý.');
    } catch {
      showToast('Nepodařilo se zapnout udržení displeje.');
    }
  }
}

async function releaseWakeLock() {
  if (wakeLock) {
    try { await wakeLock.release(); } catch {}
    wakeLock = null;
  }
  $('btn-wakelock').classList.remove('active');
}

function updateTimer() {
  if (!activeRun) return;
  const elapsed = (Date.now() - new Date(activeRun.startedAt).getTime()) / 1000;
  $('race-timer').textContent = formatDuration(elapsed);
}

function getNextOrderedControlId() {
  const doneIds = new Set(activeRun.checkins.map((c) => c.controlId));
  const next = activeRun.race.controls.find((c) => !doneIds.has(c.id));
  return next ? next.id : null;
}

function renderRaceMarkers() {
  if (!activeRun) return;
  const layer = $('race-markers-layer');
  layer.innerHTML = '';
  const { bounds, controls, mode, showPlayerGps } = activeRun.race;
  const doneMap = new Map(activeRun.checkins.map((c) => [c.controlId, c]));
  const nextId = mode === 'ordered' ? getNextOrderedControlId() : null;

  controls.forEach((ctrl, idx) => {
    const { fx, fy } = gpsToFrac(ctrl.lat, ctrl.lon, bounds);
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'map-marker';
    el.textContent = String(idx + 1);
    el.style.left = `${fx * 100}%`;
    el.style.top = `${fy * 100}%`;
    const check = doneMap.get(ctrl.id);
    if (check) {
      el.classList.add(check.status === 'ok' ? 'done-ok' : 'done-flag');
    } else if (ctrl.id === nextId) {
      el.classList.add('next');
    }
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      raceMap.centerOnFrac(fx, fy);
      showToast(`${ctrl.code || 'K' + (idx + 1)}: ${ctrl.name || ''}${ctrl.hint ? ' — ' + ctrl.hint : ''}`);
    });
    layer.appendChild(el);
  });

  if (showPlayerGps && lastGps) {
    const { fx, fy } = gpsToFrac(lastGps.lat, lastGps.lon, bounds);
    if (fx >= -0.2 && fx <= 1.2 && fy >= -0.2 && fy <= 1.2) {
      const dot = document.createElement('div');
      dot.className = 'player-dot';
      dot.style.left = `${fx * 100}%`;
      dot.style.top = `${fy * 100}%`;
      layer.appendChild(dot);
    }
  }
}

function renderRaceControls() {
  if (!activeRun) return;
  const { controls, mode } = activeRun.race;
  const doneMap = new Map(activeRun.checkins.map((c) => [c.controlId, c]));
  const nextId = mode === 'ordered' ? getNextOrderedControlId() : null;

  $('race-progress').textContent = `${doneMap.size}/${controls.length}`;

  const list = $('controls-list');
  list.innerHTML = '';

  controls.forEach((ctrl, idx) => {
    const check = doneMap.get(ctrl.id);
    const isNext = mode === 'ordered' && ctrl.id === nextId;
    const locked = mode === 'ordered' && !check && !isNext;

    const item = document.createElement('div');
    item.className = 'control-item';
    if (check) item.classList.add(check.status === 'ok' ? 'is-ok' : 'is-flag');
    else if (isNext) item.classList.add('is-next');

    const info = document.createElement('div');
    info.className = 'control-info';
    const label = `${idx + 1}. ${ctrl.name || ctrl.code || 'Kontrola'}`;
    info.innerHTML = `
      <div class="control-name">${escapeHtml(label)}</div>
      <div class="control-hint">${escapeHtml(
        check
          ? (check.status === 'ok'
              ? `OK (${check.distanceM ?? '?'} m, ±${check.accuracyM ?? '?'} m)`
              : `⚠️ ${check.reason}`)
          : (ctrl.hint || 'Vyfoť fyzickou značku u kontroly')
      )}</div>
    `;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn btn-sm ${check ? 'btn-outline' : 'btn-primary'}`;
    btn.textContent = check ? 'Přefotit' : (locked ? 'Po pořadí' : 'Vyfotit');
    btn.disabled = locked;
    btn.addEventListener('click', () => {
      pendingControlId = ctrl.id;
      $('camera-input').click();
    });

    item.append(info, btn);
    list.appendChild(item);
  });
}

async function handlePhotoCaptured(file) {
  if (!file || !activeRun || pendingControlId === null) return;
  const ctrlId = pendingControlId;
  pendingControlId = null;
  const ctrl = activeRun.race.controls.find((c) => c.id === ctrlId);
  if (!ctrl) return;

  setBusy('Komprimuji fotku a ověřuji GPS polohu…');
  try {
    const [photoDataUrl, gps] = await Promise.all([
      compressImage(file, 1024, 0.7),
      getFreshGps(15000)
    ]);

    const radius = Number(activeRun.race.defaultRadiusMeters) || 30;
    const maxGoodAcc = Math.max(40, radius * 1.5);
    let status = 'flagged';
    let distanceM = null;
    let accuracyM = null;
    let reason = '';

    if (gps.error) {
      reason = `Bez GPS (${gps.error})`;
    } else {
      distanceM = Math.round(haversineMeters(gps.lat, gps.lon, ctrl.lat, ctrl.lon));
      accuracyM = Math.round(gps.accuracy);
      if (distanceM <= radius && accuracyM <= maxGoodAcc) {
        status = 'ok';
        reason = 'V limitu';
      } else if (distanceM > radius) {
        reason = `Vzdálenost ${distanceM} m (limit ${radius} m, ±${accuracyM} m)`;
      } else {
        reason = `Slabá přesnost GPS (±${accuracyM} m)`;
      }
    }

    const entry = {
      controlId: ctrl.id,
      controlCode: ctrl.code || `K${ctrl.id}`,
      controlName: ctrl.name || '',
      capturedAt: new Date().toISOString(),
      lat: gps.error ? null : round6(gps.lat),
      lon: gps.error ? null : round6(gps.lon),
      accuracyM,
      distanceM,
      status,
      reason,
      photoDataUrl
    };

    const existingIdx = activeRun.checkins.findIndex((c) => c.controlId === ctrl.id);
    if (existingIdx >= 0) activeRun.checkins[existingIdx] = entry;
    else activeRun.checkins.push(entry);

    await DB.set('activeRun', activeRun);
    renderRaceControls();
    renderRaceMarkers();
    showToast(status === 'ok' ? `Kontrola uložena (OK, ${distanceM} m)` : `Uloženo k ověření: ${reason}`, 4000);
  } catch (err) {
    showToast(`Chyba při ukládání fotky: ${err.message}`);
  } finally {
    setBusy(null);
  }
}

async function finishRun() {
  if (!activeRun) return;
  const total = activeRun.race.controls.length;
  const found = activeRun.checkins.length;
  if (found < total) {
    const ok = confirm(`Máš ${found} z ${total} kontrol. Opravdu chceš závod ukončit?`);
    if (!ok) return;
  }
  activeRun.finishedAt = new Date().toISOString();
  await DB.set('activeRun', activeRun);
  renderFinishView();
  showView('view-finish');
}

// =========================================================
// 7. Výsledková obrazovka a sdílení bez serveru
// =========================================================
function getSortedCheckins() {
  return [...activeRun.checkins].sort((a, b) => new Date(a.capturedAt) - new Date(b.capturedAt));
}

function getRunDurationSec() {
  return Math.max(0, (new Date(activeRun.finishedAt).getTime() - new Date(activeRun.startedAt).getTime()) / 1000);
}

function renderFinishView() {
  if (!activeRun) return;
  const checkins = getSortedCheckins();
  const okCount = checkins.filter((c) => c.status === 'ok').length;
  const flagCount = checkins.length - okCount;
  const startMs = new Date(activeRun.startedAt).getTime();

  $('finish-title').textContent = activeRun.race.title;
  $('finish-sub').textContent = `Běžec: ${activeRun.nickname} • ${new Date(activeRun.finishedAt).toLocaleString('cs-CZ')}`;
  $('stat-time').textContent = formatDuration(getRunDurationSec());
  $('stat-found').textContent = `${checkins.length}/${activeRun.race.controls.length}`;
  $('stat-ok').textContent = String(okCount);
  $('stat-flag').textContent = String(flagCount);

  const tbody = $('finish-table-body');
  tbody.innerHTML = '';
  let prevMs = startMs;
  checkins.forEach((c) => {
    const ms = new Date(c.capturedAt).getTime();
    const tr = document.createElement('tr');
    const gpsText = c.distanceM !== null ? `${c.distanceM} m (±${c.accuracyM} m)` : 'Bez GPS';
    tr.innerHTML = `
      <td><strong>${escapeHtml(c.controlCode)}</strong> ${escapeHtml(c.controlName)}</td>
      <td class="mono">${formatDuration((ms - startMs) / 1000)}</td>
      <td class="mono">${formatDuration((ms - prevMs) / 1000)}</td>
      <td>${escapeHtml(gpsText)}</td>
      <td><span class="badge ${c.status === 'ok' ? 'badge-ok' : 'badge-warn'}">${c.status === 'ok' ? 'OK' : 'Ověřit'}</span></td>
    `;
    tbody.appendChild(tr);
    prevMs = ms;
  });

  const gallery = $('finish-gallery');
  gallery.innerHTML = '';
  checkins.forEach((c) => {
    const card = document.createElement('div');
    card.className = 'photo-card';
    card.innerHTML = `
      <img src="${c.photoDataUrl}" alt="${escapeHtml(c.controlCode)}">
      <div class="photo-meta">
        <strong>${escapeHtml(c.controlCode)}</strong>
        <span class="badge ${c.status === 'ok' ? 'badge-ok' : 'badge-warn'}">${c.status === 'ok' ? 'OK' : '⚠️'}</span>
        <div class="muted">${escapeHtml(c.reason)}</div>
      </div>
    `;
    gallery.appendChild(card);
  });
}

function buildTextSummary() {
  const checkins = getSortedCheckins();
  const startMs = new Date(activeRun.startedAt).getTime();
  const lines = [
    `🏃 ${activeRun.race.title}`,
    `Běžec: ${activeRun.nickname}`,
    `Čas: ${formatDuration(getRunDurationSec())}`,
    `Kontroly: ${checkins.length}/${activeRun.race.controls.length}`,
    ''
  ];
  let prevMs = startMs;
  checkins.forEach((c) => {
    const ms = new Date(c.capturedAt).getTime();
    const mark = c.status === 'ok' ? 'OK' : `⚠️ ${c.reason}`;
    lines.push(`${c.controlCode} ${c.controlName}: ${formatDuration((ms - startMs) / 1000)} (+${formatDuration((ms - prevMs) / 1000)}) — ${mark}`);
    prevMs = ms;
  });
  return lines.join('\n');
}

function buildHtmlReport() {
  const checkins = getSortedCheckins();
  const startMs = new Date(activeRun.startedAt).getTime();
  let prevMs = startMs;
  const rows = checkins.map((c) => {
    const ms = new Date(c.capturedAt).getTime();
    const split = formatDuration((ms - prevMs) / 1000);
    prevMs = ms;
    const coords = c.lat !== null ? `${c.lat.toFixed(6)}, ${c.lon.toFixed(6)}` : 'Bez GPS';
    return `<tr>
      <td><strong>${escapeHtml(c.controlCode)}</strong> ${escapeHtml(c.controlName)}</td>
      <td>${formatDuration((ms - startMs) / 1000)}</td>
      <td>+${split}</td>
      <td>${c.distanceM !== null ? `${c.distanceM} m (±${c.accuracyM} m)` : '—'}<br><small>${escapeHtml(coords)}</small></td>
      <td style="color:${c.status === 'ok' ? '#16a34a' : '#d97706'};font-weight:700">${c.status === 'ok' ? 'OK' : 'OVĚŘIT'}<br><small>${escapeHtml(c.reason)}</small></td>
    </tr>`;
  }).join('');

  const cards = checkins.map((c) => `
    <div style="border:1px solid #cbd5e1;border-radius:10px;overflow:hidden;background:#fff">
      <img src="${c.photoDataUrl}" style="width:100%;display:block;max-height:360px;object-fit:cover" alt="${escapeHtml(c.controlCode)}">
      <div style="padding:10px"><strong>${escapeHtml(c.controlCode)} ${escapeHtml(c.controlName)}</strong> — ${escapeHtml(c.status === 'ok' ? 'OK' : '⚠️ ' + c.reason)}</div>
    </div>`).join('');

  return `<!doctype html><html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Výsledek – ${escapeHtml(activeRun.nickname)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:860px;margin:0 auto;padding:18px;background:#f8fafc;color:#0f172a}
table{width:100%;border-collapse:collapse;background:#fff;margin:16px 0}th,td{border:1px solid #e2e8f0;padding:8px;text-align:left;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}</style></head><body>
<h1>${escapeHtml(activeRun.race.title)}</h1>
<p><strong>Běžec:</strong> ${escapeHtml(activeRun.nickname)} | <strong>Celkový čas:</strong> ${formatDuration(getRunDurationSec())} | <strong>Kontroly:</strong> ${checkins.length}/${activeRun.race.controls.length}</p>
<p><small>Dokončeno: ${escapeHtml(new Date(activeRun.finishedAt).toLocaleString('cs-CZ'))}</small></p>
<table><thead><tr><th>Kontrola</th><th>Čas</th><th>Mezičas</th><th>GPS</th><th>Stav</th></tr></thead><tbody>${rows}</tbody></table>
<h2>Fotky z kontrol</h2><div class="grid">${cards}</div></body></html>`;
}

function getReportFilename(ext) {
  return `vysledek-${slugify(activeRun.nickname)}-${slugify(activeRun.race.code)}.${ext}`;
}

async function shareHtmlReport() {
  const html = buildHtmlReport();
  const filename = getReportFilename('html');
  const file = new File([html], filename, { type: 'text/html' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        title: `Výsledek – ${activeRun.nickname}`,
        text: buildTextSummary(),
        files: [file]
      });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  downloadFile(filename, html, 'text/html;charset=utf-8');
  showToast('Report stažen — můžeš ho poslat přes WhatsApp nebo e-mail.');
}

// =========================================================
// 8. Editor trati (kalibrace 2 bodů, kontroly, export)
// =========================================================
function openEditor() {
  showView('view-editor');
  syncEditorInputs();
  renderEditorMapAndList();
}

function loadCurrentIntoEditor() {
  if (!currentRace || !currentMapDataUrl) {
    showToast('Zatím není žádný závod uložený.');
    return;
  }
  editorState.title = currentRace.title;
  editorState.code = currentRace.code;
  editorState.mode = currentRace.mode || 'ordered';
  editorState.defaultRadiusMeters = currentRace.defaultRadiusMeters || 30;
  editorState.showPlayerGps = currentRace.showPlayerGps !== false;
  editorState.mapFile = currentRace.mapFile || 'mapa.jpg';
  editorState.mapDataUrl = currentMapDataUrl;
  editorState.bounds = JSON.parse(JSON.stringify(currentRace.bounds));
  editorState.controls = JSON.parse(JSON.stringify(currentRace.controls));
  editorState.calA = null;
  editorState.calB = null;
  syncEditorInputs();
  editorMap.setImage(editorState.mapDataUrl, () => renderEditorMapAndList());
  showToast('Aktuální závod načten do editoru.');
}

function syncEditorInputs() {
  $('ed-title').value = editorState.title;
  $('ed-code').value = editorState.code;
  $('ed-mode').value = editorState.mode;
  $('ed-radius').value = editorState.defaultRadiusMeters;
  $('ed-map-file').value = editorState.mapFile;
  $('ed-show-gps').checked = editorState.showPlayerGps;

  if (editorState.mapDataUrl) {
    $('ed-map-status').textContent = `Mapa připravena (${editorState.mapFile})`;
    $('ed-map-status').className = 'badge badge-ok';
    if ($('ed-map-img').src !== editorState.mapDataUrl) {
      editorMap.setImage(editorState.mapDataUrl, () => renderEditorMapAndList());
    }
  } else {
    $('ed-map-status').textContent = 'Mapa ještě není nahraná';
    $('ed-map-status').className = 'badge badge-muted';
  }

  if (isValidBounds(editorState.bounds)) {
    $('ed-cal-status').textContent = '✅ Mapa zkalibrována';
    $('ed-cal-status').className = 'badge badge-ok';
    $('ed-nw-lat').value = editorState.bounds.nw[0];
    $('ed-nw-lon').value = editorState.bounds.nw[1];
    $('ed-se-lat').value = editorState.bounds.se[0];
    $('ed-se-lon').value = editorState.bounds.se[1];
  } else {
    $('ed-cal-status').textContent = 'Zatím nezkalibrováno';
    $('ed-cal-status').className = 'badge badge-muted';
  }
}

function setEditorTool(tool) {
  editorState.tool = tool;
  $('btn-mode-cal-a').classList.toggle('active', tool === 'calA');
  $('btn-mode-cal-b').classList.toggle('active', tool === 'calB');
  $('btn-mode-control').classList.toggle('active', tool === 'control');
}

function onEditorMapClick(fx, fy) {
  if (!editorState.mapDataUrl) return;
  if (editorState.tool === 'calA') {
    editorState.calA = { fx, fy };
    $('cal-a-px').textContent = `(x:${Math.round(fx * 100)}%, y:${Math.round(fy * 100)}%)`;
    tryAutoCalibrate();
    renderEditorMapAndList();
    setEditorTool('calB');
  } else if (editorState.tool === 'calB') {
    editorState.calB = { fx, fy };
    $('cal-b-px').textContent = `(x:${Math.round(fx * 100)}%, y:${Math.round(fy * 100)}%)`;
    tryAutoCalibrate();
    renderEditorMapAndList();
  } else if (editorState.tool === 'control') {
    if (!isValidBounds(editorState.bounds)) {
      showToast('Nejdřív zkalibruj 2 body mapy (A a B).');
      return;
    }
    const { lat, lon } = fracToGps(fx, fy, editorState.bounds);
    const nextId = editorState.controls.reduce((m, c) => Math.max(m, c.id), 0) + 1;
    editorState.controls.push({
      id: nextId,
      code: `K${nextId}`,
      name: `Kontrola ${nextId}`,
      hint: '',
      lat: round6(lat),
      lon: round6(lon)
    });
    renderEditorMapAndList();
  }
}

function tryAutoCalibrate(showFeedback = false) {
  const gpsA = parseCoords($('cal-a-gps').value);
  const gpsB = parseCoords($('cal-b-gps').value);
  if (!editorState.calA || !editorState.calB || !gpsA || !gpsB) {
    if (showFeedback) showToast('Vyber oba body na mapě a vlož platné GPS souřadnice.');
    return;
  }
  const res = calibrateFromTwoPoints(
    { fx: editorState.calA.fx, fy: editorState.calA.fy, lat: gpsA[0], lon: gpsA[1] },
    { fx: editorState.calB.fx, fy: editorState.calB.fy, lat: gpsB[0], lon: gpsB[1] }
  );
  if (res.error) {
    if (showFeedback) showToast(res.error, 4500);
    return;
  }
  editorState.bounds = res.bounds;
  syncEditorInputs();
  renderEditorMapAndList();
  if (showFeedback) showToast('Mapa úspěšně zkalibrována! Přepni na "+ Přidat kontrolu".');
  setEditorTool('control');
}

function renderEditorMapAndList() {
  const layer = $('ed-markers-layer');
  layer.innerHTML = '';

  if (editorState.calA) {
    const a = document.createElement('div');
    a.className = 'map-marker cal';
    a.textContent = 'A';
    a.style.left = `${editorState.calA.fx * 100}%`;
    a.style.top = `${editorState.calA.fy * 100}%`;
    layer.appendChild(a);
  }
  if (editorState.calB) {
    const b = document.createElement('div');
    b.className = 'map-marker cal-b';
    b.textContent = 'B';
    b.style.left = `${editorState.calB.fx * 100}%`;
    b.style.top = `${editorState.calB.fy * 100}%`;
    layer.appendChild(b);
  }

  if (isValidBounds(editorState.bounds)) {
    editorState.controls.forEach((ctrl, idx) => {
      const { fx, fy } = gpsToFrac(ctrl.lat, ctrl.lon, editorState.bounds);
      const m = document.createElement('button');
      m.type = 'button';
      m.className = 'map-marker';
      m.textContent = String(idx + 1);
      m.style.left = `${fx * 100}%`;
      m.style.top = `${fy * 100}%`;
      m.addEventListener('click', (e) => {
        e.stopPropagation();
        showToast(`${ctrl.code}: ${ctrl.name}`);
      });
      layer.appendChild(m);
    });
  }

  $('ed-controls-count').textContent = String(editorState.controls.length);
  const list = $('ed-controls-list');
  list.innerHTML = '';
  editorState.controls.forEach((ctrl, idx) => {
    const card = document.createElement('div');
    card.className = 'ed-ctrl-card';
    card.innerHTML = `
      <div class="ed-ctrl-top">
        <strong>#${idx + 1} (${escapeHtml(ctrl.code)})</strong>
        <button type="button" class="btn btn-outline btn-sm" data-del="${ctrl.id}">Smazat</button>
      </div>
      <input type="text" placeholder="Název místa" value="${escapeHtml(ctrl.name)}" data-name="${ctrl.id}">
      <input type="text" placeholder="Nápověda (volitelná)" value="${escapeHtml(ctrl.hint)}" data-hint="${ctrl.id}">
      <span class="muted tiny mono">${ctrl.lat.toFixed(6)}, ${ctrl.lon.toFixed(6)}</span>
    `;
    card.querySelector('[data-del]').addEventListener('click', () => {
      editorState.controls = editorState.controls.filter((c) => c.id !== ctrl.id);
      renderEditorMapAndList();
    });
    card.querySelector('[data-name]').addEventListener('input', (e) => { ctrl.name = e.target.value; });
    card.querySelector('[data-hint]').addEventListener('input', (e) => { ctrl.hint = e.target.value; });
    list.appendChild(card);
  });
}

function buildRacePayload() {
  editorState.title = $('ed-title').value.trim() || 'Orientační běh';
  editorState.code = $('ed-code').value.trim() || 'TRAT-1';
  editorState.mode = $('ed-mode').value;
  editorState.defaultRadiusMeters = Math.max(5, Math.min(200, Number($('ed-radius').value) || 30));
  editorState.showPlayerGps = $('ed-show-gps').checked;
  editorState.mapFile = $('ed-map-file').value.trim() || 'mapa.jpg';

  if (!editorState.mapDataUrl) {
    showToast('Nejdřív nahraj obrázek mapy.');
    return null;
  }
  if (!isValidBounds(editorState.bounds)) {
    showToast('Nejdřív mapu zkalibruj (2 body A a B).');
    return null;
  }
  if (editorState.controls.length === 0) {
    showToast('Přidej na mapu aspoň jednu kontrolu.');
    return null;
  }
  return {
    code: editorState.code,
    title: editorState.title,
    mode: editorState.mode,
    showPlayerGps: editorState.showPlayerGps,
    defaultRadiusMeters: editorState.defaultRadiusMeters,
    mapFile: editorState.mapFile,
    bounds: editorState.bounds,
    controls: editorState.controls,
    updatedAt: new Date().toISOString()
  };
}

// =========================================================
// 9. Propojení událostí tlačítek
// =========================================================
function bindEvents() {
  $('nickname').addEventListener('input', renderHome);
  $('btn-refresh-race').addEventListener('click', () => fetchHostedRace(true));
  $('btn-start').addEventListener('click', startNewRun);
  $('btn-resume').addEventListener('click', () => {
    if (activeRun && !activeRun.finishedAt) openRaceView();
  });
  $('btn-open-editor').addEventListener('click', openEditor);

  $('btn-import-race').addEventListener('click', () => $('import-race-input').click());
  $('import-race-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const cfg = JSON.parse(await file.text());
      if (!isValidBounds(cfg.bounds) || !Array.isArray(cfg.controls)) {
        throw new Error('Soubor není platný závod.');
      }
      let mapData = cfg.mapDataUrl || null;
      if (!mapData && cfg.mapFile) {
        const imgRes = await fetch(`./${cfg.mapFile}`);
        if (imgRes.ok) mapData = await blobToDataUrl(await imgRes.blob());
      }
      if (!mapData) throw new Error('Tento JSON neobsahuje mapu — použij balíček s mapou nebo nahraj mapu.');
      const clean = { ...cfg };
      delete clean.mapDataUrl;
      currentRace = clean;
      currentMapDataUrl = mapData;
      await DB.set('raceConfig', currentRace);
      await DB.set('mapDataUrl', currentMapDataUrl);
      renderHome();
      showToast('Závod načten a uložen offline.');
    } catch (err) {
      showToast(err.message || 'Chyba při čtení souboru.');
    }
  });

  // PWA instalační výzva (Android/Chrome)
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $('btn-install-pwa').classList.remove('hidden');
  });
  $('btn-install-pwa').addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    $('btn-install-pwa').classList.add('hidden');
  });

  // Závodní pohled
  $('btn-r-zoom-in').addEventListener('click', () => raceMap.zoomCenter(1.3));
  $('btn-r-zoom-out').addEventListener('click', () => raceMap.zoomCenter(1 / 1.3));
  $('btn-r-fit').addEventListener('click', () => raceMap.fit());
  $('btn-r-gps').addEventListener('click', () => {
    if (!activeRun?.race?.showPlayerGps) {
      showToast('V tomto závodu je GPS poloha na mapě vypnutá.');
      return;
    }
    if (!lastGps) {
      showToast('Čekám na GPS signál…');
      return;
    }
    const { fx, fy } = gpsToFrac(lastGps.lat, lastGps.lon, activeRun.race.bounds);
    raceMap.centerOnFrac(fx, fy);
  });
  $('btn-wakelock').addEventListener('click', toggleWakeLock);
  $('btn-toggle-drawer').addEventListener('click', () => {
    $('race-drawer').classList.toggle('collapsed');
    requestAnimationFrame(() => raceMap.fit());
  });
  $('btn-finish-run').addEventListener('click', finishRun);
  $('camera-input').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) handlePhotoCaptured(file);
  });

  // Re-acquire Wake Lock po návratu do záložky
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && $('view-race').classList.contains('active') && $('btn-wakelock').classList.contains('active')) {
      navigator.wakeLock?.request('screen').then((wl) => { wakeLock = wl; }).catch(() => {});
    }
  });

  // Cíl a sdílení
  $('btn-share-html').addEventListener('click', shareHtmlReport);
  $('btn-download-html').addEventListener('click', () => {
    downloadFile(getReportFilename('html'), buildHtmlReport(), 'text/html;charset=utf-8');
  });
  $('btn-copy-text').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(buildTextSummary());
      showToast('Shrnutí zkopírováno — stačí vložit do WhatsAppu.');
    } catch {
      showToast('Kopírování selhalo.');
    }
  });
  $('btn-download-json').addEventListener('click', () => {
    downloadFile(getReportFilename('json'), JSON.stringify(activeRun, null, 2), 'application/json');
  });
  $('btn-new-run').addEventListener('click', async () => {
    activeRun = null;
    await DB.del('activeRun');
    renderHome();
    showView('view-home');
  });

  // Editor
  $('btn-ed-back').addEventListener('click', () => { renderHome(); showView('view-home'); });
  $('btn-ed-load-current').addEventListener('click', loadCurrentIntoEditor);
  $('btn-mode-cal-a').addEventListener('click', () => setEditorTool('calA'));
  $('btn-mode-cal-b').addEventListener('click', () => setEditorTool('calB'));
  $('btn-mode-control').addEventListener('click', () => setEditorTool('control'));
  $('cal-a-gps').addEventListener('input', () => tryAutoCalibrate(false));
  $('cal-b-gps').addEventListener('input', () => tryAutoCalibrate(false));
  $('btn-calc-cal').addEventListener('click', () => tryAutoCalibrate(true));
  $('btn-e-zoom-in').addEventListener('click', () => editorMap.zoomCenter(1.3));
  $('btn-e-zoom-out').addEventListener('click', () => editorMap.zoomCenter(1 / 1.3));
  $('btn-e-fit').addEventListener('click', () => editorMap.fit());

  $('btn-apply-manual-bounds').addEventListener('click', () => {
    const b = {
      nw: [Number($('ed-nw-lat').value), Number($('ed-nw-lon').value)],
      se: [Number($('ed-se-lat').value), Number($('ed-se-lon').value)]
    };
    if (!isValidBounds(b)) {
      showToast('Neplatné rohy mapy (SZ musí být severněji a západněji než JV).');
      return;
    }
    editorState.bounds = b;
    syncEditorInputs();
    renderEditorMapAndList();
    showToast('Rohy nastaveny.');
  });

  $('ed-map-upload').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '');
    editorState.mapFile = `mapa.${ext === 'jpeg' ? 'jpg' : ext}`;
    editorState.mapDataUrl = await blobToDataUrl(file);
    editorState.calA = null;
    editorState.calB = null;
    editorState.bounds = null;
    $('cal-a-px').textContent = '(nevybrán)';
    $('cal-b-px').textContent = '(nevybrán)';
    syncEditorInputs();
    editorMap.setImage(editorState.mapDataUrl, () => renderEditorMapAndList());
    setEditorTool('calA');
  });

  $('btn-ed-export-gh').addEventListener('click', () => {
    const payload = buildRacePayload();
    if (!payload) return;
    downloadFile('race.json', JSON.stringify(payload, null, 2), 'application/json');
    showToast(`Staženo! Nahraj na GitHub race.json a vedle něj ${payload.mapFile}.`, 5000);
  });

  $('btn-ed-export-bundle').addEventListener('click', async () => {
    const payload = buildRacePayload();
    if (!payload) return;
    setBusy('Balím mapu do JSON…');
    try {
      const resp = await fetch(editorState.mapDataUrl);
      const blob = await resp.blob();
      payload.mapDataUrl = await compressImage(blob, 1800, 0.8);
      downloadFile(`zavod-${slugify(payload.code)}.json`, JSON.stringify(payload), 'application/json');
      showToast('Kompletní balíček s mapou stažen.');
    } finally {
      setBusy(null);
    }
  });

  $('btn-ed-test').addEventListener('click', async () => {
    const payload = buildRacePayload();
    if (!payload) return;
    currentRace = payload;
    currentMapDataUrl = editorState.mapDataUrl;
    await DB.set('raceConfig', currentRace);
    await DB.set('mapDataUrl', currentMapDataUrl);
    renderHome();
    showView('view-home');
    showToast('Závod je uložený pro test — zadej přezdívku a dej Start!');
  });
}

init();
