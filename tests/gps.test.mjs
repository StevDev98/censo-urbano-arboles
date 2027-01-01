import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateFix, fixAgeMs, normalizeFix } from '../js/gps.js';
import { normalizeSupabaseUrl } from '../js/config.js';

const NOW = 1_750_000_000_000;
const fix = (overrides = {}) => ({
  lat: -34.6037,
  lon: -58.3816,
  accuracy: 8,
  timestamp: NOW - 5000,
  ...overrides,
});

test('acepta un fix reciente y preciso', () => {
  const result = evaluateFix(fix(), NOW);
  assert.equal(result.ok, true);
  assert.equal(result.reason, null);
  assert.equal(result.ageMs, 5000);
});

test('30 s exactos todavía es válido; 30.001 s se descarta', () => {
  assert.equal(evaluateFix(fix({ timestamp: NOW - 30000 }), NOW).ok, true);
  const stale = evaluateFix(fix({ timestamp: NOW - 30001 }), NOW);
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'stale');
  assert.equal(stale.stale, true);
});

test('20 m exactos es válido; 20.1 m se rechaza como inaccurate', () => {
  assert.equal(evaluateFix(fix({ accuracy: 20 }), NOW).ok, true);
  const bad = evaluateFix(fix({ accuracy: 20.1 }), NOW);
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'inaccurate');
  assert.equal(bad.inaccurate, true);
});

test('primero reporta stale si además es impreciso', () => {
  const result = evaluateFix(fix({ timestamp: NOW - 60000, accuracy: 50 }), NOW);
  assert.equal(result.reason, 'stale');
  assert.equal(result.inaccurate, true);
});

test('un fix del futuro por desfase de reloj cuenta como recién tomado', () => {
  const result = evaluateFix(fix({ timestamp: NOW + 4000 }), NOW);
  assert.equal(result.ok, true);
  assert.equal(result.ageMs, 0);
});

test('sin fix devuelve missing', () => {
  assert.equal(evaluateFix(null, NOW).reason, 'missing');
  assert.equal(evaluateFix(undefined, NOW).ok, false);
  assert.equal(fixAgeMs(null), Infinity);
});

test('coordenadas fuera de rango se rechazan', () => {
  assert.equal(evaluateFix(fix({ lat: 91 }), NOW).reason, 'invalid');
  assert.equal(evaluateFix(fix({ lon: -181 }), NOW).reason, 'invalid');
});

test('accuracy negativa o no numérica no es válida', () => {
  assert.equal(evaluateFix(fix({ accuracy: -1 }), NOW).ok, false);
  assert.equal(evaluateFix(fix({ accuracy: NaN }), NOW).reason, 'missing');
});

test('normalizeFix usa el timestamp de la posición o ahora', () => {
  const normalized = normalizeFix({
    coords: { latitude: 1, longitude: 2, accuracy: 3 },
    timestamp: 1234,
  });
  assert.deepEqual(normalized, { lat: 1, lon: 2, accuracy: 3, timestamp: 1234 });

  const fallback = normalizeFix({ coords: { latitude: 1, longitude: 2, accuracy: 3 } });
  assert.ok(Number.isFinite(fallback.timestamp));
  assert.equal(normalizeFix(null), null);
});

test('normalizeSupabaseUrl limpia barras finales y rechaza esquemas inválidos', () => {
  assert.equal(
    normalizeSupabaseUrl('https://abc.supabase.co/'),
    'https://abc.supabase.co'
  );
  assert.equal(normalizeSupabaseUrl('http://abc.supabase.co'), '');
  assert.equal(normalizeSupabaseUrl('javascript:alert(1)'), '');
  assert.equal(normalizeSupabaseUrl('no es una url'), '');
  assert.equal(normalizeSupabaseUrl(''), '');
});

test('solo acepta ubicación con origen GPS: rechaza IP y ajuste manual', () => {
  assert.equal(evaluateFix(fix({ source: 'gps' }), NOW).ok, true);
  const ip = evaluateFix(fix({ source: 'ip' }), NOW);
  assert.equal(ip.ok, false);
  assert.equal(ip.reason, 'source');
  const manual = evaluateFix(fix({ source: 'manual' }), NOW);
  assert.equal(manual.ok, false);
  assert.equal(manual.reason, 'source');
});
