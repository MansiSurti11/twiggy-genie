export interface CityCoords {
  name: string;
  lat: number;
  lng: number;
}

export const CITY_COORDS: Record<string, CityCoords> = {
  bengaluru: { name: "Bengaluru", lat: 12.9716, lng: 77.5946 },
  bangalore: { name: "Bengaluru", lat: 12.9716, lng: 77.5946 },
  mumbai: { name: "Mumbai", lat: 19.076, lng: 72.8777 },
  bombay: { name: "Mumbai", lat: 19.076, lng: 72.8777 },
  delhi: { name: "Delhi", lat: 28.6139, lng: 77.209 },
  "new delhi": { name: "Delhi", lat: 28.6139, lng: 77.209 },
  hyderabad: { name: "Hyderabad", lat: 17.385, lng: 78.4867 },
  chennai: { name: "Chennai", lat: 13.0827, lng: 80.2707 },
  madras: { name: "Chennai", lat: 13.0827, lng: 80.2707 },
  pune: { name: "Pune", lat: 18.5204, lng: 73.8567 },
};

export function normalizeCityName(cityInput?: string | null): string {
  const key = (cityInput ?? "Bengaluru").trim().toLowerCase();
  return CITY_COORDS[key]?.name ?? (cityInput?.trim() || "Bengaluru");
}

export function resolveCityCoords(cityInput?: string | null): CityCoords {
  const key = (cityInput ?? "Bengaluru").trim().toLowerCase();
  return CITY_COORDS[key] ?? CITY_COORDS.bengaluru;
}

export function isSameDeliveryCity(cityA?: string | null, cityB?: string | null): boolean {
  return normalizeCityName(cityA).toLowerCase() === normalizeCityName(cityB).toLowerCase();
}
