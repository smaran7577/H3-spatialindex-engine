import { useEffect, useRef, useState } from 'react';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  Legend,
  LinearScale,
  Tooltip,
} from 'chart.js';
import { runBenchmark } from '../api.js';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip, Legend);

export default function BenchmarkPage() {
  const [layout, setLayout] = useState('uniform');
  const [queries, setQueries] = useState(200);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);

  const canvasRef = useRef(null);
  const chartRef = useRef(null);

  async function handleRun() {
    setLoading(true);
    setError(null);
    try {
      const res = await runBenchmark({
        sizes: '1000,5000,20000',
        layout,
        queries,
      });
      setData(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!data?.results?.length || !canvasRef.current) return;

    if (chartRef.current) {
      chartRef.current.destroy();
    }

    const labels = data.results.map((r) => `n = ${r.n.toLocaleString()}`);
    const datasets = [
      {
        label: 'BruteForce Mean (us)',
        data: data.results.map((r) => r.bruteForceGreatCircle.meanUs),
        backgroundColor: 'rgba(239, 68, 68, 0.75)',
      },
      {
        label: 'SquareGrid Mean (us)',
        data: data.results.map((r) => r.squareGrid.meanUs),
        backgroundColor: 'rgba(59, 130, 246, 0.85)',
      },
      {
        label: 'H3Grid Mean (us)',
        data: data.results.map((r) => r.h3Grid.meanUs),
        backgroundColor: 'rgba(34, 197, 94, 0.85)',
      },
    ];
    if (data.results.some((r) => r.redisGeo)) {
      datasets.push({
        label: 'RedisGeo Mean (us)',
        data: data.results.map((r) => r.redisGeo?.meanUs ?? 0),
        backgroundColor: 'rgba(168, 85, 247, 0.85)',
      });
    }

    chartRef.current = new Chart(canvasRef.current, {
      type: 'bar',
      data: {
        labels,
        datasets,
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: '#e6ecff' } },
        },
        scales: {
          x: {
            ticks: { color: '#93a3c8' },
            grid: { color: 'rgba(147, 163, 200, 0.1)' },
          },
          y: {
            type: 'linear',
            title: { display: true, text: 'Mean Latency (microseconds)', color: '#93a3c8' },
            ticks: { color: '#93a3c8' },
            grid: { color: 'rgba(147, 163, 200, 0.1)' },
          },
        },
      },
    });

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [data]);

  return (
    <div className="bench-page">
      <div className="card">
        <h2>Engine Benchmark Runner</h2>
        <div className="bench-controls">
          <label className="control-label" style={{ gap: 8 }}>
            Layout:
            <select value={layout} onChange={(e) => setLayout(e.target.value)}>
              <option value="uniform">Uniform</option>
              <option value="clustered">Clustered (3 hotspots)</option>
            </select>
          </label>

          <label className="control-label" style={{ gap: 8 }}>
            Queries / size:
            <select value={queries} onChange={(e) => setQueries(Number(e.target.value))}>
              <option value={100}>100</option>
              <option value={200}>200</option>
              <option value={300}>300</option>
            </select>
          </label>

          <button className="primary-btn" onClick={handleRun} disabled={loading}>
            {loading ? 'Running 1k / 5k / 20k...' : 'Run Benchmark (1k, 5k, 20k)'}
          </button>
        </div>
        {error && <p style={{ color: '#fca5a5', marginTop: 10 }}>{error}</p>}
      </div>

      {data && (
        <>
          <div className="card">
            <h2>Mean Query Latency Comparison (microseconds)</h2>
            <div className="chart-box">
              <canvas ref={canvasRef} />
            </div>
          </div>

          <div className="card" style={{ overflowX: 'auto' }}>
            <h2>Results Table (k = {data.k}, layout = {data.layout}, exact parity verified)</h2>
            <table className="bench-table">
              <thead>
                <tr>
                  <th>Drivers (n)</th>
                  <th>Brute Mean / Median (us)</th>
                  <th>Square Mean / Median (us)</th>
                  <th>Square Pts</th>
                  <th>Square Speedup</th>
                  <th>H3 Mean / Median (us)</th>
                  <th>H3 Pts</th>
                  <th>H3 Speedup</th>
                  <th>RedisGeo Mean (us)</th>
                </tr>
              </thead>
              <tbody>
                {data.results.map((row) => (
                  <tr key={row.n}>
                    <td>{row.n.toLocaleString()}</td>
                    <td>
                      {row.bruteForceGreatCircle.meanUs} / {row.bruteForceGreatCircle.medianUs}
                    </td>
                    <td>
                      {row.squareGrid.meanUs} / {row.squareGrid.medianUs}
                    </td>
                    <td>{row.squareGrid.avgPointsMeasured}</td>
                    <td>
                      {row.squareGrid.speedupVsBrute}x ({row.squareGrid.latencyReductionPct}%)
                    </td>
                    <td>
                      {row.h3Grid.meanUs} / {row.h3Grid.medianUs}
                    </td>
                    <td>{row.h3Grid.avgPointsMeasured}</td>
                    <td>
                      {row.h3Grid.speedupVsBrute}x ({row.h3Grid.latencyReductionPct}%)
                    </td>
                    <td>{row.redisGeo ? row.redisGeo.meanUs : 'N/A (no Redis)'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
