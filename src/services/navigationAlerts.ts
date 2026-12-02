import type { LanguageCode, RouteHazardHit, RouteManeuverStep } from '../types';
import {
  calculateBearingDeg,
  haversineDistanceM,
  projectPointOntoPolyline,
  type NearbyHazardAlert,
} from './geo';

export interface OsrmStepInput {
  distance: number;
  name?: string;
  maneuver: {
    type: string;
    modifier?: string;
    location: [number, number]; // [lng, lat]
  };
}

export type TurnAlertStage = 'turn_500m' | 'turn_150m' | 'turn_30m';

export interface UpcomingTurnStep {
  step: RouteManeuverStep;
  remainingM: number;
  shortBannerEn: string;
  shortBannerKn: string;
  speechEn: string;
  speechKn: string;
  stage?: TurnAlertStage;
}

function modifierPhraseEn(type: string, modifier?: string): string {
  if (type === 'depart') return 'Head out';
  if (type === 'arrive') return 'Arrive at destination';
  if (type === 'roundabout' || type === 'rotary') {
    return modifier ? `Enter roundabout and exit ${modifier}` : 'Enter roundabout';
  }
  if (type === 'fork') {
    if (modifier?.includes('left')) return 'Keep left at fork';
    if (modifier?.includes('right')) return 'Keep right at fork';
    return 'Continue at fork';
  }
  if (type === 'off ramp' || type === 'ramp') {
    if (modifier?.includes('left')) return 'Take left exit ramp';
    if (modifier?.includes('right')) return 'Take right exit ramp';
    return 'Take exit ramp';
  }
  if (type === 'merge') return 'Merge onto highway';

  switch (modifier) {
    case 'left':
      return 'Take left';
    case 'slight left':
      return 'Keep slight left';
    case 'sharp left':
      return 'Take sharp left';
    case 'right':
      return 'Take right';
    case 'slight right':
      return 'Keep slight right';
    case 'sharp right':
      return 'Take sharp right';
    case 'uturn':
      return 'Make a U-turn';
    case 'straight':
      return type === 'continue' || type === 'new name' ? 'Continue straight' : 'Go straight';
    default:
      return type === 'turn' ? 'Turn ahead' : 'Continue straight';
  }
}

function modifierPhraseKn(type: string, modifier?: string): string {
  if (type === 'depart') return 'ಪ್ರಯಾಣ ಪ್ರಾರಂಭಿಸಿ';
  if (type === 'arrive') return 'ಗಮ್ಯಸ್ಥಾನ ತಲುಪಿ';
  if (type === 'roundabout' || type === 'rotary') return 'ಸುತ್ತುವರಿನಲ್ಲಿ ಮುಂದುವರಿಯಿರಿ';
  if (type === 'fork') {
    if (modifier?.includes('left')) return 'ಕವಲಿನಲ್ಲಿ ಎಡಕ್ಕೆ ಇರಿ';
    if (modifier?.includes('right')) return 'ಕವಲಿನಲ್ಲಿ ಬಲಕ್ಕೆ ಇರಿ';
    return 'ಕವಲಿನಲ್ಲಿ ಮುಂದುವರಿಯಿರಿ';
  }
  if (type === 'off ramp' || type === 'ramp') {
    if (modifier?.includes('left')) return 'ಎಡ ನಿರ್ಗಮನ ರಸ್ತೆ ತೆಗೆದುಕೊಳ್ಳಿ';
    if (modifier?.includes('right')) return 'ಬಲ ನಿರ್ಗಮನ ರಸ್ತೆ ತೆಗೆದುಕೊಳ್ಳಿ';
    return 'ನಿರ್ಗಮನ ರಸ್ತೆ ತೆಗೆದುಕೊಳ್ಳಿ';
  }

  switch (modifier) {
    case 'left':
      return 'ಎಡಕ್ಕೆ ತಿರುಗಿ';
    case 'slight left':
      return 'ಸ್ವಲ್ಪ ಎಡಕ್ಕೆ ತಿರುಗಿ';
    case 'sharp left':
      return 'ತೀಕ್ಷ್ಣವಾಗಿ ಎಡಕ್ಕೆ ತಿರುಗಿ';
    case 'right':
      return 'ಬಲಕ್ಕೆ ತಿರುಗಿ';
    case 'slight right':
      return 'ಸ್ವಲ್ಪ ಬಲಕ್ಕೆ ತಿರುಗಿ';
    case 'sharp right':
      return 'ತೀಕ್ಷ್ಣವಾಗಿ ಬಲಕ್ಕೆ ತಿರುಗಿ';
    case 'uturn':
      return 'ಯು-ಟರ್ನ್ ತೆಗೆದುಕೊಳ್ಳಿ';
    default:
      return 'ನೇರವಾಗಿ ಮುಂದುವರಿಯಿರಿ';
  }
}

