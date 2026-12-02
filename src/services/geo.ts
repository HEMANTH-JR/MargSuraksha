import type { AlertStage, HazardCategory, HazardRecord, RiskLevel, RouteHazardHit } from '../types';

const EARTH_RADIUS_M = 6371000;

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineDistanceM(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

export function calculateBearingDeg(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lng2 - lng1);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const theta = Math.atan2(y, x);
  return ((theta * 180) / Math.PI + 360) % 360;
}

export interface PolylineProjection {
  distanceToRouteM: number;
  distanceAlongRouteM: number;
  closestSegmentIndex: number;
}

/**
 * Projects a geographic coordinate onto a polyline [lat, lng][] using local equirectangular
 * projection around the segment for high-precision short-range route matching.
 */
export function projectPointOntoPolyline(
  lat: number,
  lng: number,
  polyline: [number, number][]
): PolylineProjection {
  if (polyline.length === 0) {
    return { distanceToRouteM: Infinity, distanceAlongRouteM: 0, closestSegmentIndex: 0 };
  }
  if (polyline.length === 1) {
    return {
      distanceToRouteM: haversineDistanceM(lat, lng, polyline[0][0], polyline[0][1]),
      distanceAlongRouteM: 0,
      closestSegmentIndex: 0,
    };
  }

  let bestDistanceM = Infinity;
  let bestAlongM = 0;
  let bestSegmentIndex = 0;
  let cumulativeM = 0;

  for (let i = 0; i < polyline.length - 1; i++) {
    const [aLat, aLng] = polyline[i];
    const [bLat, bLng] = polyline[i + 1];
    const segLenM = haversineDistanceM(aLat, aLng, bLat, bLng);

    if (segLenM < 0.01) {
      const d = haversineDistanceM(lat, lng, aLat, aLng);
      if (d < bestDistanceM) {
        bestDistanceM = d;
        bestAlongM = cumulativeM;
        bestSegmentIndex = i;
      }
      continue;
    }

    const refLatRad = toRad((aLat + bLat) / 2);
    const mPerDegLat = 111132.954;
    const mPerDegLng = 111132.954 * Math.cos(refLatRad);

    const ax = 0;
    const ay = 0;
    const bx = (bLng - aLng) * mPerDegLng;
    const by = (bLat - aLat) * mPerDegLat;
    const px = (lng - aLng) * mPerDegLng;
    const py = (lat - aLat) * mPerDegLat;

    const abLenSq = bx * bx + by * by;
    const tRaw = abLenSq > 0 ? ((px - ax) * bx + (py - ay) * by) / abLenSq : 0;
    const t = Math.max(0, Math.min(1, tRaw));

    const projX = ax + t * bx;
    const projY = ay + t * by;
    const distM = Math.hypot(px - projX, py - projY);

    if (distM < bestDistanceM) {
      bestDistanceM = distM;
      bestAlongM = cumulativeM + t * segLenM;
      bestSegmentIndex = i;
    }

    cumulativeM += segLenM;
  }

  return {
    distanceToRouteM: bestDistanceM,
    distanceAlongRouteM: bestAlongM,
    closestSegmentIndex: bestSegmentIndex,
  };
}

export const DEFAULT_WARNING_THRESHOLDS_M: Record<HazardCategory, number> = {
  sharp_curve: 300,
  hairpin_bend: 500,
  steep_hill: 500,
  blind_crossing: 200,
  road_construction: 500,
  accident_blackspot: 300,
  landslide_prone: 500,
  narrow_bridge: 300,
  dangerous_intersection: 300,
  fog_prone: 450,
  pothole: 220,
  railway_crossing: 350,
  waterlogging: 300,
  animal_crossing: 300,
  school_zone: 250,
};

/**
 * Computes effective warning distance adjusted by vehicle speed (stopping distance),
 * hazard severity, and visibility condition.
 */
export function computeEffectiveWarningDistanceM(
  hazard: HazardRecord,
  speedKmh: number,
  visibilityFactor: 'clear' | 'rain' | 'fog' = 'clear'
): number {
  const baseThreshold =
    hazard.warningDistanceM || DEFAULT_WARNING_THRESHOLDS_M[hazard.category] || 300;
  const speedMs = Math.max(0, speedKmh) / 3.6;
  // Reaction (1.5s) + braking margin at speed
  const stoppingDistanceM = speedMs * 1.5 + (speedMs * speedMs) / (2 * 5.5);
  const speedBoost = Math.max(0, stoppingDistanceM * 1.8);

  const severityMultiplier: Record<RiskLevel, number> = {
    LOW: 0.9,
    MEDIUM: 1.0,
    HIGH: 1.2,
    CRITICAL: 1.35,
  };

  const visibilityMultiplier =
    visibilityFactor === 'fog' ? 1.35 : visibilityFactor === 'rain' ? 1.2 : 1.0;

  return Math.round(
    Math.max(baseThreshold, baseThreshold + speedBoost) *
      severityMultiplier[hazard.riskLevel] *
      visibilityMultiplier
  );
}

