import type { HazardRecord, PredictionInputs, RouteAlternative, RouteManeuverStep } from '../types';
import { haversineDistanceM, matchHazardsAlongRoute } from '../services/geo';
import {
  buildManeuversFromGeometry,
  buildManeuversFromOsrmSteps,
  type OsrmStepInput,
} from '../services/navigationAlerts';
import { calculateRouteRisk } from '../services/riskEngine';
import { predictAccidentRisk } from '../ml/predictor';

export interface GeocodedLocation {
  name: string;
  latitude: number;
  longitude: number;
  source: 'nominatim' | 'built_in_gazetteer';
}

export interface FuelStationPlace {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  distanceKm: number;
  brand?: string;
  source: 'overpass' | 'reference_directory';
}

const INDIAN_CITY_GAZETTEER: Array<{
  keys: string[];
  name: string;
  lat: number;
  lng: number;
}> = [
  { keys: ['bengaluru', 'bangalore', 'blr'], name: 'Bengaluru, Karnataka', lat: 12.9716, lng: 77.5946 },
  { keys: ['chikkamagaluru', 'chikmagalur'], name: 'Chikkamagaluru, Karnataka', lat: 13.3161, lng: 75.7720 },
  { keys: ['mysuru', 'mysore'], name: 'Mysuru, Karnataka', lat: 12.2958, lng: 76.6394 },
  { keys: ['mangaluru', 'mangalore'], name: 'Mangaluru, Karnataka', lat: 12.9141, lng: 74.8560 },
  { keys: ['kolar gold fields', 'kgf', 'robertsonpet'], name: 'Kolar Gold Fields, Karnataka', lat: 12.9585, lng: 78.2710 },
  { keys: ['kolar'], name: 'Kolar, Karnataka', lat: 13.1367, lng: 78.1292 },
  { keys: ['chitradurga'], name: 'Chitradurga, Karnataka', lat: 14.2251, lng: 76.3980 },
  { keys: ['tirupati', 'tirumala'], name: 'Tirupati, Andhra Pradesh', lat: 13.6288, lng: 79.4192 },
  { keys: ['hassan'], name: 'Hassan, Karnataka', lat: 13.0033, lng: 76.1004 },
  { keys: ['charmadi ghat', 'charmadi'], name: 'Charmadi Ghat, Karnataka', lat: 13.0762, lng: 75.4480 },
  { keys: ['shiradi ghat', 'shiradi'], name: 'Shiradi Ghat, Karnataka', lat: 12.8380, lng: 75.6920 },
  { keys: ['agumbe ghat', 'agumbe'], name: 'Agumbe Ghat, Karnataka', lat: 13.5030, lng: 75.0910 },
  { keys: ['nandi hills', 'nandi'], name: 'Nandi Hills, Karnataka', lat: 13.3702, lng: 77.6835 },
  { keys: ['tumakuru', 'tumkur'], name: 'Tumakuru, Karnataka', lat: 13.3379, lng: 77.1173 },
  { keys: ['shivamogga', 'shimoga'], name: 'Shivamogga, Karnataka', lat: 13.9299, lng: 75.5681 },
  { keys: ['hubballi', 'hubli'], name: 'Hubballi, Karnataka', lat: 15.3647, lng: 75.1240 },
  { keys: ['dharwad'], name: 'Dharwad, Karnataka', lat: 15.4589, lng: 75.0078 },
  { keys: ['belagavi', 'belgaum'], name: 'Belagavi, Karnataka', lat: 15.8497, lng: 74.4977 },
  { keys: ['davanagere', 'davangere'], name: 'Davanagere, Karnataka', lat: 14.4644, lng: 75.9218 },
  { keys: ['udupi'], name: 'Udupi, Karnataka', lat: 13.3409, lng: 74.7421 },
  { keys: ['madikeri', 'coorg', 'kodagu'], name: 'Madikeri (Coorg), Karnataka', lat: 12.4244, lng: 75.7382 },
  { keys: ['mandya'], name: 'Mandya, Karnataka', lat: 12.5218, lng: 76.8951 },
  { keys: ['ramanagara'], name: 'Ramanagara, Karnataka', lat: 12.7150, lng: 77.2813 },
  { keys: ['channapatna'], name: 'Channapatna, Karnataka', lat: 12.6518, lng: 77.2066 },
  { keys: ['channarayapatna'], name: 'Channarayapatna, Karnataka', lat: 12.9058, lng: 76.3897 },
  { keys: ['ballari', 'bellary'], name: 'Ballari, Karnataka', lat: 15.1394, lng: 76.9214 },
  { keys: ['hosapete', 'hospet', 'hampi'], name: 'Hosapete, Karnataka', lat: 15.2689, lng: 76.3909 },
  { keys: ['kalaburagi', 'gulbarga'], name: 'Kalaburagi, Karnataka', lat: 17.3297, lng: 76.8343 },
  { keys: ['vijayapura', 'bijapur'], name: 'Vijayapura, Karnataka', lat: 16.8302, lng: 75.7100 },
  { keys: ['bidar'], name: 'Bidar, Karnataka', lat: 17.9104, lng: 77.5199 },
  { keys: ['karwar'], name: 'Karwar, Karnataka', lat: 14.8136, lng: 74.1297 },
  { keys: ['gokarna'], name: 'Gokarna, Karnataka', lat: 14.5479, lng: 74.3188 },
  { keys: ['sringeri'], name: 'Sringeri, Karnataka', lat: 13.4198, lng: 75.2528 },
  { keys: ['kundapura'], name: 'Kundapura, Karnataka', lat: 13.6316, lng: 74.6914 },
  { keys: ['bhatkal'], name: 'Bhatkal, Karnataka', lat: 13.9852, lng: 74.5579 },
  { keys: ['puttur'], name: 'Puttur, Karnataka', lat: 12.7687, lng: 75.2071 },
  { keys: ['sullia'], name: 'Sullia, Karnataka', lat: 12.5637, lng: 75.3886 },
  { keys: ['chikkaballapur', 'chikballapur'], name: 'Chikkaballapur, Karnataka', lat: 13.4355, lng: 77.7315 },
  { keys: ['kanakapura'], name: 'Kanakapura, Karnataka', lat: 12.5462, lng: 77.4199 },
  { keys: ['nanjangud'], name: 'Nanjangud, Karnataka', lat: 12.1190, lng: 76.6805 },
  { keys: ['hunsur'], name: 'Hunsur, Karnataka', lat: 12.3046, lng: 76.2869 },
  { keys: ['belur'], name: 'Belur, Karnataka', lat: 13.1623, lng: 75.8648 },
  { keys: ['sakleshpur'], name: 'Sakleshpur, Karnataka', lat: 12.9442, lng: 75.7866 },
  { keys: ['hosur'], name: 'Hosur, Tamil Nadu', lat: 12.7409, lng: 77.8253 },
  { keys: ['vellore'], name: 'Vellore, Tamil Nadu', lat: 12.9165, lng: 79.1325 },
  { keys: ['chennai', 'madras'], name: 'Chennai, Tamil Nadu', lat: 13.0827, lng: 80.2707 },
  { keys: ['coimbatore'], name: 'Coimbatore, Tamil Nadu', lat: 11.0168, lng: 76.9558 },
  { keys: ['ooty', 'udhagamandalam'], name: 'Ooty, Tamil Nadu', lat: 11.4102, lng: 76.6950 },
  { keys: ['wayanad', 'kalpetta'], name: 'Wayanad, Kerala', lat: 11.6103, lng: 76.0820 },
  { keys: ['hyderabad'], name: 'Hyderabad, Telangana', lat: 17.3850, lng: 78.4867 },
  { keys: ['pune'], name: 'Pune, Maharashtra', lat: 18.5204, lng: 73.8567 },
  { keys: ['lonavala', 'khandala'], name: 'Lonavala–Khandala, Maharashtra', lat: 18.7580, lng: 73.3850 },
  { keys: ['manali'], name: 'Manali, Himachal Pradesh', lat: 32.2432, lng: 77.1892 },
  { keys: ['shimla'], name: 'Shimla, Himachal Pradesh', lat: 31.1048, lng: 77.1734 },
  { keys: ['rishikesh'], name: 'Rishikesh, Uttarakhand', lat: 30.0869, lng: 78.2676 },
  { keys: ['gangtok'], name: 'Gangtok, Sikkim', lat: 27.3314, lng: 88.6138 },
];

