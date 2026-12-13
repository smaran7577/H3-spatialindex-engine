import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  benchmarkRedisGeo,
  benchmarkSize,
  runHotspotBenchmark,
  runMoveThroughput,
  runParameterSweeps,
  runSizeBenchmarks,
} from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(__dirname, '../../../docs');

const sizes = [1000, 5000, 20000];
const k = 5;
const queriesCount = 200;

console.log('Running RideGrid NYC Benchmark Suite (verifying exact parity before timing)...\n');

const sizeResults = runSizeBenchmarks({
  sizes,
  k,
  cityId: 'nyc',
  layout: 'uniform',
  queriesCount,
  warmupCount: 40,
  verifyParity: true,
});

// Optional RedisGeo benchmark if Redis is running locally or via REDIS_URL
let redisClient = null;
try {
  const { default: Redis } = await import('ioredis');
  const probe = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
    lazyConnect: true,
    retryStrategy: () => null,
  });
  probe.on('error', () => {});
  await probe.connect();
  await probe.ping();
  redisClient = probe;
} catch {
  redisClient = null;
}

for (const r of sizeResults) {
  r.redisGeo = redisClient
    ? await benchmarkRedisGeo({ redis: redisClient, n: r.n, k, cityId: 'nyc', layout: 'uniform' })
    : null;
}
if (redisClient) await redisClient.quit();

const clustered20k = benchmarkSize({
  n: 20000,
  k,
  layout: 'clustered',
  queriesCount,
  warmupCount: 40,
  verifyParity: true,
});

const uniform20k = sizeResults.find((r) => r.n === 20000);
const sweeps = runParameterSweeps({ n: 20000, k, layout: 'uniform', queriesCount });
const moveThroughput = runMoveThroughput({ n: 20000, steps: 5 });
const hotspotBeforeAfter = runHotspotBenchmark({ n: 20000, k, queriesCount });

// Build CSV rows
const csvLines = [
  'dataset,n,k,layout,engine,param,mean_us,median_us,p95_us,avg_points_measured,avg_cells_checked,avg_rings,speedup_vs_brute,latency_reduction_pct',
];

const pushRow = (dataset, r, engineName, stats, param, speedup = 1, red = 0) => {
  csvLines.push(
    [
      dataset,
      r.n,
      r.k,
      r.layout,
      engineName,
      param,
      stats.meanUs,
      stats.medianUs,
      stats.p95Us,
      stats.avgPointsMeasured,
      stats.avgCellsChecked,
      stats.avgRings,
      speedup,
      red,
    ].join(',')
  );
};

for (const r of sizeResults) {
  pushRow('uniform_scaling', r, 'BruteForce(Euclidean)', r.bruteForceEuclidean, '-');
  pushRow('uniform_scaling', r, 'BruteForce(GreatCircle)', r.bruteForceGreatCircle, '-');
  pushRow(
    'uniform_scaling',
    r,
    'SquareGrid',
    r.squareGrid,
    `${r.params.cellSizeKm}km`,
    r.squareGrid.speedupVsBrute,
    r.squareGrid.latencyReductionPct
  );
  pushRow(
    'uniform_scaling',
    r,
    'H3Grid',
    r.h3Grid,
    `res${r.params.h3Res}`,
    r.h3Grid.speedupVsBrute,
    r.h3Grid.latencyReductionPct
  );
}

pushRow('layout_compare', clustered20k, 'BruteForce(GreatCircle)', clustered20k.bruteForceGreatCircle, '-');
pushRow(
  'layout_compare',
  clustered20k,
  'SquareGrid',
  clustered20k.squareGrid,
  `${clustered20k.params.cellSizeKm}km`,
  clustered20k.squareGrid.speedupVsBrute,
  clustered20k.squareGrid.latencyReductionPct
);
pushRow(
  'layout_compare',
  clustered20k,
  'H3Grid',
  clustered20k.h3Grid,
  `res${clustered20k.params.h3Res}`,
  clustered20k.h3Grid.speedupVsBrute,
  clustered20k.h3Grid.latencyReductionPct
);

const resumeBullet =
  `Built RideGrid, a spatial k-NN driver-matching engine in Node.js comparing BruteForce, ` +
  `SquareGrid, and Uber H3 hexagonal indexing (h3-js); achieved ` +
  `${uniform20k.squareGrid.speedupVsBrute}x speedup (${uniform20k.squareGrid.latencyReductionPct}% latency reduction) ` +
  `with SquareGrid and ${uniform20k.h3Grid.speedupVsBrute}x speedup (${uniform20k.h3Grid.latencyReductionPct}% latency reduction) ` +
  `with H3Grid at n=20,000 (k=5), measuring ~${uniform20k.squareGrid.avgPointsMeasured}–${uniform20k.h3Grid.avgPointsMeasured} ` +
  `drivers/query vs 20,000 while sustaining ${moveThroughput.h3Grid.movesPerSec.toLocaleString()}–${moveThroughput.squareGrid.movesPerSec.toLocaleString()} O(1) driver updates/sec.`;

