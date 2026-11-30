// The local rule name, coordinates, precision, radius and device timestamp have no wire representation.
export const OUTSIDE = '在外面';
export const UNCERTAIN = '位置待确认';
const reserved = new Set([OUTSIDE, UNCERTAIN, '位置未更新', '未共享位置']);
const allowedCharacters = /^[\p{L}\p{M}\p{N} ・-]+$/u;

export function isPublicLabel(label) {
  return typeof label === 'string' && label.length > 0 && label.length <= 32 &&
    allowedCharacters.test(label) && /\p{L}/u.test(label) && !reserved.has(label);
}

export function isReportLabel(label) {
  return isPublicLabel(label) || label === OUTSIDE || label === UNCERTAIN;
}

function validPoint(point) {
  return point && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180;
}

function metersBetween(a, b) {
  const radians = Math.PI / 180;
  const lat = Math.sin((b.latitude - a.latitude) * radians / 2);
  const lon = Math.sin((b.longitude - a.longitude) * radians / 2);
  const h = lat * lat + Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians) * lon * lon;
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}

// Accepts the browser's GeolocationPosition shape. now and timestamp are used only on this device.
export function matchPlace(places, sample, now = Date.now()) {
  const coords = sample?.coords;
  const age = now - sample?.timestamp;
  if (!Array.isArray(places) || places.length === 0 || places.length > 20 ||
      !validPoint(coords) || !Number.isFinite(coords.accuracy) || coords.accuracy < 0 || coords.accuracy > 150 ||
      !Number.isFinite(now) || !Number.isFinite(sample.timestamp) || age < 0 || age > 60_000) return UNCERTAIN;
  const possible = new Set();
  let inside = false;
  for (const place of places) {
    if (!validPoint(place) || !isPublicLabel(place.label) || !Number.isFinite(place.radius) ||
        place.radius < 50 || place.radius > 2000) return UNCERTAIN;
    const distance = metersBetween(coords, place);
    if (distance <= place.radius + coords.accuracy) possible.add(place.label);
    if (distance + coords.accuracy <= place.radius) inside = true;
  }
  if (possible.size === 0) return OUTSIDE;
  if (inside && possible.size === 1) return possible.values().next().value;
  return UNCERTAIN;
}
