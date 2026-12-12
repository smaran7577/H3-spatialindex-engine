import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BBOX,
  createProjector,
  euclideanDistance,
  greatCircleDistance,
  toRadians,
} from '../src/geo.js';

describe('geo utilities', () => {
  it('converts degrees to radians', () => {
    expect(toRadians(0)).toBe(0);
    expect(toRadians(180)).toBeCloseTo(Math.PI, 12);
    expect(toRadians(90)).toBeCloseTo(Math.PI / 2, 12);
  });

  it('computes Euclidean distance accurately', () => {
    expect(euclideanDistance(0, 0, 3, 4)).toBe(5);
    expect(euclideanDistance(2, 2, 2, 2)).toBe(0);
  });

  it('computes great-circle distance in metres', () => {
    expect(greatCircleDistance(17.4, 78.4, 17.4, 78.4)).toBe(0);

    // 1 degree of latitude on a sphere of R = 6371008.8 m is ~111,195 m
    const oneDegLat = greatCircleDistance(0, 0, 1, 0);
    expect(oneDegLat).toBeCloseTo(111195.08, 0);

    // Symmetry check inside Hyderabad bounding box
    const d1 = greatCircleDistance(17.385, 78.4867, 17.44, 78.3489);
    const d2 = greatCircleDistance(17.44, 78.3489, 17.385, 78.4867);
    expect(d1).toBeCloseTo(d2, 9);
    expect(d1).toBeGreaterThan(15000);
    expect(d1).toBeLessThan(17000);
  });

  it('projects and unprojects lat/lng to local kilometres around bbox origin', () => {
    const projector = createProjector(DEFAULT_BBOX);

    // Origin maps to (0, 0)
    const origin = projector.project(DEFAULT_BBOX.minLat, DEFAULT_BBOX.minLng);
    expect(origin.x).toBe(0);
    expect(origin.y).toBe(0);

    // Round-trip inside Hyderabad bbox
    const sample = { lat: 17.4435, lng: 78.3772 };
    const projected = projector.project(sample.lat, sample.lng);
    expect(projected.x).toBeGreaterThan(0);
    expect(projected.y).toBeGreaterThan(0);

    const unprojected = projector.unproject(projected.x, projected.y);
    expect(unprojected.lat).toBeCloseTo(sample.lat, 10);
    expect(unprojected.lng).toBeCloseTo(sample.lng, 10);

    // Reasonable Hyderabad bbox dimensions (~31.9 km x ~27.6 km)
    expect(projector.widthKm).toBeCloseTo(31.88, 1);
    expect(projector.heightKm).toBeCloseTo(27.64, 1);
    expect(projector.areaKm2).toBeCloseTo(projector.widthKm * projector.heightKm, 6);
  });
});
