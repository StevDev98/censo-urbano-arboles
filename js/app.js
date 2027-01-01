import {
  LIMITS,
  getLocalUserId,
  isBackendConfigured,
  loadConfig,
  saveConfig,
} from './config.js';
import { evaluateFix } from './gps.js';
import { icon } from './icons.js';
import {
  centerOn,
  fitToReports,
  initMap,
  resizeMap,
  setUserLocation,
  updateReports,
} from './map.js';
import { refreshPermissionState } from './location.js';
import { extractExifGps } from './exif.js';
import {
  getRememberedLocation,
  locateByNetwork,
  rememberLocation,
} from './fallback-location.js';
import {
  discardAll,
  discardReport,
  describeGps,
  enqueueLocalOnly,
  freezeCaptureFix,
  getState,
  isApproximateReport,
  loadMapReports,
  recoverInterrupted,
  refreshConfig,
  reportImageUrl,
  retryReport,
  scheduleSync,
  setOnline,
  startGps,
  stopGps,
  subscribe,
  syncNow,
  takePhoto,
} from './store.js';
import { escapeHtml, formatDateTime, safeStorageImageSrc, timeAgo } from './util.js';
import { testBackend } from './backend.js';
import { summarizeReports } from './stats.js';

// La marca de agua de FreeMilk se inyecta en el HTML publicado. Se quita acá
// también por si el HTML servido no incluye js/remove-badge.js.
if (!window.__freemilkBadgeCleaner) {
  const removeFreemilkBadge = () => {
    document.querySelectorAll('freemilk-badge').forEach((badge) => badge.remove());
  };
  removeFreemilkBadge();
  window.addEventListener('load', removeFreemilkBadge, { once: true });
  if (document.body) {
    new MutationObserver(removeFreemilkBadge).observe(document.body, { childList: true });
  }
}

const $ = (id) => document.getElementById(id);

const ui = {
  view: 'map',
  settingsEnabled: false,
  mapReady: false,
  mapHasReports: false,
  mapReports: [],
  mapError: null,
  toastTimer: null,
  thumbCache: new Map(),
  locationQuery: false,
  locationStatus: 'idle',
  locationError: null,
  pendingCenter: null,
  nativePending: null,
};

const STATUS_META = {
  pending_gps: { label: 'Sin GPS validado', cls: 'pending' },
  queued: { label: 'En cola', cls: 'queued' },
  uploading: { label: 'Subiendo', cls: 'uploading' },
  synced: { label: 'Enviado', cls: 'synced' },
  active: { label: 'En este dispositivo', cls: 'local' },
  failed: { label: 'No se pudo subir', cls: 'failed' },
};

function statusMeta(report) {
  if (report.status === 'synced') {
    if (report.remote_status === 'duplicate_candidate') {
      return { label: 'Posible duplicado', cls: 'duplicate' };
    }
    if (report.remote_status === 'rejected') {
      return { label: 'Rechazado', cls: 'failed' };
    }
    return { label: 'Enviado', cls: 'synced' };
  }
  return STATUS_META[report.status] || STATUS_META.queued;
}

async function cachedThumbnail(report) {
  const cached = ui.thumbCache.get(report.id);
  if (cached) return cached;
  const url = await reportImageUrl(report);
  if (url) ui.thumbCache.set(report.id, url);
  return url;
}

function releaseThumb(id) {
  const url = ui.thumbCache.get(id);
  if (!url) return;
  if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  ui.thumbCache.delete(id);
}

// ---------- utilidades de UI ----------

function toast(message, tone = 'info') {
  const node = $('toast');
  node.textContent = message;
  node.dataset.tone = tone;
  node.hidden = false;
  clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(
    () => {
      node.hidden = true;
    },
    tone === 'error' ? 6000 : 3800
  );
}

// Los ajustes no se muestran en la página pública. Solo aparecen si la URL trae
// ?ajustes=1 (o #ajustes), para configurar Supabase o revisar el diagnóstico.
function settingsRequestedFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const value = (params.get('ajustes') || '').toLowerCase();
    const queryOn = params.has('ajustes') && value !== '0' && value !== 'false';
    const hashOn = window.location.hash.replace(/^#/, '').toLowerCase() === 'ajustes';
    return queryOn || hashOn;
  } catch {
    return false;
  }
}

function setView(view) {
  if (view === 'settings' && !ui.settingsEnabled) view = 'map';
  const previousView = ui.view;
  ui.view = view;
  document.body.dataset.view = view;
  document.querySelectorAll('.view').forEach((section) => {
    section.classList.toggle('is-active', section.id === `view-${view}`);
  });
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.classList.toggle('is-active', tab.dataset.view === view);
  });

  if (view === 'map') {
    requestAnimationFrame(async () => {
      resizeMap();
      await refreshMap();
      if (ui.pendingCenter) {
        const pending = ui.pendingCenter;
        ui.pendingCenter = null;
        centerOn(pending.fix, pending.zoom);
      }
      paintMapState();
    });
  }

  if (view === 'capture') {
    startGps();
    updateGpsCard(getState());
    // Al entrar a Reportar se abre directo la cámara nativa, dentro del mismo
    // gesto del usuario para que el navegador permita abrirla.
    if (previousView !== 'capture') openNativeCamera();
  } else {
    const keepTracking = view === 'map' && ui.locationQuery;
    if (!keepTracking) {
      ui.locationQuery = false;
      stopGps();
    }
  }

  if (view === 'reports') renderReports(getState());
  if (view === 'settings') renderSettings();
}

