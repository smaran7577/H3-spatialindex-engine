import { readFileSync } from 'node:fs';
import {
  BruteForce,
  DEFAULT_BBOX,
  H3Grid,
  SquareGrid,
  batchMatch,
  chooseH3Resolution,
  createProjector,
  dispatchRank,
} from '@ridegrid/engine';
import { CITIES, DEFAULT_CITY_ID, generateDrivers, getCity, stepDrivers } from '@ridegrid/sim';

/**
 * In-memory spatial index state shared by Express routes and the WebSocket hub.
 */
export class RideGridState {
  /**
   * @param {object} [options]
   * @param {string} [options.cityId='nyc']
   * @param {{ minLat: number, maxLat: number, minLng: number, maxLng: number }} [options.bbox]
   */
  constructor(options = {}) {
    this.cityId = options.cityId ?? DEFAULT_CITY_ID;
    this.city = getCity(this.cityId);
    this.bbox = options.bbox ?? this.city.bbox;
    this.projector = createProjector(this.bbox);
    this.layout = 'uniform';
    /** @type {Map<string, { id: string, lat: number, lng: number, attrs: object }>} */
    this.drivers = new Map();
    this.cellSizeKm = 1.0;
    this.h3Res = 8;

    this.bruteGc = new BruteForce({ metric: 'greatCircle', bbox: this.bbox });
    this.bruteEu = new BruteForce({ metric: 'euclidean', bbox: this.bbox });
    this.square = new SquareGrid({ cellSize: this.cellSizeKm, bbox: this.bbox });
    this.h3 = new H3Grid({ res: this.h3Res, bbox: this.bbox });
  }

  /**
   * Seed the in-memory index from a local JSON file.
   * @param {string} filePath
   */
  loadFromJsonFile(filePath) {
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    this.replaceDrivers(raw, { layout: 'uniform' });
  }

  /**
   * Switch active city configuration and re-seed drivers if requested.
   */
  setCity(cityId, { reseed = true, n, layout } = {}) {
    this.cityId = cityId;
    this.city = getCity(cityId);
    this.bbox = this.city.bbox;
    this.projector = createProjector(this.bbox);
    if (reseed) {
      return this.seed({
        n: n ?? Math.max(100, this.drivers.size || 1000),
        layout: layout ?? this.layout,
        cityId,
      });
    }
    return { city: this.cityId, bbox: this.bbox };
  }

  /**
   * Regenerate drivers using the simulator and rebuild all engines.
   */
  seed({ n = 1000, layout = 'uniform', cityId, cellSizeKm, h3Res, seed = 42 } = {}) {
    if (cityId && cityId !== this.cityId) {
      this.cityId = cityId;
      this.city = getCity(cityId);
      this.bbox = this.city.bbox;
      this.projector = createProjector(this.bbox);
    }
    const generated = generateDrivers({
      count: n,
      layout,
      cityId: this.cityId,
      seed,
    });
    return this.replaceDrivers(generated, { layout, cellSizeKm, h3Res });
  }

  /**
   * Replace all drivers and rebuild all engines with tuned (or explicit) params.
   */
  replaceDrivers(driverList, { layout = 'uniform', cellSizeKm, h3Res } = {}) {
    this.layout = layout;
    this.drivers.clear();
    for (const d of driverList) {
      this.drivers.set(d.id, {
        id: d.id,
        lat: d.lat,
        lng: d.lng,
        attrs: {
          type: d.attrs?.type ?? 'bike',
          available: d.attrs?.available ?? true,
          rating: d.attrs?.rating ?? 4.7,
          idleSeconds: d.attrs?.idleSeconds ?? 60,
        },
      });
    }

    const n = Math.max(1, this.drivers.size);
    this.cellSizeKm =
      cellSizeKm ?? Number(Math.sqrt((this.projector.areaKm2 * 2.5) / n).toFixed(3));
    this.h3Res = h3Res ?? chooseH3Resolution(n, this.bbox);

    this.bruteGc = new BruteForce({ metric: 'greatCircle', bbox: this.bbox });
    this.bruteEu = new BruteForce({ metric: 'euclidean', bbox: this.bbox });
    this._rebuildSquare(this.cellSizeKm);
    this._rebuildH3(this.h3Res);

    for (const d of this.drivers.values()) {
      this.bruteGc.insert(d.id, d.lat, d.lng, d.attrs);
      this.bruteEu.insert(d.id, d.lat, d.lng, d.attrs);
    }

    return {
      n: this.drivers.size,
      layout: this.layout,
      cellSizeKm: this.cellSizeKm,
      h3Res: this.h3Res,
    };
  }

