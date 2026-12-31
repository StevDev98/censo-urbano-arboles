// Configuración y constantes del MVP. Los valores de Supabase se pueden cambiar
// desde Ajustes (se guardan en localStorage) o editando APP_DEFAULTS antes de publicar.

export const APP_DEFAULTS = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  // Centro de respaldo mientras se obtiene la ubicación real del dispositivo.
  // La app centra el mapa en el GPS del teléfono al abrir.
  defaultCenter: [0, 20],
  defaultZoom: 1.6,
  mapStyleUrl: 'https://tiles.openfreemap.org/styles/positron',
};

export const LIMITS = {
  // SPEC §3.2: descartar fixes con más de 30 s y exigir accuracy <= 20 m.
  maxFixAgeMs: 30000,
  maxAccuracyM: 20,
  // Una foto sin GPS válido solo puede esperar mientras el usuario sigue en el lugar.
  // Pasado este tiempo se descarta para no georreferenciar una foto vieja con un GPS nuevo.
  pendingGpsTtlMs: 120000,
  maxImageEdge: 1280,
  jpegQuality: 0.82,
  remoteRefreshMs: 30000,
  queueRetryMs: 15000,
};

const CONFIG_KEY = 'censo.config.v1';
const LOCAL_USER_KEY = 'censo.localUser.v1';

function safeParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function normalizeSupabaseUrl(value) {
  const trimmed = String(value || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

export function loadConfig() {
  const overrides =
    typeof window !== 'undefined' && window.CENSO_CONFIG ? window.CENSO_CONFIG : {};
  const stored = safeParse(localStorage.getItem(CONFIG_KEY)) || {};
  return {
    ...APP_DEFAULTS,
    ...overrides,
    supabaseUrl: normalizeSupabaseUrl(
      stored.supabaseUrl ?? overrides.supabaseUrl ?? APP_DEFAULTS.supabaseUrl
    ),
    supabaseAnonKey: String(
      stored.supabaseAnonKey ?? overrides.supabaseAnonKey ?? APP_DEFAULTS.supabaseAnonKey
    ).trim(),
    defaultCenter: overrides.defaultCenter || APP_DEFAULTS.defaultCenter,
    defaultZoom: overrides.defaultZoom || APP_DEFAULTS.defaultZoom,
    mapStyleUrl: overrides.mapStyleUrl || APP_DEFAULTS.mapStyleUrl,
  };
}

export function saveConfig(patch) {
  const current = safeParse(localStorage.getItem(CONFIG_KEY)) || {};
  const next = { ...current, ...patch };
  if ('supabaseUrl' in next) next.supabaseUrl = normalizeSupabaseUrl(next.supabaseUrl);
  if ('supabaseAnonKey' in next) next.supabaseAnonKey = String(next.supabaseAnonKey || '').trim();
  localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
}

export function isBackendConfigured(config) {
  return Boolean(config && config.supabaseUrl && config.supabaseAnonKey);
}

export function getLocalUserId() {
  let id = localStorage.getItem(LOCAL_USER_KEY);
  if (!id) {
    const random =
      globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    id = `local-${random}`;
    localStorage.setItem(LOCAL_USER_KEY, id);
  }
  return id;
}
