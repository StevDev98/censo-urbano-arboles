export function uuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const r = (Math.random() * 16) | 0;
    const v = char === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

export function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('es', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function timeAgo(value, now = Date.now()) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return '';
  const diff = Math.max(0, now - time);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'recién';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `hace ${days} d`;
  return formatDateTime(value);
}

export function formatCoord(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(6) : '—';
}

export function safeImageSrc(value) {
  const src = String(value || '').trim();
  if (!src) return '';
  try {
    const url = new URL(src);
    return url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

// Las fotos remotas deben pertenecer al bucket público del backend configurado.
// Así una URL externa guardada por error no se carga al abrir la ficha.
export function safeStorageImageSrc(value, supabaseUrl) {
  const src = safeImageSrc(value);
  if (!src) return '';
  try {
    const url = new URL(src);
    const base = new URL(supabaseUrl);
    if (url.protocol !== 'https:' || url.origin !== base.origin) return '';
    if (!url.pathname.startsWith('/storage/v1/object/public/tree-photos/')) return '';
    return url.href;
  } catch {
    return '';
  }
}
