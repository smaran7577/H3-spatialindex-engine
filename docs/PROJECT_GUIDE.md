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

---

## 5. Simulation

### City Configuration (`packages/sim/src/cities.js`)
RideGrid supports two cities via `CITIES` and `getCity(cityId)` (`DEFAULT_CITY_ID = 'nyc'`):

| City | `id` | Center | Zoom | Bounding Box (`minLat..maxLat`, `minLng..maxLng`) | Avg Speed | UI Unit | Land Mask |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **New York City** *(default)* | `nyc` | `[40.7306, -73.9866]` | `12` | `40.60..40.88`, `-74.03..-73.77` *(extended from `-73.80` to include JFK)* | `19 km/h` (~12 mph) | `mi` | `NYC_LAND_POLYGONS` (Manhattan, Brooklyn/Queens, South Bronx) |
| **Hyderabad** | `hyderabad` | `[17.425, 78.445]` | `12` | `17.30..17.55`, `78.30..78.60` | `24 km/h` | `km` | `null` (all bbox points on land) |

**NYC Hotspots (`CITIES.nyc.hotspots`):**
Times Square (`40.7580, -73.9855`, weight `3.0`, rushWeight `5.5`), Financial District (`40.7075, -74.0113`, `2.8` / `5.0`), Upper East Side (`40.7736, -73.9566`, `1.8` / `1.6`), Downtown Brooklyn (`40.6928, -73.9903`, `1.8` / `1.8`), Williamsburg (`40.7081, -73.9571`, `1.6` / `1.4`), Long Island City (`40.7447, -73.9485`, `1.5` / `1.5`), LaGuardia Airport (`40.7769, -73.8740`, `1.5` / `1.2`), and JFK Airport (`40.6413, -73.7781`, `0.9` / `0.8`).

**Land Mask & Sampling (`sampleCityPoint` in `packages/sim/src/index.js`):**
- `uniform` layout samples uniformly inside `city.bbox` and rejects any point where `isPointOnLand(lat, lng, city)` (ray-casting point-in-polygon) returns `false` (up to 40 attempts, falling back to the first hotspot).
- `clustered` layout chooses a hotspot proportional to `rushHour ? h.rushWeight : h.weight` (90% of samples) and adds Gaussian noise ($\sigma_{\text{lat}} = 0.0036^\circ$, $\sigma_{\text{lng}} = 0.0047^\circ$, ~400 m), also rejecting water points.

### Driver & Request State Machines (`packages/sim/src/simulation.js`)

```mermaid
stateDiagram-v2
  [*] --> IDLE: "init (available = true)"
  IDLE --> TO_PICKUP: "_tryMatchRequest() -> setAttrs(available: false)"
  TO_PICKUP --> ON_TRIP: "advanceAlongPath() arrives at pickup"
  ON_TRIP --> IDLE: "advanceAlongPath() arrives at dropoff -> setAttrs(available: true)"
```

```mermaid
stateDiagram-v2
  [*] --> WAITING: "createRequest()"
  WAITING --> MATCHED: "_tryMatchRequest() finds IDLE driver <= maxRadiusM"
  WAITING --> CANCELLED: "simTimeSec - createdAtSec >= waitTimeoutSec (20s)"
  MATCHED --> PICKED_UP: "driver arrives at pickup"
  PICKED_UP --> COMPLETED: "driver arrives at dropoff"
  COMPLETED --> [*]
  CANCELLED --> [*]
```

### Tick Loop, Movement, Timeouts & Parity Audit (`TripSimulation.step()`)
1. **Simulated Time:** Default tick interval is `tickMs = 500` ms with `speed` multiplier (`1x`, `5x`, or `20x`), so each tick advances `dtSec = (tickMs / 1000) * speed`.
2. **Poisson Arrivals:** Computes `lambda = (requestsPerMin / 60) * dtSec` and samples arrival count via Knuth's algorithm (`samplePoisson`), creating `WAITING` requests.
3. **Matching & Timeout:** For each `WAITING` request, `_tryMatchRequest` queries `activeEngine.knn(pickup.lat, pickup.lng, k, a => a.available === true)` and picks the best `scoreDispatchCandidate` within `maxRadiusM` (default `5000` m). Unmatched requests older than `waitTimeoutSec` (`20` s) become `CANCELLED`.
4. **1-in-10 BruteForce Parity Audit:** Whenever `this.metrics.matches % 10 === 0`, `_tryMatchRequest` runs the exact same query on `this.bruteEngine`, records `bruteLatencyUs`, increments `parityChecks`, and increments `parityMismatches` if the returned driver ID list differs.
5. **Movement & ETA:** Moving drivers (`TO_PICKUP` / `ON_TRIP`) advance by `travelBudgetM = (city.avgSpeedKmh * 1000 / 3600) * dtSec` along `driver.path` (`advanceAlongPath`). `IDLE` drivers wander slowly (~15% per tick) and accumulate `idleSeconds`. In the UI (`web/src/App.jsx`), Rider View computes live ETA from the driver's current coordinates to pickup/drop-off divided by `avgSpeedKmh`.

---

## 6. Backend API

### REST Endpoints (`server/src/app.js`)

