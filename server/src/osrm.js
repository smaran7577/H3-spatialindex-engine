const DEFAULT_OSRM_URL = 'https://router.project-osrm.org';

/**
 * Fetch a driving route polyline between `pickup` and `dropoff` using the
 * RouteCache first, then OSRM (with a short timeout), falling back to a straight line.
 *
 * @param {object} params
 * @param {{ lat: number, lng: number }} params.pickup
 * @param {{ lat: number, lng: number }} params.dropoff
 * @param {import('./redis.js').RouteCache} [params.routeCache]
 * @param {string} [params.baseUrl]
 * @param {number} [params.timeoutMs=3000]
 */
export async function getRoutePolyline({
  pickup,
  dropoff,
  routeCache,
  baseUrl = process.env.OSRM_BASE_URL || DEFAULT_OSRM_URL,
  timeoutMs = 3000,
}) {
  if (routeCache) {
    const cached = await routeCache.get(pickup, dropoff);
    if (cached) {
      return { polyline: cached, source: 'cache' };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url =
      `${baseUrl}/route/v1/driving/` +
      `${pickup.lng},${pickup.lat};${dropoff.lng},${dropoff.lat}` +
      `?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
    const data = await res.json();
    const coords = data?.routes?.[0]?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) {
      throw new Error('OSRM returned empty geometry');
    }

    const polyline = coords.map(([lng, lat]) => ({ lat, lng }));
    if (routeCache) {
      await routeCache.set(pickup, dropoff, polyline);
    }
    return { polyline, source: 'osrm' };
  } catch {
    return {
      polyline: [
        { lat: pickup.lat, lng: pickup.lng },
        { lat: dropoff.lat, lng: dropoff.lng },
      ],
      source: 'straight_line',
    };
  } finally {
    clearTimeout(timer);
  }
}