function paintIcons() {
  $('brand-mark').innerHTML = icon('emblem');
  $('btn-sync').innerHTML = icon('refresh');
  $('btn-settings').innerHTML = icon('settings');
  $('btn-locate').innerHTML = icon('locate');
  $('btn-fit').innerHTML = icon('tree');
  $('map-count-icon').innerHTML = icon('tree');
  $('map-empty-icon').innerHTML = icon('tree');
  $('reports-empty-icon').innerHTML = icon('reports');
  $('btn-open-camera-icon').innerHTML = icon('camera');
  $('btn-close-capture').innerHTML = icon('close');
  $('native-camera-icon').innerHTML = icon('camera');
  document.querySelector('[data-icon="map"]').innerHTML = icon('pin');
  document.querySelector('[data-icon="camera"]').innerHTML = icon('camera');
  document.querySelector('[data-icon="reports"]').innerHTML = icon('reports');
}

// ---------- mapa ----------

function initMapOnce() {
  if (ui.mapReady) return;
  try {
    initMap({
      container: 'map',
      onSelectReport: openReportSheet,
      onMapReady: () => {
        ui.mapReady = true;
        if (ui.pendingCenter) {
          const pending = ui.pendingCenter;
          ui.pendingCenter = null;
          centerOn(pending.fix, pending.zoom);
        }
        refreshMap();
      },
    });
  } catch (error) {
    ui.mapError = error?.message || 'No se pudo iniciar el mapa.';
    $('map-hint-text').textContent = ui.mapError;
    $('map-hint').hidden = false;
  }
}

async function refreshMap() {
  if (!ui.mapReady) return;
  try {
    const { reports, remoteError } = await loadMapReports();
    ui.mapReports = reports;
    ui.mapError = remoteError;
    ui.mapHasReports = reports.length > 0;
    updateReports(reports);
    paintMapState();
  } catch (error) {
    ui.mapError = error?.message || 'No se pudieron cargar los reportes.';
    paintMapState();
  }
}

function showMapHint(text) {
  const hint = $('map-hint');
  $('map-hint-text').textContent = text;
  hint.hidden = false;
}

function hideMapHint() {
  $('map-hint').hidden = true;
}

function paintMapState() {
  const state = getState();
  const activeReports = ui.mapReports.filter((report) => report.status === 'active');
  const active = activeReports.length;
  const approximate = activeReports.filter(
    (report) =>
      report.location_source !== 'gps' ||
      Number(report.accuracy) > LIMITS.maxAccuracyM ||
      (Number.isFinite(Number(report.gps_age_ms)) && Number(report.gps_age_ms) > LIMITS.maxFixAgeMs)
  ).length;
  $('map-count-text').textContent = `${active} árbol${active === 1 ? '' : 'es'} en el mapa${
    approximate ? ` · ${approximate} no válido${approximate === 1 ? '' : 's'} para el censo` : ''
  }`;

  const pendingSync = state.reports.filter((report) =>
    ['queued', 'uploading', 'failed'].includes(report.status)
  ).length;
  const legacyPending = state.reports.filter(
    (report) => report.status === 'pending_gps'
  ).length;

  $('map-empty').hidden = ui.mapHasReports || Boolean(ui.mapError);

  if (ui.mapError && !ui.mapHasReports) {
    showMapHint(ui.mapError);
  } else if (pendingSync > 0 && !state.online) {
    showMapHint(
      `${pendingSync} reporte${pendingSync === 1 ? '' : 's'} en cola. Se subirán al recuperar conexión.`
    );
  } else if (ui.locationQuery && state.gps.error) {
    showMapHint(`${state.gps.error.message} ${state.gps.error.instruction || ''}`.trim());
  } else if (ui.locationQuery && ui.locationStatus === 'locating') {
    showMapHint('Buscando tu ubicación real por GPS…');
  } else if (
    (ui.locationStatus === 'denied' || ui.locationStatus === 'error') &&
    ui.locationError
  ) {
    showMapHint(ui.locationError);
  } else if (legacyPending > 0) {
    showMapHint(
      `${legacyPending} foto${legacyPending === 1 ? '' : 's'} antigua${legacyPending === 1 ? '' : 's'} sin GPS validado. Se conservan, pero no cuentan para el censo.`
    );
  } else {
    hideMapHint();
  }
}

