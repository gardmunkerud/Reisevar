// Builds data/towns-world.json: every populated place in the world with at least 1,000 inhabitants, from GeoNames
// (cities1000, © GeoNames, CC BY 4.0), with country, region (state/province), population and time zone.
// City districts and abandoned or historical places are left out.
// Run with: npm run build:towns:world   (only needed when the list should be refreshed)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BASE = 'https://download.geonames.org/export/dump/';
const UA = { 'User-Agent': 'Reisevaer/0.1 (town list builder)' };
const SKIP = new Set(['PPLX', 'PPLH', 'PPLQ', 'PPLW', 'PPLCH', 'PPLF', 'PPLR', 'PPLS', 'STLMT', 'PPLL']);

async function download(file) {
  const res = await fetch(BASE + file, { headers: UA });
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// The one file inside a zip archive (read through the central directory, so sizes are always known).
function unzipFirst(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const cd = buf.readUInt32LE(eocd + 16);
  const method = buf.readUInt16LE(cd + 10);
  const size = buf.readUInt32LE(cd + 20);
  const local = buf.readUInt32LE(cd + 42);
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const data = buf.subarray(start, start + size);
  return method === 8 ? zlib.inflateRawSync(data) : data;
}

(async () => {
  const [zip, admin1] = await Promise.all([download('cities1000.zip'), download('admin1CodesASCII.txt')]);
  const regionName = new Map(admin1.toString('utf8').split('\n').filter(Boolean).map((l) => { const c = l.split('\t'); return [c[0], c[1]]; }));
  const lines = unzipFirst(zip).toString('utf8').split('\n');

  // Compact columns: [name, country, region index, population, lat, lon, time zone index].
  const tzs = [];
  const tzIndex = new Map();
  const regions = [];
  const regionIndex = new Map();
  const idx = (map, list, v) => { if (!map.has(v)) { map.set(v, list.length); list.push(v); } return map.get(v); };
  const towns = [];
  for (const line of lines) {
    const c = line.split('\t');
    if (c.length < 18 || SKIP.has(c[7])) continue;
    if (/ \d{1,2}( |$)/.test(c[1])) continue; // numbered city districts (Paris 15 Vaugirard, Lyon 03) – part of the city
    const pop = Number(c[14]) || 0;
    const reg = regionName.get(`${c[8]}.${c[10]}`) ?? '';
    towns.push([c[1], c[8], idx(regionIndex, regions, reg), pop, Math.round(Number(c[4]) * 1e4) / 1e4, Math.round(Number(c[5]) * 1e4) / 1e4, idx(tzIndex, tzs, c[17]), c[7] === 'PPLC' || c[7] === 'PPLA' ? 1 : 0]);
  }
  towns.sort((a, b) => b[3] - a[3]); // largest first (search and nearest-town lookups rely on it)
  const out = path.join(__dirname, '..', 'data', 'towns-world.json');
  fs.writeFileSync(out, JSON.stringify({
    source: 'GeoNames (www.geonames.org), CC BY 4.0', built: new Date().toISOString().slice(0, 10),
    columns: ['name', 'country', 'region', 'population', 'lat', 'lon', 'tz', 'capital'], tz: tzs, regions, towns,
  }));
  console.log(`Wrote ${towns.length} places in ${new Set(towns.map((t) => t[1])).size} countries to ${out} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
})().catch((err) => { console.error(err); process.exit(1); });