const payload = {
  generatedAt: new Date().toISOString(),
  config: { sizes, k, queriesCount },
  sizeResults,
  layoutComparison20k: {
    uniform: uniform20k,
    clustered: clustered20k,
  },
  sweeps,
  moveThroughput,
  hotspotBeforeAfter,
  resumeBullet,
};

mkdirSync(docsDir, { recursive: true });
writeFileSync(path.join(docsDir, 'benchmark.json'), JSON.stringify(payload, null, 2));
writeFileSync(path.join(docsDir, 'benchmark.csv'), `${csvLines.join('\n')}\n`);

console.log('=== 1. Scaling Benchmark (Uniform Layout, k=5, 200 queries) ===');
console.table(
  sizeResults.flatMap((r) => [
    {
      n: r.n,
      Engine: 'BruteForce (GC)',
      Param: '-',
      'Mean (us)': r.bruteForceGreatCircle.meanUs,
      'Median (us)': r.bruteForceGreatCircle.medianUs,
      'Pts Measured': r.bruteForceGreatCircle.avgPointsMeasured,
      Speedup: '1.00x',
      'Reduction %': '0.00%',
    },
    {
      n: r.n,
      Engine: 'SquareGrid',
      Param: `${r.params.cellSizeKm} km`,
      'Mean (us)': r.squareGrid.meanUs,
      'Median (us)': r.squareGrid.medianUs,
      'Pts Measured': r.squareGrid.avgPointsMeasured,
      Speedup: `${r.squareGrid.speedupVsBrute}x`,
      'Reduction %': `${r.squareGrid.latencyReductionPct}%`,
    },
    {
      n: r.n,
      Engine: 'H3Grid',
      Param: `res ${r.params.h3Res}`,
      'Mean (us)': r.h3Grid.meanUs,
      'Median (us)': r.h3Grid.medianUs,
      'Pts Measured': r.h3Grid.avgPointsMeasured,
      Speedup: `${r.h3Grid.speedupVsBrute}x`,
      'Reduction %': `${r.h3Grid.latencyReductionPct}%`,
    },
  ])
);

console.log('\n=== 2. Uniform vs Clustered (3 Hotspots) at n=20,000 ===');
console.table([
  {
    Layout: 'uniform',
    'Square Mean (us)': uniform20k.squareGrid.meanUs,
    'Square Pts': uniform20k.squareGrid.avgPointsMeasured,
    'H3 Mean (us)': uniform20k.h3Grid.meanUs,
    'H3 Pts': uniform20k.h3Grid.avgPointsMeasured,
  },
  {
    Layout: 'clustered',
    'Square Mean (us)': clustered20k.squareGrid.meanUs,
    'Square Pts': clustered20k.squareGrid.avgPointsMeasured,
    'H3 Mean (us)': clustered20k.h3Grid.meanUs,
    'H3 Pts': clustered20k.h3Grid.avgPointsMeasured,
  },
]);

console.log('\n=== 3. SquareGrid Cell-Size Sweep (n=20,000) ===');
console.table(sweeps.squareSweep);

console.log('\n=== 4. H3Grid Resolution Sweep (n=20,000) ===');
console.table(sweeps.h3Sweep);

console.log('\n=== 5. Driver move() Throughput (n=20,000 x 5 steps) ===');
console.table([
  { Engine: 'BruteForce', ...moveThroughput.bruteForce },
  { Engine: 'SquareGrid', ...moveThroughput.squareGrid },
  { Engine: 'H3Grid', ...moveThroughput.h3Grid },
]);

console.log('\n=== 6. H3 Hotspot Refinement Before vs After (Clustered n=20,000, T=64) ===');
console.table([
  { Mode: 'Before (flat res 9)', ...hotspotBeforeAfter.before },
  { Mode: 'After (refined res 9->10)', ...hotspotBeforeAfter.after },
]);
console.log(
  `Refined crowded cells: ${hotspotBeforeAfter.refinedCellCount} | Speedup: ${hotspotBeforeAfter.speedupAfterVsBefore}x | Points measured reduction: ${hotspotBeforeAfter.pointsReductionPct}%`
);

console.log('\n=== Resume Bullet ===');
console.log(resumeBullet);
console.log(`\nSaved docs/benchmark.json and docs/benchmark.csv`);
