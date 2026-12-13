# RideGrid / NearestPlaceFinder

Real-time Uber-style spatial $k$-NN driver-matching engine and live New York City dispatch simulator built with Node.js (ESM), Express, WebSocket (`ws`), Uber H3 (`h3-js` v4), optional Redis (`ioredis`), React, Vite, Leaflet, and Chart.js.

## Problem Statement

Given $n$ live drivers (GPS coordinates + attributes such as `type`, `available`, `rating`, `idleSeconds`) and a rider's query point `(lat, lng)`, return the $k$ nearest matching drivers **without scanning all $n$ drivers**.

RideGrid implements four engines behind a shared interface (`insert`, `remove`, `move`, `setAttrs`, `knn`):

1. **BruteForce**: scans all $n$ drivers, filters, sorts, and takes $k$ ($O(n \log n)$ baseline).
2. **SquareGrid**: projected planar square grid with ring-by-ring expansion and a strict geometric stop rule (`kthDist <= safe`).
3. **H3Grid**: the same ring-expansion and stop-rule algorithm on Uber's H3 hexagonal cells, with an area-based resolution autotuner and automatic hotspot refinement ($T = 64$).
4. **RedisGeoEngine** *(benchmark/comparison only)*: backed by Redis `GEOADD` / `GEOSEARCH ... BYRADIUS`.

---

## Architecture (Where Redis Is & Is Not Used)

The **matching hot path (`SquareGrid` / `H3Grid` `knn`) stays 100% in-process** and never calls Redis. Redis is strictly optional (`REDIS_URL`): if unset or unreachable, RideGrid falls back to in-memory data structures cleanly.

```mermaid
flowchart LR
  UI["React + Leaflet + Chart.js (web/)"] <-->|REST + WS /stream| API["Express + TripSimulation (server/)"]
  API -->|In-process hot path| Grid["SquareGrid / H3Grid (packages/engine)"]
  API -->|1. Route Cache 24h TTL| Redis[("Optional Redis (ioredis)")]
  API -->|2. Snapshot Persistence| Redis
  API -->|3. Pub/Sub WS Fan-out| Redis
  API -->|4. Benchmark Comparison| RedisGeo["RedisGeoEngine (GEOADD/GEOSEARCH)"]
  API -->|User trip polyline| OSRM["OSRM Routing API"]
```

---

## Why a Grid & Why H3?

- **Why a Grid ($O(1)$ updates):** Real-time dispatch requires high-frequency GPS updates (`move`). Hash-indexed grid cells give $O(1)$ average `insert`, `remove`, `move`, and `setAttrs` without tree rebalancing.
- **Why Strict Ring Expansion (`kthDist <= safe`):** Finding $k$ drivers in ring 0 is **not** enough to stop—if the rider stands near a cell edge, an unseen driver across the boundary can be closer. Expanding ring by ring until the $k$-th candidate distance $\le \text{safe}(r)$ guarantees 0 mismatches against BruteForce.
- **Why H3 Hexagons:** Square grids have a $\sqrt{2} \approx 1.41\times$ distance ratio between orthogonal and diagonal neighbors. H3 hexagons have 6 equidistant neighbors, reducing edge distortion and giving clean hierarchical containment for supply/demand heatmaps.

---

## How the Simulation Works (`packages/sim`)

- **Cities & Land Mask:** Defaults to **New York City** (`lat 40.60–40.88`, `lng -74.03–-73.77`, average speed 19 km/h, UI distances in **miles**), with **Hyderabad** as a second city option. Uniform and clustered sampling reject water coordinates (Hudson River, East River, NY Harbor) using a polygon land mask.
- **Driver & Request Lifecycle:**
  - Drivers transition `IDLE` (grey) $\to$ `TO_PICKUP` (amber) $\to$ `ON_TRIP` (green) $\to$ `IDLE`.
  - Requests arrive via a Poisson process (`requestsPerMin`), transition `WAITING` $\to$ `MATCHED` $\to$ `PICKED_UP` $\to$ `COMPLETED` (or `CANCELLED` if no driver is within `maxRadiusM` before `waitTimeoutSec`).
  - Driver availability (`available = state === 'IDLE'`) is kept in sync via `engine.setAttrs(id, { available })`.
- **Correctness Audit:** Roughly 1 in 10 simulated matches also runs `BruteForce` on the same query to verify 0 parity mismatches and stream live latency comparison metrics.

---

## Complexity Analysis