async function openReportSheet(id) {
  const remote = ui.mapReports.find((report) => report.id === id);
  if (!remote) return;
  const local = getState().reports.find((report) => report.id === id) || null;
  const imageSrc = local
    ? await cachedThumbnail(local)
    : safeStorageImageSrc(remote.image_url, loadConfig().supabaseUrl);
  const meta = local ? statusMeta(local) : { label: 'En el mapa', cls: 'synced' };
  const source = local?.location_source ?? remote.location_source;
  const isApprox =
    source !== 'gps' ||
    Number(remote.accuracy) > LIMITS.maxAccuracyM ||
    Number(local?.accuracy) > LIMITS.maxAccuracyM ||
    (Number.isFinite(Number(remote.gps_age_ms)) && Number(remote.gps_age_ms) > LIMITS.maxFixAgeMs) ||
    (local && isApproximateReport(local));
  const statusText =
    remote.status === 'duplicate_candidate'
      ? 'Posible duplicado: hay otro reporte muy cerca'
      : isApprox
        ? `${meta.label} · no válida para el censo`
        : meta.label;

  $('sheet-body').innerHTML = `
    ${
      imageSrc
        ? `<img class="sheet-img" src="${escapeHtml(imageSrc)}" alt="Foto del árbol reportado" />`
        : ''
    }
    <div class="sheet-meta">
      <div class="sheet-row">
        <span class="sheet-key">Ubicación</span>
        <span class="sheet-val">${Number(remote.lat).toFixed(6)}, ${Number(remote.lon).toFixed(6)}</span>
      </div>
      <div class="sheet-row">
        <span class="sheet-key">Precisión</span>
        <span class="sheet-val">±${Math.round(Number(remote.accuracy) || 0)} m${isApprox ? ' (no válida para el censo)' : ''}</span>
      </div>
      <div class="sheet-row">
        <span class="sheet-key">Capturado</span>
        <span class="sheet-val">${formatDateTime(remote.captured_at)}</span>
      </div>
      <div class="sheet-row">
        <span class="sheet-key">Estado</span>
        <span class="sheet-val">${statusText}</span>
      </div>
    </div>
    <div class="sheet-actions">
      <button class="btn primary" type="button" id="sheet-close">Cerrar</button>
    </div>`;
  $('sheet').hidden = false;
  $('sheet-close').addEventListener('click', closeSheet);
}

function closeSheet() {
  $('sheet').hidden = true;
}

function isEmbeddedWebView() {
  const ua = navigator.userAgent || '';
  const iosWebView =
    /iPhone|iPad|iPod/.test(ua) &&
    !/Safari\//.test(ua) &&
    !/CriOS\//.test(ua) &&
    !/FxiOS\//.test(ua);
  const androidWebView = /Android/.test(ua) && /;\s*wv\)/i.test(ua);
  const freeMilk = /FreeMilk/i.test(ua);
  return iosWebView || androidWebView || freeMilk;
}

function currentShareUrl() {
  try {
    return window.location.href.split('#')[0];
  } catch {
    return '';
  }
}

async function copyShareUrl() {
  const url = currentShareUrl();
  if (!url) return;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(url);
      toast('Enlace copiado. Abrilo en Safari o Chrome.', 'ok');
      return;
    }
  } catch {
    // segue con el respaldo de selección
  }
  try {
    const area = document.createElement('textarea');
    area.value = url;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (ok) {
      toast('Enlace copiado. Abrilo en Safari o Chrome.', 'ok');
      return;
    }
  } catch {
    // sin portapapeles: se muestra la URL para copiar a mano
  }
  toast(`Copiá el enlace y abrilo en Safari o Chrome: ${url}`, 'warn');
}

function goToUserFix(fix, zoom = 16) {
  setUserLocation(fix, 'gps');
  if (ui.mapReady && ui.view === 'map') {
    centerOn(fix, zoom);
  } else {
    ui.pendingCenter = { fix, zoom };
  }
}

// ---------- ubicación de la captura: GPS real o respaldo aproximado ----------

function locationFromFrozen(frozen, now) {
  if (!frozen || !frozen.fix) return null;
  const fix = frozen.fix;
  const age = Math.max(0, Math.round(frozen.evaluation?.ageMs ?? now - fix.timestamp));
  return {
    lat: fix.lat,
    lon: fix.lon,
    accuracy: fix.accuracy,
    location_source: 'gps',
    fix_timestamp: fix.timestamp,
    gps_age_ms: age,
    official: frozen.official === true,
  };
}

function approximateLocation({ lat, lon, accuracy, source, timestamp = null }, now) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const ts = Number.isFinite(timestamp) ? timestamp : now;
  return {
    lat,
    lon,
    accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : 5000,
    location_source: source || 'ip',
    fix_timestamp: ts,
    gps_age_ms: Math.max(0, Math.round(now - ts)),
    official: false,
  };
}

function chooseCaptureLocation(candidates) {
  const list = candidates.filter(Boolean);
  if (!list.length) return null;
  const official = list.find((item) => item.official);
  if (official) return official;
  return list.reduce((best, current) => {
    const currentAcc = Number.isFinite(current.accuracy) ? current.accuracy : Infinity;
    const bestAcc = Number.isFinite(best.accuracy) ? best.accuracy : Infinity;
    return currentAcc < bestAcc ? current : best;
  });
}

