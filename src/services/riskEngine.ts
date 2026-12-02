import type { HazardCategory, RiskBreakdown, RouteHazardHit } from '../types';

export interface RouteScoreInputs {
  distanceKm: number;
  hazardsOnRoute: RouteHazardHit[];
  weatherCondition?: 'Clear' | 'Rain' | 'Fog' | 'Storm';
  roadType?: string;
}

const GEOMETRY_CATEGORIES = new Set<HazardCategory>([
  'sharp_curve',
  'hairpin_bend',
  'steep_hill',
  'narrow_bridge',
  'blind_crossing',
]);

const WEATHER_SENSITIVE_CATEGORIES = new Set<HazardCategory>([
  'fog_prone',
  'landslide_prone',
  'waterlogging',
]);

export const ROUTE_RISK_DISCLAIMER =
  'Risk scores are estimates derived from available verified hazard records, route geometry, and selected conditions. They do not guarantee road safety.';

/**
 * Evaluates a route across 5 explicit risk dimensions and normalizes the final score to 0–100.
 * Higher score indicates higher estimated risk.
 */
export function calculateRouteRisk(inputs: RouteScoreInputs): RiskBreakdown {
  const distanceKm = Math.max(1, inputs.distanceKm);
  const hits = inputs.hazardsOnRoute;

  let blackspotPoints = 0;
  let generalHazardPoints = 0;
  let geometryPoints = 0;
  let weatherSensitivePoints = 0;
  let constructionPoints = 0;

  for (const hit of hits) {
    const h = hit.hazard;
    const severityMultiplier =
      h.riskLevel === 'CRITICAL'
        ? 1.6
        : h.riskLevel === 'HIGH'
        ? 1.25
        : h.riskLevel === 'MEDIUM'
        ? 0.9
        : 0.55;

    if (h.category === 'accident_blackspot' || h.category === 'dangerous_intersection') {
      blackspotPoints += 11 * severityMultiplier;
    } else if (h.category === 'road_construction') {
      constructionPoints += 8 * severityMultiplier;
    } else if (GEOMETRY_CATEGORIES.has(h.category)) {
      geometryPoints += 9 * severityMultiplier;
    } else if (WEATHER_SENSITIVE_CATEGORIES.has(h.category)) {
      weatherSensitivePoints += 9 * severityMultiplier;
    } else {
      generalHazardPoints += 7 * severityMultiplier;
    }
  }

  // Normalize density per 100 km so shorter urban hops and longer intercity highways remain comparable
  const densityFactor = Math.min(2.2, Math.max(0.65, 100 / Math.max(25, distanceKm)));

  const accidentRiskWeight = Math.min(30, Math.round(blackspotPoints * densityFactor * 0.65));
  const hazardDensityWeight = Math.min(
    25,
    Math.round((hits.length * 2.5 + generalHazardPoints * 0.5) * densityFactor)
  );
  const roadGeometryWeight = Math.min(20, Math.round(geometryPoints * densityFactor * 0.65));

  const weatherMultiplier =
    inputs.weatherCondition === 'Storm'
      ? 1.6
      : inputs.weatherCondition === 'Fog'
      ? 1.45
      : inputs.weatherCondition === 'Rain'
      ? 1.25
      : 0.7;

  const baseWeatherScore =
    weatherSensitivePoints * densityFactor * 0.65 +
    (inputs.weatherCondition === 'Clear' || !inputs.weatherCondition ? 2 : 8);
  const weatherRiskWeight = Math.min(15, Math.round(baseWeatherScore * weatherMultiplier));

  const constructionRiskWeight = Math.min(10, Math.round(constructionPoints * densityFactor * 0.75));

  const totalScore = Math.max(
    4,
    Math.min(
      100,
      accidentRiskWeight +
        hazardDensityWeight +
        roadGeometryWeight +
        weatherRiskWeight +
        constructionRiskWeight
    )
  );

  let riskCategory: RiskBreakdown['riskCategory'] = 'Low';
  if (totalScore >= 70) riskCategory = 'High';
  else if (totalScore >= 48) riskCategory = 'Medium';
  else if (totalScore >= 28) riskCategory = 'Medium-Low';

  const dataConfidence: RiskBreakdown['dataConfidence'] =
    hits.length >= 4 ? 'High' : hits.length >= 1 ? 'Moderate' : 'Limited';

  return {
    accidentRiskWeight,
    hazardDensityWeight,
    roadGeometryWeight,
    weatherRiskWeight,
    constructionRiskWeight,
    totalScore,
    riskCategory,
    dataConfidence,
    disclaimer: ROUTE_RISK_DISCLAIMER,
  };
}
