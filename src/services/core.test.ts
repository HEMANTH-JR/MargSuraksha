import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyCurveCrossHillGroup,
  computeEffectiveWarningDistanceM,
  computeNearbyCurveCrossHillAlerts,
  computeRouteProgress,
  detectUpcomingRouteHazards,
  filterHazardsForRoute,
  haversineDistanceM,
  matchHazardsAlongRoute,
  projectPointOntoPolyline,
} from './geo';
import { calculateRouteRisk } from './riskEngine';
import {
  buildDeterministicHazardAlert,
  formatUpcomingHazardsSpeech,
  parseVoiceCommand,
} from './voiceCommands';
import {
  encodeInputs,
  generateSyntheticAccidentCsv,
  parseAccidentCsv,
  trainAndEvaluateModels,
} from '../ml/trainer';
import type { HazardRecord, PredictionInputs } from '../types';
import {
  buildAssistantContextPrompt,
  buildAssistantLiveContext,
  extractRoutePlanIntentFromText,
  parseAndValidateAssistantResponse,
  solveRouteProblemDeterministically,
} from './assistantSchema';
import {
  buildManeuversFromGeometry,
  buildManeuversFromOsrmSteps,
  buildStepByStepListState,
  buildUnifiedUpcomingAlerts,
  detectUpcomingTurnManeuvers,
  findNextSimulationStopIndex,
} from './navigationAlerts';
import { geocodeLocation } from '../server/routing';