async function resolveCaptureLocation({ now, frozen = null, file = null }) {
  const candidates = [];
  const frozenLocation = locationFromFrozen(frozen || freezeCaptureFix(now), now);
  if (frozenLocation) candidates.push(frozenLocation);

  if (file) {
    const exif = await extractExifGps(file);
    if (exif) {
      candidates.push(
        approximateLocation(
          {
            lat: exif.lat,
            lon: exif.lon,
            accuracy: exif.accuracy ?? 50,
            source: 'exif',
            timestamp: now,
          },
          now
        )
      );
    }
  }

  const remembered = getRememberedLocation();
  const rememberedAge = remembered?.timestamp ? Math.max(0, now - remembered.timestamp) : Infinity;
  const rememberedLocation = remembered
    ? approximateLocation(
        {
          lat: remembered.lat,
          lon: remembered.lon,
          accuracy: remembered.accuracy ?? 5000,
          source: remembered.source || 'gps',
          timestamp: remembered.timestamp || now,
        },
        now
      )
    : null;

  // Una lectura GPS actual o EXIF ya resuelve la captura; si no hay ninguna,
  // se usa una ubicación reciente del dispositivo o, si no, la red (IP).
  if (!candidates.length && rememberedLocation && rememberedAge <= 120000) {
    candidates.push(rememberedLocation);
  }
  if (!candidates.length && navigator.onLine !== false) {
    const net = await locateByNetwork({ timeoutMs: 3000 });
    if (net) {
      const ipLocation = approximateLocation(
        {
          lat: net.lat,
          lon: net.lon,
          accuracy: net.accuracy ?? 5000,
          source: 'ip',
          timestamp: now,
        },
        now
      );
      if (ipLocation) {
        rememberLocation({
          lat: ipLocation.lat,
          lon: ipLocation.lon,
          accuracy: ipLocation.accuracy,
          source: 'ip',
          timestamp: now,
        });
        candidates.push(ipLocation);
      }
    }
  }
  if (rememberedLocation && !candidates.includes(rememberedLocation)) {
    if (rememberedAge <= 24 * 60 * 60 * 1000) candidates.push(rememberedLocation);
  }

  const chosen = chooseCaptureLocation(candidates);
  if (chosen) {
    rememberLocation({
      lat: chosen.lat,
      lon: chosen.lon,
      accuracy: chosen.accuracy,
      source: chosen.location_source,
      timestamp: chosen.fix_timestamp,
    });
    return chosen;
  }
  // Último recurso: nunca se bloquea la captura; queda local y sin coordenada.
  return {
    lat: null,
    lon: null,
    accuracy: null,
    location_source: 'none',
    fix_timestamp: now,
    gps_age_ms: 0,
    official: false,
  };
}

function locationSourceLabel(report) {
  switch (report.location_source) {
    case 'gps':
      return 'GPS aproximado';
    case 'exif':
      return 'metadatos de la cámara (EXIF)';
    case 'ip':
      return 'ubicación por red (IP)';
    case 'manual':
      return 'ajuste manual';
    case 'none':
      return 'sin ubicación disponible';
    default:
      return 'ubicación aproximada';
  }
}

// Consulta explícita de ubicación desde el botón del mapa: usa solo GPS real y
// detiene el seguimiento apenas obtiene un fix válido o un error definitivo.
function locateUser() {
  ui.locationQuery = true;
  ui.locationStatus = 'locating';
  ui.locationError = null;
  $('btn-locate').classList.add('is-busy');
  startGps();
  handleLocationState(getState());
  paintMapState();
}

function handleLocationState(state) {
  const now = Date.now();
  const evaluation = evaluateFix(state.gps.fix, now, LIMITS);
  const error = state.gps.error;

  if (state.gps.fix && evaluation.ok) {
    setUserLocation(state.gps.fix, 'gps');
  }

  if (!ui.locationQuery) return;

  if (evaluation.ok) {
    ui.locationQuery = false;
    ui.locationStatus = 'ok';
    ui.locationError = null;
    $('btn-locate').classList.remove('is-busy');
    goToUserFix(state.gps.fix, 16);
    stopGps();
    paintMapState();
    toast('Mapa centrado en tu ubicación real.', 'ok');
    return;
  }

  if (error && ['permission', 'unavailable', 'unsupported'].includes(error.code)) {
    ui.locationQuery = false;
    ui.locationStatus = error.code === 'permission' ? 'denied' : 'error';
    ui.locationError = `${error.message} ${error.instruction || ''}`.trim();
    $('btn-locate').classList.remove('is-busy');
    stopGps();
    paintMapState();
    toast(ui.locationError, 'warn');
    return;
  }

  paintMapState();
}

// ---------- GPS y estado ----------

