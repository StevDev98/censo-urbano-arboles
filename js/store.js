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
import { uuid } from './util.js';
import {
  getLastError,
  getLatestFix,
  startWatching,
  stopWatching,
  subscribe as subscribeLocation,
} from './location.js';

// State machine de la cola:
//   pending_gps -> la foto se tomó sin fix válido; se espera un fix fresco
//   queued      -> hay fix válido, falta subir
//   uploading   -> subida en curso
//   synced      -> el backend confirmó
//   failed      -> error no reintentable (revisar el backend configurado)

const state = {
  reports: [],
  gps: { fix: null, error: null, watching: false },
  backend: { configured: false },
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  syncing: false,
  lastSyncAt: null,
  lastSyncError: null,
  capturing: false,
};

const listeners = new Set();
let syncTimer = null;
let pendingGpsStartedAt = null;

function errorText(error, fallback = 'Error desconocido') {
  if (!error) return fallback;
  if (typeof error === 'string') return error;
  return error.message || error.name || String(error) || fallback;
}

// Un fix "manual" (elegido por el usuario en el mapa) o "ip" (aproximado por
// red) se acepta cuando el GPS del navegador no entrega posiciones. Solo estos
// orígenes pueden saltar la regla de ≤20 m; el GPS real sigue exigiéndola.
function isFallbackFix(fix) {
  return Boolean(
    fix &&
      (fix.source === 'manual' || fix.source === 'ip') &&
      Number.isFinite(fix.lat) &&
      Number.isFinite(fix.lon)
  );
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
  subscribeLocation(({ fix, error, watching }) => {
    state.gps = { fix, error, watching };
    emit();
    if (fix && state.reports.some((report) => report.status === 'pending_gps')) {
      pendingGpsStartedAt = pendingGpsStartedAt ?? Date.now();
    }
  });
}

export function stopGps() {
  stopWatching();
}

// Crea el reporte con la foto y el fix más reciente. El estado depende de si ese
// fix cumple frescura + precisión en el momento exacto del disparo.
export async function createReport({ image, source = 'camera', now = Date.now() }) {
  const fix = getLatestFix(now);
  const evaluation = evaluateFix(fix, now, LIMITS);
  const approximate = isFallbackFix(fix);
  const fallback = !evaluation.ok && approximate;
  const accepted = evaluation.ok || fallback;
  const acceptedEvaluation = fallback
    ? { ...evaluation, ok: true, reason: null, fallback: fix.source }
    : evaluation;
  const backend = isBackendConfigured(loadConfig());
  const canUpload = Boolean(backend && accepted && !approximate);
  const locationSource = accepted
    ? fix.source === 'manual' || fix.source === 'ip'
      ? fix.source
      : 'gps'
    : null;

  const report = {
    id: uuid(),
    image,
    lat: accepted ? fix.lat : null,
    lon: accepted ? fix.lon : null,
    accuracy: accepted ? fix.accuracy : evaluation.accuracy,
    captured_at: new Date(now).toISOString(),
    fix_timestamp: accepted ? (fallback ? now : fix.timestamp) : null,
    gps_age_ms: evaluation.ageMs,
    gps_reason: accepted ? null : evaluation.reason,
    location_source: locationSource,
    source,
    status: accepted ? (canUpload ? 'queued' : 'active') : 'pending_gps',
    local_only: accepted ? !canUpload : false,
    attempts: 0,
    last_error: null,
    remote_id: null,
    remote_status: null,
    synced_at: null,
    created_at: new Date(now).toISOString(),
  };

  await putReport(report);
  await loadReports();
  return { report, evaluation: acceptedEvaluation };
}

