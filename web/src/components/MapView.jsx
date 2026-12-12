import { useEffect, useRef } from 'react';
import L from 'leaflet';

function heatColor(count, maxCount) {
  const t = maxCount > 1 ? Math.min(1, count / maxCount) : 0.25;
  if (t < 0.33) return '#3b82f6';
  if (t < 0.66) return '#f59e0b';
  return '#ef4444';
}

/**
 * Leaflet canvas-accelerated map rendering drivers, cell polygons (with optional
 * supply heatmap), the active rider query pin, matched driver highlights,
 * and optional Query Explainer ring + safe-boundary overlays.
 */
export default function MapView({
  drivers,
  cells,
  showCells,
  heatmapMode,
  queryPoint,
  matchResult,
  explainData,
  explainStep,
  batchResult,
  onMapClick,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const canvasRendererRef = useRef(null);
  const layersRef = useRef({
    cells: null,
    explainer: null,
    drivers: null,
    match: null,
  });
  const onClickRef = useRef(onMapClick);
  onClickRef.current = onMapClick;

  // Initialize Leaflet map once
  useEffect(() => {
    const map = L.map(containerRef.current, {
      center: [17.425, 78.445],
      zoom: 12,
      preferCanvas: true,
    });

    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      maxZoom: 19,
    }).addTo(map);

    const canvasRenderer = L.canvas({ padding: 0.5 });
    canvasRendererRef.current = canvasRenderer;

    layersRef.current.cells = L.layerGroup().addTo(map);
    layersRef.current.explainer = L.layerGroup().addTo(map);
    layersRef.current.drivers = L.layerGroup().addTo(map);
    layersRef.current.match = L.layerGroup().addTo(map);

    map.on('click', (e) => {
      onClickRef.current?.(e.latlng.lat, e.latlng.lng);
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Render cell overlay (H3 hexagons or SquareGrid rectangles)
  useEffect(() => {
    const group = layersRef.current.cells;
    if (!group) return;
    group.clearLayers();
    if (!showCells || !cells?.length) return;

    const maxCount = cells.reduce((max, c) => Math.max(max, c.count), 1);

    for (const cell of cells) {
      const color = heatmapMode ? heatColor(cell.count, maxCount) : '#60a5fa';
      const fillOpacity = heatmapMode ? 0.12 + 0.48 * (cell.count / maxCount) : 0.05;

      const poly = L.polygon(cell.polygon, {
        renderer: canvasRendererRef.current,
        color,
        weight: 1,
        opacity: heatmapMode ? 0.7 : 0.4,
        fillColor: color,
        fillOpacity,
        interactive: true,
      });
      poly.bindTooltip(`Cell ${cell.id}: ${cell.count} drivers`, { sticky: true });
      poly.addTo(group);
    }
  }, [cells, showCells, heatmapMode]);

  // Render Query Explainer rings, k-th distance circle, and safe boundary circle
  useEffect(() => {
    const group = layersRef.current.explainer;
    if (!group) return;
    group.clearLayers();
    if (!explainData?.steps?.length || !queryPoint) return;

    const maxIdx = Math.min(explainStep, explainData.steps.length - 1);
    for (let i = 0; i <= maxIdx; i += 1) {
      const step = explainData.steps[i];
      const isCurrent = i === maxIdx;
      for (const cell of step.cells) {
        L.polygon(cell.polygon, {
          renderer: canvasRendererRef.current,
          color: isCurrent ? '#f59e0b' : '#38bdf8',
          weight: isCurrent ? 2 : 1,
          opacity: isCurrent ? 0.95 : 0.5,
          fillColor: isCurrent ? '#f59e0b' : '#38bdf8',
          fillOpacity: isCurrent ? 0.25 : 0.1,
          interactive: false,
        }).addTo(group);
      }
    }

    const active = explainData.steps[maxIdx];
    if (active.kthDistM != null && active.kthDistM > 0) {
      L.circle([queryPoint.lat, queryPoint.lng], {
        radius: active.kthDistM,
        color: '#22c55e',
        weight: 2,
        dashArray: '6 5',
        fill: false,
        interactive: false,
      }).addTo(group);
    }
    if (active.safeRadiusM > 0) {
      L.circle([queryPoint.lat, queryPoint.lng], {
        radius: active.safeRadiusM,
        color: '#c084fc',
        weight: 2.5,
        fillColor: '#a855f7',
        fillOpacity: 0.06,
        interactive: false,
      }).addTo(group);
    }
  }, [explainData, explainStep, queryPoint]);

  // Render drivers on Leaflet Canvas (handles 20k dots smoothly)
  useEffect(() => {
    const group = layersRef.current.drivers;
    if (!group) return;
    group.clearLayers();

    const matchedIds = new Set((matchResult?.results ?? []).map((r) => r.id));

    for (let i = 0; i < drivers.length; i += 1) {
      const d = drivers[i];
      if (matchedIds.has(d.id)) continue;

      const isAvail = d.attrs?.available !== false;
      L.circleMarker([d.lat, d.lng], {
        renderer: canvasRendererRef.current,
        radius: drivers.length > 5000 ? 2.2 : 3.2,
        color: isAvail ? '#38bdf8' : '#64748b',
        fillColor: isAvail ? '#38bdf8' : '#64748b',
        fillOpacity: isAvail ? 0.75 : 0.35,
        weight: 0,
        interactive: false,
      }).addTo(group);
    }
  }, [drivers, matchResult]);

  // Render query pin and k-nearest driver highlights + connection lines
  useEffect(() => {
    const group = layersRef.current.match;
    if (!group) return;
    group.clearLayers();
    if (!queryPoint) return;

    L.circleMarker([queryPoint.lat, queryPoint.lng], {
      radius: 8,
      color: '#ffffff',
      weight: 2,
      fillColor: '#f59e0b',
      fillOpacity: 1,
    })
      .bindTooltip('Rider Query')
      .addTo(group);

    for (const [idx, r] of (matchResult?.results ?? []).entries()) {
      if (r.lat == null || r.lng == null) continue;

      L.polyline(
        [
          [queryPoint.lat, queryPoint.lng],
          [r.lat, r.lng],
        ],
        {
          color: '#22c55e',
          weight: 2,
          dashArray: '4 4',
          opacity: 0.85,
        }
      ).addTo(group);

      L.circleMarker([r.lat, r.lng], {
        radius: 7,
        color: '#ffffff',
        weight: 2,
        fillColor: '#22c55e',
        fillOpacity: 1,
      })
        .bindTooltip(`#${idx + 1} ${r.id} (${r.attrs?.type ?? 'driver'})`)
        .addTo(group);
    }
  }, [queryPoint, matchResult]);

  // Render batch match assignments (distinct rider -> driver pairs)
  useEffect(() => {
    const group = layersRef.current.match;
    if (!group || !batchResult?.assignments?.length) return;

    for (const a of batchResult.assignments) {
      if (a.driverLat == null || a.driverLng == null) continue;
      L.polyline(
        [
          [a.riderLat, a.riderLng],
          [a.driverLat, a.driverLng],
        ],
        { color: '#ec4899', weight: 2.5, dashArray: '5 4', opacity: 0.9 }
      ).addTo(group);

      L.circleMarker([a.riderLat, a.riderLng], {
        radius: 7,
        color: '#ffffff',
        weight: 2,
        fillColor: '#ec4899',
        fillOpacity: 1,
      })
        .bindTooltip(`Rider ${a.riderId}`)
        .addTo(group);

      L.circleMarker([a.driverLat, a.driverLng], {
        radius: 7,
        color: '#ffffff',
        weight: 2,
        fillColor: '#22c55e',
        fillOpacity: 1,
      })
        .bindTooltip(`${a.driverId} -> ${a.riderId} (${Math.round(a.distM)} m)`)
        .addTo(group);
    }
  }, [batchResult]);

  return (
    <div className="map-wrap">
      <div className="map-hint">Click anywhere on the map to request the k nearest drivers</div>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
    </div>
  );
}
