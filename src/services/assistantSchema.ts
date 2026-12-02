import type { AlertRecord, LanguageCode, RouteAlternative } from '../types';
import type { NearbyAlertGroup, NearbyHazardAlert } from './geo';
import type { UpcomingTurnStep } from './navigationAlerts';

export type AssistantActionType =
  | 'NONE'
  | 'SELECT_ROUTE'
  | 'PLAN_ROUTE'
  | 'START_NAVIGATION'
  | 'STOP_NAVIGATION'
  | 'FIND_FUEL_PUMPS'
  | 'FILTER_ALERTS'
  | 'SWITCH_LANG_KN'
  | 'SWITCH_LANG_EN';

export type AssistantRouteStrategy = 'fastest' | 'lowest_risk' | 'balanced';
export type AssistantWeather = 'Clear' | 'Rain' | 'Fog' | 'Storm';
export type AssistantAlertGroup = 'all' | 'curve' | 'crossing' | 'hill';

export interface AssistantActionPayload {
  type: AssistantActionType;
  targetRouteId?: string;
  routeStrategy?: AssistantRouteStrategy;
  originQuery?: string;
  destinationQuery?: string;
  weatherCondition?: AssistantWeather;
  alertGroup?: AssistantAlertGroup;
}

export interface AssistantStructuredReply {
  replyText: string;
  spokenLanguage: LanguageCode;
  action: AssistantActionPayload;
}

export interface AssistantExecutionResult {
  summary: string | null;
  spokenBriefing?: string | null;
  spokenLanguage?: LanguageCode;
}

export interface AssistantHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface AssistantRouteSummary {
  id: string;
  label: string;
  strategy: AssistantRouteStrategy;
  distanceKm: number;
  durationMin: number;
  roadType: string;
  riskScore: number;
  riskCategory: string;
  hazardCount: number;
  topHazards: string[];
}

export interface AssistantTerrainSummary {
  locationName: string;
  group: NearbyAlertGroup;
  riskLevel: string;
  distanceKm: number;
  safetyInstruction: string;
}

export interface AssistantLiveContext {
  lang: LanguageCode;
  originName: string;
  destinationName: string;
  weatherCondition: AssistantWeather;
  navigating: boolean;
  vehiclePos: { lat: number; lng: number; speedKmh: number } | null;
  selectedRouteId: string | null;
  routes: AssistantRouteSummary[];
  upcomingTerrainAlerts: AssistantTerrainSummary[];
  nextDirections?: string[];
  activeAlert: {
    priority: string;
    locationName: string;
    distanceM: number;
    message: string;
  } | null;
}

const VALID_ACTIONS = new Set<AssistantActionType>([
  'NONE',
  'SELECT_ROUTE',
  'PLAN_ROUTE',
  'START_NAVIGATION',
  'STOP_NAVIGATION',
  'FIND_FUEL_PUMPS',
  'FILTER_ALERTS',
  'SWITCH_LANG_KN',
  'SWITCH_LANG_EN',
]);