  _rebuildSquare(cellSizeKm) {
    this.cellSizeKm = cellSizeKm;
    this.square = new SquareGrid({ cellSize: cellSizeKm, bbox: this.bbox });
    for (const d of this.drivers.values()) {
      this.square.insert(d.id, d.lat, d.lng, d.attrs);
    }
  }

  _rebuildH3(res) {
    this.h3Res = res;
    this.h3 = new H3Grid({ res, bbox: this.bbox });
    for (const d of this.drivers.values()) {
      this.h3.insert(d.id, d.lat, d.lng, d.attrs);
    }
  }

  /**
   * Insert or update a driver across all three engines.
   */
  upsertDriver({ id, lat, lng, type = 'bike', available = true, rating = 4.7, idleSeconds = 0 }) {
    const attrs = { type, available, rating, idleSeconds };
    const driver = { id, lat, lng, attrs };
    this.drivers.set(id, driver);
    this.bruteGc.insert(id, lat, lng, attrs);
    this.bruteEu.insert(id, lat, lng, attrs);
    this.square.insert(id, lat, lng, attrs);
    this.h3.insert(id, lat, lng, attrs);
    return driver;
  }

  /**
   * Move an existing driver in O(1) across all engines.
   */
  moveDriver(id, lat, lng) {
    const driver = this.drivers.get(id);
    if (!driver) return false;
    driver.lat = lat;
    driver.lng = lng;
    this.bruteGc.move(id, lat, lng);
    this.bruteEu.move(id, lat, lng);
    this.square.move(id, lat, lng);
    this.h3.move(id, lat, lng);
    return true;
  }

  /**
   * Advance a fraction of drivers by one simulation tick and apply O(1)
   * cell updates to SquareGrid and H3Grid, reporting measured moves/sec.
   */
  stepSimulation({ fraction = 0.2, maxStepDeg = 0.0005 } = {}) {
    const allDrivers = Array.from(this.drivers.values());
    const updates = stepDrivers(allDrivers, {
      bbox: this.bbox,
      fraction,
      maxStepDeg,
    });

    const t0 = process.hrtime.bigint();
    for (let i = 0; i < updates.length; i += 1) {
      const u = updates[i];
      this.square.move(u.id, u.lat, u.lng);
      this.h3.move(u.id, u.lat, u.lng);
    }
    const elapsedSec = Number(process.hrtime.bigint() - t0) / 1e9;

    // Keep BruteForce baselines in sync outside the grid move timing.
    for (let i = 0; i < updates.length; i += 1) {
      const u = updates[i];
      this.bruteGc.move(u.id, u.lat, u.lng);
      this.bruteEu.move(u.id, u.lat, u.lng);
    }

    const indexMovesPerSec =
      updates.length > 0 ? Math.round(updates.length / Math.max(1e-6, elapsedSec)) : 0;

    return {
      updates,
      movesCount: updates.length,
      indexMovesPerSec,
    };
  }

  /**
   * Run k-NN on the selected engine and cross-check against BruteForce.
   */
  queryNearest({ lat, lng, k = 5, type, available, engine = 'h3', cellSize, res }) {
    if (engine === 'square' && cellSize !== undefined && cellSize !== this.cellSizeKm) {
      this._rebuildSquare(cellSize);
    }
    if (engine === 'h3' && res !== undefined && res !== this.h3Res) {
      this._rebuildH3(res);
    }

    const filter =
      type || available !== undefined
        ? (attrs) => {
            if (type && attrs.type !== type) return false;
            if (available !== undefined && attrs.available !== available) return false;
            return true;
          }
        : undefined;

    const target =
      engine === 'brute' ? this.bruteGc : engine === 'square' ? this.square : this.h3;
    const baseline = engine === 'square' ? this.bruteEu : this.bruteGc;

    const t0 = process.hrtime.bigint();
    const out = target.knn(lat, lng, k, filter);
    const takenUs = Number(process.hrtime.bigint() - t0) / 1000;

    const b0 = process.hrtime.bigint();
    const bruteOut = baseline.knn(lat, lng, k, filter);
    const bruteTakenUs = Number(process.hrtime.bigint() - b0) / 1000;

    const enrich = (r) => {
      const d = this.drivers.get(r.id);
      return {
        id: r.id,
        dist: r.dist,
        lat: d?.lat,
        lng: d?.lng,
        attrs: d?.attrs,
      };
    };

    const agree =
      out.results.length === bruteOut.results.length &&
      out.results.every((r, idx) => r.id === bruteOut.results[idx].id);

    return {
      engine,
      unit: engine === 'square' ? 'km' : 'm',
      params: {
        cellSizeKm: this.cellSizeKm,
        h3Res: this.h3Res,
      },
      n: this.drivers.size,
      results: out.results.map(enrich),
      stats: out.stats,
      takenUs: Number(takenUs.toFixed(2)),
      brute: {
        stats: bruteOut.stats,
        takenUs: Number(bruteTakenUs.toFixed(2)),
        agree,
      },
    };
  }

