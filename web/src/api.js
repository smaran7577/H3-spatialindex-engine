export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

export const WS_URL =
  import.meta.env.VITE_WS_URL ?? API_URL.replace(/^http/, 'ws') + '/stream';

export const TILE_URL =
  import.meta.env.VITE_TILE_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

async function requestJson(path, options) {
  const res = await fetch(`${API_URL}${path}`, options);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `Request failed (${res.status})`);
  }
  return res.json();
}

export function fetchDrivers() {
  return requestJson('/drivers');
}

export function seedDrivers(n, layout) {
  return requestJson(`/seed?n=${n}&layout=${layout}`, { method: 'POST' });
}

export function queryNearest({ lat, lng, k, engine, type, available, cellSize, res }) {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    k: String(k),
    engine,
  });
  if (type) params.set('type', type);
  if (available !== undefined) params.set('available', String(available));
  if (engine === 'square' && cellSize != null) params.set('cellSize', String(cellSize));
  if (engine === 'h3' && res != null) params.set('res', String(res));
  return requestJson(`/nearest?${params.toString()}`);
}

export function queryDispatch({
  lat,
  lng,
  k,
  engine,
  type,
  available = true,
  maxRadiusM = 5000,
  cellSize,
  res,
}) {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    k: String(k),
    engine,
    available: String(available),
    maxRadiusM: String(maxRadiusM),
  });
  if (type) params.set('type', type);
  if (engine === 'square' && cellSize != null) params.set('cellSize', String(cellSize));
  if (engine === 'h3' && res != null) params.set('res', String(res));
  return requestJson(`/dispatch?${params.toString()}`);
}

export function explainNearest({ lat, lng, k, engine, type, cellSize, res }) {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    k: String(k),
    engine: engine === 'square' ? 'square' : 'h3',
  });
  if (type) params.set('type', type);
  if (engine === 'square' && cellSize != null) params.set('cellSize', String(cellSize));
  if (engine === 'h3' && res != null) params.set('res', String(res));
  return requestJson(`/explain?${params.toString()}`);
}

export function fetchCells(engine) {
  return requestJson(`/cells?engine=${engine}`);
}

export function runBenchmark({ sizes = '1000,5000,20000', layout = 'uniform', queries = 200 } = {}) {
  const params = new URLSearchParams({
    sizes,
    layout,
    queries: String(queries),
  });
  return requestJson(`/bench?${params.toString()}`);
}

export function startSimulation({ tickMs = 500 } = {}) {
  return requestJson('/sim/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tickMs }),
  });
}

export function stopSimulation() {
  return requestJson('/sim/stop', { method: 'POST' });
}

export function updateSimConfig(config) {
  return requestJson('/sim/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config),
  });
}

export function restoreSimFromRedis() {
  return requestJson('/sim/restore', { method: 'POST' });
}

export function triggerSurge(count = 15) {
  return requestJson('/sim/surge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ count }),
  });
}

export function submitRiderRequest({ pickup, dropoff }) {
  return requestJson('/rider/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pickup, dropoff }),
  });
}

export function batchMatchRiders({ riders, engine }) {
  return requestJson('/batch-match', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ riders, engine }),
  });
}
