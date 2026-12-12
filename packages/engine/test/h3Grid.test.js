import { describe, expect, it } from 'vitest';
import { BruteForce } from '../src/bruteForce.js';
import { DEFAULT_BBOX } from '../src/geo.js';
import { H3Grid, chooseH3Resolution } from '../src/h3Grid.js';

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomInBbox(rand, bbox = DEFAULT_BBOX) {
  return {
    lat: bbox.minLat + rand() * (bbox.maxLat - bbox.minLat),
    lng: bbox.minLng + rand() * (bbox.maxLng - bbox.minLng),
  };
}

function expectMatchesBruteForce(h3Res, bfRes) {
  expect(h3Res.results.length).toBe(bfRes.results.length);
  for (let i = 0; i < bfRes.results.length; i += 1) {
    expect(h3Res.results[i].id).toBe(bfRes.results[i].id);
    expect(h3Res.results[i].dist).toBeCloseTo(bfRes.results[i].dist, 5);
  }
}

describe('H3Grid — autotuner, mutations, and 1,500-trial fuzz parity', () => {
  it('autotunes H3 resolution targeting ~2.5 drivers per cell', () => {
    expect(chooseH3Resolution(100, DEFAULT_BBOX)).toBe(6);
    expect(chooseH3Resolution(1000, DEFAULT_BBOX)).toBe(8);
    expect(chooseH3Resolution(5000, DEFAULT_BBOX)).toBe(8);
    expect(chooseH3Resolution(20000, DEFAULT_BBOX)).toBe(9);
  });

  it('supports insert, move, remove, filter, and edge cases', () => {
    const h3 = new H3Grid({ res: 8, bbox: DEFAULT_BBOX });
    const bf = new BruteForce({ metric: 'greatCircle', bbox: DEFAULT_BBOX });

    expect(h3.knn(17.4, 78.4, 3).results).toEqual([]);

    const drivers = [
      ['d1', 17.35, 78.35, { type: 'bike', available: true }],
      ['d2', 17.42, 78.45, { type: 'cab', available: true }],
      ['d3', 17.421, 78.451, { type: 'bike', available: false }],
      ['d4', 17.50, 78.55, { type: 'bike', available: true }],
    ];
    for (const [id, lat, lng, attrs] of drivers) {
      h3.insert(id, lat, lng, attrs);
      bf.insert(id, lat, lng, attrs);
    }

    const bikeFilter = (a) => a.type === 'bike' && a.available;
    expectMatchesBruteForce(h3.knn(17.42, 78.45, 2, bikeFilter), bf.knn(17.42, 78.45, 2, bikeFilter));

    expect(h3.move('d4', 17.4205, 78.4505)).toBe(true);
    expect(bf.move('d4', 17.4205, 78.4505)).toBe(true);
    expect(h3.move('missing', 17.4, 78.4)).toBe(false);
    expectMatchesBruteForce(h3.knn(17.42, 78.45, 2, bikeFilter), bf.knn(17.42, 78.45, 2, bikeFilter));

    expect(h3.remove('d4')).toBe(true);
    expect(bf.remove('d4')).toBe(true);
    expect(h3.remove('d4')).toBe(false);
    expectMatchesBruteForce(h3.knn(17.42, 78.45, 5), bf.knn(17.42, 78.45, 5));
    expect(h3.knn(17.42, 78.45, 0).results).toEqual([]);
  });

  it('fuzzes 1,500 random datasets across resolutions 7, 8, 9, 10 with 0 mismatches', () => {
    const rand = makeRng(20260405);
    const resolutions = [7, 8, 9, 10];

    for (let trial = 0; trial < 1500; trial += 1) {
      const res = resolutions[trial % resolutions.length];
      const n = 1 + Math.floor(rand() * 70);
      const k = 1 + Math.floor(rand() * 12);

      const h3 = new H3Grid({ res, bbox: DEFAULT_BBOX });
      const bf = new BruteForce({ metric: 'greatCircle', bbox: DEFAULT_BBOX });

      for (let i = 0; i < n; i += 1) {
        const { lat, lng } = randomInBbox(rand);
        const attrs = { available: rand() > 0.2 };
        h3.insert(`d${i}`, lat, lng, attrs);
        bf.insert(`d${i}`, lat, lng, attrs);
      }

      const q = randomInBbox(rand);
      const filter = rand() > 0.5 ? (a) => a.available : undefined;

      expectMatchesBruteForce(h3.knn(q.lat, q.lng, k, filter), bf.knn(q.lat, q.lng, k, filter));
    }
  }, 20000);

  it('handles pentagon fallback cleanly near an H3 resolution-0 pentagon vertex', () => {
    // Near (10.5, 58.2) lies an icosahedron vertex / pentagon in H3.
    const bbox = { minLat: 10.0, maxLat: 11.0, minLng: 57.7, maxLng: 58.7 };
    const h3 = new H3Grid({ res: 7, bbox });
    const bf = new BruteForce({ metric: 'greatCircle', bbox });

    const rand = makeRng(7777);
    for (let i = 0; i < 40; i += 1) {
      const { lat, lng } = randomInBbox(rand, bbox);
      h3.insert(`p${i}`, lat, lng);
      bf.insert(`p${i}`, lat, lng);
    }

    for (let q = 0; q < 20; q += 1) {
      const pt = randomInBbox(rand, bbox);
      expectMatchesBruteForce(h3.knn(pt.lat, pt.lng, 5), bf.knn(pt.lat, pt.lng, 5));
    }
  });
});
