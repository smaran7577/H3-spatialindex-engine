import Redis from 'ioredis';

const SNAPSHOT_KEY = 'ridegrid:sim:snapshot';
const ROUTE_TTL_SEC = 86400; // 24 hours
const SNAPSHOT_TTL_SEC = 3600; // 1 hour

export const REDIS_CHANNELS = Object.freeze({
  DRIVER_UPDATES: 'ridegrid:driver_updates',
  EVENTS: 'ridegrid:events',
  METRICS: 'ridegrid:metrics',
});

/**
 * Create an optional ioredis client from REDIS_URL.
 * Logs connection errors once and returns null if REDIS_URL is unset or unreachable.
 */
export async function createRedisClient(url = process.env.REDIS_URL) {
  if (!url) return null;

  let logged = false;
  const client = new Redis(url, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
    retryStrategy: () => null,
  });

  client.on('error', (err) => {
    if (!logged) {
      logged = true;
      console.warn(`[Redis] Unavailable (${err.message}); falling back to in-memory mode.`);
    }
  });

  try {
    await client.connect();
    await client.ping();
    return client;
  } catch (err) {
    if (!logged) {
      console.warn(`[Redis] Connection failed (${err.message}); falling back to in-memory mode.`);
    }
    client.disconnect();
    return null;
  }
}

/**
 * OSRM route polyline cache backed by Redis (24h TTL) with an in-memory LRU fallback.
 */
export class RouteCache {
  constructor(redisClient = null, maxMemoryEntries = 500) {
    this.redis = redisClient;
    this.maxMemoryEntries = maxMemoryEntries;
    /** @type {Map<string, Array<{ lat: number, lng: number }>>} */
    this.memory = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  static makeKey(pickup, dropoff) {
    return (
      `route:${pickup.lat.toFixed(4)},${pickup.lng.toFixed(4)}` +
      `->${dropoff.lat.toFixed(4)},${dropoff.lng.toFixed(4)}`
    );
  }

  get hitRate() {
    const total = this.hits + this.misses;
    return total > 0 ? Number((this.hits / total).toFixed(3)) : 0;
  }

  async get(pickup, dropoff) {
    const key = RouteCache.makeKey(pickup, dropoff);

    if (this.memory.has(key)) {
      const val = this.memory.get(key);
      // Refresh LRU recency
      this.memory.delete(key);
      this.memory.set(key, val);
      this.hits += 1;
      return val;
    }

    if (this.redis) {
      try {
        const raw = await this.redis.get(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          this._setMemory(key, parsed);
          this.hits += 1;
          return parsed;
        }
      } catch {
        // Fall through to miss
      }
    }

    this.misses += 1;
    return null;
  }

  _setMemory(key, polyline) {
    if (this.memory.has(key)) this.memory.delete(key);
    this.memory.set(key, polyline);
    if (this.memory.size > this.maxMemoryEntries) {
      const oldestKey = this.memory.keys().next().value;
      this.memory.delete(oldestKey);
    }
  }

  async set(pickup, dropoff, polyline) {
    const key = RouteCache.makeKey(pickup, dropoff);
    this._setMemory(key, polyline);

    if (this.redis) {
      try {
        await this.redis.set(key, JSON.stringify(polyline), 'EX', ROUTE_TTL_SEC);
      } catch {
        // Non-fatal: in-memory cache still holds it
      }
    }
  }
}

/**
 * Persist simulation snapshot (drivers, open requests, recent trips) using a Redis pipeline.
 */
export async function saveSimulationSnapshot(redisClient, snapshot) {
  if (!redisClient || !snapshot) return false;
  try {
    const pipe = redisClient.pipeline();
    pipe.hset(SNAPSHOT_KEY, {
      meta: JSON.stringify({
        cityId: snapshot.cityId,
        layout: snapshot.layout,
        rushHour: snapshot.rushHour,
        engineName: snapshot.engineName,
        k: snapshot.k,
        speed: snapshot.speed,
        requestsPerMin: snapshot.requestsPerMin,
        simTimeSec: snapshot.simTimeSec,
        reqSeq: snapshot.reqSeq,
        metrics: snapshot.metrics,
      }),
      drivers: JSON.stringify(snapshot.drivers),
      requests: JSON.stringify(snapshot.requests),
      recentTrips: JSON.stringify(snapshot.recentTrips),
    });
    pipe.expire(SNAPSHOT_KEY, SNAPSHOT_TTL_SEC);
    await pipe.exec();
    return true;
  } catch {
    return false;
  }
}

/**
 * Load simulation snapshot from Redis if present.
 */
export async function loadSimulationSnapshot(redisClient) {
  if (!redisClient) return null;
  try {
    const raw = await redisClient.hgetall(SNAPSHOT_KEY);
    if (!raw || !raw.meta || !raw.drivers) return null;
    const meta = JSON.parse(raw.meta);
    return {
      ...meta,
      drivers: JSON.parse(raw.drivers),
      requests: raw.requests ? JSON.parse(raw.requests) : [],
      recentTrips: raw.recentTrips ? JSON.parse(raw.recentTrips) : [],
    };
  } catch {
    return null;
  }
}

/**
 * Pub/sub fan-out hub: publishes driver_updates, events, and metrics through Redis
 * channels when available so multiple server instances stay synchronized, or delivers
 * directly in-process when Redis is absent.
 */
export async function createPubSubHub(redisClient, onDeliver) {
  if (!redisClient) {
    return {
      publish: (channel, payload) => onDeliver(channel, payload),
      close: async () => {},
    };
  }

  const sub = redisClient.duplicate();
  sub.on('error', () => {});
  await sub.subscribe(
    REDIS_CHANNELS.DRIVER_UPDATES,
    REDIS_CHANNELS.EVENTS,
    REDIS_CHANNELS.METRICS
  );
  sub.on('message', (channel, raw) => {
    try {
      onDeliver(channel, JSON.parse(raw));
    } catch {
      // ignore malformed messages
    }
  });

  return {
    publish: async (channel, payload) => {
      try {
        await redisClient.publish(channel, JSON.stringify(payload));
      } catch {
        onDeliver(channel, payload);
      }
    },
    close: async () => {
      try {
        await sub.quit();
      } catch {
        sub.disconnect();
      }
    },
  };
}
