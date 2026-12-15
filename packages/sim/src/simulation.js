import {
  BruteForce,
  H3Grid,
  SquareGrid,
  createProjector,
  greatCircleDistance,
  scoreDispatchCandidate,
} from '@ridegrid/engine';
import { getCity } from './cities.js';
import { createRng, generateDrivers, sampleCityPoint } from './index.js';

export const DRIVER_STATES = Object.freeze({
  IDLE: 'IDLE',
  TO_PICKUP: 'TO_PICKUP',
  ON_TRIP: 'ON_TRIP',
});

export const REQUEST_STATES = Object.freeze({
  WAITING: 'WAITING',
  MATCHED: 'MATCHED',
  PICKED_UP: 'PICKED_UP',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
});

/**
 * Sample Poisson(lambda) arrivals using Knuth's algorithm.
 */
function samplePoisson(lambda, rand) {
  if (lambda <= 0) return 0;
  const L = Math.exp(-Math.min(lambda, 50));
  let k = 0;
  let p = 1;
  do {
    k += 1;
    p *= rand();
  } while (p > L);
  return k - 1;
}

/**
 * Advance a driver along a polyline path by `budgetM` metres.
 */
function advanceAlongPath(lat, lng, path, pathIndex, budgetM) {
  let curLat = lat;
  let curLng = lng;
  let idx = pathIndex;
  let remaining = budgetM;

  while (idx < path.length && remaining > 0) {
    const target = path[idx];
    const segDist = greatCircleDistance(curLat, curLng, target.lat, target.lng);
    if (segDist <= remaining) {
      curLat = target.lat;
      curLng = target.lng;
      remaining -= segDist;
      idx += 1;
    } else {
      const ratio = remaining / segDist;
      curLat += (target.lat - curLat) * ratio;
      curLng += (target.lng - curLng) * ratio;
      remaining = 0;
    }
  }

  return {
    lat: curLat,
    lng: curLng,
    pathIndex: idx,
    arrived: idx >= path.length,
  };
}

/**
 * Tick-based live ride-hailing simulation with driver/request state machines,
 * Poisson arrivals, dispatch scoring, and 1-in-10 BruteForce parity auditing.
 */
export class TripSimulation {
  constructor(options = {}) {
    const {
      cityId = 'nyc',
      driverCount = 1000,
      layout = 'uniform',
      rushHour = false,
      engineName = 'h3',
      k = 5,
      speed = 1,
      requestsPerMin = 120,
      maxRadiusM = 5000,
      waitTimeoutSec = 20,
      tickMs = 500,
      seed = 42,
    } = options;

    this.cityId = cityId;
    this.city = getCity(cityId);
    this.layout = layout;
    this.rushHour = rushHour;
    this.engineName = engineName;
    this.k = k;
    this.speed = speed;
    this.requestsPerMin = requestsPerMin;
    this.maxRadiusM = maxRadiusM;
    this.waitTimeoutSec = waitTimeoutSec;
    this.tickMs = tickMs;
    this.rand = createRng(seed);

    this.simTimeSec = 0;
    this.reqSeq = 0;

    /** @type {Map<string, object>} */
    this.drivers = new Map();
    /** @type {Map<string, object>} */
    this.requests = new Map();
    /** @type {Array<object>} */
    this.recentTrips = [];

    this.metrics = {
      totalRequests: 0,
      matches: 0,
      cancellations: 0,
      completedTrips: 0,
      waitTimeSumSec: 0,
      recentWaitTimesSec: [],
      activeLatencyUs: 0,
      bruteLatencyUs: 0,
      parityChecks: 0,
      parityMismatches: 0,
    };

    this._initEnginesAndDrivers(driverCount, options.drivers);
  }