/**
 * Matches verified, non-expired active hazards within corridorToleranceM of the route polyline.
 */
export function matchHazardsAlongRoute(
  polyline: [number, number][],
  hazards: HazardRecord[],
  corridorToleranceM = 1200,
  nowIso = new Date().toISOString()
): RouteHazardHit[] {
  const nowMs = Date.parse(nowIso);
  const hits: RouteHazardHit[] = [];

  for (const hazard of hazards) {
    if (!hazard.active) continue;
    if (hazard.verificationStatus !== 'verified') continue;
    if (hazard.expiryDate && Date.parse(hazard.expiryDate) < nowMs) continue;

    const proj = projectPointOntoPolyline(hazard.latitude, hazard.longitude, polyline);
    if (proj.distanceToRouteM <= corridorToleranceM) {
      hits.push({
        hazard,
        distanceFromStartM: Math.round(proj.distanceAlongRouteM),
        distanceToRouteM: Math.round(proj.distanceToRouteM),
      });
    }
  }

  return hits.sort((a, b) => a.distanceFromStartM - b.distanceFromStartM);
}

/**
 * Filters route hazards to ONLY those strictly AHEAD of the driver's current route position
 * (ignoring hazards already passed behind the vehicle) and classifies staged alerts:
 * - voice_300m: inside speed/visibility-adjusted critical voice warning threshold
 * - warning_500m: approaching warning notification zone (~500m+)
 * - info_1km: upcoming hazard information zone (~1000m)
 */
export function detectUpcomingRouteHazards(params: {
  driverLat: number;
  driverLng: number;
  speedKmh: number;
  polyline: [number, number][];
  routeHazards: RouteHazardHit[];
  visibilityFactor?: 'clear' | 'rain' | 'fog';
  alreadyAlertedMap?: Map<number, number>;
  nowMs?: number;
  cooldownMs?: number;
}): {
  upcomingAhead: RouteHazardHit[];
  triggeredAlerts: RouteHazardHit[];
} {
  const {
    driverLat,
    driverLng,
    speedKmh,
    polyline,
    routeHazards,
    visibilityFactor = 'clear',
    alreadyAlertedMap,
    nowMs = Date.now(),
    cooldownMs = 180_000,
  } = params;

  const driverProj = projectPointOntoPolyline(driverLat, driverLng, polyline);
  const upcomingAhead: RouteHazardHit[] = [];
  const triggeredAlerts: RouteHazardHit[] = [];

  for (const hit of routeHazards) {
    const deltaAheadM = hit.distanceFromStartM - driverProj.distanceAlongRouteM;
    // Strict directional check: hazard must be ahead (or within 40m currently passing), never behind
    if (deltaAheadM < -40) continue;

    const voiceThresholdM = computeEffectiveWarningDistanceM(
      hit.hazard,
      speedKmh,
      visibilityFactor
    );
    const warningNotifyM = Math.max(500, voiceThresholdM + 200);
    const infoDisplayM = Math.max(1000, warningNotifyM + 400);

    let alertStage: AlertStage | undefined;
    if (deltaAheadM <= voiceThresholdM) {
      alertStage = 'voice_300m';
    } else if (deltaAheadM <= warningNotifyM) {
      alertStage = 'warning_500m';
    } else if (deltaAheadM <= infoDisplayM) {
      alertStage = 'info_1km';
    }

    const enriched: RouteHazardHit = {
      ...hit,
      remainingAheadM: Math.max(0, Math.round(deltaAheadM)),
      effectiveWarningDistanceM: voiceThresholdM,
      alertStage,
    };

    upcomingAhead.push(enriched);

    if (alertStage) {
      const lastAlertTs = alreadyAlertedMap?.get(hit.hazard.id);
      if (!lastAlertTs || nowMs - lastAlertTs >= cooldownMs) {
        triggeredAlerts.push(enriched);
      }
    }
  }

  upcomingAhead.sort((a, b) => (a.remainingAheadM ?? 0) - (b.remainingAheadM ?? 0));
  triggeredAlerts.sort((a, b) => (a.remainingAheadM ?? 0) - (b.remainingAheadM ?? 0));

  return { upcomingAhead, triggeredAlerts };
}

export interface RouteProgressHazardMarker {
  id: number;
  locationName: string;
  category: HazardCategory;
  riskLevel: RiskLevel;
  fraction: number;
  remainingM: number;
  passed: boolean;
  approaching: boolean;
}

