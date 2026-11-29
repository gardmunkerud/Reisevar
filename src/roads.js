// Road closures in Norway from Statens vegvesen (the Norwegian Public Roads Administration).
// Source: DATEX II traffic messages ("vegmeldinger"), published openly as GeoJSON through Vegvesen's WFS service
// (layer SituationSimple_v2), licence NLOD – the source must be credited. No login is needed for this layer.
//
// Each message is sorted into one of three kinds:
//   closed  – the road is closed for cars all day: winter closures (Trollstigen, Gamle Strynefjellsvegen …),
//             closures in bad weather (Valdresflye, Sognefjellet …) and closures for roadworks or damage.
//             The planner routes around these when they apply on the day the road would be driven.
//   partial – closed only at certain hours (night closures, roadworks between given times), short stops,
//             or driving in convoy (kolonnekjøring). These are shown as warnings on that day.
//   (other messages are ignored)
const { getJson } = require('./http');
const { distanceKm, cumulative, locateOnLine } = require('./geo');

const WFS = 'https://ogckart-sn1.atlas.vegvesen.no/datex_3_1/ows';
const FILTER = "ROAD_OR_CARRIAGEWAY_OR_LANE_MANAGEMENT_TYPE IN ('roadClosed','closedPermanentlyForTheWinter','overnightClosures','intermittentShortTermClosures') "
  + "OR SITUATION_TYPE IN ('GeneralNetworkManagement','PoorEnvironmentConditions','WeatherRelatedRoadConditions','EnvironmentalObstruction','InfrastructureDamageObstruction')";
const URL_ALL = `${WFS}?service=WFS&version=1.3.0&request=GetFeature&typeName=datex_3_1%3ASituationSimple_v2&outputFormat=application%2Fjson&srsname=EPSG:4326&cql_filter=${encodeURIComponent(FILTER)}`;

// Roughly mainland Norway; routes that never enter it skip the lookup.
const NORWAY = { latMin: 57.8, latMax: 71.3, lonMin: 4.4, lonMax: 31.3 };

// Restrictions that only apply to some vehicles (height, width, weight, length), not to an ordinary car.
const VEHICLE_ONLY = /gjelder (?:for|kun for) (?:kjøretøy|bredde|høyde|lengde|vogntog|tunge)|høyere enn|bredere enn|tyngre enn|lengre enn|for tunge kjøretøy|for store kjøretøy/i;
const TIME_WINDOWS = /gyldig mellom \d{1,2}:\d{2} og \d{1,2}:\d{2}/i;
const CONVOY = /kolonne|ledebil/i;

// Slip roads (on/off ramps) lie next to the main road and would be mistaken for it; they are left out.
const RAMP = /\((?:på|av)kjøringsveg\)|rampe/i;
// "i retning mot …": only one direction is affected – a warning, not a detour.
const ONE_WAY = /i retning mot/i;

function classify(p) {
  const text = String(p.DESCRIPTION ?? '');
  const where = String(p.LOCATION_DESCRIPTION ?? '');
  const mgmt = p.ROAD_OR_CARRIAGEWAY_OR_LANE_MANAGEMENT_TYPE;
  const closedType = mgmt === 'roadClosed' || mgmt === 'closedPermanentlyForTheWinter';
  if (VEHICLE_ONLY.test(text) || RAMP.test(where)) return null;
  if (CONVOY.test(text)) return 'partial';
  if (closedType && !TIME_WINDOWS.test(text) && !ONE_WAY.test(where)) return 'closed';
  if (closedType || mgmt === 'overnightClosures' || mgmt === 'intermittentShortTermClosures') return 'partial';
  return null;
}

// "Fv. 63 Trollstigen i Rauma/Fjord, Møre og Romsdal" -> "Fv. 63 Trollstigen"; the first sentence of the description.
const shortPlace = (s) => String(s ?? '').split(',')[0].replace(/ i [^,]*$/, '').trim();
const firstSentences = (s) => String(s ?? '').split('|').map((x) => x.trim()).filter(Boolean).slice(0, 2).join(' ');

function linesOf(geom) {
  if (!geom) return [];
  if (geom.type === 'Point') return [[geom.coordinates]];
  if (geom.type === 'LineString') return [geom.coordinates];
  if (geom.type === 'MultiLineString') return geom.coordinates;
  return [];
}

// All relevant messages as plain objects (cached for 5 minutes; Vegvesen updates continuously).
async function messages() {
  const data = await getJson(URL_ALL, { service: 'vegvesen', defaultTtl: 5 * 60e3, timeout: 20000 });
  const out = [];
  for (const f of data.features ?? []) {
    const p = f.properties ?? {};
    const kind = classify(p);
    const lines = linesOf(f.geometry).filter((l) => l.length);
    if (!kind || !lines.length) continue;
    out.push({
      id: p.SITUATION_ID ?? p.RECORD_ID ?? null, kind, road: p.ROAD_NUMBER ?? '',
      place: shortPlace(p.LOCATION_DESCRIPTION), location: p.LOCATION_DESCRIPTION ?? '', text: firstSentences(p.DESCRIPTION), fullText: String(p.DESCRIPTION ?? ''),
      start: p.START_TIME ? Date.parse(p.START_TIME) : null, end: p.END_TIME ? Date.parse(p.END_TIME) : null,
      lines, point: lines[0].length === 1,
    });
  }
  // The same situation often comes as several records (e.g. "roadworks" and "road closed"): keep the strongest.
  const byKey = new Map();
  for (const m of out) {
    const k = `${m.id}|${m.place}`;
    const prev = byKey.get(k);
    if (!prev || (prev.kind !== 'closed' && m.kind === 'closed')) byKey.set(k, m);
  }
  return [...byKey.values()];
}

