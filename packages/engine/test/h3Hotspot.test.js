import { describe, expect, it } from 'vitest';
import { BruteForce } from '../src/bruteForce.js';
import { DEFAULT_BBOX } from '../src/geo.js';
import { H3Grid } from '../src/h3Grid.js';

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('H3Grid Hotspot Refinement (M5.3)', () => {
  it('reduces pointsMeasured inside a dense hotspot while matching BruteForce', () => {
    const rand = makeRng(8080);
    const base = new H3Grid({ res: 7, hotspotThreshold: Infinity, bbox: DEFAULT_BBOX });
    const refined = new H3Grid({ res: 7, hotspotThreshold: 64, bbox: DEFAULT_BBOX });
    const bf = new BruteForce({ metric: 'greatCircle', bbox: DEFAULT_BBOX });

    // Place 400 drivers tightly inside a ~1.5 km hotspot around HITEC City
    const center = { lat: 17.4435, lng: 78.3772 };
    for (let i = 0; i < 400; i += 1) {
      const lat = center.lat + (rand() - 0.5) * 0.015;
      const lng = center.lng + (rand() - 0.5) * 0.015;
      base.insert(`h${i}`, lat, lng);
      refined.insert(`h${i}`, lat, lng);
      bf.insert(`h${i}`, lat, lng);
    }

    expect(refined.refinedCells.size).toBeGreaterThan(0);

    const baseOut = base.knn(center.lat, center.lng, 5);
    const refOut = refined.knn(center.lat, center.lng, 5);
    const bfOut = bf.knn(center.lat, center.lng, 5);

    expect(refOut.results.map((r) => r.id)).toEqual(bfOut.results.map((r) => r.id));
    expect(refOut.stats.pointsMeasured).toBeLessThan(baseOut.stats.pointsMeasured);
  });

  it('fuzzes 800 heavily clustered trials with hotspot refinement enabled (0 mismatches)', () => {
    const rand = makeRng(314159);
    const resolutions = [7, 8, 9];

    for (let trial = 0; trial < 800; trial += 1) {
      const res = resolutions[trial % resolutions.length];
      const threshold = trial % 2 === 0 ? 8 : 20;
      const h3 = new H3Grid({ res, hotspotThreshold: threshold, bbox: DEFAULT_BBOX });
      const bf = new BruteForce({ metric: 'greatCircle', bbox: DEFAULT_BBOX });

      const n = 30 + Math.floor(rand() * 80);
      const k = 1 + Math.floor(rand() * 8);
      const center = { lat: 17.42, lng: 78.44 };

      for (let i = 0; i < n; i += 1) {
        const lat = center.lat + (rand() - 0.5) * 0.025;
        const lng = center.lng + (rand() - 0.5) * 0.025;
        const attrs = { available: rand() > 0.2 };
        h3.insert(`d${i}`, lat, lng, attrs);
        bf.insert(`d${i}`, lat, lng, attrs);
      }

      // Apply random moves & removes to verify childCell maintenance
      for (let m = 0; m < 10; m += 1) {
        const id = `d${Math.floor(rand() * n)}`;
        if (rand() < 0.7) {
          const lat = center.lat + (rand() - 0.5) * 0.025;
          const lng = center.lng + (rand() - 0.5) * 0.025;
          h3.move(id, lat, lng);
          bf.move(id, lat, lng);
        } else {
          h3.remove(id);
          bf.remove(id);
        }
      }

      const qLat = center.lat + (rand() - 0.5) * 0.03;
      const qLng = center.lng + (rand() - 0.5) * 0.03;
      const filter = rand() > 0.5 ? (a) => a.available : undefined;

      const h3Out = h3.knn(qLat, qLng, k, filter);
      const bfOut = bf.knn(qLat, qLng, k, filter);
      expect(h3Out.results.map((r) => r.id)).toEqual(bfOut.results.map((r) => r.id));
    }
  }, 20000);
});
