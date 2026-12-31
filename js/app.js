import {
  LIMITS,
  getLocalUserId,
  isBackendConfigured,
  loadConfig,
  saveConfig,
} from './config.js';
import { evaluateFix } from './gps.js';
import { icon } from './icons.js';
import { LiveCamera, cameraErrorMessage } from './camera.js';
import {
  centerOn,
  currentCenter,
  fitToReports,
  initMap,
  resizeMap,
  setUserLocation,
  updateReports,
} from './map.js';
import { primeFix } from './location.js';
import { locateByNetwork, networkLocationLabel } from './network-location.js';
import {
  discardAll,
  discardReport,
  describeGps,
  enqueueLocalOnly,
  fixNow,
  getState,
  loadMapReports,
  recoverInterrupted,
  refreshConfig,
  reportImageUrl,
  retryReport,
  scheduleSync,
  setOnline,
  shootFromVideo,
  startGps,
  subscribe,
  syncNow,
  takePhoto,
  tick,
} from './store.js';
import { escapeHtml, formatDateTime, safeImageSrc, timeAgo } from './util.js';
import { fetchActiveReports } from './backend.js';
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

const MANUAL_LOCATION_KEY = 'censo.manualLocation.v1';
const LOCATION_GPS_TIMEOUT_MS = 4000;

const ui = {
  view: 'map',
  settingsEnabled: false,
  mapReady: false,
  mapHasReports: false,
  mapReports: [],
  mapError: null,
  toastTimer: null,
  thumbCache: new Map(),
  locationStatus: 'idle',
  locationSource: null,
  locationError: null,
  locationRequest: 0,
  approxLocation: null,
  manualLocation: null,
  adjustingLocation: false,
  pendingCenter: null,
};

const liveCamera = new LiveCamera($('camera-video'));

const STATUS_META = {
  pending_gps: { label: 'Esperando GPS', cls: 'pending' },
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
    startCamera();
  } else {
    stopCamera();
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
  $('camera-off-icon').innerHTML = icon('camera');
  $('btn-close-capture').innerHTML = icon('close');
  $('native-camera-icon').innerHTML = icon('camera');
  $('pending-banner-icon').innerHTML = icon('locate');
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
  const { reports, remoteError } = await loadMapReports();
  ui.mapReports = reports;
  ui.mapError = remoteError;
  ui.mapHasReports = reports.length > 0;
  updateReports(reports);
  paintMapState();
}

function showMapHint(text, actionLabel = null) {
  const hint = $('map-hint');
  $('map-hint-text').textContent = text;
  const action = $('map-hint-action');
  action.hidden = !actionLabel;
  action.textContent = actionLabel || '';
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
      report.location_source === 'ip' ||
      report.location_source === 'manual' ||
      Number(report.accuracy) > 20
  ).length;
  $('map-count-text').textContent = `${active} árbol${active === 1 ? '' : 'es'} en el mapa${
    approximate ? ` · ${approximate} aprox.` : ''
  }`;

  const pendingGps = state.reports.filter((report) => report.status === 'pending_gps').length;
  const pendingSync = state.reports.filter((report) =>
    ['queued', 'uploading', 'failed'].includes(report.status)
  ).length;

  $('map-empty').hidden =
    ui.mapHasReports || Boolean(ui.mapError) || pendingGps > 0 || ui.adjustingLocation;

  if (ui.adjustingLocation) {
    hideMapHint();
  } else if (ui.mapError && !ui.mapHasReports) {
    showMapHint(ui.mapError);
  } else if (pendingGps > 0) {
    showMapHint(
      `${pendingGps} foto${pendingGps === 1 ? '' : 's'} esperando GPS válido. Volvé a la cámara para completar el reporte.`
    );
  } else if (pendingSync > 0 && !state.online) {
    showMapHint(
      `${pendingSync} reporte${pendingSync === 1 ? '' : 's'} en cola. Se subirán al recuperar conexión.`
    );
  } else if (ui.locationStatus === 'locating') {
    showMapHint('Buscando tu ubicación…');
  } else if (ui.locationStatus === 'approx') {
    const label = networkLocationLabel(ui.approxLocation) || 'tu zona';
    showMapHint(
      `Ubicación aproximada por red: ${label}. El GPS del navegador no respondió.`,
      'Ajustar'
    );
  } else if (ui.locationStatus === 'manual') {
    showMapHint('Ubicación ajustada manualmente en este dispositivo.', 'Cambiar');
  } else if (ui.locationStatus === 'denied' || ui.locationStatus === 'error') {
    showMapHint(ui.locationError || 'No se pudo obtener tu ubicación.', 'Ajustar');
  } else {
    hideMapHint();
  }
}

