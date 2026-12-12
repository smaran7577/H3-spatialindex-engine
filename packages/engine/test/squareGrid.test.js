import { describe, expect, it } from 'vitest';
import { BruteForce } from '../src/bruteForce.js';
import { SquareGrid, SquareGridCartesian } from '../src/squareGrid.js';

function seedPdfDrivers(grid) {
  grid.insert('A', 2, 2);
  grid.insert('B', 5, 8);
  grid.insert('C', 15, 3);
  grid.insert('D', 22, 22);
  grid.insert('E', 3, 15);
}

describe('SquareGridCartesian — PDF examples', () => {
  it('Example 1: query (4, 4), k=2 returns [A, B] and stops after ring 1', () => {
    const grid = new SquareGridCartesian({ cellSize: 10, size: 30 });
    seedPdfDrivers(grid);

    const { results, stats } = grid.knn(4, 4, 2);

    expect(results.map((r) => r.id)).toEqual(['A', 'B']);
    expect(results[0].dist).toBeCloseTo(2.83, 2);
    expect(results[1].dist).toBeCloseTo(4.12, 2);
    // Ring 0 has A and B (k=2), but safe(r=0)=4 < 4.12 so it expands to ring 1 then stops.
    expect(stats.rings).toBe(2);
    expect(stats.cellsChecked).toBe(4);
    expect(stats.pointsMeasured).toBe(4); // D in (2, 2) is never scanned
  });

  it('Example 2: query (18, 2), k=2 returns [C, B] after rings 0, 1, and 2', () => {
    const grid = new SquareGridCartesian({ cellSize: 10, size: 30 });
    seedPdfDrivers(grid);

    const { results, stats } = grid.knn(18, 2, 2);

    expect(results.map((r) => r.id)).toEqual(['C', 'B']);
    expect(results[0].dist).toBeCloseTo(3.16, 2);
    expect(results[1].dist).toBeCloseTo(14.32, 2);
    // Ring 1 yields B (14.32), but safe(r=1)=12 < 14.32, so ring 2 is required.
    expect(stats.rings).toBe(3);
  });

  it('regression: naive "stop when candidates >= k" rule would fail on Exercise', () => {
    // Cell (0,0) holds both W(1,1) [dist 4.24] and X(3,4) [dist 1.00].
    // A naive rule stopping at ring 0 would wrongly return [X, W].
    // Because safe(r=0)=1 < 4.24, SquareGrid expands to ring 1 and finds Y(7,2) [dist 3.61].
    const grid = new SquareGridCartesian({ cellSize: 5, size: 15 });
    grid.insert('W', 1, 1);
    grid.insert('X', 3, 4);
    grid.insert('Y', 7, 2);
    grid.insert('Z', 9, 9);
    grid.insert('Q', 12, 1);

    const { results, stats } = grid.knn(4, 4, 2);

    expect(results.map((r) => r.id)).toEqual(['X', 'Y']);
    expect(results[0].dist).toBeCloseTo(1.0, 2);
    expect(results[1].dist).toBeCloseTo(3.61, 2);
    expect(stats.rings).toBe(2);
  });
});

describe('SquareGrid — geo adapter', () => {
  it('matches BruteForce euclidean results on projected lat/lng coordinates', () => {
    const sq = new SquareGrid({ cellSize: 2 });
    const bf = new BruteForce({ metric: 'euclidean' });

    const points = [
      ['d1', 17.36, 78.40],
      ['d2', 17.39, 78.45],
      ['d3', 17.44, 78.38],
      ['d4', 17.51, 78.55],
      ['d5', 17.40, 78.44],
    ];
    for (const [id, lat, lng] of points) {
      sq.insert(id, lat, lng);
      bf.insert(id, lat, lng);
    }

    const sqRes = sq.knn(17.405, 78.445, 3);
    const bfRes = bf.knn(17.405, 78.445, 3);

    expect(sqRes.results).toEqual(bfRes.results);
  });
});
