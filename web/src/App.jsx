import { useCallback, useEffect, useState } from 'react';
import {
  WS_URL,
  batchMatchRiders,
  explainNearest,
  fetchCells,
  fetchDrivers,
  queryDispatch,
  queryNearest,
  seedDrivers,
  startSimulation,
  stopSimulation,
} from './api.js';
import BenchmarkPage from './components/BenchmarkPage.jsx';
import MapView from './components/MapView.jsx';

function formatDist(dist, unit) {
  if (unit === 'km') {
    return dist < 1 ? `${Math.round(dist * 1000)} m` : `${dist.toFixed(2)} km`;
  }
  return dist < 1000 ? `${Math.round(dist)} m` : `${(dist / 1000).toFixed(2)} km`;
}

export default function App() {
  const [tab, setTab] = useState('map');
  const [drivers, setDrivers] = useState([]);
  const [cells, setCells] = useState([]);
  const [driverCount, setDriverCount] = useState(1000);
  const [layout, setLayout] = useState('uniform');
  const [engine, setEngine] = useState('h3');
  const [k, setK] = useState(5);
  const [vehicleType, setVehicleType] = useState('');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [useDispatchScore, setUseDispatchScore] = useState(false);
  const [maxRadiusM, setMaxRadiusM] = useState(5000);

  // Manual vs Auto tuning parameters
  const [autoParam, setAutoParam] = useState(true);
  const [h3Res, setH3Res] = useState(8);
  const [cellSizeKm, setCellSizeKm] = useState(1.0);
  const [autoParamsInfo, setAutoParamsInfo] = useState({ cellSizeKm: 1.0, h3Res: 8 });

  // Cell overlay toggles
  const [showCells, setShowCells] = useState(true);
  const [heatmapMode, setHeatmapMode] = useState(true);

  const [queryPoint, setQueryPoint] = useState(null);
  const [matchResult, setMatchResult] = useState(null);
  const [explainData, setExplainData] = useState(null);
  const [explainStep, setExplainStep] = useState(0);
  const [explainPlaying, setExplainPlaying] = useState(false);
  const [batchResult, setBatchResult] = useState(null);
  const [simRunning, setSimRunning] = useState(false);
  const [simMetrics, setSimMetrics] = useState({ movesPerSec: 0, lastBatch: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const refreshMapData = useCallback(
    async (activeEngine = engine) => {
      const [drvRes, cellRes] = await Promise.all([
        fetchDrivers(),
        fetchCells(activeEngine === 'brute' ? 'h3' : activeEngine),
      ]);
      setDrivers(drvRes.drivers);
      setDriverCount(drvRes.n);
      setLayout(drvRes.layout);
      setAutoParamsInfo(drvRes.params);
      if (autoParam) {
        setH3Res(drvRes.params.h3Res);
        setCellSizeKm(drvRes.params.cellSizeKm);
      }
      setCells(cellRes.cells);
    },
    [engine, autoParam]
  );

  useEffect(() => {
    refreshMapData().catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    const ws = new WebSocket(WS_URL);
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'sim_tick') {
          const patch = new Map(msg.updates.map((u) => [u.id, u]));
          setDrivers((prev) =>
            prev.map((d) => {
              const u = patch.get(d.id);
              return u ? { ...d, lat: u.lat, lng: u.lng } : d;
            })
          );
          setSimMetrics({
            movesPerSec: msg.indexMovesPerSec,
            lastBatch: msg.movesCount,
          });
        } else if (msg.type === 'sim_status') {
          setSimRunning(Boolean(msg.running));
        }
      } catch {
        // ignore malformed WS frames
      }
    };
    return () => ws.close();
  }, []);

  useEffect(() => {
    const overlayEngine = engine === 'brute' ? 'h3' : engine;
    fetchCells(overlayEngine)
      .then((res) => setCells(res.cells))
      .catch(() => {});
  }, [engine]);

  useEffect(() => {
    if (!explainPlaying || !explainData?.steps?.length) return;
    if (explainStep >= explainData.steps.length - 1) {
      setExplainPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      setExplainStep((s) => Math.min(s + 1, explainData.steps.length - 1));
    }, 650);
    return () => clearTimeout(timer);
  }, [explainPlaying, explainStep, explainData]);

  const runQuery = useCallback(
    async (lat, lng, overrides = {}) => {
      const activeEngine = overrides.engine ?? engine;
      const activeK = overrides.k ?? k;
      const activeType = overrides.type ?? vehicleType;
      const activeAvail = overrides.onlyAvailable ?? onlyAvailable;
      const activeScore = overrides.useDispatchScore ?? useDispatchScore;
      const activeRadius = overrides.maxRadiusM ?? maxRadiusM;
      const isAuto = overrides.autoParam ?? autoParam;
      const activeRes = overrides.h3Res ?? h3Res;
      const activeCell = overrides.cellSizeKm ?? cellSizeKm;

      setQueryPoint({ lat, lng });
      setBatchResult(null);
      setError(null);
      try {
        let res;
        if (activeScore) {
          res = await queryDispatch({
            lat,
            lng,
            k: activeK,
            engine: activeEngine,
            type: activeType || undefined,
            available: activeAvail,
            maxRadiusM: activeRadius,
            res: !isAuto && activeEngine === 'h3' ? activeRes : undefined,
            cellSize: !isAuto && activeEngine === 'square' ? activeCell : undefined,
          });
        } else {
          res = await queryNearest({
            lat,
            lng,
            k: activeK,
            engine: activeEngine,
            type: activeType || undefined,
            available: activeAvail ? true : undefined,
            res: !isAuto && activeEngine === 'h3' ? activeRes : undefined,
            cellSize: !isAuto && activeEngine === 'square' ? activeCell : undefined,
          });
        }
        setMatchResult(res);
        if (res.params) setAutoParamsInfo(res.params);
        setExplainData(null);
        setExplainPlaying(false);
        if (!isAuto) {
          const cellRes = await fetchCells(activeEngine === 'brute' ? 'h3' : activeEngine);
          setCells(cellRes.cells);
        }
      } catch (err) {
        setError(err.message);
      }
    },
    [
      engine,
      k,
      vehicleType,
      onlyAvailable,
      useDispatchScore,
      maxRadiusM,
      autoParam,
      h3Res,
      cellSizeKm,
    ]
  );

  async function handleExplain() {
    if (!queryPoint) return;
    try {
      const res = await explainNearest({
        lat: queryPoint.lat,
        lng: queryPoint.lng,
        k,
        engine,
        type: vehicleType || undefined,
        res: !autoParam && engine === 'h3' ? h3Res : undefined,
        cellSize: !autoParam && engine === 'square' ? cellSizeKm : undefined,
      });
      setExplainData(res);
      setExplainStep(0);
      setExplainPlaying(true);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleSeed(nextN, nextLayout) {
    setBusy(true);
    setError(null);
    try {
      const seeded = await seedDrivers(nextN, nextLayout);
      setDriverCount(seeded.n);
      setLayout(seeded.layout);
      setAutoParam(true);
      setH3Res(seeded.h3Res);
      setCellSizeKm(seeded.cellSizeKm);
      await refreshMapData(engine);
      if (queryPoint) {
        await runQuery(queryPoint.lat, queryPoint.lng, { autoParam: true });
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function handleAutoReset() {
    setAutoParam(true);
    setH3Res(autoParamsInfo.h3Res);
    setCellSizeKm(autoParamsInfo.cellSizeKm);
    if (queryPoint) {
      runQuery(queryPoint.lat, queryPoint.lng, { autoParam: true });
    }
  }

  async function toggleSimulation() {
    try {
      if (simRunning) {
        await stopSimulation();
        setSimRunning(false);
      } else {
        const fraction = driverCount > 5000 ? 0.05 : 0.2;
        await startSimulation({ intervalMs: 250, fraction });
        setSimRunning(true);
      }
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleBatchDemo() {
    const center = queryPoint ?? { lat: 17.425, lng: 78.445 };
    const riders = [
      { id: 'Rider-A', lat: center.lat + 0.002, lng: center.lng - 0.002 },
      { id: 'Rider-B', lat: center.lat - 0.001, lng: center.lng + 0.003 },
      { id: 'Rider-C', lat: center.lat + 0.004, lng: center.lng + 0.001 },
    ];
    try {
      const res = await batchMatchRiders({ riders, engine });
      setBatchResult(res);
      setMatchResult(null);
      setExplainData(null);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>RideGrid</h1>
          <span>Spatial k-NN Driver Matching ({driverCount.toLocaleString()} drivers)</span>
        </div>
        <nav className="nav-tabs">
          <button
            className={`tab-btn ${tab === 'map' ? 'active' : ''}`}
            onClick={() => setTab('map')}
          >
            Live Map
          </button>
          <button
            className={`tab-btn ${tab === 'bench' ? 'active' : ''}`}
            onClick={() => setTab('bench')}
          >
            Benchmarks
          </button>
        </nav>
      </header>

      {tab === 'bench' ? (
        <BenchmarkPage />
      ) : (
        <div className="main-layout">
          <aside className="sidebar">
            <div className="card">
              <h2>Dataset & Layout</h2>
              <div className="control-row">
                <div className="control-label">
                  <span>Drivers (n)</span>
                  <strong>{driverCount.toLocaleString()}</strong>
                </div>
                <div className="btn-group">
                  {[1000, 5000, 20000].map((val) => (
                    <button
                      key={val}
                      disabled={busy}
                      className={`pill-btn ${driverCount === val ? 'active' : ''}`}
                      onClick={() => handleSeed(val, layout)}
                    >
                      {val / 1000}k
                    </button>
                  ))}
                </div>
              </div>

              <div className="control-row">
                <div className="control-label">
                  <span>Distribution</span>
                </div>
                <div className="btn-group">
                  {['uniform', 'clustered'].map((l) => (
                    <button
                      key={l}
                      disabled={busy}
                      className={`pill-btn ${layout === l ? 'active' : ''}`}
                      onClick={() => handleSeed(driverCount, l)}
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </div>

              <div className="control-row" style={{ marginTop: 8 }}>
                <div className="control-label">
                  <span>Live WS Simulation</span>
                  <span style={{ color: simRunning ? '#4ade80' : '#93a3c8' }}>
                    {simRunning
                      ? `${simMetrics.movesPerSec.toLocaleString()} moves/s`
                      : 'Paused'}
                  </span>
                </div>
                <button className="primary-btn" onClick={toggleSimulation}>
                  {simRunning ? 'Stop Live Sim' : 'Start Live Sim (O(1) moves)'}
                </button>
                <button className="small-btn" onClick={handleBatchDemo}>
                  Batch Match 3 Simultaneous Riders
                </button>
              </div>
            </div>

            <div className="card">
              <h2>Engine & Query Controls</h2>
              <div className="control-row">
                <div className="control-label">
                  <span>Engine</span>
                </div>
                <div className="btn-group">
                  {[
                    ['brute', 'Brute'],
                    ['square', 'SquareGrid'],
                    ['h3', 'H3Grid'],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      className={`pill-btn ${engine === key ? 'active' : ''}`}
                      onClick={() => {
                        setEngine(key);
                        if (queryPoint) runQuery(queryPoint.lat, queryPoint.lng, { engine: key });
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="control-row">
                <div className="control-label">
                  <span>Nearest drivers (k)</span>
                  <strong>{k}</strong>
                </div>
                <input
                  type="range"
                  min="1"
                  max="20"
                  value={k}
                  onChange={(e) => {
                    const nextK = Number(e.target.value);
                    setK(nextK);
                    if (queryPoint) runQuery(queryPoint.lat, queryPoint.lng, { k: nextK });
                  }}
                />
              </div>

              <div className="control-row">
                <div className="control-label">
                  <span>Vehicle type filter</span>
                  <select
                    value={vehicleType}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      setVehicleType(nextType);
                      if (queryPoint) runQuery(queryPoint.lat, queryPoint.lng, { type: nextType });
                    }}
                  >
                    <option value="">All vehicles</option>
                    <option value="bike">Bike</option>
                    <option value="auto">Auto</option>
                    <option value="cab">Cab</option>
                  </select>
                </div>
              </div>

              <div className="control-row">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={onlyAvailable}
                    onChange={(e) => {
                      const val = e.target.checked;
                      setOnlyAvailable(val);
                      if (queryPoint) {
                        runQuery(queryPoint.lat, queryPoint.lng, { onlyAvailable: val });
                      }
                    }}
                  />
                  Only available drivers
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={useDispatchScore}
                    onChange={(e) => {
                      const val = e.target.checked;
                      setUseDispatchScore(val);
                      if (queryPoint) {
                        runQuery(queryPoint.lat, queryPoint.lng, { useDispatchScore: val });
                      }
                    }}
                  />
                  Dispatch Score (rating + idle penalty)
                </label>
              </div>

              {useDispatchScore && (
                <div className="control-row">
                  <div className="control-label">
                    <span>Max Radius</span>
                    <strong>{(maxRadiusM / 1000).toFixed(1)} km</strong>
                  </div>
                  <input
                    type="range"
                    min="500"
                    max="10000"
                    step="500"
                    value={maxRadiusM}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setMaxRadiusM(val);
                      if (queryPoint) {
                        runQuery(queryPoint.lat, queryPoint.lng, { maxRadiusM: val });
                      }
                    }}
                  />
                </div>
              )}

              {engine !== 'brute' && (
                <div className="control-row">
                  <div className="control-label">
                    <span>
                      {engine === 'h3'
                        ? `H3 Resolution: ${h3Res}`
                        : `Cell Size: ${cellSizeKm} km`}
                    </span>
                    <button className="small-btn" onClick={handleAutoReset}>
                      Auto {autoParam ? '(ON)' : ''}
                    </button>
                  </div>
                  {engine === 'h3' ? (
                    <input
                      type="range"
                      min="6"
                      max="10"
                      step="1"
                      value={h3Res}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setAutoParam(false);
                        setH3Res(val);
                        if (queryPoint) {
                          runQuery(queryPoint.lat, queryPoint.lng, {
                            autoParam: false,
                            h3Res: val,
                          });
                        }
                      }}
                    />
                  ) : (
                    <input
                      type="range"
                      min="0.2"
                      max="4.0"
                      step="0.1"
                      value={cellSizeKm}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setAutoParam(false);
                        setCellSizeKm(val);
                        if (queryPoint) {
                          runQuery(queryPoint.lat, queryPoint.lng, {
                            autoParam: false,
                            cellSizeKm: val,
                          });
                        }
                      }}
                    />
                  )}
                </div>
              )}

              <div className="control-row">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={showCells}
                    onChange={(e) => setShowCells(e.target.checked)}
                  />
                  Show {engine === 'square' ? 'Square' : 'H3 Hex'} Cell Overlay
                </label>
                {showCells && (
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={heatmapMode}
                      onChange={(e) => setHeatmapMode(e.target.checked)}
                    />
                    Supply Heatmap (colour by driver count)
                  </label>
                )}
              </div>
            </div>

            {error && (
              <div className="card" style={{ borderColor: '#ef4444', color: '#fca5a5' }}>
                {error}
              </div>
            )}

            {matchResult && (
              <div className="card">
                <h2>Match Results</h2>
                {matchResult.brute ? (
                  <div className={`agree-badge ${matchResult.brute.agree ? 'ok' : 'mismatch'}`}>
                    {matchResult.brute.agree
                      ? '✓ Agrees with BruteForce'
                      : '✕ Differs from BruteForce'}
                  </div>
                ) : (
                  <div className="agree-badge ok">Dispatch Score Ranked</div>
                )}

                <div className="stat-grid">
                  <div className="stat-box">
                    <div className="label">Engine Latency</div>
                    <div className="value">{matchResult.takenUs} us</div>
                  </div>
                  <div className="stat-box">
                    <div className="label">Brute Latency</div>
                    <div className="value">
                      {matchResult.brute ? `${matchResult.brute.takenUs} us` : '—'}
                    </div>
                  </div>
                  <div className="stat-box">
                    <div className="label">Points Measured</div>
                    <div className="value">
                      {matchResult.stats.pointsMeasured} / {matchResult.n}
                    </div>
                  </div>
                  <div className="stat-box">
                    <div className="label">Cells / Rings</div>
                    <div className="value">
                      {matchResult.stats.cellsChecked} / {matchResult.stats.rings}
                    </div>
                  </div>
                </div>

                <ul className="driver-list">
                  {matchResult.results.map((r, idx) => (
                    <li className="driver-item" key={r.id}>
                      <span>
                        #{idx + 1} <strong>{r.id}</strong> ({r.attrs?.type}
                        {r.attrs?.rating != null ? `, ★${r.attrs.rating}` : ''})
                      </span>
                      <span>
                        {formatDist(r.dist, matchResult.unit)}
                        {r.score != null ? ` · S:${Math.round(r.score)}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>

                <div className="control-row">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={onlyAvailable}
                    onChange={(e) => {
                      const val = e.target.checked;
                      setOnlyAvailable(val);
                      if (queryPoint) {
                        runQuery(queryPoint.lat, queryPoint.lng, { onlyAvailable: val });
                      }
                    }}
                  />
                  Only available drivers
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={useDispatchScore}
                    onChange={(e) => {
                      const val = e.target.checked;
                      setUseDispatchScore(val);
                      if (queryPoint) {
                        runQuery(queryPoint.lat, queryPoint.lng, { useDispatchScore: val });
                      }
                    }}
                  />
                  Dispatch Score (rating + idle penalty)
                </label>
              </div>

              {useDispatchScore && (
                <div className="control-row">
                  <div className="control-label">
                    <span>Max Radius</span>
                    <strong>{(maxRadiusM / 1000).toFixed(1)} km</strong>
                  </div>
                  <input
                    type="range"
                    min="500"
                    max="10000"
                    step="500"
                    value={maxRadiusM}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setMaxRadiusM(val);
                      if (queryPoint) {
                        runQuery(queryPoint.lat, queryPoint.lng, { maxRadiusM: val });
                      }
                    }}
                  />
                </div>
              )}

              {engine !== 'brute' && (
                  <div style={{ marginTop: 10 }}>
                    <button className="primary-btn" style={{ width: '100%' }} onClick={handleExplain}>
                      Animate Ring Expansion
                    </button>
                  </div>
                )}
              </div>
            )}

            {batchResult && (
              <div className="card">
                <h2>Batch Match (No Double-Booking)</h2>
                <div className="agree-badge ok">
                  {batchResult.assignments.length} unique drivers assigned in {batchResult.takenUs} us
                </div>
                <ul className="driver-list">
                  {batchResult.assignments.map((a) => (
                    <li className="driver-item" key={a.riderId}>
                      <span>
                        <strong>{a.riderId}</strong> → {a.driverId}
                      </span>
                      <span>{Math.round(a.distM)} m</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {explainData?.steps?.length > 0 && (
              <div className="card">
                <h2>Query Explainer (Ring {explainData.steps[explainStep].ring})</h2>
                <div className="btn-group" style={{ marginBottom: 8 }}>
                  <button
                    className="small-btn"
                    onClick={() => setExplainPlaying((p) => !p)}
                  >
                    {explainPlaying ? 'Pause' : 'Play'}
                  </button>
                  <button
                    className="small-btn"
                    onClick={() => {
                      setExplainPlaying(false);
                      setExplainStep((s) => Math.max(0, s - 1));
                    }}
                  >
                    Prev
                  </button>
                  <button
                    className="small-btn"
                    onClick={() => {
                      setExplainPlaying(false);
                      setExplainStep((s) => Math.min(explainData.steps.length - 1, s + 1));
                    }}
                  >
                    Next
                  </button>
                  <button
                    className="small-btn"
                    onClick={() => {
                      setExplainPlaying(false);
                      setExplainData(null);
                    }}
                  >
                    Clear
                  </button>
                </div>

                <input
                  type="range"
                  min="0"
                  max={explainData.steps.length - 1}
                  value={explainStep}
                  onChange={(e) => {
                    setExplainPlaying(false);
                    setExplainStep(Number(e.target.value));
                  }}
                />

                {(() => {
                  const st = explainData.steps[explainStep];
                  return (
                    <div style={{ fontSize: '0.78rem', marginTop: 6, color: '#cbd5e1', lineHeight: 1.45 }}>
                      <div>
                        Cells scanned in ring: <strong>{st.cells.length}</strong> | Points measured:{' '}
                        <strong>{st.pointsMeasuredSoFar}</strong>
                      </div>
                      <div>
                        <span style={{ color: '#22c55e' }}>k-th dist (dashed green):</span>{' '}
                        {st.kthDistM != null ? `${st.kthDistM} m` : `< ${k} candidates yet`}
                      </div>
                      <div>
                        <span style={{ color: '#c084fc' }}>Safe boundary (purple):</span>{' '}
                        {st.safeRadiusM} m
                      </div>
                      <div style={{ marginTop: 4, color: st.stopped ? '#4ade80' : '#fbbf24' }}>
                        {st.stopped
                          ? 'STOP: k-th distance <= safe radius (or all drivers seen).'
                          : 'EXPAND: unseen drivers could lie closer than k-th candidate.'}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}
          </aside>

          <MapView
            drivers={drivers}
            cells={cells}
            showCells={showCells}
            heatmapMode={heatmapMode}
            queryPoint={queryPoint}
            matchResult={matchResult}
            explainData={explainData}
            explainStep={explainStep}
            batchResult={batchResult}
            onMapClick={(lat, lng) => runQuery(lat, lng)}
          />
        </div>
      )}
    </div>
  );
}