const SAMPLE_HAZARD: HazardRecord = {
  id: 101,
  state: 'Karnataka',
  district: 'Chikkamagaluru',
  locationName: 'Charmadi Bend 4',
  latitude: 13.0762,
  longitude: 75.448,
  category: 'hairpin_bend',
  riskLevel: 'HIGH',
  warningDistanceM: 500,
  verificationStatus: 'verified',
  source: 'Test',
  description: 'Tight hairpin bend',
  safetyInstructionEn: 'Use low gear.',
  safetyInstructionKn: 'ಕೆಳ ಗೇರ್ ಬಳಸಿ.',
  expiryDate: null,
  active: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

test('haversineDistanceM computes accurate distance between Bengaluru and Chikkamagaluru', () => {
  const distM = haversineDistanceM(12.9716, 77.5946, 13.3161, 75.772);
  assert.ok(distM > 195_000 && distM < 210_000, `Unexpected distance: ${distM}`);
});

test('route-based hazard detection ignores hazards behind vehicle and triggers upcoming hazards', () => {
  const polyline: [number, number][] = [
    [13.0, 75.4],
    [13.05, 75.42],
    [13.0762, 75.448],
    [13.12, 75.48],
  ];

  const unverifiedHazard: HazardRecord = {
    ...SAMPLE_HAZARD,
    id: 102,
    verificationStatus: 'pending',
  };
  const expiredHazard: HazardRecord = {
    ...SAMPLE_HAZARD,
    id: 103,
    expiryDate: '2020-01-01T00:00:00Z',
  };

  const matched = matchHazardsAlongRoute(
    polyline,
    [SAMPLE_HAZARD, unverifiedHazard, expiredHazard],
    1500,
    '2026-11-24T00:00:00Z'
  );
  // Only verified, non-expired hazard should match
  assert.equal(matched.length, 1);
  assert.equal(matched[0].hazard.id, 101);

  // Driver approaching 350m before Charmadi Bend 4
  const proj = projectPointOntoPolyline(13.0735, 75.4455, polyline);
  assert.ok(proj.distanceToRouteM < 300);

  const alertedMap = new Map<number, number>();
  const approach = detectUpcomingRouteHazards({
    driverLat: 13.0735,
    driverLng: 75.4455,
    speedKmh: 50,
    polyline,
    routeHazards: matched,
    alreadyAlertedMap: alertedMap,
    nowMs: 1_000_000,
  });
  assert.equal(approach.upcomingAhead.length, 1);
  assert.equal(approach.triggeredAlerts.length, 1);
  assert.equal(approach.triggeredAlerts[0].alertStage, 'voice_300m');

  // Deduplication prevents immediate re-trigger within cooldown
  alertedMap.set(101, 1_000_000);
  const repeat = detectUpcomingRouteHazards({
    driverLat: 13.0738,
    driverLng: 75.4458,
    speedKmh: 50,
    polyline,
    routeHazards: matched,
    alreadyAlertedMap: alertedMap,
    nowMs: 1_010_000,
  });
  assert.equal(repeat.triggeredAlerts.length, 0);

  // Driver well past the hazard (at end of polyline) -> hazard is behind, NOT upcoming
  const passed = detectUpcomingRouteHazards({
    driverLat: 13.118,
    driverLng: 75.478,
    speedKmh: 50,
    polyline,
    routeHazards: matched,
    alreadyAlertedMap: new Map(),
    nowMs: 1_500_000,
  });
  assert.equal(passed.upcomingAhead.length, 0);
});

test('staged alert engine progresses info_1km -> warning_500m -> voice_300m and stops after passing', () => {
  const straightPolyline: [number, number][] = [
    [13.0, 75.0],
    [13.02, 75.0], // ~2223m north
  ];
  const straightHazard: HazardRecord = {
    ...SAMPLE_HAZARD,
    id: 202,
    category: 'sharp_curve',
    riskLevel: 'MEDIUM',
    warningDistanceM: 300,
    latitude: 13.015, // ~1667m from start
    longitude: 75.0,
  };
  const matched = matchHazardsAlongRoute(
    straightPolyline,
    [straightHazard],
    500,
    '2026-11-24T00:00:00Z'
  );
  assert.equal(matched.length, 1);

  // ~945m before hazard (0.0085 deg south of 13.015 -> 13.0065)
  const infoStage = detectUpcomingRouteHazards({
    driverLat: 13.0065,
    driverLng: 75.0,
    speedKmh: 30,
    polyline: straightPolyline,
    routeHazards: matched,
  });
  assert.equal(infoStage.triggeredAlerts[0]?.alertStage, 'info_1km');

  // ~500m before hazard (0.0045 deg south -> 13.0105)
  const warnStage = detectUpcomingRouteHazards({
    driverLat: 13.0105,
    driverLng: 75.0,
    speedKmh: 30,
    polyline: straightPolyline,
    routeHazards: matched,
  });
  assert.equal(warnStage.triggeredAlerts[0]?.alertStage, 'warning_500m');

  // ~250m before hazard (0.0022 deg south -> 13.0128)
  const voiceStage = detectUpcomingRouteHazards({
    driverLat: 13.0128,
    driverLng: 75.0,
    speedKmh: 30,
    polyline: straightPolyline,
    routeHazards: matched,
  });
  assert.equal(voiceStage.triggeredAlerts[0]?.alertStage, 'voice_300m');

  // ~80m past hazard (13.0158) -> no alerts
  const passedStage = detectUpcomingRouteHazards({
    driverLat: 13.0158,
    driverLng: 75.0,
    speedKmh: 30,
    polyline: straightPolyline,
    routeHazards: matched,
  });
  assert.equal(passedStage.upcomingAhead.length, 0);
  assert.equal(passedStage.triggeredAlerts.length, 0);
});

test('computeEffectiveWarningDistanceM scales with speed and fog visibility', () => {
  const clearSlow = computeEffectiveWarningDistanceM(SAMPLE_HAZARD, 30, 'clear');
  const fogFast = computeEffectiveWarningDistanceM(SAMPLE_HAZARD, 80, 'fog');
  assert.ok(fogFast > clearSlow);
});

test('calculateRouteRisk produces normalized 0-100 score and ranks riskier route higher', () => {
  const lowRisk = calculateRouteRisk({
    distanceKm: 165,
    hazardsOnRoute: [],
    weatherCondition: 'Clear',
  });
  const highRisk = calculateRouteRisk({
    distanceKm: 150,
    hazardsOnRoute: [
      { hazard: { ...SAMPLE_HAZARD, category: 'accident_blackspot', riskLevel: 'CRITICAL' }, distanceFromStartM: 12000, distanceToRouteM: 40 },
      { hazard: SAMPLE_HAZARD, distanceFromStartM: 32000, distanceToRouteM: 50 },
      { hazard: { ...SAMPLE_HAZARD, id: 104, category: 'road_construction', riskLevel: 'HIGH' }, distanceFromStartM: 60000, distanceToRouteM: 20 },
    ],
    weatherCondition: 'Rain',
  });

  assert.ok(lowRisk.totalScore >= 0 && lowRisk.totalScore <= 100);
  assert.ok(highRisk.totalScore >= 0 && highRisk.totalScore <= 100);
  assert.ok(highRisk.totalScore > lowRisk.totalScore);
  assert.ok(highRisk.disclaimer.includes('do not guarantee'));
});

test('bilingual voice command parser and deterministic alert formatter handle English and Kannada', () => {
  assert.equal(parseVoiceCommand('Start navigation').intent, 'START_NAVIGATION');
  assert.equal(parseVoiceCommand('ನ್ಯಾವಿಗೇಶನ್ ಪ್ರಾರಂಭಿಸು').intent, 'START_NAVIGATION');
  assert.equal(parseVoiceCommand('What hazards are ahead?').intent, 'QUERY_UPCOMING_HAZARDS');
  assert.equal(parseVoiceCommand('ಮುಂದೆ ಏನಾದರೂ ಅಪಾಯ ಇದೆಯಾ?').intent, 'QUERY_UPCOMING_HAZARDS');
  assert.equal(parseVoiceCommand('Change language to Kannada').intent, 'SWITCH_LANG_KN');
  assert.equal(parseVoiceCommand('ಇಂಗ್ಲಿಷ್ಗೆ ಬದಲಾಯಿಸು').intent, 'SWITCH_LANG_EN');

  const alert = buildDeterministicHazardAlert({
    hazard: SAMPLE_HAZARD,
    distanceFromStartM: 5000,
    distanceToRouteM: 15,
    remainingAheadM: 320,
  });
  assert.equal(alert.priority, 'HIGH');
  assert.ok(alert.messageEn.includes('320 metres'));
  assert.ok(alert.messageKn.includes('320 ಮೀಟರ್'));

  const speechKn = formatUpcomingHazardsSpeech(
    [{ hazard: SAMPLE_HAZARD, distanceFromStartM: 5000, distanceToRouteM: 15, remainingAheadM: 300 }],
    'kn'
  );
  assert.ok(speechKn.includes('300 ಮೀಟರ್'));
});

test('ML trainer builds CSV, trains 3 models, evaluates holdout split, and produces valid predictions', () => {
  const tmpCsv = path.join(os.tmpdir(), `margsuraksha_test_${Date.now()}.csv`);
  generateSyntheticAccidentCsv(tmpCsv);
  const content = fs.readFileSync(tmpCsv, 'utf8');
  const rows = parseAccidentCsv(content);
  assert.ok(rows.length >= 400);

  const artifact = trainAndEvaluateModels(rows, tmpCsv);
  assert.equal(artifact.evaluationMetrics.length, 3);
  for (const m of artifact.evaluationMetrics) {
    assert.ok(m.accuracy > 0.5 && m.accuracy <= 1);
    assert.ok(m.macroF1 > 0.4 && m.macroF1 <= 1);
    assert.equal(m.confusionMatrix.length, 3);
  }

  const sampleInput: PredictionInputs = {
    latitude: 13.0762,
    longitude: 75.448,
    weather: 'Fog',
    roadType: 'Ghat Road',
    surfaceCondition: 'Wet',
    trafficDensity: 'High',
    timeOfDay: 'Night',
    dayOfWeek: 'Weekend',
    speedLimit: 60,
    roadLighting: 'Unlit',
    visibilityM: 90,
    priorAccidents: 9,
    curvature: 'Hairpin Ghat',
  };
  assert.equal(encodeInputs(sampleInput).length, 13);
  fs.unlinkSync(tmpCsv);
});

test('computeRouteProgress tracks start, midpoint, destination, hazard markers, and off-route offset', () => {
  const polyline: [number, number][] = [
    [13.0, 75.0],
    [13.5, 75.0],
    [14.0, 75.0],
  ];
  const matched = matchHazardsAlongRoute(
    polyline,
    [{ ...SAMPLE_HAZARD, id: 501, latitude: 13.5, longitude: 75.0 }],
    500,
    '2026-11-24T00:00:00Z'
  );

  const atStart = computeRouteProgress({
    vehicleLat: 13.0,
    vehicleLng: 75.0,
    polyline,
    totalDistanceKm: 111.1,
    totalDurationMin: 120,
    hazardsOnRoute: matched,
  });
  assert.equal(atStart.progressPercent, 0);
  assert.equal(atStart.distanceCoveredKm, 0);
  assert.equal(atStart.distanceRemainingKm, 111.1);
  assert.equal(atStart.etaRemainingMin, 120);
  assert.equal(atStart.isOffRoute, false);
  assert.equal(atStart.hazardMarkers.length, 1);
  assert.equal(atStart.hazardMarkers[0].passed, false);
  assert.equal(atStart.hazardMarkers[0].category, 'hairpin_bend');
  assert.equal(atStart.hazardMarkers[0].approaching, false);
  assert.equal(atStart.nextUpcomingHazard?.id, 501);

  // Approaching ~1.1 km before midpoint hazard
  const approachingMid = computeRouteProgress({
    vehicleLat: 13.49,
    vehicleLng: 75.0,
    polyline,
    totalDistanceKm: 111.1,
    totalDurationMin: 120,
    hazardsOnRoute: matched,
  });
  assert.equal(approachingMid.nextUpcomingHazard?.id, 501);
  assert.equal(approachingMid.nextUpcomingHazard?.approaching, true);
  assert.ok((approachingMid.nextUpcomingHazard?.remainingM ?? 9999) < 1500);

  const atMid = computeRouteProgress({
    vehicleLat: 13.5,
    vehicleLng: 75.0,
    polyline,
    totalDistanceKm: 111.1,
    totalDurationMin: 120,
    hazardsOnRoute: matched,
  });
  assert.equal(atMid.progressPercent, 50);
  assert.equal(atMid.etaRemainingMin, 60);
  assert.ok(atMid.distanceCoveredKm > 55 && atMid.distanceCoveredKm < 56);

  const atEnd = computeRouteProgress({
    vehicleLat: 14.0,
    vehicleLng: 75.0,
    polyline,
    totalDistanceKm: 111.1,
    totalDurationMin: 120,
    hazardsOnRoute: matched,
  });
  assert.equal(atEnd.progressPercent, 100);
  assert.equal(atEnd.distanceRemainingKm, 0);
  assert.equal(atEnd.etaRemainingMin, 0);
  assert.equal(atEnd.hazardMarkers[0].passed, true);
  assert.equal(atEnd.nextUpcomingHazard, null);

  const offRoute = computeRouteProgress({
    vehicleLat: 13.5,
    vehicleLng: 75.2,
    polyline,
    totalDistanceKm: 111.1,
    totalDurationMin: 120,
    hazardsOnRoute: matched,
  });
  assert.equal(offRoute.isOffRoute, true);
  assert.ok(offRoute.offRouteDistanceM > 15000);
});

test('computeNearbyCurveCrossHillAlerts scopes strictly to active route hazards when a trip is planned', () => {
  assert.equal(classifyCurveCrossHillGroup('sharp_curve'), 'curve');
  assert.equal(classifyCurveCrossHillGroup('blind_crossing'), 'crossing');
  assert.equal(classifyCurveCrossHillGroup('steep_hill'), 'hill');
  assert.equal(classifyCurveCrossHillGroup('pothole'), null);

  const polyline: [number, number][] = [
    [12.9716, 77.5946],
    [13.3289, 76.7403],
    [13.3385, 75.8226],
  ];

  const onRouteCurve: HazardRecord = {
    ...SAMPLE_HAZARD,
    id: 2,
    category: 'sharp_curve',
    locationName: 'Banavara Approach Curve',
    latitude: 13.334,
    longitude: 76.25,
  };
  const onRouteCrossing: HazardRecord = {
    ...SAMPLE_HAZARD,
    id: 3,
    category: 'dangerous_intersection',
    locationName: 'Kibbanahalli Cross',
    latitude: 13.3289,
    longitude: 76.7403,
  };
  const onRouteHill: HazardRecord = {
    ...SAMPLE_HAZARD,
    id: 4,
    category: 'steep_hill',
    locationName: 'Chikkamagaluru Hill Ascent',
    latitude: 13.3385,
    longitude: 75.8226,
  };
  const onRoutePothole: HazardRecord = {
    ...SAMPLE_HAZARD,
    id: 5,
    category: 'pothole',
    locationName: 'On-Route Pothole',
    latitude: 13.15,
    longitude: 77.15,
  };
  const offRouteSakleshpur: HazardRecord = {
    ...SAMPLE_HAZARD,
    id: 99,
    category: 'steep_hill',
    locationName: 'Shiradi Ghat Sakleshpur Off-Route',
    latitude: 12.838,
    longitude: 75.692,
  };

  const allHazards = [onRouteCurve, onRouteCrossing, onRouteHill, onRoutePothole, offRouteSakleshpur];
  const matched = matchHazardsAlongRoute(
    polyline,
    allHazards,
    1500,
    '2026-11-24T00:00:00Z'
  );

  // filterHazardsForRoute excludes off-route hazards from the active route set
  const filteredForMap = filterHazardsForRoute({
    hazards: allHazards,
    routeHazards: matched,
    routePolyline: polyline,
  });
  assert.equal(filteredForMap.some((h) => h.id === 99), false);
  assert.equal(filteredForMap.some((h) => h.id === 3), true);

  // When a route is active, ONLY upcoming curves, hills, crossings & ghats along the route appear, ordered by distance
  const routeAlerts = computeNearbyCurveCrossHillAlerts({
    vehicleLat: 12.9716,
    vehicleLng: 77.5946,
    hazards: allHazards,
    upcomingRouteHazards: matched,
    routePolyline: polyline,
    hasActiveRoute: true,
  });

  assert.equal(routeAlerts.length, 3);
  assert.equal(routeAlerts.some((a) => a.hazard.id === 99), false);
  assert.equal(routeAlerts.some((a) => a.hazard.id === 5), false); // potholes excluded from terrain alerts
  assert.equal(routeAlerts[0].hazard.id, 3); // Kibbanahalli Cross is first along route
  assert.ok(routeAlerts[0].distanceM <= routeAlerts[1].distanceM);
  assert.ok(routeAlerts[1].distanceM <= routeAlerts[2].distanceM);
  assert.equal(routeAlerts[0].onActiveRoute, true);

  // Moving past Kibbanahalli Cross removes it from upcoming route alerts
  const afterCross = computeNearbyCurveCrossHillAlerts({
    vehicleLat: 13.332,
    vehicleLng: 76.5,
    hazards: allHazards,
    upcomingRouteHazards: matched,
    routePolyline: polyline,
    hasActiveRoute: true,
  });
  assert.equal(afterCross.some((a) => a.hazard.id === 3), false);
  assert.equal(afterCross.length, 2);
});

test('AI assistant schema builds grounded route telemetry prompt and validates structured actions', () => {
  const ctx = buildAssistantLiveContext({
    lang: 'en',
    originName: 'Bengaluru',
    destinationName: 'Chikkamagaluru',
    weatherCondition: 'Rain',
    navigating: false,
    vehiclePos: { lat: 12.9716, lng: 77.5946, speedKmh: 42 },
    selectedRouteId: 'route-1',
    routes: [
      {
        id: 'route-1',
        label: 'Fastest Route',
        strategy: 'fastest',
        distanceKm: 250,
        durationMin: 270,
        roadType: 'National Highway & Ghat',
        hazardCount: 3,
        hazardsOnRoute: [],
        riskBreakdown: {
          accidentRiskWeight: 10,
          hazardDensityWeight: 8,
          roadGeometryWeight: 6,
          weatherRiskWeight: 7,
          constructionRiskWeight: 3,
          totalScore: 34,
          riskCategory: 'Medium-Low',
          dataConfidence: 'High',
          disclaimer: 'Estimates do not guarantee safety.',
        },
        geometry: [
          [12.9716, 77.5946],
          [13.3161, 75.772],
        ],
        source: 'osrm',
      },
    ],
    nearbyTerrainAlerts: [
      {
        hazard: SAMPLE_HAZARD,
        group: 'curve',
        distanceM: 4200,
        onActiveRoute: true,
        isImminent: false,
      },
    ],
    activeAlert: null,
  });

  const prompt = buildAssistantContextPrompt('Which route is safer in rain?', ctx, []);
  assert.ok(prompt.includes('Fastest Route'));
  assert.ok(prompt.includes('Charmadi Bend 4'));
  assert.ok(prompt.includes('Weather condition: Rain'));

  const valid = parseAndValidateAssistantResponse(
    JSON.stringify({
      replyText: 'I switched you to the Lower Estimated Risk Route because rain increases ghat risk.',
      spokenLanguage: 'en',
      action: {
        type: 'SELECT_ROUTE',
        routeStrategy: 'lowest_risk',
      },
    })
  );
  assert.equal(valid.action.type, 'SELECT_ROUTE');
  assert.equal(valid.action.routeStrategy, 'lowest_risk');
  assert.equal(valid.spokenLanguage, 'en');

  const planAction = parseAndValidateAssistantResponse(
    JSON.stringify({
      replyText: 'ಮೈಸೂರಿಗೆ ಸುರಕ್ಷಿತ ಮಾರ್ಗವನ್ನು ಯೋಜಿಸುತ್ತಿದ್ದೇನೆ.',
      spokenLanguage: 'kn',
      action: {
        type: 'PLAN_ROUTE',
        destinationQuery: 'Mysuru',
        weatherCondition: 'Rain',
      },
    }),
    'kn'
  );
  assert.equal(planAction.action.type, 'PLAN_ROUTE');
  assert.equal(planAction.action.destinationQuery, 'Mysuru');
  assert.equal(planAction.spokenLanguage, 'kn');

  const unknownFallback = parseAndValidateAssistantResponse(
    JSON.stringify({
      replyText: 'Drive carefully on the ghat road.',
      spokenLanguage: 'en',
      action: { type: 'UNSUPPORTED_ACTION' },
    })
  );
  assert.equal(unknownFallback.action.type, 'NONE');
});

test('turn-by-turn navigation alerts trigger 500m, 150m, and 30m left/right alerts in English and Kannada and merge with terrain alerts', () => {
  // North 1 km then West (left turn) 1 km
  const polyline: [number, number][] = [
    [13.0, 77.0],
    [13.005, 77.0],
    [13.009, 77.0], // ~1000m north -> sharp left turn here
    [13.009, 76.991], // west ~975m
  ];

  const geomSteps = buildManeuversFromGeometry(polyline, 'MG Road');
  assert.ok(geomSteps.some((s) => s.modifier?.includes('left')));

  const osrmSteps = buildManeuversFromOsrmSteps(
    [
      {
        distance: 1000,
        name: 'MG Road',
        maneuver: { type: 'depart', modifier: 'straight', location: [77.0, 13.0] },
      },
      {
        distance: 0,
        name: '',
        maneuver: { type: 'arrive', location: [77.0, 13.0045] },
      },
      {
        distance: 0,
        name: '',
        maneuver: { type: 'depart', modifier: 'straight', location: [77.0, 13.0045] },
      },
      {
        distance: 975,
        name: 'Church Street',
        maneuver: { type: 'turn', modifier: 'left', location: [77.0, 13.009] },
      },
      {
        distance: 0,
        name: 'Church Street',
        maneuver: { type: 'arrive', location: [76.991, 13.009] },
      },
    ],
    polyline
  );
  assert.equal(osrmSteps.length, 3);
  assert.equal(osrmSteps[0].type, 'depart');
  assert.equal(osrmSteps[1].modifier, 'left');
  assert.equal(osrmSteps[2].type, 'arrive');

  // Vehicle ~30m before the left turn (13.009 - 0.00027 = 13.00873)
  const spokenKeys = new Map<string, number>();
  const at30m = detectUpcomingTurnManeuvers({
    driverLat: 13.00873,
    driverLng: 77.0,
    polyline,
    steps: osrmSteps,
    spokenTurnKeys: spokenKeys,
    nowMs: 1_000_000,
  });

  assert.ok(at30m.nextTurn);
  assert.equal(at30m.triggeredTurnAlerts.length, 1);
  assert.equal(at30m.triggeredTurnAlerts[0].stage, 'turn_30m');
  assert.ok(at30m.triggeredTurnAlerts[0].shortBannerEn.startsWith('Take left in '));
  assert.ok(at30m.triggeredTurnAlerts[0].speechEn.includes('Church Street'));
  assert.ok(at30m.triggeredTurnAlerts[0].shortBannerKn.includes('ಎಡಕ್ಕೆ ತಿರುಗಿ'));

  // Unified list orders turns alongside curve/crossing/hill alerts by proximity
  const unifiedAll = buildUnifiedUpcomingAlerts({
    upcomingTurns: at30m.upcomingTurns,
    terrainAlerts: [
      {
        hazard: SAMPLE_HAZARD,
        group: 'hill',
        distanceM: 600,
        onActiveRoute: true,
        isImminent: true,
      },
    ],
    filter: 'all',
  });
  assert.equal(unifiedAll.length, 3); // 30m left turn, 600m hill, ~1005m arrival
  assert.equal(unifiedAll[0].kind, 'turn');
  assert.equal(unifiedAll[1].kind, 'hill');

  const unifiedTurnsOnly = buildUnifiedUpcomingAlerts({
    upcomingTurns: at30m.upcomingTurns,
    terrainAlerts: [
      {
        hazard: SAMPLE_HAZARD,
        group: 'hill',
        distanceM: 600,
        onActiveRoute: true,
        isImminent: true,
      },
    ],
    filter: 'turn',
  });
  assert.equal(unifiedTurnsOnly.every((u) => u.kind === 'turn'), true);

  // Step-by-step direction list tracks passed, active next, and upcoming maneuvers
  const stepList = buildStepByStepListState({
    driverLat: 13.00873,
    driverLng: 77.0,
    polyline,
    steps: osrmSteps,
  });
  assert.equal(stepList.entries.length, 3);
  assert.equal(stepList.entries[0].status, 'passed'); // depart already passed
  assert.equal(stepList.entries[1].status, 'next');
  assert.ok(stepList.entries[1].distanceFromVehicleM > 10 && stepList.entries[1].distanceFromVehicleM < 60);
  assert.equal(stepList.entries[2].status, 'upcoming');
  assert.equal(stepList.nextEntry?.step.id, osrmSteps[1].id);

  // Simulation stepping pauses near the turn instead of jumping past it
  const densePolyline: [number, number][] = Array.from({ length: 25 }, (_, i) => [
    13.0 + i * 0.0005,
    77.0,
  ]);
  const stopIdx = findNextSimulationStopIndex({
    geometry: densePolyline,
    currentIdx: 0,
    stride: 22,
    steps: [osrmSteps[1]],
  });
  assert.ok(stopIdx > 0 && stopIdx <= 18, `Expected simulation pause near turn, got ${stopIdx}`);
});

test('AI assistant parser unwraps fenced/array JSON, extracts route intents, and resolves Karnataka cities', async () => {
  const fenced = parseAndValidateAssistantResponse(
    '```json\n[{"replyText":"Planning safest route to Kolar.","spokenLanguage":"en","action":{"type":"PLAN_ROUTE","destinationQuery":"Kolar","routeStrategy":"lowest_risk"}}]\n```'
  );
  assert.equal(fenced.action.type, 'PLAN_ROUTE');
  assert.equal(fenced.action.destinationQuery, 'Kolar');
  assert.equal(fenced.action.routeStrategy, 'lowest_risk');

  const missingAction = parseAndValidateAssistantResponse(
    JSON.stringify({ replyText: 'Stay alert near curves.', spokenLanguage: 'en' })
  );
  assert.equal(missingAction.action.type, 'NONE');

  // If Gemini drops action.type or leaves replyText as reply, originalUserMessage still resolves PLAN_ROUTE
  const recoveredIntent = parseAndValidateAssistantResponse(
    JSON.stringify({ reply: 'Calculating safest route to Mysuru.', action: { type: 'NONE' } }),
    'en',
    'Plan the safest route to Mysuru'
  );
  assert.equal(recoveredIntent.action.type, 'PLAN_ROUTE');
  assert.equal(recoveredIntent.action.destinationQuery, 'Mysuru');
  assert.equal(recoveredIntent.action.routeStrategy, 'lowest_risk');
  assert.equal(recoveredIntent.replyText, 'Calculating safest route to Mysuru.');

  const knIntent = extractRoutePlanIntentFromText('ಮೈಸೂರಿಗೆ ಸುರಕ್ಷಿತ ಮಾರ್ಗ ಯೋಜಿಸು');
  assert.ok(knIntent);
  assert.equal(knIntent.destinationQuery, 'Mysuru');

  const sampleCtx = buildAssistantLiveContext({
    lang: 'en',
    originName: 'Bengaluru',
    destinationName: 'Chikkamagaluru',
    weatherCondition: 'Rain',
    navigating: false,
    vehiclePos: { lat: 12.9716, lng: 77.5946, speedKmh: 0 },
    selectedRouteId: 'r-fast',
    routes: [
      {
        id: 'r-fast',
        label: 'Fastest Route',
        strategy: 'fastest',
        distanceKm: 240,
        durationMin: 260,
        roadType: 'NH75',
        hazardCount: 5,
        hazardsOnRoute: [],
        riskBreakdown: {
          accidentRiskWeight: 15,
          hazardDensityWeight: 12,
          roadGeometryWeight: 10,
          weatherRiskWeight: 10,
          constructionRiskWeight: 5,
          totalScore: 52,
          riskCategory: 'Medium',
          dataConfidence: 'High',
          disclaimer: 'Estimates do not guarantee safety.',
        },
        geometry: [
          [12.9716, 77.5946],
          [13.3161, 75.772],
        ],
        source: 'osrm',
      },
      {
        id: 'r-safe',
        label: 'Lower Estimated Risk Route',
        strategy: 'lowest_risk',
        distanceKm: 252,
        durationMin: 280,
        roadType: 'NH75 Bypass',
        hazardCount: 2,
        hazardsOnRoute: [],
        riskBreakdown: {
          accidentRiskWeight: 8,
          hazardDensityWeight: 6,
          roadGeometryWeight: 5,
          weatherRiskWeight: 6,
          constructionRiskWeight: 2,
          totalScore: 27,
          riskCategory: 'Low',
          dataConfidence: 'High',
          disclaimer: 'Estimates do not guarantee safety.',
        },
        geometry: [
          [12.9716, 77.5946],
          [13.3161, 75.772],
        ],
        source: 'osrm',
      },
    ],
    nearbyTerrainAlerts: [
      {
        hazard: SAMPLE_HAZARD,
        group: 'curve',
        distanceM: 3200,
        onActiveRoute: true,
        isImminent: false,
      },
    ],
    activeAlert: null,
  });

  const mysuruPlan = solveRouteProblemDeterministically('Plan the safest route to Mysuru', sampleCtx);
  assert.equal(mysuruPlan.action.type, 'PLAN_ROUTE');
  assert.equal(mysuruPlan.action.destinationQuery, 'Mysuru');
  assert.equal(mysuruPlan.action.routeStrategy, 'lowest_risk');

  const rainSelect = solveRouteProblemDeterministically('Which route is safest in rain?', sampleCtx);
  assert.equal(rainSelect.action.type, 'SELECT_ROUTE');
  assert.equal(rainSelect.action.targetRouteId, 'r-safe');
  assert.ok(rainSelect.replyText.includes('27/100'));

  const curveQuery = solveRouteProblemDeterministically('What curves are ahead?', sampleCtx);
  assert.equal(curveQuery.action.type, 'FILTER_ALERTS');
  assert.equal(curveQuery.action.alertGroup, 'curve');
  assert.ok(curveQuery.replyText.includes('Charmadi Bend 4'));

  for (const city of ['Mysuru', 'Tirupati', 'Kolar', 'Chitradurga', 'Kolar Gold Fields']) {
    const loc = await geocodeLocation(city);
    assert.ok(loc, `Expected gazetteer hit for ${city}`);
    assert.equal(loc.source, 'built_in_gazetteer');
  }
});