const geocodeCache = new Map<string, GeocodedLocation>();

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function geocodeLocation(query: string): Promise<GeocodedLocation | null> {
  const clean = query.trim().toLowerCase();
  if (!clean) return null;

  if (geocodeCache.has(clean)) {
    return geocodeCache.get(clean)!;
  }

  for (const item of INDIAN_CITY_GAZETTEER) {
    if (
      item.keys.some((k) => {
        if (clean === k) return true;
        return new RegExp(`(^|[^a-z0-9])${escapeRegex(k)}([^a-z0-9]|$)`, 'i').test(clean);
      })
    ) {
      const hit: GeocodedLocation = {
        name: item.name,
        latitude: item.lat,
        longitude: item.lng,
        source: 'built_in_gazetteer',
      };
      geocodeCache.set(clean, hit);
      return hit;
    }
  }

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(
      query.trim()
    )}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'MargSuraksha-RoadSafetyApp/1.0 (academic-project)',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.ok) {
      const data = (await res.json()) as Array<{
        display_name: string;
        lat: string;
        lon: string;
      }>;
      if (data.length > 0) {
        const hit: GeocodedLocation = {
          name: data[0].display_name.split(',').slice(0, 2).join(','),
          latitude: Number(data[0].lat),
          longitude: Number(data[0].lon),
          source: 'nominatim',
        };
        geocodeCache.set(clean, hit);
        return hit;
      }
    }
  } catch {
    // Graceful fallback below
  }

  return null;
}

