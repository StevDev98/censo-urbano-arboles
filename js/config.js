// Configuración y constantes del MVP. Los valores de Supabase se pueden cambiar
// desde Ajustes (se guardan en localStorage) o editando APP_DEFAULTS antes de publicar.

export const APP_DEFAULTS = {
  supabaseUrl: 'https://larlrrlcfmemwwrwzzad.supabase.co',
  // Clave pública (publishable): está diseñada para vivir en el navegador.
  // El acceso real lo controla RLS; ninguna clave secreta entra en este repositorio.
  supabaseAnonKey: 'sb_publishable_yF6eMhXTbwr0GtA2FfLcwQ_IiCC2CTs',
  // Vista mundial inicial del mapa. Se centra cuando llega GPS real del
  // dispositivo (captura o consulta explícita); nunca con ubicación por IP.
  defaultCenter: [0, 20],
  defaultZoom: 1.6,
  mapStyleUrl: 'https://tiles.openfreemap.org/styles/positron',
};

export const LIMITS = {
  // SPEC §3.2: descartar fixes con más de 30 s y exigir accuracy <= 20 m.
  maxFixAgeMs: 30000,
  maxAccuracyM: 20,
  maxImageEdge: 1280,
  jpegQuality: 0.82,
  // Debe coincidir con file_size_limit del bucket "tree-photos" (1 MB). Si una
  // foto muy densa supera el límite, se reencoda a menor calidad antes de subir.
  maxUploadBytes: 1048576,
  uploadQualityFloor: 0.6,
  remoteRefreshMs: 30000,
  queueRetryMs: 15000,
};

const CONFIG_KEY = 'censo.config.v1';
const LOCAL_USER_KEY = 'censo.localUser.v1';

let memoryConfig = null;
let memoryLocalUserId = null;

function storageGet(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key, value) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readStoredConfig() {
  if (memoryConfig) return memoryConfig;
  return safeParse(storageGet(CONFIG_KEY)) || {};
}

export function normalizeSupabaseUrl(value) {
  const trimmed = String(value || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    // La clave y la sesión viajan al backend: nunca se acepta un esquema inseguro.
    if (url.protocol !== 'https:') return '';
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

export function loadConfig() {
  const overrides =
    typeof window !== 'undefined' && window.CENSO_CONFIG ? window.CENSO_CONFIG : {};
  const stored = readStoredConfig();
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
  const current = readStoredConfig();
  const next = { ...current, ...patch };
  if ('supabaseUrl' in next) next.supabaseUrl = normalizeSupabaseUrl(next.supabaseUrl);
  if ('supabaseAnonKey' in next) next.supabaseAnonKey = String(next.supabaseAnonKey || '').trim();
  memoryConfig = next;
  storageSet(CONFIG_KEY, JSON.stringify(next));
}

export function isBackendConfigured(config) {
  return Boolean(config && config.supabaseUrl && config.supabaseAnonKey);
}

export function getLocalUserId() {
  if (memoryLocalUserId) return memoryLocalUserId;
  let id = storageGet(LOCAL_USER_KEY);
  if (!id) {
    const random =
      globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    id = `local-${random}`;
    storageSet(LOCAL_USER_KEY, id);
  }
  memoryLocalUserId = id;
  return id;
}