export function formatDistanceCompact(meters: number, lang: LanguageCode): string {
  const m = Math.max(0, Math.round(meters));
  if (m < 1000) {
    const rounded = m <= 60 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 10) * 10;
    return lang === 'kn' ? `${rounded} ಮೀ` : `${rounded} m`;
  }
  const km = (m / 1000).toFixed(1);
  return lang === 'kn' ? `${km} ಕಿ.ಮೀ` : `${km} km`;
}

export function formatDistanceSpeech(meters: number, lang: LanguageCode): string {
  const m = Math.max(0, Math.round(meters));
  if (m < 1000) {
    const rounded = m <= 60 ? Math.max(10, Math.round(m / 10) * 10) : Math.round(m / 10) * 10;
    return lang === 'kn' ? `${rounded} ಮೀಟರ್‌ನಲ್ಲಿ` : `in ${rounded} metres`;
  }
  const km = (m / 1000).toFixed(1);
  return lang === 'kn' ? `${km} ಕಿಲೋಮೀಟರ್‌ನಲ್ಲಿ` : `in ${km} kilometres`;
}

/**
 * Converts raw OSRM leg steps into cumulative RouteManeuverSteps along the route.
 */
export function buildManeuversFromOsrmSteps(
  osrmSteps: OsrmStepInput[],
  polyline: [number, number][]
): RouteManeuverStep[] {
  if (!Array.isArray(osrmSteps) || osrmSteps.length === 0) {
    return buildManeuversFromGeometry(polyline);
  }

  let cumulativeM = 0;
  const steps: RouteManeuverStep[] = [];

  for (let i = 0; i < osrmSteps.length; i++) {
    const raw = osrmSteps[i];
    if (!raw || !raw.maneuver || !Array.isArray(raw.maneuver.location) || raw.maneuver.location.length < 2) {
      continue;
    }
    const [lng, lat] = raw.maneuver.location;
    const roadName = raw.name?.trim() || '';
    const type = raw.maneuver.type || 'continue';
    const modifier = raw.maneuver.modifier;

    // Skip intermediate OSRM via-waypoint arrive/depart boundaries so only the true start & destination appear
    const isMidArrive = type === 'arrive' && i < osrmSteps.length - 1;
    const isMidDepart = type === 'depart' && i > 0;
    const isTrivialNewName =
      type === 'new name' && (!modifier || modifier === 'straight') && i > 0 && i < osrmSteps.length - 1;

    if (isMidArrive || isTrivialNewName) {
      cumulativeM += Math.max(0, raw.distance || 0);
      continue;
    }
    if (isMidDepart) {
      // Fold mid-leg depart segment distance into the highway continuation step if road has a name, otherwise skip
      if (!roadName) {
        cumulativeM += Math.max(0, raw.distance || 0);
        continue;
      }
    }

    const effectiveType = isMidDepart ? 'continue' : type;
    const baseEn = modifierPhraseEn(effectiveType, modifier);
    const baseKn = modifierPhraseKn(effectiveType, modifier);
    const roadSuffixEn = roadName && effectiveType !== 'arrive' ? ` onto ${roadName}` : '';
    const roadSuffixKn = roadName && effectiveType !== 'arrive' ? ` (${roadName})` : '';

    const projDistM =
      polyline.length >= 2
        ? Math.round(projectPointOntoPolyline(lat, lng, polyline).distanceAlongRouteM)
        : Math.round(cumulativeM);

    steps.push({
      id: `step-${i}`,
      index: steps.length,
      type: effectiveType,
      modifier,
      roadName: roadName || (effectiveType === 'arrive' ? 'Destination' : 'Route Corridor'),
      location: [lat, lng],
      distanceFromStartM: i === 0 ? 0 : Math.max(Math.round(cumulativeM), projDistM),
      stepDistanceM: Math.round(raw.distance || 0),
      instructionEn: `${baseEn}${roadSuffixEn}`,
      instructionKn: `${baseKn}${roadSuffixKn}`,
    });

    cumulativeM += Math.max(0, raw.distance || 0);
  }

  return steps;
}

