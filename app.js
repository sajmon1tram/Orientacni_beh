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
// 2. Konstanty a pomocné funkce (Mapy.com, Mercator, GPS, Base64)
// =========================================================
const $ = (id) => document.getElementById(id);
const STORAGE_KEYS = {
  mapyApiKey: 'orientak_mapy_api_key',
  ghToken: 'orientak_gh_token',
  ghRepo: 'orientak_gh_repo',
  ghBranch: 'orientak_gh_branch'
};
const MAPY_ATTRIBUTION = '<a href="https://api.mapy.com/copyright" target="_blank" rel="noopener">&copy; Seznam.cz a.s. a další</a> | Mapy.com';
const VALID_MAPY_LAYERS = new Set(['outdoor', 'basic', 'aerial', 'winter']);

function readLocal(key, fallback = '') {
  try {
    const v = localStorage.getItem(key);
    return v !== null ? v : fallback;
  } catch {
    return fallback;
  }
}

function writeLocal(key, val) {
  try {
    if (val) localStorage.setItem(key, val);
    else localStorage.removeItem(key);
  } catch {}
}

function makeUid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function dataUrlToBase64(dataUrl) {
  const idx = String(dataUrl || '').indexOf(',');
  if (idx < 0) return null;
  return dataUrl.slice(idx + 1);
}

