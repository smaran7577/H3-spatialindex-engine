/**
 * RedisGeoEngine: benchmark/comparison spatial engine backed by Redis GEO
 * sorted sets (GEOADD / GEOSEARCH / ZREM).
 *
 * NOTE: Never used on the live simulation hot path because every query incurs
 * a network round-trip. Used only in benchmarks and the engine comparison selector.
 * Redis uses R = 6372797.56 m and 52-bit geohash quantization (~0.6 m), so
 * distances differ slightly (~0.03%) from H3 greatCircleDistance.
 */
export class RedisGeoEngine {
  /**
   * @param {object} options
   * @param {import('ioredis').default} options.redis Connected ioredis client
   * @param {string} [options.key='ridegrid:drivers:geo'] Redis sorted-set key
   * @param {number} [options.initialRadiusM=500] Starting search radius in metres
   * @param {number} [options.maxRadiusM=200000] Upper bound radius in metres
   */
  constructor(options) {
    const {
      redis,
      key = 'ridegrid:drivers:geo',
      initialRadiusM = 500,
      maxRadiusM = 200000,
    } = options ?? {};

    if (!redis) {
      throw new Error('RedisGeoEngine requires a connected ioredis client');
    }

    this.redis = redis;
    this.key = key;
    this.initialRadiusM = initialRadiusM;
    this.maxRadiusM = maxRadiusM;
    /** @type {Map<string, object>} */
    this.attrsMap = new Map();
  }

  get size() {
    return this.attrsMap.size;
  }

  async clear() {
    this.attrsMap.clear();
    await this.redis.del(this.key);
  }

  async insert(id, lat, lng, attrs = {}) {
    this.attrsMap.set(id, attrs);
    await this.redis.geoadd(this.key, lng, lat, id);
  }

  async insertBatch(drivers) {
    if (!drivers.length) return;
    const pipe = this.redis.pipeline();
    for (const d of drivers) {
      this.attrsMap.set(d.id, d.attrs ?? {});
      pipe.geoadd(this.key, d.lng, d.lat, d.id);
    }
    await pipe.exec();
  }

  async remove(id) {
    const existed = this.attrsMap.delete(id);
    await this.redis.zrem(this.key, id);
    return existed;
  }

  async move(id, lat, lng) {
    if (!this.attrsMap.has(id)) return false;
    await this.redis.geoadd(this.key, lng, lat, id);
    return true;
  }

  setAttrs(id, attrs) {
    const prev = this.attrsMap.get(id);
    if (!prev) return false;
    this.attrsMap.set(id, { ...prev, ...attrs });
    return true;
  }

  /**
   * Find k nearest drivers by doubling search radius until k matching results
   * are found (or maxRadiusM is reached) and verifying kthDist <= radius.
   */
  async knn(lat, lng, k, filter) {
    if (k <= 0 || this.attrsMap.size === 0) {
      return { results: [], stats: { cellsChecked: 0, pointsMeasured: 0, rings: 0 } };
    }

    let radius = this.initialRadiusM;
    let rings = 0;
    let lastMeasured = 0;

    while (true) {
      rings += 1;
      const args = [
        this.key,
        'FROMLONLAT',
        lng,
        lat,
        'BYRADIUS',
        radius,
        'm',
        'ASC',
        'WITHDIST',
      ];
      if (!filter) {
        args.push('COUNT', k);
      }

      const raw = await this.redis.call('GEOSEARCH', ...args);
      lastMeasured = raw.length;

      const filtered = [];
      for (let i = 0; i < raw.length; i += 1) {
        const [id, distStr] = raw[i];
        const attrs = this.attrsMap.get(id) ?? {};
        if (filter && !filter(attrs)) continue;
        filtered.push({ id, dist: Number(distStr) });
        if (filtered.length === k) break;
      }

      if (
        (filtered.length >= k && filtered[k - 1].dist <= radius) ||
        radius >= this.maxRadiusM ||
        raw.length >= this.attrsMap.size
      ) {
        return {
          results: filtered.slice(0, k),
          stats: { cellsChecked: rings, pointsMeasured: lastMeasured, rings },
        };
      }

      radius = Math.min(this.maxRadiusM, radius * 2);
    }
  }
}
