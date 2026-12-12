# RideGrid — 3-Minute Demo Script

## Setup Before Presenting
1. Terminal 1: `npm start --workspace=@ridegrid/server` (starts API + WS on `:3001` with 1,000 drivers).
2. Terminal 2: `npm run dev --workspace=@ridegrid/web` (starts Vite UI on `:5173`).
3. Open `http://localhost:5173` in the browser.

---

## 0:00 – 0:45 | The Problem & Why BruteForce Breaks
- **Say:** "Every ride-hailing dispatch checks: given $n$ live drivers and a rider's GPS pin, find the $k$ nearest available drivers. BruteForce measures all $n$ drivers ($O(n \log n)$)."
- **Show:** Switch dataset to **20k** (`20,000` drivers) and select **Brute**, click on the map. Point out `Points Measured: 20000 / 20000` and latency (~5,000 us).

## 0:45 – 1:35 | SquareGrid & The Geometric Stop Rule
- **Say:** "Instead of scanning all 20,000 drivers, we hash drivers into grid cells ($O(1)$ update) and expand ring by ring. Finding $k$ candidates is **not** enough to stop—an unseen driver just across the cell edge could be closer. We stop only when the $k$-th distance $\le \text{safe}(r)$."
- **Show:** Switch engine to **SquareGrid**, click the same spot, and click **Animate Ring Expansion**. Step through rings `0 -> 1 -> 2` showing the dashed green $k$-th circle vs the solid purple safe boundary, plus the green `✓ Agrees with BruteForce` badge.

## 1:35 – 2:20 | H3 Hexagons, Resolution Autotuner & Hotspot Refinement
- **Say:** "Square grids have corner-to-edge distance asymmetry (~1.41x diagonal vs orthogonal). Uber's H3 uses hexagons where all 6 neighbors sit at equal center-to-center distance. Our autotuner targets ~2.5 drivers/cell, and when a hotspot exceeds 64 drivers, we refine that crowded cell into `res + 1` sub-hexagons."
- **Show:** Switch to **H3Grid**, toggle **Clustered** layout, enable **Supply Heatmap** to show the 3 red hotspots, and optionally demonstrate **Dispatch Score** or **Batch Match 3 Simultaneous Riders** (zero double-booking).

## 2:20 – 3:00 | Live Simulation & Benchmark Proof
- **Show:** Click **Start Live Sim** to stream `O(1)` driver cell updates over WebSocket and point out the live `moves/sec` counter.
- **Show:** Switch to the **Benchmarks** tab, click **Run Benchmark (1k, 5k, 20k)**, and point to the Chart.js bar chart: **~120x–550x speedup** (>99% latency reduction) and **~24–71 points measured** out of 20,000 with 0 mismatches across 5,000+ fuzz tests.