function isValidHttpsUrl(raw) {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

function getRaceUploadUrl(race) {
  const url = String(race?.uploadUrl || '').trim();
  return isValidHttpsUrl(url) ? url : '';
}

function buildMapyTileLayer(layerName, apiKey, onTileError) {
  const safeLayer = VALID_MAPY_LAYERS.has(layerName) ? layerName : 'outdoor';
  const url = `https://api.mapy.com/v1/maptiles/${safeLayer}/256/{z}/{x}/{y}?apikey=${encodeURIComponent(apiKey)}`;
  const layer = L.tileLayer(url, {
    minZoom: 0,
    maxZoom: 19,
    maxNativeZoom: 19,
    attribution: MAPY_ATTRIBUTION
  });
  let errorShown = false;
  layer.on('tileerror', () => {
    if (errorShown) return;
    errorShown = true;
    if (onTileError) onTileError();
  });
  return layer;
}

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

  const dmsRe = /(\d+)\s*°\s*(\d+)\s*['′]\s*(\d+(?:[.,]\d+)?)\s*["″]?\s*([NS])[\s,;]+(\d+)\s*°\s*(\d+)\s*['′]\s*(\d+(?:[.,]\d+)?)\s*["″]?\s*([EW])/i;
  let m = text.match(dmsRe);
  if (m) {
    let lat = Number(m[1]) + Number(m[2]) / 60 + Number(m[3].replace(',', '.')) / 3600;
    let lon = Number(m[5]) + Number(m[6]) / 60 + Number(m[7].replace(',', '.')) / 3600;
    if (m[4].toUpperCase() === 'S') lat = -lat;
    if (m[8].toUpperCase() === 'W') lon = -lon;
    return isValidLatLon(lat, lon) ? [lat, lon] : null;
  }

  const hemiRe = /(-?\d+(?:[.,]\d+)?)\s*([NS])[\s,;]+(-?\d+(?:[.,]\d+)?)\s*([EW])/i;
  m = text.match(hemiRe);
  if (m) {
    let lat = Number(m[1].replace(',', '.'));
    let lon = Number(m[3].replace(',', '.'));
    if (m[2].toUpperCase() === 'S') lat = -Math.abs(lat);
    if (m[4].toUpperCase() === 'W') lon = -Math.abs(lon);
    return isValidLatLon(lat, lon) ? [lat, lon] : null;
  }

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

function isRaceOnline(race) {
  return race?.mapSource === 'online-mapy';
}

function isValidPoint(pt) {
  return Boolean(pt && isValidLatLon(Number(pt.lat), Number(pt.lon)));
}

function normalizePoint(pt, fallbackName) {
  if (!isValidPoint(pt)) return null;
  return {
    name: String(pt.name || fallbackName).trim() || fallbackName,
    hint: String(pt.hint || '').trim(),
    lat: round6(Number(pt.lat)),
    lon: round6(Number(pt.lon))
  };
}

function getPointMarkerHtml(type) {
  if (type === 'start') {
    return '<svg viewBox="0 0 36 36" width="32" height="32" aria-hidden="true"><polygon points="18,3 33,31 3,31" fill="#16a34a" stroke="#ffffff" stroke-width="3" stroke-linejoin="round"/><text x="18" y="27" text-anchor="middle" fill="#ffffff" font-size="13" font-weight="800" font-family="system-ui,sans-serif">S</text></svg>';
  }
  return '<svg viewBox="0 0 36 36" width="32" height="32" aria-hidden="true"><circle cx="18" cy="18" r="15" fill="#be123c" stroke="#ffffff" stroke-width="3"/><circle cx="18" cy="18" r="11" fill="none" stroke="#ffffff" stroke-width="2"/><text x="18" y="22.5" text-anchor="middle" fill="#ffffff" font-size="13" font-weight="800" font-family="system-ui,sans-serif">C</text></svg>';
}

function getAllRaceLatLngs(race) {
  const pts = [];
  if (isValidPoint(race?.start)) pts.push([Number(race.start.lat), Number(race.start.lon)]);
  (race?.controls || []).forEach((c) => pts.push([c.lat, c.lon]));
  if (isValidPoint(race?.finish)) pts.push([Number(race.finish.lat), Number(race.finish.lon)]);
  return pts;
}

function isRaceReady(race, mapDataUrl) {
  if (!race || !Array.isArray(race.controls) || race.controls.length === 0) return false;
  if (isRaceOnline(race)) {
    return Boolean(String(race.mapyApiKey || '').trim());
  }
  return Boolean(isValidBounds(race.bounds) && mapDataUrl);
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
// 3. Komunikace s Google Apps Script (fronta bez ztráty dat)
// =========================================================
let uploadQueueBusy = false;

async function postToAppsScript(url, payload, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // text/plain obejde CORS OPTIONS preflight, se kterým si Apps Script neporadí
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: controller.signal
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('Server nevrátil JSON (zkontroluj, že Web App má přístup nastavený na Anyone / Kdokoli).');
    }
    if (!res.ok || !json.ok) {
      const err = new Error(json?.error || `HTTP chyba ${res.status}`);
      err.code = json?.code || '';
      throw err;
    }
    return json;
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Vypršel čas připojení (slabý signál).');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function getPendingCheckinsCount(run = activeRun) {
  if (!run || !getRaceUploadUrl(run.race)) return 0;
  return run.checkins.filter((c) => c.uploadStatus && c.uploadStatus !== 'uploaded' && c.uploadStatus !== 'local-only').length;
}

function hasPendingFinishUpload(run = activeRun) {
  return Boolean(run && run.finishedAt && getRaceUploadUrl(run.race) && run.finishUploadStatus !== 'uploaded');
}

function refreshUploadUi() {
  if ($('view-race').classList.contains('active')) {
    updateRaceUploadBadge();
    renderRaceControls();
  }
  if ($('view-finish').classList.contains('active')) {
    renderFinishUploadStatus();
    renderFinishTableAndGallery();
  }
}

function updateRaceUploadBadge() {
  const badge = $('upload-badge');
  if (!badge) return;
  if (!activeRun || !getRaceUploadUrl(activeRun.race)) {
    badge.classList.add('hidden');
    return;
  }
  badge.classList.remove('hidden');
  const total = activeRun.checkins.length;
  const uploaded = activeRun.checkins.filter((c) => c.uploadStatus === 'uploaded').length;
  const errors = activeRun.checkins.filter((c) => c.uploadStatus === 'error').length;
  const uploading = activeRun.checkins.some((c) => c.uploadStatus === 'uploading');

  if (total === 0) {
    badge.className = 'badge badge-muted badge-btn';
    badge.textContent = 'Drive';
  } else if (uploading) {
    badge.className = 'badge badge-info badge-btn';
    badge.textContent = `↑ ${uploaded}/${total}`;
  } else if (errors > 0) {
    badge.className = 'badge badge-err badge-btn';
    badge.textContent = `⚠ ${uploaded}/${total}`;
  } else if (uploaded < total) {
    badge.className = 'badge badge-warn badge-btn';
    badge.textContent = `↑ ${uploaded}/${total}`;
  } else {
    badge.className = 'badge badge-ok badge-btn';
    badge.textContent = `✓ ${uploaded}/${total}`;
  }
}

async function flushUploadQueue(manual = false) {
  if (!activeRun) return;
  const url = getRaceUploadUrl(activeRun.race);
  if (!url) return;

  if (!navigator.onLine) {
    if (manual) showToast('Jsi offline — fotky zůstanou v mobilu a odešlou se po obnovení signálu.');
    refreshUploadUi();
    return;
  }
  if (uploadQueueBusy) {
    if (manual) showToast('Odesílání už probíhá…');
    return;
  }

  uploadQueueBusy = true;
  let badPinHit = false;
  let sentCount = 0;

  try {
    const startMs = new Date(activeRun.startedAt).getTime();

    // 1. Poslat po jedné všechny neodeslané fotky
    for (const entry of activeRun.checkins) {
      if (entry.uploadStatus === 'uploaded' || entry.uploadStatus === 'local-only') continue;
      if (entry.uploadCode === 'BAD_PIN' && !manual) continue;

      if (!entry.uploadId) entry.uploadId = makeUid();
      const base64 = dataUrlToBase64(entry.photoDataUrl);
      if (!base64) {
        entry.uploadStatus = 'error';
        entry.uploadError = 'Chybí obrazová data fotky.';
        continue;
      }

      entry.uploadStatus = 'uploading';
      entry.uploadError = '';
      entry.uploadCode = '';
      entry.uploadAttempts = (entry.uploadAttempts || 0) + 1;
      await DB.set('activeRun', activeRun);
      refreshUploadUi();

      const elapsedSec = Math.max(0, Math.round((new Date(entry.capturedAt).getTime() - startMs) / 1000));
      try {
        const resp = await postToAppsScript(url, {
          action: 'upload',
          pin: activeRun.uploadPin || '',
          uploadId: entry.uploadId,
          raceCode: activeRun.race.code,
          raceTitle: activeRun.race.title,
          runner: activeRun.nickname,
          runId: activeRun.id,
          startedAt: activeRun.startedAt,
          controlCode: entry.controlCode,
          controlName: cleanControlName(entry.controlName, null, entry.controlCode, entry.controlId),
          capturedAt: entry.capturedAt,
          elapsedSec,
          lat: entry.lat,
          lon: entry.lon,
          accuracyM: entry.accuracyM,
          distanceM: entry.distanceM,
          status: entry.status,
          reason: entry.reason,
          photoBase64: base64,
          mimeType: 'image/jpeg'
        });

        entry.uploadStatus = 'uploaded';
        entry.uploadedAt = new Date().toISOString();
        entry.uploadError = '';
        entry.uploadCode = '';
        if (resp.fileUrl) entry.driveUrl = resp.fileUrl;
        sentCount++;
      } catch (err) {
        entry.uploadStatus = 'error';
        entry.uploadError = err.message || 'Odeslání selhalo';
        entry.uploadCode = err.code || '';
        if (err.code === 'BAD_PIN') {
          badPinHit = true;
          await DB.set('activeRun', activeRun);
          refreshUploadUi();
          break;
        }
      }
      await DB.set('activeRun', activeRun);
      refreshUploadUi();
    }

    // 2. Jakmile je závod dokončen a nedošlo k chybě PINu, odeslat i cílový souhrn
    if (!badPinHit && activeRun.finishedAt && activeRun.finishUploadStatus !== 'uploaded') {
      const okCount = activeRun.checkins.filter((c) => c.status === 'ok').length;
      const flagCount = activeRun.checkins.length - okCount;
      try {
        await postToAppsScript(url, {
          action: 'finish',
          pin: activeRun.uploadPin || '',
          raceCode: activeRun.race.code,
          raceTitle: activeRun.race.title,
          runner: activeRun.nickname,
          runId: activeRun.id,
          startedAt: activeRun.startedAt,
          finishedAt: activeRun.finishedAt,
          durationSec: Math.round(getRunDurationSec()),
          foundCount: activeRun.checkins.length,
          totalCount: activeRun.race.controls.length,
          okCount,
          flagCount
        }, 20000);
        activeRun.finishUploadStatus = 'uploaded';
        activeRun.finishUploadError = '';
        activeRun.finishUploadCode = '';
        sentCount++;
      } catch (err) {
        activeRun.finishUploadStatus = 'error';
        activeRun.finishUploadError = err.message || 'Souhrn se nepodařilo odeslat';
        activeRun.finishUploadCode = err.code || '';
        if (err.code === 'BAD_PIN') badPinHit = true;
      }
      await DB.set('activeRun', activeRun);
    }

    if (badPinHit) {
      showToast('Neplatný PIN závodu — fotky zůstaly v mobilu. Zadej správný PIN v cíli.', 5000);
    } else if (manual) {
      const left = getPendingCheckinsCount(activeRun);
      if (left === 0 && !hasPendingFinishUpload(activeRun)) {
        showToast('Všechny fotky i souhrn jsou bezpečně u pořadatele!');
      } else if (sentCount > 0) {
        showToast(`Odesláno ${sentCount} položek, zbývá ${left} fotek.`);
      } else {
        showToast('Nepodařilo se odeslat čekající fotky — zkontroluj signál.', 4000);
      }
    }
  } finally {
    uploadQueueBusy = false;
    refreshUploadUi();
  }
}

// =========================================================
// 4. GitHub REST API nahrávání (race.json i offline mapa)
// =========================================================
function normalizeGitHubRepo(raw) {
  let clean = String(raw || '').trim();
  clean = clean.replace(/^https?:\/\/github\.com\//i, '');
  clean = clean.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(clean)) return null;
  return clean;
}

function encodeGitHubPath(path) {
  return String(path || '')
    .split('/')
    .map((p) => encodeURIComponent(p))
    .join('/');
}

async function githubPutFile({ repo, branch, token, path, base64Content, message }) {
  const apiBase = `https://api.github.com/repos/${repo}/contents/${encodeGitHubPath(path)}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28'
  };

  let sha = null;
  const getRes = await fetch(`${apiBase}?ref=${encodeURIComponent(branch)}`, {
    method: 'GET',
    headers,
    cache: 'no-store'
  });

  if (getRes.ok) {
    const info = await getRes.json();
    sha = info.sha || null;
  } else if (getRes.status !== 404) {
    throw formatGitHubError(getRes.status, await safeReadGitHubMsg(getRes));
  }

  const body = {
    message,
    content: base64Content,
    branch
  };
  if (sha) body.sha = sha;

  const putRes = await fetch(apiBase, {
    method: 'PUT',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  if (!putRes.ok) {
    throw formatGitHubError(putRes.status, await safeReadGitHubMsg(putRes));
  }
  return await putRes.json();
}

async function safeReadGitHubMsg(res) {
  try {
    const j = await res.json();
    return j?.message || '';
  } catch {
    return '';
  }
}

function formatGitHubError(status, detail) {
  if (status === 401) return new Error('Neplatný nebo vypršený GitHub token (401).');
  if (status === 403) return new Error('Token nemá oprávnění Contents: Read and write pro tento repozitář (403).');
  if (status === 404) return new Error('Repozitář nebo větev nenalezena — zkontroluj název, větev a přístup tokenu (404).');
  if (status === 409) return new Error('Konflikt verzí na GitHubu — zkus kliknout ještě jednou (409).');
  return new Error(`GitHub chyba (${status})${detail ? ': ' + detail : ''}`);
}

// =========================================================
// 5. Offline prohlížeč obrázkové mapy (pan, kolečko, pinch)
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
// 6. Stav aplikace a Leaflet instance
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
let urlPinLoaded = '';

let raceMap = null;
let editorMap = null;

let raceLeaflet = null;
let raceLeafletTiles = null;
let raceLeafletMarkers = null;

let edLeaflet = null;
let edLeafletTiles = null;
let edLeafletMarkers = null;
let edLeafletKeySig = '';

const editorState = {
  title: 'Nový orientační běh',
  code: 'TRAT-1',
  mode: 'ordered',
  skipPolicy: 'locked',
  mapSource: 'online-mapy',
  mapyApiKey: '',
  mapyLayer: 'outdoor',
  defaultRadiusMeters: 30,
  showPlayerGps: true,
  uploadUrl: '',
  uploadPinRequired: true,
  mapFile: 'mapa.jpg',
  mapDataUrl: null,
  bounds: null,
  start: null,
  finish: null,
  controls: [],
  tool: 'control',
  calA: null,
  calB: null,
  ghRepo: 'sajmon1tram/Orientacni_beh',
  ghBranch: 'main',
  ghToken: ''
};

function showView(viewId) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(viewId).classList.add('active');
  if (viewId !== 'view-race') {
    stopRaceSensors();
  }
  if (viewId === 'view-race') {
    requestAnimationFrame(() => {
      if (isRaceOnline(activeRun?.race)) {
        raceLeaflet?.invalidateSize();
      } else {
        raceMap.fit();
      }
    });
  }
  if (viewId === 'view-editor') {
    requestAnimationFrame(() => {
      if (editorState.mapSource === 'online-mapy') {
        edLeaflet?.invalidateSize();
      } else {
        editorMap.fit();
      }
    });
  }
}

// =========================================================
// 7. Inicializace a načtení závodu z GitHub Pages / IDB
// =========================================================
async function init() {
  raceMap = new MapViewer($('race-map-stage'), $('race-map-viewport'), $('race-map-img'), $('race-markers-layer'), null);
  editorMap = new MapViewer($('ed-map-stage'), $('ed-map-viewport'), $('ed-map-img'), $('ed-markers-layer'), onEditorMapClick);

  editorState.mapyApiKey = readLocal(STORAGE_KEYS.mapyApiKey, '');
  editorState.ghToken = readLocal(STORAGE_KEYS.ghToken, '');
  editorState.ghRepo = readLocal(STORAGE_KEYS.ghRepo, 'sajmon1tram/Orientacni_beh');
  editorState.ghBranch = readLocal(STORAGE_KEYS.ghBranch, 'main');

  try {
    const params = new URLSearchParams(window.location.search);
    const pinParam = (params.get('pin') || '').trim();
    if (pinParam) {
      urlPinLoaded = pinParam;
      $('upload-pin').value = pinParam;
    }
  } catch {}

  bindEvents();
  registerServiceWorker();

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

  if (navigator.onLine) {
    await fetchHostedRace(false);
    if (activeRun && getPendingCheckinsCount(activeRun) + (hasPendingFinishUpload(activeRun) ? 1 : 0) > 0) {
      flushUploadQueue(false);
    }
  }
  if (urlPinLoaded) {
    showToast('PIN závodu načten z odkazu.');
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
    const online = isRaceOnline(cfg);
    if (!Array.isArray(cfg.controls) || (!online && !isValidBounds(cfg.bounds))) {
      if (manual) showToast('Soubor race.json má neplatný formát.');
      return;
    }
    if (online && !String(cfg.mapyApiKey || '').trim()) {
      if (manual) showToast('V online race.json chybí mapyApiKey.');
      return;
    }

    const sameVersion =
      currentRace &&
      currentRace.code === cfg.code &&
      currentRace.updatedAt &&
      currentRace.updatedAt === cfg.updatedAt &&
      (online || currentMapDataUrl);

    if (!sameVersion || manual) {
      if (online) {
        currentRace = { ...cfg };
        await DB.set('raceConfig', currentRace);
        if (manual) showToast('Online závod z Mapy.com je připraven.');
      } else {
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
    }
  } catch (err) {
    if (manual) showToast(err.message || 'Nepodařilo se stáhnout závod.');
  } finally {
    setBusy(null);
    renderHome();
  }
}

function renderHome() {
  const ready = isRaceReady(currentRace, currentMapDataUrl);
  const badge = $('race-badge');
  const uploadUrl = getRaceUploadUrl(currentRace);
  const needPin = Boolean(uploadUrl && currentRace?.uploadPinRequired !== false);

  if (ready) {
    const online = isRaceOnline(currentRace);
    badge.className = online ? 'badge badge-info' : 'badge badge-ok';
    badge.textContent = online ? 'Online mapa (Mapy.com)' : 'Připraveno offline';
    $('race-title-home').textContent = currentRace.title;
    const modeLbl = currentRace.mode === 'scorelauf' ? 'libovolné pořadí' : 'pevné pořadí';
    const skipPolicy = getSkipPolicy(currentRace);
    const skipLbl = currentRace.mode === 'scorelauf'
      ? ''
      : skipPolicy === 'locked'
        ? ' • nevratné přeskočení'
        : skipPolicy === 'allow-return-flagged'
          ? ' • návrat označen'
          : ' • bez přeskakování';
    $('race-meta-home').textContent = `${currentRace.controls.length} kontrol • ${modeLbl}${skipLbl} • tolerance ${currentRace.defaultRadiusMeters} m`;
  } else {
    badge.className = 'badge badge-muted';
    badge.textContent = 'Chybí mapa';
    $('race-title-home').textContent = 'Žádný závod zatím nenačten';
    $('race-meta-home').textContent = 'Nahraj race.json (+ mapu pro offline režim) na GitHub Pages, nebo si vytvoř závod v Editoru trati.';
  }

  $('race-upload-home').classList.toggle('hidden', !uploadUrl);
  $('home-pin-wrap').classList.toggle('hidden', !uploadUrl);
  $('home-pin-hint').textContent = needPin
    ? (urlPinLoaded ? 'PIN je předvyplněn z odkazu.' : 'Pořadatel vyžaduje PIN pro automatické odesílání fotek.')
    : 'Volitelné (nech prázdné, pokud závod nemá PIN).';

  const hasNick = $('nickname').value.trim().length > 0;
  const hasPin = !needPin || $('upload-pin').value.trim().length > 0;
  $('btn-start').disabled = !(ready && hasNick && hasPin);

  if (activeRun && !activeRun.finishedAt) {
    $('btn-resume').classList.remove('hidden');
    $('btn-resume').textContent = `Pokračovat (${activeRun.nickname} • ${activeRun.checkins.length}/${activeRun.race.controls.length})`;
  } else {
    $('btn-resume').classList.add('hidden');
  }
}

// =========================================================
// 8. Režim běžce (offline obrázek nebo online Leaflet + GPS)
// =========================================================
async function startNewRun() {
  const nickname = $('nickname').value.trim();
  if (!nickname) {
    showToast('Zadej nejdřív svoji přezdívku.');
    return;
  }
  if (!isRaceReady(currentRace, currentMapDataUrl)) {
    showToast('Nejdřív načti platný závod s mapou.');
    return;
  }
  const uploadUrl = getRaceUploadUrl(currentRace);
  const pin = $('upload-pin').value.trim();
  if (uploadUrl && currentRace.uploadPinRequired !== false && !pin) {
    showToast('Zadej PIN závodu od pořadatele.');
    return;
  }
  if (activeRun && !activeRun.finishedAt) {
    const ok = confirm('Máš rozběhnutý předchozí závod. Chceš ho zahodit a začít znovu?');
    if (!ok) return;
  }
  await DB.set('nickname', nickname);
  activeRun = {
    id: makeUid(),
    nickname,
    uploadPin: pin,
    race: JSON.parse(JSON.stringify(currentRace)),
    startedAt: new Date().toISOString(),
    finishedAt: null,
    finishUploadStatus: uploadUrl ? 'pending' : 'local-only',
    finishUploadError: '',
    checkins: [],
    skippedIds: [],
    skipHistory: {}
  };
  await DB.set('activeRun', activeRun);
  openRaceView();
}

function openRaceView() {
  if (!activeRun) return;
  const online = isRaceOnline(activeRun.race);
  if (!online && !currentMapDataUrl) {
    showToast('Chybí uložený obrázek mapy závodu.');
    return;
  }

  showView('view-race');
  $('race-map-stage').classList.toggle('hidden', online);
  $('race-leaflet-map').classList.toggle('hidden', !online);

  if (online) {
    initOrUpdateRaceLeaflet();
  } else {
    raceMap.setImage(currentMapDataUrl, () => {
      renderRaceMarkers();
    });
  }

  renderRaceControls();
  updateRaceUploadBadge();
  startRaceSensors();

  if (getPendingCheckinsCount(activeRun) > 0 && navigator.onLine) {
    flushUploadQueue(false);
  }
}

function initOrUpdateRaceLeaflet() {
  if (!window.L) {
    showToast('Knihovna Leaflet se nepodařila načíst — zkontroluj připojení k internetu.', 4500);
    return;
  }
  if (!raceLeaflet) {
    raceLeaflet = L.map('race-leaflet-map', {
      zoomControl: false,
      attributionControl: true
    }).setView([49.8, 15.5], 8);
    raceLeafletMarkers = L.layerGroup().addTo(raceLeaflet);
  }
  if (raceLeafletTiles) {
    raceLeaflet.removeLayer(raceLeafletTiles);
  }
  raceLeafletTiles = buildMapyTileLayer(
    activeRun.race.mapyLayer || 'outdoor',
    activeRun.race.mapyApiKey,
    () => showToast('Dlaždice Mapy.com se nepodařilo načíst (zkontroluj API klíč, HTTP referer nebo signál).', 5000)
  ).addTo(raceLeaflet);

  setTimeout(() => {
    raceLeaflet.invalidateSize();
    renderRaceMarkers();
    fitRaceLeafletToControls();
  }, 60);
}

function fitRaceLeafletToControls() {
  if (!raceLeaflet || !activeRun?.race) return;
  const pts = getAllRaceLatLngs(activeRun.race);
  if (pts.length === 0) return;
  if (pts.length === 1) {
    raceLeaflet.setView(pts[0], 16);
  } else {
    raceLeaflet.fitBounds(pts, { padding: [45, 45], maxZoom: 17 });
  }
}

function focusRacePoint(lat, lon) {
  if (!activeRun?.race) return;
  if (isRaceOnline(activeRun.race)) {
    raceLeaflet?.setView([lat, lon], Math.max(raceLeaflet.getZoom(), 16));
  } else if (isValidBounds(activeRun.race.bounds)) {
    const { fx, fy } = gpsToFrac(lat, lon, activeRun.race.bounds);
    raceMap.centerOnFrac(fx, fy);
  }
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

const SKIP_POLICY_HINTS = {
  locked: 'Po potvrzení přeskočení se tlačítko Vyfotit u této kontroly trvale zamkne.',
  'allow-return-flagged': 'Běžec se může vrátit. Pokud mezitím vyfotí další kontrolu, fotka dostane trvalou poznámku „Mimo pořadí — po přeskočení“.',
  disabled: 'Tlačítko Přeskočit je skryté — běžec musí kontroly fotit přesně podle pořadí.'
};

function getSkipPolicy(race) {
  if (!race || race.mode === 'scorelauf') return 'disabled';
  const raw = race.skipPolicy;
  if (raw === 'locked' || raw === 'allow-return-flagged' || raw === 'disabled') return raw;
  return 'allow-return-flagged';
}

function getSkippedSet() {
  return new Set(Array.isArray(activeRun?.skippedIds) ? activeRun.skippedIds : []);
}

function ensureSkipHistory() {
  if (!activeRun) return {};
  if (!activeRun.skipHistory || typeof activeRun.skipHistory !== 'object') {
    activeRun.skipHistory = {};
  }
  return activeRun.skipHistory;
}

function isControlBypassed(ctrlId) {
  if (!activeRun || activeRun.race?.mode !== 'ordered') return false;
  const hist = activeRun.skipHistory?.[String(ctrlId)];
  if (hist?.bypassed) return true;
  const ctrlIdx = activeRun.race.controls.findIndex((c) => c.id === ctrlId);
  if (ctrlIdx < 0) return false;
  const skippedIds = getSkippedSet();
  if (!skippedIds.has(ctrlId) && !hist) return false;
  // Pojistka i pro běhy rozběhnuté ve starší verzi: pokud už je vyfocená pozdější kontrola
  return activeRun.checkins.some((c) => {
    const otherIdx = activeRun.race.controls.findIndex((k) => k.id === c.controlId);
    return otherIdx > ctrlIdx;
  });
}

function markBypassedSkips(capturedCtrlId) {
  if (!activeRun || activeRun.race?.mode !== 'ordered') return;
  const hist = ensureSkipHistory();
  const capturedIdx = activeRun.race.controls.findIndex((c) => c.id === capturedCtrlId);
  const doneIds = new Set(activeRun.checkins.map((c) => c.controlId));
  const skippedIds = Array.isArray(activeRun.skippedIds) ? activeRun.skippedIds : [];

  skippedIds.forEach((sId) => {
    if (sId === capturedCtrlId || doneIds.has(sId)) return;
    const sIdx = activeRun.race.controls.findIndex((c) => c.id === sId);
    if (sIdx >= 0 && sIdx < capturedIdx) {
      const key = String(sId);
      const prev = hist[key] || { skippedAt: new Date().toISOString() };
      hist[key] = { ...prev, bypassed: true };
    }
  });
}

function getNextOrderedControlId() {
  const doneIds = new Set(activeRun.checkins.map((c) => c.controlId));
  const skippedIds = getSkippedSet();
  const next = activeRun.race.controls.find((c) => !doneIds.has(c.id) && !skippedIds.has(c.id));
  return next ? next.id : null;
}

function getUncheckedSkippedControls() {
  if (!activeRun?.race?.controls) return [];
  const doneIds = new Set(activeRun.checkins.map((c) => c.controlId));
  const skippedIds = getSkippedSet();
  return activeRun.race.controls
    .map((ctrl, idx) => ({ ctrl, idx }))
    .filter(({ ctrl }) => skippedIds.has(ctrl.id) && !doneIds.has(ctrl.id));
}

function cleanControlName(name, num, code, id) {
  const n = String(name || '').trim();
  if (!n) return '';
  if (/^kontrola\s+\d+$/i.test(n)) return '';
  const nLow = n.toLowerCase();
  const checks = [num, id].filter((v) => v != null && String(v).trim() !== '');
  for (const v of checks) {
    const vs = String(v).trim().toLowerCase();
    if (nLow === vs || nLow === `k${vs}`) return '';
  }
  if (code && nLow === String(code).trim().toLowerCase()) return '';
  return n;
}

function formatControlLabel(ctrl, idx) {
  const num = String(idx + 1);
  const code = String(ctrl?.code || '').trim();
  const name = cleanControlName(ctrl?.name, num, code, ctrl?.id);
  return name ? `${num}. ${name}` : num;
}

function formatCheckinLabel(c) {
  const code = String(c?.controlCode || '').trim();
  const name = cleanControlName(c?.controlName, null, code, c?.controlId);
  return name ? `${code} ${name}`.trim() : code;
}

function formatCodeNameHtml(code, rawName, num, id) {
  const c = String(code || '').trim();
  const n = cleanControlName(rawName, num, c, id);
  return `<strong>${escapeHtml(c)}</strong>${n ? ' ' + escapeHtml(n) : ''}`;
}

async function skipControl(ctrlId) {
  if (!activeRun) return;
  const skipPolicy = getSkipPolicy(activeRun.race);
  if (activeRun.race.mode !== 'ordered' || skipPolicy === 'disabled') {
    showToast('Přeskakování kontrol je v tomto závodu zakázáno.');
    return;
  }
  const idx = activeRun.race.controls.findIndex((c) => c.id === ctrlId);
  if (idx < 0) return;
  const ctrl = activeRun.race.controls[idx];
  const doneIds = new Set(activeRun.checkins.map((c) => c.controlId));
  if (doneIds.has(ctrlId) || ctrlId !== getNextOrderedControlId()) return;

  if (!Array.isArray(activeRun.skippedIds)) activeRun.skippedIds = [];
  const hist = ensureSkipHistory();
  const ctrlLabel = formatControlLabel(ctrl, idx);

  const futureNext = activeRun.race.controls.find(
    (c) => c.id !== ctrlId && !doneIds.has(c.id) && !activeRun.skippedIds.includes(c.id)
  );
  const nextIdx = futureNext ? activeRun.race.controls.indexOf(futureNext) : -1;
  const nextLabel = futureNext ? formatControlLabel(futureNext, nextIdx) : null;

  const warningNote = skipPolicy === 'locked'
    ? 'POZOR: Přeskočení je NEVRATNÉ — tuto kontrolu už nepůjde později vyfotit ani vrátit!'
    : 'Pokud mezitím vyfotíš další kontrolu a pak se k ní vrátíš, bude ve výsledcích trvale označena „Mimo pořadí — po přeskočení“.';

  const msg = nextLabel
    ? `Přeskočit kontrolu „${ctrlLabel}“ a přejít na další („${nextLabel}“)?\n${warningNote}`
    : `Přeskočit poslední zbývající kontrolu „${ctrlLabel}“?\n${warningNote}`;
  if (!confirm(msg)) return;

  if (!activeRun.skippedIds.includes(ctrlId)) {
    activeRun.skippedIds.push(ctrlId);
  }
  hist[String(ctrlId)] = { skippedAt: new Date().toISOString(), bypassed: Boolean(hist[String(ctrlId)]?.bypassed) };

  await DB.set('activeRun', activeRun);
  renderRaceControls();
  renderRaceMarkers();

  const skipVerb = skipPolicy === 'locked' ? 'nevratně přeskočena' : 'přeskočena';
  if (futureNext) {
    focusRacePoint(Number(futureNext.lat), Number(futureNext.lon));
    const nextEl = $('controls-list').querySelector('.control-item.is-next');
    if (nextEl) nextEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    showToast(`Kontrola ${ctrl.code || 'K' + (idx + 1)} ${skipVerb} → další je ${futureNext.code || 'K' + (nextIdx + 1)}.`, 4000);
  } else {
    showToast(`Kontrola ${ctrl.code || 'K' + (idx + 1)} ${skipVerb} — další kontroly nezbývají, můžeš do cíle.`, 4000);
  }
}

async function unskipControl(ctrlId) {
  if (!activeRun || !Array.isArray(activeRun.skippedIds)) return;
  if (getSkipPolicy(activeRun.race) !== 'allow-return-flagged') {
    showToast('V tomto závodu je přeskočení nevratné.');
    return;
  }
  const idx = activeRun.race.controls.findIndex((c) => c.id === ctrlId);
  const ctrl = idx >= 0 ? activeRun.race.controls[idx] : null;
  const bypassed = isControlBypassed(ctrlId);

  activeRun.skippedIds = activeRun.skippedIds.filter((id) => id !== ctrlId);
  const hist = ensureSkipHistory();
  if (bypassed) {
    hist[String(ctrlId)] = { ...(hist[String(ctrlId)] || { skippedAt: new Date().toISOString() }), bypassed: true };
  } else {
    delete hist[String(ctrlId)];
  }

  await DB.set('activeRun', activeRun);
  renderRaceControls();
  renderRaceMarkers();
  if (ctrl) {
    focusRacePoint(Number(ctrl.lat), Number(ctrl.lon));
    const codeLabel = ctrl.code || `K${idx + 1}`;
    showToast(
      bypassed
        ? `Kontrola ${codeLabel} vrácena (při vyfocení bude označena „Mimo pořadí — po přeskočení“).`
        : `Kontrola ${codeLabel} vrácena do pořadí.`,
      4000
    );
  }
}

function renderRaceMarkers() {
  if (!activeRun) return;
  const { bounds, controls, mode, showPlayerGps } = activeRun.race;
  const skipPolicy = getSkipPolicy(activeRun.race);
  const doneMap = new Map(activeRun.checkins.map((c) => [c.controlId, c]));
  const skippedIds = getSkippedSet();
  const nextId = mode === 'ordered' ? getNextOrderedControlId() : null;

  if (isRaceOnline(activeRun.race)) {
    if (!raceLeaflet || !raceLeafletMarkers || !window.L) return;
    raceLeafletMarkers.clearLayers();

    const addSpecialLeaflet = (pt, type, fallbackLabel) => {
      if (!isValidPoint(pt)) return;
      const lat = Number(pt.lat);
      const lon = Number(pt.lon);
      const icon = L.divIcon({
        className: '',
        html: `<div class="map-marker ${type}-marker leaflet-special-marker">${getPointMarkerHtml(type)}</div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });
      L.marker([lat, lon], { icon, zIndexOffset: 200 })
        .on('click', () => {
          raceLeaflet.setView([lat, lon], Math.max(raceLeaflet.getZoom(), 16));
          const title = pt.name || fallbackLabel;
          showToast(`${fallbackLabel}: ${title !== fallbackLabel ? title : ''}${pt.hint ? (title !== fallbackLabel ? ' — ' : '') + pt.hint : ''}`.replace(/:\s*$/, ''));
        })
        .addTo(raceLeafletMarkers);
    };

    addSpecialLeaflet(activeRun.race.start, 'start', 'Start');
    addSpecialLeaflet(activeRun.race.finish, 'finish', 'Cíl');

    controls.forEach((ctrl, idx) => {
      const check = doneMap.get(ctrl.id);
      const isSkipped = !check && skippedIds.has(ctrl.id);
      const cls = ['map-marker', 'leaflet-ctrl-marker'];
      const isSkipLocked = isSkipped && skipPolicy === 'locked';
      if (check) cls.push(check.status === 'ok' ? 'done-ok' : 'done-flag');
      else if (isSkipped) cls.push('skipped', ...(isSkipLocked ? ['skipped-locked'] : []));
      else if (ctrl.id === nextId) cls.push('next');

      const icon = L.divIcon({
        className: '',
        html: `<div class="${cls.join(' ')}">${idx + 1}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });

      const skipNote = isSkipLocked
        ? ' (nevratně přeskočeno)'
        : isSkipped
          ? (isControlBypassed(ctrl.id) ? ' (přeskočeno — návrat mimo pořadí)' : ' (přeskočeno)')
          : '';
      L.marker([ctrl.lat, ctrl.lon], { icon })
        .on('click', () => {
          raceLeaflet.setView([ctrl.lat, ctrl.lon], Math.max(raceLeaflet.getZoom(), 16));
          showToast(`${formatControlLabel(ctrl, idx)}${ctrl.hint ? ' — ' + ctrl.hint : ''}${skipNote}`);
        })
        .addTo(raceLeafletMarkers);
    });

    if (showPlayerGps && lastGps) {
      const dotIcon = L.divIcon({
        className: '',
        html: '<div class="player-dot leaflet-dot"></div>',
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      });
      L.marker([lastGps.lat, lastGps.lon], { icon: dotIcon, interactive: false, zIndexOffset: 500 })
        .addTo(raceLeafletMarkers);
    }
    return;
  }

  const layer = $('race-markers-layer');
  layer.innerHTML = '';

  const addSpecialOffline = (pt, type, fallbackLabel) => {
    if (!isValidPoint(pt) || !isValidBounds(bounds)) return;
    const lat = Number(pt.lat);
    const lon = Number(pt.lon);
    const { fx, fy } = gpsToFrac(lat, lon, bounds);
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `map-marker ${type}-marker`;
    el.innerHTML = getPointMarkerHtml(type);
    el.setAttribute('aria-label', fallbackLabel);
    el.style.left = `${fx * 100}%`;
    el.style.top = `${fy * 100}%`;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      raceMap.centerOnFrac(fx, fy);
      const title = pt.name || fallbackLabel;
      showToast(`${fallbackLabel}: ${title !== fallbackLabel ? title : ''}${pt.hint ? (title !== fallbackLabel ? ' — ' : '') + pt.hint : ''}`.replace(/:\s*$/, ''));
    });
    layer.appendChild(el);
  };

  addSpecialOffline(activeRun.race.start, 'start', 'Start');
  addSpecialOffline(activeRun.race.finish, 'finish', 'Cíl');

  controls.forEach((ctrl, idx) => {
    const { fx, fy } = gpsToFrac(ctrl.lat, ctrl.lon, bounds);
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'map-marker';
    el.textContent = String(idx + 1);
    el.style.left = `${fx * 100}%`;
    el.style.top = `${fy * 100}%`;
    const check = doneMap.get(ctrl.id);
    const isSkipped = !check && skippedIds.has(ctrl.id);
    const isSkipLocked = isSkipped && skipPolicy === 'locked';
    if (check) {
      el.classList.add(check.status === 'ok' ? 'done-ok' : 'done-flag');
    } else if (isSkipped) {
      el.classList.add('skipped');
      if (isSkipLocked) el.classList.add('skipped-locked');
    } else if (ctrl.id === nextId) {
      el.classList.add('next');
    }
    const skipNote = isSkipLocked
      ? ' (nevratně přeskočeno)'
      : isSkipped
        ? (isControlBypassed(ctrl.id) ? ' (přeskočeno — návrat mimo pořadí)' : ' (přeskočeno)')
        : '';
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      raceMap.centerOnFrac(fx, fy);
      showToast(`${formatControlLabel(ctrl, idx)}${ctrl.hint ? ' — ' + ctrl.hint : ''}${skipNote}`);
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

function getUploadTagInfo(check) {
  if (!check || check.uploadStatus === 'local-only' || !check.uploadStatus) return null;
  if (check.uploadStatus === 'uploaded') return { cls: 'text-ok', text: '✓ odesláno na Drive' };
  if (check.uploadStatus === 'uploading') return { cls: 'muted', text: '↑ odesílám…' };
  if (check.uploadStatus === 'error') return { cls: 'text-err', text: `⚠ chyba odeslání${check.uploadError ? ': ' + check.uploadError : ''}` };
  return { cls: 'text-warn', text: '⏳ čeká na odeslání' };
}

function renderRaceControls() {
  if (!activeRun) return;
  const { controls, mode } = activeRun.race;
  const skipPolicy = getSkipPolicy(activeRun.race);
  const doneMap = new Map(activeRun.checkins.map((c) => [c.controlId, c]));
  const skippedIds = getSkippedSet();
  const nextId = mode === 'ordered' ? getNextOrderedControlId() : null;

  $('race-progress').textContent = `${doneMap.size}/${controls.length}`;

  const list = $('controls-list');
  list.innerHTML = '';

  const appendSpecialRow = (pt, type, fallbackLabel, badgeChar) => {
    if (!isValidPoint(pt)) return;
    const item = document.createElement('div');
    item.className = `control-item is-${type}`;
    const left = document.createElement('div');
    left.className = 'control-left';
    const badge = document.createElement('span');
    badge.className = `point-badge is-${type}`;
    badge.textContent = badgeChar;
    const info = document.createElement('div');
    info.className = 'control-info';
    const label = pt.name || fallbackLabel;
    info.innerHTML = `
      <div class="control-name">${escapeHtml(label)}</div>
      <div class="control-hint">${escapeHtml(pt.hint || (type === 'start' ? 'Startovní bod závodu' : 'Cílový bod závodu'))}</div>
    `;
    left.append(badge, info);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-outline btn-sm';
    btn.textContent = 'Mapa';
    btn.addEventListener('click', () => {
      focusRacePoint(Number(pt.lat), Number(pt.lon));
    });
    item.append(left, btn);
    list.appendChild(item);
  };

  appendSpecialRow(activeRun.race.start, 'start', 'Start', 'S');

  controls.forEach((ctrl, idx) => {
    const check = doneMap.get(ctrl.id);
    const isSkipped = !check && skippedIds.has(ctrl.id);
    const isSkipLocked = isSkipped && skipPolicy === 'locked';
    const isBypassed = !check && isControlBypassed(ctrl.id);
    const isNext = mode === 'ordered' && !check && !isSkipped && ctrl.id === nextId;
    const locked = (mode === 'ordered' && !check && !isSkipped && !isNext) || isSkipLocked;

    const item = document.createElement('div');
    item.className = 'control-item';
    if (check) item.classList.add(check.status === 'ok' ? 'is-ok' : 'is-flag');
    else if (isSkipped) item.classList.add('is-skipped', ...(isSkipLocked ? ['is-locked'] : []));
    else if (isNext) item.classList.add('is-next');

    const info = document.createElement('div');
    info.className = 'control-info';
    const label = formatControlLabel(ctrl, idx);
    const upTag = getUploadTagInfo(check);
    const hintText = check
      ? (check.status === 'ok'
          ? `OK (${check.distanceM ?? '?'} m, ±${check.accuracyM ?? '?'} m)`
          : `⚠️ ${check.reason}`)
      : isSkipLocked
        ? `Nevratně přeskočeno${ctrl.hint ? ' • ' + ctrl.hint : ''}`
        : (isSkipped && isBypassed)
          ? 'Přeskočeno — při návratu bude označeno „Mimo pořadí“'
          : isSkipped
            ? `Přeskočeno${ctrl.hint ? ' • ' + ctrl.hint : ' — můžeš se k ní vrátit'}`
            : isBypassed
              ? `Při vyfocení bude označeno „Mimo pořadí“${ctrl.hint ? ' • ' + ctrl.hint : ''}`
              : (ctrl.hint || 'Vyfoť fyzickou značku u kontroly');

    info.innerHTML = `
      <div class="control-name">${escapeHtml(label)}</div>
      <div class="control-hint">${escapeHtml(hintText)}</div>
      ${upTag ? `<div class="upload-tag ${upTag.cls}">${escapeHtml(upTag.text)}</div>` : ''}
    `;

    const actions = document.createElement('div');
    actions.className = 'control-actions';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn btn-sm ${(check || isSkipped) ? 'btn-outline' : 'btn-primary'}`;
    btn.textContent = check ? 'Přefotit' : (isSkipLocked ? 'Přeskočeno' : (locked ? 'Po pořadí' : 'Vyfotit'));
    btn.disabled = locked;
    btn.addEventListener('click', () => {
      if (isSkipLocked) return;
      pendingControlId = ctrl.id;
      $('camera-input').click();
    });
    actions.appendChild(btn);

    if (isNext && skipPolicy !== 'disabled') {
      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.className = 'btn btn-xs btn-outline';
      skipBtn.textContent = 'Přeskočit';
      skipBtn.addEventListener('click', () => skipControl(ctrl.id));
      actions.appendChild(skipBtn);
    } else if (isSkipped && skipPolicy === 'allow-return-flagged') {
      const unskipBtn = document.createElement('button');
      unskipBtn.type = 'button';
      unskipBtn.className = 'btn btn-xs btn-outline';
      unskipBtn.textContent = 'Vrátit';
      unskipBtn.addEventListener('click', () => unskipControl(ctrl.id));
      actions.appendChild(unskipBtn);
    }

    item.append(info, actions);
    list.appendChild(item);
  });

  appendSpecialRow(activeRun.race.finish, 'finish', 'Cíl', 'C');
}

async function handlePhotoCaptured(file) {
  if (!file || !activeRun || pendingControlId === null) return;
  const ctrlId = pendingControlId;
  pendingControlId = null;
  const ctrl = activeRun.race.controls.find((c) => c.id === ctrlId);
  if (!ctrl) return;

  const skipPolicy = getSkipPolicy(activeRun.race);
  const existingCheckBefore = activeRun.checkins.find((c) => c.controlId === ctrl.id);
  if (!existingCheckBefore && getSkippedSet().has(ctrl.id) && skipPolicy === 'locked') {
    showToast('Tato kontrola byla nevratně přeskočena a nelze ji vyfotit.');
    return;
  }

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

    const existingIdx = activeRun.checkins.findIndex((c) => c.controlId === ctrl.id);
    const existingCheck = existingIdx >= 0 ? activeRun.checkins[existingIdx] : null;
    const outOfOrder = Boolean(existingCheck?.outOfOrder || isControlBypassed(ctrl.id));
    if (outOfOrder) {
      status = 'flagged';
      if (!gps.error && distanceM <= radius && accuracyM <= maxGoodAcc) {
        reason = `Mimo pořadí — po přeskočení (${distanceM} m, ±${accuracyM} m)`;
      } else {
        reason = `Mimo pořadí — po přeskočení; ${reason}`;
      }
    }

    const hasUpload = Boolean(getRaceUploadUrl(activeRun.race));
    const entry = {
      controlId: ctrl.id,
      controlCode: ctrl.code || `K${ctrl.id}`,
      controlName: cleanControlName(ctrl.name, null, ctrl.code || `K${ctrl.id}`, ctrl.id),
      capturedAt: new Date().toISOString(),
      lat: gps.error ? null : round6(gps.lat),
      lon: gps.error ? null : round6(gps.lon),
      accuracyM,
      distanceM,
      status,
      reason,
      outOfOrder,
      photoDataUrl,
      uploadId: makeUid(),
      uploadStatus: hasUpload ? 'pending' : 'local-only',
      uploadError: '',
      uploadCode: '',
      uploadAttempts: 0,
      driveUrl: ''
    };

    if (existingIdx >= 0) activeRun.checkins[existingIdx] = entry;
    else activeRun.checkins.push(entry);
    markBypassedSkips(ctrl.id);
    if (Array.isArray(activeRun.skippedIds) && activeRun.skippedIds.includes(ctrl.id)) {
      activeRun.skippedIds = activeRun.skippedIds.filter((id) => id !== ctrl.id);
    }

    await DB.set('activeRun', activeRun);
    renderRaceControls();
    renderRaceMarkers();
    updateRaceUploadBadge();

    const baseMsg = status === 'ok'
      ? `Kontrola uložena (OK, ${distanceM} m)`
      : `Uloženo k ověření: ${reason}`;
    showToast(hasUpload ? `${baseMsg} — odesílám pořadateli…` : baseMsg, 4000);

    if (hasUpload) {
      flushUploadQueue(false);
    }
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
  const skippedCount = getUncheckedSkippedControls().length;
  if (found < total) {
    const skippedNote = skippedCount > 0 ? ` (z toho ${skippedCount} přeskočených)` : '';
    const ok = confirm(`Máš ${found} z ${total} kontrol${skippedNote}. Opravdu chceš závod ukončit?`);
    if (!ok) return;
  }
  activeRun.finishedAt = new Date().toISOString();
  if (getRaceUploadUrl(activeRun.race)) {
    activeRun.finishUploadStatus = 'pending';
    activeRun.finishUploadError = '';
  }
  await DB.set('activeRun', activeRun);
  renderFinishView();
  showView('view-finish');
  if (getRaceUploadUrl(activeRun.race)) {
    flushUploadQueue(false);
  }
}

// =========================================================
// 9. Výsledková obrazovka, stav odeslání a sdílení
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

  $('finish-title').textContent = activeRun.race.title;
  $('finish-sub').textContent = `Běžec: ${activeRun.nickname} • ${new Date(activeRun.finishedAt).toLocaleString('cs-CZ')}`;
  $('stat-time').textContent = formatDuration(getRunDurationSec());
  $('stat-found').textContent = `${checkins.length}/${activeRun.race.controls.length}`;
  $('stat-ok').textContent = String(okCount);
  $('stat-flag').textContent = String(flagCount);

  renderFinishUploadStatus();
  renderFinishTableAndGallery();
}

