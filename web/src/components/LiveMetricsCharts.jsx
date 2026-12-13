import { useEffect, useRef } from 'react';
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
} from 'chart.js';

Chart.register(
  BarController,
  BarElement,
  LineController,
  LineElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend
);

function buildLineChart(canvas, datasets, yLabel) {
  return new Chart(canvas, {
    type: 'line',
    data: { labels: [], datasets },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: '#cbd5e1', boxWidth: 10, font: { size: 11 } } } },
      scales: {
        x: { ticks: { color: '#94a3b8', maxTicksLimit: 6 }, grid: { color: 'rgba(148,163,184,0.1)' } },
        y: {
          title: { display: true, text: yLabel, color: '#94a3b8', font: { size: 10 } },
          ticks: { color: '#94a3b8' },
          grid: { color: 'rgba(148,163,184,0.1)' },
        },
      },
    },
  });
}

/**
 * Live 60-second rolling Chart.js dashboard for Ops monitoring:
 * - Match latency (active engine vs BruteForce)
 * - Drivers by state (IDLE, TO_PICKUP, ON_TRIP)
 * - Requests / matched / cancelled
 * - Rider wait-time histogram
 * - Redis connection & route cache hit rate indicator
 */
export default function LiveMetricsCharts({ history, latestMetrics }) {
  const latencyCanvas = useRef(null);
  const stateCanvas = useRef(null);
  const reqCanvas = useRef(null);
  const waitCanvas = useRef(null);

  const chartsRef = useRef({});

  useEffect(() => {
    chartsRef.current.latency = buildLineChart(
      latencyCanvas.current,
      [
        { label: 'Active Engine (us)', data: [], borderColor: '#22c55e', tension: 0.25, pointRadius: 1 },
        { label: 'BruteForce (us)', data: [], borderColor: '#ef4444', tension: 0.25, pointRadius: 1 },
      ],
      'us'
    );

    chartsRef.current.states = buildLineChart(
      stateCanvas.current,
      [
        { label: 'IDLE', data: [], borderColor: '#94a3b8', tension: 0.25, pointRadius: 1 },
        { label: 'TO_PICKUP', data: [], borderColor: '#f59e0b', tension: 0.25, pointRadius: 1 },
        { label: 'ON_TRIP', data: [], borderColor: '#22c55e', tension: 0.25, pointRadius: 1 },
      ],
      'drivers'
    );

    chartsRef.current.requests = buildLineChart(
      reqCanvas.current,
      [
        { label: 'Matched', data: [], borderColor: '#3b82f6', tension: 0.25, pointRadius: 1 },
        { label: 'Cancelled', data: [], borderColor: '#ef4444', tension: 0.25, pointRadius: 1 },
      ],
      'cumulative'
    );

    chartsRef.current.wait = new Chart(waitCanvas.current, {
      type: 'bar',
      data: {
        labels: ['0-2s', '2-5s', '5-10s', '10-20s', '20s+'],
        datasets: [{ label: 'Riders', data: [0, 0, 0, 0, 0], backgroundColor: '#8b5cf6' }],
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: '#94a3b8' } },
          y: { ticks: { color: '#94a3b8', precision: 0 }, grid: { color: 'rgba(148,163,184,0.1)' } },
        },
      },
    });

    return () => {
      Object.values(chartsRef.current).forEach((c) => c?.destroy());
      chartsRef.current = {};
    };
  }, []);

  useEffect(() => {
    const c = chartsRef.current;
    if (!c.latency || !history.length) return;

    const labels = history.map((h) => `${h.simTimeSec}s`);

    c.latency.data.labels = labels;
    c.latency.data.datasets[0].data = history.map((h) => h.activeLatencyUs);
    c.latency.data.datasets[1].data = history.map((h) => h.bruteLatencyUs);
    c.latency.update();

    c.states.data.labels = labels;
    c.states.data.datasets[0].data = history.map((h) => h.driversByState?.IDLE ?? 0);
    c.states.data.datasets[1].data = history.map((h) => h.driversByState?.TO_PICKUP ?? 0);
    c.states.data.datasets[2].data = history.map((h) => h.driversByState?.ON_TRIP ?? 0);
    c.states.update();

    c.requests.data.labels = labels;
    c.requests.data.datasets[0].data = history.map((h) => h.matches ?? 0);
    c.requests.data.datasets[1].data = history.map((h) => h.cancellations ?? 0);
    c.requests.update();

    const buckets = [0, 0, 0, 0, 0];
    for (const w of latestMetrics?.recentWaitTimesSec ?? []) {
      if (w < 2) buckets[0] += 1;
      else if (w < 5) buckets[1] += 1;
      else if (w < 10) buckets[2] += 1;
      else if (w < 20) buckets[3] += 1;
      else buckets[4] += 1;
    }
    c.wait.data.datasets[0].data = buckets;
    c.wait.update();
  }, [history, latestMetrics]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
        <div className="stat-box">
          <div className="label">Redis Status</div>
          <div className="value" style={{ color: latestMetrics?.redisConnected ? '#4ade80' : '#fbbf24' }}>
            {latestMetrics?.redisConnected ? 'Connected' : 'In-Memory Fallback'}
          </div>
        </div>
        <div className="stat-box">
          <div className="label">Route Cache Hit Rate</div>
          <div className="value">{Math.round((latestMetrics?.cacheHitRate ?? 0) * 100)}%</div>
        </div>
        <div className="stat-box">
          <div className="label">Avg Rider Wait</div>
          <div className="value">{latestMetrics?.avgWaitTimeSec ?? 0} s</div>
        </div>
        <div className="stat-box">
          <div className="label">Parity Checks / Mismatches</div>
          <div className="value">
            {latestMetrics?.parityChecks ?? 0} / {latestMetrics?.parityMismatches ?? 0}
          </div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
        <div className="card">
          <h2>Match Latency: Active vs BruteForce</h2>
          <div style={{ height: 190 }}><canvas ref={latencyCanvas} /></div>
        </div>
        <div className="card">
          <h2>Drivers by State</h2>
          <div style={{ height: 190 }}><canvas ref={stateCanvas} /></div>
        </div>
        <div className="card">
          <h2>Matched vs Cancelled Requests</h2>
          <div style={{ height: 190 }}><canvas ref={reqCanvas} /></div>
        </div>
        <div className="card">
          <h2>Rider Wait-Time Histogram</h2>
          <div style={{ height: 190 }}><canvas ref={waitCanvas} /></div>
        </div>
      </div>
    </div>
  );
}
