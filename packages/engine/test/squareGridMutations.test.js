import { describe, expect, it } from 'vitest';
import { BruteForce } from '../src/bruteForce.js';
import { DEFAULT_BBOX } from '../src/geo.js';
import { SquareGrid, SquareGridCartesian } from '../src/squareGrid.js';

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('SquareGrid — remove, move, and filter predicate', () => {
  it('removes drivers cleanly and prunes empty cell buckets', () => {
    const grid = new SquareGridCartesian({ cellSize: 10, size: 30 });
    grid.insert('d1', 2, 2);
    grid.insert('d2', 25, 25);
    expect(grid.size).toBe(2);
    expect(grid.cells.size).toBe(2);

    expect(grid.remove('d1')).toBe(true);
    expect(grid.remove('d1')).toBe(false);
    expect(grid.size).toBe(1);
    expect(grid.cells.size).toBe(1);

    const res = grid.knn(2, 2, 2);
    expect(res.results.map((r) => r.id)).toEqual(['d2']);

    expect(grid.remove('d2')).toBe(true);
    expect(grid.size).toBe(0);
    expect(grid.cells.size).toBe(0);
    expect(grid.knn(2, 2, 2).results).toEqual([]);
  });

  it('moves drivers both within a cell and across cell boundaries', () => {
    const grid = new SquareGridCartesian({ cellSize: 10, size: 30 });
    grid.insert('d1', 2, 2, { type: 'bike', available: true });
    grid.insert('d2', 25, 25, { type: 'bike', available: true });

    expect(grid.move('missing', 5, 5)).toBe(false);

    // Move within same cell (0, 0)
    expect(grid.move('d1', 8, 8)).toBe(true);
    expect(grid.cells.size).toBe(2);
    expect(grid.knn(8, 8, 1).results[0].dist).toBe(0);

    // Move across boundary from (0, 0) to (1, 1); old cell (0, 0) must be pruned
    expect(grid.move('d1', 15, 15)).toBe(true);
    expect(grid.cells.size).toBe(2);
    expect(grid.knn(15, 15, 1).results[0].id).toBe('d1');
    expect(grid.knn(2, 2, 1).results[0].dist).toBeCloseTo(Math.hypot(13, 13), 8);
  });

  it('applies filter before counting candidates so crowded non-matching cells do not stop early', () => {
    const grid = new SquareGridCartesian({ cellSize: 10, size: 40 });
    const bf = new BruteForce({ metric: 'cartesian' });

    // Put 5 unavailable drivers right next to query (5, 5) in cell (0, 0)
    for (let i = 0; i < 5; i += 1) {
      const attrs = { type: 'bike', available: false, rating: 4.9 };
      grid.insert(`busy${i}`, 4 + i * 0.2, 5, attrs);
      bf.insert(`busy${i}`, 4 + i * 0.2, 5, attrs);
    }

    // Matching drivers sit in outer rings
    const matching = [
      ['ok1', 14, 5, { type: 'bike', available: true, rating: 4.5 }],
      ['ok2', 26, 26, { type: 'bike', available: true, rating: 4.8 }],
      ['cab1', 6, 6, { type: 'cab', available: true, rating: 5.0 }],
    ];
    for (const [id, x, y, attrs] of matching) {
      grid.insert(id, x, y, attrs);
      bf.insert(id, x, y, attrs);
    }

    const filter = (attrs) => attrs.available && attrs.type === 'bike';
    const gridRes = grid.knn(5, 5, 2, filter);
    const bfRes = bf.knn(5, 5, 2, filter);

    expect(gridRes.results).toEqual(bfRes.results);
    expect(gridRes.results.map((r) => r.id)).toEqual(['ok1', 'ok2']);
    // Only the 2 matching drivers in visited cells were measured
    expect(gridRes.stats.pointsMeasured).toBe(2);
  });

  it('matches BruteForce under interleaved insert, move, remove, and filtered knn (geo adapter)', () => {
    const rand = makeRng(424242);
    const sq = new SquareGrid({ cellSize: 1.5, bbox: DEFAULT_BBOX });
    const bf = new BruteForce({ metric: 'euclidean', bbox: DEFAULT_BBOX });
    const types = ['bike', 'auto', 'cab'];

    const randomCoords = () => ({
      lat: DEFAULT_BBOX.minLat + rand() * (DEFAULT_BBOX.maxLat - DEFAULT_BBOX.minLat),
      lng: DEFAULT_BBOX.minLng + rand() * (DEFAULT_BBOX.maxLng - DEFAULT_BBOX.minLng),
    });

    const ids = [];
    for (let i = 0; i < 60; i += 1) {
      const id = `drv-${i}`;
      const { lat, lng } = randomCoords();
      const attrs = {
        type: types[i % types.length],
        available: rand() > 0.25,
        rating: 3.5 + rand() * 1.5,
      };
      sq.insert(id, lat, lng, attrs);
      bf.insert(id, lat, lng, attrs);
      ids.push(id);
    }

    for (let step = 0; step < 400; step += 1) {
      const op = rand();
      const id = ids[Math.floor(rand() * ids.length)];

      if (op < 0.35) {
        const { lat, lng } = randomCoords();
        expect(sq.move(id, lat, lng)).toBe(bf.move(id, lat, lng));
      } else if (op < 0.5) {
        expect(sq.remove(id)).toBe(bf.remove(id));
      } else if (op < 0.65) {
        const { lat, lng } = randomCoords();
        const attrs = {
          type: types[Math.floor(rand() * types.length)],
          available: rand() > 0.2,
          rating: 4.0 + rand(),
        };
        sq.insert(id, lat, lng, attrs);
        bf.insert(id, lat, lng, attrs);
      } else {
        const { lat, lng } = randomCoords();
        const k = 1 + Math.floor(rand() * 6);
        const wantType = types[Math.floor(rand() * types.length)];
        const filter = rand() > 0.4 ? (a) => a.available && a.type === wantType : undefined;

        const sqRes = sq.knn(lat, lng, k, filter);
        const bfRes = bf.knn(lat, lng, k, filter);
        expect(sqRes.results.length).toBe(bfRes.results.length);
        for (let i = 0; i < bfRes.results.length; i += 1) {
          expect(sqRes.results[i].id).toBe(bfRes.results[i].id);
          expect(sqRes.results[i].dist).toBeCloseTo(bfRes.results[i].dist, 10);
        }
      }
    }
  });
});