/**
 * Derives turn-by-turn maneuvers directly from a polyline geometry when OSRM steps
 * are unavailable (e.g., corridor fallback mode).
 */
export function buildManeuversFromGeometry(
  polyline: [number, number][],
  roadLabel = 'Highway Corridor'
): RouteManeuverStep[] {
  if (polyline.length < 2) return [];

  const steps: RouteManeuverStep[] = [
    {
      id: 'step-0',
      index: 0,
      type: 'depart',
      modifier: 'straight',
      roadName: roadLabel,
      location: polyline[0],
      distanceFromStartM: 0,
      stepDistanceM: 0,
      instructionEn: `Head out on ${roadLabel}`,
      instructionKn: `${roadLabel} ಮೂಲಕ ಪ್ರಯಾಣ ಪ್ರಾರಂಭಿಸಿ`,
    },
  ];

  let cumulativeM = 0;
  let lastTurnAtM = 0;

  for (let i = 1; i < polyline.length - 1; i++) {
    const prev = polyline[i - 1];
    const curr = polyline[i];
    const next = polyline[i + 1];
    const segM = haversineDistanceM(prev[0], prev[1], curr[0], curr[1]);
    cumulativeM += segM;

    const b1 = calculateBearingDeg(prev[0], prev[1], curr[0], curr[1]);
    const b2 = calculateBearingDeg(curr[0], curr[1], next[0], next[1]);
    // Signed turn delta in [-180, 180] (+ = right turn, - = left turn)
    let delta = ((b2 - b1 + 540) % 360) - 180;
    const absDelta = Math.abs(delta);

    if (absDelta >= 22 && cumulativeM - lastTurnAtM >= 400) {
      let modifier: string;
      if (delta > 0) {
        modifier = absDelta >= 100 ? 'sharp right' : absDelta >= 42 ? 'right' : 'slight right';
      } else {
        modifier = absDelta >= 100 ? 'sharp left' : absDelta >= 42 ? 'left' : 'slight left';
      }
      const baseEn = modifierPhraseEn('turn', modifier);
      const baseKn = modifierPhraseKn('turn', modifier);

      steps.push({
        id: `step-${steps.length}`,
        index: steps.length,
        type: 'turn',
        modifier,
        roadName: roadLabel,
        location: curr,
        distanceFromStartM: Math.round(cumulativeM),
        stepDistanceM: Math.round(cumulativeM - lastTurnAtM),
        instructionEn: baseEn,
        instructionKn: baseKn,
      });
      lastTurnAtM = cumulativeM;
    }
  }

  const tailSegM = haversineDistanceM(
    polyline[polyline.length - 2][0],
    polyline[polyline.length - 2][1],
    polyline[polyline.length - 1][0],
    polyline[polyline.length - 1][1]
  );
  cumulativeM += tailSegM;

  steps.push({
    id: `step-${steps.length}`,
    index: steps.length,
    type: 'arrive',
    roadName: 'Destination',
    location: polyline[polyline.length - 1],
    distanceFromStartM: Math.round(cumulativeM),
    stepDistanceM: Math.round(cumulativeM - lastTurnAtM),
    instructionEn: 'Arrive at destination',
    instructionKn: 'ಗಮ್ಯಸ್ಥಾನ ತಲುಪಿ',
  });

  return steps;
}

