# RideGrid / NearestPlaceFinder

## Problem Statement

Given `n` live drivers (locations and attributes such as vehicle type and availability) and a rider's query point `(lat, lng)`, return the `k` nearest matching drivers **without scanning all `n` drivers**.

RideGrid implements and benchmarks three spatial indexing engines behind a shared interface (`insert`, `remove`, `move`, `knn`):

1. **BruteForce**: scans every driver, filters, sorts by distance, and takes `k` (correctness baseline).
2. **SquareGrid**: a Cartesian/projected square grid using ring-by-ring expansion and a geometric stop rule.
3. **H3Grid**: the same ring-expansion and stop-rule algorithm built on Uber's H3 hexagonal grid (`h3-js` v4).
