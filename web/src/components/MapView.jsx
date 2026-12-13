import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { TILE_URL } from '../api.js';

function heatColor(count, maxCount) {
  const t = maxCount > 1 ? Math.min(1, count / maxCount) : 0.25;
  if (t < 0.33) return '#3b82f6';
  if (t < 0.66) return '#f59e0b';
  return '#ef4444';
}

function driverStateColor(state) {
  if (state === 'TO_PICKUP') return '#f59e0b'; // amber
  if (state === 'ON_TRIP') return '#22c55e'; // green
  return '#94a3b8'; // IDLE grey
}

/**
 * Leaflet canvas-accelerated map:
 * - Configurable OSM basemap (VITE_TILE_URL) with dark-mode CSS filter on tiles only
 * - Smooth requestAnimationFrame interpolation of driver positions across ticks
 * - State colouring (IDLE grey, TO_PICKUP amber, ON_TRIP green)
 * - Waiting/matched rider pins + rider-to-driver lines + OSRM trip polyline
 * - H3/Square cell overlay (supply heatmap), demand layer, and hotspot labels
 */
export default function MapView({
  cityConfig,
  drivers,
  activeRequests,
  cells,
  showCells,
  heatmapMode,
  showDemand,
  showHotspots,
  queryPoint,
  matchResult,
  explainData,
  explainStep,
  batchResult,
  riderDraft,
  riderRide,
  riderPolyline,
  onMapClick,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const canvasRendererRef = useRef(null);
  const layersRef = useRef({
    cells: null,
    demand: null,
    explainer: null,
    drivers: null,
    requests: null,
    hotspots: null,
    match: null,
  });

  // Persistent driver markers + rAF interpolation targets
  const markerMapRef = useRef(new Map());
  const animStateRef = useRef(new Map());

  const onClickRef = useRef(onMapClick);
  onClickRef.current = onMapClick;

  // Initialize Leaflet map once centered on NYC (or selected city)
  useEffect(() => {
    const center = cityConfig?.center ?? [40.7306, -73.9866];
    const zoom = cityConfig?.zoom ?? 12;
    const map = L.map(containerRef.current, {
      center,
      zoom,
      preferCanvas: true,
    });

    L.tileLayer(TILE_URL, {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const canvasRenderer = L.canvas({ padding: 0.5 });
    canvasRendererRef.current = canvasRenderer;

    layersRef.current.cells = L.layerGroup().addTo(map);
    layersRef.current.demand = L.layerGroup().addTo(map);
    layersRef.current.explainer = L.layerGroup().addTo(map);
    layersRef.current.drivers = L.layerGroup().addTo(map);
    layersRef.current.requests = L.layerGroup().addTo(map);
    layersRef.current.hotspots = L.layerGroup().addTo(map);
    layersRef.current.match = L.layerGroup().addTo(map);

    map.on('click', (e) => {
      onClickRef.current?.(e.latlng.lat, e.latlng.lng);
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      markerMapRef.current.clear();
      animStateRef.current.clear();
    };
  }, []);

  // Re-center map when city changes
  useEffect(() => {
    if (!mapRef.current || !cityConfig?.center) return;
    mapRef.current.setView(cityConfig.center, cityConfig.zoom ?? 12);
  }, [cityConfig?.id]);

  // Render cell overlay (H3 hexagons or SquareGrid rectangles)
  useEffect(() => {
    const group = layersRef.current.cells;
    if (!group) return;
    group.clearLayers();
    if (!showCells || !cells?.length) return;

    const maxCount = cells.reduce((max, c) => Math.max(max, c.count), 1);

    for (const cell of cells) {
      const color = heatmapMode ? heatColor(cell.count, maxCount) : '#60a5fa';
      const fillOpacity = heatmapMode ? 0.12 + 0.45 * (cell.count / maxCount) : 0.05;

      const poly = L.polygon(cell.polygon, {
        renderer: canvasRendererRef.current,
        color,
        weight: 1,
        opacity: heatmapMode ? 0.72 : 0.4,
        fillColor: color,
        fillOpacity,
        interactive: true,
      });
      poly.bindTooltip(`Cell ${cell.id}: ${cell.count} drivers`, { sticky: true });
      poly.addTo(group);
    }
  }, [cells, showCells, heatmapMode]);

  // Demand layer: render active request density hotspots/rings
  useEffect(() => {
    const group = layersRef.current.demand;
    if (!group) return;
    group.clearLayers();
    if (!showDemand || !activeRequests?.length) return;

    for (const req of activeRequests) {
      if (!req.pickup) continue;
      L.circle([req.pickup.lat, req.pickup.lng], {
        renderer: canvasRendererRef.current,
        radius: 260,
        color: '#f43f5e',
        weight: 1,
        fillColor: '#f43f5e',
        fillOpacity: 0.22,
        interactive: false,
      }).addTo(group);
    }
  }, [showDemand, activeRequests]);

  // Hotspot labels (Times Square, Financial District, etc.)
  useEffect(() => {
    const group = layersRef.current.hotspots;
    if (!group) return;
    group.clearLayers();
    if (!showHotspots || !cityConfig?.hotspots?.length) return;

    for (const h of cityConfig.hotspots) {
      L.circleMarker([h.lat, h.lng], {
        renderer: canvasRendererRef.current,
        radius: 4,
        color: '#fbbf24',
        fillColor: '#fbbf24',
        fillOpacity: 0.9,
        weight: 1,
        interactive: false,
      })
        .bindTooltip(h.name, { permanent: true, direction: 'top', offset: [0, -4] })
        .addTo(group);
    }
  }, [showHotspots, cityConfig]);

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

  // Sync driver targets into rAF interpolation map (colour by IDLE/TO_PICKUP/ON_TRIP)
  useEffect(() => {
    const group = layersRef.current.drivers;
    if (!group || !mapRef.current) return;

    const now = performance.now();
    const seen = new Set();
    const radius = drivers.length > 5000 ? 2.4 : 3.5;

    for (let i = 0; i < drivers.length; i += 1) {
      const d = drivers[i];
      seen.add(d.id);
      const state = d.state ?? (d.attrs?.available === false ? 'ON_TRIP' : 'IDLE');
      const color = driverStateColor(state);

      let marker = markerMapRef.current.get(d.id);
      if (!marker) {
        marker = L.circleMarker([d.lat, d.lng], {
          renderer: canvasRendererRef.current,
          radius,
          color,
          fillColor: color,
          fillOpacity: state === 'IDLE' ? 0.65 : 0.95,
          weight: 0,
          interactive: false,
        }).addTo(group);
        markerMapRef.current.set(d.id, marker);
        animStateRef.current.set(d.id, {
          curLat: d.lat,
          curLng: d.lng,
          prevLat: d.lat,
          prevLng: d.lng,
          targetLat: d.lat,
          targetLng: d.lng,
          startTime: now,
          durationMs: 450,
          state,
        });
      } else {
        const anim = animStateRef.current.get(d.id);
        if (anim.targetLat !== d.lat || anim.targetLng !== d.lng) {
          anim.prevLat = anim.curLat;
          anim.prevLng = anim.curLng;
          anim.targetLat = d.lat;
          anim.targetLng = d.lng;
          anim.startTime = now;
        }
        if (anim.state !== state) {
          anim.state = state;
          marker.setStyle({
            color,
            fillColor: color,
            fillOpacity: state === 'IDLE' ? 0.65 : 0.95,
          });
        }
      }
    }

    // Remove drivers that are no longer in the dataset (e.g. re-seeded)
    if (markerMapRef.current.size > seen.size) {
      for (const [id, marker] of markerMapRef.current.entries()) {
        if (!seen.has(id)) {
          group.removeLayer(marker);
          markerMapRef.current.delete(id);
          animStateRef.current.delete(id);
        }
      }
    }
  }, [drivers]);

  // Smooth requestAnimationFrame interpolation loop for moving drivers
  useEffect(() => {
    let rafId = 0;
    const stepAnim = (now) => {
      for (const [id, anim] of animStateRef.current.entries()) {
        if (anim.curLat === anim.targetLat && anim.curLng === anim.targetLng) continue;
        const t = Math.min(1, (now - anim.startTime) / anim.durationMs);
        anim.curLat = anim.prevLat + (anim.targetLat - anim.prevLat) * t;
        anim.curLng = anim.prevLng + (anim.targetLng - anim.prevLng) * t;
        const marker = markerMapRef.current.get(id);
        if (marker) {
          marker.setLatLng([anim.curLat, anim.curLng]);
        }
      }
      rafId = requestAnimationFrame(stepAnim);
    };
    rafId = requestAnimationFrame(stepAnim);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // Render active simulation riders and rider-to-driver lines
  useEffect(() => {
    const group = layersRef.current.requests;
    if (!group) return;
    group.clearLayers();
    if (!activeRequests?.length) return;

    const driverLookup = new Map(drivers.map((d) => [d.id, d]));
    for (const req of activeRequests.slice(0, 60)) {
      if (!req.pickup) continue;
      L.circleMarker([req.pickup.lat, req.pickup.lng], {
        radius: 5,
        color: '#ffffff',
        weight: 1.5,
        fillColor: req.isUser ? '#ec4899' : '#f43f5e',
        fillOpacity: 0.95,
      })
        .bindTooltip(`Rider ${req.id} (${req.state})`)
        .addTo(group);

      if (req.driverId && driverLookup.has(req.driverId)) {
        const drv = driverLookup.get(req.driverId);
        L.polyline(
          [
            [req.pickup.lat, req.pickup.lng],
            [drv.lat, drv.lng],
          ],
          { color: '#fbbf24', weight: 1.5, dashArray: '3 4', opacity: 0.8 }
        ).addTo(group);
      }
    }
  }, [activeRequests, drivers]);

  // Render query pin, k-nearest matches, batch matches, and Rider Mode OSRM route
  useEffect(() => {
    const group = layersRef.current.match;
    if (!group) return;
    group.clearLayers();

    if (riderDraft?.pickup) {
      L.circleMarker([riderDraft.pickup.lat, riderDraft.pickup.lng], {
        radius: 8,
        color: '#ffffff',
        weight: 2,
        fillColor: '#22c55e',
        fillOpacity: 1,
      })
        .bindTooltip('Pickup')
        .addTo(group);
    }
    if (riderDraft?.dropoff) {
      L.circleMarker([riderDraft.dropoff.lat, riderDraft.dropoff.lng], {
        radius: 8,
        color: '#ffffff',
        weight: 2,
        fillColor: '#ef4444',
        fillOpacity: 1,
      })
        .bindTooltip('Drop-off')
        .addTo(group);
    }
    if (riderPolyline?.length >= 2) {
      L.polyline(
        riderPolyline.map((p) => [p.lat, p.lng]),
        { color: '#38bdf8', weight: 4, opacity: 0.9 }
      ).addTo(group);
    }

    // Highlight the assigned Rider View driver with a glowing vehicle icon (bike / auto / cab)
    if (riderRide?.driverId && (riderRide.status === 'TO_PICKUP' || riderRide.status === 'ON_TRIP')) {
      const drv = drivers.find((d) => d.id === riderRide.driverId);
      if (drv) {
        const vType = drv.attrs?.type ?? 'cab';
        const emoji = vType === 'bike' ? '🏍️' : vType === 'auto' ? '🛺' : '🚕';
        const isTrip = riderRide.status === 'ON_TRIP';

        if (!isTrip && riderDraft?.pickup) {
          L.polyline(
            [
              [drv.lat, drv.lng],
              [riderDraft.pickup.lat, riderDraft.pickup.lng],
            ],
            { color: '#f59e0b', weight: 3, dashArray: '6 5', opacity: 0.95 }
          ).addTo(group);
        }

        const icon = L.divIcon({
          className: '',
          html: `<div class="rider-vehicle-icon ${isTrip ? 'on-trip' : ''}">${emoji}</div>`,
          iconSize: [34, 34],
          iconAnchor: [17, 17],
        });

        L.marker([drv.lat, drv.lng], { icon, zIndexOffset: 1000 })
          .bindTooltip(`${drv.id} (${vType}) · ${isTrip ? 'On Trip' : 'Approaching Pickup'}`)
          .addTo(group);
      }
    }

    if (queryPoint) {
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
          { color: '#22c55e', weight: 2, dashArray: '4 4', opacity: 0.85 }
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
    }

    if (batchResult?.assignments?.length) {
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
        }).addTo(group);
        L.circleMarker([a.driverLat, a.driverLng], {
          radius: 7,
          color: '#ffffff',
          weight: 2,
          fillColor: '#22c55e',
          fillOpacity: 1,
        }).addTo(group);
      }
    }
  }, [queryPoint, matchResult, batchResult, riderDraft, riderRide, riderPolyline, drivers]);

  return (
    <div className="map-wrap">
      <div className="map-hint">
        {riderDraft
          ? riderDraft.pickup
            ? riderDraft.dropoff
              ? 'Tracking your NYC ride'
              : 'Tap drop-off location on the map'
            : 'Tap pickup location on the map'
          : 'Click anywhere on the map to request the k nearest drivers'}
      </div>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
    </div>
  );
}