| Method | Path | Parameters / Body | Response Shape | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health` | — | `{ ok, city, n, layout, redisConnected }` | Health check for Render |
| `GET` | `/cities` | — | `{ defaultCity, cities: [...] }` | List NYC & Hyderabad configs |
| `GET` | `/drivers` | `?limit=20000` | `{ city, cityConfig, n, layout, bbox, params, drivers }` | Initial driver list & city metadata |
| `POST` | `/drivers` | `{ id, lat, lng, type?, available?, rating? }` | `201 { ok, driver }` | Insert/update driver across all engines |
| `PUT` | `/drivers/:id/location` | `{ lat, lng }` | `{ ok, id, lat, lng }` (or `404`) | $O(1)$ driver move + WS broadcast |
| `GET` | `/nearest` | `?lat=&lng=&k=5&type=&available=&engine=h3&cellSize=&res=` | `{ engine, unit, params, n, results, stats, takenUs, brute: { stats, takenUs, agree } }` | $k$-NN query + BruteForce parity check |
| `GET` | `/explain` | `?lat=&lng=&k=5&type=&available=&engine=h3\|square&cellSize=&res=` | `{ engine, unit, params, results, stats, steps }` | Ring-by-ring trace for Query Explainer |
| `GET` | `/dispatch` | `?lat=&lng=&k=5&type=&available=true&maxRadiusM=5000&engine=h3` | `{ engine, unit, n, results, stats, takenUs }` | Dispatch-scored $k$-NN with radius filter |
| `POST` | `/batch-match` | `{ riders: [{ id, lat, lng, type? }], engine?, maxRadiusM? }` | `{ engine, takenUs, assignments, unmatchedRiders }` | Multi-rider matching without double-booking |
| `POST` | `/seed` | `?n=5000&layout=uniform\|clustered` (or body) | `{ ok, n, layout, cellSizeKm, h3Res }` | Regenerate drivers and rebuild indexes |
| `GET` | `/bench` | `?sizes=1000,5000,20000&queries=200&k=5&layout=uniform` | `{ sizes, k, layout, city, queriesCount, results }` | Run scaling benchmark + optional `redisGeo` |
| `GET` | `/cells` | `?engine=h3\|square` | `{ engine, params, cells: [{ id, count, polygon }] }` | Populated cell polygons for map overlay |
| `GET` | `/sim/status` | — | `{ running, tickMs, speed, city, engine, rate, k, driverCount, layout, rushHour, redisConnected, hasRedisSnapshot }` | Current simulation config & status |
| `GET` | `/sim/state` | — | Snapshot + `{ simRunning, redisConnected, hasRedisSnapshot, cacheHitRate }` | Full simulation state |
| `POST` | `/sim/start` | `{ tickMs? }` | `{ ok, running, tickMs, speed }` | Start 500ms tick loop & 1s metrics timer |
| `POST` | `/sim/stop` | — | `{ ok, running: false }` | Pause simulation loop |
| `POST` | `/sim/config` | `{ city?, rate?, speed?, k?, engine?, driverCount?, layout?, rushHour? }` | `{ ok, city, rate, speed, k, engine, driverCount, layout, rushHour }` | Update sim parameters & broadcast snapshot |
| `POST` | `/sim/restore` | — | `{ ok, city, driverCount }` (or `503`/`404`) | Restore simulation snapshot from Redis |
| `POST` | `/sim/surge` | `{ count=15 }` | `{ ok, created }` | Inject burst of requests around hotspot 0 |
| `POST` | `/rider/request` | `{ pickup: { lat, lng }, dropoff: { lat, lng } }` | `201 { ok, request, routeSource, polyline, cacheHitRate }` | Create user trip with OSRM/cached route |

### WebSocket `/stream` Messages (`server/src/app.js`)

| Message `type` | Trigger | Example Payload |
| :--- | :--- | :--- |
| `snapshot` | On WS connect, `/sim/config`, `/sim/restore` | `{ "type": "snapshot", "city": "nyc", "n": 1000, "drivers": [...], "requests": [...], "metrics": {...}, "redisConnected": false }` |
| `driver_updates` | Every simulation tick (moving drivers only) | `{ "type": "driver_updates", "updates": [{ "id": "drv-12", "lat": 40.751, "lng": -73.984, "state": "TO_PICKUP" }] }` |
| `events` | Simulation lifecycle events | `{ "type": "events", "events": [{ "type": "matched", "requestId": "req-4", "driverId": "drv-12", "distM": 310.4, "isUser": true }] }` |
| `metrics` | Every 1 second while sim runs | `{ "type": "metrics", "simTimeSec": 12.5, "matches": 14, "cancellations": 0, "driversByState": { "IDLE": 992, "TO_PICKUP": 5, "ON_TRIP": 3 }, "activeLatencyUs": 31.2, "bruteLatencyUs": 210.4, "cacheHitRate": 0.5, "redisConnected": false }` |
| `sim_status` | `/sim/start` or `/sim/stop` | `{ "type": "sim_status", "running": true, "tickMs": 500, "speed": 5 }` |
| `driver_upsert` / `driver_move` / `match` / `seed` | `POST /drivers`, `PUT /drivers/:id/location`, `GET /nearest`, `POST /seed` | `{ "type": "match", "query": { "lat": 40.73, "lng": -73.99, "k": 5, "engine": "h3" }, "results": [...], "takenUs": 29.5 }` |

### Redis Usage & OSRM Routing (`server/src/redis.js`, `server/src/osrm.js`)
- **Optional Connection (`createRedisClient`):** Reads `REDIS_URL` (`maxRetriesPerRequest: 1`, `enableOfflineQueue: false`). If unset or unreachable, logs once and returns `null`.
- **Route Cache (`RouteCache`):** Key `route:{pLat4},{pLng4}->{dLat4},{dLng4}`, 24h TTL (`86400` s) in Redis + 500-entry in-memory LRU fallback. Tracks `hits`, `misses`, and `hitRate`.
- **State Persistence:** `saveSimulationSnapshot` writes `meta`, `drivers`, `requests`, and `recentTrips` to `ridegrid:sim:snapshot` every 1 second using a single Redis `pipeline()` with a 1-hour TTL (`3600` s).
- **Pub/Sub Fan-out:** `createPubSubHub` publishes `driver_updates`, `events`, and `metrics` to `ridegrid:driver_updates`, `ridegrid:events`, and `ridegrid:metrics`, subscribing via `redisClient.duplicate()`. Without Redis, it delivers directly in-process.
- **OSRM (`getRoutePolyline`):** Checks `RouteCache` first, then fetches `${OSRM_BASE_URL}/route/v1/driving/{lng1},{lat1};{lng2},{lat2}?overview=full&geometries=geojson` with a `3000` ms `AbortController` timeout, falling back to a 2-point straight line on error.

---

## 7. Frontend

- **Views (`web/src/App.jsx`):** Top navigation switches between **Ops Map**, **Rider View**, **Live Graphs** (`LiveMetricsCharts.jsx`), and **Benchmarks** (`BenchmarkPage.jsx`).
- **Canvas Driver Rendering & `requestAnimationFrame` Interpolation (`web/src/components/MapView.jsx`):**
  - Uses Leaflet's `L.canvas({ padding: 0.5 })` across 7 `L.layerGroup()` layers (`cells`, `demand`, `explainer`, `drivers`, `requests`, `hotspots`, `match`), avoiding slow DOM markers.
  - Persistent `circleMarker`s are stored in `markerMapRef` and coloured by state: `IDLE` grey (`#94a3b8`), `TO_PICKUP` amber (`#f59e0b`), `ON_TRIP` green (`#22c55e`).
  - Incoming `driver_updates` set target coordinates in `animStateRef`, and a continuous `requestAnimationFrame` loop (`stepAnim`) interpolates `marker.setLatLng(...)` over `450` ms for smooth 60fps motion.