async function openReportSheet(id) {
  const remote = ui.mapReports.find((report) => report.id === id);
  if (!remote) return;
  const local = getState().reports.find((report) => report.id === id) || null;
  const imageSrc = local
    ? await reportImageUrl(local)
    : safeImageSrc(remote.image_url);
  const meta = local ? statusMeta(local) : { label: 'En el mapa', cls: 'synced' };
  const isApprox =
    (local && (local.location_source === 'ip' || local.location_source === 'manual')) ||
    Number(remote.accuracy) > 20;
  const statusText =
    remote.status === 'duplicate_candidate'
      ? 'Posible duplicado: hay otro reporte muy cerca'
      : isApprox
        ? `${meta.label} · ubicación aproximada`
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
        <span class="sheet-val">±${Math.round(Number(remote.accuracy) || 0)} m${isApprox ? ' (aproximada)' : ''}</span>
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

function loadManualLocation() {
  try {
    const raw = JSON.parse(localStorage.getItem(MANUAL_LOCATION_KEY) || 'null');
    if (raw && Number.isFinite(Number(raw.lat)) && Number.isFinite(Number(raw.lon))) {
      return { lat: Number(raw.lat), lon: Number(raw.lon), accuracy: 20, source: 'manual' };
    }
  } catch {
    // almacenamiento corrupto o no disponible
  }
  return null;
}

function saveManualLocation(location) {
  try {
    localStorage.setItem(MANUAL_LOCATION_KEY, JSON.stringify(location));
  } catch {
    // sin storage: la ubicación manual sigue en memoria
  }
}

function clearManualLocation() {
  try {
    localStorage.removeItem(MANUAL_LOCATION_KEY);
  } catch {
    // ignorar
  }
}

// La API de geolocalización puede no llamar nunca a los callbacks en algunos
// WebViews (aunque haya permiso). Por eso imponemos nuestro propio timeout.
function getBrowserPosition(timeoutMs = LOCATION_GPS_TIMEOUT_MS) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      navigator.geolocation.getCurrentPosition(
        (position) =>
          finish({
            lat: position.coords.latitude,
            lon: position.coords.longitude,
            accuracy: position.coords.accuracy,
            timestamp: Number.isFinite(position.timestamp) ? position.timestamp : Date.now(),
            source: 'gps',
          }),
        () => finish(null),
        { enableHighAccuracy: true, maximumAge: 0, timeout: Math.max(1000, timeoutMs - 500) }
      );
    } catch {
      finish(null);
    }
  });
}

function goToUserFix(fix, zoom = 16, variant = 'gps') {
  setUserLocation(fix, variant);
  if (ui.mapReady && ui.view === 'map') {
    centerOn(fix, zoom);
  } else {
    ui.pendingCenter = { fix, zoom };
  }
}

function applyGpsFix(fix, { zoom = 16, notify = false } = {}) {
  ui.locationStatus = 'ok';
  ui.locationSource = 'gps';
  ui.locationError = null;
  ui.approxLocation = null;
  startGps();
  primeFix({
    lat: fix.lat,
    lon: fix.lon,
    accuracy: fix.accuracy,
    timestamp: fix.timestamp || Date.now(),
    source: 'gps',
  });
  goToUserFix(fix, zoom, 'gps');
  paintMapState();
  if (notify) toast('Mapa centrado en tu ubicación.', 'ok');
}

function applyNetworkLocation(net, { zoom = 12, notify = false } = {}) {
  ui.locationStatus = 'approx';
  ui.locationSource = 'ip';
  ui.locationError = null;
  ui.approxLocation = net;
  startGps();
  primeFix({
    lat: net.lat,
    lon: net.lon,
    accuracy: 1000,
    timestamp: Date.now(),
    source: 'ip',
  });
  goToUserFix({ lat: net.lat, lon: net.lon }, zoom, 'ip');
  paintMapState();
  if (notify) {
    toast(`Ubicación aproximada por red: ${networkLocationLabel(net) || 'tu zona'}.`, 'warn');
  }
}

