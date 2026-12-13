import cors from 'cors';
import express from 'express';
import { WebSocketServer } from 'ws';
import { runSizeBenchmarks } from '@ridegrid/bench';
import { CITIES } from '@ridegrid/sim';
import { RideGridState } from './state.js';

/**
 * Create the RideGrid Express application and an optional WebSocket broadcaster.
 * @param {object} [options]
 * @param {RideGridState} [options.state]
 * @param {string} [options.seedFile] Path to JSON seed file loaded if provided
 */
export function createApp(options = {}) {
  const state = options.state ?? new RideGridState();
  if (options.seedFile) {
    state.loadFromJsonFile(options.seedFile);
  }

  const app = express();
  app.use(cors());
  app.use(express.json());

  /** @type {Set<import('ws').WebSocket>} */
  const wsClients = new Set();
  let simTimer = null;
  let simConfig = { running: false, intervalMs: 250, fraction: 0.2 };

  function broadcast(event) {
    if (wsClients.size === 0) return;
    const payload = JSON.stringify(event);
    for (const client of wsClients) {
      if (client.readyState === 1) {
        client.send(payload);
      }
    }
  }

  function stopSimulation() {
    if (simTimer) {
      clearInterval(simTimer);
      simTimer = null;
    }
    simConfig.running = false;
  }

  function startSimulation({ intervalMs = 250, fraction = 0.2 } = {}) {
    stopSimulation();
    simConfig = { running: true, intervalMs, fraction };
    simTimer = setInterval(() => {
      const tick = state.stepSimulation({ fraction: simConfig.fraction });
      broadcast({
        type: 'sim_tick',
        movesCount: tick.movesCount,
        indexMovesPerSec: tick.indexMovesPerSec,
        updates: tick.updates,
      });
    }, intervalMs);
    return simConfig;
  }

  app.get('/health', (_req, res) => {
    res.json({ ok: true, city: state.cityId, n: state.drivers.size, layout: state.layout });
  });

  app.get('/cities', (_req, res) => {
    res.json({
      defaultCity: state.cityId,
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
    res.json({
      city: state.cityId,
      cityConfig: {
        id: state.city.id,
        name: state.city.name,
        center: state.city.center,
        zoom: state.city.zoom,
        distanceUnit: state.city.distanceUnit,
        avgSpeedKmh: state.city.avgSpeedKmh,
        hotspots: state.city.hotspots,
      },
      n: state.drivers.size,
      layout: state.layout,
      bbox: state.bbox,
      params: { cellSizeKm: state.cellSizeKm, h3Res: state.h3Res },
      drivers: state.listDrivers(Number.isFinite(limit) ? limit : 20000),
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
    if (!updated) {
      return res.status(404).json({ error: `Driver ${id} not found` });
    }

    broadcast({ type: 'driver_move', id, lat, lng });
    return res.json({ ok: true, id, lat, lng });
  });

  app.get('/nearest', (req, res) => {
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
    const available =
      req.query.available !== undefined ? req.query.available === 'true' : undefined;
    const cellSize =
      req.query.cellSize !== undefined ? Number(req.query.cellSize) : undefined;
    const resParam = req.query.res !== undefined ? Number(req.query.res) : undefined;

    if (cellSize !== undefined && !(cellSize > 0)) {
      return res.status(400).json({ error: 'cellSize must be positive' });
    }
    if (resParam !== undefined && (!Number.isInteger(resParam) || resParam < 0 || resParam > 15)) {
      return res.status(400).json({ error: 'res must be an integer in [0, 15]' });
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
    const available =
      req.query.available !== undefined ? req.query.available === 'true' : true;
    const maxRadiusM =
      req.query.maxRadiusM !== undefined ? Number(req.query.maxRadiusM) : 5000;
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
    const maxRadiusM =
      req.body?.maxRadiusM !== undefined ? Number(req.body.maxRadiusM) : 10000;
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

    const summary = state.seed({ n, layout });
    broadcast({ type: 'seed', ...summary });
    return res.json({ ok: true, ...summary });
  });

  app.get('/bench', (req, res) => {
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
      layout,
      bbox: state.bbox,
      verifyParity: true,
    });

    return res.json({ sizes, k, layout, queriesCount, results });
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
    res.json(simConfig);
  });

  app.post('/sim/start', (req, res) => {
    const intervalMs = Math.min(2000, Math.max(50, Number(req.body?.intervalMs ?? 250)));
    const fraction = Math.min(1, Math.max(0.05, Number(req.body?.fraction ?? 0.2)));
    const status = startSimulation({ intervalMs, fraction });
    broadcast({ type: 'sim_status', ...status });
    res.json({ ok: true, ...status });
  });

  app.post('/sim/stop', (_req, res) => {
    stopSimulation();
    broadcast({ type: 'sim_status', ...simConfig });
    res.json({ ok: true, ...simConfig });
  });

  app.post('/sim/config', (req, res) => {
    const { city } = req.body ?? {};
    if (city !== undefined) {
      if (!CITIES[city]) {
        return res.status(400).json({ error: `Unknown city: ${city}` });
      }
      const summary = state.setCity(city);
      broadcast({ type: 'city_changed', city, ...summary });
      return res.json({ ok: true, city, ...summary });
    }
    return res.json({ ok: true, city: state.cityId });
  });

  /**
   * Attach WebSocket server on `/stream` to an existing Node HTTP server.
   */
  function attachWebSocket(httpServer) {
    const wss = new WebSocketServer({ server: httpServer, path: '/stream' });
    wss.on('connection', (ws) => {
      wsClients.add(ws);
      ws.send(
        JSON.stringify({
          type: 'connected',
          n: state.drivers.size,
          layout: state.layout,
          simRunning: simConfig.running,
        })
      );
      ws.on('close', () => {
        wsClients.delete(ws);
      });
    });
    httpServer.on('close', () => {
      stopSimulation();
    });
    return wss;
  }

  return { app, state, broadcast, attachWebSocket, stopSimulation };
}
