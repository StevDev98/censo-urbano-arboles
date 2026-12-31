// Iconos de línea propios (24x24, trazo actualColor) para no depender de assets externos.

const base = (paths, extra = '') =>
  `<svg class="icon ${extra}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;

export const ICONS = {
  leaf: base(
    '<path d="M5 19c0-7.2 4.8-12.4 14-14 0 8.8-5.2 14-13 14"/><path d="M5 19c2.2-4.8 5.4-8 9.5-10.2"/>'
  ),
  emblem: base(
    '<path d="M12 21.2c4.7-4.4 7.2-7.8 7.2-11.4A7.2 7.2 0 0 0 4.8 9.8c0 3.6 2.5 7 7.2 11.4Z"/><path d="M12 17.2v-5.1"/><path d="M12 12.6c-1.8 0-3-1.2-3-2.8 0-1.4.9-2.5 2.1-3.1.4-1.1.7-1.7 1.2-1.7.5 0 .8.6 1.2 1.7 1.2.6 2.1 1.7 2.1 3.1 0 1.6-1.2 2.8-3 2.8Z"/>'
  ),
  tree: base(
    '<path d="M12 21v-6"/><path d="M12 15c-3.3 0-5.5-2-5.5-4.6C6.5 8 8 6.3 9.6 5.6 10.1 3.6 11 2.5 12 2.5s1.9 1.1 2.4 3.1C16 6.3 17.5 8 17.5 10.4 17.5 13 15.3 15 12 15Z"/><path d="M9 21h6"/>'
  ),
  camera: base(
    '<path d="M4 8h3l1.6-2.3h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13.4" r="3.4"/>'
  ),
  reports: base(
    '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h8M8 17h5"/>'
  ),
  settings: base(
    '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'
  ),
  locate: base(
    '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>'
  ),
  close: base('<path d="M6 6l12 12M18 6L6 18"/>'),
  check: base('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  cloud: base(
    '<path d="M7.5 18.5h9.2a4.3 4.3 0 0 0 .6-8.6A6 6 0 0 0 6 8.9a4.8 4.8 0 0 0 1.5 9.6Z"/><path d="M12 11v5M9.8 13.2 12 11l2.2 2.2"/>'
  ),
  cloudOff: base(
    '<path d="M7.5 18.5h9.2a4.3 4.3 0 0 0 3.2-1.5M19 13.2a4.3 4.3 0 0 0-2.7-3.3A6 6 0 0 0 6 8.9a4.8 4.8 0 0 0-1.2 8.5"/><path d="M3 3l18 18"/>'
  ),
  refresh: base(
    '<path d="M20 11a8 8 0 0 0-14.7-3.8L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14.7 3.8L20 15"/><path d="M20 20v-5h-5"/>'
  ),
  trash: base(
    '<path d="M4 7h16M9 7V4.8h6V7M6.5 7l.8 12.2h9.4L17.5 7"/><path d="M10 11v5M14 11v5"/>'
  ),
  pin: base(
    '<path d="M12 21s6.5-5.4 6.5-10.4A6.5 6.5 0 0 0 5.5 10.6C5.5 15.6 12 21 12 21Z"/><circle cx="12" cy="10.5" r="2.2"/>'
  ),
  info: base('<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.7" r=".9" fill="currentColor" stroke="none"/>'),
  chevron: base('<path d="M9 5.5 15.5 12 9 18.5"/>'),
  wifiOff: base(
    '<path d="M3 3l18 18"/><path d="M5.5 10.2A10.5 10.5 0 0 1 9 8.2M14.8 8.2a10.5 10.5 0 0 1 3.7 2"/><path d="M8.5 13.5a5.5 5.5 0 0 1 7 0"/><circle cx="12" cy="17.5" r=".9" fill="currentColor" stroke="none"/>'
  ),
  alert: base(
    '<path d="M12 3.5 21 19H3L12 3.5Z"/><path d="M12 9.5v4.2"/><circle cx="12" cy="16.4" r=".9" fill="currentColor" stroke="none"/>'
  ),
  image: base(
    '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.5"/><path d="M4 17l4.6-4.2 3.6 3.2 2.5-2.2L20 18"/>'
  ),
  spinner: '<svg class="icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9" /></svg>',
};

export function icon(name, extra = '') {
  return ICONS[name] || '';
}
