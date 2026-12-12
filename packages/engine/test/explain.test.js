import { describe, expect, it } from 'vitest';
import { DEFAULT_BBOX, H3Grid, SquareGrid } from '../src/index.js';

describe('Query Explainer (M5.1)', () => {
  it('traces ring-by-ring steps matching knn results for SquareGrid and H3Grid', () => {
    const sq = new SquareGrid({ cellSize: 2, bbox: DEFAULT_BBOX });
    const h3 = new H3Grid({ res: 8, bbox: DEFAULT_BBOX });

    const pts = [
      ['d1', 17.42, 78.44],
      ['d2', 17.425, 78.445],
      ['d3', 17.435, 78.455],
      ['d4', 17.48, 78.50],
    ];
    for (const [id, lat, lng] of pts) {
      sq.insert(id, lat, lng);
      h3.insert(id, lat, lng);
    }

    for (const engine of [sq, h3]) {
      const knnOut = engine.knn(17.422, 78.442, 2);
      const expOut = engine.explain(17.422, 78.442, 2);

      expect(expOut.results).toEqual(knnOut.results);
      expect(expOut.steps.length).toBe(knnOut.stats.rings);
      expect(expOut.steps.at(-1).stopped).toBe(true);
      expect(expOut.steps[0].cells[0].polygon.length).toBeGreaterThanOrEqual(4);
    }
  });
});
