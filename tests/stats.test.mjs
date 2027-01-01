import test from 'node:test';
import assert from 'node:assert/strict';

import { summarizeReports } from '../js/stats.js';

test('summarizeReports separa árboles verificados, aproximados, pendientes y duplicados', () => {
  const reports = [
    { status: 'active', lat: 1, lon: 2, accuracy: 12, location_source: 'gps' },
    { status: 'synced', remote_status: 'active', lat: 1, lon: 2, accuracy: 8, location_source: 'gps' },
    { status: 'active', lat: 1, lon: 2, accuracy: 20, location_source: 'manual' },
    { status: 'active', lat: 1, lon: 2, accuracy: 1000, location_source: 'ip' },
    { status: 'pending_gps', lat: null, lon: null },
    { status: 'synced', remote_status: 'duplicate_candidate', lat: 1, lon: 2, accuracy: 8, location_source: 'gps' },
    { status: 'failed', lat: 1, lon: 2, accuracy: 8, location_source: 'gps' },
  ];
  const summary = summarizeReports(reports);
  assert.equal(summary.trees, 4);
  assert.equal(summary.verified, 2);
  assert.equal(summary.approximate, 2);
  assert.equal(summary.pending, 1);
  assert.equal(summary.duplicates, 1);
  assert.equal(summary.unsent, 1);
  assert.equal(summary.totalReports, 7);
});

test('un GPS con fix de más de 30 s cuenta como aproximado', () => {
  const summary = summarizeReports([
    {
      status: 'active',
      lat: 1,
      lon: 2,
      accuracy: 8,
      gps_age_ms: 31000,
      location_source: 'gps',
    },
    {
      status: 'active',
      lat: 1,
      lon: 2,
      accuracy: 18,
      gps_age_ms: 500,
      location_source: 'exif',
    },
  ]);
  assert.equal(summary.trees, 2);
  assert.equal(summary.verified, 0);
  assert.equal(summary.approximate, 2);
});