| Operation | BruteForce | SquareGrid | H3Grid |
| :--- | :--- | :--- | :--- |
| `insert` / `remove` / `move` / `setAttrs` | $O(1)$ avg | $O(1)$ avg | $O(1)$ avg |
| `knn` (uniform density) | $O(n \log n)$ | $O(m \log m)$ ($m \ll n$, ~$O(1)$ for fixed $k$) | $O(m \log m)$ ($m \ll n$) |
| Space | $O(n)$ | $O(n + \text{populated cells})$ | $O(n + \text{populated cells})$ |

---

## Trade-offs, Hotspots & Redis GEO

- **Cell-Size / Resolution Trade-off:** Too coarse (e.g. H3 res 6) scans hundreds of drivers per cell; too fine (res 10+) expands many empty rings. Our autotuner targets ~2.5 drivers/cell (`wantedArea = cityArea * 2.5 / n`).
- **Clustered-Data Limitation & Fix:** At $n = 20{,}000$ in a clustered layout, hotspot cells (Times Square, Financial District) hold hundreds of drivers. **H3 Hotspot Refinement** promotes any cell exceeding $T = 64$ drivers into `res + 1` sub-buckets (stored per coarse cell because H3 aperture-7 child hexagons overlap parent borders) and prunes distant child hexes via the triangle inequality:
  - Clustered $n = 20{,}000$ (hotspot queries): `492.51 us` (`1,240.38` pts) $\to$ `161.55 us` (`255.24` pts) — **3.05x speedup** and **79.42% fewer points measured**.
- **In-Process Grid vs. Redis GEO:** In-process `SquareGrid`/`H3Grid` beats `RedisGeoEngine` on per-query latency because it avoids a TCP network round-trip on every `knn` call. Redis GEO is still the right choice when multiple stateless API servers must share one mutable spatial index without writing custom spatial code.

---

## Benchmark Results (NYC, $n = 1{,}000 / 5{,}000 / 20{,}000$, $k = 5$, 200 queries)

Measured via `npm run bench` (exact parity verified against `BruteForce` before timing):

| Drivers ($n$) | BruteForce Mean (us) | SquareGrid Mean (us) | Square Speedup | H3Grid Mean (us) | H3 Speedup | Avg Pts Measured (Sq / H3) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1,000 | 181.93 | 4.73 | **37.10x** (97.30% ↓) | 33.01 | **5.51x** (81.86% ↓) | 27.40 / 43.95 |
| 5,000 | 1,065.88 | 4.99 | **207.13x** (99.52% ↓) | 28.24 | **37.74x** (97.35% ↓) | 29.11 / 39.40 |
| 20,000 | 5,411.72 | 15.23 | **365.31x** (99.73% ↓) | 43.72 | **123.78x** (99.19% ↓) | 29.08 / 87.97 |

- **Move throughput ($n = 20{,}000 \times 5$ steps):** SquareGrid `11,189,385 moves/sec`, H3Grid `1,282,973 moves/sec`.

---

## Setup & Run (No Docker Required)

```bash
# 1. Install dependencies
npm install

# 2. (Optional) Start local Redis for route caching, snapshots & RedisGeo
brew install redis
brew services start redis
redis-cli ping

# 3. Run all unit, fuzz, and API tests
npm test

# 4. Run CLI engine demo and NYC benchmarks
node packages/engine/demo.js
npm run bench

# 5. Start API server (:3001) and React UI (:5173)
npm start --workspace=@ridegrid/server
npm run dev --workspace=@ridegrid/web
```

### Environment Variables
- `server/.env.example`: `PORT=3001`, `REDIS_URL=redis://localhost:6379` (optional), `OSRM_BASE_URL=https://router.project-osrm.org`, `SEED_FILE=./data/seed-drivers.json`
- `web/.env.example`: `VITE_API_URL=http://localhost:3001`, `VITE_WS_URL=ws://localhost:3001/stream`, `VITE_TILE_URL=https://tile.openstreetmap.org/{z}/{x}/{y}.png`

### Deployment (Free Tiers)
- **Frontend (`web/`):** Deploy on **Vercel** using [web/vercel.json](file:///Users/saismaran/Desktop/untitled%20folder/ridegrid/web/vercel.json) (`VITE_API_URL` and `VITE_WS_URL` pointing to your Render service).
- **Backend (`server/`):** Deploy on **Render** using [render.yaml](file:///Users/saismaran/Desktop/untitled%20folder/ridegrid/render.yaml). Optionally attach a free-tier **Upstash Redis** `REDIS_URL` in Render's environment settings.