- **Map Overlays & Tiles:** Basemap uses configurable `VITE_TILE_URL` (default OpenStreetMap) with `.leaflet-tile-pane { filter: invert(1) hue-rotate(180deg) brightness(0.9) contrast(0.9); }` in `web/src/styles.css` so overlays keep true colours. Supply heatmap colours cells blue/amber/red by driver count; Demand layer draws red circles (`#f43f5e`) at active request pickups; Hotspot labels show permanent tooltips.
- **Query Explainer:** Animates ring polygons (`#38bdf8` past, `#f59e0b` current), dashed green $k$-th distance circle, and solid purple safe-radius circle from `GET /explain`.
- **Rider View:** Clicking pickup then drop-off (or **Quick Demo Ride**) calls `POST /rider/request`, draws the OSRM polyline (`#38bdf8`), renders the assigned vehicle with a glowing `L.divIcon` (`🏍️` / `🛺` / `🚕`), and updates remaining distance (miles in NYC) and ETA countdown live.
- **Live 60s Charts (`LiveMetricsCharts.jsx`):** Keeps the last 60 `metrics` WebSocket frames (`animation: false`) to plot Active vs. BruteForce latency, Drivers by State, Matched vs. Cancelled requests, a 5-bucket Rider Wait-Time Histogram, plus Redis status and cache hit rate.

---

## 8. Benchmarks

### Methodology (`packages/bench/src/index.js`, `packages/bench/src/run.js`)
- **Dataset:** Deterministic seeded NYC drivers (`generateDrivers({ count: n, layout, cityId: 'nyc', seed: 42 })`) and 200 timed queries (`warmupCount: 40`, `k = 5`).
- **Correctness Gate:** `assertExactParity` runs before timing and throws if `SquareGrid` or `H3Grid` disagrees with `BruteForce` on any query.
- **Timing:** `process.hrtime.bigint()` converted to microseconds (`us`), reporting `meanUs`, `medianUs`, `p95Us`, `avgPointsMeasured`, `avgCellsChecked`, `avgRings`, `speedupVsBrute`, and `latencyReductionPct`.
- **Re-running:** `npm run bench` (writes `docs/benchmark.json` and `docs/benchmark.csv`) or via the UI **Benchmarks** tab (`GET /bench`).

### Scaling Results (NYC, Uniform Layout, $k = 5$, 200 Queries, `docs/benchmark.json`)

| Drivers ($n$) | BruteForce (GC) Mean / Median (us) | SquareGrid Mean / Median (us) | Square Pts | Square Speedup | H3Grid Mean / Median (us) | H3 Pts | H3 Speedup | RedisGeo |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `1,000` | `181.93` / `175.13` | `4.73` / `4.48` | `27.4` | **37.1x** (`97.3%`) | `33.01` / `32.54` | `43.95` | **5.51x** (`81.86%`) | `null` *(no Redis)* |
| `5,000` | `1065.88` / `1040.17` | `4.99` / `4.88` | `29.11` | **207.13x** (`99.52%`) | `28.24` / `26.04` | `39.4` | **37.74x** (`97.35%`) | `null` *(no Redis)* |
| `20,000` | `5411.72` / `4961.79` | `15.23` / `11.21` | `29.08` | **365.31x** (`99.73%`) | `43.72` / `39.21` | `87.97` | **123.78x** (`99.19%`) | `null` *(no Redis)* |

### Uniform vs. Clustered ($n = 20{,}000$), Parameter Sweeps, Move Throughput & Hotspot Refinement

- **Uniform vs. Clustered ($n = 20{,}000$, city-wide queries):**
  - Uniform: SquareGrid `15.23 us` (`29.08` pts, `365.31x`), H3Grid `43.72 us` (`87.97` pts, `123.78x`).
  - Clustered: SquareGrid `74.67 us` (`331.15` pts, `74.25x`), H3Grid `187.94 us` (`264.01` pts, `28.95x`).
- **SquareGrid Cell-Size Sweep ($n = 20{,}000$):** `0.2 km` (`4.68 us`, `20.73` pts), `0.35 km` (`7 us`, `41.59` pts), `0.5 km` (`18.37 us`, `80.75` pts), `1 km` (`46.42 us`, `222.69` pts), `2 km` (`110.5 us`, `520.36` pts), `4 km` (`226.94 us`, `1015.63` pts).
- **H3Grid Resolution Sweep ($n = 20{,}000$):** `res 6` (`382.51 us`, `535.8` pts), `res 7` (`189.71 us`, `147.78` pts), `res 8` (`189.75 us`, `493.4` pts), `res 9` (`42.29 us`, `88.8` pts), `res 10` (`39.36 us`, `30.87` pts).
- **Driver `move()` Throughput ($n = 20{,}000 \times 5$ steps = `100,000` moves):**
  - `BruteForce`: `22,749,459 moves/sec` (`4.4 ms`)
  - `SquareGrid`: `11,189,385 moves/sec` (`8.94 ms`)
  - `H3Grid`: `1,282,973 moves/sec` (`77.94 ms`)
