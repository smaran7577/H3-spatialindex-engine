/**
 * Geographic and planar distance utilities for RideGrid.
 * Pure math helpers with zero external dependencies or I/O.
 */

/** Mean Earth radius in metres (IUGG authalic sphere, matches h3-js greatCircleDistance). */
export const EARTH_RADIUS_M = 6371007.180918475;

/** Approximate kilometres per degree of latitude. */
const KM_PER_DEG_LAT = 110.57;

/** Approximate kilometres per degree of longitude at the equator. */
const KM_PER_DEG_LNG = 111.32;

/**
 * Default city bounding box (Hyderabad metro region).
 * @type {{ minLat: number, maxLat: number, minLng: number, maxLng: number }}
 */
export const DEFAULT_BBOX = Object.freeze({
  minLat: 17.30,
  maxLat: 17.55,
  minLng: 78.30,
  maxLng: 78.60,
});

/**
 * Convert degrees to radians.
 * @param {number} deg
 * @returns {number}
 */
export function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Euclidean distance between two 2D points (in whatever units x, y are given).
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @returns {number}
 */
export function euclideanDistance(x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  return Math.hypot(dx, dy);
}

/**
 * Great-circle (haversine) distance between two WGS84 coordinates in metres.
 * Using the haversine formula avoids floating-point cancellation for short
 * city-scale distances (unlike the spherical law of cosines).
 *
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number} Distance in metres
 */
export function greatCircleDistance(lat1, lng1, lat2, lng2) {
  const phi1 = toRadians(lat1);
  const phi2 = toRadians(lat2);
  const dPhi = toRadians(lat2 - lat1);
  const dLambda = toRadians(lng2 - lng1);

  const sinHalfPhi = Math.sin(dPhi / 2);
  const sinHalfLambda = Math.sin(dLambda / 2);

  const a =
    sinHalfPhi * sinHalfPhi +
    Math.cos(phi1) * Math.cos(phi2) * sinHalfLambda * sinHalfLambda;

  // Clamp `a` to <= 1 to guard against tiny floating-point overshoot at antipodes.
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_M * c;
}

/**
 * Create a local tangent-plane projector anchored at (bbox.minLat, bbox.minLng).
 * Converts (lat, lng) into local (x, y) coordinates in kilometres so that
 * points inside `bbox` have non-negative (x, y) starting at (0, 0).
 *
 * @param {{ minLat: number, maxLat: number, minLng: number, maxLng: number }} [bbox]
 */
export function createProjector(bbox = DEFAULT_BBOX) {
  const lat0 = bbox.minLat;
  const lng0 = bbox.minLng;
  const kmPerDegLng = KM_PER_DEG_LNG * Math.cos(toRadians(lat0));

  /**
   * Project (lat, lng) -> { x, y } in kilometres relative to (lat0, lng0).
   * @param {number} lat
   * @param {number} lng
   * @returns {{ x: number, y: number }}
   */
  function project(lat, lng) {
    return {
      x: (lng - lng0) * kmPerDegLng,
      y: (lat - lat0) * KM_PER_DEG_LAT,
    };
  }

  /**
   * Inverse projection: convert local { x, y } in kilometres back to { lat, lng }.
   * Useful for rendering square grid cells back onto a Leaflet map.
   * @param {number} x
   * @param {number} y
   * @returns {{ lat: number, lng: number }}
   */
  function unproject(x, y) {
    return {
      lat: lat0 + y / KM_PER_DEG_LAT,
      lng: lng0 + x / kmPerDegLng,
    };
  }

  const widthKm = (bbox.maxLng - bbox.minLng) * kmPerDegLng;
  const heightKm = (bbox.maxLat - bbox.minLat) * KM_PER_DEG_LAT;

  return {
    bbox,
    widthKm,
    heightKm,
    areaKm2: widthKm * heightKm,
    project,
    unproject,
  };
}