export function describeGps(evaluation) {
  if (!evaluation) return '';
  switch (evaluation.reason) {
    case 'missing':
      return 'Sin señal GPS todavía.';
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

export function pendingGpsCountdown(now = Date.now()) {
  const pendings = state.reports.filter((report) => report.status === 'pending_gps');
  if (!pendings.length) return null;
  const oldest = Math.min(...pendings.map((report) => new Date(report.created_at).getTime()));
  const remaining = LIMITS.pendingGpsTtlMs - (now - oldest);
  return remaining > 0 ? remaining : 0;
}

// Un reporte pending_gps se completa cuando llega un fix fresco dentro de la
// ventana TTL. Si la ventana se vence, se descarta: no se georreferencia una foto
// vieja con una ubicación nueva (SPEC §3.1).
async function settlePendingGps(now) {
  const pendings = state.reports.filter((report) => report.status === 'pending_gps');
  if (!pendings.length) return false;

  const fix = getLatestFix(now);
  const evaluation = evaluateFix(fix, now, LIMITS);
  const fallback = isFallbackFix(fix);
  const backend = isBackendConfigured(loadConfig());
  let changed = false;

  for (const report of pendings) {
    const createdAt = new Date(report.created_at).getTime();
    if (evaluation.ok || fallback) {
      const canUpload = Boolean(backend && evaluation.ok && !fallback);
      await putReport({
        ...report,
        lat: fix.lat,
        lon: fix.lon,
        accuracy: fix.accuracy,
        fix_timestamp: fallback ? now : fix.timestamp,
        gps_age_ms: evaluation.ageMs,
        gps_reason: null,
        location_source: fallback ? fix.source : 'gps',
        status: canUpload ? 'queued' : 'active',
        local_only: !canUpload,
      });
      changed = true;
    } else if (now - createdAt > LIMITS.pendingGpsTtlMs) {
      await putReport({
        ...report,
        status: 'failed',
        last_error:
          'Sin GPS válido dentro de los 2 minutos posteriores a la foto. Acércate al árbol y vuelve a disparar.',
      });
      changed = true;
    }
  }

  if (changed) await loadReports();
  return changed;
}

// Reintenta todos los reportes en cola. La RPC del backend es idempotente por id,
// así que un timeout durante la subida no genera duplicados.
export async function syncNow({ manual = false } = {}) {
  if (state.syncing) return { skipped: true };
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

    const all = await getAllReports();
    const queued = all.filter(
      (report) =>
        report.status === 'queued' &&
        report.location_source !== 'ip' &&
        report.location_source !== 'manual'
    );
    state.lastSyncError = null;

    for (const report of queued) {
      await putReport({ ...report, status: 'uploading' });
      try {
        const remote = await uploadReport(report);
        await putReport({
          ...report,
          status: 'synced',
          remote_id: remote.id,
          remote_status: remote.status,
          duplicate_of: remote.duplicate_of,
          synced_at: new Date().toISOString(),
          last_error: null,
        });
        uploaded += 1;
      } catch (error) {
        failed += 1;
        const attempts = (report.attempts || 0) + 1;
        const transient = error?.retryable === true;
        await putReport({
          ...report,
          status: transient ? 'queued' : 'failed',
          attempts,
          last_error: errorText(error),
        });
        state.lastSyncError = errorText(error);
        if (error?.code === 'CONFIG' || error?.code === 'AUTH') break;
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
    if (manual) scheduleSync();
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
    const approximate =
      report.location_source === 'ip' || report.location_source === 'manual';
    if (!hasCoords) {
      // Falló el GPS: vuelve a esperar un fix válido con una ventana nueva de 2 min.
      await putReport({
        ...report,
        status: 'pending_gps',
        created_at: new Date().toISOString(),
        last_error: null,
      });
      await loadReports();
      return;
    }
    if (approximate) {
      await putReport({
        ...report,
        status: 'active',
        local_only: true,
        last_error: null,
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

export async function takePhoto(file, source = 'file', capturedAt = Date.now()) {
  state.capturing = true;
  emit();
  try {
    const image = await processImageFile(file);
    return await createReport({ image, source, now: capturedAt });
  } finally {
    state.capturing = false;
    emit();
  }
}

export async function shootFromVideo(video, capturedAt = Date.now()) {
  state.capturing = true;
  emit();
  try {
    const image = await captureVideoFrame(video);
    return await createReport({ image, source: 'camera', now: capturedAt });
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
  if (report.image_url) return report.image_url;
  if (report.id) {
    const stored = await getReport(report.id);
    if (stored?.image instanceof Blob) return URL.createObjectURL(stored.image);
  }
  return '';
}

// Repara estados que quedaron colgados por una recarga durante la subida.
export async function recoverInterrupted() {
  const all = await getAllReports();
  for (const report of all) {
    const approximate =
      report.location_source === 'ip' || report.location_source === 'manual';
    if (report.status === 'uploading') {
      await putReport({ ...report, status: approximate ? 'active' : 'queued' });
    } else if (report.status === 'queued' && approximate) {
      await putReport({ ...report, status: 'active', local_only: true });
    }
  }
  await loadReports();
}

export function fixNow() {
  const fix = getLatestFix();
  return { fix, evaluation: evaluateFix(fix, Date.now(), LIMITS), error: getLastError() };
}

// Avanza los pending_gps: los completa con un fix válido o los vence a los 2 min.
export async function tick(now = Date.now()) {
  return settlePendingGps(now);
}

// Al conectar Supabase, los reportes que estaban solo en el dispositivo pasan a
// la cola de subida, y los que habían fallado con coordenadas se reintentan.
export async function enqueueLocalOnly() {
  const all = await getAllReports();
  let moved = 0;
  for (const report of all) {
    const approximate =
      report.location_source === 'ip' || report.location_source === 'manual';
    const localActive = report.status === 'active' && !report.remote_id && !approximate;
    const failedWithCoords =
      report.status === 'failed' &&
      Number.isFinite(report.lat) &&
      Number.isFinite(report.lon) &&
      !approximate;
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
