// Place search and towns along a route.
//
// Search ranks every candidate by how likely it is to be the place the user means, rather than by the order a
// search service happens to return. The score adds up:
//   - size: ln(1 + population) – Oslo (≈700,000) beats Os (≈4,000), a town of 1,000 scores ≈ 7;
//   - the user's country (the country chosen in the menu, which starts as the country they are in): +6,
//     so for someone in Norway "O" gives Oslo rather than Ottawa;
//   - nearness to what the map shows: −1 per factor e (≈2.7) in distance beyond 100 km, about −4.4 at 8,000 km;
//   - how well the name matches: exact +3, start of the name 0, start of a later word (York in New York) −2.
// Candidates come from our worldwide town list (instant, from the first letter) and, from two letters, from
// Kartverket (Norway: place names and addresses) or Photon (elsewhere: OpenStreetMap places, streets, addresses).
// Those have no population, so they get an estimate from their type (city, village, farm …) and their order.
const { getJson } = require('./http');
const { locateOnLine, cumulative, bbox, pointAt, distanceKm } = require('./geo');
const { REGIONS, WORLD, COUNTRIES } = require('./regions');

const TOWNS = REGIONS.no.towns;
const round = (n, d = 5) => Math.round(n * 10 ** d) / 10 ** d;
const fold = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

const W = { home: 6, exact: 3, word: -2, near: 1 };
// Estimated "size" for results without population (comparable to ln(1 + population)).
const KARTVERKET_SIZE = { By: 9, Tettsted: 7.5, Kommune: 8, Tettbebyggelse: 6.5, Bygdelag: 5, Bydel: 6, Grend: 4.5, Tettstaddel: 5,
  Turisthytte: 4, Flyplass: 5, Ferjekai: 4, Hotell: 4, Campingplass: 3.5, Gard: 3, Fjellområde: 3 };
const PHOTON_SIZE = { city: 9, town: 8, municipality: 8, village: 6.5, suburb: 6, borough: 6, quarter: 5, neighbourhood: 4.5, hamlet: 4.5, locality: 4.5, isolated_dwelling: 3,
  // Tourist destinations – often the very reason for a road trip (Preikestolen, Trolltunga, Uluru).
  viewpoint: 6.5, attraction: 6.5, national_park: 6.5, theme_park: 5.5, museum: 5, zoo: 5, camp_site: 4, hotel: 4 };
const SETTLEMENT = new Set(['city', 'town', 'village', 'municipality', 'suburb', 'borough', 'hamlet', 'locality', 'By', 'Tettsted', 'Kommune', 'Tettbebyggelse', 'Bygdelag', 'Bydel', 'Grend', 'Tettstaddel']);

// 3 = exact, 2 = start of the name, 1 = start of a later word, 0 = no match.
function matchOf(name, f) {
  if (name === f) return 3;
  if (name.startsWith(f)) return 2;
  return f.length >= 2 && (name.includes(` ${f}`) || name.includes(`-${f}`)) ? 1 : 0;
}
const matchBonus = (m) => (m === 3 ? W.exact : m === 1 ? W.word : 0);
// Nearness: 0 next door, about −1.6 at 400 km, −3 at 2,000 km, −4.4 at 8,000 km.
const nearBonus = (near, lat, lon) => (near ? -W.near * Math.log1p(distanceKm([near.lon, near.lat], [lon, lat]) / 100) : 0);

const regionNames = new Map();
const countryName = (cc, lang) => {
  const k = lang === 'nb' ? 'nb' : 'en';
  if (!regionNames.has(k)) regionNames.set(k, new Intl.DisplayNames([k], { type: 'region' }));
  try { return regionNames.get(k).of(cc); } catch { return cc; }
};
// Region and, for places abroad, the country: "Victoria" at home, "Ontario, Canada" from Norway.
const detailOf = (parts, cc, home, lang) => [...new Set([...parts, cc && cc !== home ? countryName(cc, lang) : null].filter(Boolean))].join(', ');

// Our worldwide town list, with folded names for matching (largest first).
const FOLDED = WORLD.map((t) => fold(t.name));