  _buildEngine(name, n) {
    const bbox = this.city.bbox;
    if (name === 'brute') {
      return new BruteForce({ metric: 'greatCircle', bbox });
    }
    if (name === 'square') {
      const { areaKm2 } = createProjector(bbox);
      const cellSize = Math.sqrt((areaKm2 * 2.5) / Math.max(1, n));
      return new SquareGrid({ cellSize, bbox });
    }
    return new H3Grid({ expectedDrivers: Math.max(1, n), bbox });
  }

  _initEnginesAndDrivers(driverCount, initialDrivers) {
    const list =
      initialDrivers ??
      generateDrivers({
        count: driverCount,
        layout: this.layout,
        cityId: this.cityId,
        rushHour: this.rushHour,
        seed: 42,
      });

    const n = list.length;
    this.activeEngine = this._buildEngine(this.engineName, n);
    const bruteMetric = this.engineName === 'square' ? 'euclidean' : 'greatCircle';
    this.bruteEngine = new BruteForce({ metric: bruteMetric, bbox: this.city.bbox });

    this.drivers.clear();
    this.requests.clear();

    for (const d of list) {
      const attrs = {
        type: d.attrs?.type ?? 'cab',
        available: true,
        rating: d.attrs?.rating ?? 4.7,
        idleSeconds: d.attrs?.idleSeconds ?? 60,
      };
      const record = {
        id: d.id,
        lat: d.lat,
        lng: d.lng,
        state: DRIVER_STATES.IDLE,
        requestId: null,
        path: null,
        pathIndex: 0,
        attrs,
      };
      this.drivers.set(d.id, record);
      this.activeEngine.insert(d.id, d.lat, d.lng, attrs);
      this.bruteEngine.insert(d.id, d.lat, d.lng, attrs);
    }
  }

  setEngine(engineName) {
    this.engineName = engineName;
    const n = this.drivers.size;
    this.activeEngine = this._buildEngine(engineName, n);
    const bruteMetric = engineName === 'square' ? 'euclidean' : 'greatCircle';
    this.bruteEngine = new BruteForce({ metric: bruteMetric, bbox: this.city.bbox });

    for (const d of this.drivers.values()) {
      this.activeEngine.insert(d.id, d.lat, d.lng, d.attrs);
      this.bruteEngine.insert(d.id, d.lat, d.lng, d.attrs);
    }
  }

  /**
   * Create a new ride request (background or user-initiated).
   */
  createRequest({ pickup, dropoff, isUser = false, pickupPath = null, tripPath = null } = {}) {
    this.reqSeq += 1;
    const id = `req-${this.reqSeq}`;
    const p =
      pickup ??
      sampleCityPoint({
        city: this.city,
        layout: this.layout,
        rushHour: this.rushHour,
        rand: this.rand,
      });
    const d =
      dropoff ??
      sampleCityPoint({
        city: this.city,
        layout: this.layout,
        rushHour: this.rushHour,
        rand: this.rand,
      });

    const req = {
      id,
      pickup: p,
      dropoff: d,
      state: REQUEST_STATES.WAITING,
      driverId: null,
      createdAtSec: this.simTimeSec,
      matchedAtSec: null,
      pickedUpAtSec: null,
      completedAtSec: null,
      isUser,
      pickupPath,
      tripPath,
    };
    this.requests.set(id, req);
    this.metrics.totalRequests += 1;
    return req;
  }

