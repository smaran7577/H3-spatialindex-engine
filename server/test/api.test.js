import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const seedFile = path.resolve(__dirname, '../data/seed-drivers.json');

describe('RideGrid Express + WebSocket API (M2)', () => {
  it('loads initial drivers from local JSON seed file', async () => {
    const { app } = createApp({ seedFile });
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.n).toBe(1000);
  });

  it('GET /cities and POST /sim/config switch active city', async () => {
    const { app } = createApp({ seedFile });
    const citiesRes = await request(app).get('/cities');
    expect(citiesRes.status).toBe(200);
    expect(citiesRes.body.defaultCity).toBe('nyc');
    expect(citiesRes.body.cities.map((c) => c.id)).toEqual(['nyc', 'hyderabad']);

    const switchRes = await request(app)
      .post('/sim/config')
      .send({ city: 'hyderabad' });
    expect(switchRes.status).toBe(200);
    expect(switchRes.body.city).toBe('hyderabad');
  });

  it('POST /drivers and PUT /drivers/:id/location update all indexes', async () => {
    const { app } = createApp();

    const bad = await request(app).post('/drivers').send({ id: 'x' });
    expect(bad.status).toBe(400);

    const created = await request(app)
      .post('/drivers')
      .send({ id: 'drv-test', lat: 40.73, lng: -73.99, type: 'bike', available: true });
    expect(created.status).toBe(201);
    expect(created.body.ok).toBe(true);

    const moved = await request(app)
      .put('/drivers/drv-test/location')
      .send({ lat: 40.758, lng: -73.9855 });
    expect(moved.status).toBe(200);

    const missing = await request(app)
      .put('/drivers/unknown-driver/location')
      .send({ lat: 40.758, lng: -73.9855 });
    expect(missing.status).toBe(404);

    const nearest = await request(app).get('/nearest?lat=40.758&lng=-73.9855&k=1&engine=h3');
    expect(nearest.status).toBe(200);
    expect(nearest.body.results[0].id).toBe('drv-test');
    expect(nearest.body.results[0].dist).toBeCloseTo(0, 3);
  });

  it('GET /nearest supports brute, square, and h3 engines with type filter and stats', async () => {
    const { app } = createApp({ seedFile });

    for (const engine of ['brute', 'square', 'h3']) {
      const res = await request(app).get(
        `/nearest?lat=40.7306&lng=-73.9866&k=5&type=bike&engine=${engine}`
      );
      expect(res.status).toBe(200);
      expect(res.body.engine).toBe(engine);
      expect(res.body.results.length).toBe(5);
      expect(res.body.takenUs).toBeGreaterThan(0);
      expect(res.body.stats).toHaveProperty('cellsChecked');
      expect(res.body.stats).toHaveProperty('pointsMeasured');
      expect(res.body.stats).toHaveProperty('rings');
      expect(res.body.brute.agree).toBe(true);
      for (const r of res.body.results) {
        expect(r.attrs.type).toBe('bike');
      }
    }
  });

  it('POST /seed regenerates drivers in uniform or clustered layout', async () => {
    const { app } = createApp();
    const res = await request(app).post('/seed?n=250&layout=clustered');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, n: 250, layout: 'clustered' });

    const cellsH3 = await request(app).get('/cells?engine=h3');
    expect(cellsH3.status).toBe(200);
    expect(cellsH3.body.cells.length).toBeGreaterThan(0);
    expect(cellsH3.body.cells[0].polygon.length).toBeGreaterThanOrEqual(5);

    const cellsSq = await request(app).get('/cells?engine=square');
    expect(cellsSq.status).toBe(200);
    expect(cellsSq.body.cells.length).toBeGreaterThan(0);
    expect(cellsSq.body.cells[0].polygon.length).toBe(4);
  });

  it('GET /bench returns benchmark table JSON', async () => {
    const { app } = createApp();
    const res = await request(app).get('/bench?sizes=100,200&queries=25&k=3');
    expect(res.status).toBe(200);
    expect(res.body.results.length).toBe(2);
    expect(res.body.results[0].n).toBe(100);
    expect(res.body.results[0].parityVerified).toBe(true);
    expect(res.body.results[0].squareGrid).toHaveProperty('speedupVsBrute');
    expect(res.body.results[0].h3Grid).toHaveProperty('latencyReductionPct');
  });

  it('GET /explain returns ring-by-ring expansion steps', async () => {
    const { app } = createApp({ seedFile });
    const res = await request(app).get('/explain?lat=40.7306&lng=-73.9866&k=3&engine=h3');
    expect(res.status).toBe(200);
    expect(res.body.results.length).toBe(3);
    expect(res.body.steps.length).toBeGreaterThan(0);
    expect(res.body.steps.at(-1).stopped).toBe(true);
  });

  it('GET /dispatch ranks available drivers within maxRadiusM by dispatch score', async () => {
    const { app } = createApp({ seedFile });
    const res = await request(app).get(
      '/dispatch?lat=40.7306&lng=-73.9866&k=5&available=true&maxRadiusM=4000&engine=h3'
    );
    expect(res.status).toBe(200);
    expect(res.body.results.length).toBeGreaterThan(0);
    expect(res.body.results[0]).toHaveProperty('score');
    for (let i = 1; i < res.body.results.length; i += 1) {
      expect(res.body.results[i].score).toBeGreaterThanOrEqual(res.body.results[i - 1].score);
      expect(res.body.results[i].attrs.available).toBe(true);
      expect(res.body.results[i].dist).toBeLessThanOrEqual(4000);
    }
  });

  it('POST /batch-match matches multiple riders without double-booking', async () => {
    const { app } = createApp({ seedFile });
    const res = await request(app)
      .post('/batch-match')
      .send({
        engine: 'h3',
        riders: [
          { id: 'R1', lat: 40.7306, lng: -73.9866 },
          { id: 'R2', lat: 40.7311, lng: -73.9861 },
          { id: 'R3', lat: 40.7316, lng: -73.9856 },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.assignments.length).toBe(3);
    const driverIds = res.body.assignments.map((a) => a.driverId);
    expect(new Set(driverIds).size).toBe(3);
  });

  it('POST /sim/config, GET /sim/state, POST /sim/surge, and POST /rider/request work end-to-end', async () => {
    const { app } = createApp({ seedFile });

    const cfg = await request(app)
      .post('/sim/config')
      .send({ city: 'nyc', rate: 60, speed: 5, k: 3, engine: 'square', rushHour: true });
    expect(cfg.status).toBe(200);
    expect(cfg.body).toMatchObject({ ok: true, city: 'nyc', speed: 5, k: 3, engine: 'square' });

    const st = await request(app).get('/sim/state');
    expect(st.status).toBe(200);
    expect(st.body.cityId).toBe('nyc');
    expect(st.body.drivers.length).toBe(1000);

    const surge = await request(app).post('/sim/surge').send({ count: 5 });
    expect(surge.status).toBe(200);
    expect(surge.body.created).toBe(5);

    const ride = await request(app)
      .post('/rider/request')
      .send({
        pickup: { lat: 40.758, lng: -73.9855 },
        dropoff: { lat: 40.7075, lng: -74.0113 },
      });
    expect(ride.status).toBe(201);
    expect(ride.body.ok).toBe(true);
    expect(ride.body.polyline.length).toBeGreaterThanOrEqual(2);
  });

  it('WS /stream pushes snapshot, driver_updates, and match events', async () => {
    const { app, attachWebSocket } = createApp({ seedFile });
    const httpServer = http.createServer(app);
    attachWebSocket(httpServer);

    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();

    const received = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/stream`);

    ws.on('message', (data) => {
      received.push(JSON.parse(data.toString()));
    });

    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });

    await request(httpServer)
      .put('/drivers/drv-0/location')
      .send({ lat: 40.73, lng: -73.99 });
    await request(httpServer).get('/nearest?lat=40.73&lng=-73.99&k=3&engine=h3');

    await new Promise((r) => setTimeout(r, 80));

    const types = received.map((e) => e.type);
    expect(types).toContain('snapshot');
    expect(types).toContain('driver_move');
    expect(types).toContain('match');

    const simStart = await request(httpServer)
      .post('/sim/start')
      .send({ tickMs: 100 });
    expect(simStart.status).toBe(200);
    expect(simStart.body.running).toBe(true);

    await new Promise((r) => setTimeout(r, 250));
    const simStop = await request(httpServer).post('/sim/stop');
    expect(simStop.status).toBe(200);
    expect(simStop.body.running).toBe(false);

    const upd = received.find((e) => e.type === 'driver_updates');
    expect(upd).toBeDefined();
    expect(upd.updates.length).toBeGreaterThan(0);

    ws.close();
    await new Promise((resolve) => httpServer.close(resolve));
  });
});
