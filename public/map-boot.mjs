// Loads MapLibre GL (the vector map, an ES module) and its Leaflet binding, then tells app.js it is ready.
import * as maplibregl from '/vendor/maplibre/maplibre-gl.mjs';

maplibregl.setWorkerUrl('/vendor/maplibre/maplibre-gl-worker.mjs');
window.maplibregl = maplibregl;
const s = document.createElement('script');
s.src = '/vendor/maplibre/leaflet-maplibre-gl.js';
s.onload = () => { window.ReisevaerMapReady = true; window.dispatchEvent(new Event('maplibre-ready')); };
document.head.append(s);
