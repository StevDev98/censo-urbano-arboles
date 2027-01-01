import { LIMITS, isBackendConfigured, loadConfig } from './config.js';
import { evaluateFix } from './gps.js';
import { captureVideoFrame, processImageFile } from './image.js';
import {
  clearReports,
  deleteReport,
  getAllReports,
  getReport,
  putReport,
} from './db.js';
import { fetchActiveReports, uploadReport } from './backend.js';
import { safeImageSrc, uuid } from './util.js';
import {
  getLastError,
  getLatestFix,
  invalidateFix,
  startWatching,
  stopWatching,
  subscribe as subscribeLocation,
} from './location.js';

// State machine de la cola. Las capturas nuevas solo nacen con un fix GPS real
// válido congelado en el instante del disparo:
//   queued      -> hay fix válido, falta subir
//   uploading   -> subida en curso
//   synced      -> el backend confirmó
//   failed      -> error no reintentable (revisar el backend configurado)
//   active      -> reporte guardado solo en este dispositivo
// Los estados pending_gps y las fuentes 'ip'/'manual' solo existen en reportes
// antiguos: se conservan visibles, pero no se completan ni cuentan para el censo.

const state = {
  reports: [],
  gps: {
    fix: null,
    error: null,
    lastGeoError: null,
    permission: 'unknown',
    watching: false,
  },
  backend: { configured: false },
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  syncing: false,
  lastSyncAt: null,
  lastSyncError: null,
  capturing: false,
};

const listeners = new Set();
let syncTimer = null;
let syncRequested = false;
let locationUnsubscribe = null;

function errorText(error, fallback = 'Error desconocido') {
  if (!error) return fallback;
  if (typeof error === 'string') return error;
  return error.message || error.name || String(error) || fallback;
}

// Un reporte es válido para el censo oficial solo si su ubicación proviene del
// GPS del dispositivo, con precisión ≤ 20 m y con una lectura de ≤ 30 s.
export function isOfficialGpsReport(report) {
  if (!report) return false;
  const age = Number.isFinite(report.gps_age_ms) ? report.gps_age_ms : 0;
  return Boolean(
    report.location_source === 'gps' &&
      Number.isFinite(report.lat) &&
      Number.isFinite(report.lon) &&
      Number.isFinite(report.accuracy) &&
      report.accuracy >= 0 &&
      report.accuracy <= LIMITS.maxAccuracyM &&
      age <= LIMITS.maxFixAgeMs &&
      report.status !== 'pending_gps'
  );
}

export function isApproximateReport(report) {
  if (!report) return false;
  return !isOfficialGpsReport(report);
}

const UPLOAD_SOURCES = new Set(['gps', 'exif', 'ip', 'manual']);

export function isUploadableReport(report) {
  if (!report) return false;
  if (report.status === 'pending_gps') return false;
  if (!Number.isFinite(report.lat) || !Number.isFinite(report.lon)) return false;
  if (!Number.isFinite(report.accuracy) || report.accuracy < 0) return false;
  const source = report.location_source || 'gps';
  return UPLOAD_SOURCES.has(source);
}

function emit() {
  listeners.forEach((listener) => {
    try {
      listener(state);
    } catch {
      // a broken listener must not break the app
    }
  });
}