- **H3 Hotspot Refinement Before vs. After (Clustered $n = 20{,}000$, hotspot queries, $T = 64$, `96` refined cells):**
  - Before (flat `res 9`): `492.51 us` mean (`1,240.38` pts measured)
  - After (refined `res 9 -> 10`): `161.55 us` mean (`255.24` pts measured) — **3.05x speedup**, **79.42% points reduction**.

### What the Numbers Do and Do Not Show
- **What they show:** Relative algorithmic efficiency of spatial pruning vs. linear scan in single-threaded Node.js V8, and the exact cost of `h3-js` hex math vs. integer square math.
- **What they do NOT show:** Production network latency, TLS/HTTP parsing overhead, GC pauses under concurrent multi-core load, or `RedisGeoEngine` network round-trip latency (since Redis was not running when `docs/benchmark.json` was generated, `redisGeo` is `null`).

---

## 9. Testing

### How to Run
Run the entire test suite from `ridegrid/` with:
```bash
npm test
```
Vitest (`vitest.config.js`) discovers all `packages/**/*.test.js` and `server/**/*.test.js` files.

### Latest Verified Run
- **Command:** `npm --prefix ridegrid test`
- **Result:** **`16` test files passed**, **`57` tests passed, `2` skipped (`59` total)** in `5.73s`.
- **Why 2 skipped:** `packages/engine/test/redisGeo.test.js` (1 test) and `server/test/redis.test.js` (1 test) probe `127.0.0.1:6379` and call `ctx.skip()` cleanly when no Redis server is running.

### Test Inventory (16 Files)

| Package | File | Tests | What It Verifies |
| :--- | :--- | :--- | :--- |
| `engine` | `test/geo.test.js` | 4 | `toRadians`, `euclideanDistance`, `greatCircleDistance`, `createProjector` round-trip |
| `engine` | `test/bruteForce.test.js` | 5 | `insert`, `move`, `remove`, `filter`, `k=0`, `k>n`, duplicate tie-breaking |
| `engine` | `test/squareGrid.test.js` | 4 | PDF Examples 1 & 2, Exercise naive-stop regression test, geo adapter parity |
| `engine` | `test/fuzzSquareGrid.test.js` | 5 | 2,500 Cartesian + 500 geo fuzz trials vs `BruteForce`, borders, duplicates |
| `engine` | `test/squareGridMutations.test.js` | 4 | `remove` bucket pruning, `move` across cells, `filter`, 400 interleaved ops |
| `engine` | `test/h3Grid.test.js` | 4 | Autotuner, mutations, 1,500 fuzz trials (res 7–10), pentagon fallback |
| `engine` | `test/h3Hotspot.test.js` | 2 | `T=64` points reduction + 800 heavily clustered fuzz trials vs `BruteForce` |
| `engine` | `test/explain.test.js` | 1 | `explain()` matches `knn()` results and `steps.length === stats.rings` |
| `engine` | `test/dispatch.test.js` | 2 | `dispatchRank` (rating/idle penalties, `maxRadiusM`) & `batchMatch` no double-booking |
| `engine` | `test/redisGeo.test.js` | 2 (1 skipped) | Missing client error; `RedisGeoEngine` fuzz vs `BruteForce` (when Redis is up) |
| `sim` | `test/sim.test.js` | 2 | Deterministic driver/query generation and `stepDrivers` bounds |
| `sim` | `test/cities.test.js` | 3 | NYC default, water rejection (`isPointOnLand`), NYC H3 autotuner |
| `sim` | `test/simulation.test.js` | 4 | `setAttrs`, no double-booking, trip completion, timeout cancel, 1-in-10 parity |
| `bench` | `test/bench.test.js` | 2 | `benchmarkSize` parity gate, `runParameterSweeps`, `runMoveThroughput` |
| `server` | `test/api.test.js` | 11 | `supertest` coverage for all REST endpoints + live `ws` `/stream` events |
| `server` | `test/redis.test.js` | 4 (1 skipped) | In-memory `RouteCache` LRU, null fallback, pub/sub; live Redis round-trip |

---

## 10. Deployment and Configuration

### Environment Variables

**Server (`server/.env.example`):**

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3001` | HTTP & WebSocket server port |
| `REDIS_URL` | *(unset — optional)* | Redis connection string (`redis://...` or `rediss://...`); if unset/unreachable, runs in-memory |
| `OSRM_BASE_URL` | `https://router.project-osrm.org` | Routing API base URL for `POST /rider/request` |
| `SEED_FILE` | `server/data/seed-drivers.json` | Initial JSON driver seed file loaded on startup |

**Frontend (`web/.env.example`):**

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `VITE_API_URL` | `http://localhost:3001` | Base URL for REST calls in `web/src/api.js` |
| `VITE_WS_URL` | `ws://localhost:3001/stream` | WebSocket URL (`wss://.../stream` in production) |
| `VITE_TILE_URL` | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | Leaflet basemap tile template |

### Production Hosting (Vercel + Render Free Tiers)
- **Frontend on Vercel (`web/vercel.json`):** Set Root Directory to `web`, build command `npm run build`, output directory `dist`. `vercel.json` rewrites all routes to `/index.html`. Set `VITE_API_URL=https://<your-render-app>.onrender.com` and `VITE_WS_URL=wss://<your-render-app>.onrender.com/stream` (browsers block insecure `ws://` from an `https://` page).
- **Backend on Render (`render.yaml`):** Blueprint deploys `ridegrid-api` on `plan: free` with `buildCommand: npm install`, `startCommand: npm start --workspace=@ridegrid/server`, and `healthCheckPath: /health`. Optionally attach a free-tier Redis (e.g., Upstash) via `REDIS_URL`.
- **Free-Tier Limitations to Know:**
  1. **Cold-start sleep:** Render free services sleep after ~15 minutes of inactivity; waking takes ~30–50 seconds and resets in-memory `TripSimulation` state (unless `REDIS_URL` is attached to restore via `POST /sim/restore`).
  2. **Ephemeral filesystem:** Runtime changes are not persisted to disk across redeploys.

