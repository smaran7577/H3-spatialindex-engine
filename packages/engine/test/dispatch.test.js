import { describe, expect, it } from 'vitest';
import { DEFAULT_BBOX, H3Grid, batchMatch, dispatchRank } from '../src/index.js';

describe('Dispatch Scoring & Batch Matching (M5.4 / M5.5)', () => {
  it('filters by available, type, maxRadiusM and ranks by distance + rating/idle penalties', () => {
    const h3 = new H3Grid({ res: 8, bbox: DEFAULT_BBOX });

    // d-poor: closer (~150m away) but low rating 3.5 & long idle 600s -> high penalty
    // d-great: ~250m away, 5.0 rating, 0s idle -> wins overall score
    // d-far: > 2000m away -> excluded by maxRadiusM=1500
    // d-busy: available=false -> excluded
    const entries = [
      ['d-poor', 17.4213, 78.440, { type: 'bike', available: true, rating: 3.5, idleSeconds: 600 }],
      ['d-great', 17.4222, 78.440, { type: 'bike', available: true, rating: 5.0, idleSeconds: 0 }],
      ['d-far', 17.4500, 78.460, { type: 'bike', available: true, rating: 5.0, idleSeconds: 0 }],
      ['d-busy', 17.4201, 78.440, { type: 'bike', available: false, rating: 5.0, idleSeconds: 0 }],
      ['d-cab', 17.4202, 78.440, { type: 'cab', available: true, rating: 5.0, idleSeconds: 0 }],
    ];
    for (const [id, lat, lng, attrs] of entries) {
      h3.insert(id, lat, lng, attrs);
    }

    const out = dispatchRank({
      engine: h3,
      driverLookup: h3.drivers,
      lat: 17.42,
      lng: 78.44,
      k: 5,
      type: 'bike',
      available: true,
      maxRadiusM: 1500,
    });

    expect(out.results.map((r) => r.id)).toEqual(['d-great', 'd-poor']);
    expect(out.results[0].score).toBeLessThan(out.results[1].score);
  });

  it('batchMatch assigns simultaneous riders to distinct drivers with no double-booking', () => {
    const h3 = new H3Grid({ res: 8, bbox: DEFAULT_BBOX });
    h3.insert('d1', 17.4200, 78.4400, { type: 'bike', available: true });
    h3.insert('d2', 17.4230, 78.4400, { type: 'bike', available: true });

    // Both riders stand closest to d1, but r1 is closer to d1 than r2 -> r1 gets d1, r2 gets d2
    const out = batchMatch({
      engine: h3,
      driverLookup: h3.drivers,
      riders: [
        { id: 'r1', lat: 17.4201, lng: 78.4400 },
        { id: 'r2', lat: 17.4208, lng: 78.4400 },
        { id: 'r3', lat: 17.4210, lng: 78.4400 },
      ],
    });

    expect(out.assignments.length).toBe(2);
    const assignedDrivers = out.assignments.map((a) => a.driverId);
    expect(new Set(assignedDrivers).size).toBe(2);
    expect(out.assignments.find((a) => a.riderId === 'r1')?.driverId).toBe('d1');
    expect(out.assignments.find((a) => a.riderId === 'r3')?.driverId).toBe('d2');
    expect(out.unmatchedRiders).toEqual(['r2']);
  });
});