function applyManualLocation(location, { zoom = 17, notify = false } = {}) {
  ui.locationStatus = 'manual';
  ui.locationSource = 'manual';
  ui.locationError = null;
  ui.approxLocation = null;
  const fix = {
    lat: location.lat,
    lon: location.lon,
    accuracy: 20,
    timestamp: Date.now(),
    source: 'manual',
  };
  startGps();
  primeFix(fix);
  goToUserFix(fix, zoom, 'manual');
  paintMapState();
  if (notify) toast('Ubicación guardada en este dispositivo.', 'ok');
}

async function tryGpsUpgrade(requestId) {
  const gps = await getBrowserPosition(LOCATION_GPS_TIMEOUT_MS);
  if (requestId !== ui.locationRequest) return;
  if (!gps || ui.adjustingLocation) return;
  if (ui.locationStatus === 'manual' || ui.locationStatus === 'approx') {
    ui.manualLocation = null;
    clearManualLocation();
    applyGpsFix(gps, { zoom: 16 });
  }
}

// Pide la ubicación real del dispositivo al abrir la app y centra el mapa ahí.
// Si el navegador no responde (WebView sin geolocalización), usa ubicación
// aproximada por red y ofrece ajuste manual. No inventa una ciudad fija.
async function locateUser({ manual = false, zoom = 16, forceGps = false } = {}) {
  if (ui.adjustingLocation) return;

  if (!manual && !forceGps && ui.manualLocation) {
    applyManualLocation(ui.manualLocation, { zoom });
    const requestId = ++ui.locationRequest;
    tryGpsUpgrade(requestId);
    return;
  }

  const button = $('btn-locate');
  const requestId = ++ui.locationRequest;
  const hadFallback = ui.locationStatus === 'manual' || ui.locationStatus === 'approx';
  if (manual) button.classList.add('is-busy');
  if (!hadFallback) {
    ui.locationStatus = 'locating';
    ui.locationError = null;
    paintMapState();
  }

  const gps = await getBrowserPosition(LOCATION_GPS_TIMEOUT_MS);
  if (requestId !== ui.locationRequest) {
    button.classList.remove('is-busy');
    return;
  }

  if (gps) {
    button.classList.remove('is-busy');
    applyGpsFix(gps, { zoom, notify: manual });
    return;
  }

  // El GPS del navegador no respondió. Si ya hay una ubicación manual o
  // aproximada, se conserva; si no, se consulta el respaldo por red.
  if (ui.manualLocation) {
    button.classList.remove('is-busy');
    applyManualLocation(ui.manualLocation, { zoom: 17 });
    if (manual) toast('El GPS no respondió; se mantiene tu ubicación ajustada.', 'warn');
    return;
  }

  if (!ui.approxLocation) {
    const net = await locateByNetwork({ timeoutMs: 5000 });
    if (requestId !== ui.locationRequest) {
      button.classList.remove('is-busy');
      return;
    }
    if (net) ui.approxLocation = net;
  }

  button.classList.remove('is-busy');
  if (ui.approxLocation) {
    applyNetworkLocation(ui.approxLocation, { zoom: 12, notify: false });
    if (manual) {
      toast(
        `Ubicación aproximada: ${networkLocationLabel(ui.approxLocation) || 'tu zona'}. Usá «Ajustar» para marcarla en el mapa.`,
        'warn'
      );
    }
  } else {
    ui.locationStatus = 'error';
    ui.locationError =
      'No se pudo obtener tu ubicación: el GPS del navegador no respondió y no hubo datos de red. Tocá «Ajustar» para marcarla en el mapa.';
    paintMapState();
    if (manual) toast(ui.locationError, 'warn');
  }
}

function startAdjustLocation() {
  closeSheet();
  ui.adjustingLocation = true;
  ui.locationRequest += 1;
  document.body.classList.add('is-adjusting');
  $('location-adjust').hidden = false;
  const reference =
    ui.manualLocation ||
    ui.approxLocation ||
    (ui.mapReports.length && Number.isFinite(ui.mapReports[0].lat)
      ? { lat: ui.mapReports[0].lat, lon: ui.mapReports[0].lon }
      : null);
  requestAnimationFrame(() => {
    resizeMap();
    if (reference) {
      centerOn(
        { lat: reference.lat, lon: reference.lon },
        ui.manualLocation ? 17 : ui.approxLocation ? 15 : 16
      );
    }
  });
  paintMapState();
}