### Running Locally (Step by Step)
```bash
# 1. Install all npm workspace dependencies
npm install

# 2. (Optional) Start Redis locally on macOS (no Docker required)
brew install redis
brew services start redis
redis-cli ping   # should print PONG

# 3. Verify all tests pass
npm test

# 4. Start backend (:3001) and frontend (:5173) in separate terminals
npm start --workspace=@ridegrid/server
npm run dev --workspace=@ridegrid/web
```

---

## 11. Design Decisions and Trade-offs

| Decision | Chosen | Alternative | Why Chosen & Trade-off |
| :--- | :--- | :--- | :--- |
| **Grid vs. Tree** | Hash-bucketed Grids (`SquareGrid`, `H3Grid`) | $k$-d tree / Quadtree / R-tree | Drivers move continuously; grid `move()` is $O(1)$ average without tree rebalancing. Trade-off: grids assume roughly bounded density unless refined (`T = 64`). |
| **H3 vs. SquareGrid** | Support both | Only SquareGrid | `SquareGrid` is 2.9x faster in pure CPU (`15.23 us` vs `43.72 us` at 20k) due to integer keys and `Math.hypot`, while `H3Grid` gives uniform hexagonal neighbors and global hierarchical IDs for supply/demand heatmaps. |
| **In-Process vs. Redis Hot Path** | In-process `SquareGrid`/`H3Grid` for matching; Redis only for cache, snapshots, pub/sub, and benchmark | Redis `GEOSEARCH` on every dispatch | Avoids TCP network round-trips on the matching hot path. Trade-off: each server holds its own copy of driver positions in RAM. |
| **Straight-Line vs. OSRM** | Straight-line for background sim; OSRM (+ 24h Redis cache) for user trips only | OSRM for all 20,000 drivers | Public OSRM demo servers cannot sustain thousands of routes/sec. Using OSRM only for `POST /rider/request` keeps background sim fast and zero-rate-limit. |
| **Canvas vs. DOM Markers** | Leaflet `L.canvas()` + `requestAnimationFrame` | `L.marker` DOM elements | 20,000 DOM nodes freeze the browser; a single `<canvas>` renders 20,000 `circleMarker`s smoothly. |
| **H3 Hotspot Refinement** | Per-coarse-cell `res + 1` sub-buckets at `T = 64` | Global `cellToChildren` lookup | H3 aperture-7 child hexes protrude across parent boundaries; storing sub-buckets per coarse cell prevents missed drivers at the cost of a small extra `Map` per crowded cell. |

---

## 12. Limitations and Future Work

1. **No Authentication or Roles:** Intentionally omitted per project scope; any client can call `/sim/start`, `/seed`, or `/drivers`. *Next step:* add API keys or JWT middleware for Ops endpoints.
2. **In-Memory State & Single-Process Limits:** `TripSimulation` runs on a single Node.js event loop; `Redis` snapshot TTL is 1 hour (`SNAPSHOT_TTL_SEC = 3600`). *Next step:* shard cities/regions across worker processes or horizontal pods using Redis pub/sub.
3. **`RedisGeoEngine.attrsMap` is In-Memory (`packages/engine/src/redisGeo.js` line 35):** Attributes (`available`, `type`) are stored in a local `Map` rather than a Redis Hash. *Next step:* store driver attributes in a Redis Hash (`HSET` / `HMGET`) for multi-server `RedisGeoEngine` consistency.
4. **Straight-Line Background Movement:** Background simulated drivers move in straight lines between pickup and drop-off rather than snapping to NYC streets. *Next step:* precompute a local road-network graph (e.g., OSMnx / Contraction Hierarchies) for offline street routing.
5. **Coarse NYC Land Mask:** `NYC_LAND_POLYGONS` uses 3 coarse polygons (Manhattan, Brooklyn/Queens, South Bronx), so small parks/canals or Staten Island are approximated. *Next step:* use a higher-resolution GeoJSON borough mask.
6. **Two Separate State Holders in Server:** `server/src/app.js` maintains both `RideGridState` (used by `/nearest`, `/explain`, `/dispatch`, `/batch-match`) and `TripSimulation` (used by `/sim/*` and `/rider/request`), synchronized on `/sim/config` and `/seed` via `syncStateFromSim()`. *Next step:* unify them into a single engine-backed state store.

---

## 13. Interview Preparation

### Algorithms & Stop Rule
1. **Why isn't finding $k$ drivers in ring `0` enough to stop searching?**  
   If the rider sits near a cell edge, a driver inside the same cell can still be farther away than an unseen driver just across the cell boundary. In `SquareGridCartesian.knn()` (`packages/engine/src/squareGrid.js`), we must expand until `kthDist <= safe`.
2. **Walk through your SquareGrid `safe` formula.**  
   `safe = Math.min(x - (cx - r)*cs, (cx + r + 1)*cs - x, y - (cy - r)*cs, (cy + r + 1)*cs - y)`. It is the minimum perpendicular distance from `(x, y)` to the outer boundary of the searched $(2r+1) \times (2r+1)$ block. Any unsearched driver lies outside that block, so its distance is at least `safe`.
3. **Why did you use an integer key `cellX * G + cellY` instead of string keys like `` `${cellX},${cellY}` ``?**  
   String keys allocate and hash a new string on every cell lookup inside hot `knn` loops. With `G = Math.max(gridWidth, gridHeight)`, `cellX * G + cellY` is collision-free for all in-bounds cells and uses fast integer hashing.
4. **How do you traverse ring `r` without scanning the interior cells again?**  
   In `SquareGridCartesian.knn()` (`packages/engine/src/squareGrid.js`), we loop only the 4 perimeter edges: top/bottom rows `cx - r .. cx + r` and left/right columns `cy - r + 1 .. cy + r - 1` (excluding corners so no cell is scanned twice), clamped to `[0, gridWidth - 1]` and `[0, gridHeight - 1]`.
