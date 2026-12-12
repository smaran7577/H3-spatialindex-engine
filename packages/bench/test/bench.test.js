import { describe, expect, it } from 'vitest';
import { benchmarkSize, runMoveThroughput, runParameterSweeps } from '../src/index.js';

describe('@ridegrid/bench', () => {
  it('verifies parity and computes latency, speedup, and reduction metrics', () => {
    const res = benchmarkSize({
      n: 500,
      k: 5,
      queriesCount: 30,
      warmupCount: 5,
      verifyParity: true,
    });

    expect(res.parityVerified).toBe(true);
    expect(res.squareGrid.avgPointsMeasured).toBeLessThan(500);
    expect(res.h3Grid.avgPointsMeasured).toBeLessThan(500);
    expect(res.squareGrid.speedupVsBrute).toBeGreaterThan(0);
    expect(res.h3Grid.speedupVsBrute).toBeGreaterThan(0);
  });

  it('runs parameter sweeps and move throughput cleanly', () => {
    const sweeps = runParameterSweeps({
      n: 300,
      queriesCount: 15,
      cellSizesKm: [1, 2],
      h3Resolutions: [7, 8],
    });
    expect(sweeps.squareSweep.length).toBe(2);
    expect(sweeps.h3Sweep.length).toBe(2);

    const moves = runMoveThroughput({ n: 200, steps: 2 });
    expect(moves.squareGrid.movesPerSec).toBeGreaterThan(0);
    expect(moves.h3Grid.movesPerSec).toBeGreaterThan(0);
  });
});
