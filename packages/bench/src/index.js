import {
  BruteForce,
  H3Grid,
  RedisGeoEngine,
  SquareGrid,
  chooseH3Resolution,
  createProjector,
} from '@ridegrid/engine';
import { CITIES, createRng, generateDrivers, generateQueries, stepDrivers } from '@ridegrid/sim';

function median(sorted) {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function summarizeSamples(samplesUs, pointsMeasuredSum, cellsCheckedSum, ringsSum, count) {
  const sorted = [...samplesUs].sort((a, b) => a - b);
  const sum = samplesUs.reduce((acc, v) => acc + v, 0);
  const meanUs = sum / count;
  const medianUs = median(sorted);
  const p95Us = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];

  return {
    meanUs: Number(meanUs.toFixed(2)),
    medianUs: Number(medianUs.toFixed(2)),
    p95Us: Number(p95Us.toFixed(2)),
    avgPointsMeasured: Number((pointsMeasuredSum / count).toFixed(2)),
    avgCellsChecked: Number((cellsCheckedSum / count).toFixed(2)),
    avgRings: Number((ringsSum / count).toFixed(2)),
  };
}

function assertExactParity(engine, brute, queries, k, label) {
  for (let i = 0; i < queries.length; i += 1) {
    const q = queries[i];
    const gIds = engine.knn(q.lat, q.lng, k).results.map((r) => r.id);
    const bIds = brute.knn(q.lat, q.lng, k).results.map((r) => r.id);
    if (gIds.length !== bIds.length || gIds.some((id, idx) => id !== bIds[idx])) {
      throw new Error(
        `Parity assertion failed for ${label} at query ${i} (${q.lat}, ${q.lng}): got [${gIds}], expected [${bIds}]`
      );
    }
  }
}

function measureQueries(engine, warmupQueries, timedQueries, k) {
  for (let i = 0; i < warmupQueries.length; i += 1) {
    engine.knn(warmupQueries[i].lat, warmupQueries[i].lng, k);
  }

  const samplesUs = new Array(timedQueries.length);
  let pointsMeasuredSum = 0;
  let cellsCheckedSum = 0;
  let ringsSum = 0;

  for (let i = 0; i < timedQueries.length; i += 1) {
    const q = timedQueries[i];
    const t0 = process.hrtime.bigint();
    const res = engine.knn(q.lat, q.lng, k);
    const t1 = process.hrtime.bigint();
    samplesUs[i] = Number(t1 - t0) / 1000;
    pointsMeasuredSum += res.stats.pointsMeasured;
    cellsCheckedSum += res.stats.cellsChecked;
    ringsSum += res.stats.rings;
  }

  return summarizeSamples(
    samplesUs,
    pointsMeasuredSum,
    cellsCheckedSum,
    ringsSum,
    timedQueries.length
  );
}

/**
 * Benchmark BruteForce, SquareGrid, and H3Grid on a single seeded dataset.
 */
export function benchmarkSize(options = {}) {
  const {
    n = 5000,
    k = 5,
    layout = 'uniform',
    cityId = 'nyc',
    queriesCount = 200,
    warmupCount = 30,
    bbox = CITIES[cityId]?.bbox ?? CITIES.nyc.bbox,
    cellSizeKm,
    h3Res,
    seed = 42,
    verifyParity = true,
  } = options;

  const drivers = generateDrivers({ count: n, layout, cityId, seed });
  const allQueries = generateQueries({ count: warmupCount + queriesCount, cityId, layout, seed: seed + 1 });
  const warmupQueries = allQueries.slice(0, warmupCount);
  const timedQueries = allQueries.slice(warmupCount);

  const { areaKm2 } = createProjector(bbox);
  const autoCellSizeKm = Number(Math.sqrt((areaKm2 * 2.5) / Math.max(1, n)).toFixed(4));
  const usedCellSizeKm = cellSizeKm ?? autoCellSizeKm;
  const usedH3Res = h3Res ?? chooseH3Resolution(n, bbox);

  const bruteEu = new BruteForce({ metric: 'euclidean', bbox });
  const bruteGc = new BruteForce({ metric: 'greatCircle', bbox });
  const square = new SquareGrid({ cellSize: usedCellSizeKm, bbox });
  const h3 = new H3Grid({ res: usedH3Res, bbox });

  for (const d of drivers) {
    bruteEu.insert(d.id, d.lat, d.lng, d.attrs);
    bruteGc.insert(d.id, d.lat, d.lng, d.attrs);
    square.insert(d.id, d.lat, d.lng, d.attrs);
    h3.insert(d.id, d.lat, d.lng, d.attrs);
  }

  if (verifyParity) {
    assertExactParity(square, bruteEu, timedQueries, k, `SquareGrid(n=${n}, layout=${layout})`);
    assertExactParity(h3, bruteGc, timedQueries, k, `H3Grid(n=${n}, layout=${layout})`);
  }

  const bruteEuStats = measureQueries(bruteEu, warmupQueries, timedQueries, k);
  const bruteGcStats = measureQueries(bruteGc, warmupQueries, timedQueries, k);
  const squareStats = measureQueries(square, warmupQueries, timedQueries, k);
  const h3Stats = measureQueries(h3, warmupQueries, timedQueries, k);

  const sqSpeedup = Number((bruteEuStats.meanUs / Math.max(0.01, squareStats.meanUs)).toFixed(2));
  const sqReductionPct = Number(
    ((1 - squareStats.meanUs / Math.max(0.01, bruteEuStats.meanUs)) * 100).toFixed(2)
  );
  const h3Speedup = Number((bruteGcStats.meanUs / Math.max(0.01, h3Stats.meanUs)).toFixed(2));
  const h3ReductionPct = Number(
    ((1 - h3Stats.meanUs / Math.max(0.01, bruteGcStats.meanUs)) * 100).toFixed(2)
  );

  return {
    n,
    k,
    layout,
    queriesCount,
    parityVerified: verifyParity,
    params: {
      cellSizeKm: usedCellSizeKm,
      h3Res: usedH3Res,
    },
    bruteForceEuclidean: bruteEuStats,
    bruteForceGreatCircle: bruteGcStats,
    squareGrid: {
      ...squareStats,
      speedupVsBrute: sqSpeedup,
      latencyReductionPct: sqReductionPct,
    },
    h3Grid: {
      ...h3Stats,
      speedupVsBrute: h3Speedup,
      latencyReductionPct: h3ReductionPct,
    },
  };
}

