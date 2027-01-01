import { loadConfig, isBackendConfigured } from './config.js';

let client = null;
let clientKey = '';
let authPromise = null;

export class BackendError extends Error {
  constructor(message, { code = 'UNKNOWN', retryable = false, cause = null } = {}) {
    super(message);
    this.name = 'BackendError';
    this.code = code;
    this.retryable = retryable;
    this.cause = cause;
  }
}

function humanizeAuthError(error) {
  const message = String(error?.message || error || '');
  if (/anonymous.*disabled|disabled.*anonymous/i.test(message)) {
    return new BackendError(
      'Supabase tiene desactivados los inicios anónimos. Actívalos en Authentication → Sign In / Providers → Allow anonymous sign-ins.',
      { code: 'CONFIG', cause: error }
    );
  }
  if (/failed to fetch|network|load failed/i.test(message)) {
    return new BackendError('Sin conexión con Supabase.', {
      code: 'NETWORK',
      retryable: true,
      cause: error,
    });
  }
  return new BackendError(`No se pudo iniciar sesión anónima: ${message}`, {
    code: 'AUTH',
    cause: error,
  });
}

function humanizeStorageError(error) {
  const message = String(error?.message || error || '');
  if (/bucket.*not found|not found.*bucket/i.test(message)) {
    return new BackendError(
      'No existe el bucket "tree-photos" en Supabase Storage. Ejecuta supabase/schema.sql.',
      { code: 'CONFIG', cause: error }
    );
  }
  if (/exceeded the maximum allowed size|maximum allowed size|payload too large/i.test(message)) {
    return new BackendError('La foto supera el límite de 1 MB del bucket "tree-photos".', {
      code: 'VALIDATION',
      cause: error,
    });
  }
  if (/mime type|content type/i.test(message)) {
    return new BackendError('El bucket "tree-photos" solo acepta imágenes JPEG o WebP.', {
      code: 'VALIDATION',
      cause: error,
    });
  }
  if (/row-level security|violates row-level security|not authorized|permission/i.test(message)) {
    return new BackendError(
      'Storage rechazó la subida por permisos. Revisa las policies del bucket "tree-photos" en supabase/schema.sql.',
      { code: 'CONFIG', cause: error }
    );
  }
  if (/failed to fetch|network|load failed/i.test(message)) {
    return new BackendError('Sin conexión al subir la foto.', {
      code: 'NETWORK',
      retryable: true,
      cause: error,
    });
  }
  return new BackendError(`No se pudo subir la foto: ${message}`, {
    code: 'STORAGE',
    cause: error,
  });
}

function humanizeRpcError(error) {
  const message = String(error?.message || error || '');
  const code = String(error?.code || '');
  if (code === 'PGRST202' || /insert_tree_report|list_active_tree_reports/i.test(message)) {
    return new BackendError(
      'Falta la función SQL del backend. Ejecuta supabase/schema.sql en el SQL Editor de Supabase.',
      { code: 'CONFIG', cause: error }
    );
  }
  if (/failed to fetch|network|load failed/i.test(message)) {
    return new BackendError('Sin conexión con el servidor.', {
      code: 'NETWORK',
      retryable: true,
      cause: error,
    });
  }
  if (
    code === '28000' ||
    code === 'PGRST301' ||
    /jwt|sesión autenticada|not authenticated|unauthorized/i.test(message)
  ) {
    return new BackendError('Supabase rechazó la sesión. Volvé a intentar la sincronización.', {
      code: 'AUTH',
      cause: error,
    });
  }
  if (code === '42501' || /row-level security|permission|not authorized/i.test(message)) {
    return new BackendError(
      'El backend rechazó el reporte por permisos. Revisa las policies de supabase/schema.sql.',
      { code: 'CONFIG', cause: error }
    );
  }
  if (
    code === '22023' ||
    code === '23505' ||
    /coordenadas|accuracy_m|captured_at|image_url|location_source|fix_timestamp|fix fuera|ventana de 30|id es obligatorio|id ya existe/i.test(
      message
    )
  ) {
    return new BackendError(`El backend rechazó los datos del reporte: ${message}`, {
      code: 'VALIDATION',
      cause: error,
    });
  }
  return new BackendError(`Error del backend: ${message}`, { code: 'RPC', cause: error });
}

export function getClient() {
  const config = loadConfig();
  if (!isBackendConfigured(config)) return null;
  const key = `${config.supabaseUrl}|${config.supabaseAnonKey}`;
  if (!client || clientKey !== key) {
    if (!globalThis.supabase || typeof globalThis.supabase.createClient !== 'function') {
      throw new BackendError('No se pudo cargar el cliente de Supabase.', { code: 'CONFIG' });
    }
    client = globalThis.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    });
    clientKey = key;
    authPromise = null;
  }
  return client;
}