function updateGpsCard(state) {
  const fix = state.gps.fix;
  const evaluation = evaluateFix(fix, Date.now(), LIMITS);
  const error = state.gps.error;
  const light = $('gps-light');
  const title = $('gps-title');
  const detail = $('gps-detail');
  const accuracy = $('gps-accuracy');
  const usable = evaluation.ok && !(error && ['permission', 'unavailable', 'unsupported'].includes(error.code));
  const help = $('gps-webview-help');
  const showHelp = !navigator.geolocation || isEmbeddedWebView() || error?.code === 'unsupported';
  if (help) {
    help.hidden = !showHelp;
    if (showHelp) $('copy-url-text').textContent = currentShareUrl();
  }

  light.className = 'gps-light';
  if (usable) {
    light.classList.add('ok');
    title.textContent = 'GPS real listo';
    const ageSeconds = Math.round((evaluation.ageMs || 0) / 1000);
    detail.textContent = `Lectura de hace ${ageSeconds} s · se congela al disparar`;
    accuracy.textContent = `±${Math.round(evaluation.accuracy)} m`;
  } else if (error?.code === 'permission') {
    light.classList.add('warn');
    title.textContent = 'Permiso de ubicación denegado';
    detail.textContent = `${error.instruction || error.message} Podés disparar igual: se usará ubicación aproximada (EXIF o red).`;
    accuracy.textContent = '';
  } else if (error?.code === 'unavailable') {
    light.classList.add('warn');
    title.textContent = 'Ubicación desactivada';
    detail.textContent = `${error.instruction || error.message} Podés disparar igual: se usará ubicación aproximada.`;
    accuracy.textContent = '';
  } else if (error?.code === 'unsupported') {
    light.classList.add('warn');
    title.textContent = 'Este navegador no entrega ubicación';
    detail.textContent = `${error.instruction || error.message} Podés disparar: se usará EXIF de la foto, red o última ubicación conocida.`;
    accuracy.textContent = '';
  } else if (evaluation.reason === 'stale') {
    light.classList.add('warn');
    title.textContent = 'GPS desactualizado';
    detail.textContent = `La última lectura tiene ${Math.round((evaluation.ageMs || 0) / 1000)} s. Podés disparar: se usará como GPS aproximado, fuera del censo oficial.`;
    accuracy.textContent = `±${Math.round(evaluation.accuracy)} m`;
  } else if (evaluation.reason === 'inaccurate') {
    light.classList.add('warn');
    title.textContent = 'Precisión insuficiente';
    detail.textContent = `El GPS da ±${Math.round(evaluation.accuracy)} m. Podés disparar igual: se guardará con GPS aproximado, fuera del censo oficial.`;
    accuracy.textContent = `±${Math.round(evaluation.accuracy)} m`;
  } else if (evaluation.reason === 'missing') {
    light.classList.add('waiting');
    title.textContent = state.gps.watching ? 'Buscando señal GPS…' : 'GPS no disponible';
    detail.textContent =
      'Podés disparar igual: si no hay GPS se usará EXIF de la foto, ubicación por red o la última ubicación conocida.';
    accuracy.textContent = '';
  } else {
    light.classList.add('warn');
    title.textContent = 'Lectura GPS inválida';
    detail.textContent = `${describeGps(evaluation)} Podés disparar: se buscará una ubicación aproximada.`;
    accuracy.textContent = '';
  }

  $('camera-caption').textContent = usable
    ? 'Tocá para abrir la cámara y disparar'
    : 'Podés capturar igual: se usará la mejor ubicación disponible';
  $('btn-shutter').disabled = false;
  $('btn-shutter').classList.remove('is-blocked');
}

function updateStatusBar(state) {
  const chipGps = $('chip-gps');
  const chipNet = $('chip-net');
  const chipQueue = $('chip-queue');

  const fix = state.gps.fix;
  const evaluation = evaluateFix(fix, Date.now(), LIMITS);
  if (!state.gps.watching && !fix) {
    chipGps.className = 'chip';
    chipGps.innerHTML = `${icon('locate')}<span>GPS al disparar</span>`;
  } else if (evaluation.ok && !state.gps.error) {
    chipGps.className = 'chip good';
    chipGps.innerHTML = `${icon('locate')}<span>GPS ±${Math.round(evaluation.accuracy)} m</span>`;
  } else if (state.gps.error?.code === 'permission' || state.gps.error?.code === 'unavailable') {
    chipGps.className = 'chip warn';
    chipGps.innerHTML = `${icon('locate')}<span>${
      state.gps.error.code === 'permission' ? 'Sin permiso GPS' : 'Ubicación apagada'
    }</span>`;
  } else if (state.gps.error?.code === 'unsupported') {
    chipGps.className = 'chip warn';
    chipGps.innerHTML = `${icon('locate')}<span>GPS no disponible</span>`;
  } else if (fix && !evaluation.ok) {
    chipGps.className = 'chip warn';
    chipGps.innerHTML = `${icon('locate')}<span>GPS aprox.</span>`;
  } else {
    chipGps.className = 'chip wait';
    chipGps.innerHTML = `${icon('locate')}<span>${
      state.gps.watching ? 'Buscando GPS' : 'GPS débil'
    }</span>`;
  }

  chipNet.className = `chip ${state.online ? 'good' : 'warn'}`;
  chipNet.innerHTML = `${icon(state.online ? 'cloud' : 'cloudOff')}<span>${
    !state.backend.configured ? 'Modo local' : state.online ? 'En línea' : 'Sin conexión'
  }</span>`;

  const pending = state.reports.filter((report) =>
    ['queued', 'uploading'].includes(report.status)
  ).length;
  const synced = state.reports.filter((report) => report.status === 'synced').length;
  chipQueue.className = `chip ${pending ? 'wait' : 'good'}`;
  chipQueue.innerHTML = `${icon('reports')}<span>${
    pending
      ? `${pending} pendiente${pending === 1 ? '' : 's'}`
      : `${synced} enviado${synced === 1 ? '' : 's'}`
  }</span>`;

  $('btn-sync').classList.toggle('is-busy', state.syncing);
  $('btn-sync').disabled = state.syncing;

  const badge = $('tab-badge');
  if (pending > 0) {
    badge.hidden = false;
    badge.textContent = String(pending);
  } else {
    badge.hidden = true;
  }
}

// ---------- cámara nativa ----------

function openNativeCamera() {
  const capturedAt = Date.now();
  const frozen = freezeCaptureFix(capturedAt);
  ui.nativePending = { frozen, capturedAt };
  $('native-camera-input').click();
}

async function shoot() {
  const state = getState();
  if (state.capturing) return;

  const button = $('btn-shutter');
  button.classList.add('is-firing');
  setTimeout(() => button.classList.remove('is-firing'), 320);

  openNativeCamera();
}