  _tryMatchRequest(req, events) {
    const filter = (attrs) => attrs.available === true;

    const t0 = process.hrtime.bigint();
    const out = this.activeEngine.knn(req.pickup.lat, req.pickup.lng, this.k, filter);
    const activeUs = Number(process.hrtime.bigint() - t0) / 1000;
    this.metrics.activeLatencyUs = Number(activeUs.toFixed(2));

    // Roughly 1 in 10 requests: cross-check BruteForce latency & exact parity
    if (this.metrics.matches % 10 === 0) {
      const b0 = process.hrtime.bigint();
      const bfOut = this.bruteEngine.knn(req.pickup.lat, req.pickup.lng, this.k, filter);
      const bruteUs = Number(process.hrtime.bigint() - b0) / 1000;
      this.metrics.bruteLatencyUs = Number(bruteUs.toFixed(2));
      this.metrics.parityChecks += 1;

      const same =
        out.results.length === bfOut.results.length &&
        out.results.every((r, idx) => r.id === bfOut.results[idx].id);
      if (!same) {
        this.metrics.parityMismatches += 1;
      }
    }

    const isKm = this.engineName === 'square';
    const effectiveMaxRadiusM = req.isUser ? Infinity : this.maxRadiusM;
    let best = null;
    for (const cand of out.results) {
      const distM = isKm ? cand.dist * 1000 : cand.dist;
      if (distM > effectiveMaxRadiusM) continue;
      const driver = this.drivers.get(cand.id);
      if (!driver || driver.state !== DRIVER_STATES.IDLE) continue;

      const scored = scoreDispatchCandidate(distM, driver.attrs);
      if (!best || scored.score < best.score) {
        best = { driver, distM, score: scored.score };
      }
    }

    // For user-initiated Rider View requests, widen k if all k nearest were busy
    if (!best && req.isUser && this.drivers.size > 0) {
      const fallbackOut = this.activeEngine.knn(req.pickup.lat, req.pickup.lng, 25, filter);
      for (const cand of fallbackOut.results) {
        const distM = isKm ? cand.dist * 1000 : cand.dist;
        const driver = this.drivers.get(cand.id);
        if (!driver || driver.state !== DRIVER_STATES.IDLE) continue;
        best = { driver, distM, score: distM };
        break;
      }
    }

    if (!best) return false;

    const { driver, distM } = best;
    driver.state = DRIVER_STATES.TO_PICKUP;
    driver.requestId = req.id;
    driver.attrs = { ...driver.attrs, available: false };
    driver.path = req.pickupPath ?? [req.pickup];
    driver.pathIndex = 0;

    this.activeEngine.setAttrs(driver.id, { available: false });
    this.bruteEngine.setAttrs(driver.id, { available: false });

    req.state = REQUEST_STATES.MATCHED;
    req.driverId = driver.id;
    req.matchedAtSec = this.simTimeSec;
    req.matchDistM = Number(distM.toFixed(1));

    const waitSec = this.simTimeSec - req.createdAtSec;
    this.metrics.matches += 1;
    this.metrics.waitTimeSumSec += waitSec;
    this.metrics.recentWaitTimesSec.push(Number(waitSec.toFixed(2)));
    if (this.metrics.recentWaitTimesSec.length > 200) {
      this.metrics.recentWaitTimesSec.shift();
    }

    events.push({
      type: 'matched',
      requestId: req.id,
      driverId: driver.id,
      pickup: req.pickup,
      dropoff: req.dropoff,
      distM: req.matchDistM,
      waitSec: Number(waitSec.toFixed(2)),
      isUser: req.isUser,
    });
    return true;
  }

