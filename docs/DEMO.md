# RideGrid — 3-Minute NYC Demo Script

## Setup Before Presenting
1. Optional Redis (for route caching, state persistence, pub/sub & RedisGeo benchmark):
   `brew install redis && brew services start redis && redis-cli ping`
   If skipped, RideGrid runs seamlessly in memory.
2. Terminal 1: `npm start --workspace=@ridegrid/server` (starts NYC API + WS on `:3001`).
3. Terminal 2: `npm run dev --workspace=@ridegrid/web` (starts Vite UI on `:5173`).
4. Open `http://localhost:5173`.

---

## 0:00 – 0:45 | Problem & Geometric Stop Rule (NYC Ops Map)
- **Say:** "Every ride-hailing dispatch answers: given $n$ live drivers in New York and a rider pin, find the $k$ nearest available drivers without scanning all $n$."
- **Show:** Select **20k** drivers and **Brute** engine, click Manhattan. Point out `20000 / 20000` points measured (~5.4 ms).
- **Show:** Switch to **Square** or **H3**, click the same spot, and click **Animate Ring Expansion**. Point out the dashed green $k$-th distance circle vs. the solid purple safe boundary, and the `✓ Agrees with BruteForce` badge.

## 0:45 – 1:35 | Live NYC Simulation, Rush Hour & Surge
- **Show:** Click **Start Sim** and set speed to **5x**. Watch grey `IDLE` drivers pick up riders (`TO_PICKUP` amber), drive them (`ON_TRIP` green), and return to `IDLE`.
- **Show:** Enable **Rush Hour**, **Supply Heatmap**, and **Demand Layer**, then click **Surge (Times Sq)** to inject a burst of Midtown requests.

## 1:35 – 2:15 | Rider View (OSRM Polyline + Miles)
- **Show:** Switch to **Rider View**. Tap a pickup near Times Square and a drop-off in Financial District. Show the matched driver card (distance in miles, rating, ETA countdown) and the OSRM road route polyline cached in Redis.

## 2:15 – 3:00 | Live 60s Graphs & Benchmarks
- **Show:** Open **Live Graphs** to show real-time Active vs. BruteForce latency, driver state counts, wait-time histogram, and Redis route-cache hit rate.
- **Show:** Open **Benchmarks**, run `1k / 5k / 20k`, and highlight **123x–365x speedup** (>99% latency reduction) and why in-process grids beat Redis GEO's network hop.
