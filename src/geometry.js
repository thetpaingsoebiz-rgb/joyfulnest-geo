export function validateCoordinates(latitude, longitude) {
  if (typeof latitude !== 'number' || typeof longitude !== 'number' || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  return latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180;
}

function onSegment(x, y, a, b) {
  const cross = (x - a[0]) * (b[1] - a[1]) - (y - a[1]) * (b[0] - a[0]);
  if (Math.abs(cross) > 1e-10) return false;
  return x >= Math.min(a[0], b[0]) - 1e-10 && x <= Math.max(a[0], b[0]) + 1e-10 && y >= Math.min(a[1], b[1]) - 1e-10 && y <= Math.max(a[1], b[1]) + 1e-10;
}

function inRing(point, ring) {
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (onSegment(x, y, a, b)) return true;
    const crosses = (a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0];
    if (crosses) inside = !inside;
  }
  return inside;
}

function inPolygon(point, rings) {
  if (!rings?.length || !inRing(point, rings[0])) return false;
  return !rings.slice(1).some((hole) => inRing(point, hole));
}

export function geometryContains(point, geometry) {
  if (!geometry || !Array.isArray(geometry.coordinates)) return false;
  if (geometry.type === 'Polygon') return inPolygon(point, geometry.coordinates);
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.some((polygon) => inPolygon(point, polygon));
  return false;
}

export function geometryBounds(geometry) {
  if (!geometry || !Array.isArray(geometry.coordinates)) return null;
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (node) => {
    if (!Array.isArray(node)) return;
    if (typeof node[0] === 'number' && typeof node[1] === 'number') {
      bounds[0] = Math.min(bounds[0], node[0]); bounds[1] = Math.min(bounds[1], node[1]);
      bounds[2] = Math.max(bounds[2], node[0]); bounds[3] = Math.max(bounds[3], node[1]);
      return;
    }
    for (const child of node) visit(child);
  };
  visit(geometry.coordinates);
  return Number.isFinite(bounds[0]) ? bounds : null;
}

export function findCountry(latitude, longitude, countries) {
  const candidates = countries.filter((feature) => {
    const [minX, minY, maxX, maxY] = feature.bbox;
    return longitude >= minX && longitude <= maxX && latitude >= minY && latitude <= maxY;
  }).sort((a, b) => {
    const areaHint = (feature) => (feature.bbox[2] - feature.bbox[0]) * (feature.bbox[3] - feature.bbox[1]);
    return areaHint(a) - areaHint(b);
  });
  return candidates.find((feature) => geometryContains([longitude, latitude], feature.geometry)) ?? null;
}

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371008.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function nearestPlace(latitude, longitude, places) {
  let best = null;
  for (const place of places) {
    const distanceMeters = haversineMeters(latitude, longitude, place.latitude, place.longitude);
    if (!best || distanceMeters < best.distanceMeters) best = { place, distanceMeters };
  }
  return best;
}
