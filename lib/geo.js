// City centres and distance-based delivery ETA.
// ETA = dish prep time + travel time (distance / average rider speed) + pickup buffer.
export const CITY_CENTRES = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  bangalore: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  "new delhi": { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
  kolkata: { lat: 22.5726, lng: 88.3639 },
  gurugram: { lat: 28.4595, lng: 77.0266 },
};

export const RIDER_KMPH = 20;
export const PICKUP_BUFFER_MIN = 5;

export function cityKey(city) {
  return String(city || "").trim().toLowerCase();
}

export function haversineKm(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null;
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(distanceKm) {
  if (distanceKm == null) return 15; // unknown distance: assume a typical 5 km trip
  return Math.round((distanceKm / RIDER_KMPH) * 60) + PICKUP_BUFFER_MIN;
}

// Where the user is: explicit coordinates on their address, else their city centre.
export function userLocation(profile = {}) {
  const a = profile.address || {};
  if (a.lat != null && a.lng != null) return { lat: Number(a.lat), lng: Number(a.lng) };
  return CITY_CENTRES[cityKey(profile.city || a.city)] || null;
}