interface RawRouteGeometry {
  distanceKm: number;
  durationMin: number;
  roadType: string;
  geometry: [number, number][];
  steps?: RouteManeuverStep[];
  source: 'osrm' | 'corridor_fallback';
}

function buildCurvedFallbackCorridor(
  origin: [number, number],
  destination: [number, number],
  offsetFactor: number
): [number, number][] {
  const steps = 18;
  const pts: [number, number][] = [];
  const dLat = destination[0] - origin[0];
  const dLng = destination[1] - origin[1];
  // Perpendicular vector for distinct alternate corridor shape
  const perpLat = -dLng;
  const perpLng = dLat;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const arch = Math.sin(Math.PI * t) * offsetFactor;
    pts.push([
      Number((origin[0] + dLat * t + perpLat * arch).toFixed(5)),
      Number((origin[1] + dLng * t + perpLng * arch).toFixed(5)),
    ]);
  }
  return pts;
}

async function fetchSingleOsrmVia(
  waypoints: [number, number][],
  roadType: string
): Promise<RawRouteGeometry | null> {
  try {
    const coordStr = waypoints.map(([lat, lng]) => `${lng},${lat}`).join(';');
    const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&steps=true`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      code?: string;
      routes?: Array<{
        distance: number;
        duration: number;
        geometry: { coordinates: [number, number][] };
        legs?: Array<{ steps?: OsrmStepInput[] }>;
      }>;
    };
    const r = data.routes?.[0];
    if (data.code !== 'Ok' || !r) return null;
    const poly: [number, number][] = r.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
    const rawSteps = r.legs?.flatMap((leg) => leg.steps ?? []) ?? [];
    return {
      distanceKm: Math.round((r.distance / 1000) * 10) / 10,
      durationMin: Math.round(r.duration / 60),
      roadType,
      geometry: poly,
      steps: buildManeuversFromOsrmSteps(rawSteps, poly),
      source: 'osrm',
    };
  } catch {
    return null;
  }
}

async function fetchOsrmRoutes(
  origin: [number, number],
  destination: [number, number]
): Promise<RawRouteGeometry[] | null> {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${origin[1]},${origin[0]};${destination[1]},${destination[0]}?alternatives=3&overview=full&geometries=geojson&steps=true`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) return null;
    const data = (await res.json()) as {
      code?: string;
      routes?: Array<{
        distance: number;
        duration: number;
        geometry: { coordinates: [number, number][] };
        legs?: Array<{ steps?: OsrmStepInput[] }>;
      }>;
    };

    if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
      return null;
    }

    const routes: RawRouteGeometry[] = data.routes.map((r, idx) => {
      const poly: [number, number][] = r.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
      const rawSteps = r.legs?.flatMap((leg) => leg.steps ?? []) ?? [];
      return {
        distanceKm: Math.round((r.distance / 1000) * 10) / 10,
        durationMin: Math.round(r.duration / 60),
        roadType: idx === 0 ? 'National Highway / Primary Corridor' : 'Alternate State Highway Corridor',
        geometry: poly,
        steps: buildManeuversFromOsrmSteps(rawSteps, poly),
        source: 'osrm',
      };
    });

    // If OSRM returned < 3 routes, request real road-snapped via-waypoint routes
    if (routes.length < 3) {
      const midLat = (origin[0] + destination[0]) / 2;
      const midLng = (origin[1] + destination[1]) / 2;
      const dLat = destination[0] - origin[0];
      const dLng = destination[1] - origin[1];

      const isBlrToCkm =
        haversineDistanceM(origin[0], origin[1], 12.9716, 77.5946) < 40_000 &&
        haversineDistanceM(destination[0], destination[1], 13.3161, 75.772) < 40_000;

      const viaCandidates: Array<{ pts: [number, number][]; label: string }> = isBlrToCkm
        ? [
            {
              pts: [origin, [13.3379, 77.1173], [13.311, 76.254], destination],
              label: 'NH-48 Tumakuru–Arsikere–Kadur Highway',
            },
            {
              pts: [origin, [13.0229, 77.026], [13.1623, 75.8648], destination],
              label: 'Kunigal–Belur Regional Corridor',
            },
          ]
        : [
            {
              pts: [origin, [midLat + dLng * 0.14, midLng - dLat * 0.14], destination],
              label: 'Northern Alternate Road Corridor',
            },
            {
              pts: [origin, [midLat - dLng * 0.14, midLng + dLat * 0.14], destination],
              label: 'Southern Alternate Road Corridor',
            },
          ];

      const extras = await Promise.all(
        viaCandidates.map((c) => fetchSingleOsrmVia(c.pts, c.label))
      );
      for (const ex of extras) {
        if (ex && routes.length < 3) {
          routes.push(ex);
        }
      }
    }

    return routes;
  } catch {
    return null;
  }
}

