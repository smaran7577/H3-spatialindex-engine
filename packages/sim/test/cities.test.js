import { describe, expect, it } from 'vitest';
import { chooseH3Resolution } from '@ridegrid/engine';
import {
  CITIES,
  DEFAULT_CITY_ID,
  generateDrivers,
  generateQueries,
  getCity,
  isPointOnLand,
} from '../src/index.js';

describe('City configuration & NYC land mask (Step 1)', () => {
  it('sets NYC as default city with Hyderabad as secondary option', () => {
    expect(DEFAULT_CITY_ID).toBe('nyc');
    const nyc = getCity();
    expect(nyc.name).toBe('New York City');
    expect(nyc.distanceUnit).toBe('mi');
    expect(nyc.avgSpeedKmh).toBe(19);
    expect(nyc.hotspots.length).toBeGreaterThanOrEqual(7);

    const hyd = getCity('hyderabad');
    expect(hyd.distanceUnit).toBe('km');
  });

  it('rejects water points in NYC and keeps all sampled drivers/queries on land inside bbox', () => {
    const nyc = CITIES.nyc;
    // Known water points: Hudson River, East River, Upper NY Bay
    expect(isPointOnLand(40.74, -74.018, nyc)).toBe(false);
    expect(isPointOnLand(40.72, -73.968, nyc)).toBe(false);
    expect(isPointOnLand(40.67, -74.022, nyc)).toBe(false);

    // Known landmarks/hotspots on land
    for (const h of nyc.hotspots) {
      expect(isPointOnLand(h.lat, h.lng, nyc)).toBe(true);
    }

    const drivers = generateDrivers({ count: 600, layout: 'uniform', cityId: 'nyc', seed: 10 });
    const queries = generateQueries({ count: 300, layout: 'clustered', cityId: 'nyc', rushHour: true, seed: 20 });

    for (const pt of [...drivers, ...queries]) {
      expect(pt.lat).toBeGreaterThanOrEqual(nyc.bbox.minLat);
      expect(pt.lat).toBeLessThanOrEqual(nyc.bbox.maxLat);
      expect(pt.lng).toBeGreaterThanOrEqual(nyc.bbox.minLng);
      expect(pt.lng).toBeLessThanOrEqual(nyc.bbox.maxLng);
      expect(isPointOnLand(pt.lat, pt.lng, nyc)).toBe(true);
    }
  });

  it('autotunes sensible H3 resolutions for 1k, 5k, and 20k drivers in NYC', () => {
    const { bbox } = CITIES.nyc;
    const r1k = chooseH3Resolution(1000, bbox);
    const r5k = chooseH3Resolution(5000, bbox);
    const r20k = chooseH3Resolution(20000, bbox);

    expect(r1k).toBeGreaterThanOrEqual(7);
    expect(r1k).toBeLessThanOrEqual(9);
    expect(r5k).toBeGreaterThanOrEqual(r1k);
    expect(r20k).toBeGreaterThanOrEqual(r5k);
    expect(r20k).toBeLessThanOrEqual(10);
  });
});
