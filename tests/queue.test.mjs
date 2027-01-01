import test from 'node:test';
import assert from 'node:assert/strict';

import { safeImageSrc, safeStorageImageSrc } from '../js/util.js';
import {
  createReport,
  enqueueLocalOnly,
  getState,
  isApproximateReport,
  isOfficialGpsReport,
  isUploadableReport,
  recoverInterrupted,
  setOnline,
  syncNow,
} from '../js/store.js';
import { clearReports, getAllReports, getReport, putReport } from '../js/db.js';
import { invalidateFix, startWatching, stopWatching } from '../js/location.js';

function report(id, overrides = {}) {
  return {
    id,
    status: 'active',
    lat: -25.3,
    lon: -57.6,
    accuracy: 8,
    location_source: 'gps',
    remote_id: null,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

function installFakeGeolocation() {
  const fake = {
    success: null,
    error: null,
    watchPosition(onSuccess, onError) {
      fake.success = onSuccess;
      fake.error = onError;
      return 3;
    },
    clearWatch() {},
    emit(coords, timestamp = Date.now()) {
      fake.success({ coords, timestamp });
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { geolocation: fake },
    configurable: true,
    writable: true,
  });
  return {
    fake,
    restore() {
      stopWatching();
      invalidateFix();
      if (previous) Object.defineProperty(globalThis, 'navigator', previous);
      else delete globalThis.navigator;
    },
  };
}

const image = { type: 'image/jpeg', size: 10 };

test('safeImageSrc solo admite URLs de imagen HTTPS', () => {
  assert.equal(
    safeImageSrc('https://abc.supabase.co/storage/v1/object/public/tree-photos/a/b.jpg'),
    'https://abc.supabase.co/storage/v1/object/public/tree-photos/a/b.jpg'
  );
  assert.equal(safeImageSrc('http://abc.supabase.co/foto.jpg'), '');
  assert.equal(safeImageSrc('javascript:alert(1)'), '');
  assert.equal(safeImageSrc('data:image/svg+xml,<svg/>'), '');
  assert.equal(safeImageSrc('blob:https://example.com/id'), '');
  assert.equal(safeImageSrc(''), '');
});

test('safeStorageImageSrc limita las fotos remotas al bucket del backend', () => {
  const base = 'https://abc.supabase.co';
  assert.equal(
    safeStorageImageSrc(
      'https://abc.supabase.co/storage/v1/object/public/tree-photos/u/r.jpg',
      base
    ),
    'https://abc.supabase.co/storage/v1/object/public/tree-photos/u/r.jpg'
  );
  assert.equal(
    safeStorageImageSrc('https://evil.example/storage/v1/object/public/tree-photos/u/r.jpg', base),
    ''
  );
  assert.equal(
    safeStorageImageSrc('https://abc.supabase.co/storage/v1/object/sign/tree-photos/u/r.jpg', base),
    ''
  );
});

test('enqueueLocalOnly promueve activos precisos y solo reintenta fallidos si se pide', async () => {
  await clearReports();
  const activeId = `queue-active-${Date.now()}-${Math.random()}`;
  const approximateId = `queue-approx-${Date.now()}-${Math.random()}`;
  const failedId = `queue-failed-${Date.now()}-${Math.random()}`;

  await putReport(report(activeId));
  await putReport(report(approximateId, { location_source: 'ip', accuracy: 1000 }));
  await putReport(report(failedId, { status: 'failed', last_error: 'error de red' }));

  const movedWithoutRetry = await enqueueLocalOnly({ retryFailed: false });
  assert.equal(movedWithoutRetry, 2);
  assert.equal((await getReport(activeId)).status, 'queued');
  assert.equal((await getReport(approximateId)).status, 'queued');
  assert.equal((await getReport(failedId)).status, 'failed');

  const movedWithRetry = await enqueueLocalOnly({ retryFailed: true });
  assert.equal(movedWithRetry, 1);
  assert.equal((await getReport(failedId)).status, 'queued');
  assert.equal((await getReport(activeId)).status, 'queued');
});

test('sin fix ni ubicación no se crea ningún reporte si se llama directo', async () => {
  const env = installFakeGeolocation();
  try {
    await clearReports();
    invalidateFix();
    const now = 1_750_000_000_000;
    const result = await createReport({ image, now });
    assert.equal(result.report, null);
    assert.equal(result.evaluation.reason, 'missing');
    assert.equal((await getAllReports()).length, 0);
  } finally {
    env.restore();
  }
});

test('un GPS viejo o impreciso se guarda como aproximado, no como censo oficial', async () => {
  const env = installFakeGeolocation();
  try {
    await clearReports();
    invalidateFix();
    startWatching();
    const now = 1_750_000_000_000;

    env.fake.emit({ latitude: -25.3, longitude: -57.6, accuracy: 8 }, now - 30_001);
    let result = await createReport({ image, now });
    assert.ok(result.report);
    assert.equal(result.report.location_source, 'gps');
    assert.equal(result.report.census_valid, false);
    assert.equal(isOfficialGpsReport(result.report), false);
    assert.equal(isApproximateReport(result.report), true);

    env.fake.emit({ latitude: -25.3, longitude: -57.6, accuracy: 25 }, now - 1000);
    result = await createReport({ image, now });
    assert.ok(result.report);
    assert.equal(result.report.accuracy, 25);
    assert.equal(result.report.census_valid, false);
    assert.equal(isOfficialGpsReport(result.report), false);

    env.fake.emit({ latitude: -25.3, longitude: -57.6, accuracy: 8 }, now - 1000);
    result = await createReport({ image, now });
    assert.ok(result.report);
    assert.equal(result.report.census_valid, true);
    assert.equal(isOfficialGpsReport(result.report), true);
    assert.equal(isApproximateReport(result.report), false);
    assert.equal((await getAllReports()).length, 3);
  } finally {
    env.restore();
  }
});

test('acepta ubicación aproximada por EXIF, IP o sin coordenadas para no bloquear', async () => {
  await clearReports();
  const now = 1_750_000_000_000;
  const exif = await createReport({
    image,
    now,
    location: {
      lat: -25.3,
      lon: -57.6,
      accuracy: 50,
      location_source: 'exif',
      fix_timestamp: now,
      gps_age_ms: 0,
      official: false,
    },
  });
  assert.ok(exif.report);
  assert.equal(exif.report.location_source, 'exif');
  assert.equal(exif.report.census_valid, false);
  assert.equal(isOfficialGpsReport(exif.report), false);
  assert.equal(isUploadableReport(exif.report), true);

  const ip = await createReport({
    image,
    now,
    location: {
      lat: -25.3,
      lon: -57.6,
      accuracy: 5000,
      location_source: 'ip',
      fix_timestamp: now,
      gps_age_ms: 0,
      official: false,
    },
  });
  assert.ok(ip.report);
  assert.equal(ip.report.location_source, 'ip');
  assert.equal(isUploadableReport(ip.report), true);

  const none = await createReport({
    image,
    now,
    location: {
      lat: null,
      lon: null,
      accuracy: null,
      location_source: 'none',
      fix_timestamp: now,
      gps_age_ms: 0,
      official: false,
    },
  });
  assert.ok(none.report);
  assert.equal(none.report.status, 'active');
  assert.equal(none.report.location_source, 'none');
  assert.equal(isUploadableReport(none.report), false);
});

test('congela el fix válido al disparar y guarda su hora y antigüedad', async () => {
  const env = installFakeGeolocation();
  try {
    await clearReports();
    invalidateFix();
    startWatching();
    const now = 1_750_000_000_000;
    env.fake.emit({ latitude: -25.31, longitude: -57.61, accuracy: 9 }, now - 4000);

    const { report } = await createReport({ image, now });
    assert.ok(report);
    assert.equal(report.lat, -25.31);
    assert.equal(report.lon, -57.61);
    assert.equal(report.accuracy, 9);
    assert.equal(report.location_source, 'gps');
    assert.equal(report.captured_at, new Date(now).toISOString());
    assert.equal(report.fix_timestamp, new Date(now - 4000).toISOString());
    assert.equal(report.gps_age_ms, 4000);
  } finally {
    env.restore();
  }
});

test('un GPS posterior no completa una foto antigua pending_gps', async () => {
  const env = installFakeGeolocation();
  try {
    await clearReports();
    invalidateFix();
    const legacyId = `legacy-pending-${Date.now()}-${Math.random()}`;
    await putReport(
      report(legacyId, {
        status: 'pending_gps',
        lat: null,
        lon: null,
        accuracy: null,
        location_source: null,
      })
    );

    startWatching();
    const now = 1_750_000_000_000;
    env.fake.emit({ latitude: -25.3, longitude: -57.6, accuracy: 8 }, now - 1000);
    const { report: created } = await createReport({ image, now });
    assert.ok(created);
    assert.notEqual(created.id, legacyId);

    await recoverInterrupted();
    const legacy = await getReport(legacyId);
    assert.equal(legacy.status, 'pending_gps');
    assert.equal(legacy.lat, null);
    assert.equal(legacy.lon, null);
  } finally {
    env.restore();
  }
});

test('sin conexión conserva la captura válida en cola con sus coordenadas', async () => {
  const env = installFakeGeolocation();
  try {
    await clearReports();
    invalidateFix();
    startWatching();
    const now = 1_750_000_000_000;
    env.fake.emit({ latitude: -25.3, longitude: -57.6, accuracy: 7 }, now - 500);
    setOnline(false);

    const { report } = await createReport({ image, now });
    assert.ok(report);
    assert.equal(report.status, 'queued');
    assert.equal(report.lat, -25.3);
    assert.equal(report.lon, -57.6);
    assert.equal(report.accuracy, 7);

    const sync = await syncNow({ manual: true });
    assert.equal(sync.offline, true);
    const stored = await getReport(report.id);
    assert.equal(stored.status, 'queued');
    assert.equal(stored.lat, -25.3);
    assert.equal(stored.lon, -57.6);
    assert.equal(getState().online, false);
  } finally {
    setOnline(true);
    env.restore();
  }
});