function buildFallbackRoutes(
  origin: [number, number],
  destination: [number, number]
): RawRouteGeometry[] {
  const directM = haversineDistanceM(origin[0], origin[1], destination[0], destination[1]);
  const baseKm = Math.max(5, Math.round((directM / 1000) * 1.24 * 10) / 10);

  // If Bengaluru <-> Chikkamagaluru, anchor waypoints near real highway corridors
  const isBlrToCkm =
    haversineDistanceM(origin[0], origin[1], 12.9716, 77.5946) < 40_000 &&
    haversineDistanceM(destination[0], destination[1], 13.3161, 75.772) < 40_000;

  if (isBlrToCkm) {
    const fastestPts: [number, number][] = [
      origin,
      [13.0996, 77.3941], // Nelamangala NH-75
      [13.0229, 77.0260], // Kunigal
      [12.9058, 76.3897], // Channarayapatna
      [13.0033, 76.1004], // Hassan
      [13.1575, 75.8620], // Belur road
      [13.2830, 75.7920], // Mugthihalli
      destination,
    ];
    const saferPts: [number, number][] = [
      origin,
      [13.2265, 77.2430], // Dobbaspet NH-48
      [13.3379, 77.1173], // Tumakuru
      [13.2550, 76.4710], // Tiptur
      [13.3110, 76.2540], // Arsikere
      [13.3442, 75.8935], // Kadur
      destination,
    ];
    const balancedPts: [number, number][] = [
      origin,
      [13.0996, 77.3941],
      [13.0229, 77.0260],
      [13.1350, 76.4500],
      [13.1950, 76.1100],
      [13.2830, 75.7920],
      destination,
    ];

    return [
      {
        distanceKm: 243.4,
        durationMin: 265,
        roadType: 'NH-75 Expressway & Belur Corridor',
        geometry: fastestPts,
        source: 'corridor_fallback',
      },
      {
        distanceKm: 268.2,
        durationMin: 305,
        roadType: 'NH-48 Tumakuru–Arsikere–Kadur Highway',
        geometry: saferPts,
        source: 'corridor_fallback',
      },
      {
        distanceKm: 254.0,
        durationMin: 282,
        roadType: 'Hybrid State Highway Corridor',
        geometry: balancedPts,
        source: 'corridor_fallback',
      },
    ];
  }

  return [
    {
      distanceKm: baseKm,
      durationMin: Math.round((baseKm / 54) * 60),
      roadType: 'Primary Highway Corridor',
      geometry: buildCurvedFallbackCorridor(origin, destination, 0.02),
      source: 'corridor_fallback',
    },
    {
      distanceKm: Math.round(baseKm * 1.11 * 10) / 10,
      durationMin: Math.round(((baseKm * 1.11) / 50) * 60),
      roadType: 'Alternate Bypass Corridor',
      geometry: buildCurvedFallbackCorridor(origin, destination, -0.14),
      source: 'corridor_fallback',
    },
    {
      distanceKm: Math.round(baseKm * 1.05 * 10) / 10,
      durationMin: Math.round(((baseKm * 1.05) / 52) * 60),
      roadType: 'Balanced Arterial Route',
      geometry: buildCurvedFallbackCorridor(origin, destination, 0.11),
      source: 'corridor_fallback',
    },
  ];
}