5. **Why does `BruteForce` exist in production code if it's slow?**  
   It is our ground-truth oracle: fuzz tests verify 0 mismatches against it, `GET /nearest` returns `brute.agree`, and `TripSimulation` audits 1 in 10 matches against `BruteForce`.

### Complexity
6. **What is the time complexity of `insert`, `move`, `remove`, and `setAttrs` in `SquareGrid` and `H3Grid`?**  
   All four are $O(1)$ average because they do a single coordinate-to-cell hash (`Math.floor` or `latLngToCell`) and $O(1)$ `Map`/`Set` updates. `move()` only touches cell `Set`s when a driver crosses a cell boundary.
7. **What is the time complexity of `knn` and when does it degrade?**  
   $O(m \log m)$ where $m$ is the number of drivers scanned before `kthDist <= safe`. Under uniform density (~2.5 drivers/cell) and small $k$, $m = O(k)$ so `knn` is $O(1)$ expected. It degrades toward $O(n \log n)$ if all drivers cluster in one cell or a rare `filter` forces scanning the whole map.
8. **What is the space complexity of your indexes?**  
   $O(n + C)$ where $n$ is the number of drivers and $C \le n$ is the number of populated cells (empty cells are pruned in `_removeFromCell`).

### H3 & Hotspot Refinement
9. **Why use Uber H3 hexagons instead of squares?**  
   Squares have two neighbor distances (1x orthogonal, $\sqrt{2}$x diagonal), whereas hexagons have 6 equidistant neighbors, reducing directional bias and giving clean hierarchical IDs for supply/demand heatmaps.
10. **How does your H3 resolution autotuner (`chooseH3Resolution`) work?**  
    In `packages/engine/src/h3Grid.js`, it computes `wantedAreaKm2 = (cityAreaKm2 * 2.5) / n` and picks the resolution `0..15` whose `getHexagonAreaAvg(res, UNITS.km2)` is closest, targeting ~2.5 drivers per hexagon.
11. **Why is the H3 stop rule `safe(r) = 1.2 * (r - 1) * e` instead of `1.5 * r * e`?**  
    H3 hexagons on a sphere are not perfectly regular (~±20% edge-length variation). Using conservative bounds $e_{\min} = 0.8e$ and $e_{\max} = 1.2e$ gives `1.5*(r+1)*0.8e - 2*1.2e = 1.2*(r-1)*e`, which we confirmed with 0 mismatches across 1,500+ fuzz trials.
12. **How do you handle H3 pentagons?**  
    There are 12 pentagons at every H3 resolution where `gridRingUnsafe(origin, r)` throws. `_ringCells()` (`packages/engine/src/h3Grid.js`) catches that error and falls back to `gridDisk(origin, r)` minus `gridDisk(origin, r - 1)`.
13. **Tricky Follow-up — What breaks with clustered data, and how did you fix it?**  
    In hotspots like Times Square, one H3 cell can hold hundreds of drivers, turning cell scans into mini brute-force scans. At `T = 64` drivers (`hotspotThreshold`), `_maybeRefineCell` indexes that cell's drivers at `res + 1`. Crucially, because H3 aperture-7 child hexagons overlap parent boundaries, we store sub-buckets **inside** `this.refinedCells.get(coarseCell)` so no boundary-lobe driver is missed, and prune distant child hexes in `scanRefinedCell` using `centerDist - 1.4 * childEdgeLengthM`.

### Benchmarking & Performance
14. **Tricky Follow-up — Why does `SquareGrid` beat `H3Grid` in your benchmark (`15.23 us` vs `43.72 us` at 20k)?**  
    `SquareGrid` uses simple `Math.floor` + `Math.hypot` over `8.88` cells (`29.08` points), while `H3Grid` runs spherical `latLngToCell` / `gridRingUnsafe` bit-packing and trigonometric `greatCircleDistance` over `22.15` cells (`87.97` points) because its conservative `1.2*(r-1)*e` stop rule checks ~1 extra ring.
15. **How did you make sure your benchmark timings weren't skewed by cold JIT or unfair baselines?**  
    `benchmarkSize()` (`packages/bench/src/index.js`) runs `warmupCount = 40` warm-up queries before timing `200` queries with `process.hrtime.bigint()`, compares `SquareGrid` to Euclidean `BruteForce` and `H3Grid` to great-circle `BruteForce`, and runs `assertExactParity` before timing.

### System Design & Redis
16. **Tricky Follow-up — Why not put the matching hot path in Redis GEO (`GEOSEARCH`)?**  
    Every Redis query pays a TCP network round-trip, whereas `SquareGrid`/`H3Grid` run in-process in `15–44 us`. We keep Redis out of the hot path and use it only for OSRM route caching, batched snapshot persistence, pub/sub WS fan-out, and `RedisGeoEngine` benchmarking.
17. **When *would* Redis GEO be the right choice?**  
    When multiple stateless API servers must share one mutable spatial index without maintaining custom spatial code or in-memory state sync.
18. **Tricky Follow-up — How would you scale RideGrid to 10+ API servers and 1 million drivers?**  
    Partition drivers by city or coarse H3 parent cell (e.g. res 4–5) across stateful matcher shards, keep each shard's index in-process, and use Redis pub/sub (or Kafka) to fan out location updates and WebSocket events to stateless gateway servers.
19. **Why do you batch Redis state persistence once per second with `pipeline()` instead of writing on every `move()`?**  
    Writing per driver per tick at 20,000 drivers would issue thousands of Redis commands/sec. `saveSimulationSnapshot` (`server/src/redis.js`) sends one `pipeline()` per second with a 1-hour TTL.
20. **How does `batchMatch` prevent double-booking?**  
    In `packages/engine/src/dispatch.js`, it collects candidate `(riderId, driverId, distM)` edges for all simultaneous riders, sorts by `distM` ascending, and greedily assigns while tracking `matchedRiders` and `claimedDrivers` `Set`s.

### Simulation, Frontend, Testing & Deployment
21. **How does the NYC land mask work without a heavy GIS library?**  
    `NYC_LAND_POLYGONS` in `packages/sim/src/cities.js` defines 3 coarse polygons (Manhattan, Brooklyn/Queens, South Bronx), and `isPointOnLand` uses ray-casting point-in-polygon to reject Hudson/East River/Harbor points.