export interface RouteProgressResult {
  progressFraction: number;
  progressPercent: number;
  distanceCoveredKm: number;
  distanceRemainingKm: number;
  totalDistanceKm: number;
  etaRemainingMin: number;
  offRouteDistanceM: number;
  isOffRoute: boolean;
  hazardMarkers: RouteProgressHazardMarker[];
  upcomingHazards: RouteProgressHazardMarker[];
  nextUpcomingHazard: RouteProgressHazardMarker | null;
}

export function computePolylineLengthM(polyline: [number, number][]): number {
  if (polyline.length < 2) return 0;
  let total = 0;
  for (let i = 0; i < polyline.length - 1; i++) {
    total += haversineDistanceM(
      polyline[i][0],
      polyline[i][1],
      polyline[i + 1][0],
      polyline[i + 1][1]
    );
  }
  return total;
}

/**
 * Computes normalized progress along a route polyline given the vehicle's current coordinates.
 * Projects the vehicle onto the nearest route segment and returns covered/remaining distance,
 * estimated remaining travel time, off-route offset, and upcoming hazard markers by type.
 */
export function computeRouteProgress(params: {
  vehicleLat: number;
  vehicleLng: number;
  polyline: [number, number][];
  totalDistanceKm: number;
  totalDurationMin: number;
  hazardsOnRoute?: RouteHazardHit[];
  offRouteThresholdM?: number;
}): RouteProgressResult {
  const {
    vehicleLat,
    vehicleLng,
    polyline,
    totalDistanceKm,
    totalDurationMin,
    hazardsOnRoute = [],
    offRouteThresholdM = 1500,
  } = params;

  const polylineLenM = computePolylineLengthM(polyline);
  const safeTotalKm =
    totalDistanceKm > 0 ? totalDistanceKm : Math.round((polylineLenM / 1000) * 10) / 10;

  if (polyline.length < 2 || polylineLenM <= 0) {
    return {
      progressFraction: 0,
      progressPercent: 0,
      distanceCoveredKm: 0,
      distanceRemainingKm: Number(safeTotalKm.toFixed(1)),
      totalDistanceKm: Number(safeTotalKm.toFixed(1)),
      etaRemainingMin: Math.max(0, Math.round(totalDurationMin)),
      offRouteDistanceM: 0,
      isOffRoute: false,
      hazardMarkers: [],
      upcomingHazards: [],
      nextUpcomingHazard: null,
    };
  }

  const proj = projectPointOntoPolyline(vehicleLat, vehicleLng, polyline);
  const rawFraction = proj.distanceAlongRouteM / polylineLenM;
  const progressFraction = Math.max(0, Math.min(1, rawFraction));
  const progressPercent = Math.round(progressFraction * 100);

  const distanceCoveredKm = Number((safeTotalKm * progressFraction).toFixed(1));
  const distanceRemainingKm = Number(Math.max(0, safeTotalKm - distanceCoveredKm).toFixed(1));
  const etaRemainingMin = Math.max(0, Math.round(totalDurationMin * (1 - progressFraction)));
  const offRouteDistanceM = Math.round(proj.distanceToRouteM);
  const isOffRoute = offRouteDistanceM > offRouteThresholdM;

  const hazardMarkers: RouteProgressHazardMarker[] = hazardsOnRoute.map((hit) => {
    const frac = Math.max(0, Math.min(1, hit.distanceFromStartM / polylineLenM));
    const deltaM = Math.round(hit.distanceFromStartM - proj.distanceAlongRouteM);
    const passed = deltaM < -40;
    const remainingM = Math.max(0, deltaM);
    const approachWindowM = Math.max(3000, (hit.hazard.warningDistanceM || 300) * 5);
    return {
      id: hit.hazard.id,
      locationName: hit.hazard.locationName,
      category: hit.hazard.category,
      riskLevel: hit.hazard.riskLevel,
      fraction: frac,
      remainingM,
      passed,
      approaching: !passed && remainingM <= approachWindowM,
    };
  });

  const upcomingHazards = hazardMarkers
    .filter((m) => !m.passed)
    .sort((a, b) => a.remainingM - b.remainingM);

  return {
    progressFraction,
    progressPercent,
    distanceCoveredKm,
    distanceRemainingKm,
    totalDistanceKm: Number(safeTotalKm.toFixed(1)),
    etaRemainingMin,
    offRouteDistanceM,
    isOffRoute,
    hazardMarkers,
    upcomingHazards,
    nextUpcomingHazard: upcomingHazards[0] ?? null,
  };
}

export type NearbyAlertGroup = 'curve' | 'crossing' | 'hill' | 'road';

