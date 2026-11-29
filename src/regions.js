// Countries Reisevær covers: the whole world.
// Norway and Australia have their own town lists and rules (Norway keeps routes inside Norway and has MET's
// official warnings; Australia uses OpenStreetMap towns and state time zones). Every other country – and trips
// that cross a border – use the worldwide GeoNames list, where every town has its own time zone.
const { distanceKm } = require('./geo');

// Literal paths, so Vercel bundles the data files with the function.

// --- Worldwide town list (GeoNames) ------------------------------------------------------------
const W = require('../data/towns-world.json');
// Our own type scale, as for Norway and Australia: cities, towns, and villages (which may lack somewhere to stay).
const typeOf = (pop, capital) => (capital || pop >= 50000 ? 'city' : pop >= 3000 ? 'town' : 'village');
const WORLD = W.towns.map(([name, cc, reg, pop, lat, lon, tz, capital]) => ({
  name, type: typeOf(pop, capital), municipality: W.regions[reg], county: cc, cc, population: pop, lat, lon, tz: W.tz[tz],
}));

// 1° grid for nearest-town lookups (country and time zone of any point).
const GRID = new Map();
for (const t of WORLD) {
  const k = `${Math.floor(t.lat)},${Math.floor(t.lon)}`;
  if (!GRID.has(k)) GRID.set(k, []);
  GRID.get(k).push(t);
}
function nearestTown(lat, lon, maxRing = 6) {
  const cy = Math.floor(lat);
  const cx = Math.floor(lon);
  let best = null;
  for (let ring = 0; ring <= maxRing; ring++) {
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const x = ((cx + dx + 180) % 360 + 360) % 360 - 180;
        for (const t of GRID.get(`${cy + dy},${x}`) ?? []) {
          const d = distanceKm([lon, lat], [t.lon, t.lat]);
          if (!best || d < best.d) best = { d, town: t };
        }
      }
    }
    // A town found within this ring is the nearest once the next ring can't hold anything closer.
    if (best && best.d < ring * 111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180))) break;
  }
  return best?.town ?? null;
}
const countryOf = (p) => nearestTown(p.lat, p.lon)?.cc ?? null;
// Time zone of a point: that of the nearest town; far from any town, the nautical zone by longitude.
function worldTimeZone(lat, lon) {
  const t = nearestTown(lat, lon);
  if (t) return t.tz;
  const h = Math.round(lon / 15);
  return h === 0 ? 'Etc/GMT' : `Etc/GMT${h > 0 ? '-' : '+'}${Math.abs(h)}`; // Etc/ zones have the sign reversed
}

// Per country: map view (the middle 96 % of its towns, so far-off islands don't widen it), time zone of its largest town.
const COUNTRIES = (() => {
  const by = new Map();
  for (const t of WORLD) { if (!by.has(t.cc)) by.set(t.cc, []); by.get(t.cc).push(t); }
  const out = {};
  for (const [cc, list] of by) {
    const q = (arr, f) => arr[Math.min(arr.length - 1, Math.floor(f * arr.length))];
    const lats = list.map((t) => t.lat).sort((a, b) => a - b);
    const lons = list.map((t) => t.lon).sort((a, b) => a - b);
    const lo = list.length >= 25 ? 0.02 : 0;
    const hi = list.length >= 25 ? 0.98 : 1 - 1e-9;
    out[cc] = { cc, tz: list[0].tz, bounds: [[q(lats, lo), q(lons, lo)], [q(lats, hi), q(lons, hi)]], towns: list.length };
  }
  return out;
})();

// --- Regions with their own rules -----------------------------------------------------------------
const REGIONS = {
  no: {
    id: 'no', bounds: { latMin: 57.5, latMax: 71.5, lonMin: 4, lonMax: 31.5 },
    towns: require('../data/towns.json').towns, keepInside: true, alerts: true,
    tz: () => 'Europe/Oslo',
  },
  au: {
    id: 'au', bounds: { latMin: -44.5, latMax: -9, lonMin: 112, lonMax: 154.5 },
    towns: require('../data/towns-au.json').towns, keepInside: false, alerts: false,
    tz: auTimeZone,
  },
  world: {
    id: 'world', towns: WORLD, keepInside: false, alerts: false,
    tz: worldTimeZone,
  },
};