export function buildAssistantLiveContext(params: {
  lang: LanguageCode;
  originName: string;
  destinationName: string;
  weatherCondition: AssistantWeather;
  navigating: boolean;
  vehiclePos: { lat: number; lng: number; speedKmh: number } | null;
  selectedRouteId: string | null;
  routes: RouteAlternative[];
  nearbyTerrainAlerts: NearbyHazardAlert[];
  upcomingTurns?: UpcomingTurnStep[];
  activeAlert: AlertRecord | null;
}): AssistantLiveContext {
  return {
    lang: params.lang,
    originName: params.originName,
    destinationName: params.destinationName,
    weatherCondition: params.weatherCondition,
    navigating: params.navigating,
    vehiclePos: params.vehiclePos
      ? {
          lat: Number(params.vehiclePos.lat.toFixed(5)),
          lng: Number(params.vehiclePos.lng.toFixed(5)),
          speedKmh: Math.round(params.vehiclePos.speedKmh),
        }
      : null,
    selectedRouteId: params.selectedRouteId,
    routes: params.routes.map((r) => ({
      id: r.id,
      label: r.label,
      strategy: r.strategy,
      distanceKm: r.distanceKm,
      durationMin: r.durationMin,
      roadType: r.roadType,
      riskScore: r.riskBreakdown.totalScore,
      riskCategory: r.riskBreakdown.riskCategory,
      hazardCount: r.hazardCount,
      topHazards: r.hazardsOnRoute
        .slice(0, 6)
        .map((h) => `${h.hazard.locationName} (${h.hazard.category}, ${h.hazard.riskLevel})`),
    })),
    upcomingTerrainAlerts: params.nearbyTerrainAlerts.slice(0, 8).map((a) => ({
      locationName: a.hazard.locationName,
      group: a.group,
      riskLevel: a.hazard.riskLevel,
      distanceKm: Number((a.distanceM / 1000).toFixed(1)),
      safetyInstruction:
        params.lang === 'kn' ? a.hazard.safetyInstructionKn : a.hazard.safetyInstructionEn,
    })),
    nextDirections: (params.upcomingTurns ?? [])
      .slice(0, 5)
      .map((t) => (params.lang === 'kn' ? t.speechKn : t.speechEn)),
    activeAlert: params.activeAlert
      ? {
          priority: params.activeAlert.priority,
          locationName: params.activeAlert.locationName,
          distanceM: params.activeAlert.distanceM,
          message:
            params.lang === 'kn' ? params.activeAlert.messageKn : params.activeAlert.messageEn,
        }
      : null,
  };
}

export function buildAssistantContextPrompt(
  userMessage: string,
  context: AssistantLiveContext,
  history: AssistantHistoryTurn[] = []
): string {
  const routesBlock =
    context.routes.length > 0
      ? context.routes
          .map(
            (r) =>
              `- id="${r.id}" | ${r.label} (strategy=${r.strategy}): ${r.distanceKm} km, ${r.durationMin} min, Risk ${r.riskScore}/100 (${r.riskCategory}), ${r.roadType}, ${r.hazardCount} verified hazards${
                r.id === context.selectedRouteId ? ' [CURRENTLY SELECTED]' : ''
              }. Hazards: ${r.topHazards.length > 0 ? r.topHazards.join('; ') : 'None flagged'}`
          )
          .join('\n')
      : 'No routes planned yet.';

  const directionsBlock =
    context.nextDirections && context.nextDirections.length > 0
      ? context.nextDirections.map((d, idx) => `${idx + 1}. ${d}`).join('\n')
      : 'No turn-by-turn directions loaded yet.';

  const terrainBlock =
    context.upcomingTerrainAlerts.length > 0
      ? context.upcomingTerrainAlerts
          .map(
            (a) =>
              `- ${a.locationName} [${a.group.toUpperCase()}, ${a.riskLevel}] at ${a.distanceKm} km ahead: ${a.safetyInstruction}`
          )
          .join('\n')
      : 'No upcoming curves, crossings, or hills detected ahead on the current route.';

  const historyBlock =
    history.length > 0
      ? history
          .slice(-8)
          .map((turn) => `${turn.role === 'user' ? 'Driver' : 'Assistant'}: ${turn.text}`)
          .join('\n')
      : 'None';

  return [
    `LIVE DRIVER & ROUTE TELEMETRY:`,
    `- Preferred UI language: ${context.lang === 'kn' ? 'Kannada (kn)' : 'English (en)'}`,
    `- Origin: ${context.originName || 'Not set'}`,
    `- Destination: ${context.destinationName || 'Not set'}`,
    `- Weather condition: ${context.weatherCondition}`,
    `- Navigation active: ${context.navigating ? 'Yes' : 'No'}`,
    `- Vehicle GPS: ${
      context.vehiclePos
        ? `${context.vehiclePos.lat}, ${context.vehiclePos.lng} at ${context.vehiclePos.speedKmh} km/h`
        : 'Unavailable'
    }`,
    `- Active imminent alert: ${
      context.activeAlert
        ? `${context.activeAlert.priority} at ${context.activeAlert.locationName} (${context.activeAlert.distanceM} m): ${context.activeAlert.message}`
        : 'None'
    }`,
    ``,
    `AVAILABLE ROUTES:`,
    routesBlock,
    ``,
    `NEXT TURN-BY-TURN DIRECTIONS ON ACTIVE ROUTE:`,
    directionsBlock,
    ``,
    `UPCOMING CURVES, CROSSINGS & HILLS ON ACTIVE ROUTE:`,
    terrainBlock,
    ``,
    `RECENT CONVERSATION:`,
    historyBlock,
    ``,
    `DRIVER'S CURRENT MESSAGE:`,
    userMessage,
  ].join('\n');
}

