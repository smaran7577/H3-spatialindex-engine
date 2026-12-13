# RideGrid — Real-Time Spatial $k$-NN Driver Matching & Dispatch Simulator

**RideGrid** is an in-memory spatial indexing engine and live New York City ride-hailing dispatch simulator. Given $n$ moving drivers and a rider's GPS query, it finds the $k$ nearest matching drivers **without scanning all $n$**, comparing **BruteForce**, **SquareGrid**, **Uber H3 (`h3-js` v4)**, and **Redis GEO** behind a unified engine interface.

## Documentation

- **[Project Guide (`docs/PROJECT_GUIDE.md`)](docs/PROJECT_GUIDE.md)** — Complete architecture, algorithm proofs & worked examples, NYC simulation, REST/WebSocket API reference, benchmarks, testing, deployment, 26 interview Q&As, and presentation guide.
- **[Architecture Diagrams (`docs/ARCHITECTURE_DIAGRAMS.md`)](docs/ARCHITECTURE_DIAGRAMS.md)** — Slide-ready Mermaid diagrams for system architecture, request flows, and state machines.
- **[3-Minute Demo Script (`docs/DEMO.md`)](docs/DEMO.md)** — Live walkthrough cues for presenting RideGrid.

---

## Key Capabilities

- **Four Spatial Engines (`packages/engine`):**
  - `BruteForce`: $O(n \log n)$ ground-truth baseline (`euclidean` km & `greatCircle` m).
  - `SquareGrid`: projected planar grid with ring-by-ring expansion and a strict geometric stop rule (`kthDist <= safe`).
  - `H3Grid`: Uber H3 hexagonal grid with an area-based resolution autotuner (~2.5 drivers/cell) and automatic hotspot refinement ($T = 64$).
  - `RedisGeoEngine`: `GEOADD` / `GEOSEARCH ... BYRADIUS` comparison engine for benchmarking network-hop vs. in-process spatial indexing.
- **NYC & Hyderabad Simulation (`packages/sim`):**
  - Defaults to **New York City** (`lat 40.60–40.88`, `lng -74.03–-73.77`, 8 weighted hotspots, 19 km/h avg speed, miles UI) with polygon land-mask rejection for the Hudson River, East River, and NY Harbor.
  - Full driver (`IDLE` $\to$ `TO_PICKUP` $\to$ `ON_TRIP`) and request (`WAITING` $\to$ `MATCHED` $\to$ `PICKED_UP` $\to$ `COMPLETED` / `CANCELLED`) state machines, Poisson arrivals, and 1-in-10 `BruteForce` parity auditing.
- **Optional Redis Integration (`server/src/redis.js`):**
  - Gracefully optional via `REDIS_URL` (falls back to in-memory with zero crashes if unset or unreachable).
  - Used for **OSRM route caching** (24h TTL + in-memory LRU), **batched pipeline state persistence**, **multi-instance WebSocket pub/sub**, and the **`RedisGeoEngine` benchmark**.
- **Interactive Ops & Rider UI (`web/`):**
  - **Ops Map:** Canvas-accelerated Leaflet map (`L.canvas`) with `requestAnimationFrame` driver interpolation, H3/Square supply & demand heatmaps, hotspot labels, **Query Explainer** (animated ring expansion + $k$-th radius vs. safe boundary), **Dispatch Scoring**, **Batch Matching** (no double-booking), and **Times Square Surge**.
  - **Rider View:** Tap pickup & drop-off in NYC (or use **Quick Demo Ride**) to fetch an OSRM road route, track the matched vehicle (`🏍️` / `🛺` / `🚕`) with a live ETA countdown, and view trip completion.
  - **Live 60s Graphs & Benchmarks:** Real-time Chart.js charts (Active vs. BruteForce latency, drivers by state, matched/cancelled counts, wait-time histogram, Redis cache hit rate) and an interactive benchmark runner.

---

## Architecture

The **matching hot path (`SquareGrid` / `H3Grid` `knn`) stays 100% in-process** and never calls Redis.

```mermaid
flowchart LR
  UI["React + Vite + Leaflet + Chart.js (web/)"] <-->|REST + WS /stream| API["Express + TripSimulation (server/)"]
  API -->|In-process hot path| Grid["SquareGrid / H3Grid (packages/engine)"]
  API -->|1. OSRM Route Cache 24h TTL| Redis[("Optional Redis (ioredis)")]
  API -->|2. Batched Snapshot Persistence| Redis
  API -->|3. Pub/Sub WS Fan-out| Redis
  API -->|4. Benchmark Comparison| RedisGeo["RedisGeoEngine (GEOADD/GEOSEARCH)"]
  API -->|User trip polyline| OSRM["OSRM Routing API"]
```

---

## Algorithm & Complexity

### Why Strict Ring Expansion (`kthDist <= safe`)?
Finding $k$ drivers in ring `0` is **not** enough to stop—if a rider stands near a cell edge, an unseen driver across the boundary can still be closer. Expanding ring by ring until the $k$-th candidate distance $\le \text{safe}(r)$ guarantees **0 mismatches** against `BruteForce` across 5,000+ randomized fuzz trials.

