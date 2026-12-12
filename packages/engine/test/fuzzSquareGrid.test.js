import { describe, expect, it } from 'vitest';
import { BruteForce } from '../src/bruteForce.js';
import { DEFAULT_BBOX } from '../src/geo.js';
import { SquareGrid, SquareGridCartesian } from '../src/squareGrid.js';

/** Fast deterministic Mulberry32 PRNG so fuzz runs are reproducible. */
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectMatchesBruteForce(gridRes, bfRes) {
  expect(gridRes.results.length).toBe(bfRes.results.length);
  for (let i = 0; i < bfRes.results.length; i += 1) {
    expect(gridRes.results[i].id).toBe(bfRes.results[i].id);
    expect(gridRes.results[i].dist).toBeCloseTo(bfRes.results[i].dist, 10);
  }
}

describe('SquareGrid — edge cases & 3,000-trial fuzz parity vs BruteForce', () => {
  it('fuzzes 2,500 random Cartesian datasets, queries, k values, and cell sizes', () => {
    const rand = makeRng(20261212);
    const cellSizes = [0.7, 1, 2.5, 5, 10, 17, 50];

    for (let trial = 0; trial < 2500; trial += 1) {
      const width = 10 + rand() * 90;
      const height = 10 + rand() * 90;
      const cellSize = cellSizes[trial % cellSizes.length];
      const n = Math.floor(rand() * 80); // includes n = 0 and small n < k
      const k = Math.floor(rand() * 15); // includes k = 0 and k > n

      const grid = new SquareGridCartesian({ cellSize, width, height });
      const bf = new BruteForce({ metric: 'cartesian' });

      for (let i = 0; i < n; i += 1) {
        const id = `d${i}`;
        const x = rand() * width;
        const y = rand() * height;
        grid.insert(id, x, y);
        bf.insert(id, x, y);
      }

      const qx = rand() * width;
      const qy = rand() * height;

      expectMatchesBruteForce(grid.knn(qx, qy, k), bf.knn(qx, qy, k));
    }
  });

  it('fuzzes 500 random geo-projected lat/lng datasets inside Hyderabad bbox', () => {
    const rand = makeRng(99887766);
    const cellSizesKm = [0.3, 0.8, 1.5, 4, 12];

    for (let trial = 0; trial < 500; trial += 1) {
      const cellSize = cellSizesKm[trial % cellSizesKm.length];
      const n = 5 + Math.floor(rand() * 60);
      const k = 1 + Math.floor(rand() * 10);

      const sq = new SquareGrid({ cellSize, bbox: DEFAULT_BBOX });
      const bf = new BruteForce({ metric: 'euclidean', bbox: DEFAULT_BBOX });

      for (let i = 0; i < n; i += 1) {
        const lat =
          DEFAULT_BBOX.minLat + rand() * (DEFAULT_BBOX.maxLat - DEFAULT_BBOX.minLat);
        const lng =
          DEFAULT_BBOX.minLng + rand() * (DEFAULT_BBOX.maxLng - DEFAULT_BBOX.minLng);
        sq.insert(`d${i}`, lat, lng);
        bf.insert(`d${i}`, lat, lng);
      }

      const qLat =
        DEFAULT_BBOX.minLat + rand() * (DEFAULT_BBOX.maxLat - DEFAULT_BBOX.minLat);
      const qLng =
        DEFAULT_BBOX.minLng + rand() * (DEFAULT_BBOX.maxLng - DEFAULT_BBOX.minLng);

      expectMatchesBruteForce(sq.knn(qLat, qLng, k), bf.knn(qLat, qLng, k));
    }
  });

  it('handles fewer than k drivers and k = 0', () => {
    const grid = new SquareGridCartesian({ cellSize: 5, size: 20 });
    const bf = new BruteForce({ metric: 'cartesian' });
    grid.insert('d1', 2, 2);
    grid.insert('d2', 18, 18);
    bf.insert('d1', 2, 2);
    bf.insert('d2', 18, 18);

    expectMatchesBruteForce(grid.knn(10, 10, 0), bf.knn(10, 10, 0));
    expectMatchesBruteForce(grid.knn(10, 10, 10), bf.knn(10, 10, 10));
  });

  it('handles queries and drivers on exact map borders and cell boundaries', () => {
    const grid = new SquareGridCartesian({ cellSize: 10, size: 30 });
    const bf = new BruteForce({ metric: 'cartesian' });

    const points = [
      ['b0', 0, 0],
      ['b1', 10, 0],
      ['b2', 10, 10],
      ['b3', 20, 20],
      ['b4', 30, 30],
      ['b5', 30, 0],
      ['b6', 0, 30],
    ];
    for (const [id, x, y] of points) {
      grid.insert(id, x, y);
      bf.insert(id, x, y);
    }

    const queries = [
      [0, 0],
      [10, 10],
      [20, 10],
      [30, 30],
      [30, 0],
      [0, 30],
      [15, 30],
    ];
    for (const [qx, qy] of queries) {
      for (const k of [1, 3, 7]) {
        expectMatchesBruteForce(grid.knn(qx, qy, k), bf.knn(qx, qy, k));
      }
    }
  });

  it('handles all drivers in one cell and duplicate positions', () => {
    const grid = new SquareGridCartesian({ cellSize: 10, size: 30 });
    const bf = new BruteForce({ metric: 'cartesian' });

    const pts = [
      ['d3', 5, 5],
      ['d1', 5, 5],
      ['d4', 5, 5],
      ['d2', 1, 1],
      ['d5', 9.9, 9.9],
    ];
    for (const [id, x, y] of pts) {
      grid.insert(id, x, y);
      bf.insert(id, x, y);
    }

    for (const q of [
      [5, 5],
      [0, 0],
      [9.99, 9.99],
      [25, 25],
    ]) {
      for (const k of [1, 2, 5]) {
        expectMatchesBruteForce(grid.knn(q[0], q[1], k), bf.knn(q[0], q[1], k));
      }
    }
  });
});