function extractTextField(parsed: Record<string, unknown>): string {
  const candidates = [
    parsed.replyText,
    parsed.reply,
    parsed.responseText,
    parsed.spokenResponse,
    parsed.text,
    parsed.message,
    parsed.answer,
    parsed.summary,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      return c.trim();
    }
  }
  return '';
}

export function extractRoutePlanIntentFromText(
  text: string
): { destinationQuery: string; routeStrategy: AssistantRouteStrategy; weatherCondition?: AssistantWeather } | null {
  const clean = text.trim();
  if (!clean) return null;

  const lower = clean.toLowerCase();
  const isPlanRequest =
    /\b(plan|route|go to|take me|drive to|navigate to|directions to|way to|trip to|travel to|safest route|fastest route)\b/i.test(
      lower
    ) || /ಮಾರ್ಗ|ತೋರಿಸು|ಪ್ರಯಾಣ/.test(clean);

  if (!isPlanRequest) return null;

  let destinationQuery = '';
  const enMatch = clean.match(
    /(?:to|towards|for)\s+([A-Za-z][A-Za-z\s-]{1,40}?)(?:\s+(?:in|with|via|avoiding|fastest|safest|rain|fog|storm)|[?.!,]|$)/i
  );
  if (enMatch?.[1]) {
    destinationQuery = enMatch[1].trim();
  }

  if (!destinationQuery) {
    const knMatch = clean.match(/([\u0C80-\u0CFF]+?)ಗೆ\s/);
    if (knMatch?.[1]) {
      const mapKn: Record<string, string> = {
        ಮೈಸೂರಿ: 'Mysuru',
        ಮೈಸೂರು: 'Mysuru',
        ಬೆಂಗಳೂರಿ: 'Bengaluru',
        ಚಿಕ್ಕಮಗಳೂರಿ: 'Chikkamagaluru',
        ಹಾಸನ: 'Hassan',
        ಮಂಗಳೂರಿ: 'Mangaluru',
        ತಿರುಪತಿ: 'Tirupati',
        ಕೋಲಾರ: 'Kolar',
      };
      destinationQuery = mapKn[knMatch[1]] ?? knMatch[1];
    }
  }

  if (!destinationQuery) return null;

  const routeStrategy: AssistantRouteStrategy = /\b(fast|quick|shortest)\b/i.test(lower)
    ? 'fastest'
    : /\b(balanced)\b/i.test(lower)
    ? 'balanced'
    : 'lowest_risk';

  const weatherCondition: AssistantWeather | undefined = /\brain|wet\b/i.test(lower)
    ? 'Rain'
    : /\bfog|mist\b/i.test(lower)
    ? 'Fog'
    : /\bstorm|thunder\b/i.test(lower)
    ? 'Storm'
    : undefined;

  return { destinationQuery, routeStrategy, weatherCondition };
}

