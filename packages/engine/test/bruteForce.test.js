import { describe, expect, it } from 'vitest';
import { BruteForce } from '../src/bruteForce.js';

describe('BruteForce engine', () => {
  it('returns k nearest drivers sorted ascending (cartesian mode)', () => {
    const engine = new BruteForce({ metric: 'cartesian' });
    engine.insert('A', 2, 2, { type: 'bike', available: true });
    engine.insert('B', 5, 8, { type: 'cab', available: true });
    engine.insert('C', 15, 3, { type: 'bike', available: true });
    engine.insert('D', 22, 22, { type: 'auto', available: false });
    engine.insert('E', 3, 15, { type: 'bike', available: true });

    const { results, stats } = engine.knn(4, 4, 2);

    expect(results.map((r) => r.id)).toEqual(['A', 'B']);
    expect(results[0].dist).toBeCloseTo(Math.hypot(2, 2), 6); // ~2.828
    expect(results[1].dist).toBeCloseTo(Math.hypot(1, 4), 6); // ~4.123
    expect(stats).toEqual({ cellsChecked: 0, pointsMeasured: 5, rings: 0 });
  });

  it('supports greatCircle and projected euclidean metrics on lat/lng', () => {
    const gc = new BruteForce({ metric: 'greatCircle' });
    const eu = new BruteForce({ metric: 'euclidean' });

    const drivers = [
      ['d1', 17.40, 78.40],
      ['d2', 17.41, 78.41],
      ['d3', 17.50, 78.55],
    ];
    for (const [id, lat, lng] of drivers) {
      gc.insert(id, lat, lng);
      eu.insert(id, lat, lng);
    }

    const gcRes = gc.knn(17.401, 78.401, 2);
    const euRes = eu.knn(17.401, 78.401, 2);

    expect(gcRes.results.map((r) => r.id)).toEqual(['d1', 'd2']);
    expect(euRes.results.map((r) => r.id)).toEqual(['d1', 'd2']);
    // greatCircle returns metres, euclidean returns kilometres
    expect(gcRes.results[0].dist).toBeGreaterThan(100);
    expect(euRes.results[0].dist).toBeCloseTo(gcRes.results[0].dist / 1000, 1);
  });

  it('applies filter predicate before measuring distances', () => {
    const engine = new BruteForce({ metric: 'cartesian' });
    engine.insert('d1', 1, 1, { type: 'cab', available: true, rating: 4.9 });
    engine.insert('d2', 2, 2, { type: 'bike', available: false, rating: 4.8 });
    engine.insert('d3', 5, 5, { type: 'bike', available: true, rating: 4.5 });
    engine.insert('d4', 10, 10, { type: 'bike', available: true, rating: 4.2 });

    const { results, stats } = engine.knn(
      0,
      0,
      2,
      (attrs) => attrs.type === 'bike' && attrs.available
    );

    expect(results.map((r) => r.id)).toEqual(['d3', 'd4']);
    expect(stats.pointsMeasured).toBe(2);
  });

  it('supports move, remove, and overwriting existing id', () => {
    const engine = new BruteForce({ metric: 'cartesian' });
    engine.insert('d1', 0, 0);
    engine.insert('d2', 10, 10);
    expect(engine.size).toBe(2);

    // Overwrite d2 closer to (0, 0)
    engine.insert('d2', 1, 0);
    expect(engine.size).toBe(2);

    // Move d1 far away
    expect(engine.move('d1', 50, 50)).toBe(true);
    expect(engine.move('missing', 0, 0)).toBe(false);

    expect(engine.knn(0, 0, 1).results.map((r) => r.id)).toEqual(['d2']);

    expect(engine.remove('d2')).toBe(true);
    expect(engine.remove('d2')).toBe(false);
    expect(engine.size).toBe(1);
    expect(engine.knn(0, 0, 2).results.map((r) => r.id)).toEqual(['d1']);
  });

  it('handles edge cases: k <= 0, empty index, k > n, duplicate coords, invalid metric', () => {
    const engine = new BruteForce({ metric: 'cartesian' });
    expect(engine.knn(0, 0, 3)).toEqual({
      results: [],
      stats: { cellsChecked: 0, pointsMeasured: 0, rings: 0 },
    });

    engine.insert('b', 3, 3);
    engine.insert('a', 3, 3);

    expect(engine.knn(0, 0, 0).results).toEqual([]);
    expect(engine.knn(0, 0, -1).results).toEqual([]);

    // k > n returns all available drivers, deterministic tie-breaking by id
    const all = engine.knn(0, 0, 10);
    expect(all.results.map((r) => r.id)).toEqual(['a', 'b']);

    expect(() => new BruteForce({ metric: 'manhattan' })).toThrow(/Unsupported metric/);
  });
});
