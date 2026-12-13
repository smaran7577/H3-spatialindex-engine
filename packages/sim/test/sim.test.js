import { describe, expect, it } from 'vitest';
import { DEFAULT_BBOX } from '@ridegrid/engine';
import { CITIES, createRng, generateDrivers, generateQueries, stepDrivers } from '../src/index.js';

describe('@ridegrid/sim', () => {
  it('generates deterministic uniform and clustered drivers inside bbox', () => {
    const nycBbox = CITIES.nyc.bbox;
    const a = generateDrivers({ count: 50, layout: 'uniform', seed: 123 });
    const b = generateDrivers({ count: 50, layout: 'uniform', seed: 123 });
    expect(a).toEqual(b);
    expect(a.length).toBe(50);

    for (const d of a) {
      expect(d.lat).toBeGreaterThanOrEqual(nycBbox.minLat);
      expect(d.lat).toBeLessThanOrEqual(nycBbox.maxLat);
      expect(d.lng).toBeGreaterThanOrEqual(nycBbox.minLng);
      expect(d.lng).toBeLessThanOrEqual(nycBbox.maxLng);
      expect(['bike', 'auto', 'cab']).toContain(d.attrs.type);
    }

    const hyd = generateDrivers({ count: 20, cityId: 'hyderabad', seed: 1 });
    expect(hyd[0].lat).toBeGreaterThanOrEqual(DEFAULT_BBOX.minLat);
    expect(hyd[0].lat).toBeLessThanOrEqual(DEFAULT_BBOX.maxLat);

    const clustered = generateDrivers({ count: 200, layout: 'clustered', seed: 123 });
    expect(clustered.length).toBe(200);
    expect(() => generateDrivers({ count: 10, layout: 'invalid' })).toThrow();
  });

  it('generates deterministic queries and moves drivers within bbox', () => {
    const nycBbox = CITIES.nyc.bbox;
    const queries = generateQueries({ count: 25, seed: 55 });
    expect(queries.length).toBe(25);

    const drivers = generateDrivers({ count: 20, seed: 7 });
    const rand = createRng(9);
    const updates = stepDrivers(drivers, { bbox: nycBbox, rand });
    expect(updates.length).toBe(20);
    for (const u of updates) {
      expect(u.lat).toBeGreaterThanOrEqual(nycBbox.minLat);
      expect(u.lat).toBeLessThanOrEqual(nycBbox.maxLat);
    }
  });
});
