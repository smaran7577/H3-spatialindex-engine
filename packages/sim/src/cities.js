/**
 * City configurations for RideGrid.
 * NYC is the default city; Hyderabad is kept as a second option.
 * All internal engine distances stay in metres/kilometres; `distanceUnit`
 * controls UI display formatting ('mi' for NYC, 'km' for Hyderabad).
 */

/**
 * Coarse land polygons for NYC (Manhattan, Brooklyn/Queens, Bronx edge)
 * used to reject water points in the Hudson River, East River, NY Harbor,
 * and Jamaica Bay during uniform and clustered sampling.
 */
const NYC_LAND_POLYGONS = [
  // Manhattan (Battery Park up to Inwood)
  [
    [40.7005, -74.0185],
    [40.7090, -74.0165],
    [40.7550, -74.0065],
    [40.8000, -73.9735],
    [40.8550, -73.9460],
    [40.8785, -73.9280],
    [40.8750, -73.9100],
    [40.8350, -73.9340],
    [40.7980, -73.9295],
    [40.7760, -73.9420],
    [40.7420, -73.9715],
    [40.7110, -73.9775],
    [40.7005, -74.0090],
  ],
  // Brooklyn & Queens (Red Hook / Downtown BK -> Williamsburg -> LIC -> LGA -> JFK)
  [
    [40.6000, -74.0300],
    [40.6400, -74.0280],
    [40.6750, -74.0180],
    [40.7040, -73.9960],
    [40.7160, -73.9670],
    [40.7450, -73.9590],
    [40.7780, -73.9300],
    [40.7880, -73.8600],
    [40.7750, -73.7700],
    [40.6350, -73.7700],
    [40.6300, -73.8500],
    [40.6000, -73.9000],
  ],
  // South Bronx (north of Harlem River)
  [
    [40.8000, -73.9300],
    [40.8800, -73.9250],
    [40.8800, -73.8000],
    [40.8050, -73.8000],
  ],
];

export const CITIES = {
  nyc: {
    id: 'nyc',
    name: 'New York City',
    center: [40.7306, -73.9866],
    zoom: 12,
    // Extended maxLng slightly to -73.77 so JFK Airport (40.6413, -73.7781) fits cleanly.
    bbox: {
      minLat: 40.60,
      maxLat: 40.88,
      minLng: -74.03,
      maxLng: -73.77,
    },
    avgSpeedKmh: 19,
    distanceUnit: 'mi',
    landPolygons: NYC_LAND_POLYGONS,
    hotspots: [
      { name: 'Times Square', lat: 40.7580, lng: -73.9855, weight: 3.0, rushWeight: 5.5 },
      { name: 'Financial District', lat: 40.7075, lng: -74.0113, weight: 2.8, rushWeight: 5.0 },
      { name: 'Upper East Side', lat: 40.7736, lng: -73.9566, weight: 1.8, rushWeight: 1.6 },
      { name: 'Downtown Brooklyn', lat: 40.6928, lng: -73.9903, weight: 1.8, rushWeight: 1.8 },
      { name: 'Williamsburg', lat: 40.7081, lng: -73.9571, weight: 1.6, rushWeight: 1.4 },
      { name: 'Long Island City', lat: 40.7447, lng: -73.9485, weight: 1.5, rushWeight: 1.5 },
      { name: 'LaGuardia Airport', lat: 40.7769, lng: -73.8740, weight: 1.5, rushWeight: 1.2 },
      { name: 'JFK Airport', lat: 40.6413, lng: -73.7781, weight: 0.9, rushWeight: 0.8 },
    ],
  },
  hyderabad: {
    id: 'hyderabad',
    name: 'Hyderabad',
    center: [17.425, 78.445],
    zoom: 12,
    bbox: {
      minLat: 17.30,
      maxLat: 17.55,
      minLng: 78.30,
      maxLng: 78.60,
    },
    avgSpeedKmh: 24,
    distanceUnit: 'km',
    landPolygons: null,
    hotspots: [
      { name: 'HITEC City', lat: 17.4435, lng: 78.3772, weight: 3.0, rushWeight: 4.5 },
      { name: 'Banjara Hills', lat: 17.4156, lng: 78.4347, weight: 2.4, rushWeight: 3.0 },
      { name: 'Secunderabad', lat: 17.4416, lng: 78.4810, weight: 2.0, rushWeight: 2.2 },
    ],
  },
};

export const DEFAULT_CITY_ID = 'nyc';

/**
 * Look up a city configuration by id (defaults to 'nyc').
 */
export function getCity(cityId = DEFAULT_CITY_ID) {
  const city = CITIES[cityId];
  if (!city) {
    throw new Error(`Unknown city: ${cityId}`);
  }
  return city;
}

/**
 * Ray-casting point-in-polygon test.
 */
function pointInPolygon(lat, lng, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [yi, xi] = polygon[i];
    const [yj, xj] = polygon[j];
    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Return true if (lat, lng) lies on land for the given city (always true if no mask).
 */
export function isPointOnLand(lat, lng, city = CITIES.nyc) {
  if (!city.landPolygons || city.landPolygons.length === 0) return true;
  for (const poly of city.landPolygons) {
    if (pointInPolygon(lat, lng, poly)) return true;
  }
  return false;
}