| Operation | BruteForce | SquareGrid | H3Grid |
| :--- | :--- | :--- | :--- |
| `insert` / `remove` / `move` / `setAttrs` | $O(1)$ avg | $O(1)$ avg | $O(1)$ avg |
| `knn` (uniform density) | $O(n \log n)$ | $O(m \log m)$ ($m \ll n$, ~$O(1)$ for fixed $k$) | $O(m \log m)$ ($m \ll n$) |
| Space | $O(n)$ | $O(n + \text{populated cells})$ | $O(n + \text{populated cells})$ |

### Clustered Hotspots & Redis GEO Trade-offs
- **H3 Hotspot Refinement ($T = 64$):** In dense hotspots (Times Square, Financial District), coarse cells exceeding 64 drivers are refined into `res + 1` sub-buckets (stored per coarse cell because H3 aperture-7 child hexagons overlap parent boundaries) and pruned via triangle-inequality bounds. At $n = 20{,}000$ clustered hotspot queries, this cuts latency from `492.51 us` (`1,240.38` pts) to `161.55 us` (`255.24` pts) — a **3.05x speedup** and **79.42% fewer points measured**.
- **In-Process Grid vs. Redis GEO:** In-process grids beat `RedisGeoEngine` on per-query latency because they avoid a network round-trip on every `knn` call. Redis GEO is the right choice when multiple stateless API servers must share one mutable spatial index without maintaining custom spatial code.

---

## Benchmark Results (NYC, $n = 1{,}000 / 5{,}000 / 20{,}000$, $k = 5$, 200 queries)

Measured via `npm run bench` (exact parity verified against `BruteForce` before timing):

| Drivers ($n$) | BruteForce Mean (us) | SquareGrid Mean (us) | Square Speedup | H3Grid Mean (us) | H3 Speedup | Avg Pts Measured (Sq / H3) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1,000 | 181.93 | 4.73 | **37.10x** (97.30% ↓) | 33.01 | **5.51x** (81.86% ↓) | 27.40 / 43.95 |
| 5,000 | 1,065.88 | 4.99 | **207.13x** (99.52% ↓) | 28.24 | **37.74x** (97.35% ↓) | 29.11 / 39.40 |
| 20,000 | 5,411.72 | 15.23 | **365.31x** (99.73% ↓) | 43.72 | **123.78x** (99.19% ↓) | 29.08 / 87.97 |

- **Update Throughput ($n = 20{,}000 \times 5$ steps):** SquareGrid `11,189,385 moves/sec` | H3Grid `1,282,973 moves/sec`.

---

## Project Layout

```text
ridegrid/
├── packages/
│   ├── engine/   # BruteForce, SquareGrid, H3Grid, RedisGeoEngine, dispatch & batchMatch
│   ├── sim/      # NYC & Hyderabad city configs, land mask, TripSimulation
│   └── bench/    # Benchmark runner, sweeps, move throughput, CSV/JSON output
├── server/       # Express REST API, WebSocket /stream, OSRM cache, optional Redis
├── web/          # React + Vite + Leaflet + Chart.js Ops & Rider UI
├── docs/         # benchmark.json, benchmark.csv, DEMO.md
└── render.yaml   # Free-tier Render deployment blueprint
```

---

## Quick Start (No Docker Required)

```bash
# 1. Install workspace dependencies
npm install

# 2. (Optional) Start local Redis for route caching, state persistence & RedisGeo
brew install redis
brew services start redis
redis-cli ping

# 3. Run unit, fuzz, and API tests
npm test

# 4. Run CLI demo and NYC benchmarks
node packages/engine/demo.js
npm run bench

# 5. Start API server (:3001) and Web UI (:5173)
npm start --workspace=@ridegrid/server
npm run dev --workspace=@ridegrid/web
```

### Environment Variables & Deployment
- **Server (`server/.env.example`):** `PORT=3001`, `REDIS_URL` *(optional)*, `OSRM_BASE_URL=https://router.project-osrm.org`, `SEED_FILE=./data/seed-drivers.json`
- **Web (`web/.env.example`):** `VITE_API_URL=http://localhost:3001`, `VITE_WS_URL=ws://localhost:3001/stream`, `VITE_TILE_URL=https://tile.openstreetmap.org/{z}/{x}/{y}.png`
- **Free-Tier Hosting:** Deploy `web/` on **Vercel** ([web/vercel.json](file:///Users/saismaran/Desktop/untitled%20folder/ridegrid/web/vercel.json)) and `server/` on **Render** ([render.yaml](file:///Users/saismaran/Desktop/untitled%20folder/ridegrid/render.yaml)), optionally attaching a free-tier **Upstash Redis** `REDIS_URL`.
- **Demo Guide:** See [docs/DEMO.md](file:///Users/saismaran/Desktop/untitled%20folder/ridegrid/docs/DEMO.md) for a 3-minute walkthrough script.