async function afterCapture({ report, evaluation }) {
  await refreshMap();

  if (!report) {
    toast(
      `No se creó el reporte: ${describeGps(evaluation)}`,
      'warn'
    );
    setView('capture');
    return;
  }

  const hasCoords = Number.isFinite(report.lat) && Number.isFinite(report.lon);
  const approximate = isApproximateReport(report);
  if (!hasCoords) {
    toast(
      'Foto guardada sin ubicación disponible: quedó solo en este dispositivo. La próxima captura con GPS, EXIF o red la georreferencia.',
      'warn'
    );
  } else if (approximate) {
    const sourceLabel = locationSourceLabel(report);
    const accuracyText = Number.isFinite(report.accuracy)
      ? ` (±${Math.round(report.accuracy)} m)`
      : '';
    const destination =
      report.status === 'active'
        ? 'quedó guardado solo en este dispositivo.'
        : !getState().online
          ? 'quedó en cola y se subirá al reconectar.'
          : 'se está enviando.';
    toast(
      `Árbol reportado con ${sourceLabel}${accuracyText}, fuera del censo oficial: ${destination}`,
      'warn'
    );
    if (report.status === 'queued' && getState().online) scheduleSync(150);
  } else if (report.status === 'active') {
    toast('Árbol reportado y agregado al mapa de este dispositivo.', 'ok');
  } else if (!getState().online) {
    toast('Sin conexión: el reporte quedó en cola con su GPS validado y se subirá al reconectar.', 'warn');
  } else {
    toast('Árbol reportado con GPS real. Subiendo…', 'ok');
    scheduleSync(150);
  }

  setView('map');
  if (hasCoords) {
    requestAnimationFrame(() => centerOn({ lat: report.lat, lon: report.lon }, 17));
  }
  renderReports(getState());
}

async function handleFile(file, source) {
  if (!file) return;
  const pending = ui.nativePending;
  ui.nativePending = null;
  try {
    const capturedAt = pending?.capturedAt ?? Date.now();
    const frozen = pending?.frozen || freezeCaptureFix(capturedAt);
    const location = await resolveCaptureLocation({ now: capturedAt, frozen, file });
    const result = await takePhoto(file, source, capturedAt, location);
    await afterCapture(result);
  } catch (error) {
    toast(error?.message || 'No se pudo procesar la imagen.', 'error');
  } finally {
    $('native-camera-input').value = '';
  }
}

// ---------- lista de reportes ----------

function reportCard(report, now) {
  const meta = statusMeta(report);
  const coords =
    report.lat != null && report.lon != null
      ? `${Number(report.lat).toFixed(5)}, ${Number(report.lon).toFixed(5)}`
      : 'sin coordenada';
  const canRetry =
    report.status === 'failed' && Number.isFinite(report.lat) && Number.isFinite(report.lon);
  const canDiscard = report.status !== 'synced';
  const isApprox = isApproximateReport(report);
  const sourceNote =
    isApprox && report.location_source && report.location_source !== 'gps'
      ? ` · ${locationSourceLabel(report)}`
      : '';
  const accuracyLabel = Number.isFinite(report.accuracy)
    ? `±${Math.round(report.accuracy)} m${isApprox ? ` · fuera del censo${sourceNote}` : ''}`
    : 'precisión desconocida';

  return `
    <li class="report-card" data-id="${report.id}">
      <div class="report-thumb" data-thumb="${report.id}">${icon('image')}</div>
      <div class="report-info">
        <div class="report-top">
          <span class="badge ${meta.cls}">${meta.label}</span>
          <span class="report-time">${timeAgo(report.captured_at, now)}</span>
        </div>
        <p class="report-coords">${coords}</p>
        <p class="report-accuracy">${accuracyLabel}</p>
        ${report.last_error ? `<p class="report-error">${escapeHtml(report.last_error)}</p>` : ''}
      </div>
      <div class="report-actions">
        ${
          canRetry
            ? `<button class="mini-btn" data-retry="${report.id}" type="button" aria-label="Reintentar">${icon('refresh')}</button>`
            : ''
        }
        ${
          canDiscard
            ? `<button class="mini-btn" data-discard="${report.id}" type="button" aria-label="Descartar">${icon('trash')}</button>`
            : ''
        }
      </div>
    </li>`;
}

async function renderReports(state) {
  const list = $('reports-list');
  const now = Date.now();
  const reports = state.reports;
  const liveIds = new Set(reports.map((report) => report.id));
  for (const id of [...ui.thumbCache.keys()]) {
    if (!liveIds.has(id)) releaseThumb(id);
  }

  const summary = summarizeReports(reports);
  $('reports-empty').hidden = reports.length > 0;
  list.innerHTML = reports.map((report) => reportCard(report, now)).join('');

  $('stat-trees').textContent = String(summary.trees);
  $('stat-verified').textContent = String(summary.verified);
  $('stat-approximate').textContent = String(summary.approximate);
  $('stat-pending').textContent = String(summary.pending);
  $('stat-duplicates').textContent = String(summary.duplicates);

  $('reports-summary').textContent = reports.length
    ? `${summary.trees} árbol${summary.trees === 1 ? '' : 'es'} registrado${summary.trees === 1 ? '' : 's'}${
        summary.unsent ? ` · ${summary.unsent} por enviar` : ''
      }`
    : 'Cada foto queda registrada acá con su estado.';

  await Promise.all(
    reports.map(async (report) => {
      const slot = list.querySelector(`[data-thumb="${report.id}"]`);
      if (!slot) return;
      let url = '';
      try {
        url = await cachedThumbnail(report);
      } catch {
        return;
      }
      if (!url) return;
      slot.innerHTML = `<img src="${escapeHtml(url)}" alt="Foto del árbol" loading="lazy" />`;
    })
  );
}

// ---------- ajustes ----------

