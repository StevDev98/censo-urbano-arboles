// Lectura de coordenadas GPS desde los metadatos EXIF de una foto JPEG.
// Es un respaldo aproximado: solo se usa cuando no hay una lectura GPS real
// del dispositivo, y el reporte queda marcado como fuera del censo oficial.

function u16(view, offset, little) {
  if (offset < 0 || offset + 2 > view.byteLength) return null;
  return little ? view.getUint16(offset, true) : view.getUint16(offset, false);
}

function u32(view, offset, little) {
  if (offset < 0 || offset + 4 > view.byteLength) return null;
  return little ? view.getUint32(offset, true) : view.getUint32(offset, false);
}

function readEntryValue(view, entryOffset, tiffStart, little, type, count) {
  const sizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  const size = sizes[type];
  if (!size) return null;
  const total = size * count;
  const valueField = entryOffset + 8;
  const valueOffset =
    total <= 4 ? valueField : tiffStart + (u32(view, valueField, little) ?? Number.NaN);
  if (!Number.isFinite(valueOffset)) return null;
  return { valueOffset, total };
}

function readRational(view, offset, little) {
  if (offset < 0 || offset + 8 > view.byteLength) return null;
  const numerator = u32(view, offset, little);
  const denominator = u32(view, offset + 4, little);
  if (numerator == null || denominator == null || denominator === 0) return null;
  return numerator / denominator;
}

function readDegrees(view, valueOffset, little) {
  const degrees = readRational(view, valueOffset, little);
  const minutes = readRational(view, valueOffset + 8, little);
  const seconds = readRational(view, valueOffset + 16, little);
  if (degrees == null || minutes == null || seconds == null) return null;
  return degrees + minutes / 60 + seconds / 3600;
}

function readAscii(view, valueOffset, length) {
  if (valueOffset < 0 || valueOffset + length > view.byteLength) return '';
  let text = '';
  for (let i = 0; i < length; i += 1) {
    const code = view.getUint8(valueOffset + i);
    if (code === 0) break;
    text += String.fromCharCode(code);
  }
  return text;
}

function findGpsIfd(view, tiffStart, little) {
  const ifd0Offset = u32(view, tiffStart + 4, little);
  if (ifd0Offset == null) return null;
  const ifd = tiffStart + ifd0Offset;
  const count = u16(view, ifd, little);
  if (count == null || count > 512) return null;

  for (let i = 0; i < count; i += 1) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > view.byteLength) return null;
    const tag = u16(view, entry, little);
    if (tag === 0x8825) {
      const value = u32(view, entry + 8, little);
      return value == null ? null : tiffStart + value;
    }
  }
  return null;
}

export function parseExifGps(bytes) {
  if (!bytes || bytes.length < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  let offset = 2;
  let tiffStart = -1;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) break;
    let marker = bytes[offset + 1];
    offset += 2;
    while (marker === 0xff && offset + 1 < bytes.length) {
      marker = bytes[offset];
      offset += 1;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2) break;
    const dataStart = offset + 2;
    const dataLength = length - 2;
    if (
      marker === 0xe1 &&
      dataLength >= 6 &&
      bytes[dataStart] === 0x45 &&
      bytes[dataStart + 1] === 0x78 &&
      bytes[dataStart + 2] === 0x69 &&
      bytes[dataStart + 3] === 0x66 &&
      bytes[dataStart + 4] === 0 &&
      bytes[dataStart + 5] === 0
    ) {
      tiffStart = dataStart + 6;
      break;
    }
    offset += length;
  }

  if (tiffStart < 0 || tiffStart + 8 > bytes.length) return null;
  const order = bytes[tiffStart];
  const order2 = bytes[tiffStart + 1];
  let little;
  if (order === 0x49 && order2 === 0x49) little = true;
  else if (order === 0x4d && order2 === 0x4d) little = false;
  else return null;
  if (u16(view, tiffStart + 2, little) !== 42) return null;

  const gpsIfd = findGpsIfd(view, tiffStart, little);
  if (gpsIfd == null) return null;
  const count = u16(view, gpsIfd, little);
  if (count == null || count > 128) return null;

  let latRef = 'N';
  let lonRef = 'E';
  let rawLat = null;
  let rawLon = null;
  let accuracy = null;

  for (let i = 0; i < count; i += 1) {
    const entry = gpsIfd + 2 + i * 12;
    if (entry + 12 > bytes.length) break;
    const tag = u16(view, entry, little);
    const type = u16(view, entry + 2, little);
    const valueCount = u32(view, entry + 4, little);
    if (tag == null || type == null || valueCount == null) continue;
    const value = readEntryValue(view, entry, tiffStart, little, type, valueCount);
    if (!value) continue;

    if (tag === 0x0001 && type === 2) {
      latRef = readAscii(view, value.valueOffset, valueCount) || 'N';
    } else if (tag === 0x0002 && type === 5 && valueCount >= 3) {
      rawLat = readDegrees(view, value.valueOffset, little);
    } else if (tag === 0x0003 && type === 2) {
      lonRef = readAscii(view, value.valueOffset, valueCount) || 'E';
    } else if (tag === 0x0004 && type === 5 && valueCount >= 3) {
      rawLon = readDegrees(view, value.valueOffset, little);
    } else if (tag === 0x001f && type === 5 && valueCount >= 1) {
      const valueOffset = value.valueOffset;
      const parsed = readRational(view, valueOffset, little);
      if (parsed != null && Number.isFinite(parsed) && parsed > 0) accuracy = parsed;
    }
  }

  if (rawLat == null || rawLon == null) return null;
  const lat = /^S/i.test(latRef) ? -rawLat : rawLat;
  const lon = /^W/i.test(lonRef) ? -rawLon : rawLon;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  // Coordenadas 0,0 suelen ser EXIF vacío.
  if (Math.abs(lat) < 1e-9 && Math.abs(lon) < 1e-9) return null;
  return { lat, lon, accuracy: accuracy ?? null };
}

export async function extractExifGps(file) {
  if (!file || typeof file.slice !== 'function') return null;
  try {
    const buffer = await file.slice(0, 512 * 1024).arrayBuffer();
    return parseExifGps(new Uint8Array(buffer));
  } catch {
    return null;
  }
}
