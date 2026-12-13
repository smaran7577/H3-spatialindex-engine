import { DEFAULT_BBOX, createProjector, euclideanDistance } from './geo.js';

/**
 * Clamp an integer index into [min, max].
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clampInt(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Deterministic candidate comparator: nearest distance first, breaking exact
 * distance ties by id so grid results match BruteForce identically.
 */
function compareCandidates(a, b) {
  return a.dist - b.dist || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Cartesian core of SquareGrid operating in plain (x, y) units.
 * Exposed directly so planar examples (and the placement-interview stop rule)
 * can be unit-tested without lat/lng projection noise.
 */
export class SquareGridCartesian {
  /**
   * @param {object} options
   * @param {number} options.cellSize Side length of each square cell (in x/y units)
   * @param {number} [options.size] Square map extent [0, size] x [0, size]
   * @param {number} [options.width] Map width in x units (defaults to options.size)
   * @param {number} [options.height] Map height in y units (defaults to options.size)
   */
  constructor(options) {
    const { cellSize, size, width = size, height = size } = options ?? {};
    if (!(cellSize > 0)) {
      throw new Error(`cellSize must be positive, got ${cellSize}`);
    }
    if (!(width > 0) || !(height > 0)) {
      throw new Error(`Map width and height must be positive, got ${width}x${height}`);
    }

    this.cs = cellSize;
    this.width = width;
    this.height = height;
    this.gridWidth = Math.ceil(width / cellSize);
    this.gridHeight = Math.ceil(height / cellSize);
    // Stride G >= gridHeight ensures cellKey = cellX * G + cellY never collides
    // for any valid cell (0 <= cellX < gridWidth, 0 <= cellY < gridHeight).
    this.G = Math.max(this.gridWidth, this.gridHeight);

    /** @type {Map<number, Set<string>>} */
    this.cells = new Map();
    /** @type {Map<string, { id: string, x: number, y: number, cellKey: number, attrs: object }>} */
    this.drivers = new Map();
  }

  /** @returns {number} Number of indexed drivers */
  get size() {
    return this.drivers.size;
  }

  /**
   * Compute clamped grid cell indices (cellX, cellY) and flat integer key.
   * Clamping keeps points on the far border (e.g. x === width) inside valid cells.
   * @private
   */
  _cellFor(x, y) {
    const cellX = clampInt(Math.floor(x / this.cs), 0, this.gridWidth - 1);
    const cellY = clampInt(Math.floor(y / this.cs), 0, this.gridHeight - 1);
    return { cellX, cellY, cellKey: cellX * this.G + cellY };
  }

  /**
   * Add a driver id to a cell bucket, creating the Set if needed.
   * @private
   */
  _addToCell(cellKey, id) {
    let bucket = this.cells.get(cellKey);
    if (!bucket) {
      bucket = new Set();
      this.cells.set(cellKey, bucket);
    }
    bucket.add(id);
  }

  /**
   * Remove a driver id from a cell bucket and prune empty buckets.
   * @private
   */
  _removeFromCell(cellKey, id) {
    const bucket = this.cells.get(cellKey);
    if (!bucket) return;
    bucket.delete(id);
    if (bucket.size === 0) {
      this.cells.delete(cellKey);
    }
  }

  /**
   * Insert (or overwrite) a driver at Cartesian coordinates (x, y).
   * Time complexity: O(1) average (two hash Map updates + Set insert).
   *
   * @param {string} id
   * @param {number} x
   * @param {number} y
   * @param {object} [attrs]
   */
  insert(id, x, y, attrs = {}) {
    const existing = this.drivers.get(id);
    if (existing) {
      this._removeFromCell(existing.cellKey, id);
    }
    const { cellKey } = this._cellFor(x, y);
    this._addToCell(cellKey, id);
    this.drivers.set(id, { id, x, y, cellKey, attrs });
  }

  /**
   * Remove a driver from both the driver map and its cell bucket.
   * Time complexity: O(1) average.
   *
   * @param {string} id
   * @returns {boolean}
   */
  remove(id) {
    const existing = this.drivers.get(id);
    if (!existing) return false;
    this._removeFromCell(existing.cellKey, id);
    this.drivers.delete(id);
    return true;
  }

  /**
   * Move an existing driver to new (x, y) coordinates.
   * Only updates cell Sets when the driver actually crosses a cell boundary.
   * Time complexity: O(1) average.
   *
   * @param {string} id
   * @param {number} x
   * @param {number} y
   * @returns {boolean}
   */
  move(id, x, y) {
    const driver = this.drivers.get(id);
    if (!driver) return false;

    const { cellKey: nextKey } = this._cellFor(x, y);
    if (nextKey !== driver.cellKey) {
      this._removeFromCell(driver.cellKey, id);
      this._addToCell(nextKey, id);
      driver.cellKey = nextKey;
    }
    driver.x = x;
    driver.y = y;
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
   * Find the k nearest drivers to Cartesian point (x, y) via ring expansion.
   * Time complexity: O(m log m) where m is the number of drivers in the rings
   * visited before the safe-radius stop rule triggers (O(1) per cell for
   * uniformly distributed drivers when k is small), vs O(n log n) for BruteForce.
   *
   * @param {number} x
   * @param {number} y
   * @param {number} k
   * @param {(attrs: object) => boolean} [filter]
   * @returns {{ results: Array<{ id: string, dist: number }>, stats: { cellsChecked: number, pointsMeasured: number, rings: number } }}
   */
  knn(x, y, k, filter) {
    if (k <= 0 || this.drivers.size === 0) {
      return {
        results: [],
        stats: { cellsChecked: 0, pointsMeasured: 0, rings: 0 },
      };
    }

    const cs = this.cs;
    const cx = Math.floor(x / cs);
    const cy = Math.floor(y / cs);

    /** @type {Array<{ id: string, dist: number }>} */
    const candidates = [];
    let cellsChecked = 0;
    let pointsMeasured = 0;
    let rings = 0;

    const scanCell = (cellX, cellY) => {
      cellsChecked += 1;
      const bucket = this.cells.get(cellX * this.G + cellY);
      if (!bucket) return;

      for (const id of bucket) {
        const driver = this.drivers.get(id);
        if (filter && !filter(driver.attrs)) {
          continue;
        }
        const dist = euclideanDistance(x, y, driver.x, driver.y);
        pointsMeasured += 1;
        candidates.push({ id, dist });
      }
    };

    for (let r = 0; ; r += 1) {
      rings += 1;

      if (r === 0) {
        if (cx >= 0 && cx < this.gridWidth && cy >= 0 && cy < this.gridHeight) {
          scanCell(cx, cy);
        }
      } else {
        // Visit ONLY the border cells of ring r, clamped to valid map bounds.
        const minX = Math.max(0, cx - r);
        const maxX = Math.min(this.gridWidth - 1, cx + r);
        const minY = Math.max(0, cy - r + 1);
        const maxY = Math.min(this.gridHeight - 1, cy + r - 1);

        // Top and bottom rows of ring r (including corners)
        const bottomY = cy - r;
        if (bottomY >= 0 && bottomY < this.gridHeight) {
          for (let ix = minX; ix <= maxX; ix += 1) {
            scanCell(ix, bottomY);
          }
        }
        const topY = cy + r;
        if (topY >= 0 && topY < this.gridHeight) {
          for (let ix = minX; ix <= maxX; ix += 1) {
            scanCell(ix, topY);
          }
        }

        // Left and right columns of ring r (excluding corners already scanned)
        const leftX = cx - r;
        if (leftX >= 0 && leftX < this.gridWidth) {
          for (let iy = minY; iy <= maxY; iy += 1) {
            scanCell(leftX, iy);
          }
        }
        const rightX = cx + r;
        if (rightX >= 0 && rightX < this.gridWidth) {
          for (let iy = minY; iy <= maxY; iy += 1) {
            scanCell(rightX, iy);
          }
        }
      }

      const coversWholeMap =
        cx - r <= 0 &&
        cx + r >= this.gridWidth - 1 &&
        cy - r <= 0 &&
        cy + r >= this.gridHeight - 1;

      if (candidates.length >= k) {
        candidates.sort(compareCandidates);
        const kthDist = candidates[k - 1].dist;

        // Every unseen driver is at least `safe` away, because it lies outside the
        // searched block. Having k candidates is NOT enough to stop.
        const safe = Math.min(
          x - (cx - r) * cs,
          (cx + r + 1) * cs - x,
          y - (cy - r) * cs,
          (cy + r + 1) * cs - y
        );

        if (kthDist <= safe || coversWholeMap) {
          break;
        }
      } else if (coversWholeMap) {
        break;
      }
    }

    candidates.sort(compareCandidates);
    return {
      results: candidates.slice(0, k),
      stats: { cellsChecked, pointsMeasured, rings },
    };
  }

  /**
   * Trace ring-by-ring expansion for visualization (Query Explainer).
   * Records cell coordinates, candidate k-th distance, and safe radius per ring.
   */
  explain(x, y, k, filter) {
    if (k <= 0 || this.drivers.size === 0) {
      return { results: [], stats: { cellsChecked: 0, pointsMeasured: 0, rings: 0 }, steps: [] };
    }

    const cs = this.cs;
    const cx = Math.floor(x / cs);
    const cy = Math.floor(y / cs);
    const candidates = [];
    const steps = [];
    let cellsChecked = 0;
    let pointsMeasured = 0;
    let rings = 0;

    for (let r = 0; ; r += 1) {
      rings += 1;
      const ringCells = [];

      const scanCell = (cellX, cellY) => {
        cellsChecked += 1;
        const bucket = this.cells.get(cellX * this.G + cellY);
        const count = bucket ? bucket.size : 0;
        ringCells.push({ cellX, cellY, count });
        if (!bucket) return;

        for (const id of bucket) {
          const driver = this.drivers.get(id);
          if (filter && !filter(driver.attrs)) continue;
          const dist = euclideanDistance(x, y, driver.x, driver.y);
          pointsMeasured += 1;
          candidates.push({ id, dist });
        }
      };

      if (r === 0) {
        if (cx >= 0 && cx < this.gridWidth && cy >= 0 && cy < this.gridHeight) {
          scanCell(cx, cy);
        }
      } else {
        const minX = Math.max(0, cx - r);
        const maxX = Math.min(this.gridWidth - 1, cx + r);
        const minY = Math.max(0, cy - r + 1);
        const maxY = Math.min(this.gridHeight - 1, cy + r - 1);

        const bottomY = cy - r;
        if (bottomY >= 0 && bottomY < this.gridHeight) {
          for (let ix = minX; ix <= maxX; ix += 1) scanCell(ix, bottomY);
        }
        const topY = cy + r;
        if (topY >= 0 && topY < this.gridHeight) {
          for (let ix = minX; ix <= maxX; ix += 1) scanCell(ix, topY);
        }
        const leftX = cx - r;
        if (leftX >= 0 && leftX < this.gridWidth) {
          for (let iy = minY; iy <= maxY; iy += 1) scanCell(leftX, iy);
        }
        const rightX = cx + r;
        if (rightX >= 0 && rightX < this.gridWidth) {
          for (let iy = minY; iy <= maxY; iy += 1) scanCell(rightX, iy);
        }
      }

      const coversWholeMap =
        cx - r <= 0 &&
        cx + r >= this.gridWidth - 1 &&
        cy - r <= 0 &&
        cy + r >= this.gridHeight - 1;

      candidates.sort(compareCandidates);
      const kthDist = candidates.length >= k ? candidates[k - 1].dist : null;
      const safe = Math.min(
        x - (cx - r) * cs,
        (cx + r + 1) * cs - x,
        y - (cy - r) * cs,
        (cy + r + 1) * cs - y
      );
      const stopped = (kthDist !== null && kthDist <= safe) || coversWholeMap;

      steps.push({
        ring: r,
        cells: ringCells,
        candidatesCount: candidates.length,
        pointsMeasuredSoFar: pointsMeasured,
        kthDist,
        safeRadius: Math.max(0, safe),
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

/**
 * Geo adapter for SquareGrid: projects (lat, lng) into local kilometres within
 * the configured city bounding box and delegates to SquareGridCartesian.
 */
export class SquareGrid {
  /**
   * @param {object} [options]
   * @param {number} [options.cellSize=1] Cell side length in kilometres
   * @param {{ minLat: number, maxLat: number, minLng: number, maxLng: number }} [options.bbox]
   */
  constructor(options = {}) {
    const { cellSize = 1, bbox = DEFAULT_BBOX } = options;
    this.projector = createProjector(bbox);
    this.core = new SquareGridCartesian({
      cellSize,
      width: this.projector.widthKm,
      height: this.projector.heightKm,
    });
  }

  /** @returns {number} Number of indexed drivers */
  get size() {
    return this.core.size;
  }

  /**
   * Insert a driver using WGS84 (lat, lng). Time complexity: O(1) average.
   */
  insert(id, lat, lng, attrs = {}) {
    const { x, y } = this.projector.project(lat, lng);
    this.core.insert(id, x, y, attrs);
  }

  /**
   * Remove a driver by id. Time complexity: O(1) average.
   */
  remove(id) {
    return this.core.remove(id);
  }

  /**
   * Move a driver to new (lat, lng). Time complexity: O(1) average.
   */
  move(id, lat, lng) {
    const { x, y } = this.projector.project(lat, lng);
    return this.core.move(id, x, y);
  }

  /**
   * Update an existing driver's attributes in O(1).
   */
  setAttrs(id, attrs) {
    return this.core.setAttrs(id, attrs);
  }

  /**
   * Find the k nearest drivers to (lat, lng), distances in kilometres.
   * Time complexity: O(m log m) on scanned candidates.
   */
  knn(lat, lng, k, filter) {
    const { x, y } = this.projector.project(lat, lng);
    return this.core.knn(x, y, k, filter);
  }

  /**
   * Trace ring-by-ring expansion with cell lat/lng polygons and metre distances.
   */
  explain(lat, lng, k, filter) {
    const { x, y } = this.projector.project(lat, lng);
    const out = this.core.explain(x, y, k, filter);
    const { cs } = this.core;

    const steps = out.steps.map((s) => ({
      ring: s.ring,
      cells: s.cells.map(({ cellX, cellY, count }) => {
        const x0 = cellX * cs;
        const y0 = cellY * cs;
        const sw = this.projector.unproject(x0, y0);
        const se = this.projector.unproject(x0 + cs, y0);
        const ne = this.projector.unproject(x0 + cs, y0 + cs);
        const nw = this.projector.unproject(x0, y0 + cs);
        return {
          id: `${cellX},${cellY}`,
          count,
          polygon: [
            [sw.lat, sw.lng],
            [se.lat, se.lng],
            [ne.lat, ne.lng],
            [nw.lat, nw.lng],
          ],
        };
      }),
      candidatesCount: s.candidatesCount,
      pointsMeasuredSoFar: s.pointsMeasuredSoFar,
      kthDistM: s.kthDist !== null ? Number((s.kthDist * 1000).toFixed(2)) : null,
      safeRadiusM: Number((s.safeRadius * 1000).toFixed(2)),
      stopped: s.stopped,
    }));

    return {
      results: out.results,
      stats: out.stats,
      steps,
    };
  }
}
