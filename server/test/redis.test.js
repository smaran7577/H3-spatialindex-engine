import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  REDIS_CHANNELS,
  RouteCache,
  createPubSubHub,
  createRedisClient,
  loadSimulationSnapshot,
  saveSimulationSnapshot,
} from '../src/redis.js';

let redisClient = null;

beforeAll(async () => {
  redisClient = await createRedisClient(process.env.REDIS_URL || 'redis://127.0.0.1:6379');
});

afterAll(async () => {
  if (redisClient) {
    await redisClient.quit();
  }
});

describe('Redis layer & in-memory fallbacks (Step 3)', () => {
  it('returns null gracefully when REDIS_URL is unset or unreachable', async () => {
    expect(await createRedisClient('')).toBeNull();
    expect(await createRedisClient('redis://127.0.0.1:63999')).toBeNull();
  });

  it('tracks RouteCache hits, misses, and LRU eviction in memory', async () => {
    const cache = new RouteCache(null, 2);
    const p1 = { lat: 40.758, lng: -73.9855 };
    const d1 = { lat: 40.7075, lng: -74.0113 };
    const p2 = { lat: 40.7736, lng: -73.9566 };
    const p3 = { lat: 40.6928, lng: -73.9903 };

    expect(await cache.get(p1, d1)).toBeNull();
    expect(cache.misses).toBe(1);

    await cache.set(p1, d1, [p1, d1]);
    expect(await cache.get(p1, d1)).toEqual([p1, d1]);
    expect(cache.hits).toBe(1);
    expect(cache.hitRate).toBe(0.5);

    // Fill beyond maxMemoryEntries=2 to verify LRU eviction
    await cache.set(p2, d1, [p2, d1]);
    await cache.set(p3, d1, [p3, d1]);
    expect(await cache.get(p1, d1)).toBeNull();
  });

  it('delivers pub/sub messages in-process when Redis is absent', async () => {
    const received = [];
    const hub = await createPubSubHub(null, (channel, payload) => {
      received.push({ channel, payload });
    });

    await hub.publish(REDIS_CHANNELS.METRICS, { matches: 5 });
    expect(received).toEqual([{ channel: REDIS_CHANNELS.METRICS, payload: { matches: 5 } }]);
    await hub.close();
  });

  it('persists snapshot, caches routes, and delivers pub/sub via Redis when reachable', async (ctx) => {
    if (!redisClient) {
      ctx.skip();
      return;
    }

    const cache = new RouteCache(redisClient, 10);
    const pickup = { lat: 40.7581, lng: -73.9855 };
    const dropoff = { lat: 40.7075, lng: -74.0113 };
    await cache.set(pickup, dropoff, [pickup, dropoff]);
    cache.memory.clear(); // Force read-through from Redis
    expect(await cache.get(pickup, dropoff)).toEqual([pickup, dropoff]);

    const snap = {
      cityId: 'nyc',
      layout: 'uniform',
      drivers: [{ id: 'd1', lat: 40.73, lng: -73.99, state: 'IDLE', attrs: { available: true } }],
      requests: [],
      recentTrips: [],
      metrics: { matches: 1 },
    };
    expect(await saveSimulationSnapshot(redisClient, snap)).toBe(true);
    const loaded = await loadSimulationSnapshot(redisClient);
    expect(loaded.cityId).toBe('nyc');
    expect(loaded.drivers.length).toBe(1);

    const delivered = [];
    const hub = await createPubSubHub(redisClient, (ch, msg) => delivered.push({ ch, msg }));
    await hub.publish(REDIS_CHANNELS.EVENTS, { type: 'matched', requestId: 'req-1' });
    await new Promise((r) => setTimeout(r, 80));
    expect(delivered.some((d) => d.msg.requestId === 'req-1')).toBe(true);
    await hub.close();
  });
});
