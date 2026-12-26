const EARTH_RADIUS_KM = 6371;
const RIDER_SPEED_KMH = 20;
const PICKUP_BUFFER_MIN = 5;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export function median(values: number[]): number {
  if (values.length === 0) return 15;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  }
  return sorted[mid];
}

/**
 * ETA_min = max_{d in cart} prep(d) + ceil(haversine(user, restaurant) / 20 * 60) + 5
 */
export function computeDeliveryEtaMin(
  prepTimesMin: number[],
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number
): number {
  const kitchenMin = prepTimesMin.length > 0 ? Math.max(...prepTimesMin) : 15;
  const distKm = haversineKm(userLat, userLng, restLat, restLng);
  const travelMin = Math.ceil((distKm / RIDER_SPEED_KMH) * 60);
  return kitchenMin + travelMin + PICKUP_BUFFER_MIN;
}