export function subscribe(listener) {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

export function getState() {
  return state;
}

export async function refreshConfig() {
  state.backend = { configured: isBackendConfigured(loadConfig()) };
  emit();
  return state.backend;
}

export async function loadReports() {
  state.reports = await getAllReports();
  emit();
  return state.reports;
}

export function startGps() {
  if (state.gps.watching) return;
  startWatching();
  if (locationUnsubscribe) locationUnsubscribe();
  locationUnsubscribe = subscribeLocation((locationState) => {
    state.gps = locationState;
    emit();
  });
}

export function stopGps({ clearFix = false } = {}) {
  stopWatching();
  if (clearFix) invalidateFix();
  if (locationUnsubscribe) {
    locationUnsubscribe();
    locationUnsubscribe = null;
  }
}

// Congela la lectura GPS vigente en el instante indicado. Devuelve la lectura
// aunque sea imprecisa o vieja: se usará como ubicación aproximada. Solo
// devuelve fix null si el navegador no entregó ninguna lectura GPS con
// coordenadas válidas.
export function freezeCaptureFix(now = Date.now()) {
  const candidate = getLatestFix();
  const evaluation = evaluateFix(candidate, now, LIMITS);
  const usable =
    candidate &&
    Number.isFinite(candidate.lat) &&
    Number.isFinite(candidate.lon) &&
    Number.isFinite(candidate.accuracy) &&
    candidate.accuracy >= 0 &&
    candidate.lat >= -90 &&
    candidate.lat <= 90 &&
    candidate.lon >= -180 &&
    candidate.lon <= 180 &&
    Number.isFinite(candidate.timestamp) &&
    (!candidate.source || candidate.source === 'gps');
  if (!usable) return { fix: null, evaluation, official: false };
  return {
    fix: {
      lat: candidate.lat,
      lon: candidate.lon,
      accuracy: candidate.accuracy,
      timestamp: candidate.timestamp,
      source: 'gps',
    },
    evaluation,
    official: evaluation.ok,
  };
}

function locationFromFrozen(frozen, now) {
  if (!frozen || !frozen.fix) return null;
  const fix = frozen.fix;
  return {
    lat: fix.lat,
    lon: fix.lon,
    accuracy: fix.accuracy,
    location_source: 'gps',
    fix_timestamp: fix.timestamp,
    gps_age_ms: Math.max(0, Math.round(frozen.evaluation?.ageMs ?? now - fix.timestamp)),
    official: frozen.official === true,
  };
}

// Crea el reporte con la foto y la ubicación congelada al disparar. Acepta
// ubicación GPS real o una ubicación aproximada (EXIF, IP, última conocida).
// Si la ubicación no tiene coordenadas, guarda el reporte solo en este
// dispositivo para no bloquear nunca al censista.
export async function createReport({
  image,
  source = 'camera',
  now = Date.now(),
  frozenFix = null,
  location = null,
}) {
  let loc = location;
  let evaluation = null;
  if (!loc) {
    const frozen = frozenFix || freezeCaptureFix(now);
    evaluation = frozen.evaluation;
    loc = locationFromFrozen(frozen, now);
    if (!loc) {
      return { report: null, evaluation };
    }
  }

  const hasCoords =
    Number.isFinite(loc.lat) &&
    Number.isFinite(loc.lon) &&
    loc.lat >= -90 &&
    loc.lat <= 90 &&
    loc.lon >= -180 &&
    loc.lon <= 180;
  const fixMs = Number.isFinite(loc.fix_timestamp)
    ? loc.fix_timestamp
    : Date.parse(loc.fix_timestamp);
  const fixTimestamp = Number.isFinite(fixMs) ? fixMs : now;
  const age = Number.isFinite(loc.gps_age_ms)
    ? Math.max(0, Math.round(loc.gps_age_ms))
    : Math.max(0, Math.round(now - fixTimestamp));
  const locationSource = hasCoords ? loc.location_source || 'gps' : 'none';
  const backend = hasCoords && isBackendConfigured(loadConfig());
  const report = {
    id: uuid(),
    image,
    lat: hasCoords ? loc.lat : null,
    lon: hasCoords ? loc.lon : null,
    accuracy:
      hasCoords && Number.isFinite(loc.accuracy) && loc.accuracy >= 0
        ? loc.accuracy
        : hasCoords
          ? 5000
          : null,
    captured_at: new Date(now).toISOString(),
    fix_timestamp: new Date(fixTimestamp).toISOString(),
    gps_age_ms: hasCoords ? age : 0,
    gps_reason: null,
    location_source: locationSource,
    census_valid: Boolean(hasCoords && loc.official === true),
    source,
    status: backend ? 'queued' : 'active',
    local_only: !backend,
    attempts: 0,
    last_error: null,
    remote_id: null,
    remote_status: null,
    synced_at: null,
    created_at: new Date(now).toISOString(),
  };

  await putReport(report);
  await loadReports();
  return { report, evaluation };
}

export function describeGps(evaluation) {
  if (!evaluation) return '';
  switch (evaluation.reason) {
    case 'missing':
      return 'Sin señal GPS todavía.';
    case 'source':
      return 'La ubicación no proviene del GPS del dispositivo.';
    case 'stale':
      return `El GPS está viejo (${Math.round((evaluation.ageMs || 0) / 1000)} s).`;
    case 'inaccurate':
      return `Precisión insuficiente (±${Math.round(evaluation.accuracy || 0)} m).`;
    case 'invalid':
      return 'Coordenadas inválidas.';
    default:
      return 'GPS válido.';
  }
}

// Reintenta todos los reportes en cola. La RPC del backend es idempotente por id,
// así que un timeout durante la subida no genera duplicados.
export async function syncNow({ manual = false } = {}) {
  if (state.syncing) {
    syncRequested = true;
    return { skipped: true };
  }
  state.syncing = true;
  emit();

  let uploaded = 0;
  let failed = 0;
  try {
    const config = loadConfig();
    if (!isBackendConfigured(config)) {
      state.lastSyncError = 'Supabase no está configurado.';
      return { skipped: true };
    }
    if (!state.online) {
      state.lastSyncError = 'Sin conexión.';
      return { offline: true };
    }

    // Si el backend se configuró o la red volvió después de crear reportes
    // locales, esos reportes activos deben entrar a la cola antes de sincronizar.
    // Los fallidos solo se reintentan en una sincronización manual (o al
    // reconectar el backend), no en cada reintento automático.
    await enqueueLocalOnly({ retryFailed: manual });

    const all = await getAllReports();
    const queued = all.filter(
      (report) => report.status === 'queued' && isUploadableReport(report)
    );
    state.lastSyncError = null;

    for (const queuedReport of queued) {
      const current = await getReport(queuedReport.id);
      if (!current || current.status !== 'queued') continue;
      await putReport({ ...current, status: 'uploading' });
      try {
        const remote = await uploadReport(current);
        const latest = await getReport(current.id);
        if (!latest) continue;
        await putReport({
          ...latest,
          status: 'synced',
          remote_id: remote.id,
          remote_status: remote.status,
          duplicate_of: remote.duplicate_of,
          synced_at: new Date().toISOString(),
          last_error: null,
        });
        uploaded += 1;
      } catch (error) {
        const attempts = (current.attempts || 0) + 1;
        const transient = error?.retryable === true;
        const fatal = error?.code === 'CONFIG' || error?.code === 'AUTH';
        const latest = await getReport(current.id);
        if (!latest) {
          if (fatal) break;
          continue;
        }
        failed += 1;
        await putReport({
          ...latest,
          status: transient ? 'queued' : 'failed',
          attempts,
          last_error: errorText(error),
        });
        state.lastSyncError = errorText(error);
        if (fatal) break;
      }
    }

    state.lastSyncAt = new Date().toISOString();
    return { uploaded, failed };
  } catch (error) {
    state.lastSyncError = errorText(error);
    return { error: state.lastSyncError };
  } finally {
    state.syncing = false;
    await loadReports();
    emit();
    if (manual || syncRequested) {
      syncRequested = false;
      scheduleSync(50);
    }
  }
}

export function scheduleSync(delay = 0) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncNow().catch(() => {});
  }, delay);
}

