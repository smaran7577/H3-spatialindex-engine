import {
  UNITS,
  cellToBoundary,
  getHexagonAreaAvg,
  getHexagonEdgeLengthAvg,
  gridDisk,
  gridRingUnsafe,
  greatCircleDistance as h3GreatCircleDistance,
  latLngToCell,
} from 'h3-js';
import { DEFAULT_BBOX, createProjector } from './geo.js';

/**
 * Deterministic candidate comparator: nearest distance first, breaking exact
 * distance ties by id so H3Grid matches BruteForce identically.
 */
function compareCandidates(a, b) {
  return a.dist - b.dist || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Choose the H3 resolution (0..15) whose average hexagon area is closest to
 * `cityArea * 2.5 / n` (targeting ~2.5 drivers per cell).
 *
 * @param {number} n Expected number of drivers
 * @param {{ minLat: number, maxLat: number, minLng: number, maxLng: number }} [bbox]
 * @returns {number} H3 resolution in [0, 15]
 */
export function chooseH3Resolution(n, bbox = DEFAULT_BBOX) {
  const { areaKm2 } = createProjector(bbox);
  const safeN = Math.max(1, n);
  const wantedAreaKm2 = (areaKm2 * 2.5) / safeN;

  let bestRes = 0;
  let bestDiff = Infinity;
  for (let res = 0; res <= 15; res += 1) {
    const avgArea = getHexagonAreaAvg(res, UNITS.km2);
    const diff = Math.abs(avgArea - wantedAreaKm2);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestRes = res;
    }
  }
  return bestRes;
}

/**
 * Ring-expansion k-NN spatial index backed by Uber H3 hexagonal cells.
 * h3-js supplies cell math only; ring expansion, stop rule, and k-selection
 * are implemented explicitly here.
 */
export class H3Grid {
  /**
   * @param {object} [options]
   * @param {number} [options.res] Explicit H3 resolution (0..15). If omitted, autotuned from expectedDrivers & bbox.
   * @param {number} [options.expectedDrivers=1000] Used by autotuner when res is omitted.
   * @param {{ minLat: number, maxLat: number, minLng: number, maxLng: number }} [options.bbox]
   * @param {number} [options.maxRing] Safety cap on ring expansion.
   * @param {number} [options.safetyFactor=1.2] Multiplier in safe(r) = safetyFactor * (r - 1) * e.
   */
  constructor(options = {}) {
    const {
      res,
      expectedDrivers = 1000,
      bbox = DEFAULT_BBOX,
      maxRing,
      safetyFactor = 1.2,
    } = options;

    this.bbox = bbox;
    this.res = res !== undefined ? res : chooseH3Resolution(expectedDrivers, bbox);
    if (!Number.isInteger(this.res) || this.res < 0 || this.res > 15) {
      throw new Error(`H3 resolution must be an integer in [0, 15], got ${this.res}`);
    }

    this.safetyFactor = safetyFactor;
    this.edgeLengthM = getHexagonEdgeLengthAvg(this.res, UNITS.m);

    // Default maxRing covers the bounding-box diagonal comfortably.
    const { widthKm, heightKm } = createProjector(bbox);
    const diagM = Math.hypot(widthKm, heightKm) * 1000;
    this.maxRing = maxRing ?? Math.max(50, Math.ceil(diagM / (0.8 * this.edgeLengthM)) + 5);

    /** @type {Map<string, Set<string>>} */
    this.cells = new Map();
    /** @type {Map<string, { id: string, lat: number, lng: number, cell: string, attrs: object }>} */
    this.drivers = new Map();
  }

  /** @returns {number} Number of indexed drivers */
  get size() {
    return this.drivers.size;
  }

  /** @private */
  _addToCell(cell, id) {
    let bucket = this.cells.get(cell);
    if (!bucket) {
      bucket = new Set();
      this.cells.set(cell, bucket);
    }
    bucket.add(id);
  }

  /** @private */
  _removeFromCell(cell, id) {
    const bucket = this.cells.get(cell);
    if (!bucket) return;
    bucket.delete(id);
    if (bucket.size === 0) {
      this.cells.delete(cell);
    }
  }

  /**
   * Insert (or overwrite) a driver at WGS84 (lat, lng).
   * Time complexity: O(1) average (single latLngToCell hash + Map/Set update).
   *
   * @param {string} id
   * @param {number} lat
   * @param {number} lng
   * @param {object} [attrs]
   */
  insert(id, lat, lng, attrs = {}) {
    const existing = this.drivers.get(id);
    if (existing) {
      this._removeFromCell(existing.cell, id);
    }
    const cell = latLngToCell(lat, lng, this.res);
    this._addToCell(cell, id);
    this.drivers.set(id, { id, lat, lng, cell, attrs });
  }

  /**
   * Remove a driver by id.
   * Time complexity: O(1) average.
   *
   * @param {string} id
   * @returns {boolean}
   */
  remove(id) {
    const existing = this.drivers.get(id);
    if (!existing) return false;
    this._removeFromCell(existing.cell, id);
    this.drivers.delete(id);
    return true;
  }

  /**
   * Move an existing driver to new (lat, lng), updating cell membership only if
   * the driver crossed into a different H3 hexagon.
   * Time complexity: O(1) average.
   *
   * @param {string} id
   * @param {number} lat
   * @param {number} lng
   * @returns {boolean}
   */
  move(id, lat, lng) {
    const driver = this.drivers.get(id);
    if (!driver) return false;

    const nextCell = latLngToCell(lat, lng, this.res);
    if (nextCell !== driver.cell) {
      this._removeFromCell(driver.cell, id);
      this._addToCell(nextCell, id);
      driver.cell = nextCell;
    }
    driver.lat = lat;
    driver.lng = lng;
    return true;
  }