  /**
   * Advance the simulation by one tick (`tickMs * speed`).
   */
  step() {
    const dtSec = (this.tickMs / 1000) * this.speed;
    this.simTimeSec += dtSec;
    const events = [];
    const driverUpdates = [];

    // 1. Poisson arrivals (skip background spawns if queue is saturated so user requests aren't starved)
    if (this.requests.size < 300) {
      const lambda = (this.requestsPerMin / 60) * dtSec;
      const arrivals = samplePoisson(lambda, this.rand);
      for (let i = 0; i < arrivals; i += 1) {
        const req = this.createRequest();
        events.push({
          type: 'request_created',
          requestId: req.id,
          pickup: req.pickup,
          dropoff: req.dropoff,
        });
      }
    }

    // 2. Match WAITING requests (user-initiated Rider View requests first) or cancel on timeout
    const waiting = [];
    for (const req of this.requests.values()) {
      if (req.state === REQUEST_STATES.WAITING) waiting.push(req);
    }
    waiting.sort((a, b) => (a.isUser === b.isUser ? 0 : a.isUser ? -1 : 1));

    for (const req of waiting) {
      const matched = this._tryMatchRequest(req, events);
      const timeoutSec = req.isUser ? Math.max(this.waitTimeoutSec, 120) : this.waitTimeoutSec;
      if (!matched && this.simTimeSec - req.createdAtSec >= timeoutSec) {
        req.state = REQUEST_STATES.CANCELLED;
        this.metrics.cancellations += 1;
        events.push({ type: 'cancelled', requestId: req.id, pickup: req.pickup });
        this.requests.delete(req.id);
      }
    }

    // 3. Move drivers
    const speedMps = (this.city.avgSpeedKmh * 1000) / 3600;
    const travelBudgetM = speedMps * dtSec;
    const wanderDeg = 0.00018 * Math.min(this.speed, 5);

    for (const driver of this.drivers.values()) {
      if (driver.state === DRIVER_STATES.IDLE) {
        driver.attrs.idleSeconds += dtSec;
        // Wander only a subset (~15%) of idle drivers per tick to keep updates compact
        if (this.rand() < 0.15) {
          const nextLat = Math.min(
            this.city.bbox.maxLat,
            Math.max(this.city.bbox.minLat, driver.lat + (this.rand() * 2 - 1) * wanderDeg)
          );
          const nextLng = Math.min(
            this.city.bbox.maxLng,
            Math.max(this.city.bbox.minLng, driver.lng + (this.rand() * 2 - 1) * wanderDeg)
          );
          driver.lat = nextLat;
          driver.lng = nextLng;
          this.activeEngine.move(driver.id, nextLat, nextLng);
          this.bruteEngine.move(driver.id, nextLat, nextLng);
          driverUpdates.push({ id: driver.id, lat: nextLat, lng: nextLng, state: driver.state });
        }
        continue;
      }

      if (!driver.path || driver.path.length === 0) continue;
      const moved = advanceAlongPath(
        driver.lat,
        driver.lng,
        driver.path,
        driver.pathIndex,
        travelBudgetM
      );
      driver.lat = moved.lat;
      driver.lng = moved.lng;
      driver.pathIndex = moved.pathIndex;
      this.activeEngine.move(driver.id, moved.lat, moved.lng);
      this.bruteEngine.move(driver.id, moved.lat, moved.lng);
      driverUpdates.push({ id: driver.id, lat: moved.lat, lng: moved.lng, state: driver.state });

      if (moved.arrived) {
        const req = this.requests.get(driver.requestId);
        if (driver.state === DRIVER_STATES.TO_PICKUP) {
          driver.state = DRIVER_STATES.ON_TRIP;
          driver.path = req?.tripPath ?? (req ? [req.dropoff] : []);
          driver.pathIndex = 0;
          if (req) {
            req.state = REQUEST_STATES.PICKED_UP;
            req.pickedUpAtSec = this.simTimeSec;
            events.push({
              type: 'pickup',
              requestId: req.id,
              driverId: driver.id,
              isUser: req.isUser,
            });
          }
        } else if (driver.state === DRIVER_STATES.ON_TRIP) {
          driver.state = DRIVER_STATES.IDLE;
          driver.requestId = null;
          driver.path = null;
          driver.pathIndex = 0;
          driver.attrs = { ...driver.attrs, available: true, idleSeconds: 0 };
          this.activeEngine.setAttrs(driver.id, { available: true, idleSeconds: 0 });
          this.bruteEngine.setAttrs(driver.id, { available: true, idleSeconds: 0 });

          if (req) {
            req.state = REQUEST_STATES.COMPLETED;
            req.completedAtSec = this.simTimeSec;
            this.metrics.completedTrips += 1;
            this.recentTrips.push({
              id: req.id,
              driverId: driver.id,
              pickup: req.pickup,
              dropoff: req.dropoff,
              completedAtSec: req.completedAtSec,
            });
            if (this.recentTrips.length > 50) this.recentTrips.shift();
            this.requests.delete(req.id);
            events.push({
              type: 'completed',
              requestId: req.id,
              driverId: driver.id,
              isUser: req.isUser,
            });
          }
        }
      }
    }

    return {
      driverUpdates,
      events,
      metrics: this.getMetrics(),
    };
  }

