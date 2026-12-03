// Shared helpers: geography, sun position, weather-code mapping and labels.
import * as THREE from 'three';

export const D = Math.PI / 180;

/** Lat/lon -> point on a three.js SphereGeometry of radius r (matches equirectangular UVs). */
export function latLonToVec3(lat, lon, r = 1) {
  const phi = (90 - lat) * D, th = (lon + 180) * D;
  return new THREE.Vector3(-r * Math.sin(phi) * Math.cos(th), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(th));
}

/** Where on Earth the sun is directly overhead right now (good to ~1°). */
export function subsolarPoint(date = new Date()) {
  const doy = (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 0)) / 864e5;
  const decl = -23.44 * Math.cos((2 * Math.PI / 365) * (doy + 10));
  const utcH = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  return { lat: decl, lon: -15 * (utcH - 12) };
}

/** WMO weather code (Open-Meteo) -> condition key. */
export function fromWmo(code, temp) {
  if (code >= 95) return 'storm';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if (code === 45 || code === 48) return 'fog';
  if (code <= 1) return temp >= 38 ? 'heat' : 'clear';
  if (code === 2) return 'partly';
  return 'cloud';
}

/** Human description for a WMO code. */
export function describeWmo(code) {
  const T = { 0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Freezing fog',
    51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
    61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
    71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Light showers', 81: 'Showers', 82: 'Violent showers',
    85: 'Snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with hail' };
  return T[code] ?? 'Unknown';
}

/** Fallback: read a condition from the agent's own words. */
export function fromText(s) {
  s = (s || '').toLowerCase();
  if (/thunder|lightning|cyclone|storm|hurricane|typhoon/.test(s)) return 'storm';
  if (/snow|blizzard|sleet/.test(s)) return 'snow';
  if (/rain|shower|drizzle|downpour|monsoon|flood/.test(s)) return 'rain';
  if (/fog|mist|haze|smog/.test(s)) return 'fog';
  if (/heatwave|heat wave|scorch|sweltering/.test(s)) return 'heat';
  if (/cloud|overcast/.test(s)) return 'cloud';
  if (/sunny|clear/.test(s)) return 'clear';
  return null;
}

/** Accent colour per condition. */
export const ACCENT = {
  idle: '#7cf0d0', clear: '#ffcf5a', partly: '#ffd98a', cloud: '#b7c7e6', rain: '#5fb4ff',
  storm: '#b394ff', snow: '#d6ecff', fog: '#b4c0cf', heat: '#ff8a4c',
};

/** Compass point from wind direction in degrees. */
export function compass(deg) {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}

/** Plain-language UV band. */
export function uvBand(uv) {
  if (uv == null) return '';
  if (uv < 3) return 'Low'; if (uv < 6) return 'Moderate'; if (uv < 8) return 'High'; if (uv < 11) return 'Very high';
  return 'Extreme';
}
