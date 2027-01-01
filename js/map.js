import { loadConfig } from './config.js';

let map = null;
let userMarker = null;
let onSelect = () => {};
let sourceData = { type: 'FeatureCollection', features: [] };
let layersAdded = false;
let styleLoaded = false;
let styleRecovered = false;
let readyNotified = false;

function featuresFromReports(reports) {
  return reports
    .filter((report) => Number.isFinite(report.lat) && Number.isFinite(report.lon))
    .map((report) => ({
      type: 'Feature',
      id: report.id,
      geometry: { type: 'Point', coordinates: [report.lon, report.lat] },
      properties: {
        id: report.id,
        status: report.status || 'active',
        local: report.local ? 1 : 0,
        accuracy: Number(report.accuracy) || 0,
        approximate:
          report.location_source !== 'gps' ||
          Number(report.accuracy) > 20 ||
          (Number.isFinite(Number(report.gps_age_ms)) && Number(report.gps_age_ms) > 30000)
            ? 1
            : 0,
      },
    }));
}

export function initMap({ container, onSelectReport, onMapReady }) {
  const config = loadConfig();
  if (onSelectReport) onSelect = onSelectReport;

  if (!globalThis.maplibregl) {
    throw new Error('No se pudo cargar MapLibre.');
  }

  map = new globalThis.maplibregl.Map({
    container,
    style: config.mapStyleUrl,
    center: config.defaultCenter,
    zoom: config.defaultZoom,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
  });

  const notifyReady = () => {
    if (readyNotified) return;
    readyNotified = true;
    if (onMapReady) onMapReady(map);
  };

  const ensureLayers = () => {
    if (!map || layersAdded) return;
    try {
      if (map.getSource('tree-reports')) {
        layersAdded = true;
        return;
      }
      map.addSource('tree-reports', { type: 'geojson', data: sourceData });

      map.addLayer({
        id: 'tree-reports-halo',
        type: 'circle',
        source: 'tree-reports',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 10, 14, 22, 17, 34],
          'circle-color': '#2f7d32',
          'circle-opacity': 0.18,
        },
      });

      map.addLayer({
        id: 'tree-reports-point',
        type: 'circle',
        source: 'tree-reports',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 14, 8, 17, 12],
          'circle-color': [
            'case',
            ['==', ['get', 'status'], 'duplicate_candidate'],
            '#8d6e63',
            ['==', ['get', 'status'], 'rejected'],
            '#b3261e',
            ['==', ['get', 'approximate'], 1],
            '#b9731a',
            ['==', ['get', 'status'], 'active'],
            '#1f6b24',
            '#c07f00',
          ],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
        },
      });

      map.on('click', 'tree-reports-point', (event) => {
        const feature = event.features && event.features[0];
        if (!feature) return;
        const properties = feature.properties || {};
        onSelect(properties.id);
      });

      map.on('mouseenter', 'tree-reports-point', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'tree-reports-point', () => {
        map.getCanvas().style.cursor = '';
      });

      layersAdded = true;
    } catch {
      // si el estilo todavía no está listo, se reintenta en el próximo style.load
    }
  };

  map.on('style.load', () => {
    styleLoaded = true;
    ensureLayers();
    notifyReady();
  });

  map.on('load', () => {
    styleLoaded = true;
    ensureLayers();
    notifyReady();
  });

  // Si el estilo remoto no carga (por ejemplo, sin red), usar un fondo local para
  // que el mapa y los reportes locales sigan funcionando.
  map.on('error', (event) => {
    if (styleLoaded || styleRecovered || event?.sourceId) return;
    const message = String(event?.error?.message || '');
    if (!/style|fetch|load|404|network/i.test(message)) return;
    styleRecovered = true;
    try {
      map.setStyle({
        version: 8,
        sources: {},
        layers: [
          {
            id: 'local-background',
            type: 'background',
            paint: { 'background-color': '#e6ebe2' },
          },
        ],
      });
    } catch {
      // sin estilo: los controles y el resto de la app siguen funcionando
    }
  });

  return map;
}

export function updateReports(reports) {
  sourceData = { type: 'FeatureCollection', features: featuresFromReports(reports) };
  if (!map) return;
  const source = map.getSource('tree-reports');
  if (!source) return;
  source.setData(sourceData);
}

export function setUserLocation(fix, variant = 'gps') {
  if (!map || !fix) return;
  const lngLat = [fix.lon, fix.lat];
  const className =
    variant === 'ip'
      ? 'user-dot is-approx'
      : variant === 'manual'
        ? 'user-dot is-manual'
        : 'user-dot';

  if (!userMarker) {
    const element = document.createElement('div');
    element.className = className;
    element.setAttribute('aria-hidden', 'true');
    userMarker = new globalThis.maplibregl.Marker({ element }).setLngLat(lngLat).addTo(map);
  } else {
    userMarker.getElement().className = className;
    userMarker.setLngLat(lngLat);
  }
}

export function centerOn(position, zoom = 16, animate = true) {
  if (!map || !position) return;
  map.easeTo({ center: [position.lon, position.lat], zoom, duration: animate ? 700 : 0 });
}

export function fitToReports(reports) {
  if (!map || !reports.length) return;
  const bounds = new globalThis.maplibregl.LngLatBounds();
  reports.forEach((report) => {
    if (Number.isFinite(report.lat) && Number.isFinite(report.lon)) {
      bounds.extend([report.lon, report.lat]);
    }
  });
  if (bounds.isEmpty()) return;
  map.fitBounds(bounds, { padding: 60, maxZoom: 17, duration: 700 });
}

export function resizeMap() {
  if (map) map.resize();
}

export function currentCenter() {
  if (!map) return null;
  const center = map.getCenter();
  return { lon: center.lng, lat: center.lat };
}
