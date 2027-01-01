import { normalizeFix } from './gps.js';
import { rememberLocation } from './fallback-location.js';

// Servicio de ubicación real del dispositivo. Usa exclusivamente watchPosition
// con alta precisión y maximumAge: 0. No hay timeout propio ni ubicación
// aproximada: si el sistema no responde, no hay fix. Se evalúa siempre la
// lectura más reciente (las anteriores no se rescatan) y se detiene el
// seguimiento al salir de la captura o de la consulta explícita.

let watchId = null;
let latestFix = null;
let lastError = null;
let lastGeoError = null;
let permission = 'unknown';
let permissionQueried = false;
const listeners = new Set();

function snapshot() {
  return {
    fix: latestFix,
    error: lastError,
    lastGeoError,
    permission,
    watching: watchId !== null,
  };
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
  const rawCode = Number.isFinite(code) ? code : null;
  switch (code) {
    case 1:
      return {
        code: 'permission',
        rawCode,
        at: Date.now(),
        message: 'Permiso de ubicación denegado.',
        instruction:
          'En el teléfono: Ajustes → [Safari o Chrome] → Ubicación → Permitir. En el sitio: tocá el candado junto a la URL → Ubicación → Permitir, y recargá la página.',
      };
    case 2:
      return {
        code: 'unavailable',
        rawCode,
        at: Date.now(),
        message: 'La ubicación del teléfono está desactivada.',
        instruction:
          'Activá Servicios de ubicación en Ajustes del teléfono y permití ubicación precisa para Safari o Chrome. Después volvé a esta página y esperá la señal.',
      };
    case 3:
      return {
        code: 'timeout',
        rawCode,
        at: Date.now(),
        message: 'La búsqueda de señal GPS no respondió todavía.',
        instruction:
          'Salí a un lugar despejado, lejos de edificios y de techos, y esperá. No dispares hasta ver una precisión de ±20 m o mejor.',
      };
    default:
      return {
        code: 'unknown',
        rawCode,
        at: Date.now(),
        message: 'Error de ubicación desconocido.',
        instruction: 'Revisá los permisos de ubicación del navegador y recargá la página.',
      };
  }
}

function refreshPermission() {
  if (permissionQueried) return;
  if (typeof navigator === 'undefined' || !navigator.permissions) return;
  if (typeof navigator.permissions.query !== 'function') return;
  permissionQueried = true;
  try {
    navigator.permissions
      .query({ name: 'geolocation' })
      .then((status) => {
        permission = status.state || 'unknown';
        status.onchange = () => {
          permission = status.state || 'unknown';
          emit();
        };
        emit();
      })
      .catch(() => {
        permissionQueried = false;
      });
  } catch {
    permissionQueried = false;
  }
}

export function refreshPermissionState() {
  refreshPermission();
}

export function isGeolocationSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.geolocation);
}

export function startWatching() {
  refreshPermission();
  if (!isGeolocationSupported()) {
    lastError = {
      code: 'unsupported',
      rawCode: null,
      at: Date.now(),
      message: 'Este navegador no entrega la ubicación del teléfono.',
      instruction:
        'Abrí esta misma URL en Safari (iPhone) o Chrome (Android) sobre HTTPS. El navegador integrado de FreeMilk no entrega GPS al sitio.',
    };
    lastGeoError = lastError;
    emit();
    return;
  }
  if (watchId !== null) return;

  try {
    watchId = navigator.geolocation.watchPosition(
      (position) => {
        const candidate = normalizeFix(position);
        if (!candidate) return;
        // La lectura más reciente reemplaza a la anterior: nunca se rescata un
        // fix viejo aunque haya sido más preciso.
        latestFix = { ...candidate, source: 'gps' };
        lastError = null;
        permission = 'granted';
        rememberLocation({ ...latestFix, source: 'gps' });
        emit();
      },
      (error) => {
        lastError = errorFor(error?.code);
        lastGeoError = lastError;
        if (error?.code === 1) permission = 'denied';
        emit();
      },
      { enableHighAccuracy: true, maximumAge: 0 }
    );
  } catch {
    watchId = null;
    lastError = {
      code: 'unavailable',
      rawCode: null,
      at: Date.now(),
      message: 'No se pudo iniciar el GPS de este navegador.',
      instruction:
        'Verificá que los permisos de ubicación estén activos y abrí la página en Safari o Chrome sobre HTTPS.',
    };
    lastGeoError = lastError;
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

// Al volver del segundo plano se descarta la lectura anterior: hace falta una
// lectura nueva del sistema para volver a habilitar el disparo.
export function invalidateFix() {
  latestFix = null;
  emit();
}

export function getLatestFix() {
  return latestFix;
}

export function getLastError() {
  return lastError;
}

export function subscribe(listener) {
  listeners.add(listener);
  listener(snapshot());
  return () => listeners.delete(listener);
}
