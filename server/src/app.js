import cors from 'cors';
import express from 'express';
import { WebSocketServer } from 'ws';
import { benchmarkRedisGeo, runSizeBenchmarks } from '@ridegrid/bench';
import { RedisGeoEngine } from '@ridegrid/engine';
import { CITIES, TripSimulation, getCity, sampleCityPoint } from '@ridegrid/sim';
import { getRoutePolyline } from './osrm.js';
import {
  REDIS_CHANNELS,
  RouteCache,
  createPubSubHub,
  loadSimulationSnapshot,
  saveSimulationSnapshot,
} from './redis.js';
import { RideGridState } from './state.js';

/**
 * Create the RideGrid Express application, TripSimulation runner,
 * optional Redis integration, and WebSocket broadcaster on `/stream`.
 */
export function createApp(options = {}) {
  const state = options.state ?? new RideGridState();
  if (options.seedFile) {
    state.loadFromJsonFile(options.seedFile);
  }

  const redisClient = options.redisClient ?? null;
  const routeCache = new RouteCache(redisClient);

  const sim = new TripSimulation({
    cityId: state.cityId,
    driverCount: state.drivers.size || 1000,
    layout: state.layout,
    tickMs: 500,
    drivers: state.drivers.size > 0 ? state.listDrivers() : undefined,
  });

  const app = express();
  app.use(cors());
  app.use(express.json());

  /** @type {Set<import('ws').WebSocket>} */
  const wsClients = new Set();
  let simTimer = null;
  let metricsTimer = null;
  let simRunning = false;
  let redisGeo = null;
  let hasRedisSnapshot = false;

  if (redisClient) {
    redisGeo = new RedisGeoEngine({ redis: redisClient });
    loadSimulationSnapshot(redisClient)
      .then((snap) => {
        hasRedisSnapshot = Boolean(snap);
      })
      .catch(() => {});
  }

  function directBroadcast(message) {
    if (wsClients.size === 0) return;
    const payload = JSON.stringify(message);
    for (const client of wsClients) {
      if (client.readyState === 1) {
        client.send(payload);
      }
    }
  }

  let pubsubHub = {
    publish: (channel, payload) => directBroadcast({ channel, ...payload }),
    close: async () => {},
  };

  if (redisClient) {
    createPubSubHub(redisClient, (_channel, payload) => {
      directBroadcast(payload);
    })
      .then((hub) => {
        pubsubHub = hub;
      })
      .catch(() => {});
  }

  function broadcast(event) {
    directBroadcast(event);
  }

  function buildMetricsPayload() {
    return {
      type: 'metrics',
      ...sim.getMetrics(),
      cacheHitRate: routeCache.hitRate,
      cacheHits: routeCache.hits,
      cacheMisses: routeCache.misses,
      redisConnected: Boolean(redisClient),
      simRunning,
      city: sim.cityId,
      engine: sim.engineName,
    };
  }

  function stopSimulation() {
    if (simTimer) {
      clearInterval(simTimer);
      simTimer = null;
    }
    if (metricsTimer) {
      clearInterval(metricsTimer);
      metricsTimer = null;
    }
    simRunning = false;
  }

  function syncDriverUpdatesToState(driverUpdates) {
    for (let i = 0; i < driverUpdates.length; i += 1) {
      const u = driverUpdates[i];
      state.moveDriver(u.id, u.lat, u.lng);
      const d = state.drivers.get(u.id);
      if (d) {
        const avail = u.state === 'IDLE';
        if (d.attrs.available !== avail) {
          d.attrs.available = avail;
          state.bruteGc.setAttrs(u.id, { available: avail });
          state.bruteEu.setAttrs(u.id, { available: avail });
          state.square.setAttrs(u.id, { available: avail });
          state.h3.setAttrs(u.id, { available: avail });
        }
      }
    }
  }

  function startSimulation({ tickMs = sim.tickMs } = {}) {
    stopSimulation();
    sim.tickMs = tickMs;
    simRunning = true;

    simTimer = setInterval(() => {
      const tick = sim.step();
      if (tick.driverUpdates.length > 0) {
        syncDriverUpdatesToState(tick.driverUpdates);
        pubsubHub.publish(REDIS_CHANNELS.DRIVER_UPDATES, {
          type: 'driver_updates',
          updates: tick.driverUpdates,
        });
      }
      if (tick.events.length > 0) {
        pubsubHub.publish(REDIS_CHANNELS.EVENTS, {
          type: 'events',
          events: tick.events,
        });
      }
    }, tickMs);

    metricsTimer = setInterval(() => {
      pubsubHub.publish(REDIS_CHANNELS.METRICS, buildMetricsPayload());
      if (redisClient) {
        saveSimulationSnapshot(redisClient, sim.getSnapshot()).catch(() => {});
      }
    }, 1000);

    return { running: simRunning, tickMs: sim.tickMs, speed: sim.speed };
  }

  // Sync static query state helper from simulation when needed
  function syncStateFromSim() {
    state.cityId = sim.cityId;
    state.city = sim.city;
    state.bbox = sim.city.bbox;
    state.replaceDrivers(
      Array.from(sim.drivers.values()).map((d) => ({
        id: d.id,
        lat: d.lat,
        lng: d.lng,
        attrs: d.attrs,
      })),
      { layout: sim.layout }
    );
  }

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      city: sim.cityId,
      n: sim.drivers.size,
      layout: sim.layout,
      redisConnected: Boolean(redisClient),
    });
  });

  app.get('/cities', (_req, res) => {
    res.json({
      defaultCity: sim.cityId,
      cities: Object.values(CITIES).map((c) => ({
        id: c.id,
        name: c.name,
        center: c.center,
        zoom: c.zoom,
        bbox: c.bbox,
        avgSpeedKmh: c.avgSpeedKmh,
        distanceUnit: c.distanceUnit,
        hotspots: c.hotspots,
      })),
    });
  });

  app.get('/drivers', (req, res) => {
    const limit = Number(req.query.limit ?? 20000);
    const list = Array.from(sim.drivers.values()).slice(0, Number.isFinite(limit) ? limit : 20000);
    res.json({
      city: sim.cityId,
      cityConfig: {
        id: sim.city.id,
        name: sim.city.name,
        center: sim.city.center,
        zoom: sim.city.zoom,
        distanceUnit: sim.city.distanceUnit,
        avgSpeedKmh: sim.city.avgSpeedKmh,
        hotspots: sim.city.hotspots,
      },
      n: sim.drivers.size,
      layout: sim.layout,
      bbox: sim.city.bbox,
      params: { cellSizeKm: state.cellSizeKm, h3Res: state.h3Res },
      drivers: list,
    });
  });

  app.post('/drivers', (req, res) => {
    const { id, lat, lng, type = 'bike', available = true, rating } = req.body ?? {};
    if (!id || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) {
      return res.status(400).json({ error: 'id, numeric lat, and numeric lng are required' });
    }

    const driver = state.upsertDriver({
      id: String(id),
      lat: Number(lat),
      lng: Number(lng),
      type,
      available: Boolean(available),
      rating: rating !== undefined ? Number(rating) : 4.7,
    });
    sim.drivers.set(driver.id, {
      ...driver,
      state: available ? 'IDLE' : 'ON_TRIP',
      requestId: null,
      path: null,
      pathIndex: 0,
    });
    sim.activeEngine.insert(driver.id, driver.lat, driver.lng, driver.attrs);
    sim.bruteEngine.insert(driver.id, driver.lat, driver.lng, driver.attrs);

    broadcast({ type: 'driver_upsert', driver });
    return res.status(201).json({ ok: true, driver });
  });

  app.put('/drivers/:id/location', (req, res) => {
    const { id } = req.params;
    const lat = Number(req.body?.lat);
    const lng = Number(req.body?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({ error: 'numeric lat and lng are required' });
    }

    const updated = state.moveDriver(id, lat, lng);
    const simDriver = sim.drivers.get(id);
    if (!updated && !simDriver) {
      return res.status(404).json({ error: `Driver ${id} not found` });
    }
    if (simDriver) {
      simDriver.lat = lat;
      simDriver.lng = lng;
      sim.activeEngine.move(id, lat, lng);
      sim.bruteEngine.move(id, lat, lng);
    }

    broadcast({ type: 'driver_move', id, lat, lng });
    return res.json({ ok: true, id, lat, lng });
  });

  app.get('/nearest', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({ error: 'numeric query params lat and lng are required' });
    }

    const k = req.query.k !== undefined ? Number(req.query.k) : 5;
    const engine = String(req.query.engine ?? 'h3');
    if (!['brute', 'square', 'h3', 'redis'].includes(engine)) {
      return res.status(400).json({ error: `Invalid engine: ${engine}` });
    }

    const type = req.query.type ? String(req.query.type) : undefined;
    const available =
      req.query.available !== undefined ? req.query.available === 'true' : undefined;
    const cellSize = req.query.cellSize !== undefined ? Number(req.query.cellSize) : undefined;
    const resParam = req.query.res !== undefined ? Number(req.query.res) : undefined;

    if (cellSize !== undefined && !(cellSize > 0)) {
      return res.status(400).json({ error: 'cellSize must be positive' });
    }
    if (resParam !== undefined && (!Number.isInteger(resParam) || resParam < 0 || resParam > 15)) {
      return res.status(400).json({ error: 'res must be an integer in [0, 15]' });
    }

    if (engine === 'redis') {
      if (!redisGeo) {
        return res.status(503).json({ error: 'Redis is not connected' });
      }
      await redisGeo.clear();
      await redisGeo.insertBatch(state.listDrivers());
      const filter =
        type || available !== undefined
          ? (a) => (!type || a.type === type) && (available === undefined || a.available === available)
          : undefined;
      const t0 = process.hrtime.bigint();
      const out = await redisGeo.knn(lat, lng, k, filter);
      const takenUs = Number((Number(process.hrtime.bigint() - t0) / 1000).toFixed(2));
      const bf = state.bruteGc.knn(lat, lng, k, filter);
      const agree =
        out.results.length === bf.results.length &&
        out.results.every((r, idx) => r.id === bf.results[idx].id);
      return res.json({
        engine: 'redis',
        unit: 'm',
        n: state.drivers.size,
        results: out.results.map((r) => ({ ...r, ...state.drivers.get(r.id) })),
        stats: out.stats,
        takenUs,
        brute: { stats: bf.stats, takenUs: 0, agree },
      });
    }

    const response = state.queryNearest({
      lat,
      lng,
      k,
      type,
      available,
      engine,
      cellSize,
      res: resParam,
    });

    broadcast({
      type: 'match',
      query: { lat, lng, k, engine, type },
      results: response.results,
      stats: response.stats,
      takenUs: response.takenUs,
    });

    return res.json(response);
  });

  app.get('/explain', (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({ error: 'numeric query params lat and lng are required' });
    }

    const k = req.query.k !== undefined ? Number(req.query.k) : 5;
    const engine = req.query.engine === 'square' ? 'square' : 'h3';
    const type = req.query.type ? String(req.query.type) : undefined;
    const available =
      req.query.available !== undefined ? req.query.available === 'true' : undefined;
    const cellSize = req.query.cellSize !== undefined ? Number(req.query.cellSize) : undefined;
    const resParam = req.query.res !== undefined ? Number(req.query.res) : undefined;

    return res.json(
      state.explainNearest({ lat, lng, k, type, available, engine, cellSize, res: resParam })
    );
  });

  app.get('/dispatch', (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({ error: 'numeric query params lat and lng are required' });
    }

    const k = req.query.k !== undefined ? Number(req.query.k) : 5;
    const engine = String(req.query.engine ?? 'h3');
    if (!['brute', 'square', 'h3'].includes(engine)) {
      return res.status(400).json({ error: `Invalid engine: ${engine}` });
    }

    const type = req.query.type ? String(req.query.type) : undefined;
    const available = req.query.available !== undefined ? req.query.available === 'true' : true;
    const maxRadiusM = req.query.maxRadiusM !== undefined ? Number(req.query.maxRadiusM) : 5000;
    const cellSize = req.query.cellSize !== undefined ? Number(req.query.cellSize) : undefined;
    const resParam = req.query.res !== undefined ? Number(req.query.res) : undefined;

    return res.json(
      state.dispatchNearest({
        lat,
        lng,
        k,
        type,
        available,
        maxRadiusM,
        engine,
        cellSize,
        res: resParam,
      })
    );
  });

  app.post('/batch-match', (req, res) => {
    const riders = req.body?.riders;
    if (!Array.isArray(riders) || riders.length === 0) {
      return res.status(400).json({ error: 'riders array is required' });
    }
    const engine = String(req.body?.engine ?? 'h3');
    if (!['brute', 'square', 'h3'].includes(engine)) {
      return res.status(400).json({ error: `Invalid engine: ${engine}` });
    }
    const maxRadiusM = req.body?.maxRadiusM !== undefined ? Number(req.body.maxRadiusM) : 10000;
    return res.json(state.batchMatchRiders({ riders, engine, maxRadiusM }));
  });

  app.post('/seed', (req, res) => {
    const nRaw = req.query.n ?? req.body?.n ?? 5000;
    const layout = String(req.query.layout ?? req.body?.layout ?? 'uniform');
    const n = Number(nRaw);

    if (!Number.isInteger(n) || n < 0 || n > 100000) {
      return res.status(400).json({ error: 'n must be an integer in [0, 100000]' });
    }
    if (!['uniform', 'clustered'].includes(layout)) {
      return res.status(400).json({ error: 'layout must be uniform or clustered' });
    }

    const summary = state.seed({ n, layout, cityId: sim.cityId });
    sim.layout = layout;
    sim._initEnginesAndDrivers(n, state.listDrivers());
    broadcast({ type: 'seed', ...summary });
    return res.json({ ok: true, ...summary });
  });

  app.get('/bench', async (req, res) => {
    const rawSizes = String(req.query.sizes ?? '1000,5000,20000');
    const sizes = rawSizes
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n <= 50000);

    if (sizes.length === 0) {
      return res.status(400).json({ error: 'sizes must contain positive integers <= 50000' });
    }

    const queriesCount = Math.min(500, Math.max(20, Number(req.query.queries ?? 200)));
    const k = Math.min(50, Math.max(1, Number(req.query.k ?? 5)));
    const layout = req.query.layout === 'clustered' ? 'clustered' : 'uniform';

    const results = runSizeBenchmarks({
      sizes,
      queriesCount,
      k,
      cityId: sim.cityId,
      layout,
      bbox: sim.city.bbox,
      verifyParity: true,
    });

    if (redisClient) {
      for (const r of results) {
        r.redisGeo = await benchmarkRedisGeo({
          redis: redisClient,
          n: r.n,
          k,
          cityId: sim.cityId,
          layout,
          queriesCount: 40,
        });
      }
    }

    return res.json({ sizes, k, layout, city: sim.cityId, queriesCount, results });
  });

  app.get('/cells', (req, res) => {
    const engine = String(req.query.engine ?? 'h3');
    if (engine !== 'h3' && engine !== 'square') {
      return res.status(400).json({ error: 'engine must be h3 or square' });
    }
    return res.json({
      engine,
      params: { cellSizeKm: state.cellSizeKm, h3Res: state.h3Res },
      cells: state.getCells(engine),
    });
  });

  app.get('/sim/status', (_req, res) => {
    res.json({
      running: simRunning,
      tickMs: sim.tickMs,
      speed: sim.speed,
      city: sim.cityId,
      engine: sim.engineName,
      rate: sim.requestsPerMin,
      k: sim.k,
      driverCount: sim.drivers.size,
      layout: sim.layout,
      rushHour: sim.rushHour,
      redisConnected: Boolean(redisClient),
      hasRedisSnapshot,
    });
  });

  app.get('/sim/state', (_req, res) => {
    res.json({
      ...sim.getSnapshot(),
      simRunning,
      redisConnected: Boolean(redisClient),
      hasRedisSnapshot,
      cacheHitRate: routeCache.hitRate,
    });
  });

  app.post('/sim/start', (req, res) => {
    const tickMs = Math.min(2000, Math.max(100, Number(req.body?.tickMs ?? sim.tickMs)));
    const status = startSimulation({ tickMs });
    broadcast({ type: 'sim_status', ...status });
    res.json({ ok: true, ...status });
  });

  app.post('/sim/stop', (_req, res) => {
    stopSimulation();
    broadcast({ type: 'sim_status', running: false });
    res.json({ ok: true, running: false });
  });

  app.post('/sim/config', (req, res) => {
    const { city, rate, speed, k, engine, driverCount, layout, rushHour } = req.body ?? {};
    let needsReset = false;

    if (city !== undefined) {
      if (!CITIES[city]) return res.status(400).json({ error: `Unknown city: ${city}` });
      if (city !== sim.cityId) {
        sim.cityId = city;
        sim.city = getCity(city);
        needsReset = true;
      }
    }
    if (layout !== undefined && ['uniform', 'clustered'].includes(layout) && layout !== sim.layout) {
      sim.layout = layout;
      needsReset = true;
    }
    if (driverCount !== undefined) {
      const n = Number(driverCount);
      if (Number.isInteger(n) && n > 0 && n <= 50000 && n !== sim.drivers.size) {
        sim._initEnginesAndDrivers(n);
        needsReset = false;
      }
    }
    if (needsReset) {
      sim._initEnginesAndDrivers(sim.drivers.size);
    }
    if (rate !== undefined) sim.requestsPerMin = Math.max(0, Number(rate));
    if (speed !== undefined) sim.speed = Math.max(1, Math.min(20, Number(speed)));
    if (k !== undefined) sim.k = Math.max(1, Math.min(20, Number(k)));
    if (rushHour !== undefined) sim.rushHour = Boolean(rushHour);
    if (engine !== undefined && ['brute', 'square', 'h3'].includes(engine)) {
      sim.setEngine(engine);
    }

    syncStateFromSim();
    const snapshot = {
      type: 'snapshot',
      city: sim.cityId,
      cityConfig: sim.city,
      drivers: Array.from(sim.drivers.values()),
      requests: Array.from(sim.requests.values()),
      metrics: buildMetricsPayload(),
    };
    broadcast(snapshot);

    res.json({
      ok: true,
      city: sim.cityId,
      rate: sim.requestsPerMin,
      speed: sim.speed,
      k: sim.k,
      engine: sim.engineName,
      driverCount: sim.drivers.size,
      layout: sim.layout,
      rushHour: sim.rushHour,
    });
  });

  app.post('/sim/restore', async (_req, res) => {
    if (!redisClient) {
      return res.status(503).json({ error: 'Redis is not connected' });
    }
    const snap = await loadSimulationSnapshot(redisClient);
    if (!snap) {
      return res.status(404).json({ error: 'No saved simulation state in Redis' });
    }
    sim.restoreSnapshot(snap);
    syncStateFromSim();
    hasRedisSnapshot = false;
    broadcast({
      type: 'snapshot',
      city: sim.cityId,
      cityConfig: sim.city,
      drivers: Array.from(sim.drivers.values()),
      requests: Array.from(sim.requests.values()),
      metrics: buildMetricsPayload(),
    });
    return res.json({ ok: true, city: sim.cityId, driverCount: sim.drivers.size });
  });

  app.post('/sim/surge', (req, res) => {
    const count = Math.min(50, Math.max(1, Number(req.body?.count ?? 15)));
    const hotspot = sim.city.hotspots?.[0] ?? { lat: sim.city.center[0], lng: sim.city.center[1] };
    const created = [];
    for (let i = 0; i < count; i += 1) {
      const pickup = {
        lat: hotspot.lat + (Math.random() - 0.5) * 0.006,
        lng: hotspot.lng + (Math.random() - 0.5) * 0.006,
      };
      const dropoff = sampleCityPoint({ city: sim.city, layout: 'clustered', rushHour: true });
      const r = sim.createRequest({ pickup, dropoff });
      created.push(r);
    }
    broadcast({
      type: 'events',
      events: created.map((r) => ({ type: 'request_created', requestId: r.id, pickup: r.pickup, dropoff: r.dropoff })),
    });
    res.json({ ok: true, created: created.length });
  });

  app.post('/rider/request', async (req, res) => {
    const pickup = req.body?.pickup;
    const dropoff = req.body?.dropoff;
    if (
      !pickup ||
      !dropoff ||
      !Number.isFinite(Number(pickup.lat)) ||
      !Number.isFinite(Number(pickup.lng)) ||
      !Number.isFinite(Number(dropoff.lat)) ||
      !Number.isFinite(Number(dropoff.lng))
    ) {
      return res.status(400).json({ error: 'pickup {lat, lng} and dropoff {lat, lng} are required' });
    }

    const p = { lat: Number(pickup.lat), lng: Number(pickup.lng) };
    const d = { lat: Number(dropoff.lat), lng: Number(dropoff.lng) };
    const route = await getRoutePolyline({ pickup: p, dropoff: d, routeCache });

    const created = sim.createRequest({
      pickup: p,
      dropoff: d,
      isUser: true,
      tripPath: route.polyline,
    });

    // Run one immediate step attempt so the rider gets instant matching feedback
    const tick = sim.step();
    if (tick.driverUpdates.length > 0) {
      syncDriverUpdatesToState(tick.driverUpdates);
    }
    if (tick.events.length > 0) {
      pubsubHub.publish(REDIS_CHANNELS.EVENTS, { type: 'events', events: tick.events });
    }

    // If matched, also fetch road polyline for driver -> pickup so the bike/cab follows streets
    const reqRecord = sim.requests.get(created.id) ?? created;
    let pickupPolyline = null;
    if (reqRecord.driverId) {
      const assignedDriver = sim.drivers.get(reqRecord.driverId);
      if (assignedDriver) {
        const approach = await getRoutePolyline({
          pickup: { lat: assignedDriver.lat, lng: assignedDriver.lng },
          dropoff: p,
          routeCache,
        });
        assignedDriver.path = approach.polyline;
        assignedDriver.pathIndex = 0;
        pickupPolyline = approach.polyline;
      }
    }

    return res.status(201).json({
      ok: true,
      request: reqRecord,
      routeSource: route.source,
      polyline: route.polyline,
      pickupPolyline,
      cacheHitRate: routeCache.hitRate,
    });
  });

  function attachWebSocket(httpServer) {
    const wss = new WebSocketServer({ server: httpServer, path: '/stream' });
    wss.on('connection', (ws) => {
      wsClients.add(ws);
      ws.send(
        JSON.stringify({
          type: 'snapshot',
          city: sim.cityId,
          cityConfig: sim.city,
          n: sim.drivers.size,
          layout: sim.layout,
          simRunning,
          redisConnected: Boolean(redisClient),
          hasRedisSnapshot,
          drivers: Array.from(sim.drivers.values()),
          requests: Array.from(sim.requests.values()),
          metrics: buildMetricsPayload(),
        })
      );
      ws.on('close', () => {
        wsClients.delete(ws);
      });
    });
    httpServer.on('close', () => {
      stopSimulation();
      pubsubHub.close().catch(() => {});
    });
    return wss;
  }

  return { app, state, sim, routeCache, broadcast, attachWebSocket, stopSimulation };
}
