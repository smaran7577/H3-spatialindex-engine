import { BruteForce, DEFAULT_BBOX, H3Grid, SquareGrid, createProjector } from './src/index.js';

/** Deterministic Mulberry32 PRNG for reproducible terminal output. */
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const n = 5000;
const k = 5;
const queryLat = 17.425;
const queryLng = 78.445;

const rand = makeRng(1337);
const { areaKm2 } = createProjector(DEFAULT_BBOX);
const autoCellSizeKm = Math.sqrt((areaKm2 * 2.5) / n);

const bruteEu = new BruteForce({ metric: 'euclidean', bbox: DEFAULT_BBOX });
const bruteGc = new BruteForce({ metric: 'greatCircle', bbox: DEFAULT_BBOX });
const square = new SquareGrid({ cellSize: autoCellSizeKm, bbox: DEFAULT_BBOX });
const h3 = new H3Grid({ expectedDrivers: n, bbox: DEFAULT_BBOX });

for (let i = 0; i < n; i += 1) {
  const id = `drv-${i}`;
  const lat = DEFAULT_BBOX.minLat + rand() * (DEFAULT_BBOX.maxLat - DEFAULT_BBOX.minLat);
  const lng = DEFAULT_BBOX.minLng + rand() * (DEFAULT_BBOX.maxLng - DEFAULT_BBOX.minLng);
  const attrs = { type: 'bike', available: true };
  bruteEu.insert(id, lat, lng, attrs);
  bruteGc.insert(id, lat, lng, attrs);
  square.insert(id, lat, lng, attrs);
  h3.insert(id, lat, lng, attrs);
}

const resBrute = bruteGc.knn(queryLat, queryLng, k);
const resBruteEu = bruteEu.knn(queryLat, queryLng, k);
const resSquare = square.knn(queryLat, queryLng, k);
const resH3 = h3.knn(queryLat, queryLng, k);

const ids = (res) => res.results.map((r) => r.id).join(', ');
const allAgree = ids(resBrute) === ids(resSquare) && ids(resBrute) === ids(resH3);
const exactMetricParity =
  ids(resSquare) === ids(resBruteEu) && ids(resH3) === ids(resBrute);

console.log(`RideGrid Engine Demo (n = ${n}, k = ${k}, query = (${queryLat}, ${queryLng}))`);
console.log(`SquareGrid cellSize = ${autoCellSizeKm.toFixed(3)} km | H3Grid res = ${h3.res}`);
console.log('------------------------------------------------------------------------');

for (const [name, res] of [
  ['BruteForce', resBrute],
  ['SquareGrid', resSquare],
  ['H3Grid    ', resH3],
]) {
  const pct = ((res.stats.pointsMeasured / n) * 100).toFixed(2);
  console.log(
    `${name} | rings=${res.stats.rings} | cellsChecked=${res.stats.cellsChecked} | pointsMeasured=${res.stats.pointsMeasured}/${n} (${pct}%) | ids=[${ids(res)}]`
  );
}

console.log('------------------------------------------------------------------------');
console.log(`All three engines agree on nearest ${k} IDs: ${allAgree ? 'YES' : 'NO'}`);
console.log(`Exact parity with respective BruteForce baselines: ${exactMetricParity ? 'YES' : 'NO'}`);