export function parseAndValidateAssistantResponse(
  rawJsonText: string,
  fallbackLang: LanguageCode = 'en',
  originalUserMessage = ''
): AssistantStructuredReply {
  const cleanedText = rawJsonText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(cleanedText);
  } catch {
    if (!cleanedText) {
      throw new Error('Empty response received from AI assistant.');
    }
    const inferredPlan = extractRoutePlanIntentFromText(originalUserMessage);
    return {
      replyText: cleanedText.slice(0, 700),
      spokenLanguage: fallbackLang,
      action: inferredPlan
        ? {
            type: 'PLAN_ROUTE',
            destinationQuery: inferredPlan.destinationQuery,
            routeStrategy: inferredPlan.routeStrategy,
            ...(inferredPlan.weatherCondition
              ? { weatherCondition: inferredPlan.weatherCondition }
              : {}),
          }
        : { type: 'NONE' },
    };
  }

  const candidate = Array.isArray(parsedRaw) ? parsedRaw[0] : parsedRaw;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new Error('AI assistant returned an invalid response structure.');
  }
  const parsed = candidate as Record<string, unknown>;

  const spokenLanguage: LanguageCode =
    parsed.spokenLanguage === 'kn' || parsed.spokenLanguage === 'en'
      ? parsed.spokenLanguage
      : fallbackLang;

  const rawActionObj =
    parsed.action && typeof parsed.action === 'object' && !Array.isArray(parsed.action)
      ? (parsed.action as Record<string, unknown>)
      : {};

  let actionType = VALID_ACTIONS.has(rawActionObj.type as AssistantActionType)
    ? (rawActionObj.type as AssistantActionType)
    : 'NONE';

  const action: AssistantActionPayload = { type: actionType };

  if (typeof rawActionObj.targetRouteId === 'string' && rawActionObj.targetRouteId.trim()) {
    action.targetRouteId = rawActionObj.targetRouteId.trim().slice(0, 80);
  }
  if (
    rawActionObj.routeStrategy === 'fastest' ||
    rawActionObj.routeStrategy === 'lowest_risk' ||
    rawActionObj.routeStrategy === 'balanced'
  ) {
    action.routeStrategy = rawActionObj.routeStrategy;
  }
  if (typeof rawActionObj.originQuery === 'string' && rawActionObj.originQuery.trim()) {
    action.originQuery = rawActionObj.originQuery.trim().slice(0, 120);
  }
  if (typeof rawActionObj.destinationQuery === 'string' && rawActionObj.destinationQuery.trim()) {
    action.destinationQuery = rawActionObj.destinationQuery.trim().slice(0, 120);
  }
  if (
    rawActionObj.weatherCondition === 'Clear' ||
    rawActionObj.weatherCondition === 'Rain' ||
    rawActionObj.weatherCondition === 'Fog' ||
    rawActionObj.weatherCondition === 'Storm'
  ) {
    action.weatherCondition = rawActionObj.weatherCondition;
  }
  if (
    rawActionObj.alertGroup === 'all' ||
    rawActionObj.alertGroup === 'curve' ||
    rawActionObj.alertGroup === 'crossing' ||
    rawActionObj.alertGroup === 'hill'
  ) {
    action.alertGroup = rawActionObj.alertGroup;
  }

  // Ensure clear route-planning prompts always populate PLAN_ROUTE destination if Gemini omitted it
  if (
    (action.type === 'NONE' || (action.type === 'PLAN_ROUTE' && !action.destinationQuery)) &&
    originalUserMessage
  ) {
    const inferred = extractRoutePlanIntentFromText(originalUserMessage);
    if (inferred) {
      action.type = 'PLAN_ROUTE';
      action.destinationQuery = action.destinationQuery || inferred.destinationQuery;
      action.routeStrategy = action.routeStrategy || inferred.routeStrategy;
      if (!action.weatherCondition && inferred.weatherCondition) {
        action.weatherCondition = inferred.weatherCondition;
      }
    }
  }

  let rawReply = extractTextField(parsed);
  if (!rawReply) {
    if (action.type === 'PLAN_ROUTE' && action.destinationQuery) {
      rawReply =
        spokenLanguage === 'kn'
          ? `${action.destinationQuery} ಗೆ ಸುರಕ್ಷಿತ ಮಾರ್ಗವನ್ನು ಯೋಜಿಸುತ್ತಿದ್ದೇನೆ.`
          : `Planning your route to ${action.destinationQuery} now.`;
    } else {
      throw new Error('AI assistant returned an empty reply.');
    }
  }

  return {
    replyText: rawReply.slice(0, 700),
    spokenLanguage,
    action,
  };
}