  /**
   * Return the H3 cells in ring `r` around `origin`.
   * Uses fast `gridRingUnsafe` and falls back to `gridDisk(r) \ gridDisk(r-1)`
   * if a pentagon distortion is encountered.
   * @private
   */
  _ringCells(origin, r) {
    if (r === 0) return [origin];
    try {
      return gridRingUnsafe(origin, r);
    } catch {
      const prevDisk = new Set(gridDisk(origin, r - 1));
      return gridDisk(origin, r).filter((cell) => !prevDisk.has(cell));
    }
  }

  /**
   * Return polygon boundary coordinates ([lat, lng][]) for all populated cells,
   * used by the server/UI cell overlay.
   */
  getPopulatedCells() {
    const out = [];
    for (const [cell, ids] of this.cells.entries()) {
      out.push({
        id: cell,
        count: ids.size,
        polygon: cellToBoundary(cell),
      });
    }
    return out;
  }

  /**
   * Find the k nearest drivers to (lat, lng) in metres using H3 ring expansion.
   * Time complexity: O(m log m) where m is the number of drivers inside the rings
   * visited before the safe-radius stop rule triggers (or all n drivers if a rare
   * filter requires scanning across the whole map).
   *
   * @param {number} lat
   * @param {number} lng
   * @param {number} k
   * @param {(attrs: object) => boolean} [filter]
   * @returns {{ results: Array<{ id: string, dist: number }>, stats: { cellsChecked: number, pointsMeasured: number, rings: number } }}
   */
  knn(lat, lng, k, filter) {
    if (k <= 0 || this.drivers.size === 0) {
      return {
        results: [],
        stats: { cellsChecked: 0, pointsMeasured: 0, rings: 0 },
      };
    }

    const origin = latLngToCell(lat, lng, this.res);
    /** @type {Array<{ id: string, dist: number }>} */
    const candidates = [];
    let cellsChecked = 0;
    let pointsMeasured = 0;
    let driversSeen = 0;
    let rings = 0;

    for (let r = 0; r <= this.maxRing; r += 1) {
      rings += 1;
      const ring = this._ringCells(origin, r);

      for (const cell of ring) {
        cellsChecked += 1;
        const bucket = this.cells.get(cell);
        if (!bucket) continue;

        driversSeen += bucket.size;
        for (const id of bucket) {
          const driver = this.drivers.get(id);
          if (filter && !filter(driver.attrs)) {
            continue;
          }
          const dist = h3GreatCircleDistance([lat, lng], [driver.lat, driver.lng], UNITS.m);
          pointsMeasured += 1;
          candidates.push({ id, dist });
        }
      }

      // Stop immediately once every driver in the index has been visited.
      if (driversSeen >= this.drivers.size) {
        break;
      }

      if (candidates.length >= k) {
        candidates.sort(compareCandidates);
        const kthDist = candidates[k - 1].dist;

        // Every unseen driver in ring r+1 or farther is at least safe(r) away:
        // safe(r) = 1.5*(r+1)*e_min - 2*e_max = 1.2*(r-1)*e (for 0.8e / 1.2e bounds).
        const safe = this.safetyFactor * (r - 1) * this.edgeLengthM;
        if (kthDist <= safe) {
          break;
        }
      }
    }

    candidates.sort(compareCandidates);
    return {
      results: candidates.slice(0, k),
      stats: { cellsChecked, pointsMeasured, rings },
    };
  }

  /**
   * Trace H3 ring-by-ring expansion with cell polygons, k-th distance, and safe radius.
   */
  explain(lat, lng, k, filter) {
    if (k <= 0 || this.drivers.size === 0) {
      return { results: [], stats: { cellsChecked: 0, pointsMeasured: 0, rings: 0 }, steps: [] };
    }

    const origin = latLngToCell(lat, lng, this.res);
    const candidates = [];
    const steps = [];
    let cellsChecked = 0;
    let pointsMeasured = 0;
    let driversSeen = 0;
    let rings = 0;

    for (let r = 0; r <= this.maxRing; r += 1) {
      rings += 1;
      const ring = this._ringCells(origin, r);
      const ringCells = [];

      for (const cell of ring) {
        cellsChecked += 1;
        const bucket = this.cells.get(cell);
        const count = bucket ? bucket.size : 0;
        ringCells.push({
          id: cell,
          count,
          polygon: cellToBoundary(cell),
        });
        if (!bucket) continue;

        driversSeen += bucket.size;
        for (const id of bucket) {
          const driver = this.drivers.get(id);
          if (filter && !filter(driver.attrs)) continue;
          const dist = h3GreatCircleDistance([lat, lng], [driver.lat, driver.lng], UNITS.m);
          pointsMeasured += 1;
          candidates.push({ id, dist });
        }
      }

      candidates.sort(compareCandidates);
      const kthDistM = candidates.length >= k ? Number(candidates[k - 1].dist.toFixed(2)) : null;
      const safeRadiusM = Number(
        Math.max(0, this.safetyFactor * (r - 1) * this.edgeLengthM).toFixed(2)
      );
      const stopped =
        driversSeen >= this.drivers.size ||
        (kthDistM !== null && kthDistM <= safeRadiusM) ||
        r === this.maxRing;

      steps.push({
        ring: r,
        cells: ringCells,
        candidatesCount: candidates.length,
        pointsMeasuredSoFar: pointsMeasured,
        kthDistM,
        safeRadiusM,
        stopped,
      });

      if (stopped) break;
    }

    return {
      results: candidates.slice(0, k),
      stats: { cellsChecked, pointsMeasured, rings },
      steps,
    };
  }
}
