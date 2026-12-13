# RideGrid — Architecture & State Diagrams (Slide-Ready)

## 1. System Architecture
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

## 2. Flow (a): Click on Map to Nearest Drivers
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

## 3. Flow (b): Rider Requests a Trip (OSRM + Lifecycle)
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

## 4. Flow (c): Live Simulation Tick to Map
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

## 5. Driver State Machine
```mermaid
stateDiagram-v2
  [*] --> IDLE: "init (available = true)"
  IDLE --> TO_PICKUP: "_tryMatchRequest() -> setAttrs(available: false)"
  TO_PICKUP --> ON_TRIP: "advanceAlongPath() arrives at pickup"
  ON_TRIP --> IDLE: "advanceAlongPath() arrives at dropoff -> setAttrs(available: true)"
```

## 6. Request State Machine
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
