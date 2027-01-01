import test from 'node:test';
import assert from 'node:assert/strict';

import { parseExifGps } from '../js/exif.js';

function buildJpegWithGps() {
  const tiff = new ArrayBuffer(136);
  const view = new DataView(tiff);
  // Cabecera TIFF little-endian.
  view.setUint16(0, 0x4949, true);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);

  // IFD0 con un puntero al IFD de GPS (tag 0x8825).
  view.setUint16(8, 1, true);
  view.setUint16(10, 0x8825, true);
  view.setUint16(12, 4, true);
  view.setUint32(14, 1, true);
  view.setUint32(18, 26, true);
  view.setUint32(22, 0, true);

  // IFD GPS: 4 entradas (ref lat, lat, ref lon, lon).
  const gps = 26;
  view.setUint16(gps, 4, true);
  const entries = [
    { tag: 0x0001, type: 2, count: 2, inline: [0x53, 0x00, 0, 0] }, // "S"
    { tag: 0x0002, type: 5, count: 3, offset: 80 },
    { tag: 0x0003, type: 2, count: 2, inline: [0x57, 0x00, 0, 0] }, // "W"
    { tag: 0x0004, type: 5, count: 3, offset: 104 },
  ];
  entries.forEach((entry, index) => {
    const offset = gps + 2 + index * 12;
    view.setUint16(offset, entry.tag, true);
    view.setUint16(offset + 2, entry.type, true);
    view.setUint32(offset + 4, entry.count, true);
    if (entry.inline) {
      entry.inline.forEach((byte, i) => view.setUint8(offset + 8 + i, byte));
    } else {
      view.setUint32(offset + 8, entry.offset, true);
    }
  });
  view.setUint32(gps + 2 + 4 * 12, 0, true);

  const writeRational = (offset, num, den) => {
    view.setUint32(offset, num, true);
    view.setUint32(offset + 4, den, true);
  };
  // 25 + 18/60 = 25.3 -> -25.3 con ref S
  writeRational(80, 25, 1);
  writeRational(88, 18, 1);
  writeRational(96, 0, 1);
  // 57 + 36/60 = 57.6 -> -57.6 con ref W
  writeRational(104, 57, 1);
  writeRational(112, 36, 1);
  writeRational(120, 0, 1);

  const exifTag = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
  const segmentDataLength = exifTag.length + tiff.byteLength;
  const segmentLength = segmentDataLength + 2;
  const bytes = new Uint8Array(2 + 2 + 2 + segmentDataLength + 2);
  let p = 0;
  bytes[p++] = 0xff;
  bytes[p++] = 0xd8;
  bytes[p++] = 0xff;
  bytes[p++] = 0xe1;
  bytes[p++] = (segmentLength >> 8) & 0xff;
  bytes[p++] = segmentLength & 0xff;
  exifTag.forEach((byte) => {
    bytes[p++] = byte;
  });
  bytes.set(new Uint8Array(tiff), p);
  p += tiff.byteLength;
  bytes[p++] = 0xff;
  bytes[p++] = 0xd9;
  return bytes;
}

test('parseExifGps lee latitud y longitud de un JPEG con EXIF', () => {
  const gps = parseExifGps(buildJpegWithGps());
  assert.ok(gps);
  assert.ok(Math.abs(gps.lat - -25.3) < 1e-6);
  assert.ok(Math.abs(gps.lon - -57.6) < 1e-6);
  assert.equal(gps.accuracy, null);
});

test('parseExifGps devuelve null si no hay EXIF o no es JPEG', () => {
  assert.equal(parseExifGps(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), null);
  assert.equal(parseExifGps(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])), null);
  assert.equal(parseExifGps(null), null);
});