22. **How do you render 20,000 moving drivers smoothly in the browser?**  
    `MapView.jsx` uses Leaflet's `L.canvas()` renderer (one `<canvas>` instead of 20,000 DOM nodes) and a `requestAnimationFrame` loop (`stepAnim`) that interpolates `circleMarker` coordinates between 500ms server ticks.
23. **How does Rider View handle OSRM failures or rate limits?**  
    `getRoutePolyline()` (`server/src/osrm.js`) checks `RouteCache` first, calls OSRM with a `3000` ms `AbortController` timeout, and falls back to a 2-point straight line if OSRM fails. Background simulated drivers never call OSRM.
24. **Tricky Follow-up — How did you verify correctness across all edge cases?**  
    We wrote PDF example & naive-stop regression tests (`squareGrid.test.js`), 3,000 `SquareGrid` fuzz trials, 1,500 `H3Grid` fuzz trials (including pentagons), 800 clustered hotspot fuzz trials, interleaved `move`/`remove`/`filter` tests, and a 1-in-10 runtime `BruteForce` audit inside `TripSimulation`.
25. **What breaks on free-tier Render/Vercel deployment if misconfigured?**  
    Using `ws://` instead of `wss://` in `VITE_WS_URL` gets blocked as mixed content on HTTPS Vercel; also Render free tier sleeps after ~15 min inactivity, losing in-memory simulation state unless `REDIS_URL` is configured for `POST /sim/restore`.
26. **If you had 2 more weeks, what would you change?**  
    Unify `RideGridState` and `TripSimulation` into one shared state holder in `server/`, move `RedisGeoEngine.attrsMap` into a Redis Hash, and add an offline street-graph router for background drivers.

---

## 14. Presentation Guide

### 5-Minute Talk Outline
- **0:00 – 0:50 | Problem & Baseline:** Why nearest-driver dispatch matters and why `BruteForce` ($O(n \log n)$) wastes CPU at $n = 20{,}000$.
- **0:50 – 2:00 | SquareGrid & Stop Rule:** Integer cell hashing ($O(1)$ updates), perimeter ring expansion, and why `kthDist <= safe` is required (using the PDF Exercise).
- **2:00 – 3:10 | H3Grid, Autotuner & Hotspot Fix:** Hexagonal symmetry, ~2.5 drivers/cell autotuner, `1.2*(r-1)*e` stop rule, and $T = 64$ hotspot refinement (`3.05x` faster on clustered data).
- **3:10 – 4:10 | NYC Simulation, Redis & Architecture:** Why matching stays in-process while Redis handles route cache, snapshots, and pub/sub; Rider View OSRM routing.
- **4:10 – 5:00 | Benchmarks, Testing & Q&A:** `365.31x` (SquareGrid) and `123.78x` (H3Grid) speedups at 20k, 57 passing tests (5,300+ fuzz trials with 0 mismatches).

### 3-Minute Live-Demo Script
1. **Start:** Open `http://localhost:5173` (NYC Ops Map, `1,000` drivers). Switch to `20k` + `Brute`, click Manhattan $\to$ point out `20000 / 20000` points measured.
2. **Explainer:** Switch to `Square` or `H3`, click the same spot, click **Animate Ring Expansion** $\to$ show dashed green $k$-th circle vs purple safe boundary and `✓ Agrees with BruteForce`.
3. **Live Sim & Surge:** Click **Start Sim**, set speed `5x`, enable **Supply Heatmap** + **Demand Layer**, click **Surge (Times Sq)** $\to$ watch `IDLE` (grey) $\to$ `TO_PICKUP` (amber) $\to$ `ON_TRIP` (green).
4. **Rider View:** Switch to **Rider View**, click **Quick Demo Ride** (or tap pickup & drop-off) $\to$ show `🏍️`/`🚕` moving along the OSRM route with live ETA in miles.
5. **Graphs & Benchmarks:** Open **Live Graphs** (latency & wait histogram) and **Benchmarks** (1k/5k/20k bar chart).

### Team of 3 Split & Personal Ownership Answer
- **Student 1 (Engines & Benchmarks):** `packages/engine` (`SquareGrid`, `H3Grid`, hotspot refinement, `dispatch.js`) + `packages/bench` + fuzz tests.
- **Student 2 (Simulation, Redis & Backend):** `packages/sim` (NYC config, land mask, `TripSimulation`) + `server/` (Express, WS `/stream`, `redis.js`, `osrm.js`, `api.test.js`).
- **Student 3 (Frontend & Visualization):** `web/` (`MapView.jsx` canvas + rAF interpolation, `App.jsx` Ops/Rider views, `LiveMetricsCharts.jsx`, `BenchmarkPage.jsx`, deployment).
- **One-paragraph "What did YOU personally build and understand?" template:**  
  *"I owned the spatial indexing core and verification pipeline in `packages/engine`. I implemented the ring-by-ring expansion and geometric stop rule (`kthDist <= safe`) in `SquareGrid` and `H3Grid`, built the area-based H3 resolution autotuner and $T = 64$ hotspot refinement with aperture-7 sub-bucket pruning, and wrote over 5,000 randomized fuzz trials against `BruteForce` to prove 0 mismatches before integrating the engine into our NYC Express/WebSocket server and benchmarking a 123x–365x speedup at 20,000 drivers."*

---

## 15. Glossary

