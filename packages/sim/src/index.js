import { DEFAULT_BBOX } from '@ridegrid/engine';

const VEHICLE_TYPES = ['bike', 'auto', 'cab'];

/**
 * Deterministic Mulberry32 PRNG.
 * @param {number} [seed=42]
 * @returns {() => number}
 */
export function createRng(seed = 42) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Clamp value into [min, max].
 */
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Box-Muller normal sample with mean 0 and stddev 1.
 */
function randNormal(rand) {
  const u1 = Math.max(1e-12, rand());
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Generate synthetic drivers with uniform or 3-hotspot clustered layout.
 *
 * @param {object} [options]
 * @param {number} [options.count=1000]
 * @param {'uniform'|'clustered'} [options.layout='uniform']
 * @param {{ minLat: number, maxLat: number, minLng: number, maxLng: number }} [options.bbox]
 * @param {number} [options.seed=42]
 */
export function generateDrivers(options = {}) {
  const {
    count = 1000,
    layout = 'uniform',
    bbox = DEFAULT_BBOX,
    seed = 42,
  } = options;

  if (layout !== 'uniform' && layout !== 'clustered') {
    throw new Error(`Unsupported layout: ${layout}`);
  }

  const rand = createRng(seed);
  const latSpan = bbox.maxLat - bbox.minLat;
  const lngSpan = bbox.maxLng - bbox.minLng;

  // 3 hotspot centers placed proportionally inside bbox (e.g. HITEC, Banjara, Begumpet).
  const hotspots = [
    { lat: bbox.minLat + latSpan * 0.56, lng: bbox.minLng + lngSpan * 0.26 },
    { lat: bbox.minLat + latSpan * 0.44, lng: bbox.minLng + lngSpan * 0.48 },
    { lat: bbox.minLat + latSpan * 0.62, lng: bbox.minLng + lngSpan * 0.72 },
  ];
  const stdLat = latSpan * 0.032; // ~0.85 km spread around each hotspot
  const stdLng = lngSpan * 0.032;

  const drivers = [];
  for (let i = 0; i < count; i += 1) {
    let lat;
    let lng;

    if (layout === 'clustered' && rand() < 0.9) {
      const center = hotspots[i % hotspots.length];
      lat = clamp(center.lat + randNormal(rand) * stdLat, bbox.minLat, bbox.maxLat);
      lng = clamp(center.lng + randNormal(rand) * stdLng, bbox.minLng, bbox.maxLng);
    } else {
      lat = bbox.minLat + rand() * latSpan;
      lng = bbox.minLng + rand() * lngSpan;
    }

    const rType = rand();
    const type = rType < 0.45 ? VEHICLE_TYPES[0] : rType < 0.75 ? VEHICLE_TYPES[1] : VEHICLE_TYPES[2];
    const available = rand() < 0.85;
    const rating = Math.round((3.6 + rand() * 1.4) * 100) / 100;
    const idleSeconds = Math.floor(rand() * 600);

    drivers.push({
      id: `drv-${i}`,
      lat,
      lng,
      attrs: { type, available, rating, idleSeconds },
    });
  }

  return drivers;
}

/**
 * Generate deterministic random rider query points inside bbox.
 */
export function generateQueries(options = {}) {
  const { count = 200, bbox = DEFAULT_BBOX, seed = 999 } = options;
  const rand = createRng(seed);
  const latSpan = bbox.maxLat - bbox.minLat;
  const lngSpan = bbox.maxLng - bbox.minLng;

  const queries = [];
  for (let i = 0; i < count; i += 1) {
    queries.push({
      lat: bbox.minLat + rand() * latSpan,
      lng: bbox.minLng + rand() * lngSpan,
    });
  }
  return queries;
}

/**
 * Advance a subset (or all) of drivers by small random GPS steps inside bbox.
 * Returns the updated { id, lat, lng } records so indexes and WebSocket clients
 * can apply O(1) incremental moves.
 */
export function stepDrivers(drivers, options = {}) {
  const {
    bbox = DEFAULT_BBOX,
    maxStepDeg = 0.00045, // ~50 metres per tick
    fraction = 1,
    rand = Math.random,
  } = options;

  const updates = [];
  for (let i = 0; i < drivers.length; i += 1) {
    if (fraction < 1 && rand() > fraction) continue;
    const d = drivers[i];
    const dLat = (rand() * 2 - 1) * maxStepDeg;
    const dLng = (rand() * 2 - 1) * maxStepDeg;
    d.lat = clamp(d.lat + dLat, bbox.minLat, bbox.maxLat);
    d.lng = clamp(d.lng + dLng, bbox.minLng, bbox.maxLng);
    updates.push({ id: d.id, lat: d.lat, lng: d.lng });
  }
  return updates;
}