function cancelAdjustLocation() {
  ui.adjustingLocation = false;
  document.body.classList.remove('is-adjusting');
  $('location-adjust').hidden = true;
  requestAnimationFrame(() => resizeMap());
  paintMapState();
}

function confirmAdjustLocation() {
  const center = currentCenter();
  if (!center) return;
  const location = {
    lat: center.lat,
    lon: center.lon,
    accuracy: 20,
    source: 'manual',
    saved_at: new Date().toISOString(),
  };
  ui.manualLocation = location;
  saveManualLocation(location);
  ui.adjustingLocation = false;
  document.body.classList.remove('is-adjusting');
  $('location-adjust').hidden = true;
  requestAnimationFrame(() => resizeMap());
  applyManualLocation(location, { zoom: 17, notify: true });
}

// ---------- GPS y estado ----------

function updatePendingBanner(state) {
  const pending = state.reports.filter((report) => report.status === 'pending_gps');
  const banner = $('pending-banner');
  const shutter = $('btn-shutter');

  if (!pending.length) {
    banner.hidden = true;
    shutter.disabled = false;
    return;
  }

  banner.hidden = false;
  shutter.disabled = true;
  const oldest = Math.min(...pending.map((report) => new Date(report.created_at).getTime()));
  const remaining = Math.max(
    0,
    Math.ceil((LIMITS.pendingGpsTtlMs - (Date.now() - oldest)) / 1000)
  );
  const evaluation = evaluateFix(state.gps.fix, Date.now(), LIMITS);
  const accuracyText = Number.isFinite(evaluation.accuracy)
    ? `±${Math.round(evaluation.accuracy)} m`
    : 'sin señal';
  $('pending-banner-detail').textContent = `Esperando GPS ≤ ${LIMITS.maxAccuracyM} m (ahora ${accuracyText}) · ${remaining} s`;
}

function updateGpsCard(state) {
  const fix = state.gps.fix;
  const evaluation = evaluateFix(fix, Date.now(), LIMITS);
  const light = $('gps-light');
  const title = $('gps-title');
  const detail = $('gps-detail');
  const accuracy = $('gps-accuracy');
  const hasPending = state.reports.some((report) => report.status === 'pending_gps');
  const fallbackSource =
    fix && (fix.source === 'manual' || fix.source === 'ip') ? fix.source : null;

  light.className = 'gps-light';
  if (fallbackSource === 'manual') {
    light.classList.add('ok');
    title.textContent = 'Ubicación manual lista';
    detail.textContent = 'Punto marcado por vos en el mapa · se usa al disparar';
    accuracy.textContent = '±20 m';
  } else if (fallbackSource === 'ip') {
    light.classList.add('warn');
    title.textContent = 'Ubicación aproximada';
    detail.textContent =
      'GPS del navegador sin respuesta. Podés disparar así o ajustar tu ubicación en el mapa.';
    accuracy.textContent = '±1 km';
  } else if (evaluation.ok) {
    light.classList.add('ok');
    title.textContent = 'GPS listo';
    const ageSeconds = Math.round((evaluation.ageMs || 0) / 1000);
    detail.textContent = `Fix de hace ${ageSeconds} s · se toma del dispositivo al disparar`;
    accuracy.textContent = `±${Math.round(evaluation.accuracy)} m`;
  } else {
    light.classList.add(evaluation.reason === 'missing' ? 'waiting' : 'bad');
    if (evaluation.reason === 'missing') {
      title.textContent = state.gps.error ? 'Sin ubicación' : 'Buscando GPS…';
      detail.textContent = state.gps.error
        ? state.gps.error.message
        : 'Necesitamos un fix de menos de 30 s y ±20 m.';
      accuracy.textContent = '';
    } else if (evaluation.reason === 'stale') {
      title.textContent = 'GPS desactualizado';
      detail.textContent = `El último fix tiene ${Math.round((evaluation.ageMs || 0) / 1000)} s. Máximo ${LIMITS.maxFixAgeMs / 1000} s.`;
      accuracy.textContent = `±${Math.round(evaluation.accuracy)} m`;
    } else if (evaluation.reason === 'inaccurate') {
      title.textContent = 'Precisión insuficiente';
      detail.textContent = `El GPS da ±${Math.round(evaluation.accuracy)} m; necesitamos ±${LIMITS.maxAccuracyM} m o mejor.`;
      accuracy.textContent = `±${Math.round(evaluation.accuracy)} m`;
    } else {
      title.textContent = 'Coordenadas inválidas';
      detail.textContent = describeGps(evaluation);
      accuracy.textContent = '';
    }
  }

  const usable = evaluation.ok || Boolean(fallbackSource);
  $('camera-caption').textContent = hasPending
    ? 'Foto guardada. Esperando GPS válido…'
    : fallbackSource === 'manual'
      ? 'Apuntá al árbol y dispará'
      : fallbackSource === 'ip'
        ? 'Podés disparar con ubicación aproximada'
        : evaluation.ok
          ? 'Apuntá al árbol y dispará'
          : 'Podés disparar: el reporte espera un GPS válido';
  $('btn-shutter').classList.toggle('is-blocked', !usable && !hasPending);
  updatePendingBanner(state);
}

