import { DEFAULT_BBOX } from '@ridegrid/engine';
import { CITIES, DEFAULT_CITY_ID, getCity, isPointOnLand } from './cities.js';
import { DRIVER_STATES, REQUEST_STATES, TripSimulation } from './simulation.js';

export { CITIES, DEFAULT_CITY_ID, DRIVER_STATES, REQUEST_STATES, TripSimulation, getCity, isPointOnLand };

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
 * Pick a weighted random hotspot from a city config.
 */
function pickHotspot(hotspots, rushHour, rand) {
  let total = 0;
  for (const h of hotspots) {
    total += rushHour ? (h.rushWeight ?? h.weight) : h.weight;
  }
  let r = rand() * total;
  for (const h of hotspots) {
    r -= rushHour ? (h.rushWeight ?? h.weight) : h.weight;
    if (r <= 0) return h;
  }
  return hotspots[0];
}

/**
 * Sample a land-masked (lat, lng) inside `city.bbox` using uniform or
 * weighted Gaussian hotspot clustering (sigma ~400m).
 */
export function sampleCityPoint({
  city = getCity(DEFAULT_CITY_ID),
  layout = 'uniform',
  rushHour = false,
  rand = Math.random,
} = {}) {
  const bbox = city.bbox ?? DEFAULT_BBOX;
  const latSpan = bbox.maxLat - bbox.minLat;
  const lngSpan = bbox.maxLng - bbox.minLng;

  // ~400 m Gaussian spread in degrees (~0.0036 deg lat, ~0.0047 deg lng at 40.7N)
  const stdLat = 0.0036;
  const stdLng = 0.0047;

  for (let attempt = 0; attempt < 40; attempt += 1) {
    let lat;
    let lng;
    if (layout === 'clustered' && city.hotspots?.length && rand() < 0.9) {
      const center = pickHotspot(city.hotspots, rushHour, rand);
      lat = clamp(center.lat + randNormal(rand) * stdLat, bbox.minLat, bbox.maxLat);
      lng = clamp(center.lng + randNormal(rand) * stdLng, bbox.minLng, bbox.maxLng);
    } else {
      lat = bbox.minLat + rand() * latSpan;
      lng = bbox.minLng + rand() * lngSpan;
    }

    if (isPointOnLand(lat, lng, city)) {
      return { lat, lng };
    }
  }

  // Fallback to a hotspot center guaranteed to be on land
  const fallback = city.hotspots?.[0] ?? {
    lat: (bbox.minLat + bbox.maxLat) / 2,
    lng: (bbox.minLng + bbox.maxLng) / 2,
  };
  return { lat: fallback.lat, lng: fallback.lng };
}

/**
 * Generate synthetic drivers with uniform (land-masked) or weighted hotspot layout.
 *
 * @param {object} [options]
 * @param {number} [options.count=1000]
 * @param {'uniform'|'clustered'} [options.layout='uniform']
 * @param {string} [options.cityId='nyc']
 * @param {{ minLat: number, maxLat: number, minLng: number, maxLng: number }} [options.bbox]
 * @param {boolean} [options.rushHour=false]
 * @param {number} [options.seed=42]
 */
export function generateDrivers(options = {}) {
  const {
    count = 1000,
    layout = 'uniform',
    cityId = DEFAULT_CITY_ID,
    bbox,
    rushHour = false,
    seed = 42,
  } = options;

  if (layout !== 'uniform' && layout !== 'clustered') {
    throw new Error(`Unsupported layout: ${layout}`);
  }

  const baseCity = getCity(cityId);
  const city = bbox ? { ...baseCity, bbox, landPolygons: null } : baseCity;
  const rand = createRng(seed);

  const drivers = [];
  for (let i = 0; i < count; i += 1) {
    const { lat, lng } = sampleCityPoint({ city, layout, rushHour, rand });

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
 * Generate deterministic random rider query points inside city/bbox.
 */
export function generateQueries(options = {}) {
  const {
    count = 200,
    cityId = DEFAULT_CITY_ID,
    bbox,
    layout = 'uniform',
    rushHour = false,
    seed = 999,
  } = options;

  const baseCity = getCity(cityId);
  const city = bbox ? { ...baseCity, bbox, landPolygons: null } : baseCity;
  const rand = createRng(seed);

  const queries = [];
  for (let i = 0; i < count; i += 1) {
    queries.push(sampleCityPoint({ city, layout, rushHour, rand }));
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
