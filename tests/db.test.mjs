import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearReports,
  deleteReport,
  getAllReports,
  getReport,
  putReport,
} from '../js/db.js';

function report(id, overrides = {}) {
  return {
    id,
    status: 'active',
    image: null,
    lat: -25.3,
    lon: -57.6,
    accuracy: 8,
    location_source: 'gps',
    remote_id: null,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

test('un reporte borrado no reaparece por una escritura tardía', async () => {
  const id = `db-delete-${Date.now()}-${Math.random()}`;
  await putReport(report(id));
  await deleteReport(id);
  await putReport(report(id, { status: 'uploading' }));

  assert.equal(await getReport(id), null);
  assert.equal((await getAllReports()).some((item) => item.id === id), false);
});

test('un borrado encolado después de una escritura deja el reporte eliminado', async () => {
  const id = `db-order-${Date.now()}-${Math.random()}`;
  const pendingPut = putReport(report(id));
  const pendingDelete = deleteReport(id);
  await Promise.all([pendingPut, pendingDelete]);

  assert.equal(await getReport(id), null);
});

test('una escritura encolada no sobrevive a clearReports', async () => {
  const id = `db-clear-${Date.now()}-${Math.random()}`;
  await putReport(report(id));
  await clearReports();
  await putReport(report(id, { status: 'queued' }));

  assert.equal(await getReport(id), null);
  assert.equal((await getAllReports()).some((item) => item.id === id), false);
});
