// Driving route from an OSRM-compatible service (default: FOSSGIS, based on OpenStreetMap).
const config = require('./config');
const { getJson, postJson, UpstreamError } = require('./http');

// `points`: start, optional via points, destination – each { lat, lon }.
async function drivingRoute(...points) {
  const coords = points.flat().map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
  const url = `${config.routingUrl}/route/v1/driving/${coords}?overview=full&geometries=geojson&alternatives=false&steps=false`;
  const data = await getJson(url, { service: 'routing', defaultTtl: 6 * 3600e3, timeout: 25000 });
  const route = data.routes?.[0];
  if (data.code !== 'Ok' || !route) throw new UpstreamError('no_route', 422, 'routing');
  return { line: route.geometry.coordinates, km: route.distance / 1000, hours: route.duration / 3600 };
}

// A route that avoids given spots (closed roads), from Valhalla: each spot is blocked by a small square
// (about 500 × 500 m – the public server allows at most 10 km of boundary per square).
async function routeAvoiding(points, avoid) {
  const box = ([lon, lat]) => {
    const dLat = 0.25 / 110.57;
    const dLon = 0.25 / (111.32 * Math.cos((lat * Math.PI) / 180));
    return [[lon - dLon, lat - dLat], [lon + dLon, lat - dLat], [lon + dLon, lat + dLat], [lon - dLon, lat + dLat], [lon - dLon, lat - dLat]]
      .map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5]);
  };
  const body = {
    locations: points.map((p, i) => ({ lat: Math.round(p.lat * 1e5) / 1e5, lon: Math.round(p.lon * 1e5) / 1e5, type: i === 0 || i === points.length - 1 ? 'break' : 'through' })),
    costing: 'auto', units: 'kilometers', directions_type: 'none',
    exclude_polygons: avoid.map(box),
  };
  const data = await postJson(`${config.valhallaUrl}/route`, body, { service: 'routing', timeout: 30000 });
  const trip = data.trip;
  if (!trip?.legs?.length) throw new UpstreamError('no_route', 422, 'routing');
  const line = [];
  for (const leg of trip.legs) for (const pt of decodePolyline6(leg.shape)) if (!line.length || pt[0] !== line.at(-1)[0] || pt[1] !== line.at(-1)[1]) line.push(pt);
  return { line, km: trip.summary.length, hours: trip.summary.time / 3600 };
}

// Valhalla's route shape: Google's polyline encoding with 6 decimals. Returns [lon, lat] pairs.
function decodePolyline6(str) {
  const out = [];
  let i = 0; let lat = 0; let lon = 0;
  const next = () => {
    let result = 0; let shift = 0; let b;
    do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < str.length) { lat += next(); lon += next(); out.push([lon / 1e6, lat / 1e6]); }
  return out;
}

// Fewer points for the map (every point within ~100 m of the line is enough on screen).
function simplify(line, everyKm = 0.3) {
  const out = [line[0]];
  let acc = 0;
  for (let i = 1; i < line.length - 1; i++) {
    const [a, b] = [line[i - 1], line[i]];
    acc += Math.hypot((b[0] - a[0]) * 55, (b[1] - a[1]) * 111);
    if (acc >= everyKm) { out.push(b); acc = 0; }
  }
  out.push(line.at(-1));
  return out.map(([lon, lat]) => [Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5]); // Leaflet order
}

module.exports = { drivingRoute, routeAvoiding, decodePolyline6, simplify };
