import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BruteForce, RedisGeoEngine } from '../src/index.js';

const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
let client = null;
let redisReady = false;

async function probeRedis() {
  const probe = new Redis(redisUrl, {
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
    lazyConnect: true,
    retryStrategy: () => null,
  });
  probe.on('error', () => {});
  try {
    await probe.connect();
    await probe.ping();
    return probe;
  } catch {
    probe.disconnect();
    return null;
  }
}

beforeAll(async () => {
  client = await probeRedis();
  redisReady = Boolean(client);
});

afterAll(async () => {
  if (client) {
    await client.del('ridegrid:test:geo');
    await client.quit();
  }
});

describe('RedisGeoEngine (Step 3)', () => {
  it('throws if constructed without a redis client', () => {
    expect(() => new RedisGeoEngine()).toThrow(/requires a connected ioredis client/);
  });

  it('fuzzes RedisGeoEngine against BruteForce when Redis is reachable', async (ctx) => {
    if (!redisReady) {
      ctx.skip();
      return;
    }

    const geo = new RedisGeoEngine({
      redis: client,
      key: 'ridegrid:test:geo',
      initialRadiusM: 400,
    });
    const bf = new BruteForce({ metric: 'greatCircle' });
    await geo.clear();

    const drivers = [];
    for (let i = 0; i < 60; i += 1) {
      const lat = 40.70 + (i % 10) * 0.008;
      const lng = -74.01 + Math.floor(i / 10) * 0.01;
      drivers.push({ id: `r-${i}`, lat, lng, attrs: { available: i % 5 !== 0 } });
      bf.insert(`r-${i}`, lat, lng, { available: i % 5 !== 0 });
    }
    await geo.insertBatch(drivers);

    for (let q = 0; q < 15; q += 1) {
      const qLat = 40.71 + q * 0.004;
      const qLng = -74.00 + q * 0.003;
      const k = 3 + (q % 4);
      const filter = q % 2 === 0 ? (a) => a.available : undefined;

      const geoRes = await geo.knn(qLat, qLng, k, filter);
      const bfRes = bf.knn(qLat, qLng, k, filter);

      expect(geoRes.results.length).toBe(bfRes.results.length);
      expect(geoRes.results.map((r) => r.id)).toEqual(bfRes.results.map((r) => r.id));
    }
  });
});
