// Ubicación aproximada de respaldo: última ubicación conocida en el dispositivo
// y consulta por red (IP). Sirve para no bloquear la captura cuando el GPS no
// entrega una lectura; siempre queda identificada como aproximada y fuera del
// censo oficial.

const LAST_LOCATION_KEY = 'censo.lastLocation.v1';
const PROVIDERS = [
  {
    name: 'ipwho.is',
    url: 'https://ipwho.is/',
    parse(data) {
      if (!data || data.success === false) return null;
      const lat = Number(data.latitude);
      const lon = Number(data.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      return { lat, lon, label: data.city || data.region || data.country || '' };
    },
  },
  {
    name: 'ipapi.co',
    url: 'https://ipapi.co/json/',
    parse(data) {
      if (!data) return null;
      const lat = Number(data.latitude);
      const lon = Number(data.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      return {
        lat,
        lon,
        label: data.city || data.region || data.country_name || data.country || '',
      };
    },
  },
];

function validCoords(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180 &&
    !(Math.abs(lat) < 1e-9 && Math.abs(lon) < 1e-9)
  );
}

export function rememberLocation(location) {
  if (!location) return;
  const lat = Number(location.lat);
  const lon = Number(location.lon);
  if (!validCoords(lat, lon)) return;
  const accuracy = Number(location.accuracy);
  const record = {
    lat,
    lon,
    accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
    source: location.source || location.location_source || 'gps',
    timestamp: Number.isFinite(location.timestamp)
      ? location.timestamp
      : Date.parse(location.fix_timestamp) || Date.now(),
  };
  try {
    localStorage.setItem(LAST_LOCATION_KEY, JSON.stringify(record));
  } catch {
    // sin almacenamiento: no hay caché entre sesiones
  }
}

export function getRememberedLocation() {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_LOCATION_KEY) || 'null');
    if (!raw) return null;
    const lat = Number(raw.lat);
    const lon = Number(raw.lon);
    if (!validCoords(lat, lon)) return null;
    return {
      lat,
      lon,
      accuracy: Number.isFinite(Number(raw.accuracy)) ? Number(raw.accuracy) : null,
      source: raw.source || 'gps',
      timestamp: Number.isFinite(Number(raw.timestamp)) ? Number(raw.timestamp) : null,
    };
  } catch {
    return null;
  }
}

export async function locateByNetwork({ timeoutMs = 3500 } = {}) {
  if (typeof fetch !== 'function') return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const deadline = Date.now() + timeoutMs;
  for (let index = 0; index < PROVIDERS.length; index += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const provider = PROVIDERS[index];
    const budget = index === 0 ? Math.min(remaining, Math.ceil(timeoutMs * 0.6)) : remaining;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, budget));
    try {
      const response = await fetch(provider.url, {
        signal: controller.signal,
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const parsed = provider.parse(data);
      if (!parsed || !validCoords(parsed.lat, parsed.lon)) {
        throw new Error('Respuesta sin coordenadas válidas');
      }
      return {
        lat: parsed.lat,
        lon: parsed.lon,
        accuracy: 5000,
        label: parsed.label,
        source: 'ip',
        provider: provider.name,
        timestamp: Date.now(),
      };
    } catch {
      // se prueba el siguiente proveedor dentro del tiempo restante
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
