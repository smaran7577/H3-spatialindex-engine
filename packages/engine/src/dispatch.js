import { SquareGrid } from './squareGrid.js';

/**
 * Compute dispatch penalty score (lower is better, in effective metres).
 * Adds penalties for low driver rating (< 5.0) and long idle time.
 *
 * @param {number} distM Physical distance in metres
 * @param {object} attrs Driver attributes { rating, idleSeconds }
 * @param {object} [weights]
 */
export function scoreDispatchCandidate(distM, attrs = {}, weights = {}) {
  const { ratingPenaltyPerStar = 250, idlePenaltyPerMin = 25 } = weights;
  const rating = typeof attrs.rating === 'number' ? attrs.rating : 4.7;
  const idleSeconds = typeof attrs.idleSeconds === 'number' ? attrs.idleSeconds : 0;

  const ratingPenalty = Math.max(0, 5.0 - rating) * ratingPenaltyPerStar;
  const idlePenalty = Math.max(0, idleSeconds / 60) * idlePenaltyPerMin;

  return {
    score: Number((distM + ratingPenalty + idlePenalty).toFixed(2)),
    distM: Number(distM.toFixed(2)),
    ratingPenalty: Number(ratingPenalty.toFixed(2)),
    idlePenalty: Number(idlePenalty.toFixed(2)),
  };
}

/**
 * Rank nearest candidates using dispatch scoring and operational filters
 * (availability, vehicle type, and max radius in metres).
 */
export function dispatchRank({
  engine,
  driverLookup,
  lat,
  lng,
  k = 5,
  type,
  available = true,
  maxRadiusM = 5000,
  oversampleFactor = 4,
  weights,
}) {
  const filter = (attrs) => {
    if (available !== undefined && Boolean(attrs.available) !== Boolean(available)) return false;
    if (type && attrs.type !== type) return false;
    return true;
  };

  const fetchK = Math.max(k * oversampleFactor, k + 15);
  const raw = engine.knn(lat, lng, fetchK, filter);
  const isKm = engine instanceof SquareGrid;

  const scored = [];
  for (const r of raw.results) {
    const distM = isKm ? r.dist * 1000 : r.dist;
    if (maxRadiusM > 0 && distM > maxRadiusM) continue;

    const driver = driverLookup.get(r.id);
    const attrs = driver?.attrs ?? {};
    const breakdown = scoreDispatchCandidate(distM, attrs, weights);
    scored.push({
      id: r.id,
      dist: distM,
      lat: driver?.lat,
      lng: driver?.lng,
      attrs,
      ...breakdown,
    });
  }

  scored.sort(
    (a, b) => a.score - b.score || a.distM - b.distM || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );

  return {
    results: scored.slice(0, k),
    stats: raw.stats,
  };
}
