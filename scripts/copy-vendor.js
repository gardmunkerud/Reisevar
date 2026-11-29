// Copies Leaflet and MapLibre GL (vector map) from node_modules into public/vendor, so they are served as static files.
// On Vercel, express.static() is ignored and only files in public/ are served (runs on install and build).
const fs = require('fs');
const path = require('path');

const nm = (...p) => path.join(__dirname, '..', 'node_modules', ...p);
const vendor = (...p) => path.join(__dirname, '..', 'public', 'vendor', ...p);

// Leaflet: the map, route, markers and dragging.
fs.rmSync(vendor('leaflet'), { recursive: true, force: true });
fs.cpSync(nm('leaflet', 'dist'), vendor('leaflet'), { recursive: true, filter: (src) => !src.endsWith('.map') && !src.includes('leaflet-src') });

// MapLibre GL (an ES module): draws the vector base map. Its worker is loaded from our own server, so the page's
// strict Content-Security-Policy needs no 'unsafe-eval' or blob: workers.
fs.rmSync(vendor('maplibre'), { recursive: true, force: true });
fs.mkdirSync(vendor('maplibre'), { recursive: true });
for (const f of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css']) fs.copyFileSync(nm('maplibre-gl', 'dist', f), vendor('maplibre', f));
fs.copyFileSync(nm('maplibre-gl', 'LICENSE.txt'), vendor('maplibre', 'LICENSE.txt'));
fs.copyFileSync(nm('@maplibre', 'maplibre-gl-leaflet', 'leaflet-maplibre-gl.js'), vendor('maplibre', 'leaflet-maplibre-gl.js'));
console.log('Copied Leaflet and MapLibre GL to public/vendor');
