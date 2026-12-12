import { useCallback, useEffect, useState } from 'react';
import { fetchCells, fetchDrivers, queryNearest, seedDrivers } from './api.js';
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
    const overlayEngine = engine === 'brute' ? 'h3' : engine;
    fetchCells(overlayEngine)
      .then((res) => setCells(res.cells))
      .catch(() => {});
  }, [engine]);

  const runQuery = useCallback(
    async (lat, lng, overrides = {}) => {
      const activeEngine = overrides.engine ?? engine;
      const activeK = overrides.k ?? k;
      const activeType = overrides.type ?? vehicleType;
      const isAuto = overrides.autoParam ?? autoParam;
      const activeRes = overrides.h3Res ?? h3Res;
      const activeCell = overrides.cellSizeKm ?? cellSizeKm;

      setQueryPoint({ lat, lng });
      setError(null);
      try {
        const res = await queryNearest({
          lat,
          lng,
          k: activeK,
          engine: activeEngine,
          type: activeType || undefined,
          res: !isAuto && activeEngine === 'h3' ? activeRes : undefined,
          cellSize: !isAuto && activeEngine === 'square' ? activeCell : undefined,
        });
        setMatchResult(res);
        setAutoParamsInfo(res.params);
        if (!isAuto) {
          const cellRes = await fetchCells(activeEngine === 'brute' ? 'h3' : activeEngine);
          setCells(cellRes.cells);
        }
      } catch (err) {
        setError(err.message);
      }
    },
    [engine, k, vehicleType, autoParam, h3Res, cellSizeKm]
  );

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
                <div className={`agree-badge ${matchResult.brute.agree ? 'ok' : 'mismatch'}`}>
                  {matchResult.brute.agree
                    ? '✓ Agrees with BruteForce'
                    : '✕ Differs from BruteForce'}
                </div>

                <div className="stat-grid">
                  <div className="stat-box">
                    <div className="label">Engine Latency</div>
                    <div className="value">{matchResult.takenUs} us</div>
                  </div>
                  <div className="stat-box">
                    <div className="label">Brute Latency</div>
                    <div className="value">{matchResult.brute.takenUs} us</div>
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
                        #{idx + 1} <strong>{r.id}</strong> ({r.attrs?.type})
                      </span>
                      <span>{formatDist(r.dist, matchResult.unit)}</span>
                    </li>
                  ))}
                </ul>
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
            onMapClick={(lat, lng) => runQuery(lat, lng)}
          />
        </div>
      )}
    </div>
  );
}
