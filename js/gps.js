// Validación pura de GPS fresco (SPEC §3.2). Sin dependencias del DOM para poder
// probarla con `node --test`.
//
// Reglas:
//  - Solo se acepta ubicación real del sistema (source === 'gps'); nunca IP ni manual.
//  - La antigüedad del fix se mide contra el reloj del dispositivo: now - fix.timestamp.
//  - Se descarta si supera maxAgeMs (30 s por defecto).
//  - Se descarta si accuracy supera maxAccuracyM (20 m por defecto).
//  - Un fix futuro por desfase de reloj se considera recién obtenido (age = 0).

export const GPS_MAX_AGE_MS = 30000;
export const GPS_MAX_ACCURACY_M = 20;

export function normalizeFix(position) {
  if (!position || !position.coords) return null;
  const { latitude, longitude, accuracy } = position.coords;
  return {
    lat: latitude,
    lon: longitude,
    accuracy,
    timestamp: Number.isFinite(position.timestamp) ? position.timestamp : Date.now(),
  };
}

export function fixAgeMs(fix, now = Date.now()) {
  if (!fix || !Number.isFinite(fix.timestamp)) return Infinity;
  return Math.max(0, now - fix.timestamp);
}

export function evaluateFix(fix, now = Date.now(), options = {}) {
  const maxAgeMs = options.maxAgeMs ?? GPS_MAX_AGE_MS;
  const maxAccuracyM = options.maxAccuracyM ?? GPS_MAX_ACCURACY_M;

  const missing =
    !fix ||
    !Number.isFinite(fix.lat) ||
    !Number.isFinite(fix.lon) ||
    !Number.isFinite(fix.accuracy) ||
    !Number.isFinite(fix.timestamp);

  if (missing) {
    return {
      ok: false,
      reason: 'missing',
      ageMs: null,
      accuracy: null,
      stale: true,
      inaccurate: true,
    };
  }

  const ageMs = fixAgeMs(fix, now);
  const accuracy = fix.accuracy;
  const validCoords = fix.lat >= -90 && fix.lat <= 90 && fix.lon >= -180 && fix.lon <= 180;
  const wrongSource = fix.source != null && fix.source !== 'gps';
  const stale = ageMs > maxAgeMs;
  const inaccurate = accuracy < 0 || accuracy > maxAccuracyM;

  let reason = null;
  if (wrongSource) reason = 'source';
  else if (!validCoords) reason = 'invalid';
  else if (stale) reason = 'stale';
  else if (inaccurate) reason = 'inaccurate';

  return {
    ok: !reason,
    reason,
    ageMs,
    accuracy,
    stale,
    inaccurate,
  };
}
