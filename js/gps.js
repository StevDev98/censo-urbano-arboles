// Validación pura de GPS fresco (SPEC §3.2). Sin dependencias del DOM para poder
// probarla con `node --test`.
//
// Reglas:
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
  const stale = ageMs > maxAgeMs;
  const inaccurate = accuracy < 0 || accuracy > maxAccuracyM;

  let reason = null;
  if (!validCoords) reason = 'invalid';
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

// Elige, entre las lecturas recientes, la más precisa que siga siendo válida.
// Si ninguna cumple, devuelve la más reciente para poder mostrar su precisión.
export function chooseBestFix(fixes, now = Date.now(), options = {}) {
  const candidates = (Array.isArray(fixes) ? fixes : []).filter(
    (fix) =>
      fix &&
      Number.isFinite(fix.lat) &&
      Number.isFinite(fix.lon) &&
      Number.isFinite(fix.accuracy) &&
      Number.isFinite(fix.timestamp)
  );
  if (!candidates.length) return null;

  const evaluated = candidates.map((fix) => ({
    fix,
    evaluation: evaluateFix(fix, now, options),
  }));
  const usable = evaluated.filter((item) => item.evaluation.ok);
  if (usable.length) {
    return usable.reduce((best, current) => {
      if (current.evaluation.accuracy !== best.evaluation.accuracy) {
        return current.evaluation.accuracy < best.evaluation.accuracy ? current : best;
      }
      return current.fix.timestamp > best.fix.timestamp ? current : best;
    }).fix;
  }
  return evaluated.reduce((latest, current) =>
    current.fix.timestamp > latest.fix.timestamp ? current : latest
  ).fix;
}