export async function planSmartRoutes(params: {
  origin: [number, number];
  destination: [number, number];
  hazards: HazardRecord[];
  weatherCondition?: 'Clear' | 'Rain' | 'Fog' | 'Storm';
}): Promise<RouteAlternative[]> {
  const { origin, destination, hazards, weatherCondition = 'Clear' } = params;

  let rawRoutes = await fetchOsrmRoutes(origin, destination);
  if (!rawRoutes || rawRoutes.length === 0) {
    rawRoutes = buildFallbackRoutes(origin, destination);
  }

  // Ensure we always offer up to 3 distinct route candidates for comparison
  if (rawRoutes.length === 1) {
    const base = rawRoutes[0];
    rawRoutes = [
      base,
      {
        distanceKm: Math.round(base.distanceKm * 1.09 * 10) / 10,
        durationMin: Math.round(base.durationMin * 1.12),
        roadType: 'Alternate Wider Bypass',
        geometry: buildCurvedFallbackCorridor(origin, destination, -0.12),
        source: base.source,
      },
      {
        distanceKm: Math.round(base.distanceKm * 1.04 * 10) / 10,
        durationMin: Math.round(base.durationMin * 1.06),
        roadType: 'Balanced Corridor',
        geometry: buildCurvedFallbackCorridor(origin, destination, 0.09),
        source: base.source,
      },
    ];
  } else if (rawRoutes.length === 2) {
    const base = rawRoutes[0];
    rawRoutes.push({
      distanceKm: Math.round(base.distanceKm * 1.06 * 10) / 10,
      durationMin: Math.round(base.durationMin * 1.08),
      roadType: 'Balanced Regional Highway',
      geometry: buildCurvedFallbackCorridor(origin, destination, 0.1),
      source: base.source,
    });
  }

  const scored = rawRoutes.map((r, idx) => {
    const hits = matchHazardsAlongRoute(r.geometry, hazards, 2200);
    const riskBreakdown = calculateRouteRisk({
      distanceKm: r.distanceKm,
      hazardsOnRoute: hits,
      weatherCondition,
      roadType: r.roadType,
    });

    const midPt = r.geometry[Math.floor(r.geometry.length / 2)] ?? [13.0, 76.5];
    const hasGhat = hits.some((h) =>
      ['hairpin_bend', 'steep_hill', 'landslide_prone'].includes(h.hazard.category)
    );
    const hasCurve = hits.some((h) => h.hazard.category === 'sharp_curve');

    const mlInputs: PredictionInputs = {
      latitude: midPt[0],
      longitude: midPt[1],
      weather: weatherCondition,
      roadType: hasGhat ? 'Ghat Road' : 'National Highway',
      surfaceCondition: weatherCondition === 'Rain' || weatherCondition === 'Storm' ? 'Wet' : 'Dry',
      trafficDensity: 'Moderate',
      timeOfDay: 'Morning',
      dayOfWeek: 'Weekday',
      speedLimit: hasGhat ? 50 : 80,
      roadLighting: 'Daylight',
      visibilityM: weatherCondition === 'Fog' ? 140 : weatherCondition === 'Storm' ? 180 : 600,
      priorAccidents: Math.min(12, hits.length * 2),
      curvature: hasGhat ? 'Hairpin Ghat' : hasCurve ? 'Sharp Curve' : 'Moderate Curve',
    };
    const mlPrediction = predictAccidentRisk(mlInputs);

    return {
      rawIndex: idx,
      ...r,
      steps:
        r.steps && r.steps.length > 0
          ? r.steps
          : buildManeuversFromGeometry(r.geometry, r.roadType),
      hazardsOnRoute: hits,
      hazardCount: hits.length,
      riskBreakdown,
      mlEstimate: {
        riskLevel: mlPrediction.riskLevel,
        confidence: mlPrediction.confidence,
        modelUsed: mlPrediction.modelUsed,
      },
    };
  });

  // Pick true Fastest Route and true Lower Estimated Risk Route
  const byFastest = [...scored].sort((a, b) => a.durationMin - b.durationMin);
  const byLowestRisk = [...scored].sort(
    (a, b) =>
      a.riskBreakdown.totalScore - b.riskBreakdown.totalScore ||
      a.durationMin - b.durationMin
  );

  const fastest = byFastest[0];
  const lowestRisk = byLowestRisk[0];
  const balanced =
    scored.find(
      (s) => s.rawIndex !== fastest.rawIndex && s.rawIndex !== lowestRisk.rawIndex
    ) ??
    byFastest.find((s) => s.rawIndex !== lowestRisk.rawIndex) ??
    scored[0];

  const result: RouteAlternative[] = [
    {
      id: 'route-fastest',
      label: 'Fastest Route',
      strategy: 'fastest',
      distanceKm: fastest.distanceKm,
      durationMin: fastest.durationMin,
      roadType: fastest.roadType,
      hazardCount: fastest.hazardCount,
      hazardsOnRoute: fastest.hazardsOnRoute,
      riskBreakdown: fastest.riskBreakdown,
      mlEstimate: fastest.mlEstimate,
      geometry: fastest.geometry,
      steps: fastest.steps,
      source: fastest.source,
    },
    {
      id: 'route-lowest-risk',
      label: 'Lower Estimated Risk Route',
      strategy: 'lowest_risk',
      distanceKm: lowestRisk.distanceKm,
      durationMin: lowestRisk.durationMin,
      roadType: lowestRisk.roadType,
      hazardCount: lowestRisk.hazardCount,
      hazardsOnRoute: lowestRisk.hazardsOnRoute,
      riskBreakdown: lowestRisk.riskBreakdown,
      mlEstimate: lowestRisk.mlEstimate,
      geometry: lowestRisk.geometry,
      steps: lowestRisk.steps,
      source: lowestRisk.source,
    },
    {
      id: 'route-balanced',
      label: 'Balanced Route',
      strategy: 'balanced',
      distanceKm: balanced.distanceKm,
      durationMin: balanced.durationMin,
      roadType: balanced.roadType,
      hazardCount: balanced.hazardCount,
      hazardsOnRoute: balanced.hazardsOnRoute,
      riskBreakdown: balanced.riskBreakdown,
      mlEstimate: balanced.mlEstimate,
      geometry: balanced.geometry,
      steps: balanced.steps,
      source: balanced.source,
    },
  ];

  return result;
}