export function formatTurnStepCopy(step: RouteManeuverStep, remainingM: number): {
  shortBannerEn: string;
  shortBannerKn: string;
  speechEn: string;
  speechKn: string;
} {
  const baseEn = modifierPhraseEn(step.type, step.modifier);
  const baseKn = modifierPhraseKn(step.type, step.modifier);
  const roadEn =
    step.roadName && step.roadName !== 'Route Corridor' && step.type !== 'arrive'
      ? ` onto ${step.roadName}`
      : '';
  const roadKn =
    step.roadName && step.roadName !== 'Route Corridor' && step.type !== 'arrive'
      ? ` (${step.roadName})`
      : '';

  if (step.type === 'arrive' && remainingM <= 45) {
    return {
      shortBannerEn: 'Arriving at destination',
      shortBannerKn: 'ಗಮ್ಯಸ್ಥಾನ ಸಮೀಪಿಸಿದೆ',
      speechEn: 'You are arriving at your destination ahead.',
      speechKn: 'ನೀವು ಮುಂದೆ ಗಮ್ಯಸ್ಥಾನವನ್ನು ತಲುಪುತ್ತಿದ್ದೀರಿ.',
    };
  }

  const distCompactEn = formatDistanceCompact(remainingM, 'en');
  const distCompactKn = formatDistanceCompact(remainingM, 'kn');
  const distSpeechEn = formatDistanceSpeech(remainingM, 'en');
  const distSpeechKn = formatDistanceSpeech(remainingM, 'kn');

  return {
    shortBannerEn: `${baseEn} in ${distCompactEn}`,
    shortBannerKn: `${distCompactKn} ನಲ್ಲಿ ${baseKn}`,
    speechEn: `${baseEn} ${distSpeechEn}${roadEn}.`,
    speechKn: `${distSpeechKn} ${baseKn}${roadKn}.`,
  };
}

/**
 * Computes Google-Maps-style upcoming turn-by-turn steps and staged turn alerts
 * (500 m, 150 m, and 30 m immediate alerts) relative to the vehicle's current GPS position.
 */
