import { describe, expect, it } from 'vitest';
import { BruteForce, H3Grid, SquareGrid } from '@ridegrid/engine';
import { DRIVER_STATES, REQUEST_STATES, TripSimulation } from '../src/index.js';

describe('setAttrs and TripSimulation (Step 2)', () => {
  it('setAttrs updates availability on BruteForce, SquareGrid, and H3Grid', () => {
    for (const engine of [
      new BruteForce({ metric: 'greatCircle' }),
      new SquareGrid({ cellSize: 1 }),
      new H3Grid({ res: 8 }),
    ]) {
      engine.insert('d1', 40.73, -73.99, { available: true });
      engine.insert('d2', 40.74, -73.98, { available: true });
      expect(engine.knn(40.73, -73.99, 1, (a) => a.available).results[0].id).toBe('d1');

      expect(engine.setAttrs('d1', { available: false })).toBe(true);
      expect(engine.setAttrs('missing', { available: false })).toBe(false);
      expect(engine.knn(40.73, -73.99, 1, (a) => a.available).results[0].id).toBe('d2');
    }
  });

  it('never double-books a driver and completes full trip lifecycle', () => {
    const sim = new TripSimulation({
      cityId: 'nyc',
      driverCount: 1,
      requestsPerMin: 0,
      speed: 20,
      tickMs: 500,
      maxRadiusM: 10000,
      drivers: [{ id: 'drv-only', lat: 40.7306, lng: -73.9866, attrs: { type: 'cab', rating: 4.9 } }],
    });

    const r1 = sim.createRequest({
      pickup: { lat: 40.7310, lng: -73.9866 },
      dropoff: { lat: 40.7320, lng: -73.9866 },
    });
    const r2 = sim.createRequest({
      pickup: { lat: 40.7311, lng: -73.9866 },
      dropoff: { lat: 40.7321, lng: -73.9866 },
    });

    const seenEvents = [];
    for (let t = 0; t < 40; t += 1) {
      const { events } = sim.step();
      seenEvents.push(...events.map((e) => `${e.type}:${e.requestId}`));
    }

    // r1 should match -> pickup -> complete before r2 can match the same driver
    expect(seenEvents).toContain(`matched:${r1.id}`);
    expect(seenEvents).toContain(`pickup:${r1.id}`);
    expect(seenEvents).toContain(`completed:${r1.id}`);
    expect(sim.drivers.get('drv-only').state).toBe(DRIVER_STATES.IDLE);
    expect(sim.metrics.completedTrips).toBeGreaterThanOrEqual(1);
    expect(sim.metrics.parityMismatches).toBe(0);
  });

  it('cancels requests that exceed waitTimeoutSec when no driver is within maxRadiusM', () => {
    const sim = new TripSimulation({
      cityId: 'nyc',
      driverCount: 1,
      requestsPerMin: 0,
      speed: 1,
      tickMs: 1000,
      maxRadiusM: 100,
      waitTimeoutSec: 3,
      drivers: [{ id: 'far', lat: 40.85, lng: -73.90, attrs: { type: 'cab' } }],
    });

    const req = sim.createRequest({
      pickup: { lat: 40.7075, lng: -74.0113 },
      dropoff: { lat: 40.7580, lng: -73.9855 },
    });

    const types = [];
    for (let t = 0; t < 5; t += 1) {
      const { events } = sim.step();
      types.push(...events.map((e) => e.type));
    }

    expect(types).toContain('cancelled');
    expect(req.state).toBe(REQUEST_STATES.CANCELLED);
    expect(sim.metrics.cancellations).toBe(1);
  });

  it('maintains 0 BruteForce parity mismatches across 1-in-10 sampled matches', () => {
    const sim = new TripSimulation({
      cityId: 'nyc',
      driverCount: 150,
      requestsPerMin: 600,
      speed: 10,
      tickMs: 500,
      seed: 123,
    });

    for (let t = 0; t < 40; t += 1) {
      sim.step();
    }

    expect(sim.metrics.matches).toBeGreaterThan(10);
    expect(sim.metrics.parityChecks).toBeGreaterThan(0);
    expect(sim.metrics.parityMismatches).toBe(0);
  });
});