function localCandidates(f, home, near, lang) {
  const out = [];
  for (let i = 0; i < WORLD.length; i++) {
    const m = matchOf(FOLDED[i], f);
    if (!m) continue;
    const t = WORLD[i];
    out.push({
      name: t.name, detail: detailOf([t.municipality !== t.name ? t.municipality : null], t.cc, home, lang), kind: t.type, lat: t.lat, lon: t.lon,
      score: Math.log1p(t.population) + (t.cc === home ? W.home : 0) + matchBonus(m) + nearBonus(near, t.lat, t.lon),
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 40);
}

async function kartverketCandidates(query, f, near) {
  const term = encodeURIComponent(/\s$/.test(query) || /\d/.test(query) ? query.trim() : `${query.trim()}*`);
  const hasNumber = /\d/.test(query);
  const jobs = [getJson(`https://api.kartverket.no/stedsnavn/v1/navn?sok=${term}&fuzzy=true&treffPerSide=30&utkoordsys=4258`, { service: 'kartverket', defaultTtl: 864e5 })];
  if (hasNumber || query.trim().includes(' ')) {
    jobs.push(getJson(`https://ws.geonorge.no/adresser/v1/sok?sok=${encodeURIComponent(query.trim())}&fuzzy=true&treffPerSide=6&utkoordsys=4258`, { service: 'kartverket', defaultTtl: 864e5 }));
  }
  const [names, addresses] = await Promise.allSettled(jobs);
  const out = [];
  if (addresses?.status === 'fulfilled') {
    (addresses.value.adresser ?? []).forEach((a, i) => {
      const p = a.representasjonspunkt;
      if (!p) return;
      // A house number in the query means an address is what the user wants.
      out.push({ name: a.adressetekst, detail: `${a.postnummer ?? ''} ${titleCase(a.poststed ?? '')}`.trim(), kind: 'address', lat: round(p.lat), lon: round(p.lon),
        score: (hasNumber ? 25 : 8) + W.home - i * 0.2 + nearBonus(near, p.lat, p.lon) });
    });
  }
  if (names.status === 'fulfilled') {
    (names.value.navn ?? []).forEach((n, i) => {
      const size = KARTVERKET_SIZE[n.navneobjekttype];
      const p = n.representasjonspunkt;
      if (size === undefined || !p) return; // nature names (lakes, mountains …) are left out
      out.push({
        name: n.skrivemåte, detail: [n.kommuner?.[0]?.kommunenavn, n.fylker?.[0]?.fylkesnavn].filter(Boolean).filter((v, j, a) => a.indexOf(v) === j && v !== n.skrivemåte).join(', '),
        kind: n.navneobjekttype, lat: round(p.nord), lon: round(p.øst),
        score: size + W.home + matchBonus(matchOf(fold(n.skrivemåte), f)) - i * 0.05 + nearBonus(near, p.nord, p.øst),
      });
    });
  } else if (!out.length) {
    throw names.reason;
  }
  return out;
}

async function photonCandidates(query, f, home, near, lang, region) {
  const hasNumber = /\d/.test(query);
  // Steered towards what the map shows (or the user's country), but not limited: any place in the world can be found.
  const c = COUNTRIES[home];
  const at = near ?? (c ? { lat: (c.bounds[0][0] + c.bounds[1][0]) / 2, lon: (c.bounds[0][1] + c.bounds[1][1]) / 2 } : null);
  const where = at ? `&lat=${round(at.lat, 3)}&lon=${round(at.lon, 3)}&zoom=6` : '';
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(query.trim())}&limit=12${where}${lang === 'en' ? '&lang=en' : ''}`;
  const data = await getJson(url, { service: 'photon', defaultTtl: 864e5 });
  const out = [];
  (data.features ?? []).forEach((ft, i) => {
    const pr = ft.properties ?? {};
    const [lon, lat] = ft.geometry?.coordinates ?? [];
    if (!Number.isFinite(lat) || !pr.countrycode) return;
    const street = pr.street ? `${pr.street}${pr.housenumber ? ` ${pr.housenumber}` : ''}` : null;
    const name = pr.name ?? street;
    if (!name) return;
    const kind = pr.osm_value ?? pr.type ?? 'place';
    const isAddress = Boolean(pr.housenumber);
    // Shops, restaurants, tunnels and other points of interest rarely start or end a road trip: low estimate.
    const size = isAddress ? (hasNumber ? 25 : 5) : PHOTON_SIZE[kind] ?? 1.5;
    out.push({
      name, detail: detailOf([pr.name && street, pr.city !== pr.name ? pr.city : null, pr.state !== pr.name ? pr.state : null], pr.countrycode, home, lang),
      kind, lat: round(lat), lon: round(lon),
      score: size + (pr.countrycode === home ? W.home : 0) + matchBonus(matchOf(fold(name), f)) - i * 0.1 + nearBonus(near, lat, lon),
    });
  });
  return out;
}

// `region`: 'no', 'au' or another country's ISO code (the menu); `near`: { lat, lon } the map is showing, if known.
async function search(q, region = 'no', lang = 'en', near = null) {
  const query = String(q).replace(/^\s+/, '');
  const f = fold(query.trim());
  if (!f) return [];
  const home = region.toUpperCase();
  const local = localCandidates(f, home, near, lang);
  let remote = [];
  if (f.length >= 2) {
    try {
      // Norway: Kartverket (Norwegian names and addresses) and, from three letters, Photon for places abroad.
      const jobs = region === 'no'
        ? [kartverketCandidates(query, f, near), ...(f.length >= 3 ? [photonCandidates(query, f, home, near, lang, region)] : [])]
        : [photonCandidates(query, f, home, near, lang, region)];
      const got = await Promise.allSettled(jobs);
      remote = got.filter((g) => g.status === 'fulfilled').flatMap((g) => g.value);
      if (!remote.length && got.every((g) => g.status === 'rejected')) throw got[0].reason;
    } catch (err) {
      if (!local.length) throw err;
    }
  }
  // Most likely first; the same place from two sources (e.g. Venice and Venezia) is shown once.
  const all = [...local, ...remote].sort((a, b) => b.score - a.score);
  const out = [];
  for (const p of all) {
    const near1 = (u, d) => Math.abs(u.lat - p.lat) < d && Math.abs(u.lon - p.lon) < d;
    if (out.some((u) => (fold(u.name) === fold(p.name) && near1(u, 0.06)) || (SETTLEMENT.has(p.kind) && SETTLEMENT.has(u.kind) && near1(u, 0.03)))) continue;
    out.push(p);
    if (out.length === 8) break;
  }
  return out.map(({ score, ...p }) => p);
}

function titleCase(s) { return s.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase()); }

// Towns near the route, with their position along it.
// Keeps at most `perBin` towns per `binKm` stretch of road (cities preferred) so the number of
// weather requests stays modest.
const TYPE_ORDER = { city: 0, town: 1, village: 2 };
function townsAlongRoute(line, { maxOffKm = 12, skipEndsKm = 15, binKm = 25, perBin = 2, towns = TOWNS } = {}) {
  const cum = cumulative(line);
  const total = cum.at(-1);
  const [minLon, minLat, maxLon, maxLat] = bbox(line, maxOffKm + 2);
  const near = [];
  for (const t of towns) {
    if (t.lon < minLon || t.lon > maxLon || t.lat < minLat || t.lat > maxLat) continue;
    const pos = locateOnLine([t.lon, t.lat], line, cum);
    if (pos.offKm > maxOffKm || pos.alongKm < skipEndsKm || pos.alongKm > total - skipEndsKm) continue;
    near.push({ ...t, alongKm: Math.round(pos.alongKm), offKm: Math.round(pos.offKm * 10) / 10 });
  }
  const bins = new Map();
  for (const t of near) {
    const b = Math.floor(t.alongKm / binKm);
    if (!bins.has(b)) bins.set(b, []);
    bins.get(b).push(t);
  }
  const picked = [];
  for (const list of bins.values()) {
    list.sort((a, b) => (TYPE_ORDER[a.type] ?? 1) - (TYPE_ORDER[b.type] ?? 1) || a.offKm - b.offKm);
    picked.push(...list.slice(0, perBin));
  }
  return picked.sort((a, b) => a.alongKm - b.alongKm);
}

// Longest stretch of the route (km) with no Norwegian town within `nearKm` – typically where the
// fastest route leaves Norway (e.g. through Sweden). Returns { km, midKm } or null.
const GRID = new Map(); // 0.5° cells -> towns
for (const t of TOWNS) {
  const k = `${Math.floor(t.lat * 2)},${Math.floor(t.lon * 2)}`;
  if (!GRID.has(k)) GRID.set(k, []);
  GRID.get(k).push(t);
}
function townNear(lon, lat, nearKm) {
  const cy = Math.floor(lat * 2);
  const cx = Math.floor(lon * 2);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      for (const t of GRID.get(`${cy + dy},${cx + dx}`) ?? []) if (distanceKm([lon, lat], [t.lon, t.lat]) <= nearKm) return true;
    }
  }
  return false;
}
function largestGap(line, { stepKm = 5, nearKm = 20 } = {}) {
  const cum = cumulative(line);
  const total = cum.at(-1);
  let best = null;
  let runStart = null;
  for (let km = 0; km <= total + stepKm; km += stepKm) {
    const k = Math.min(km, total);
    const [lon, lat] = pointAt(line, k, cum);
    const covered = km > total || townNear(lon, lat, nearKm);
    if (!covered && runStart === null) runStart = k;
    if (covered && runStart !== null) {
      const len = k - runStart;
      if (!best || len > best.km) best = { km: len, midKm: runStart + len / 2 };
      runStart = null;
    }
  }
  return best;
}

// Nearest Norwegian city to a point (used as a via point to keep the route in Norway).
function nearestCity([lon, lat], exclude = []) {
  let best = null;
  for (const t of TOWNS) {
    if (t.type !== 'city' || exclude.some((e) => e.name === t.name && e.lat === t.lat)) continue;
    const d = distanceKm([lon, lat], [t.lon, t.lat]);
    if (!best || d < best.d) best = { d, town: t };
  }
  return best;
}

module.exports = { search, townsAlongRoute, largestGap, nearestCity, TOWNS };