export function setOnline(online) {
  state.online = online;
  emit();
  if (online) scheduleSync(400);
}

export async function retryReport(id) {
  const report = await getReport(id);
  if (!report) return;
  if (report.status === 'failed') {
    const hasCoords = Number.isFinite(report.lat) && Number.isFinite(report.lon);
    if (!hasCoords) {
      await putReport({
        ...report,
        last_error: 'Foto antigua sin GPS validado. No se completa con una ubicación posterior.',
      });
      await loadReports();
      return;
    }
    await putReport({ ...report, status: 'queued', last_error: null });
    await loadReports();
    scheduleSync(50);
  } else {
    scheduleSync(50);
  }
}

export async function discardReport(id) {
  await deleteReport(id);
  await loadReports();
}

export async function discardAll() {
  await clearReports();
  await loadReports();
}

export async function takePhoto(file, source = 'file', capturedAt = Date.now(), location = null) {
  state.capturing = true;
  emit();
  try {
    const image = await processImageFile(file);
    return await createReport({ image, source, now: capturedAt, location });
  } finally {
    state.capturing = false;
    emit();
  }
}

export async function shootFromVideo(video, capturedAt = Date.now(), location = null) {
  state.capturing = true;
  emit();
  try {
    const image = await captureVideoFrame(video);
    return await createReport({ image, source: 'camera', now: capturedAt, location });
  } finally {
    state.capturing = false;
    emit();
  }
}

