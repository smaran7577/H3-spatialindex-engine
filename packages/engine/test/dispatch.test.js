import { describe, expect, it } from 'vitest';
import { DEFAULT_BBOX, H3Grid, dispatchRank } from '../src/index.js';

describe('Dispatch Scoring (M5.4)', () => {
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
});