function renderFinishUploadStatus() {
  const card = $('finish-upload-card');
  if (!activeRun || !getRaceUploadUrl(activeRun.race)) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');

  const total = activeRun.checkins.length;
  const uploaded = activeRun.checkins.filter((c) => c.uploadStatus === 'uploaded').length;
  const pending = getPendingCheckinsCount(activeRun);
  const badPin = activeRun.checkins.some((c) => c.uploadCode === 'BAD_PIN') || activeRun.finishUploadCode === 'BAD_PIN';
  const finishLeft = hasPendingFinishUpload(activeRun);
  const uploading = activeRun.checkins.some((c) => c.uploadStatus === 'uploading');

  const badge = $('finish-upload-badge');
  const text = $('finish-upload-status');
  const retryBtn = $('btn-retry-uploads');
  const pinWrap = $('finish-pin-wrap');

  pinWrap.classList.toggle('hidden', !badPin);
  if (badPin && !$('finish-pin').value) {
    $('finish-pin').value = activeRun.uploadPin || '';
  }

  if (uploading) {
    badge.className = 'badge badge-info';
    badge.textContent = 'Odesílám…';
    text.textContent = `Odesláno ${uploaded} z ${total} fotek. Počkej chvilku, ať se vše bezpečně nahraje.`;
    retryBtn.classList.add('hidden');
  } else if (pending === 0 && !finishLeft) {
    badge.className = 'badge badge-ok';
    badge.textContent = 'Vše odesláno';
    text.textContent = `Pořadateli dorazilo všech ${uploaded}/${total} fotek i cílový čas.`;
    retryBtn.classList.add('hidden');
  } else {
    badge.className = badPin ? 'badge badge-err' : 'badge badge-warn';
    badge.textContent = badPin ? 'Neplatný PIN' : `Zbývá ${pending} fotek`;
    text.textContent = badPin
      ? 'Odeslání bylo odmítnuto kvůli PINu. Zadej správný kód od pořadatele a klepni na Odeslat.'
      : `Odesláno ${uploaded}/${total} fotek${finishLeft ? ' (cílový souhrn ještě čeká)' : ''}. Až budeš mít signál, odešli zbytek.`;
    retryBtn.classList.remove('hidden');
    retryBtn.textContent = pending > 0 ? `Odeslat neodeslané fotky (${pending})` : 'Odeslat cílový souhrn';
  }
}

