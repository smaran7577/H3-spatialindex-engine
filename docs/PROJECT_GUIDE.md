# RideGrid / NearestPlaceFinder — Complete Project Guide

> **Audience:** B.Tech engineering team preparing for project presentations and technical placement interviews.  
> **Scope:** Every claim, formula, file path, symbol name, and benchmark number in this guide is verified directly against the repository source code and `docs/benchmark.json`.

---

## Table of Contents

1. [Overview](#1-overview)
2. [Architecture](#2-architecture)
3. [Technology Stack](#3-technology-stack)
4. [Algorithms](#4-algorithms)
5. [Simulation](#5-simulation)
6. [Backend API](#6-backend-api)
7. [Frontend](#7-frontend)
8. [Benchmarks](#8-benchmarks)
9. [Testing](#9-testing)
10. [Deployment and Configuration](#10-deployment-and-configuration)
11. [Design Decisions and Trade-offs](#11-design-decisions-and-trade-offs)
12. [Limitations and Future Work](#12-limitations-and-future-work)
13. [Interview Preparation (25+ Q&A)](#13-interview-preparation)
14. [Presentation Guide](#14-presentation-guide)
15. [Glossary](#15-glossary)
16. [File Map](#16-file-map)
17. [Verification Notes](#17-verification-notes)

---

## 1. Overview

### The Problem
In a ride-hailing dispatch system, a rider opens the app at GPS coordinates `(lat, lng)` and the backend must immediately find the **`k` nearest available drivers** (a **$k$-Nearest Neighbors / $k$-NN** query) out of $n$ live drivers moving across a city. A naive linear scan (**BruteForce**) checks all $n$ drivers on every request ($O(n \log n)$), which wastes CPU as $n$ and request throughput grow. **RideGrid** solves this with in-memory **spatial indexes** (a custom **SquareGrid** and Uber's **H3** hexagonal grid) that hash drivers into geographic cells for $O(1)$ updates and expand outward ring by ring until a geometric **stop rule** proves no closer unseen driver can exist.

### Real-World Story (New York City Dispatch)
RideGrid is set by default in **New York City** (Manhattan, Brooklyn, Queens, and South Bronx). Thousands of drivers (`bike`, `auto`, `cab`) cruise on land—water points in the Hudson River, East River, and New York Harbor are rejected by a polygon land mask—while ride requests arrive continuously around weighted hotspots such as Times Square, Financial District, Upper East Side, Downtown Brooklyn, Williamsburg, Long Island City, LaGuardia Airport, and JFK Airport. An **Ops** operator can watch live supply/demand heatmaps, trigger a **Times Square Surge**, inspect why the ring search stops (**Query Explainer**), or switch to **Rider View** to book an individual trip routed along real streets via OSRM.

### What We Built
- **Four Spatial Engines (`packages/engine`):** `BruteForce`, `SquareGrid` (with a raw `(x, y)` `SquareGridCartesian` core), `H3Grid` (with an area-based resolution autotuner and $T = 64$ hotspot refinement), and `RedisGeoEngine` (for benchmark comparison).
- **Dispatch & Matching Utilities (`packages/engine/src/dispatch.js`):** Attribute filtering (`available`, `type`), `maxRadiusM` bounds, rating/idle-time penalty scoring (`dispatchRank`), and simultaneous multi-rider matching without double-booking (`batchMatch`).
- **Live City Simulator (`packages/sim`):** Multi-city config (`nyc` default, `hyderabad`), polygon land mask, Poisson request arrivals, driver/request state machines, speed multiplier (`1x`/`5x`/`20x`), and a 1-in-10 `BruteForce` parity audit.
- **Express + WebSocket Server (`server/`):** REST endpoints for matching, explaining, seeding, benchmarking, and rider trips, plus a `/stream` WebSocket pushing batched `driver_updates`, `events`, and 1-second `metrics`.
- **Optional Redis Layer (`server/src/redis.js`):** 24-hour OSRM route cache (with in-memory LRU fallback), batched pipeline snapshot persistence, multi-instance WebSocket pub/sub, and `RedisGeoEngine`.
- **React + Leaflet + Chart.js UI (`web/`):** Canvas-rendered 20,000-driver map with `requestAnimationFrame` interpolation, H3/Square supply & demand layers, Rider View with live vehicle icon (`🏍️`/`🛺`/`🚕`) and OSRM polylines, 60-second rolling Chart.js graphs, and an interactive benchmark page.

---

## 2. Architecture

### System Diagram
The **matching hot path** (`SquareGrid.knn` / `H3Grid.knn`) stays **100% in-process** inside the Node.js server and never makes a network hop to Redis. Redis is optional (`REDIS_URL`) and handles only out-of-band concerns (caching, persistence, pub/sub, and benchmark comparison).

```mermaid
flowchart LR
  UI["React + Vite + Leaflet + Chart.js (web/)"] <-->|REST + WS /stream| API["Express + TripSimulation (server/)"]
  API -->|In-process hot path| Grid["SquareGrid / H3Grid (packages/engine)"]
  API -->|1. OSRM Route Cache 24h TTL| Redis[("Optional Redis (ioredis)")]
  API -->|2. Batched Snapshot Persistence| Redis
  API -->|3. Pub/Sub WS Fan-out| Redis
  API -->|4. Benchmark Comparison| RedisGeo["RedisGeoEngine (GEOADD/GEOSEARCH)"]
  API -->|User trip polyline| OSRM["OSRM Routing API"]
  UI -->|Basemap PNG tiles| OSM["OpenStreetMap Tile Server (VITE_TILE_URL)"]
```

### Monorepo Layout
RideGrid uses **npm workspaces** (`workspaces: ["packages/*", "server", "web"]` in root `package.json`).

| Path | Package Name | Contains | Direct Dependencies |
| :--- | :--- | :--- | :--- |
| `packages/engine/` | `@ridegrid/engine` | Pure spatial logic (no I/O): `geo.js`, `bruteForce.js`, `squareGrid.js`, `h3Grid.js`, `dispatch.js`, `redisGeo.js`, `demo.js` | `h3-js`, `ioredis` |
| `packages/sim/` | `@ridegrid/sim` | City configs (`cities.js`), land mask, seeded PRNG, `generateDrivers`, `TripSimulation` (`simulation.js`) | `@ridegrid/engine` |
| `packages/bench/` | `@ridegrid/bench` | Benchmark suite (`index.js`, `run.js`): scaling, uniform vs clustered, sweeps, move throughput, hotspot before/after | `@ridegrid/engine`, `@ridegrid/sim` |
| `server/` | `@ridegrid/server` | Express API (`app.js`), state (`state.js`), optional Redis (`redis.js`), OSRM client (`osrm.js`), seed JSON (`data/seed-drivers.json`) | `@ridegrid/engine`, `@ridegrid/sim`, `@ridegrid/bench`, `express`, `ws`, `cors`, `ioredis` (`supertest` dev) |
| `web/` | `@ridegrid/web` | React + Vite UI: `App.jsx`, `MapView.jsx`, `LiveMetricsCharts.jsx`, `BenchmarkPage.jsx`, `api.js` | `react`, `react-dom`, `leaflet`, `chart.js` (`vite`, `@vitejs/plugin-react` dev) |
| `docs/` | — | `benchmark.json`, `benchmark.csv`, `DEMO.md`, `PROJECT_GUIDE.md`, `ARCHITECTURE_DIAGRAMS.md` | — |
| Root | `ridegrid` | `package.json`, `vitest.config.js`, `render.yaml`, `README.md` | `vitest` (dev) |

### Request Flows

#### (a) Click on Map $\to$ Nearest Drivers (`GET /nearest`)
```mermaid
sequenceDiagram
  actor User
  participant Web as "Web UI (App.jsx / MapView.jsx)"
  participant API as "Express (server/src/app.js)"
  participant State as "RideGridState (server/src/state.js)"
  participant Grid as "SquareGrid / H3Grid"
  participant BF as "BruteForce"

  User->>Web: Click map at (lat, lng)
  Web->>API: GET /nearest?lat=&lng=&k=&engine=
  API->>State: queryNearest(...)
  State->>Grid: knn(lat, lng, k, filter)
  Grid-->>State: { results, stats } + takenUs
  State->>BF: knn(lat, lng, k, filter)
  BF-->>State: baseline results + brute.agree
  State-->>API: enriched results + stats + brute comparison
  API-->>Web: 200 JSON response
  Web->>User: Render green driver pins, lines & stats card
```

#### (b) Rider Requests a Trip $\to$ Match $\to$ Pickup $\to$ Drop-off
```mermaid
sequenceDiagram
  actor Rider
  participant Web as "Web UI (Rider View)"
  participant API as "Express (POST /rider/request)"
  participant OSRM as "RouteCache / OSRM API"
  participant Sim as "TripSimulation"

  Rider->>Web: Tap Pickup, then Drop-off
  Web->>API: POST /rider/request { pickup, dropoff }
  API->>OSRM: getRoutePolyline(pickup, dropoff)
  OSRM-->>API: polyline (cache, OSRM, or straight_line)
  API->>Sim: createRequest({ isUser: true, tripPath }) + step()
  Sim-->>API: request (MATCHED / WAITING) + driverId
  API-->>Web: 201 { request, routeSource, polyline }
  loop Every 500ms tick via WS /stream
    Sim-->>Web: driver_updates (driver moves toward pickup)
    Sim-->>Web: events: pickup (state -> ON_TRIP)
    Sim-->>Web: driver_updates (driver follows polyline)
    Sim-->>Web: events: completed (state -> COMPLETED)
  end
```

#### (c) Live Simulation Tick $\to$ WebSocket Updates $\to$ Map
```mermaid
sequenceDiagram
  participant Timer as "setInterval (500ms)"
  participant Sim as "TripSimulation.step()"
  participant Hub as "PubSubHub (Redis or Direct)"
  participant WS as "WebSocket /stream"
  participant Map as "MapView (rAF loop)"

  Timer->>Sim: step()
  Sim->>Sim: Poisson arrivals, knn match, move drivers
  Sim-->>Hub: publish driver_updates (id, lat, lng, state)
  Hub-->>WS: broadcast JSON to connected clients
  WS-->>Map: update animStateRef target coords
  Map->>Map: requestAnimationFrame interpolates markers at 60fps
```

---

## 3. Technology Stack

| Technology | Version (`package.json`) | Where Used | Why Chosen | Alternative |
| :--- | :--- | :--- | :--- | :--- |
| **Node.js (ESM)** | `v22.19.0` (runtime) | Root, all workspaces | Single-language full stack, native `process.hrtime.bigint()` nanosecond timer, native `fetch` | Go, Python (FastAPI), Rust |
| **Express** | `^4.21.2` | `server/src/app.js` | Minimal, industry-standard HTTP routing and middleware with `supertest` support | Fastify, Hono, Koa |
| **ws** | `^8.18.0` | `server/src/app.js` | Lightweight RFC 6455 WebSocket server attached directly to Node's HTTP server on `/stream` | Socket.IO (heavier protocol overhead) |
| **cors** | `^2.8.5` | `server/src/app.js` | Enables cross-origin requests from Vercel/Vite (`:5173`) to Express (`:3001`) | Manual `Access-Control-*` headers |
| **h3-js** | `^4.5.0` | `packages/engine/src/h3Grid.js` | Official JS/WASM-free port of Uber's H3 hierarchical hexagonal grid math | `s2-geometry`, `ngeohash` |
| **ioredis** | `^6.1.1` | `server/src/redis.js`, `packages/engine/src/redisGeo.js` | Supports Redis pipelines, pub/sub `duplicate()` clients, and raw `GEOSEARCH` commands | `node-redis` (`redis`) |
| **Vitest** | `^3.0.0` (root) | `vitest.config.js`, all `*.test.js` | Native ESM test runner with parallel workers and built-in `ctx.skip()` | Jest, Node built-in `node:test` |
| **Supertest** | `^7.0.0` | `server/test/api.test.js` | Tests Express routes in-process without manual server lifecycle boilerplate | `node:http` + `fetch` |
| **React** | `^18.3.1` | `web/src/` | Component state management for Ops/Rider mode switching and live WS state | Vue, Svelte, vanilla DOM |
| **Vite** | `^6.0.7` | `web/vite.config.js` | Instant HMR dev server and fast Rollup production bundling | Webpack, Parcel |
| **Leaflet** | `^1.9.4` | `web/src/components/MapView.jsx` | Built-in `L.canvas()` renderer handles 20,000 `circleMarker`s smoothly without DOM lag | Mapbox GL JS, Google Maps SDK |
| **Chart.js** | `^4.4.7` | `web/src/components/LiveMetricsCharts.jsx`, `BenchmarkPage.jsx` | Imperative canvas charts with `animation: false` support for 1-second live updates | Recharts, D3.js |

---

## 4. Algorithms

All engines share the same core contract:
- `insert(id, lat, lng, attrs)`
- `remove(id)`
- `move(id, lat, lng)`
- `setAttrs(id, attrs)`
- `knn(lat, lng, k, filter?)` $\to$ `{ results: [{ id, dist }], stats: { cellsChecked, pointsMeasured, rings } }`

> **Tie-breaking rule:** Every in-process engine uses the same deterministic comparator (`compareCandidates` in `squareGrid.js` and `h3Grid.js`, and inline `.sort()` in `bruteForce.js`): sort by `dist` ascending, then break exact distance ties lexicographically by `id`.

---

### 4.1 BruteForce (`packages/engine/src/bruteForce.js`)

- **Data Structures:** A single `Map<id, { id, lat, lng, x, y, attrs }>` (`this.drivers`).
- **Metrics:** Configurable `metric`: `'greatCircle'` (metres via `greatCircleDistance` in `geo.js`, matching `H3Grid`), `'euclidean'` (km via `createProjector(bbox)`, matching `SquareGrid`), or `'cartesian'` (raw `(x, y)` units).
- **Mutations (`insert`, `remove`, `move`, `setAttrs`):** All $O(1)$ average hash `Map` operations.
- **`knn` Pseudocode:**
  ```text
  if k <= 0 or drivers.size == 0: return { results: [], stats: { 0, 0, 0 } }
  candidates = []
  for driver in drivers.values():
    if filter and not filter(driver.attrs): continue
    dist = distanceTo(query, driver)
    pointsMeasured += 1
    candidates.push({ id: driver.id, dist })
  sort candidates by (dist asc, id asc)
  return { results: candidates[0..k], stats: { cellsChecked: 0, pointsMeasured, rings: 0 } }
  ```
- **Complexity:** Time $O(n \log n)$ per `knn` query (scans all $n$ drivers and sorts all matching candidates); Space $O(n)$.
- **Edge Cases:** `k <= 0` or empty index returns `[]` immediately without scanning (`bruteForce.js` lines 127–132). Overwriting an existing `id` via `insert` updates the `Map` entry cleanly.

---

### 4.2 SquareGrid (`packages/engine/src/squareGrid.js`)

SquareGrid is split into **`SquareGridCartesian`** (pure `(x, y)` planar math) and **`SquareGrid`** (a thin geo adapter converting `(lat, lng)` to local kilometres using `createProjector(bbox)` in `packages/engine/src/geo.js`: `x = (lng - lng0) * 111.32 * cos(lat0)`, `y = (lat - lat0) * 110.57`).

- **Data Structures:**
  - `this.cells`: `Map<number, Set<string>>` mapping flat integer `cellKey = cellX * G + cellY` to a `Set` of driver IDs, where `G = Math.max(gridWidth, gridHeight)`. Using an integer key avoids per-lookup string allocations in hot loops.
  - `this.drivers`: `Map<string, { id, x, y, cellKey, attrs }>`.
- **Mutations:**
  - `insert`: removes old `cellKey` entry if `id` already exists, computes clamped `cellKey`, adds to cell `Set` and `drivers` `Map` ($O(1)$ avg).
  - `remove`: deletes from `drivers` `Map` and removes from cell `Set`, pruning empty cell buckets (`if (bucket.size === 0) this.cells.delete(cellKey)`) so memory does not leak ($O(1)$ avg).
  - `move`: recomputes `nextKey`; only touches `this.cells` if `nextKey !== driver.cellKey` ($O(1)$ avg).
  - `setAttrs`: merges `{ ...driver.attrs, ...attrs }` ($O(1)$ avg).
- **`knn` Pseudocode:**
  ```text
  if k <= 0 or drivers.size == 0: return empty
  cx = floor(x / cs), cy = floor(y / cs)
  for r = 0, 1, 2, ...:
    if r == 0:
      if (cx, cy) in bounds: scanCell(cx, cy)
    else:
      visit ONLY the 4 perimeter edges of ring r (top/bottom rows, left/right cols without double-counting corners),
      skipping any cell outside [0..gridWidth-1] x [0..gridHeight-1]
    coversWholeMap = (cx - r <= 0) and (cx + r >= gridWidth - 1) and (cy - r <= 0) and (cy + r >= gridHeight - 1)
    if candidates.length >= k:
      sort candidates
      kthDist = candidates[k - 1].dist
      safe = min(x - (cx - r)*cs, (cx + r + 1)*cs - x, y - (cy - r)*cs, (cy + r + 1)*cs - y)
      if kthDist <= safe or coversWholeMap: break
    else if coversWholeMap:
      break
  return candidates[0..k]
  ```
- **The Stop Rule (Why "k candidates" alone is NOT enough):**
  $$\text{safe}(r) = \min\big(x - (c_x - r) \cdot cs,\; (c_x + r + 1) \cdot cs - x,\; y - (c_y - r) \cdot cs,\; (c_y + r + 1) \cdot cs - y\big)$$
  After ring $r$, we have scanned every cell in the rectangle $[c_x - r, c_x + r] \times [c_y - r, c_y + r]$. Any unseen driver lies **outside** this searched block, so its Euclidean distance to `(x, y)` is at least the perpendicular distance to the nearest edge of the block, which is `safe`. Therefore, once we have $k$ candidates and `kthDist <= safe`, **no unseen driver can beat our $k$-th best candidate**.

- **Worked Numeric Example (from `packages/engine/test/squareGrid.test.js`):**
  Suppose `cellSize = 5`, `size = 15`, drivers `W(1,1)`, `X(3,4)`, `Y(7,2)`, `Z(9,9)`, `Q(12,1)`, query `(4, 4)`, `k = 2`:
  1. Query cell is `(cx, cy) = (floor(4/5), floor(4/5)) = (0, 0)` covering `[0, 5) × [0, 5)`.
  2. **Ring `r = 0`:** Scans `(0, 0)`, which holds `X(3,4)` ($\text{dist} = 1.00$) and `W(1,1)` ($\text{dist} = \sqrt{18} \approx 4.24$). We already have `2 >= k` candidates! A naive rule stopping here would wrongly return `[X, W]`.
  3. **Check stop rule at `r = 0`:** `safe(0) = min(4 - 0, 5 - 4, 4 - 0, 5 - 4) = 1.00`. Since `kthDist = 4.24 > 1.00`, we **cannot stop**—an unseen driver just outside `x = 5` could be closer than `4.24`.
  4. **Ring `r = 1`:** Scans `(1,0)`, `(0,1)`, `(1,1)` and finds `Y(7,2)` in `(1,0)` at $\text{dist} = \sqrt{3^2 + 2^2} \approx 3.61$, beating `W(4.24)`. Now top 2 are `[X(1.00), Y(3.61)]`, `kthDist = 3.61`.
  5. **Check stop rule at `r = 1`:** `safe(1) = min(4 - (-5), 10 - 4, 4 - (-5), 10 - 4) = 6.00`. Since `3.61 <= 6.00`, **STOP**. Result: `[X, Y]`.

- **Complexity:**
  - `insert`, `remove`, `move`, `setAttrs`: $O(1)$ average.
  - `knn`: $O(m \log m)$ where $m$ is the number of drivers in the rings visited before stopping. Under uniform driver density with cell size tuned so each cell holds $O(1)$ drivers (~2.5/cell) and small fixed $k$, $m = O(k)$ and query time is $O(1)$ expected. Worst case (e.g., all drivers in one cell or rare filter): $O(n \log n)$.
  - Space: $O(n + C)$ where $C \le n$ is the number of populated cells.
- **Edge Cases (`squareGrid.js`):**
  - Points on the upper map border (`x === width`): `_cellFor` clamps `cellX` to `[0, gridWidth - 1]` and `cellY` to `[0, gridHeight - 1]`.
  - Query outside or on the map border: `(cx, cy)` is **not** clamped; `r = 0` skips out-of-bounds, and `coversWholeMap` terminates cleanly.
  - `k <= 0` or `drivers.size === 0`: returns empty immediately.
  - Duplicate positions: broken deterministically by `id`.

---

### 4.3 H3Grid (`packages/engine/src/h3Grid.js`)

- **Data Structures:**
  - `this.cells`: `Map<string, Set<string>>` mapping 64-bit H3 hex index strings (from `latLngToCell(lat, lng, res)`) to `Set<id>`.
  - `this.refinedCells`: `Map<string, Map<string, Set<string>>>` for hotspot refinement (see below).
  - `this.drivers`: `Map<string, { id, lat, lng, cell, childCell, attrs }>`.
- **Mutations:** `insert`, `remove`, `move`, `setAttrs` are $O(1)$ average (single `latLngToCell` hash + `Map`/`Set` updates; `move` also maintains `childCell` if the driver is inside a refined coarse cell).
- **`knn` Step by Step:**
  1. Compute `origin = latLngToCell(lat, lng, this.res)`.
  2. For `r = 0, 1, ..., maxRing`:
     - `_ringCells(origin, r)`: returns `[origin]` for `r = 0`; otherwise calls `gridRingUnsafe(origin, r)` and falls back to `gridDisk(origin, r)` minus `gridDisk(origin, r - 1)` inside a `try/catch` if a pentagon distortion throws.
     - For each `cell` in `ring`: if `refinedCells.has(cell)`, call `scanRefinedCell(cell)`; otherwise scan `bucket` using `h3.greatCircleDistance([lat, lng], [driver.lat, driver.lng], UNITS.m)`.
     - Track `driversSeen += bucket.size`. Since rings are disjoint and every driver lives in one coarse cell, if `driversSeen >= this.drivers.size`, **all drivers in the index have been inspected**, so break immediately (avoids scanning empty rings out to `maxRing`).
     - Otherwise, if `candidates.length >= k`, compute `safe = 1.2 * (r - 1) * this.edgeLengthM` and break if `kthDist <= safe`.
- **The Stop Rule (Why `1.2 * (r - 1) * e`):**
  With average edge length $e = \text{getHexagonEdgeLengthAvg}(\text{res}, \text{'m'})$, and accounting for H3's icosahedral distortion bounds ($e_{\min} = 0.8e$, $e_{\max} = 1.2e$):
  $$\text{safe}(r) = 1.5 \cdot (r + 1) \cdot e_{\min} - 2 \cdot e_{\max} = 1.5(r + 1)(0.8e) - 2(1.2e) = 1.2 \cdot (r - 1) \cdot e$$
  - At `r = 0`: `safe(0) = -1.2e < 0` (never stops at ring 0).
  - At `r = 1`: `safe(1) = 0` (stops only if `kthDist === 0`).
  - At `r >= 2`: `safe(r)` grows linearly by `1.2 * e` per ring, strictly lower-bounding the distance to ring $r + 1$ (confirmed with 0 mismatches across 1,500+ fuzz trials in `h3Grid.test.js` and 800 clustered trials in `h3Hotspot.test.js`).
- **Edge Cases (`h3Grid.js`):** Pentagon distortion fallback (`_ringCells`), `driversSeen >= drivers.size` early exit for sparse/filtered queries, `maxRing` safety cap computed from bbox diagonal, `res` validation `[0, 15]`.

---

### 4.4 H3 Resolution Autotuner & Hotspot Refinement

- **Autotuner (`chooseH3Resolution(n, bbox)` in `packages/engine/src/h3Grid.js`):**
  Computes `areaKm2` via `createProjector(bbox)` and targets ~2.5 drivers per hexagon: `wantedAreaKm2 = (areaKm2 * 2.5) / Math.max(1, n)`. Loops `res` from `0` to `15` and picks the resolution whose `getHexagonAreaAvg(res, UNITS.km2)` has minimum `|avgArea - wantedAreaKm2|`.
- **Hotspot Refinement (`hotspotThreshold = 64`, `_maybeRefineCell` & `scanRefinedCell`):**
  When a coarse cell exceeds `T = 64` drivers, `_maybeRefineCell` promotes it by indexing all its drivers at `childRes = Math.min(15, res + 1)` inside `this.refinedCells.get(coarseCell)` (`Map<childCell, Set<id>>`).
  - **Why stored per coarse cell?** In Uber H3, aperture-7 child hexagons do **not** nest cleanly inside their parent hexagon—children along the parent boundary protrude into neighbor cells. Storing sub-buckets inside the parent coarse cell guarantees zero boundary-lobe drivers are ever lost.
  - **Triangle-Inequality Pruning (`scanRefinedCell`):** For each populated child hex `child`, compute `centerDist = greatCircleDistance(query, cellToLatLng(child))` and lower bound `minPossibleDist = Math.max(0, centerDist - 1.4 * childEdgeLengthM)`. Sort the child hexes by `minPossibleDist` ascending and **break** as soon as `minPossibleDist > kthBound`.

---

### 4.5 RedisGeoEngine (`packages/engine/src/redisGeo.js`)

- **Data Structures:** A Redis sorted set (`GEOADD key lng lat id`, storing 52-bit geohash scores) plus an in-memory `this.attrsMap` (`Map<id, attrs>`).
- **Mutations:** `insert` (`GEOADD`), `insertBatch` (Redis `pipeline()` of `GEOADD`), `remove` (`ZREM`), `move` (`GEOADD` overwrite), `setAttrs` (in-memory `attrsMap` update).
- **`knn` Algorithm:** Starts at `radius = initialRadiusM` (`500` m) and calls `GEOSEARCH key FROMLONLAT lng lat BYRADIUS radius m ASC WITHDIST` (with `COUNT k` when no `filter` is passed). Filters by `attrsMap`, and stops when `(filtered.length >= k && filtered[k - 1].dist <= radius) || radius >= maxRadiusM || raw.length >= attrsMap.size`; otherwise doubles `radius = Math.min(maxRadiusM, radius * 2)`.
- **Distance Note:** Redis GEO uses Earth radius `6372797.56 m` and 52-bit geohash quantization (~0.6 m), differing slightly (~0.03%) from H3's `6371007.18 m`.

---

### 4.6 Dispatch Scoring & Batch Matching (`packages/engine/src/dispatch.js`)

- **Dispatch Scoring (`scoreDispatchCandidate`, `dispatchRank`):**
  $$\text{score} = \text{distM} + \max(0, 5.0 - \text{rating}) \times 250 + \max\left(0, \frac{\text{idleSeconds}}{60}\right) \times 25$$
  Lower score is better (in effective metres). `dispatchRank` oversamples `fetchK = Math.max(k * 4, k + 15)` available candidates of the requested `type`, discards any beyond `maxRadiusM`, scores them, and sorts ascending by `score`.
- **Batch Matching (`batchMatch`):**
  Given $R$ simultaneous riders, queries `knn(..., Math.max(R + 5, 10), filter)` for each rider to collect `(riderId, driverId, distM)` edges within `maxRadiusM`, sorts all edges ascending by `distM`, and greedily assigns pairs while tracking `matchedRiders` and `claimedDrivers` `Set`s so **one driver is never double-booked**.

---

### 4.7 Why the Engines Perform Differently in Our Benchmark
In `docs/benchmark.json` ($n = 20{,}000$, uniform NYC, $k = 5$):
- **SquareGrid (`15.23 us`) beats H3Grid (`43.72 us`):** `SquareGrid` uses simple arithmetic (`Math.floor(x / cs)`, `Math.hypot`) and visits `8.88` cells (`1.99` rings, `29.08` points measured), whereas `H3Grid` performs spherical `latLngToCell` / `gridRingUnsafe` bit-packing and trigonometric haversine `greatCircleDistance` over `22.15` cells (`3.17` rings, `87.97` points measured) because its conservative `1.2*(r-1)*e` stop rule expands ~1 extra ring.
- **Both beat BruteForce (`5,411.72 us`):** Measuring ~29–88 drivers instead of 20,000 yields **365.31x** (SquareGrid) and **123.78x** (H3Grid) speedups.
- **Why in-process beats Redis GEO:** Every `RedisGeoEngine` query incurs TCP round-trip serialization + `GEOSEARCH` overhead, whereas `SquareGrid` and `H3Grid` run in-process in tens of microseconds.
