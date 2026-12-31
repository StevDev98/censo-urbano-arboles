import test from 'node:test';
import assert from 'node:assert/strict';

import { chooseBestFix } from '../js/gps.js';
import { summarizeReports } from '../js/stats.js';

const NOW = 1_750_000_000_000;

test('chooseBestFix prefiere el fix reciente más preciso aunque no sea el último', () => {
  const fixes = [
    { lat: 1, lon: 2, accuracy: 8, timestamp: NOW - 6000 },
    { lat: 1.001, lon: 2.001, accuracy: 35, timestamp: NOW - 1000 },
  ];
  const best = chooseBestFix(fixes, NOW);
  assert.equal(best.accuracy, 8);
  assert.equal(best.timestamp, NOW - 6000);
});

test('chooseBestFix descarta lecturas viejas y devuelve la más reciente si ninguna sirve', () => {
  const fixes = [
    { lat: 1, lon: 2, accuracy: 5, timestamp: NOW - 31000 },
    { lat: 1.001, lon: 2.001, accuracy: 30, timestamp: NOW - 2000 },
  ];
  const best = chooseBestFix(fixes, NOW);
  assert.equal(best.accuracy, 30);
  assert.equal(best.timestamp, NOW - 2000);
  assert.equal(chooseBestFix([], NOW), null);
});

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