- **$k$-NN ($k$-Nearest Neighbors):** Finding the $k$ closest points to a query location.
- **Spatial Index:** A data structure that organizes coordinates so queries inspect only nearby regions instead of all $n$ points.
- **Ring Expansion:** Visiting grid cells outward layer by layer (`r = 0, 1, 2, ...`) around the query cell.
- **Stop Rule / Safe Radius (`safe`):** A proven lower bound on the distance to any unsearched cell; search stops once `kthDist <= safe`.
- **H3 Cell & Resolution:** Uber's hierarchical hexagonal grid (`0` = coarsest, `15` = finest); each resolution subdivides area by ~7x (**Aperture-7**).
- **Pentagon Distortion:** The 12 pentagonal cells per H3 resolution on an icosahedron where `gridRingUnsafe` fails and `gridDisk` fallback is used.
- **Geohash:** Encoding `(lat, lng)` into a 1D bit-interleaved integer (used internally by Redis GEO's 52-bit sorted set).
- **Haversine / Great-Circle Distance:** Shortest surface distance between two points on a sphere (`greatCircleDistance`).
- **Tangent-Plane Projection:** Mapping local `(lat, lng)` to planar `(x, y)` km around a city origin (`createProjector`).
- **Poisson Process:** Statistical model for independent random event arrivals at an average rate ($\lambda$).
- **LRU Cache:** Least-Recently-Used cache evicting the oldest unaccessed entry when full (`RouteCache`).
- **Pub/Sub:** Publish/Subscribe messaging (`REDIS_CHANNELS`) decoupling event producers from multiple WebSocket servers.
- **WebSocket:** Persistent full-duplex TCP connection (`/stream`) for pushing live server ticks to the browser.
- **`requestAnimationFrame` & Canvas Renderer:** Browser 60fps animation callback paired with Leaflet's `L.canvas()` to draw 20,000 markers smoothly.

---

## 16. File Map (Top 20 Files)

| # | Path | Purpose | Main Classes / Functions |
| :--- | :--- | :--- | :--- |
| 1 | `packages/engine/src/geo.js` | Planar & spherical distance + projection | `greatCircleDistance`, `euclideanDistance`, `createProjector`, `DEFAULT_BBOX` |
| 2 | `packages/engine/src/bruteForce.js` | $O(n \log n)$ oracle & baseline | `BruteForce` (`insert`, `remove`, `move`, `setAttrs`, `knn`) |
| 3 | `packages/engine/src/squareGrid.js` | Square grid + Cartesian core + explainer | `SquareGridCartesian`, `SquareGrid` (`knn`, `explain`) |
| 4 | `packages/engine/src/h3Grid.js` | H3 hex grid, autotuner, hotspot refinement | `chooseH3Resolution`, `H3Grid` (`knn`, `explain`, `_maybeRefineCell`) |
| 5 | `packages/engine/src/dispatch.js` | Operational scoring & multi-rider matching | `scoreDispatchCandidate`, `dispatchRank`, `batchMatch` |
| 6 | `packages/engine/src/redisGeo.js` | Redis GEO benchmark comparison engine | `RedisGeoEngine` (`insertBatch`, `knn`) |
| 7 | `packages/sim/src/cities.js` | NYC & Hyderabad configs + land mask | `CITIES`, `DEFAULT_CITY_ID`, `getCity`, `isPointOnLand` |
| 8 | `packages/sim/src/index.js` | Driver/query generators & random walk | `createRng`, `sampleCityPoint`, `generateDrivers`, `stepDrivers` |
| 9 | `packages/sim/src/simulation.js` | Tick-based ride lifecycle simulator | `TripSimulation` (`step`, `createRequest`, `getSnapshot`, `restoreSnapshot`) |
| 10 | `packages/bench/src/index.js` | Benchmark & sweep primitives | `benchmarkSize`, `runSizeBenchmarks`, `runParameterSweeps`, `runMoveThroughput`, `runHotspotBenchmark`, `benchmarkRedisGeo` |
| 11 | `packages/bench/src/run.js` | CLI benchmark runner (`npm run bench`) | Writes `docs/benchmark.json` & `docs/benchmark.csv` |
| 12 | `server/src/state.js` | In-memory query state for REST endpoints | `RideGridState` (`queryNearest`, `explainNearest`, `dispatchNearest`, `batchMatchRiders`) |
| 13 | `server/src/redis.js` | Optional ioredis client, cache, snapshots, pub/sub | `createRedisClient`, `RouteCache`, `saveSimulationSnapshot`, `loadSimulationSnapshot`, `createPubSubHub` |
| 14 | `server/src/osrm.js` | OSRM route fetcher with cache & fallback | `getRoutePolyline` |
| 15 | `server/src/app.js` | Express routes, sim loop & WS `/stream` | `createApp` |
| 16 | `web/src/api.js` | Frontend REST & WS URL helpers | `queryNearest`, `explainNearest`, `submitRiderRequest`, `runBenchmark`, `TILE_URL` |
| 17 | `web/src/App.jsx` | Root UI (Ops, Rider, Graphs, Benchmarks) | `App` |
| 18 | `web/src/components/MapView.jsx` | Leaflet canvas map & rAF interpolation | `MapView` |
| 19 | `web/src/components/LiveMetricsCharts.jsx` | 60-second rolling Chart.js dashboard | `LiveMetricsCharts` |
| 20 | `web/src/components/BenchmarkPage.jsx` | UI benchmark runner & bar chart | `BenchmarkPage` |

---

## 17. Verification Notes

- **Verified Commands:**
  - `npm --prefix ridegrid test`: `16` test files passed, `57` tests passed, `2` skipped (`59` total) in `5.73s`.
  - All benchmark numbers in Section 8 and throughout this guide were read directly from `docs/benchmark.json` (`generatedAt: "2026-12-13T10:36:13.362Z"`).
- **`README.md` Comparison:** All numbers in `README.md` (`181.93 / 4.73 / 33.01 us`, `1065.88 / 4.99 / 28.24 us`, `5411.72 / 15.23 / 43.72 us`, `365.31x`, `123.78x`, `11,189,385` and `1,282,973 moves/sec`, `492.51 -> 161.55 us`, `3.05x`, `79.42%`) match `docs/benchmark.json` and `docs/benchmark.csv`.
- **Items Marked `NOT FOUND IN CODE` / `null`:**
  - `redisGeo` timing rows in `docs/benchmark.json` are `null` because no Redis server was running locally when `npm run bench` executed.
  - Authentication, roles, and persistent database storage are `NOT FOUND IN CODE` (intentionally omitted per project scope).