function updateStatusBar(state) {
  const chipGps = $('chip-gps');
  const chipNet = $('chip-net');
  const chipQueue = $('chip-queue');

  const fix = state.gps.fix;
  if (fix && fix.source === 'manual') {
    chipGps.className = 'chip good';
    chipGps.innerHTML = `${icon('locate')}<span>Ubicación manual</span>`;
  } else if (fix && fix.source === 'ip') {
    chipGps.className = 'chip warn';
    chipGps.innerHTML = `${icon('locate')}<span>Ubicación aprox.</span>`;
  } else if (!state.gps.watching) {
    chipGps.className = 'chip';
    chipGps.innerHTML = `${icon('locate')}<span>GPS al disparar</span>`;
  } else {
    const evaluation = evaluateFix(fix, Date.now(), LIMITS);
    chipGps.className = `chip ${evaluation.ok ? 'good' : evaluation.reason === 'missing' ? 'wait' : 'warn'}`;
    chipGps.innerHTML = `${icon('locate')}<span>${
      evaluation.ok
        ? `GPS ±${Math.round(evaluation.accuracy)} m`
        : evaluation.reason === 'missing'
          ? 'Buscando GPS'
          : 'GPS débil'
    }</span>`;
  }

  chipNet.className = `chip ${state.online ? 'good' : 'warn'}`;
  chipNet.innerHTML = `${icon(state.online ? 'cloud' : 'cloudOff')}<span>${
    !state.backend.configured ? 'Modo local' : state.online ? 'En línea' : 'Sin conexión'
  }</span>`;

  const pending = state.reports.filter((report) =>
    ['pending_gps', 'queued', 'uploading'].includes(report.status)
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

// ---------- cámara ----------

let cameraStarting = false;

async function startCamera() {
  if (liveCamera.isActive || cameraStarting) return;
  cameraStarting = true;
  $('camera-off').hidden = true;
  try {
    await liveCamera.start();
    $('camera-off').hidden = true;
  } catch (error) {
    $('camera-off').hidden = false;
    $('camera-off-text').textContent = cameraErrorMessage(error);
  } finally {
    cameraStarting = false;
  }
}

function stopCamera() {
  liveCamera.stop();
}

async function shoot() {
  const state = getState();
  if (state.capturing) return;

  const button = $('btn-shutter');
  button.classList.add('is-firing');
  setTimeout(() => button.classList.remove('is-firing'), 320);
  const capturedAt = Date.now();

  if (!liveCamera.isActive) {
    $('native-camera-input').click();
    return;
  }

  try {
    const result = await shootFromVideo($('camera-video'), capturedAt);
    await afterCapture(result);
  } catch (error) {
    toast(error?.message || 'No se pudo capturar la foto.', 'error');
  }
}

async function afterCapture({ report, evaluation }) {
  await refreshMap();

  if (report.status === 'pending_gps') {
    toast(
      `Foto guardada, esperando GPS válido. ${describeGps(evaluation)} Se completa automáticamente al mejorar la señal.`,
      'warn'
    );
    return;
  }

  if (report.location_source === 'ip') {
    toast(
      'Reporte local con ubicación aproximada por red. No se envía al servidor sin GPS preciso; usá «Ajustar» si querés marcar tu zona.',
      'warn'
    );
  } else if (report.location_source === 'manual') {
    toast(
      'Reporte local con ubicación ajustada a mano. No se envía al servidor sin GPS preciso.',
      'warn'
    );
  } else if (report.status === 'active') {
    toast('Árbol reportado y agregado al mapa de este dispositivo.', 'ok');
  } else if (!getState().online) {
    toast('Sin conexión: el reporte quedó en cola y se subirá al reconectar.', 'warn');
  } else {
    toast('Árbol reportado. Subiendo…', 'ok');
    scheduleSync(150);
  }

  setView('map');
  if (report.lat != null) {
    requestAnimationFrame(() => centerOn({ lat: report.lat, lon: report.lon }, 17));
  }
  renderReports(getState());
}

async function handleFile(file, source) {
  if (!file) return;
  try {
    const capturedAt = Date.now();
    const result = await takePhoto(file, source, capturedAt);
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
  const pendingSeconds =
    report.status === 'pending_gps'
      ? Math.max(
          0,
          Math.round(
            (LIMITS.pendingGpsTtlMs - (now - new Date(report.created_at).getTime())) / 1000
          )
        )
      : null;

  const coords =
    report.lat != null && report.lon != null
      ? `${Number(report.lat).toFixed(5)}, ${Number(report.lon).toFixed(5)}`
      : 'sin coordenada todavía';
  const canRetry =
    report.status === 'failed' && Number.isFinite(report.lat) && Number.isFinite(report.lon);
  const canDiscard = report.status !== 'synced';
  const isApprox =
    report.location_source === 'ip' ||
    report.location_source === 'manual' ||
    (Number.isFinite(report.accuracy) && report.accuracy > 20);
  const accuracyLabel = Number.isFinite(report.accuracy)
    ? `±${Math.round(report.accuracy)} m${isApprox ? ' · aproximada' : ''}`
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
        <p class="report-accuracy">${accuracyLabel}${
          pendingSeconds !== null ? ` · vence en ${pendingSeconds} s` : ''
        }</p>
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
      let url = ui.thumbCache.get(report.id);
      if (!url) {
        url = await reportImageUrl(report);
        if (url) ui.thumbCache.set(report.id, url);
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
      gps: state.gps.fix
        ? {
            accuracy: Math.round(state.gps.fix.accuracy),
            ageMs: Math.max(0, Date.now() - state.gps.fix.timestamp),
            source: state.gps.fix.source || 'gps',
          }
        : null,
      gpsError: state.gps.error?.message || null,
      ubicacion: {
        estado: ui.locationStatus,
        origen: ui.locationSource,
        aproximada: ui.approxLocation
          ? {
              label: networkLocationLabel(ui.approxLocation),
              lat: ui.approxLocation.lat,
              lon: ui.approxLocation.lon,
              provider: ui.approxLocation.provider,
            }
          : null,
        manual: ui.manualLocation
          ? { lat: ui.manualLocation.lat, lon: ui.manualLocation.lon }
          : null,
      },
      cola: state.reports.reduce((acc, report) => {
        acc[report.status] = (acc[report.status] || 0) + 1;
        return acc;
      }, {}),
      ultimaSync: state.lastSyncAt,
      ultimoError: state.lastSyncError,
      usuarioLocal: getLocalUserId().slice(0, 12) + '…',
      reglas: { maxFixAgeMs: LIMITS.maxFixAgeMs, maxAccuracyM: LIMITS.maxAccuracyM },
      contexto: window.isSecureContext ? 'seguro' : 'no seguro',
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
    await fetchActiveReports(1);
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
  $('native-camera-input').addEventListener('change', (event) => {
    handleFile(event.target.files && event.target.files[0], 'native-camera');
  });

  $('btn-discard-pending').addEventListener('click', async () => {
    const pending = getState().reports.find((report) => report.status === 'pending_gps');
    if (!pending) return;
    await discardReport(pending.id);
    await refreshMap();
    toast('Foto descartada.');
  });

  $('btn-locate').addEventListener('click', () => {
    if (ui.adjustingLocation) return;
    locateUser({ manual: true, zoom: 16, forceGps: true });
  });

  $('map-hint-action').addEventListener('click', () => {
    startAdjustLocation();
  });
  $('btn-adjust-cancel').addEventListener('click', () => {
    cancelAdjustLocation();
  });
  $('btn-adjust-use').addEventListener('click', () => {
    confirmAdjustLocation();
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
      const cached = ui.thumbCache.get(id);
      if (cached) {
        URL.revokeObjectURL(cached);
        ui.thumbCache.delete(id);
      }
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
        toast('Ese reporte todavía no tiene coordenada: volvé a la cámara para completar el GPS.', 'warn');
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
    if (document.visibilityState === 'visible') {
      scheduleSync(0);
      if (ui.view === 'map') refreshMap();
      // Si la ubicación todavía no está resuelta, se vuelve a pedir en primer
      // plano (los navegadores pueden bloquear el pedido hecho en segundo plano).
      if (
        ui.locationStatus !== 'ok' &&
        ui.locationStatus !== 'manual' &&
        ui.locationStatus !== 'approx'
      ) {
        locateUser({ zoom: 16 });
      }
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

  await refreshConfig();
  await recoverInterrupted();
  ui.manualLocation = loadManualLocation();

  // Si quedó una foto esperando GPS, arrancamos el watch para resolverla.
  if (getState().reports.some((report) => report.status === 'pending_gps')) {
    startGps();
  }

  subscribe((state) => {
    updateStatusBar(state);
    updateGpsCard(state);
    paintMapState();
    if (ui.view === 'reports') renderReports(state);
    if (ui.view === 'settings') updateDiag();
  });

  initMapOnce();
  await refreshMap();
  renderReports(getState());
  setView('map');
  if (ui.settingsEnabled) setView('settings');
  locateUser({ zoom: 16 });

  // Cada segundo: avanza pending_gps (completa con fix válido o vence a los 2 min),
  // refresca la UI de GPS y el diagnóstico.
  setInterval(async () => {
    const before = getState()
      .reports.filter((report) => report.status === 'pending_gps')
      .map((report) => report.id);
    const changed = await tick(Date.now());
    if (changed) {
      await refreshMap();
      const resolved = getState().reports.find(
        (report) => before.includes(report.id) && report.status !== 'pending_gps'
      );
      if (resolved) {
        if (resolved.status === 'failed') {
          toast(resolved.last_error || 'No se obtuvo GPS válido a tiempo.', 'warn');
        } else {
          const sourceLabel =
            resolved.location_source === 'ip'
              ? 'Ubicación aproximada lista'
              : resolved.location_source === 'manual'
                ? 'Ubicación manual lista'
                : 'GPS listo';
          const approximateResolved =
            resolved.location_source === 'ip' || resolved.location_source === 'manual';
          toast(
            resolved.status === 'active'
              ? approximateResolved
                ? `${sourceLabel}: reporte guardado solo en este dispositivo.`
                : `${sourceLabel}: reporte agregado al mapa.`
              : `${sourceLabel}: reporte en cola de subida.`,
            approximateResolved ? 'warn' : 'ok'
          );
          if (ui.view === 'capture') setView('map');
          if (resolved.lat != null) {
            requestAnimationFrame(() => centerOn({ lat: resolved.lat, lon: resolved.lon }, 17));
          }
          if (resolved.status === 'queued') scheduleSync(100);
        }
      }
    }
    updateStatusBar(getState());
    updateGpsCard(getState());
    if (ui.view === 'settings') updateDiag();
    const fix = getState().gps.fix;
    if (fix) {
      const variant = fix.source || 'gps';
      setUserLocation(fix, variant);
      if (fix.source === 'gps' && (ui.locationStatus !== 'ok' || ui.locationSource !== 'gps')) {
        const evaluation = evaluateFix(fix, Date.now(), LIMITS);
        if (evaluation.ok) {
          ui.locationStatus = 'ok';
          ui.locationSource = 'gps';
          ui.locationError = null;
          ui.approxLocation = null;
          if (ui.manualLocation) {
            ui.manualLocation = null;
            clearManualLocation();
          }
          goToUserFix(fix, 16, 'gps');
          paintMapState();
        }
      }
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