  /**
   * Rank candidates using dispatch scoring (distance + rating/idle penalties) and filters.
   */
  dispatchNearest({
    lat,
    lng,
    k = 5,
    type,
    available = true,
    maxRadiusM = 5000,
    engine = 'h3',
    cellSize,
    res,
  }) {
    if (engine === 'square' && cellSize !== undefined && cellSize !== this.cellSizeKm) {
      this._rebuildSquare(cellSize);
    }
    if (engine === 'h3' && res !== undefined && res !== this.h3Res) {
      this._rebuildH3(res);
    }

    const target =
      engine === 'brute' ? this.bruteGc : engine === 'square' ? this.square : this.h3;

    const t0 = process.hrtime.bigint();
    const ranked = dispatchRank({
      engine: target,
      driverLookup: this.drivers,
      lat,
      lng,
      k,
      type,
      available,
      maxRadiusM,
    });
    const takenUs = Number(process.hrtime.bigint() - t0) / 1000;

    return {
      engine,
      unit: 'm',
      n: this.drivers.size,
      results: ranked.results,
      stats: ranked.stats,
      takenUs: Number(takenUs.toFixed(2)),
    };
  }

  /**
   * Batch match multiple simultaneous riders without double-booking any driver.
   */
  batchMatchRiders({ riders, engine = 'h3', available = true, maxRadiusM = 10000 }) {
    const target =
      engine === 'brute' ? this.bruteGc : engine === 'square' ? this.square : this.h3;
    const t0 = process.hrtime.bigint();
    const out = batchMatch({
      engine: target,
      driverLookup: this.drivers,
      riders,
      available,
      maxRadiusM,
    });
    const takenUs = Number(process.hrtime.bigint() - t0) / 1000;
    return {
      engine,
      takenUs: Number(takenUs.toFixed(2)),
      ...out,
    };
  }

  /**
   * Explain ring-by-ring search expansion for SquareGrid or H3Grid.
   */
  explainNearest({ lat, lng, k = 5, type, available, engine = 'h3', cellSize, res }) {
    if (engine === 'square' && cellSize !== undefined && cellSize !== this.cellSizeKm) {
      this._rebuildSquare(cellSize);
    }
    if (engine === 'h3' && res !== undefined && res !== this.h3Res) {
      this._rebuildH3(res);
    }

    const filter =
      type || available !== undefined
        ? (attrs) => {
            if (type && attrs.type !== type) return false;
            if (available !== undefined && attrs.available !== available) return false;
            return true;
          }
        : undefined;

    const target = engine === 'square' ? this.square : this.h3;
    const out = target.explain(lat, lng, k, filter);

    return {
      engine: engine === 'square' ? 'square' : 'h3',
      unit: engine === 'square' ? 'km' : 'm',
      params: { cellSizeKm: this.cellSizeKm, h3Res: this.h3Res },
      results: out.results.map((r) => {
        const d = this.drivers.get(r.id);
        return { id: r.id, dist: r.dist, lat: d?.lat, lng: d?.lng, attrs: d?.attrs };
      }),
      stats: out.stats,
      steps: out.steps,
    };
  }

  /**
   * Return populated cells and polygon bounds for map overlay rendering.
   */
  getCells(engine = 'h3') {
    if (engine === 'h3') {
      return this.h3.getPopulatedCells();
    }

    const { cs, G, cells } = this.square.core;
    const { unproject } = this.square.projector;
    const out = [];

    for (const [cellKey, ids] of cells.entries()) {
      const cellX = Math.floor(cellKey / G);
      const cellY = cellKey % G;
      const x0 = cellX * cs;
      const y0 = cellY * cs;
      const x1 = x0 + cs;
      const y1 = y0 + cs;

      const sw = unproject(x0, y0);
      const se = unproject(x1, y0);
      const ne = unproject(x1, y1);
      const nw = unproject(x0, y1);

      out.push({
        id: `${cellX},${cellY}`,
        count: ids.size,
        polygon: [
          [sw.lat, sw.lng],
          [se.lat, se.lng],
          [ne.lat, ne.lng],
          [nw.lat, nw.lng],
        ],
      });
    }
    return out;
  }

  /**
   * Return a plain array of drivers (for initial map hydration).
   */
  listDrivers(limit = 20000) {
    const out = [];
    for (const d of this.drivers.values()) {
      out.push(d);
      if (out.length >= limit) break;
    }
    return out;
  }
}