// Does the message apply during the daytime (08–20 Norwegian time) of a date – when people drive?
// Time windows in the text are read too: "gyldig mellom 22:00 og 06:00 …" (night work) does not affect a day's
// drive, "gyldig mellom 03.12.2026 07:00 og 03.12.2026 19:00" only that day.
const WINDOW = /gyldig mellom (?:(\d{2})\.(\d{2})\.(\d{4}) )?(\d{1,2}):(\d{2}) og (?:(\d{2})\.(\d{2})\.(\d{4}) )?(\d{1,2}):(\d{2})/gi;
function activeOn(m, date) {
  const from = Date.parse(`${date}T08:00:00+01:00`);
  const to = Date.parse(`${date}T20:00:00+01:00`);
  if (!((m.start === null || m.start <= to) && (m.end === null || m.end >= from))) return false;
  const windows = [...String(m.fullText ?? '').matchAll(WINDOW)];
  if (!windows.length) return true;
  return windows.some((w) => {
    const [h1, h2] = [Number(w[4]) + Number(w[5]) / 60, Number(w[9]) + Number(w[10]) / 60];
    if (w[1] && w[6]) {
      // A window with dates: does it overlap this day's 08–20?
      const a = Date.parse(`${w[3]}-${w[2]}-${w[1]}T${w[4].padStart(2, '0')}:${w[5]}:00+01:00`);
      let b = Date.parse(`${w[8]}-${w[7]}-${w[6]}T${w[9].padStart(2, '0')}:${w[10]}:00+01:00`);
      if (b <= a) b += 864e5;
      return a <= to && b >= from;
    }
    // A daily window: daytime if it overlaps 08–20 (a window past midnight, e.g. 20–06, is night).
    return h1 < h2 ? h1 < 20 && h2 > 8 : h1 < 20 || h2 > 8;
  });
}

// Grid of route segments (0.02° cells) for fast "how far is this point from the route" checks.
function routeIndex(line) {
  const grid = new Map();
  const key = (lon, lat) => `${Math.floor(lat / 0.02)},${Math.floor(lon / 0.02)}`;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const keys = new Set([key(a[0], a[1]), key(b[0], b[1]), key((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)]);
    for (const k of keys) { if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }
  }
  return (lon, lat) => {
    const cy = Math.floor(lat / 0.02);
    const cx = Math.floor(lon / 0.02);
    let best = Infinity;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const i of grid.get(`${cy + dy},${cx + dx}`) ?? []) {
          const d = segDistKm([lon, lat], line[i - 1], line[i]);
          if (d < best) best = d;
        }
      }
    }
    return best;
  };
}
function segDistKm(p, a, b) {
  const kx = 111.32 * Math.cos((p[1] * Math.PI) / 180);
  const ky = 110.57;
  const ax = (a[0] - p[0]) * kx; const ay = (a[1] - p[1]) * ky;
  const bx = (b[0] - p[0]) * kx; const by = (b[1] - p[1]) * ky;
  const dx = bx - ax; const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

// Points along a message's geometry about every 100 m.
function samples(lines) {
  const out = [];
  for (const l of lines) {
    let acc = Infinity;
    for (let i = 0; i < l.length; i++) {
      if (i > 0) acc += distanceKm(l[i - 1], l[i]);
      if (acc >= 0.1 || i === l.length - 1) { out.push(l[i]); acc = 0; }
    }
  }
  return out;
}

const touchesNorway = (line) => line.some(([lon, lat]) => lat > NORWAY.latMin && lat < NORWAY.latMax && lon > NORWAY.lonMin && lon < NORWAY.lonMax);

// Messages that lie on the route (not just a road crossing it), with their position along the route.
// A line message counts when at least 300 m of it (or 40 % of a shorter one) runs along the route;
// a point message (e.g. a tunnel) when it is within 60 m.
async function onRoute(line) {
  if (!touchesNorway(line)) return [];
  const all = await messages();
  let [minLon, minLat, maxLon, maxLat] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lon, lat] of line) { minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon); minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat); }
  const dist = routeIndex(line);
  const cum = cumulative(line);
  const found = [];
  for (const m of all) {
    const pts = samples(m.lines).filter(([lon, lat]) => lon > minLon - 0.01 && lon < maxLon + 0.01 && lat > minLat - 0.01 && lat < maxLat + 0.01);
    if (!pts.length) continue;
    const near = pts.filter(([lon, lat]) => dist(lon, lat) <= (m.point ? 0.06 : 0.03));
    // Most of the message's road must run along the route – a road that only crosses or touches it does not count.
    const hit = m.point ? near.length > 0 : near.length >= 2 && (near.length >= 8 || near.length / pts.length >= 0.5);
    if (!hit) continue;
    const mid = near[Math.floor(near.length / 2)];
    found.push({ ...m, lines: undefined, at: mid, alongKm: Math.round(locateOnLine(mid, line, cum).alongKm) });
  }
  return found.sort((a, b) => a.alongKm - b.alongKm);
}

module.exports = { onRoute, activeOn, classify, messages, touchesNorway, URL_ALL };