function renderFinishTableAndGallery() {
  if (!activeRun) return;
  const checkins = getSortedCheckins();
  const startMs = new Date(activeRun.startedAt).getTime();

  const tbody = $('finish-table-body');
  tbody.innerHTML = '';
  let prevMs = startMs;
  checkins.forEach((c) => {
    const ms = new Date(c.capturedAt).getTime();
    const tr = document.createElement('tr');
    const gpsText = c.distanceM !== null ? `${c.distanceM} m (±${c.accuracyM} m)` : 'Bez GPS';
    const upTag = getUploadTagInfo(c);
    tr.innerHTML = `
      <td>${formatCodeNameHtml(c.controlCode, c.controlName, null, c.controlId)}${upTag ? `<div class="tiny ${upTag.cls}">${escapeHtml(upTag.text)}</div>` : ''}</td>
      <td class="mono">${formatDuration((ms - startMs) / 1000)}</td>
      <td class="mono">${formatDuration((ms - prevMs) / 1000)}</td>
      <td>${escapeHtml(gpsText)}</td>
      <td><span class="badge ${c.status === 'ok' ? 'badge-ok' : 'badge-warn'}">${c.status === 'ok' ? 'OK' : 'Ověřit'}</span>${c.outOfOrder ? '<div class="tiny text-warn">Mimo pořadí</div>' : ''}</td>
    `;
    tbody.appendChild(tr);
    prevMs = ms;
  });

  getUncheckedSkippedControls().forEach(({ ctrl, idx }) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${formatCodeNameHtml(ctrl.code || 'K' + (idx + 1), ctrl.name, idx + 1, ctrl.id)}</td>
      <td class="mono">—</td>
      <td class="mono">—</td>
      <td>—</td>
      <td><span class="badge badge-muted">Přeskočeno</span></td>
    `;
    tbody.appendChild(tr);
  });

  const gallery = $('finish-gallery');
  gallery.innerHTML = '';
  checkins.forEach((c) => {
    const card = document.createElement('div');
    card.className = 'photo-card';
    const upTag = getUploadTagInfo(c);
    const driveHtml = c.driveUrl && isValidHttpsUrl(c.driveUrl)
      ? `<a class="drive-link" href="${escapeHtml(c.driveUrl)}" target="_blank" rel="noopener">Otevřít na Drive ↗</a>`
      : '';
    card.innerHTML = `
      <img src="${c.photoDataUrl}" alt="${escapeHtml(c.controlCode)}">
      <div class="photo-meta">
        <strong>${escapeHtml(c.controlCode)}</strong>
        <span class="badge ${c.status === 'ok' ? 'badge-ok' : 'badge-warn'}">${c.status === 'ok' ? 'OK' : '⚠️'}</span>
        <div class="muted">${escapeHtml(c.reason)}</div>
        ${upTag ? `<div class="tiny ${upTag.cls}">${escapeHtml(upTag.text)}</div>` : ''}
        ${driveHtml}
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
    lines.push(`${formatCheckinLabel(c)}: ${formatDuration((ms - startMs) / 1000)} (+${formatDuration((ms - prevMs) / 1000)}) — ${mark}`);
    prevMs = ms;
  });
  const skippedCtrls = getUncheckedSkippedControls();
  if (skippedCtrls.length > 0) {
    lines.push(`Přeskočené: ${skippedCtrls.map(({ ctrl, idx }) => ctrl.code || `K${idx + 1}`).join(', ')}`);
  }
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
      <td>${formatCodeNameHtml(c.controlCode, c.controlName, null, c.controlId)}</td>
      <td>${formatDuration((ms - startMs) / 1000)}</td>
      <td>+${split}</td>
      <td>${c.distanceM !== null ? `${c.distanceM} m (±${c.accuracyM} m)` : '—'}<br><small>${escapeHtml(coords)}</small></td>
      <td style="color:${c.status === 'ok' ? '#16a34a' : '#d97706'};font-weight:700">${c.status === 'ok' ? 'OK' : 'OVĚŘIT'}<br><small>${escapeHtml(c.reason)}</small></td>
    </tr>`;
  }).join('');

  const skippedRows = getUncheckedSkippedControls().map(({ ctrl, idx }) => `<tr>
      <td>${formatCodeNameHtml(ctrl.code || 'K' + (idx + 1), ctrl.name, idx + 1, ctrl.id)}</td>
      <td>—</td>
      <td>—</td>
      <td>—</td>
      <td style="color:#64748b;font-weight:700">PŘESKOČENO</td>
    </tr>`).join('');

  const cards = checkins.map((c) => `
    <div style="border:1px solid #cbd5e1;border-radius:10px;overflow:hidden;background:#fff">
      <img src="${c.photoDataUrl}" style="width:100%;display:block;max-height:360px;object-fit:cover" alt="${escapeHtml(c.controlCode)}">
      <div style="padding:10px"><strong>${escapeHtml(formatCheckinLabel(c))}</strong> — ${escapeHtml(c.status === 'ok' ? 'OK' : '⚠️ ' + c.reason)}</div>
    </div>`).join('');

  return `<!doctype html><html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Výsledek – ${escapeHtml(activeRun.nickname)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:860px;margin:0 auto;padding:18px;background:#f8fafc;color:#0f172a}
table{width:100%;border-collapse:collapse;background:#fff;margin:16px 0}th,td{border:1px solid #e2e8f0;padding:8px;text-align:left;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}</style></head><body>
<h1>${escapeHtml(activeRun.race.title)}</h1>
<p><strong>Běžec:</strong> ${escapeHtml(activeRun.nickname)} | <strong>Celkový čas:</strong> ${formatDuration(getRunDurationSec())} | <strong>Kontroly:</strong> ${checkins.length}/${activeRun.race.controls.length}</p>
<p><small>Dokončeno: ${escapeHtml(new Date(activeRun.finishedAt).toLocaleString('cs-CZ'))}</small></p>
<table><thead><tr><th>Kontrola</th><th>Čas</th><th>Mezičas</th><th>GPS</th><th>Stav</th></tr></thead><tbody>${rows}${skippedRows}</tbody></table>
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
// 10. Editor trati (Mapy.com / Leaflet + Drive + GitHub API)
// =========================================================
function openEditor() {
  showView('view-editor');
  syncEditorInputs();
  renderEditorMapAndList();
}

function loadCurrentIntoEditor() {
  if (!currentRace) {
    showToast('Zatím není žádný závod uložený.');
    return;
  }
  editorState.title = currentRace.title;
  editorState.code = currentRace.code;
  editorState.mode = currentRace.mode || 'ordered';
  editorState.skipPolicy = getSkipPolicy(currentRace);
  editorState.mapSource = isRaceOnline(currentRace) ? 'online-mapy' : 'offline-image';
  if (currentRace.mapyApiKey) editorState.mapyApiKey = currentRace.mapyApiKey;
  editorState.mapyLayer = currentRace.mapyLayer || 'outdoor';
  editorState.defaultRadiusMeters = currentRace.defaultRadiusMeters || 30;
  editorState.showPlayerGps = currentRace.showPlayerGps !== false;
  editorState.uploadUrl = currentRace.uploadUrl || '';
  editorState.uploadPinRequired = currentRace.uploadPinRequired !== false;
  editorState.mapFile = currentRace.mapFile || 'mapa.jpg';
  editorState.mapDataUrl = currentMapDataUrl || null;
  editorState.bounds = currentRace.bounds ? JSON.parse(JSON.stringify(currentRace.bounds)) : null;
  editorState.start = normalizePoint(currentRace.start, 'Start');
  editorState.finish = normalizePoint(currentRace.finish, 'Cíl');
  editorState.controls = JSON.parse(JSON.stringify(currentRace.controls || []));
  editorState.calA = null;
  editorState.calB = null;
  syncEditorInputs();
  if (editorState.mapSource === 'offline-image' && editorState.mapDataUrl) {
    editorMap.setImage(editorState.mapDataUrl, () => renderEditorMapAndList());
  }
  renderEditorMapAndList();
  showToast('Aktuální závod načten do editoru.');
}

function ensureEditorLeaflet(forceTiles = false) {
  if (!window.L) {
    $('ed-leaflet-status').textContent = 'Leaflet nelze načíst (jsi offline)';
    $('ed-leaflet-status').className = 'badge badge-warn';
    return;
  }

  if (!edLeaflet) {
    edLeaflet = L.map('ed-leaflet-map', { zoomControl: true }).setView([49.8, 15.5], 8);
    edLeafletMarkers = L.layerGroup().addTo(edLeaflet);
    edLeaflet.on('click', (e) => {
      if (editorState.mapSource !== 'online-mapy') return;
      placeEditorPoint(e.latlng.lat, e.latlng.lng);
    });
  }

  const key = editorState.mapyApiKey.trim();
  const layer = editorState.mapyLayer || 'outdoor';
  const sig = `${layer}::${key}`;

  if (key && (forceTiles || sig !== edLeafletKeySig)) {
    if (edLeafletTiles) edLeaflet.removeLayer(edLeafletTiles);
    edLeafletTiles = buildMapyTileLayer(layer, key, () => {
      $('ed-leaflet-status').textContent = 'Chyba načtení dlaždic — zkontroluj API klíč / referer';
      $('ed-leaflet-status').className = 'badge badge-warn';
      showToast('Mapy.com odmítly načíst dlaždice. Ověř API klíč a HTTP referer.', 5000);
    }).addTo(edLeaflet);
    edLeafletKeySig = sig;
    $('ed-leaflet-status').textContent = `Živá mapa aktivní (${layer})`;
    $('ed-leaflet-status').className = 'badge badge-ok';
  } else if (!key) {
    $('ed-leaflet-status').textContent = 'Zadej API klíč a klepni na Načíst mapu';
    $('ed-leaflet-status').className = 'badge badge-muted';
  }

  setTimeout(() => {
    edLeaflet.invalidateSize();
    if (forceTiles) {
      const pts = getAllRaceLatLngs(editorState);
      if (pts.length === 1) edLeaflet.setView(pts[0], 15);
      else if (pts.length > 1) edLeaflet.fitBounds(pts, { padding: [40, 40], maxZoom: 16 });
    }
  }, 60);
}

function placeEditorPoint(lat, lon) {
  if (editorState.tool === 'start') {
    const prev = editorState.start;
    editorState.start = {
      name: prev?.name || 'Start',
      hint: prev?.hint || '',
      lat: round6(lat),
      lon: round6(lon)
    };
    renderEditorMapAndList();
    setEditorTool('control');
    showToast('Start umístěn — můžeš ho přetáhnout nebo upravit v seznamu.');
    return;
  }
  if (editorState.tool === 'finish') {
    const prev = editorState.finish;
    editorState.finish = {
      name: prev?.name || 'Cíl',
      hint: prev?.hint || '',
      lat: round6(lat),
      lon: round6(lon)
    };
    renderEditorMapAndList();
    setEditorTool('control');
    showToast('Cíl umístěn — můžeš ho přetáhnout nebo upravit v seznamu.');
    return;
  }
  addEditorControl(lat, lon);
}

function addEditorControl(lat, lon) {
  const nextId = editorState.controls.reduce((m, c) => Math.max(m, c.id), 0) + 1;
  editorState.controls.push({
    id: nextId,
    code: `K${nextId}`,
    name: '',
    hint: '',
    lat: round6(lat),
    lon: round6(lon)
  });
  renderEditorMapAndList();
}

function syncSkipPolicyUi() {
  const isOrdered = editorState.mode === 'ordered';
  $('ed-skip-policy-wrap').classList.toggle('hidden', !isOrdered);
  const policy = editorState.skipPolicy || 'locked';
  $('ed-skip-policy').value = policy;
  $('ed-skip-policy-hint').textContent = SKIP_POLICY_HINTS[policy] || SKIP_POLICY_HINTS.locked;
}

function syncEditorInputs() {
  $('ed-title').value = editorState.title;
  $('ed-code').value = editorState.code;
  $('ed-mode').value = editorState.mode;
  syncSkipPolicyUi();
  $('ed-map-source').value = editorState.mapSource;
  $('ed-api-key').value = editorState.mapyApiKey;
  $('ed-map-layer').value = editorState.mapyLayer;
  $('ed-radius').value = editorState.defaultRadiusMeters;
  $('ed-map-file').value = editorState.mapFile;
  $('ed-show-gps').checked = editorState.showPlayerGps;
  $('ed-upload-url').value = editorState.uploadUrl;
  $('ed-upload-pin-required').checked = editorState.uploadPinRequired;
  $('ed-gh-repo').value = editorState.ghRepo;
  $('ed-gh-branch').value = editorState.ghBranch;
  $('ed-gh-token').value = editorState.ghToken;

  const isOnline = editorState.mapSource === 'online-mapy';
  $('ed-section-online').classList.toggle('hidden', !isOnline);
  $('ed-section-offline').classList.toggle('hidden', isOnline);
  $('ed-map-file-wrap').classList.toggle('hidden', isOnline);
  $('ed-gh-upload-map-wrap').classList.toggle('hidden', isOnline);
  $('btn-ed-export-bundle').classList.toggle('hidden', isOnline);

  $('ed-leaflet-map').classList.toggle('hidden', !isOnline);
  $('ed-map-stage').classList.toggle('hidden', isOnline);

  $('ed-controls-tip').textContent = isOnline
    ? 'Zvol Start, + Kontrola nebo Cíl a klikni do živé mapy Mapy.com. Značky můžeš přetáhnout.'
    : 'Po kalibraci zvol Start, + Kontrola nebo Cíl a klikej přímo do obrázku mapy.';
  setEditorTool(editorState.tool || 'control');

  if (isOnline) {
    ensureEditorLeaflet(false);
  } else {
    if (editorState.mapDataUrl) {
      $('ed-map-status').textContent = `Mapa připravena (${editorState.mapFile})`;
      $('ed-map-status').className = 'badge badge-ok';
      if ($('ed-map-img').src !== editorState.mapDataUrl) {
        editorMap.setImage(editorState.mapDataUrl, () => renderEditorMapAndList());
      } else {
        requestAnimationFrame(() => editorMap.fit());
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
}

function setEditorTool(tool) {
  editorState.tool = tool;
  $('btn-mode-cal-a').classList.toggle('active', tool === 'calA');
  $('btn-mode-cal-b').classList.toggle('active', tool === 'calB');
  $('btn-mode-control').classList.toggle('active', tool === 'control');
  $('btn-place-start').classList.toggle('active', tool === 'start');
  $('btn-place-control').classList.toggle('active', tool === 'control');
  $('btn-place-finish').classList.toggle('active', tool === 'finish');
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
  } else if (editorState.tool === 'control' || editorState.tool === 'start' || editorState.tool === 'finish') {
    if (!isValidBounds(editorState.bounds)) {
      showToast('Nejdřív zkalibruj 2 body mapy (A a B).');
      return;
    }
    const { lat, lon } = fracToGps(fx, fy, editorState.bounds);
    placeEditorPoint(lat, lon);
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
  // 1. Offline obrázek markery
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
    const addEdSpecialOffline = (pt, type, fallbackLabel) => {
      if (!isValidPoint(pt)) return;
      const { fx, fy } = gpsToFrac(Number(pt.lat), Number(pt.lon), editorState.bounds);
      const m = document.createElement('button');
      m.type = 'button';
      m.className = `map-marker ${type}-marker`;
      m.innerHTML = getPointMarkerHtml(type);
      m.setAttribute('aria-label', fallbackLabel);
      m.style.left = `${fx * 100}%`;
      m.style.top = `${fy * 100}%`;
      m.addEventListener('click', (e) => {
        e.stopPropagation();
        showToast(`${fallbackLabel}: ${pt.name || fallbackLabel}`);
      });
      layer.appendChild(m);
    };
    addEdSpecialOffline(editorState.start, 'start', 'Start');
    addEdSpecialOffline(editorState.finish, 'finish', 'Cíl');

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
        showToast(formatControlLabel(ctrl, idx));
      });
      layer.appendChild(m);
    });
  }

  // 2. Leaflet markery (draggable)
  if (edLeaflet && edLeafletMarkers && window.L) {
    edLeafletMarkers.clearLayers();

    const addEdSpecialLeaflet = (key, fallbackLabel) => {
      const pt = editorState[key];
      if (!isValidPoint(pt)) return;
      const icon = L.divIcon({
        className: '',
        html: `<div class="map-marker ${key}-marker leaflet-special-marker">${getPointMarkerHtml(key)}</div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });
      const marker = L.marker([Number(pt.lat), Number(pt.lon)], { icon, draggable: true, zIndexOffset: 200 });
      marker.on('dragend', () => {
        const ll = marker.getLatLng();
        editorState[key].lat = round6(ll.lat);
        editorState[key].lon = round6(ll.lng);
        renderEditorMapAndList();
      });
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        showToast(`${fallbackLabel}: ${pt.name || fallbackLabel} (přetažením posuneš)`);
      });
      marker.addTo(edLeafletMarkers);
    };
    addEdSpecialLeaflet('start', 'Start');
    addEdSpecialLeaflet('finish', 'Cíl');

    editorState.controls.forEach((ctrl, idx) => {
      const icon = L.divIcon({
        className: '',
        html: `<div class="map-marker leaflet-ctrl-marker">${idx + 1}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });
      const marker = L.marker([ctrl.lat, ctrl.lon], { icon, draggable: true });
      marker.on('dragend', () => {
        const ll = marker.getLatLng();
        ctrl.lat = round6(ll.lat);
        ctrl.lon = round6(ll.lng);
        renderEditorMapAndList();
      });
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        showToast(`${formatControlLabel(ctrl, idx)} (přetažením posuneš)`);
      });
      marker.addTo(edLeafletMarkers);
    });
  }

  // 3. Seznam Startu, kontrol a Cíle v panelu
  $('ed-controls-count').textContent = String(editorState.controls.length);
  const list = $('ed-controls-list');
  list.innerHTML = '';

  const appendEdSpecialCard = (key, fallbackLabel, badgeText) => {
    const pt = editorState[key];
    if (!isValidPoint(pt)) return;
    const card = document.createElement('div');
    card.className = `ed-ctrl-card is-${key}`;
    card.innerHTML = `
      <div class="ed-ctrl-top">
        <button type="button" class="btn-link-inline" data-focus-sp="${key}">${badgeText}</button>
        <button type="button" class="btn btn-outline btn-sm" data-del-sp="${key}">Smazat</button>
      </div>
      <input type="text" placeholder="Název (${escapeHtml(fallbackLabel)})" value="${escapeHtml(pt.name || fallbackLabel)}" data-name-sp="${key}">
      <input type="text" placeholder="Nápověda / popis (volitelná)" value="${escapeHtml(pt.hint || '')}" data-hint-sp="${key}">
      <span class="muted tiny mono">${Number(pt.lat).toFixed(6)}, ${Number(pt.lon).toFixed(6)}</span>
    `;
    card.querySelector('[data-focus-sp]').addEventListener('click', () => {
      if (editorState.mapSource === 'online-mapy' && edLeaflet) {
        edLeaflet.setView([Number(pt.lat), Number(pt.lon)], Math.max(edLeaflet.getZoom(), 16));
      } else if (isValidBounds(editorState.bounds)) {
        const { fx, fy } = gpsToFrac(Number(pt.lat), Number(pt.lon), editorState.bounds);
        editorMap.centerOnFrac(fx, fy);
      }
    });
    card.querySelector('[data-del-sp]').addEventListener('click', () => {
      editorState[key] = null;
      renderEditorMapAndList();
    });
    card.querySelector('[data-name-sp]').addEventListener('input', (e) => { editorState[key].name = e.target.value; });
    card.querySelector('[data-hint-sp]').addEventListener('input', (e) => { editorState[key].hint = e.target.value; });
    list.appendChild(card);
  };

  appendEdSpecialCard('start', 'Start', '△ Start');

  editorState.controls.forEach((ctrl, idx) => {
    const card = document.createElement('div');
    card.className = 'ed-ctrl-card';
    card.innerHTML = `
      <div class="ed-ctrl-top">
        <button type="button" class="btn-link-inline" data-focus="${ctrl.id}">#${idx + 1} (${escapeHtml(ctrl.code)})</button>
        <button type="button" class="btn btn-outline btn-sm" data-del="${ctrl.id}">Smazat</button>
      </div>
      <input type="text" placeholder="Název místa (volitelné)" value="${escapeHtml(ctrl.name)}" data-name="${ctrl.id}">
      <input type="text" placeholder="Nápověda (volitelná)" value="${escapeHtml(ctrl.hint)}" data-hint="${ctrl.id}">
      <span class="muted tiny mono">${ctrl.lat.toFixed(6)}, ${ctrl.lon.toFixed(6)}</span>
    `;
    card.querySelector('[data-focus]').addEventListener('click', () => {
      if (editorState.mapSource === 'online-mapy' && edLeaflet) {
        edLeaflet.setView([ctrl.lat, ctrl.lon], Math.max(edLeaflet.getZoom(), 16));
      } else if (isValidBounds(editorState.bounds)) {
        const { fx, fy } = gpsToFrac(ctrl.lat, ctrl.lon, editorState.bounds);
        editorMap.centerOnFrac(fx, fy);
      }
    });
    card.querySelector('[data-del]').addEventListener('click', () => {
      editorState.controls = editorState.controls.filter((c) => c.id !== ctrl.id);
      renderEditorMapAndList();
    });
    card.querySelector('[data-name]').addEventListener('input', (e) => { ctrl.name = e.target.value; });
    card.querySelector('[data-hint]').addEventListener('input', (e) => { ctrl.hint = e.target.value; });
    list.appendChild(card);
  });

  appendEdSpecialCard('finish', 'Cíl', '◎ Cíl');
}

