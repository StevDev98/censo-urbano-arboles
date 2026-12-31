// Ubicación aproximada por red (IP) como respaldo cuando la API de geolocalización
// del navegador no responde (ocurre en algunos WebViews, como el navegador
// integrado de FreeMilk). Devuelve un centro de ciudad, no GPS preciso.

const PROVIDERS = [
  {
    name: 'ipwho.is',
    url: 'https://ipwho.is/',
    parse(data) {
      if (!data || data.success === false) return null;
      const lat = Number(data.latitude);
      const lon = Number(data.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      return {
        lat,
        lon,
        city: data.city || '',
        region: data.region || '',
        country: data.country || '',
      };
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
        city: data.city || '',
        region: data.region || '',
        country: data.country_name || data.country || '',
      };
    },
  },
];

export async function locateByNetwork({ timeoutMs = 5000 } = {}) {
  const attempts = PROVIDERS.map(async (provider) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(provider.url, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const parsed = provider.parse(data);
      if (!parsed) throw new Error('Respuesta sin coordenadas');
      return { ...parsed, source: 'ip', provider: provider.name };
    } finally {
      clearTimeout(timer);
    }
  });

  try {
    return await Promise.any(attempts);
  } catch {
    return null;
  }
}

export function networkLocationLabel(location) {
  if (!location) return '';
  const parts = [location.city, location.region, location.country].filter(Boolean);
  const unique = parts.filter((part, index) => parts.indexOf(part) === index);
  return unique.join(', ');
}
