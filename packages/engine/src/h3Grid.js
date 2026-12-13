import {
  UNITS,
  cellToBoundary,
  cellToLatLng,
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
   * @param {number} [options.hotspotThreshold=64] Refine coarse cells exceeding T drivers into res+1 children.
   */
  constructor(options = {}) {
    const {
      res,
      expectedDrivers = 1000,
      bbox = DEFAULT_BBOX,
      maxRing,
      safetyFactor = 1.2,
      hotspotThreshold = 64,
    } = options;

    this.bbox = bbox;
    this.res = res !== undefined ? res : chooseH3Resolution(expectedDrivers, bbox);
    if (!Number.isInteger(this.res) || this.res < 0 || this.res > 15) {
      throw new Error(`H3 resolution must be an integer in [0, 15], got ${this.res}`);
    }

    this.safetyFactor = safetyFactor;
    this.hotspotThreshold = hotspotThreshold;
    this.childRes = Math.min(15, this.res + 1);
    this.edgeLengthM = getHexagonEdgeLengthAvg(this.res, UNITS.m);
    this.childEdgeLengthM = getHexagonEdgeLengthAvg(this.childRes, UNITS.m);
    // Conservative upper bound on any child hexagon's circumradius (center-to-vertex)
    // accounting for spherical icosahedral distortion (~16% max).
    this.childMaxRadiusM = 1.4 * this.childEdgeLengthM;

    // Default maxRing covers the bounding-box diagonal comfortably.
    const { widthKm, heightKm } = createProjector(bbox);
    const diagM = Math.hypot(widthKm, heightKm) * 1000;
    this.maxRing = maxRing ?? Math.max(50, Math.ceil(diagM / (0.8 * this.edgeLengthM)) + 5);

    /** @type {Map<string, Set<string>>} */
    this.cells = new Map();
    /** @type {Map<string, Map<string, Set<string>>>} Crowded coarse cells refined into res+1 sub-buckets */
    this.refinedCells = new Map();
    /** @type {Map<string, { id: string, lat: number, lng: number, cell: string, childCell: string|null, attrs: object }>} */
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

  /** @private */
  _addToChildCell(coarseCell, childCell, id) {
    const subMap = this.refinedCells.get(coarseCell);
    if (!subMap) return;
    let bucket = subMap.get(childCell);
    if (!bucket) {
      bucket = new Set();
      subMap.set(childCell, bucket);
    }
    bucket.add(id);
  }

  /** @private */
  _removeFromChildCell(coarseCell, childCell, id) {
    if (!childCell) return;
    const subMap = this.refinedCells.get(coarseCell);
    if (!subMap) return;
    const bucket = subMap.get(childCell);
    if (!bucket) return;
    bucket.delete(id);
    if (bucket.size === 0) {
      subMap.delete(childCell);
    }
  }

  /**
   * Promote a crowded coarse cell (> hotspotThreshold drivers) to also index
   * its drivers at res + 1 so knn can skip distant child hexagons inside hotspots.
   * Stored per coarse cell because H3 aperture-7 child hexagons overlap parent borders.
   * @private
   */
  _maybeRefineCell(cell) {
    if (this.res >= 15 || this.refinedCells.has(cell)) return;
    const bucket = this.cells.get(cell);
    if (!bucket || bucket.size <= this.hotspotThreshold) return;

    const subMap = new Map();
    this.refinedCells.set(cell, subMap);
    for (const id of bucket) {
      const driver = this.drivers.get(id);
      const childCell = latLngToCell(driver.lat, driver.lng, this.childRes);
      driver.childCell = childCell;
      this._addToChildCell(cell, childCell, id);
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
      this._removeFromChildCell(existing.cell, existing.childCell, id);
    }
    const cell = latLngToCell(lat, lng, this.res);
    this._addToCell(cell, id);

    let childCell = null;
    if (this.refinedCells.has(cell)) {
      childCell = latLngToCell(lat, lng, this.childRes);
      this._addToChildCell(cell, childCell, id);
    }

    this.drivers.set(id, { id, lat, lng, cell, childCell, attrs });
    this._maybeRefineCell(cell);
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
    this._removeFromChildCell(existing.cell, existing.childCell, id);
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

    const prevCell = driver.cell;
    const nextCell = latLngToCell(lat, lng, this.res);
    if (nextCell !== prevCell) {
      this._removeFromCell(prevCell, id);
      this._removeFromChildCell(prevCell, driver.childCell, id);
      this._addToCell(nextCell, id);
      driver.cell = nextCell;
      driver.childCell = null;
    }

    if (this.refinedCells.has(nextCell)) {
      const nextChild = latLngToCell(lat, lng, this.childRes);
      if (nextChild !== driver.childCell) {
        this._removeFromChildCell(nextCell, driver.childCell, id);
        this._addToChildCell(nextCell, nextChild, id);
        driver.childCell = nextChild;
      }
    }

    driver.lat = lat;
    driver.lng = lng;
    this._maybeRefineCell(nextCell);
    return true;
  }

  /**
   * Update an existing driver's attributes in O(1).
   * @param {string} id
   * @param {object} attrs
   * @returns {boolean}
   */
  setAttrs(id, attrs) {
    const driver = this.drivers.get(id);
    if (!driver) return false;
    driver.attrs = { ...driver.attrs, ...attrs };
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

    const scanBucket = (bucket) => {
      for (const id of bucket) {
        const driver = this.drivers.get(id);
        if (filter && !filter(driver.attrs)) {
          continue;
        }
        const dist = h3GreatCircleDistance([lat, lng], [driver.lat, driver.lng], UNITS.m);
        pointsMeasured += 1;
        candidates.push({ id, dist });
      }
    };

    const scanRefinedCell = (coarseCell) => {
      // Descend into res+1 sub-buckets stored for this crowded cell, ordered by
      // triangle-inequality lower bound so distant child hexes are pruned.
      const subMap = this.refinedCells.get(coarseCell);
      const populated = [];
      for (const [child, cBucket] of subMap.entries()) {
        if (cBucket.size === 0) continue;
        const [cLat, cLng] = cellToLatLng(child);
        const centerDist = h3GreatCircleDistance([lat, lng], [cLat, cLng], UNITS.m);
        const minPossibleDist = Math.max(0, centerDist - this.childMaxRadiusM);
        populated.push({ cBucket, minPossibleDist });
      }
      populated.sort((a, b) => a.minPossibleDist - b.minPossibleDist);

      let kthBound = Infinity;
      if (candidates.length >= k) {
        candidates.sort(compareCandidates);
        kthBound = candidates[k - 1].dist;
      }

      for (let i = 0; i < populated.length; i += 1) {
        if (populated[i].minPossibleDist > kthBound) {
          break;
        }
        cellsChecked += 1;
        scanBucket(populated[i].cBucket);
        if (candidates.length >= k) {
          candidates.sort(compareCandidates);
          kthBound = candidates[k - 1].dist;
        }
      }
    };

    for (let r = 0; r <= this.maxRing; r += 1) {
      rings += 1;
      const ring = this._ringCells(origin, r);

      for (const cell of ring) {
        cellsChecked += 1;
        const bucket = this.cells.get(cell);
        if (!bucket) continue;

        driversSeen += bucket.size;
        if (this.refinedCells.has(cell)) {
          scanRefinedCell(cell);
        } else {
          scanBucket(bucket);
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