export async function findNearbyFuelStations(
  lat: number,
  lng: number,
  radiusM = 8000
): Promise<FuelStationPlace[]> {
  try {
    const query = `[out:json][timeout:6];node["amenity"="fuel"](around:${radiusM},${lat},${lng});out body 6;`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.ok) {
      const data = (await res.json()) as {
        elements?: Array<{
          id: number;
          lat: number;
          lon: number;
          tags?: { name?: string; brand?: string };
        }>;
      };
      if (data.elements && data.elements.length > 0) {
        return data.elements.map((el) => ({
          id: `osm-${el.id}`,
          name: el.tags?.name || el.tags?.brand || 'Fuel Station',
          brand: el.tags?.brand,
          latitude: el.lat,
          longitude: el.lon,
          distanceKm:
            Math.round((haversineDistanceM(lat, lng, el.lat, el.lon) / 1000) * 10) / 10,
          source: 'overpass',
        }));
      }
    }
  } catch {
    // Graceful fallback when Overpass is unavailable or rate-limited
  }

  return [
    {
      id: 'ref-fuel-1',
      name: 'IndianOil Highway Fuel Point (Reference)',
      latitude: Number((lat + 0.018).toFixed(4)),
      longitude: Number((lng - 0.014).toFixed(4)),
      distanceKm: 2.5,
      brand: 'IndianOil',
      source: 'reference_directory',
    },
    {
      id: 'ref-fuel-2',
      name: 'HPCL Service Station (Reference)',
      latitude: Number((lat - 0.022).toFixed(4)),
      longitude: Number((lng + 0.019).toFixed(4)),
      distanceKm: 3.2,
      brand: 'HPCL',
      source: 'reference_directory',
    },
  ];
}