export function detectUpcomingTurnManeuvers(params: {
  driverLat: number;
  driverLng: number;
  polyline: [number, number][];
  steps: RouteManeuverStep[];
  spokenTurnKeys?: Map<string, number>;
  nowMs?: number;
  cooldownMs?: number;
}): {
  nextTurn: UpcomingTurnStep | null;
  upcomingTurns: UpcomingTurnStep[];
  triggeredTurnAlerts: UpcomingTurnStep[];
} {
  const {
    driverLat,
    driverLng,
    polyline,
    steps,
    spokenTurnKeys,
    nowMs = Date.now(),
    cooldownMs = 120_000,
  } = params;

  if (polyline.length < 2 || steps.length === 0) {
    return { nextTurn: null, upcomingTurns: [], triggeredTurnAlerts: [] };
  }

  const proj = projectPointOntoPolyline(driverLat, driverLng, polyline);
  const upcomingTurns: UpcomingTurnStep[] = [];
  const triggeredTurnAlerts: UpcomingTurnStep[] = [];

  for (const step of steps) {
    if (!step || typeof step.type !== 'string') continue;
    // Skip initial depart once driver has moved > 30m
    if (step.type === 'depart' && proj.distanceAlongRouteM > 30) continue;

    const deltaM = step.distanceFromStartM - proj.distanceAlongRouteM;
    // Ignore maneuvers already passed behind vehicle (> 20m behind)
    if (deltaM < -20) continue;

    const remainingM = Math.max(0, Math.round(deltaM));
    const isActionableTurn =
      step.type !== 'depart' &&
      !(step.type === 'continue' && (!step.modifier || step.modifier === 'straight'));

    let stage: TurnAlertStage | undefined;
    if (isActionableTurn) {
      if (remainingM <= 65) {
        stage = 'turn_30m';
      } else if (remainingM <= 240) {
        stage = 'turn_150m';
      } else if (remainingM <= 580) {
        stage = 'turn_500m';
      }
    }

    const copy = formatTurnStepCopy(step, remainingM);
    const item: UpcomingTurnStep = {
      step,
      remainingM,
      ...copy,
      stage,
    };
    upcomingTurns.push(item);

    if (stage) {
      const dedupeKey = `${step.id}:${stage}`;
      const lastTs = spokenTurnKeys?.get(dedupeKey);
      if (!lastTs || nowMs - lastTs >= cooldownMs) {
        triggeredTurnAlerts.push(item);
      }
    }
  }

  upcomingTurns.sort((a, b) => a.remainingM - b.remainingM);
  triggeredTurnAlerts.sort((a, b) => a.remainingM - b.remainingM);

  // For the live banner, prefer the next actionable turn/arrival if depart is already active
  const nextTurn =
    upcomingTurns.find((t) => t.step.type !== 'depart') ?? upcomingTurns[0] ?? null;

  return {
    nextTurn,
    upcomingTurns,
    triggeredTurnAlerts,
  };
}

export type UnifiedAlertFilter = 'all' | 'turn' | 'curve' | 'crossing' | 'hill';

export interface UnifiedRouteAlertItem {
  id: string;
  kind: 'turn' | 'curve' | 'crossing' | 'hill';
  distanceM: number;
  isImminent: boolean;
  turn?: UpcomingTurnStep;
  terrain?: NearbyHazardAlert;
}

/**
 * Merges upcoming turn-by-turn maneuvers ("Take left in 30 m", etc.) with upcoming
 * verified curves, crossings, and hill/ghat alerts along the trip, sorted by proximity.
 */
export function buildUnifiedUpcomingAlerts(params: {
  upcomingTurns: UpcomingTurnStep[];
  terrainAlerts: NearbyHazardAlert[];
  filter?: UnifiedAlertFilter;
}): UnifiedRouteAlertItem[] {
  const { upcomingTurns, terrainAlerts, filter = 'all' } = params;
  const items: UnifiedRouteAlertItem[] = [];

  if (filter === 'all' || filter === 'turn') {
    for (const t of upcomingTurns) {
      if (t.step.type === 'depart') continue;
      items.push({
        id: `turn-${t.step.id}`,
        kind: 'turn',
        distanceM: t.remainingM,
        isImminent: t.remainingM <= 200,
        turn: t,
      });
    }
  }

  for (const a of terrainAlerts) {
    if (a.group === 'road') continue;
    if (filter !== 'all' && filter !== a.group) continue;
    items.push({
      id: `hazard-${a.hazard.id}`,
      kind: a.group,
      distanceM: a.distanceM,
      isImminent: a.isImminent,
      terrain: a,
    });
  }

  return items.sort((a, b) => a.distanceM - b.distanceM);
}

/**
 * Advances simulation index while pausing cleanly ~35m before upcoming turns
 * and ~280m before upcoming route hazards so turn & terrain alerts fire reliably.
 */