export interface NearbyHazardAlert {
  hazard: HazardRecord;
  group: NearbyAlertGroup;
  distanceM: number;
  onActiveRoute: boolean;
  isImminent: boolean;
}

export function classifyCurveCrossHillGroup(
  category: HazardCategory
): 'curve' | 'crossing' | 'hill' | null {
  switch (category) {
    case 'sharp_curve':
    case 'hairpin_bend':
      return 'curve';
    case 'blind_crossing':
    case 'railway_crossing':
    case 'dangerous_intersection':
    case 'school_zone':
    case 'animal_crossing':
      return 'crossing';
    case 'steep_hill':
    case 'landslide_prone':
    case 'fog_prone':
      return 'hill';
    default:
      return null;
  }
}

/**
 * Returns verified, non-expired upcoming alerts strictly along the active trip plan
 * (curves, crossings, hills/ghats, and route hazards ahead of the vehicle's current position).
 * Falls back to nearby local hazards only when no trip route has been planned yet.
 */
export function computeNearbyCurveCrossHillAlerts(params: {
  vehicleLat: number;
  vehicleLng: number;
  hazards: HazardRecord[];
  upcomingRouteHazards?: RouteHazardHit[];
  routePolyline?: [number, number][];
  hasActiveRoute?: boolean;
  nowIso?: string;
}): NearbyHazardAlert[] {
  const {
    vehicleLat,
    vehicleLng,
    hazards,
    upcomingRouteHazards = [],
    routePolyline = [],
    hasActiveRoute = false,
    nowIso = new Date().toISOString(),
  } = params;

  const nowMs = Date.parse(nowIso);

  if (hasActiveRoute) {
    const vehicleAlongM =
      routePolyline.length >= 2
        ? projectPointOntoPolyline(vehicleLat, vehicleLng, routePolyline).distanceAlongRouteM
        : 0;

    const results: NearbyHazardAlert[] = [];
    for (const hit of upcomingRouteHazards) {
      const h = hit.hazard;
      if (!h.active) continue;
      if (h.verificationStatus !== 'verified') continue;
      if (h.expiryDate && Date.parse(h.expiryDate) < nowMs) continue;

      const deltaAheadM =
        hit.remainingAheadM !== undefined
          ? hit.remainingAheadM
          : hit.distanceFromStartM - vehicleAlongM;

      // Ignore hazards already passed behind the vehicle
      if (deltaAheadM < -40) continue;

      const distanceM = Math.max(0, Math.round(deltaAheadM));
      const group = classifyCurveCrossHillGroup(h.category);
      if (!group) continue;

      results.push({
        hazard: h,
        group,
        distanceM,
        onActiveRoute: true,
        isImminent: distanceM <= Math.max(1500, (h.warningDistanceM || 300) * 3),
      });
    }

    return results.sort((a, b) => a.distanceM - b.distanceM);
  }

  // No route planned yet: show verified local curves, crossings, and hills within 50 km
  const localAlerts: NearbyHazardAlert[] = [];
  for (const hazard of hazards) {
    if (!hazard.active) continue;
    if (hazard.verificationStatus !== 'verified') continue;
    if (hazard.expiryDate && Date.parse(hazard.expiryDate) < nowMs) continue;

    const group = classifyCurveCrossHillGroup(hazard.category);
    if (!group) continue;

    const distanceM = Math.round(
      haversineDistanceM(vehicleLat, vehicleLng, hazard.latitude, hazard.longitude)
    );
    if (distanceM > 50_000) continue;

    localAlerts.push({
      hazard,
      group,
      distanceM,
      onActiveRoute: false,
      isImminent: distanceM <= Math.max(1500, (hazard.warningDistanceM || 300) * 3),
    });
  }

  return localAlerts.sort((a, b) => a.distanceM - b.distanceM).slice(0, 6);
}

/**
 * Filters the full hazards list down to hazards specifically along the active route corridor.
 */
export function filterHazardsForRoute(params: {
  hazards: HazardRecord[];
  routeHazards: RouteHazardHit[];
  routePolyline: [number, number][];
  corridorToleranceM?: number;
}): HazardRecord[] {
  const { hazards, routeHazards, routePolyline, corridorToleranceM = 2000 } = params;
  const matchedIds = new Set(routeHazards.map((h) => h.hazard.id));

  return hazards.filter((h) => {
    if (matchedIds.has(h.id)) return true;
    if (h.verificationStatus !== 'verified' && routePolyline.length >= 2) {
      const proj = projectPointOntoPolyline(h.latitude, h.longitude, routePolyline);
      return proj.distanceToRouteM <= corridorToleranceM;
    }
    return false;
  });
}