function buildRacePayload() {
  editorState.title = $('ed-title').value.trim() || 'Orientační běh';
  editorState.code = $('ed-code').value.trim() || 'TRAT-1';
  editorState.mode = $('ed-mode').value;
  editorState.skipPolicy = $('ed-skip-policy').value || 'locked';
  editorState.mapSource = $('ed-map-source').value;
  editorState.mapyApiKey = $('ed-api-key').value.trim();
  editorState.mapyLayer = $('ed-map-layer').value;
  editorState.defaultRadiusMeters = Math.max(5, Math.min(200, Number($('ed-radius').value) || 30));
  editorState.showPlayerGps = $('ed-show-gps').checked;
  editorState.uploadUrl = $('ed-upload-url').value.trim();
  editorState.uploadPinRequired = $('ed-upload-pin-required').checked;
  editorState.mapFile = $('ed-map-file').value.trim() || 'mapa.jpg';

  if (editorState.uploadUrl && !isValidHttpsUrl(editorState.uploadUrl)) {
    showToast('URL pro Google Apps Script musí začínat https://');
    return null;
  }

  if (editorState.controls.length === 0) {
    showToast('Přidej na mapu aspoň jednu kontrolu.');
    return null;
  }

  const uploadMeta = editorState.uploadUrl
    ? {
        uploadUrl: editorState.uploadUrl,
        uploadPinRequired: editorState.uploadPinRequired
      }
    : {};

  const startFinishMeta = {};
  if (isValidPoint(editorState.start)) {
    startFinishMeta.start = normalizePoint(editorState.start, 'Start');
  }
  if (isValidPoint(editorState.finish)) {
    startFinishMeta.finish = normalizePoint(editorState.finish, 'Cíl');
  }

  const cleanedControls = editorState.controls.map((c, idx) => ({
    ...c,
    name: cleanControlName(c.name, idx + 1, c.code, c.id)
  }));

  if (editorState.mapSource === 'online-mapy') {
    if (!editorState.mapyApiKey) {
      showToast('Vlož svůj API klíč z developer.mapy.com.');
      return null;
    }
    return {
      code: editorState.code,
      title: editorState.title,
      mode: editorState.mode,
      skipPolicy: editorState.mode === 'ordered' ? editorState.skipPolicy : 'disabled',
      mapSource: 'online-mapy',
      mapyApiKey: editorState.mapyApiKey,
      mapyLayer: editorState.mapyLayer,
      showPlayerGps: editorState.showPlayerGps,
      defaultRadiusMeters: editorState.defaultRadiusMeters,
      ...uploadMeta,
      ...startFinishMeta,
      controls: cleanedControls,
      updatedAt: new Date().toISOString()
    };
  }

  if (!editorState.mapDataUrl) {
    showToast('Nejdřív nahraj obrázek mapy.');
    return null;
  }
  if (!isValidBounds(editorState.bounds)) {
    showToast('Nejdřív mapu zkalibruj (2 body A a B).');
    return null;
  }
  if (editorState.mapFile.includes('..') || editorState.mapFile.startsWith('/')) {
    showToast('Neplatný název souboru mapy (použij např. mapa.jpg).');
    return null;
  }
  return {
    code: editorState.code,
    title: editorState.title,
    mode: editorState.mode,
    skipPolicy: editorState.mode === 'ordered' ? editorState.skipPolicy : 'disabled',
    mapSource: 'offline-image',
    showPlayerGps: editorState.showPlayerGps,
    defaultRadiusMeters: editorState.defaultRadiusMeters,
    mapFile: editorState.mapFile,
    bounds: editorState.bounds,
    ...uploadMeta,
    ...startFinishMeta,
    controls: cleanedControls,
    updatedAt: new Date().toISOString()
  };
}