/**
 * Run benchmarks across an array of driver counts (e.g. [1000, 5000, 20000]).
 */
export function runSizeBenchmarks(options = {}) {
  const { sizes = [1000, 5000, 20000], ...rest } = options;
  return sizes.map((n) => benchmarkSize({ ...rest, n }));
}

/**
 * Sweep SquareGrid cell sizes and H3 resolutions at a fixed driver count.
 */
export function runParameterSweeps(options = {}) {
  const {
    n = 20000,
    k = 5,
    layout = 'uniform',
    cityId = 'nyc',
    queriesCount = 200,
    bbox = CITIES[cityId]?.bbox ?? CITIES.nyc.bbox,
    cellSizesKm = [0.2, 0.35, 0.5, 1.0, 2.0, 4.0],
    h3Resolutions = [6, 7, 8, 9, 10],
    seed = 42,
  } = options;

  const drivers = generateDrivers({ count: n, layout, cityId, seed });
  const queries = generateQueries({ count: 30 + queriesCount, cityId, layout, seed: seed + 2 });
  const warmup = queries.slice(0, 30);
  const timed = queries.slice(30);

  const squareSweep = cellSizesKm.map((cellSizeKm) => {
    const sq = new SquareGrid({ cellSize: cellSizeKm, bbox });
    for (const d of drivers) sq.insert(d.id, d.lat, d.lng, d.attrs);
    const stats = measureQueries(sq, warmup, timed, k);
    return { cellSizeKm, ...stats };
  });

  const h3Sweep = h3Resolutions.map((res) => {
    const h3 = new H3Grid({ res, bbox });
    for (const d of drivers) h3.insert(d.id, d.lat, d.lng, d.attrs);
    const stats = measureQueries(h3, warmup, timed, k);
    return { res, ...stats };
  });

  return { n, layout, k, queriesCount, squareSweep, h3Sweep };
}

/**
 * Measure driver move() throughput (moves per second) for all three engines.
 */
export function runMoveThroughput(options = {}) {
  const { n = 20000, steps = 5, cityId = 'nyc', bbox = CITIES[cityId]?.bbox ?? CITIES.nyc.bbox, seed = 77 } = options;
  const drivers = generateDrivers({ count: n, layout: 'uniform', cityId, seed });
  const rand = createRng(seed + 10);

  // Pre-compute movement frames so timing measures only index updates.
  const frames = [];
  const working = drivers.map((d) => ({ ...d }));
  for (let s = 0; s < steps; s += 1) {
    frames.push(stepDrivers(working, { bbox, rand }));
  }

  const totalMoves = n * steps;
  const { areaKm2 } = createProjector(bbox);
  const autoCellSizeKm = Math.sqrt((areaKm2 * 2.5) / n);

  const brute = new BruteForce({ metric: 'greatCircle', bbox });
  const square = new SquareGrid({ cellSize: autoCellSizeKm, bbox });
  const h3 = new H3Grid({ expectedDrivers: n, bbox });

  for (const d of drivers) {
    brute.insert(d.id, d.lat, d.lng, d.attrs);
    square.insert(d.id, d.lat, d.lng, d.attrs);
    h3.insert(d.id, d.lat, d.lng, d.attrs);
  }

  const measureMoves = (engine) => {
    const t0 = process.hrtime.bigint();
    for (const updates of frames) {
      for (let i = 0; i < updates.length; i += 1) {
        const u = updates[i];
        engine.move(u.id, u.lat, u.lng);
      }
    }
    const elapsedSec = Number(process.hrtime.bigint() - t0) / 1e9;
    return {
      totalMoves,
      elapsedMs: Number((elapsedSec * 1000).toFixed(2)),
      movesPerSec: Math.round(totalMoves / Math.max(1e-6, elapsedSec)),
    };
  };

  return {
    n,
    steps,
    bruteForce: measureMoves(brute),
    squareGrid: measureMoves(square),
    h3Grid: measureMoves(h3),
  };
}

