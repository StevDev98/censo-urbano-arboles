import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getLatestFix,
  invalidateFix,
  startWatching,
  stopWatching,
  subscribe,
} from '../js/location.js';

function installFakeGeolocation() {
  const fake = {
    success: null,
    error: null,
    options: null,
    watchPosition(onSuccess, onError, options) {
      fake.success = onSuccess;
      fake.error = onError;
      fake.options = options;
      return 7;
    },
    clearWatch(id) {
      fake.clearedId = id;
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

test('watchPosition pide alta precisión y sin caché, sin timeout propio', () => {
  const env = installFakeGeolocation();
  try {
    startWatching();
    assert.equal(env.fake.options.enableHighAccuracy, true);
    assert.equal(env.fake.options.maximumAge, 0);
    assert.equal('timeout' in env.fake.options, false);
  } finally {
    env.restore();
  }
});

test('se evalúa la lectura más reciente y no se rescata una anterior más precisa', () => {
  const env = installFakeGeolocation();
  try {
    startWatching();
    env.fake.success({
      coords: { latitude: -25.3, longitude: -57.6, accuracy: 5 },
      timestamp: 1000,
    });
    assert.equal(getLatestFix().accuracy, 5);

    env.fake.success({
      coords: { latitude: -25.31, longitude: -57.61, accuracy: 35 },
      timestamp: 2000,
    });
    const latest = getLatestFix();
    assert.equal(latest.accuracy, 35);
    assert.equal(latest.timestamp, 2000);
    assert.equal(latest.source, 'gps');
  } finally {
    env.restore();
  }
});

test('distingue permiso denegado, ubicación desactivada y búsqueda sin señal', () => {
  const env = installFakeGeolocation();
  try {
    startWatching();
    let snapshot = null;
    const unsubscribe = subscribe((state) => {
      snapshot = state;
    });

    env.fake.error({ code: 1 });
    assert.equal(snapshot.error.code, 'permission');

    env.fake.error({ code: 2 });
    assert.equal(snapshot.error.code, 'unavailable');
    assert.match(snapshot.error.instruction, /Servicios de ubicación/i);

    env.fake.error({ code: 3 });
    assert.equal(snapshot.error.code, 'timeout');

    snapshot = null;
    env.fake.success({
      coords: { latitude: -25.3, longitude: -57.6, accuracy: 10 },
      timestamp: Date.now(),
    });
    assert.equal(snapshot.error, null);
    assert.equal(snapshot.fix.accuracy, 10);
    unsubscribe();
  } finally {
    env.restore();
  }
});

test('invalidar el fix exige una lectura nueva y detener corta el watch', () => {
  const env = installFakeGeolocation();
  try {
    startWatching();
    env.fake.success({
      coords: { latitude: -25.3, longitude: -57.6, accuracy: 10 },
      timestamp: Date.now(),
    });
    assert.ok(getLatestFix());
    invalidateFix();
    assert.equal(getLatestFix(), null);
    stopWatching();
    assert.equal(env.fake.clearedId, 7);
  } finally {
    env.restore();
  }
});