function updateDiag() {
  if (!$('diag')) return;
  const state = getState();
  const config = loadConfig();
  $('storage-info').textContent = `${state.reports.length} reporte(s) guardado(s) en este navegador. Los que están en cola se suben al reconectar.`;
  $('diag').textContent = JSON.stringify(
    {
      backend: isBackendConfigured(config) ? config.supabaseUrl : 'sin configurar',
      online: state.online,
      geolocalizacion: {
        permiso: state.gps.permission || 'desconocido',
        contexto: window.isSecureContext ? 'HTTPS (seguro)' : 'no seguro (requiere HTTPS)',
        soportada: Boolean(navigator.geolocation),
        siguiendo: Boolean(state.gps.watching),
        ultimaLectura: state.gps.fix
          ? {
              lat: state.gps.fix.lat,
              lon: state.gps.fix.lon,
              accuracy: Math.round(state.gps.fix.accuracy),
              ageMs: Math.max(0, Date.now() - state.gps.fix.timestamp),
              source: state.gps.fix.source || 'gps',
            }
          : null,
        ultimoError: state.gps.lastGeoError
          ? {
              code: state.gps.lastGeoError.code,
              rawCode: state.gps.lastGeoError.rawCode ?? null,
              message: state.gps.lastGeoError.message,
              at: state.gps.lastGeoError.at || null,
            }
          : null,
        errorActual: state.gps.error
          ? { code: state.gps.error.code, message: state.gps.error.message }
          : null,
      },
      ubicacion: {
        estado: ui.locationStatus,
        consulta: ui.locationQuery,
        webview: isEmbeddedWebView(),
        error: ui.locationError,
      },
      cola: state.reports.reduce((acc, report) => {
        acc[report.status] = (acc[report.status] || 0) + 1;
        return acc;
      }, {}),
      ultimaSync: state.lastSyncAt,
      ultimoError: state.lastSyncError,
      usuarioLocal: getLocalUserId().slice(0, 12) + '…',
      reglas: { maxFixAgeMs: LIMITS.maxFixAgeMs, maxAccuracyM: LIMITS.maxAccuracyM },
    },
    null,
    2
  );
}

function renderSettings() {
  if (!$('input-url')) return;
  const config = loadConfig();
  $('input-url').value = config.supabaseUrl || '';
  $('input-key').value = config.supabaseAnonKey || '';
  const configured = isBackendConfigured(config);
  const status = $('config-status');
  status.textContent = configured
    ? 'Backend configurado. Solo los reportes con GPS preciso se suben a Supabase.'
    : 'Sin backend: los reportes quedan en este dispositivo hasta que configures Supabase.';
  status.dataset.tone = configured ? 'ok' : 'warn';
  updateDiag();
}

async function saveAndConnect() {
  const status = $('config-status');
  const rawUrl = $('input-url').value.trim();
  const rawKey = $('input-key').value.trim();

  saveConfig({ supabaseUrl: rawUrl, supabaseAnonKey: rawKey });
  const { configured } = await refreshConfig();

  if (!configured) {
    const hasAny = Boolean(rawUrl || rawKey);
    status.textContent = hasAny
      ? 'URL o anon key inválidas. Revisá el formato (https://xxxx.supabase.co).'
      : 'Modo local: sin backend configurado.';
    status.dataset.tone = hasAny ? 'error' : 'ok';
    await refreshMap();
    return false;
  }

  status.textContent = 'Conectando con Supabase…';
  status.dataset.tone = 'info';

  try {
    await testBackend();
    const moved = await enqueueLocalOnly();
    status.textContent = `Conexión correcta${
      moved ? ` · ${moved} reporte(s) locales pasan a la cola de subida` : ''
    }.`;
    status.dataset.tone = 'ok';
    await refreshMap();
    scheduleSync(100);
    return true;
  } catch (error) {
    status.textContent = error?.message || 'No se pudo conectar con Supabase.';
    status.dataset.tone = 'error';
    return false;
  }
}

// ---------- eventos ----------