  getMetrics() {
    let idle = 0;
    let toPickup = 0;
    let onTrip = 0;
    for (const d of this.drivers.values()) {
      if (d.state === DRIVER_STATES.IDLE) idle += 1;
      else if (d.state === DRIVER_STATES.TO_PICKUP) toPickup += 1;
      else if (d.state === DRIVER_STATES.ON_TRIP) onTrip += 1;
    }

    return {
      simTimeSec: Number(this.simTimeSec.toFixed(1)),
      totalRequests: this.metrics.totalRequests,
      matches: this.metrics.matches,
      cancellations: this.metrics.cancellations,
      completedTrips: this.metrics.completedTrips,
      driversByState: { IDLE: idle, TO_PICKUP: toPickup, ON_TRIP: onTrip },
      avgWaitTimeSec:
        this.metrics.matches > 0
          ? Number((this.metrics.waitTimeSumSec / this.metrics.matches).toFixed(2))
          : 0,
      recentWaitTimesSec: [...this.metrics.recentWaitTimesSec],
      activeLatencyUs: this.metrics.activeLatencyUs,
      bruteLatencyUs: this.metrics.bruteLatencyUs,
      parityChecks: this.metrics.parityChecks,
      parityMismatches: this.metrics.parityMismatches,
    };
  }

  getSnapshot() {
    return {
      cityId: this.cityId,
      layout: this.layout,
      rushHour: this.rushHour,
      engineName: this.engineName,
      k: this.k,
      speed: this.speed,
      requestsPerMin: this.requestsPerMin,
      simTimeSec: this.simTimeSec,
      reqSeq: this.reqSeq,
      drivers: Array.from(this.drivers.values()),
      requests: Array.from(this.requests.values()),
      recentTrips: this.recentTrips,
      metrics: this.metrics,
    };
  }

  restoreSnapshot(snap) {
    if (!snap || !Array.isArray(snap.drivers)) return false;
    this.cityId = snap.cityId ?? this.cityId;
    this.city = getCity(this.cityId);
    this.layout = snap.layout ?? this.layout;
    this.rushHour = Boolean(snap.rushHour);
    this.engineName = snap.engineName ?? this.engineName;
    this.k = snap.k ?? this.k;
    this.speed = snap.speed ?? this.speed;
    this.requestsPerMin = snap.requestsPerMin ?? this.requestsPerMin;
    this.simTimeSec = snap.simTimeSec ?? 0;
    this.reqSeq = snap.reqSeq ?? 0;
    this.recentTrips = snap.recentTrips ?? [];
    if (snap.metrics) this.metrics = { ...this.metrics, ...snap.metrics };

    this.activeEngine = this._buildEngine(this.engineName, snap.drivers.length);
    const bruteMetric = this.engineName === 'square' ? 'euclidean' : 'greatCircle';
    this.bruteEngine = new BruteForce({ metric: bruteMetric, bbox: this.city.bbox });

    this.drivers.clear();
    for (const d of snap.drivers) {
      this.drivers.set(d.id, d);
      this.activeEngine.insert(d.id, d.lat, d.lng, d.attrs);
      this.bruteEngine.insert(d.id, d.lat, d.lng, d.attrs);
    }

    this.requests.clear();
    for (const r of snap.requests ?? []) {
      this.requests.set(r.id, r);
    }
    return true;
  }
}
