import { chooseBestFix, evaluateFix, normalizeFix } from './gps.js';

// Servicio de ubicación en tiempo real. Usa watchPosition con maximumAge: 0 para
// no aceptar posiciones cacheadas del sistema; el timestamp de cada fix se
// valida luego en gps.js contra el reloj del dispositivo. Se guardan las últimas
// lecturas para conservar la mejor señal reciente si una lectura nueva es peor.

const HISTORY_MS = 120000;
const MAX_FIXES = 12;

let watchId = null;
let recentFixes = [];
let fallbackFix = null;
let lastError = null;
const listeners = new Set();

function pruneHistory(now) {
  recentFixes = recentFixes
    .filter((fix) => now - fix.timestamp <= HISTORY_MS)
    .slice(-MAX_FIXES);
}

function currentFix(now = Date.now()) {
  pruneHistory(now);
  const gpsFix = chooseBestFix(recentFixes, now);
  if (gpsFix && evaluateFix(gpsFix, now).ok) return gpsFix;
  return fallbackFix || gpsFix;
}

function snapshot() {
  const now = Date.now();
  return { fix: currentFix(now), error: lastError, watching: watchId !== null };
}

function emit() {
  const state = snapshot();
  listeners.forEach((listener) => {
    try {
      listener(state);
    } catch {
      // un listener roto no debe detener el watcher
    }
  });
}

function errorFor(code) {
  switch (code) {
    case 1:
      return {
        code: 'permission',
        message: 'Permiso de ubicación denegado. Actívalo en los ajustes del navegador.',
      };
    case 2:
      return {
        code: 'unavailable',
        message: 'No se pudo obtener la ubicación del dispositivo (GPS apagado o sin señal).',
      };
    case 3:
      return { code: 'timeout', message: 'El GPS tardó demasiado en responder. Reintentando…' };
    default:
      return { code: 'unknown', message: 'Error de ubicación desconocido.' };
  }
}

export function isGeolocationSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.geolocation);
}

export function startWatching() {
  if (!isGeolocationSupported()) {
    lastError = {
      code: 'unsupported',
      message: 'Este navegador no soporta geolocalización.',
    };
    emit();
    return;
  }
  if (watchId !== null) return;

  try {
    watchId = navigator.geolocation.watchPosition(
      (position) => {
        const candidate = normalizeFix(position);
        if (!candidate) return;
        const fix = { ...candidate, source: 'gps' };
        const now = Date.now();
        recentFixes.push(fix);
        pruneHistory(now);
        const best = chooseBestFix(recentFixes, now);
        if (best && evaluateFix(best, now).ok) fallbackFix = null;
        lastError = null;
        emit();
      },
      (error) => {
        lastError = errorFor(error?.code);
        emit();
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    );
  } catch {
    watchId = null;
    lastError = {
      code: 'unavailable',
      message: 'No se pudo iniciar el GPS de este navegador.',
    };
    emit();
  }
}

export function stopWatching() {
  if (watchId !== null && isGeolocationSupported()) {
    navigator.geolocation.clearWatch(watchId);
  }
  watchId = null;
  emit();
}

export function getLatestFix(now = Date.now()) {
  return currentFix(now);
}

// Inyecta un fix alternativo (ubicación manual ajustada por el usuario o
// ubicación aproximada por red) para que la cámara y los reportes lo usen
// mientras el GPS del navegador no entregue posiciones. Se descarta el historial
// GPS anterior para respetar la ubicación elegida; una lectura GPS válida
// posterior la reemplaza.
export function primeFix(fix) {
  if (!fix) return;
  if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) return;
  recentFixes = [];
  fallbackFix = {
    lat: fix.lat,
    lon: fix.lon,
    accuracy: Number.isFinite(fix.accuracy) ? fix.accuracy : 1000,
    timestamp: Number.isFinite(fix.timestamp) ? fix.timestamp : Date.now(),
    source: fix.source || 'manual',
  };
  lastError = null;
  emit();
}

export function getLastError() {
  return lastError;
}

export function subscribe(listener) {
  listeners.add(listener);
  listener(snapshot());
  return () => listeners.delete(listener);
}
