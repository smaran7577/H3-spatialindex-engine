import {
  DEFAULT_BBOX,
  createProjector,
  euclideanDistance,
  greatCircleDistance,
} from './geo.js';

/**
 * BruteForce k-NN baseline engine.
 * Scans every driver in memory, applies the optional filter, measures distance,
 * sorts, and returns the nearest k drivers. Used as the ground-truth oracle
 * to verify SquareGrid and H3Grid and to benchmark speedup.
 */
export class BruteForce {
  /**
   * @param {object} [options]
   * @param {'greatCircle'|'euclidean'|'cartesian'} [options.metric='greatCircle']
   *   - 'greatCircle': haversine distance in metres (matches H3Grid)
   *   - 'euclidean': Euclidean distance on locally projected km (matches SquareGrid geo adapter)
   *   - 'cartesian': raw Euclidean distance treating (lat, lng) as (x, y)
   * @param {{ minLat: number, maxLat: number, minLng: number, maxLng: number }} [options.bbox]
   */
  constructor(options = {}) {
    const { metric = 'greatCircle', bbox = DEFAULT_BBOX } = options;
    if (metric !== 'greatCircle' && metric !== 'euclidean' && metric !== 'cartesian') {
      throw new Error(`Unsupported metric: ${metric}`);
    }

    this.metric = metric;
    this.projector = createProjector(bbox);
    /** @type {Map<string, { id: string, lat: number, lng: number, x: number, y: number, attrs: object }>} */
    this.drivers = new Map();
  }

  /** @returns {number} Number of indexed drivers */
  get size() {
    return this.drivers.size;
  }

  /**
   * Insert (or overwrite) a driver in the index.
   * Time complexity: O(1) average (single Map insertion).
   *
   * @param {string} id
   * @param {number} lat
   * @param {number} lng
   * @param {object} [attrs]
   */
  insert(id, lat, lng, attrs = {}) {
    const { x, y } = this.metric === 'euclidean' ? this.projector.project(lat, lng) : { x: lat, y: lng };
    this.drivers.set(id, { id, lat, lng, x, y, attrs });
  }

  /**
   * Remove a driver by id.
   * Time complexity: O(1) average (single Map deletion).
   *
   * @param {string} id
   * @returns {boolean} True if the driver existed and was removed
   */
  remove(id) {
    return this.drivers.delete(id);
  }

  /**
   * Update an existing driver's coordinates.
   * Time complexity: O(1) average (Map lookup + field update).
   *
   * @param {string} id
   * @param {number} lat
   * @param {number} lng
   * @returns {boolean} True if driver existed and was updated
   */
  move(id, lat, lng) {
    const driver = this.drivers.get(id);
    if (!driver) return false;

    driver.lat = lat;
    driver.lng = lng;
    if (this.metric === 'euclidean') {
      const { x, y } = this.projector.project(lat, lng);
      driver.x = x;
      driver.y = y;
    } else {
      driver.x = lat;
      driver.y = lng;
    }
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
   * Measure distance between a query point and a stored driver using the configured metric.
   * @private
   */
  _distanceTo(queryLat, queryLng, queryX, queryY, driver) {
    if (this.metric === 'greatCircle') {
      return greatCircleDistance(queryLat, queryLng, driver.lat, driver.lng);
    }
    return euclideanDistance(queryX, queryY, driver.x, driver.y);
  }

  /**
   * Find the k nearest drivers matching an optional attribute filter.
   * Time complexity: O(n log n) due to full scan of n drivers plus sorting all
   * matching candidates (no spatial pruning).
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

    const { x: queryX, y: queryY } =
      this.metric === 'euclidean' ? this.projector.project(lat, lng) : { x: lat, y: lng };

    /** @type {Array<{ id: string, dist: number }>} */
    const candidates = [];
    let pointsMeasured = 0;

    for (const driver of this.drivers.values()) {
      // Apply predicate before measuring distance so filtered drivers are skipped early.
      if (filter && !filter(driver.attrs)) {
        continue;
      }
      const dist = this._distanceTo(lat, lng, queryX, queryY, driver);
      pointsMeasured += 1;
      candidates.push({ id: driver.id, dist });
    }

    // Break exact distance ties deterministically by id so all engines match identically.
    candidates.sort((a, b) => a.dist - b.dist || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    return {
      results: candidates.slice(0, k),
      stats: {
        cellsChecked: 0,
        pointsMeasured,
        rings: 0,
      },
    };
  }
}