async function publishRaceToGitHub() {
  const payload = buildRacePayload();
  if (!payload) return;

  const repo = normalizeGitHubRepo($('ed-gh-repo').value);
  const branch = $('ed-gh-branch').value.trim() || 'main';
  const token = $('ed-gh-token').value.trim();

  if (!repo) {
    showToast('Zadej repozitář ve tvaru vlastnik/nazev (např. sajmon1tram/Orientacni_beh).');
    return;
  }
  if (!token) {
    showToast('Vlož Fine-grained GitHub token (uloží se jen lokálně v tomto prohlížeči).');
    return;
  }

  editorState.ghRepo = repo;
  editorState.ghBranch = branch;
  editorState.ghToken = token;
  writeLocal(STORAGE_KEYS.ghRepo, repo);
  writeLocal(STORAGE_KEYS.ghBranch, branch);
  writeLocal(STORAGE_KEYS.ghToken, token);

  const badge = $('ed-gh-status');
  badge.className = 'badge badge-info';
  badge.textContent = 'Nahrávám na GitHub…';

  setBusy('Nahrávám závod rovnou na GitHub…');
  try {
    const uploadMap = payload.mapSource === 'offline-image' && $('ed-gh-upload-map').checked;
    if (uploadMap) {
      const imgB64 = dataUrlToBase64(editorState.mapDataUrl);
      if (!imgB64) throw new Error('Chybí data obrázku mapy.');
      if (imgB64.length > 25 * 1024 * 1024) {
        throw new Error('Obrázek mapy je příliš velký (nad ~18 MB) — zmenši ho před nahráním.');
      }
      setBusy(`Nahrávám obrázek mapy (${payload.mapFile}) na GitHub…`);
      await githubPutFile({
        repo,
        branch,
        token,
        path: payload.mapFile,
        base64Content: imgB64,
        message: `Aktualizace mapy ${payload.mapFile} (${payload.code})`
      });
    }

    setBusy('Nahrávám race.json na GitHub…');
    const jsonStr = JSON.stringify(payload, null, 2);
    await githubPutFile({
      repo,
      branch,
      token,
      path: 'race.json',
      base64Content: utf8ToBase64(jsonStr),
      message: `Aktualizace race.json (${payload.code})`
    });

    // Uložit i lokálně pro okamžitý test bez čekání
    currentRace = payload;
    if (payload.mapSource === 'offline-image') {
      currentMapDataUrl = editorState.mapDataUrl;
      await DB.set('mapDataUrl', currentMapDataUrl);
    }
    await DB.set('raceConfig', currentRace);

    badge.className = 'badge badge-ok';
    badge.textContent = uploadMap
      ? `✅ Nahráno (${payload.mapFile} + race.json). Pages se obnoví cca za 30–60 s.`
      : '✅ race.json nahrán! GitHub Pages se obnoví cca za 30–60 s.';
    showToast('Závod byl úspěšně publikován na GitHub!', 4500);
  } catch (err) {
    badge.className = 'badge badge-err';
    badge.textContent = err.message || 'Nahrání na GitHub selhalo';
    showToast(err.message || 'Nahrání na GitHub selhalo.', 5000);
  } finally {
    setBusy(null);
  }
}