/**
 * Before/after clustered-data benchmark for H3 hotspot refinement (T=64 vs disabled).
 * Queries are sampled around the 3 hotspots (realistic surge-demand traffic).
 */
export function runHotspotBenchmark(options = {}) {
  const { n = 20000, k = 5, queriesCount = 200, cityId = 'nyc', bbox = CITIES[cityId]?.bbox ?? CITIES.nyc.bbox, seed = 42 } = options;
  const drivers = generateDrivers({ count: n, layout: 'clustered', cityId, seed });
  const rand = createRng(seed + 55);

  const latSpan = bbox.maxLat - bbox.minLat;
  const lngSpan = bbox.maxLng - bbox.minLng;
  const hotspots = CITIES[cityId]?.hotspots ?? [
    { lat: bbox.minLat + latSpan * 0.56, lng: bbox.minLng + lngSpan * 0.26 },
  ];

  const allQueries = [];
  for (let i = 0; i < 30 + queriesCount; i += 1) {
    const h = hotspots[i % hotspots.length];
    allQueries.push({
      lat: h.lat + (rand() - 0.5) * latSpan * 0.06,
      lng: h.lng + (rand() - 0.5) * lngSpan * 0.06,
    });
  }
  const warmup = allQueries.slice(0, 30);
  const timed = allQueries.slice(30);

  const res = chooseH3Resolution(n, bbox);
  const before = new H3Grid({ res, bbox, hotspotThreshold: Infinity });
  const after = new H3Grid({ res, bbox, hotspotThreshold: 64 });
  const brute = new BruteForce({ metric: 'greatCircle', bbox });

  for (const d of drivers) {
    before.insert(d.id, d.lat, d.lng, d.attrs);
    after.insert(d.id, d.lat, d.lng, d.attrs);
    brute.insert(d.id, d.lat, d.lng, d.attrs);
  }

  assertExactParity(after, brute, timed, k, `H3HotspotRefined(n=${n})`);

  const beforeStats = measureQueries(before, warmup, timed, k);
  const afterStats = measureQueries(after, warmup, timed, k);

  return {
    n,
    res,
    refinedCellCount: after.refinedCells.size,
    before: beforeStats,
    after: afterStats,
    speedupAfterVsBefore: Number(
      (beforeStats.meanUs / Math.max(0.01, afterStats.meanUs)).toFixed(2)
    ),
    pointsReductionPct: Number(
      ((1 - afterStats.avgPointsMeasured / Math.max(1, beforeStats.avgPointsMeasured)) * 100).toFixed(2)
    ),
  };
}

/**
 * Optional RedisGeoEngine benchmark for a single size (returns null if redis is null).
 */
export async function benchmarkRedisGeo({ redis, n = 5000, k = 5, layout = 'uniform', cityId = 'nyc', queriesCount = 50, seed = 42 } = {}) {
  if (!redis) return null;
  const drivers = generateDrivers({ count: n, layout, cityId, seed });
  const queries = generateQueries({ count: 5 + queriesCount, cityId, layout, seed: seed + 1 });
  const geo = new RedisGeoEngine({ redis, key: `ridegrid:bench:${n}` });
  await geo.clear();
  await geo.insertBatch(drivers);

  for (let i = 0; i < 5; i += 1) {
    await geo.knn(queries[i].lat, queries[i].lng, k);
  }

  const samplesUs = [];
  let pointsSum = 0;
  let cellsSum = 0;
  let ringsSum = 0;
  for (let i = 5; i < queries.length; i += 1) {
    const t0 = process.hrtime.bigint();
    const res = await geo.knn(queries[i].lat, queries[i].lng, k);
    samplesUs.push(Number(process.hrtime.bigint() - t0) / 1000);
    pointsSum += res.stats.pointsMeasured;
    cellsSum += res.stats.cellsChecked;
    ringsSum += res.stats.rings;
  }
  await geo.clear();
  return summarizeSamples(samplesUs, pointsSum, cellsSum, ringsSum, queriesCount);
}