export function findNextSimulationStopIndex(params: {
  geometry: [number, number][];
  currentIdx: number;
  stride: number;
  steps?: RouteManeuverStep[];
  hazardsOnRoute?: RouteHazardHit[];
}): number {
  const { geometry, currentIdx, stride, steps = [], hazardsOnRoute = [] } = params;
  if (geometry.length < 2) return currentIdx;

  const maxIdx = geometry.length - 1;
  const rawNextIdx = Math.min(maxIdx, currentIdx + stride);

  const cumDist: number[] = [0];
  for (let i = 1; i < geometry.length; i++) {
    cumDist.push(
      cumDist[i - 1] +
        haversineDistanceM(geometry[i - 1][0], geometry[i - 1][1], geometry[i][0], geometry[i][1])
    );
  }

  const currM = cumDist[currentIdx] ?? 0;
  const rawNextM = cumDist[rawNextIdx] ?? currM;

  // Candidate targets in meters along route ahead of currM (but before rawNextM)
  const stopTargetsM: number[] = [];

  for (const s of steps) {
    if (s.type === 'depart') continue;
    const stopAtM = Math.max(currM + 20, s.distanceFromStartM - 35);
    if (stopAtM > currM + 25 && stopAtM < rawNextM && s.distanceFromStartM > currM + 60) {
      stopTargetsM.push(stopAtM);
    }
  }

  for (const h of hazardsOnRoute) {
    const stopAtM = Math.max(currM + 20, h.distanceFromStartM - 260);
    if (stopAtM > currM + 25 && stopAtM < rawNextM && h.distanceFromStartM > currM + 300) {
      stopTargetsM.push(stopAtM);
    }
  }

  if (stopTargetsM.length === 0) {
    return rawNextIdx;
  }

  const earliestStopM = Math.min(...stopTargetsM);
  for (let i = currentIdx + 1; i <= rawNextIdx; i++) {
    if (cumDist[i] >= earliestStopM) {
      return i;
    }
  }

  return rawNextIdx;
}

export interface StepListEntry {
  step: RouteManeuverStep;
  status: 'passed' | 'next' | 'upcoming';
  distanceFromVehicleM: number;
}

/**
 * Computes ordered step-by-step direction entries with live status ('passed' | 'next' | 'upcoming')
 * and distance from the current GPS position to each maneuver.
 */
export function buildStepByStepListState(params: {
  driverLat: number;
  driverLng: number;
  polyline: [number, number][];
  steps: RouteManeuverStep[];
}): {
  entries: StepListEntry[];
  nextEntry: StepListEntry | null;
} {
  const { driverLat, driverLng, polyline, steps } = params;
  if (!Array.isArray(steps) || steps.length === 0) {
    return { entries: [], nextEntry: null };
  }

  const alongM =
    polyline.length >= 2
      ? projectPointOntoPolyline(driverLat, driverLng, polyline).distanceAlongRouteM
      : 0;

  let assignedNext = false;
  let nextEntry: StepListEntry | null = null;
  const entries: StepListEntry[] = [];

  for (const step of steps) {
    if (!step || typeof step.type !== 'string') continue;
    const deltaM = step.distanceFromStartM - alongM;
    const isPassed = (step.type === 'depart' && alongM > 30) || deltaM < -20;
    const distanceFromVehicleM = Math.max(0, Math.round(deltaM));

    let status: StepListEntry['status'];
    if (isPassed) {
      status = 'passed';
    } else if (!assignedNext && step.type !== 'depart') {
      status = 'next';
      assignedNext = true;
    } else {
      status = 'upcoming';
    }

    const entry: StepListEntry = {
      step,
      status,
      distanceFromVehicleM,
    };
    if (status === 'next') {
      nextEntry = entry;
    }
    entries.push(entry);
  }

  // If driver is at origin before any turn step, fallback to first non-passed step
  if (!nextEntry) {
    const firstActive = entries.find((e) => e.status !== 'passed');
    if (firstActive) {
      firstActive.status = 'next';
      nextEntry = firstActive;
    }
  }

  return { entries, nextEntry };
}