// Australian time zone from the position (state borders approximated by their meridians/parallels):
// WA west of 129°E, NT north of 26°S between 129° and 138°, SA south of 26°S between 129° and 141°,
// Queensland east of 138° north of ~29°S, Tasmania south of 39.2°S, otherwise NSW/ACT/Victoria.
function auTimeZone(lat, lon) {
  if (lon < 129) return 'Australia/Perth';
  if (lat < -39.2 && lon > 143.5) return 'Australia/Hobart';
  if (lon < 138) return lat > -26 ? 'Australia/Darwin' : 'Australia/Adelaide';
  if (lon < 141 && lat <= -26) return 'Australia/Adelaide';
  if (lat > -29 + (lon > 151 ? 0.8 : 0)) return 'Australia/Brisbane'; // QLD/NSW border runs at ~29°S (~28.2°S on the coast)
  return 'Australia/Sydney';
}

const inBox = (p, b) => p.lat > b.latMin && p.lat < b.latMax && p.lon > b.lonMin && p.lon < b.lonMax;
const validPoint = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 85 && Math.abs(p.lon) <= 180;

// Region of a single point: Norway or Australia (inside their boxes and nearest to one of their towns), else the world.
function regionOf(p) {
  if (!validPoint(p)) return null;
  const cc = countryOf(p);
  if (cc === 'NO' && inBox(p, REGIONS.no.bounds)) return REGIONS.no;
  if (cc === 'AU' && inBox(p, REGIONS.au.bounds)) return REGIONS.au;
  return REGIONS.world;
}

// Region of a whole trip (start, destination and via points): Norway or Australia when every point is there,
// otherwise the worldwide rules – so trips may cross borders, e.g. Oslo–Stockholm or Munich–Venice.
// Australia has no road to any other country, so a trip can't mix Australia with anywhere else.
function tripRegion(points) {
  const rs = points.map(regionOf);
  if (rs.some((r) => !r)) return { error: 'invalid_place' };
  if (rs.every((r) => r === REGIONS.no)) return { region: REGIONS.no };
  if (rs.every((r) => r === REGIONS.au)) return { region: REGIONS.au };
  if (rs.some((r) => r === REGIONS.au)) return { error: 'different_regions' };
  return { region: REGIONS.world };
}

// What the page's country menu selects: 'no', 'au' or another country's ISO code (lower case).
const countryParam = (v) => {
  const s = String(v ?? '').toLowerCase();
  if (s === 'no' || s === 'au') return s;
  return COUNTRIES[s.toUpperCase()] ? s : 'no';
};
// "Today" is decided by the time zone of the chosen country (its largest town).
const countryTimeZone = (c) => (c === 'no' ? 'Europe/Oslo' : c === 'au' ? 'Australia/Sydney' : COUNTRIES[c.toUpperCase()]?.tz ?? 'UTC');

// The country a time zone belongs to (that of its largest town), e.g. Europe/Berlin -> 'de'.
const TZ_COUNTRY = new Map();
for (const t of WORLD) if (!TZ_COUNTRY.has(t.tz)) TZ_COUNTRY.set(t.tz, t.cc); // largest first
// The visitor's country for the menu's default: from the hosting platform's IP country (Vercel adds it to every
// request) or else the browser's time zone. Nothing is looked up elsewhere and nothing is stored.
function detectCountry({ ipCountry, timeZone } = {}) {
  const ip = String(ipCountry ?? '').toUpperCase();
  const cc = COUNTRIES[ip] ? ip : TZ_COUNTRY.get(String(timeZone ?? '')) ?? null;
  return cc ? cc.toLowerCase() : null;
}

const byId = (id) => REGIONS[id] ?? REGIONS.no;

module.exports = { REGIONS, COUNTRIES, WORLD, regionOf, tripRegion, byId, auTimeZone, worldTimeZone, nearestTown, countryOf, countryParam, countryTimeZone, detectCountry };