function wireEvents() {
  document.querySelectorAll('[data-view]').forEach((tab) => {
    tab.addEventListener('click', () => setView(tab.dataset.view));
  });
  document.querySelectorAll('[data-goto]').forEach((button) => {
    button.addEventListener('click', () => setView(button.dataset.goto));
  });

  $('btn-settings').addEventListener('click', () => setView('settings'));
  $('btn-close-capture').addEventListener('click', () => setView('map'));

  $('btn-sync').addEventListener('click', async () => {
    if (!isBackendConfigured(loadConfig())) {
      toast(
        ui.settingsEnabled
          ? 'Configurá Supabase en Ajustes para sincronizar.'
          : 'Sin backend configurado: los reportes quedan en este dispositivo.',
        'warn'
      );
      if (ui.settingsEnabled) setView('settings');
      return;
    }
    toast('Sincronizando…');
    const result = await syncNow({ manual: true });
    if (result?.offline) toast('Sin conexión: los reportes quedan en cola.', 'warn');
    else if (result?.error) toast(result.error, 'error');
    else if (result?.uploaded != null) {
      toast(
        result.uploaded
          ? `${result.uploaded} reporte(s) subido(s).`
          : result.failed
            ? 'No se pudo subir todavía. Se reintenta automáticamente.'
            : 'Todo está al día.',
        result.failed ? 'warn' : 'ok'
      );
    }
    await refreshMap();
    renderReports(getState());
  });

  $('btn-shutter').addEventListener('click', shoot);
  $('btn-native-camera').addEventListener('click', openNativeCamera);
  $('btn-open-camera').addEventListener('click', openNativeCamera);
  $('native-camera-input').addEventListener('change', (event) => {
    handleFile(event.target.files && event.target.files[0], 'native-camera');
  });

  $('btn-copy-url').addEventListener('click', copyShareUrl);

  $('btn-locate').addEventListener('click', () => {
    if (ui.locationQuery) return;
    locateUser();
  });

  $('btn-fit').addEventListener('click', () => {
    const withCoords = ui.mapReports.filter(
      (report) => Number.isFinite(report.lat) && Number.isFinite(report.lon)
    );
    if (!withCoords.length) {
      toast('Todavía no hay reportes con coordenadas.', 'warn');
      return;
    }
    fitToReports(withCoords);
  });

  $('reports-list').addEventListener('click', async (event) => {
    const retry = event.target.closest('[data-retry]');
    const discard = event.target.closest('[data-discard]');
    if (retry) {
      await retryReport(retry.dataset.retry);
      toast('Reintentando el reporte.', 'ok');
      renderReports(getState());
      await refreshMap();
      return;
    }
    if (discard) {
      const id = discard.dataset.discard;
      if (!window.confirm('¿Descartar este reporte y su foto?')) return;
      releaseThumb(id);
      await discardReport(id);
      renderReports(getState());
      await refreshMap();
      return;
    }
    const card = event.target.closest('.report-card');
    if (card) {
      const report = getState().reports.find((item) => item.id === card.dataset.id);
      if (report && report.lat != null) {
        setView('map');
        centerOn({ lat: report.lat, lon: report.lon }, 18);
        await refreshMap();
        await openReportSheet(report.id);
      } else if (report) {
        toast('Ese reporte antiguo no tiene coordenada: no se completa con un GPS posterior.', 'warn');
      }
    }
  });

  $('btn-save-config').addEventListener('click', saveAndConnect);
  $('btn-test-backend').addEventListener('click', saveAndConnect);

  $('btn-reload-map').addEventListener('click', async () => {
    await refreshMap();
    toast('Mapa actualizado.');
  });

  $('btn-clear').addEventListener('click', async () => {
    if (!window.confirm('Se borran todos los reportes y fotos guardados en este dispositivo.')) {
      return;
    }
    for (const id of [...ui.thumbCache.keys()]) releaseThumb(id);
    await discardAll();
    await refreshMap();
    renderReports(getState());
    updateDiag();
    toast('Datos locales borrados.');
  });

  window.addEventListener('online', async () => {
    setOnline(true);
    toast('Conexión recuperada: subiendo lo pendiente.');
    await refreshMap();
  });
  window.addEventListener('offline', () => {
    setOnline(false);
    toast('Sin conexión: los reportes quedan en cola.', 'warn');
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      // El GPS no debe quedar encendido en segundo plano; al volver se
      // descarta la lectura anterior y se exige una nueva.
      ui.locationQuery = false;
      $('btn-locate').classList.remove('is-busy');
      stopGps({ clearFix: true });
      return;
    }
    scheduleSync(0);
    if (ui.view === 'map') refreshMap();
    if (ui.view === 'capture') {
      startGps();
    }
  });
  window.addEventListener('pagehide', () => {
    stopGps({ clearFix: true });
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && ui.view === 'capture') {
      startGps();
    }
  });
}

// ---------- arranque ----------

async function boot() {
  ui.settingsEnabled = settingsRequestedFromUrl();
  if (ui.settingsEnabled) {
    $('btn-settings').hidden = false;
    $('view-settings').hidden = false;
  }
  paintIcons();
  wireEvents();
  setOnline(navigator.onLine !== false);
  refreshPermissionState();

  await refreshConfig();
  await recoverInterrupted();

  subscribe((state) => {
    updateStatusBar(state);
    updateGpsCard(state);
    handleLocationState(state);
    paintMapState();
    if (ui.view === 'reports') renderReports(state);
    if (ui.view === 'settings') updateDiag();
  });

  initMapOnce();
  await refreshMap();
  renderReports(getState());
  setView('map');
  if (ui.settingsEnabled) setView('settings');
  // Al iniciar la página se ubica al usuario: se pide GPS real y el mapa se
  // centra en cuanto llega un fix válido (o se muestra el error de permiso).
  locateUser();

  // Cada segundo se refresca precisión/antigüedad y el diagnóstico.
  setInterval(() => {
    const state = getState();
    updateStatusBar(state);
    updateGpsCard(state);
    handleLocationState(state);
    if (ui.view === 'settings') updateDiag();
    const fix = state.gps.fix;
    if (fix && evaluateFix(fix, Date.now(), LIMITS).ok && !state.gps.error) {
      setUserLocation(fix, 'gps');
    }
  }, 1000);

  setInterval(() => {
    if (!getState().online) return;
    if (getState().reports.some((report) => ['queued', 'uploading'].includes(report.status))) {
      scheduleSync(0);
    }
  }, LIMITS.queueRetryMs);

  setInterval(() => {
    if (ui.view === 'map' && getState().online && isBackendConfigured(loadConfig())) {
      refreshMap();
    }
  }, LIMITS.remoteRefreshMs);

  scheduleSync(600);
}

boot().catch((error) => {
  toast(`Error al iniciar: ${error?.message || error}`, 'error');
});