async function ensureAnonymousSession(supabase) {
  let session = null;
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) throw humanizeAuthError(error);
    session = data?.session || null;
  } catch (error) {
    if (error instanceof BackendError) throw error;
    throw humanizeAuthError(error);
  }

  if (session) return session;

  if (!authPromise) {
    const pending = supabase.auth
      .signInAnonymously()
      .then(({ data, error }) => {
        if (error) throw humanizeAuthError(error);
        if (!data?.session) throw humanizeAuthError(new Error('Sin sesión anónima'));
        return data.session;
      });
    authPromise = pending;
    const clear = () => {
      if (authPromise === pending) authPromise = null;
    };
    pending.then(clear, clear);
  }
  return authPromise;
}

function toIsoTimestamp(value) {
  if (value == null) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? new Date(value).toISOString() : null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function fixTimestampFor(report, capturedIso) {
  const direct = toIsoTimestamp(report.fix_timestamp);
  if (direct) return direct;
  if (Number.isFinite(report.gps_age_ms)) {
    const capturedMs = new Date(capturedIso).getTime();
    if (Number.isFinite(capturedMs)) {
      return new Date(capturedMs - Math.max(0, report.gps_age_ms)).toISOString();
    }
  }
  return capturedIso;
}

// Sube la imagen al bucket tree-photos y registra el reporte vía RPC.
// La RPC resuelve user_id con auth.uid(), exige origen GPS y decide
// active vs duplicate_candidate.
export async function uploadReport(report) {
  const supabase = getClient();
  if (!supabase) throw new BackendError('Backend no configurado.', { code: 'CONFIG' });

  if (report.location_source && report.location_source !== 'gps') {
    const source = report.location_source;
    if (!['exif', 'ip', 'manual'].includes(source)) {
      throw new BackendError('Origen de ubicación no admitido por el backend.', {
        code: 'VALIDATION',
      });
    }
  }

  const session = await ensureAnonymousSession(supabase);
  const userId = session?.user?.id;
  if (!userId) throw new BackendError('No se pudo obtener el usuario anónimo.', { code: 'AUTH' });

  if (!report.image) {
    throw new BackendError('El reporte no tiene imagen para subir.', { code: 'VALIDATION' });
  }

  const contentType = report.image.type || 'image/jpeg';
  const extension = contentType === 'image/webp' ? 'webp' : 'jpg';
  const objectPath = `${userId}/${report.id}.${extension}`;
  const { error: uploadError } = await supabase.storage
    .from('tree-photos')
    .upload(objectPath, report.image, {
      contentType,
      upsert: true,
      // Un objeto por reporte que no cambia: la CDN puede cachearlo un año.
      cacheControl: '31536000',
    });

  if (uploadError) throw humanizeStorageError(uploadError);

  const { data: publicData } = supabase.storage.from('tree-photos').getPublicUrl(objectPath);
  const imageUrl = publicData?.publicUrl || objectPath;
  const capturedIso = new Date(report.captured_at).toISOString();
  const fixIso = fixTimestampFor(report, capturedIso);
  const locationSource = report.location_source || 'gps';

  const { data, error } = await supabase.rpc('insert_tree_report', {
    p_id: report.id,
    p_lat: report.lat,
    p_lon: report.lon,
    p_accuracy_m: report.accuracy,
    p_captured_at: capturedIso,
    p_image_url: imageUrl,
    p_fix_timestamp: fixIso,
    p_location_source: locationSource,
  });

  if (error) throw humanizeRpcError(error);

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new BackendError('El backend no devolvió el reporte guardado.', { code: 'RPC' });

  return {
    id: row.id || report.id,
    status: row.status || 'active',
    duplicate_of: row.duplicate_of || null,
  };
}

export async function fetchActiveReports(limit = 1000) {
  const supabase = getClient();
  if (!supabase) return [];

  const { data, error } = await supabase.rpc('list_active_tree_reports', { p_limit: limit });
  if (error) throw humanizeRpcError(error);

  return (data || []).map((row) => ({
    id: row.id,
    lat: Number(row.lat),
    lon: Number(row.lon),
    accuracy: Number(row.accuracy_m),
    captured_at: row.captured_at,
    created_at: row.created_at,
    fix_timestamp: row.fix_timestamp || null,
    gps_age_ms: Number.isFinite(Number(row.fix_age_ms)) ? Number(row.fix_age_ms) : null,
    location_source: row.location_source || null,
    image_url: row.image_url,
    user_id: row.user_id,
    status: row.status || 'active',
  }));
}

export async function testBackend() {
  const supabase = getClient();
  if (!supabase) throw new BackendError('Backend no configurado.', { code: 'CONFIG' });
  await ensureAnonymousSession(supabase);
  await fetchActiveReports(1);
}

export async function signOut() {
  const supabase = getClient();
  if (!supabase) return;
  try {
    await supabase.auth.signOut();
  } catch {
    // sin sesión activa o sin red: no bloquea el cierre de sesión local
  }
}