export function solveRouteProblemDeterministically(
  userMessage: string,
  context: AssistantLiveContext
): AssistantStructuredReply {
  const clean = userMessage.trim();
  const lower = clean.toLowerCase();
  const hasKannada = /[\u0C80-\u0CFF]/.test(clean);
  const spokenLanguage: LanguageCode =
    lower.includes('kannada') || lower.includes('ಕನ್ನಡ')
      ? 'kn'
      : lower.includes('english') || lower.includes('ಇಂಗ್ಲಿಷ್')
      ? 'en'
      : hasKannada
      ? 'kn'
      : context.lang;

  // 1. Language switches
  if (lower.includes('kannada') || lower.includes('ಕನ್ನಡದಲ್ಲಿ') || lower.includes('ಕನ್ನಡಕ್ಕೆ')) {
    return {
      replyText: 'ಸರಿ, ಈಗಿನಿಂದ ನಾನು ಕನ್ನಡದಲ್ಲಿ ಮಾರ್ಗ ಮತ್ತು ಸುರಕ್ಷತಾ ಸೂಚನೆಗಳನ್ನು ನೀಡುತ್ತೇನೆ.',
      spokenLanguage: 'kn',
      action: { type: 'SWITCH_LANG_KN' },
    };
  }
  if (lower.includes('switch to english') || lower.includes('ಇಂಗ್ಲಿಷ್')) {
    return {
      replyText: 'Okay, switching your route co-pilot and voice alerts to English.',
      spokenLanguage: 'en',
      action: { type: 'SWITCH_LANG_EN' },
    };
  }

  // 2. Plan a new route (e.g., "Plan the safest route to Mysuru")
  const planIntent = extractRoutePlanIntentFromText(clean);
  if (planIntent) {
    const strategyTextEn =
      planIntent.routeStrategy === 'fastest'
        ? 'fastest'
        : planIntent.routeStrategy === 'balanced'
        ? 'balanced'
        : 'safest lower-risk';
    return {
      replyText:
        spokenLanguage === 'kn'
          ? `${planIntent.destinationQuery} ಗೆ ${planIntent.routeStrategy === 'fastest' ? 'ವೇಗವಾದ' : 'ಸುರಕ್ಷಿತ'} ಮಾರ್ಗವನ್ನು ಯೋಜಿಸುತ್ತಿದ್ದೇನೆ.`
          : `Calculating the ${strategyTextEn} route to ${planIntent.destinationQuery} with live turn-by-turn directions and hazard alerts.`,
      spokenLanguage,
      action: {
        type: 'PLAN_ROUTE',
        destinationQuery: planIntent.destinationQuery,
        routeStrategy: planIntent.routeStrategy,
        ...(planIntent.weatherCondition ? { weatherCondition: planIntent.weatherCondition } : {}),
      },
    };
  }

  // 3. Start / Stop navigation
  if (
    (/\b(start|begin|resume)\b/.test(lower) && /\b(nav|navigation|trip|drive|guidance)\b/.test(lower)) ||
    /ಪ್ರಾರಂಭಿಸು/.test(clean)
  ) {
    return {
      replyText:
        spokenLanguage === 'kn'
          ? 'ನ್ಯಾವಿಗೇಶನ್ ಪ್ರಾರಂಭಿಸುತ್ತಿದ್ದೇನೆ. ಮುಂದಿನ ತಿರುವು ಮತ್ತು ಎಚ್ಚರಿಕೆಗಳನ್ನು ಗಮನಿಸಿ.'
          : 'Starting voice-guided navigation now. Follow the upcoming turn directions and safety alerts.',
      spokenLanguage,
      action: { type: 'START_NAVIGATION' },
    };
  }
  if (
    (/\b(stop|end|cancel|pause)\b/.test(lower) && /\b(nav|navigation|trip|drive|guidance)\b/.test(lower)) ||
    /ನಿಲ್ಲಿಸು/.test(clean)
  ) {
    return {
      replyText:
        spokenLanguage === 'kn' ? 'ನ್ಯಾವಿಗೇಶನ್ ನಿಲ್ಲಿಸಲಾಗಿದೆ.' : 'Stopping active navigation now.',
      spokenLanguage,
      action: { type: 'STOP_NAVIGATION' },
    };
  }

  // 4. Nearby fuel / petrol stations
  if (/\b(fuel|petrol|diesel|gas station|pump)\b/.test(lower) || /ಪೆಟ್ರೋಲ್/.test(clean)) {
    return {
      replyText:
        spokenLanguage === 'kn'
          ? 'ನಿಮ್ಮ ಪ್ರಸ್ತುತ ಸ್ಥಳದ ಹತ್ತಿರವಿರುವ ಪೆಟ್ರೋಲ್ ಬಂಕ್‌ಗಳನ್ನು ನಕ್ಷೆಯಲ್ಲಿ ಹುಡುಕುತ್ತಿದ್ದೇನೆ.'
          : 'Searching for nearby fuel and petrol stations along your corridor and marking them on the map.',
      spokenLanguage,
      action: { type: 'FIND_FUEL_PUMPS' },
    };
  }

  // 5. Route safety / comparison / weather / strategy selection
  if (
    /\b(safest|safer|safe|rain|fog|storm|risk|which route|best route|fastest|compare|alternative|avoid)\b/.test(
      lower
    ) ||
    /ಸುರಕ್ಷಿತ|ಮಳೆ|ಬೇರೆ ಮಾರ್ಗ/.test(clean)
  ) {
    if (context.routes.length > 0) {
      const wantFastest = /\bfastest|quickest|shortest\b/.test(lower);
      const best = wantFastest
        ? [...context.routes].sort((a, b) => a.durationMin - b.durationMin)[0]
        : [...context.routes].sort((a, b) => a.riskScore - b.riskScore)[0];
      const weatherNote =
        context.weatherCondition !== 'Clear' || /\brain|fog|storm\b/.test(lower)
          ? ` Wet or low-visibility conditions increase braking distance, so reducing speed on curves and ghats is essential.`
          : '';
      return {
        replyText:
          spokenLanguage === 'kn'
            ? `${best.label} ಅತ್ಯುತ್ತಮ ಆಯ್ಕೆಯಾಗಿದೆ (${best.distanceKm} ಕಿ.ಮೀ., ಅಪಾಯ ${best.riskScore}/100, ${best.hazardCount} ಎಚ್ಚರಿಕೆಗಳು).`
            : `${best.label} is your best option at ${best.distanceKm} km and ${best.durationMin} minutes, with an estimated risk score of ${best.riskScore}/100 and ${best.hazardCount} verified hazards.${weatherNote}`,
        spokenLanguage,
        action: {
          type: 'SELECT_ROUTE',
          targetRouteId: best.id,
          routeStrategy: best.strategy,
        },
      };
    }
  }

  // 6. Turns, directions, curves, hills, crossings, or hazards ahead
  const asksCurve = /\b(curve|curves|bend|bends|hairpin)\b/.test(lower) || /ತಿರುವು/.test(clean);
  const asksHill = /\b(hill|hills|ghat|ghats|steep|slope)\b/.test(lower) || /ಬೆಟ್ಟ|ಘಾಟ್/.test(clean);
  const asksCrossing = /\b(cross|crossing|crossings|junction|intersection|railway)\b/.test(lower) || /ಕ್ರಾಸಿಂಗ್/.test(clean);
  const asksDirections =
    /\b(turn|turns|direction|directions|maneuver|left|right|ahead|next|hazard|hazards|alert|alerts|warning)\b/.test(
      lower
    ) || /ಮುಂದೆ|ದಿಕ್ಕು|ಅಪಾಯ/.test(clean);

  if (asksCurve || asksHill || asksCrossing || asksDirections) {
    const filterGroup: AssistantAlertGroup | undefined = asksCurve
      ? 'curve'
      : asksHill
      ? 'hill'
      : asksCrossing
      ? 'crossing'
      : undefined;

    const matchingTerrain = filterGroup
      ? context.upcomingTerrainAlerts.filter((a) => a.group === filterGroup)
      : context.upcomingTerrainAlerts;

    const parts: string[] = [];
    if (context.nextDirections && context.nextDirections.length > 0 && !filterGroup) {
      parts.push(
        spokenLanguage === 'kn'
          ? `ಮುಂದಿನ ದಿಕ್ಕು: ${context.nextDirections[0]}`
          : `Next direction: ${context.nextDirections[0]}`
      );
    }
    if (matchingTerrain.length > 0) {
      const topAlerts = matchingTerrain
        .slice(0, 2)
        .map((a) =>
          spokenLanguage === 'kn'
            ? `${a.distanceKm} ಕಿ.ಮೀ. ಮುಂದೆ ${a.locationName} (${a.safetyInstruction})`
            : `${a.locationName} (${a.group}, ${a.riskLevel}) in ${a.distanceKm} km — ${a.safetyInstruction}`
        )
        .join(' ');
      parts.push(
        spokenLanguage === 'kn'
          ? `ಮುಂದಿನ ಸುರಕ್ಷತಾ ಎಚ್ಚರಿಕೆಗಳು: ${topAlerts}`
          : `Upcoming alerts: ${topAlerts}`
      );
    } else if (parts.length === 0) {
      parts.push(
        spokenLanguage === 'kn'
          ? 'ಪ್ರಸ್ತುತ ಆಯ್ದ ಮಾರ್ಗದಲ್ಲಿ ಮುಂದೆ ಯಾವುದೇ ತೀವ್ರ ತಿರುವು ಅಥವಾ ಅಪಾಯ ಕಂಡುಬಂದಿಲ್ಲ.'
          : 'No sharp curves, crossings, or hill hazards are currently flagged immediately ahead on your active route.'
      );
    }

    return {
      replyText: parts.join(' ').slice(0, 700),
      spokenLanguage,
      action: filterGroup ? { type: 'FILTER_ALERTS', alertGroup: filterGroup } : { type: 'NONE' },
    };
  }

  // 7. General grounded route status fallback
  const activeRoute =
    context.routes.find((r) => r.id === context.selectedRouteId) ?? context.routes[0];
  if (activeRoute) {
    const nextDir = context.nextDirections?.[0];
    const nextHazard = context.upcomingTerrainAlerts[0];
    const summaryParts = [
      spokenLanguage === 'kn'
        ? `ನೀವು ${context.destinationName || 'ಗಮ್ಯಸ್ಥಾನ'} ಗೆ ${activeRoute.label} (${activeRoute.distanceKm} ಕಿ.ಮೀ., ಅಪಾಯ ${activeRoute.riskScore}/100) ಮೇಲೆ ಇದ್ದೀರಿ.`
        : `You are on ${activeRoute.label} to ${context.destinationName || 'your destination'} (${activeRoute.distanceKm} km, ${activeRoute.durationMin} min, risk ${activeRoute.riskScore}/100).`,
    ];
    if (nextDir) summaryParts.push(nextDir);
    if (nextHazard) {
      summaryParts.push(
        spokenLanguage === 'kn'
          ? `ಮುಂದೆ ${nextHazard.distanceKm} ಕಿ.ಮೀ.ನಲ್ಲಿ ${nextHazard.locationName} ಎಚ್ಚರಿಕೆ ಇದೆ.`
          : `Watch for ${nextHazard.locationName} in ${nextHazard.distanceKm} km: ${nextHazard.safetyInstruction}`
      );
    }
    return {
      replyText: summaryParts.join(' ').slice(0, 700),
      spokenLanguage,
      action: { type: 'NONE' },
    };
  }

  return {
    replyText:
      spokenLanguage === 'kn'
        ? 'ದಯವಿಟ್ಟು ಗಮ್ಯಸ್ಥಾನದ ಹೆಸರನ್ನು ತಿಳಿಸಿ (ಉದಾಹರಣೆಗೆ: ಮೈಸೂರಿಗೆ ಸುರಕ್ಷಿತ ಮಾರ್ಗ ಯೋಜಿಸು).'
        : 'Tell me your destination (for example, "Plan the safest route to Mysuru") and I will map the safest path with voice turn directions and hazard alerts.',
    spokenLanguage,
    action: { type: 'NONE' },
  };
}