// Reportes remotos del mapa: los del backend más los locales aún no sincronizados,
// para que el usuario vea su árbol recién reportado aunque falle la red.
export async function loadMapReports() {
  const local = await getAllReports();
  const localVisible = local
    .filter((report) => Number.isFinite(report.lat) && Number.isFinite(report.lon))
    .map((report) => ({
      id: report.id,
      lat: report.lat,
      lon: report.lon,
      accuracy: report.accuracy,
      captured_at: report.captured_at,
      created_at: report.created_at,
      fix_timestamp: report.fix_timestamp || null,
      gps_age_ms: report.gps_age_ms ?? null,
      image_url: report.image_url || null,
      location_source: report.location_source || null,
      local: true,
      status: report.status === 'synced' ? report.remote_status || 'active' : report.status,
      duplicate_of: report.duplicate_of || null,
    }));

  let remote = [];
  let remoteError = null;
  if (isBackendConfigured(loadConfig()) && state.online) {
    try {
      remote = await fetchActiveReports();
    } catch (error) {
      remoteError = error?.message || 'No se pudieron cargar los reportes.';
    }
  }

  const byId = new Map();
  remote.forEach((report) => byId.set(report.id, report));
  localVisible.forEach((report) => {
    const existing = byId.get(report.id);
    byId.set(report.id, existing ? { ...existing, local: true } : report);
  });

  return { reports: [...byId.values()], remoteError };
}

// Devuelve la imagen del reporte para mostrarla: la local si existe, si no la URL.
export async function reportImageUrl(report) {
  if (report.image instanceof Blob) return URL.createObjectURL(report.image);
  if (report.image_url) return safeImageSrc(report.image_url);
  if (report.id) {
    const stored = await getReport(report.id);
    if (stored?.image instanceof Blob) return URL.createObjectURL(stored.image);
    if (stored?.image_url) return safeImageSrc(stored.image_url);
  }
  return '';
}

// Repara estados que quedaron colgados por una recarga durante la subida.
// Los pending_gps antiguos no se tocan: no se completan con un GPS posterior.
export async function recoverInterrupted() {
  const all = await getAllReports();
  for (const report of all) {
    const hasCoords = Number.isFinite(report.lat) && Number.isFinite(report.lon);
    if (report.status === 'uploading') {
      await putReport({ ...report, status: hasCoords ? 'queued' : 'active' });
    } else if (report.status === 'queued' && !hasCoords) {
      await putReport({ ...report, status: 'active', local_only: true });
    }
  }
  await loadReports();
}

export function fixNow() {
  const fix = getLatestFix();
  return { fix, evaluation: evaluateFix(fix, Date.now(), LIMITS), error: getLastError() };
}

// Al conectar Supabase, los reportes que estaban solo en el dispositivo pasan a
// la cola de subida, y los que habían fallado con coordenadas se reintentan.
export async function enqueueLocalOnly({ retryFailed = true } = {}) {
  const all = await getAllReports();
  let moved = 0;
  for (const report of all) {
    const hasCoords = Number.isFinite(report.lat) && Number.isFinite(report.lon);
    const localActive = report.status === 'active' && !report.remote_id && hasCoords;
    const failedWithCoords =
      retryFailed &&
      report.status === 'failed' &&
      hasCoords;
    if (localActive || failedWithCoords) {
      await putReport({
        ...report,
        status: 'queued',
        local_only: false,
        last_error: null,
      });
      moved += 1;
    }
  }
  if (moved) await loadReports();
  return moved;
}