// =========================================================
// 11. Propojení událostí tlačítek
// =========================================================
function bindEvents() {
  $('nickname').addEventListener('input', renderHome);
  $('upload-pin').addEventListener('input', renderHome);
  $('btn-refresh-race').addEventListener('click', () => fetchHostedRace(true));
  $('btn-start').addEventListener('click', startNewRun);
  $('btn-resume').addEventListener('click', () => {
    if (activeRun && !activeRun.finishedAt) openRaceView();
  });
  $('btn-open-editor').addEventListener('click', openEditor);

  window.addEventListener('online', () => {
    if (activeRun && (getPendingCheckinsCount(activeRun) > 0 || hasPendingFinishUpload(activeRun))) {
      showToast('Signál obnoven — odesílám čekající fotky…');
      flushUploadQueue(false);
    }
  });

  $('btn-import-race').addEventListener('click', () => $('import-race-input').click());
  $('import-race-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const cfg = JSON.parse(await file.text());
      const online = isRaceOnline(cfg);
      if (!Array.isArray(cfg.controls) || (!online && !isValidBounds(cfg.bounds))) {
        throw new Error('Soubor není platný závod.');
      }
      if (online) {
        if (!String(cfg.mapyApiKey || '').trim()) throw new Error('V online souboru chybí mapyApiKey.');
        currentRace = { ...cfg };
        await DB.set('raceConfig', currentRace);
        renderHome();
        showToast('Online závod načten.');
        return;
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
  $('upload-badge').addEventListener('click', () => flushUploadQueue(true));
  $('btn-r-zoom-in').addEventListener('click', () => {
    if (isRaceOnline(activeRun?.race)) raceLeaflet?.zoomIn();
    else raceMap.zoomCenter(1.3);
  });
  $('btn-r-zoom-out').addEventListener('click', () => {
    if (isRaceOnline(activeRun?.race)) raceLeaflet?.zoomOut();
    else raceMap.zoomCenter(1 / 1.3);
  });
  $('btn-r-fit').addEventListener('click', () => {
    if (isRaceOnline(activeRun?.race)) fitRaceLeafletToControls();
    else raceMap.fit();
  });
  $('btn-r-gps').addEventListener('click', () => {
    if (!activeRun?.race?.showPlayerGps) {
      showToast('V tomto závodu je GPS poloha na mapě vypnutá.');
      return;
    }
    if (!lastGps) {
      showToast('Čekám na GPS signál…');
      return;
    }
    if (isRaceOnline(activeRun?.race)) {
      raceLeaflet?.setView([lastGps.lat, lastGps.lon], Math.max(raceLeaflet.getZoom(), 16));
    } else {
      const { fx, fy } = gpsToFrac(lastGps.lat, lastGps.lon, activeRun.race.bounds);
      raceMap.centerOnFrac(fx, fy);
    }
  });
  $('btn-wakelock').addEventListener('click', toggleWakeLock);
  $('btn-toggle-drawer').addEventListener('click', () => {
    $('race-drawer').classList.toggle('collapsed');
    setTimeout(() => {
      if (isRaceOnline(activeRun?.race)) raceLeaflet?.invalidateSize();
      else raceMap.fit();
    }, 60);
  });
  $('btn-finish-run').addEventListener('click', finishRun);
  $('camera-input').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) handlePhotoCaptured(file);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && $('view-race').classList.contains('active') && $('btn-wakelock').classList.contains('active')) {
      navigator.wakeLock?.request('screen').then((wl) => { wakeLock = wl; }).catch(() => {});
    }
  });

  // Cíl a sdílení
  $('btn-retry-uploads').addEventListener('click', async () => {
    if (!activeRun) return;
    if (!$('finish-pin-wrap').classList.contains('hidden')) {
      activeRun.uploadPin = $('finish-pin').value.trim();
      activeRun.finishUploadCode = '';
      await DB.set('activeRun', activeRun);
    }
    flushUploadQueue(true);
  });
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
    const safeRun = { ...activeRun };
    delete safeRun.uploadPin;
    downloadFile(getReportFilename('json'), JSON.stringify(safeRun, null, 2), 'application/json');
  });
  $('btn-new-run').addEventListener('click', async () => {
    const pending = getPendingCheckinsCount(activeRun);
    const finishPending = hasPendingFinishUpload(activeRun);
    if (pending > 0 || finishPending) {
      const ok = confirm(`Ještě nebylo odesláno pořadateli (${pending} fotek${finishPending ? ' + cílový souhrn' : ''}). Opravdu chceš data smazat a vrátit se na úvod?`);
      if (!ok) return;
    }
    activeRun = null;
    await DB.del('activeRun');
    renderHome();
    showView('view-home');
  });

  // Editor
  $('btn-ed-back').addEventListener('click', () => { renderHome(); showView('view-home'); });
  $('btn-ed-load-current').addEventListener('click', loadCurrentIntoEditor);
  $('ed-mode').addEventListener('change', (e) => {
    editorState.mode = e.target.value;
    syncSkipPolicyUi();
  });
  $('ed-skip-policy').addEventListener('change', (e) => {
    editorState.skipPolicy = e.target.value;
    syncSkipPolicyUi();
  });
  $('ed-map-source').addEventListener('change', (e) => {
    editorState.mapSource = e.target.value;
    syncEditorInputs();
    renderEditorMapAndList();
  });

  $('btn-ed-apply-key').addEventListener('click', () => {
    editorState.mapyApiKey = $('ed-api-key').value.trim();
    editorState.mapyLayer = $('ed-map-layer').value;
    if (!editorState.mapyApiKey) {
      showToast('Vlož svůj API klíč z developer.mapy.com.');
      return;
    }
    writeLocal(STORAGE_KEYS.mapyApiKey, editorState.mapyApiKey);
    ensureEditorLeaflet(true);
    renderEditorMapAndList();
  });

  $('ed-map-layer').addEventListener('change', () => {
    editorState.mapyLayer = $('ed-map-layer').value;
    if (editorState.mapyApiKey.trim()) {
      ensureEditorLeaflet(true);
    }
  });

  $('btn-ed-locate').addEventListener('click', async () => {
    setBusy('Zjišťuji polohu…');
    const gps = await getFreshGps(12000);
    setBusy(null);
    if (gps.error) {
      showToast(`Polohu se nepodařilo zjistit: ${gps.error}`);
      return;
    }
    ensureEditorLeaflet(false);
    edLeaflet?.setView([gps.lat, gps.lon], 15);
  });

  $('btn-mode-cal-a').addEventListener('click', () => setEditorTool('calA'));
  $('btn-mode-cal-b').addEventListener('click', () => setEditorTool('calB'));
  $('btn-mode-control').addEventListener('click', () => setEditorTool('control'));
  $('btn-place-start').addEventListener('click', () => {
    setEditorTool('start');
    showToast('Klikni do mapy pro umístění Startu.');
  });
  $('btn-place-control').addEventListener('click', () => setEditorTool('control'));
  $('btn-place-finish').addEventListener('click', () => {
    setEditorTool('finish');
    showToast('Klikni do mapy pro umístění Cíle.');
  });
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

  // Test spojení na Google Apps Script a odkaz s PINem
  $('btn-ed-test-upload').addEventListener('click', async () => {
    const url = $('ed-upload-url').value.trim();
    const pin = $('ed-upload-pin-helper').value.trim();
    const status = $('ed-upload-status');
    if (!isValidHttpsUrl(url)) {
      status.className = 'badge badge-err';
      status.textContent = 'Vlož platnou HTTPS adresu Apps Scriptu.';
      return;
    }
    status.className = 'badge badge-info';
    status.textContent = 'Testuji spojení…';
    try {
      await postToAppsScript(url, { action: 'ping', pin }, 15000);
      status.className = 'badge badge-ok';
      status.textContent = '✅ Spojení i PIN fungují správně!';
      showToast('Google Apps Script odpověděl OK.');
    } catch (err) {
      status.className = 'badge badge-err';
      status.textContent = err.message || 'Spojení selhalo';
      showToast(err.message || 'Spojení selhalo', 5000);
    }
  });

  $('btn-ed-copy-pin-link').addEventListener('click', async () => {
    const pin = $('ed-upload-pin-helper').value.trim();
    const base = window.location.origin + window.location.pathname;
    const link = pin ? `${base}?pin=${encodeURIComponent(pin)}` : base;
    try {
      await navigator.clipboard.writeText(link);
      showToast(pin ? 'Odkaz s předvyplněným PINem zkopírován!' : 'Základní odkaz zkopírován.');
    } catch {
      prompt('Zkopíruj odkaz pro běžce:', link);
    }
  });

  // GitHub přímé publikování & ruční export
  $('btn-ed-publish-gh').addEventListener('click', publishRaceToGitHub);

  $('btn-ed-export-gh').addEventListener('click', () => {
    const payload = buildRacePayload();
    if (!payload) return;
    downloadFile('race.json', JSON.stringify(payload, null, 2), 'application/json');
    if (payload.mapSource === 'online-mapy') {
      showToast('Staženo! Nahraj race.json na GitHub — obrázek mapy není potřeba.', 5000);
    } else {
      showToast(`Staženo! Nahraj na GitHub race.json a vedle něj ${payload.mapFile}.`, 5000);
    }
  });

  $('btn-ed-export-bundle').addEventListener('click', async () => {
    const payload = buildRacePayload();
    if (!payload || payload.mapSource === 'online-mapy') return;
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
    if (payload.mapSource === 'offline-image') {
      currentMapDataUrl = editorState.mapDataUrl;
      await DB.set('mapDataUrl', currentMapDataUrl);
    }
    await DB.set('raceConfig', currentRace);
    const pinHelper = $('ed-upload-pin-helper').value.trim();
    if (pinHelper && !$('upload-pin').value) $('upload-pin').value = pinHelper;
    renderHome();
    showView('view-home');
    showToast('Závod je uložený pro test — zadej přezdívku a dej Start!');
  });
}

init();
