// server.ts
import "dotenv/config";
import express from "express";
import http from "node:http";
import path4 from "node:path";
import { createServer as createViteServer } from "vite";

// src/server/liveAssistant.ts
import {
  Modality,
  Type as Type2
} from "@google/genai";
import { WebSocket, WebSocketServer } from "ws";

// src/services/assistantSchema.ts
var VALID_ACTIONS = /* @__PURE__ */ new Set([
  "NONE",
  "SELECT_ROUTE",
  "PLAN_ROUTE",
  "START_NAVIGATION",
  "STOP_NAVIGATION",
  "FIND_FUEL_PUMPS",
  "FILTER_ALERTS",
  "SWITCH_LANG_KN",
  "SWITCH_LANG_EN"
]);
function buildAssistantContextPrompt(userMessage, context, history = []) {
  const routesBlock = context.routes.length > 0 ? context.routes.map(
    (r) => `- id="${r.id}" | ${r.label} (strategy=${r.strategy}): ${r.distanceKm} km, ${r.durationMin} min, Risk ${r.riskScore}/100 (${r.riskCategory}), ${r.roadType}, ${r.hazardCount} verified hazards${r.id === context.selectedRouteId ? " [CURRENTLY SELECTED]" : ""}. Hazards: ${r.topHazards.length > 0 ? r.topHazards.join("; ") : "None flagged"}`
  ).join("\n") : "No routes planned yet.";
  const directionsBlock = context.nextDirections && context.nextDirections.length > 0 ? context.nextDirections.map((d, idx) => `${idx + 1}. ${d}`).join("\n") : "No turn-by-turn directions loaded yet.";
  const terrainBlock = context.upcomingTerrainAlerts.length > 0 ? context.upcomingTerrainAlerts.map(
    (a) => `- ${a.locationName} [${a.group.toUpperCase()}, ${a.riskLevel}] at ${a.distanceKm} km ahead: ${a.safetyInstruction}`
  ).join("\n") : "No upcoming curves, crossings, or hills detected ahead on the current route.";
  const historyBlock = history.length > 0 ? history.slice(-8).map((turn) => `${turn.role === "user" ? "Driver" : "Assistant"}: ${turn.text}`).join("\n") : "None";
  return [
    `LIVE DRIVER & ROUTE TELEMETRY:`,
    `- Preferred UI language: ${context.lang === "kn" ? "Kannada (kn)" : "English (en)"}`,
    `- Origin: ${context.originName || "Not set"}`,
    `- Destination: ${context.destinationName || "Not set"}`,
    `- Weather condition: ${context.weatherCondition}`,
    `- Navigation active: ${context.navigating ? "Yes" : "No"}`,
    `- Vehicle GPS: ${context.vehiclePos ? `${context.vehiclePos.lat}, ${context.vehiclePos.lng} at ${context.vehiclePos.speedKmh} km/h` : "Unavailable"}`,
    `- Active imminent alert: ${context.activeAlert ? `${context.activeAlert.priority} at ${context.activeAlert.locationName} (${context.activeAlert.distanceM} m): ${context.activeAlert.message}` : "None"}`,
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
    userMessage
  ].join("\n");
}
function extractTextField(parsed) {
  const candidates = [
    parsed.replyText,
    parsed.reply,
    parsed.responseText,
    parsed.spokenResponse,
    parsed.text,
    parsed.message,
    parsed.answer,
    parsed.summary
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) {
      return c.trim();
    }
  }
  return "";
}
function extractRoutePlanIntentFromText(text) {
  const clean = text.trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  const isPlanRequest = /\b(plan|route|go to|take me|drive to|navigate to|directions to|way to|trip to|travel to|safest route|fastest route)\b/i.test(
    lower
  ) || /ಮಾರ್ಗ|ತೋರಿಸು|ಪ್ರಯಾಣ/.test(clean);
  if (!isPlanRequest) return null;
  let destinationQuery = "";
  const enMatch = clean.match(
    /(?:to|towards|for)\s+([A-Za-z][A-Za-z\s-]{1,40}?)(?:\s+(?:in|with|via|avoiding|fastest|safest|rain|fog|storm)|[?.!,]|$)/i
  );
  if (enMatch?.[1]) {
    destinationQuery = enMatch[1].trim();
  }
  if (!destinationQuery) {
    const knMatch = clean.match(/([\u0C80-\u0CFF]+?)ಗೆ\s/);
    if (knMatch?.[1]) {
      const mapKn = {
        \u0CAE\u0CC8\u0CB8\u0CC2\u0CB0\u0CBF: "Mysuru",
        \u0CAE\u0CC8\u0CB8\u0CC2\u0CB0\u0CC1: "Mysuru",
        \u0CAC\u0CC6\u0C82\u0C97\u0CB3\u0CC2\u0CB0\u0CBF: "Bengaluru",
        \u0C9A\u0CBF\u0C95\u0CCD\u0C95\u0CAE\u0C97\u0CB3\u0CC2\u0CB0\u0CBF: "Chikkamagaluru",
        \u0CB9\u0CBE\u0CB8\u0CA8: "Hassan",
        \u0CAE\u0C82\u0C97\u0CB3\u0CC2\u0CB0\u0CBF: "Mangaluru",
        \u0CA4\u0CBF\u0CB0\u0CC1\u0CAA\u0CA4\u0CBF: "Tirupati",
        \u0C95\u0CCB\u0CB2\u0CBE\u0CB0: "Kolar"
      };
      destinationQuery = mapKn[knMatch[1]] ?? knMatch[1];
    }
  }
  if (!destinationQuery) return null;
  const routeStrategy = /\b(fast|quick|shortest)\b/i.test(lower) ? "fastest" : /\b(balanced)\b/i.test(lower) ? "balanced" : "lowest_risk";
  const weatherCondition = /\brain|wet\b/i.test(lower) ? "Rain" : /\bfog|mist\b/i.test(lower) ? "Fog" : /\bstorm|thunder\b/i.test(lower) ? "Storm" : void 0;
  return { destinationQuery, routeStrategy, weatherCondition };
}
function parseAndValidateAssistantResponse(rawJsonText, fallbackLang = "en", originalUserMessage = "") {
  const cleanedText = rawJsonText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  let parsedRaw;
  try {
    parsedRaw = JSON.parse(cleanedText);
  } catch {
    if (!cleanedText) {
      throw new Error("Empty response received from AI assistant.");
    }
    const inferredPlan = extractRoutePlanIntentFromText(originalUserMessage);
    return {
      replyText: cleanedText.slice(0, 700),
      spokenLanguage: fallbackLang,
      action: inferredPlan ? {
        type: "PLAN_ROUTE",
        destinationQuery: inferredPlan.destinationQuery,
        routeStrategy: inferredPlan.routeStrategy,
        ...inferredPlan.weatherCondition ? { weatherCondition: inferredPlan.weatherCondition } : {}
      } : { type: "NONE" }
    };
  }
  const candidate = Array.isArray(parsedRaw) ? parsedRaw[0] : parsedRaw;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("AI assistant returned an invalid response structure.");
  }
  const parsed = candidate;
  const spokenLanguage = parsed.spokenLanguage === "kn" || parsed.spokenLanguage === "en" ? parsed.spokenLanguage : fallbackLang;
  const rawActionObj = parsed.action && typeof parsed.action === "object" && !Array.isArray(parsed.action) ? parsed.action : {};
  let actionType = VALID_ACTIONS.has(rawActionObj.type) ? rawActionObj.type : "NONE";
  const action = { type: actionType };
  if (typeof rawActionObj.targetRouteId === "string" && rawActionObj.targetRouteId.trim()) {
    action.targetRouteId = rawActionObj.targetRouteId.trim().slice(0, 80);
  }
  if (rawActionObj.routeStrategy === "fastest" || rawActionObj.routeStrategy === "lowest_risk" || rawActionObj.routeStrategy === "balanced") {
    action.routeStrategy = rawActionObj.routeStrategy;
  }
  if (typeof rawActionObj.originQuery === "string" && rawActionObj.originQuery.trim()) {
    action.originQuery = rawActionObj.originQuery.trim().slice(0, 120);
  }
  if (typeof rawActionObj.destinationQuery === "string" && rawActionObj.destinationQuery.trim()) {
    action.destinationQuery = rawActionObj.destinationQuery.trim().slice(0, 120);
  }
  if (rawActionObj.weatherCondition === "Clear" || rawActionObj.weatherCondition === "Rain" || rawActionObj.weatherCondition === "Fog" || rawActionObj.weatherCondition === "Storm") {
    action.weatherCondition = rawActionObj.weatherCondition;
  }
  if (rawActionObj.alertGroup === "all" || rawActionObj.alertGroup === "curve" || rawActionObj.alertGroup === "crossing" || rawActionObj.alertGroup === "hill") {
    action.alertGroup = rawActionObj.alertGroup;
  }
  if ((action.type === "NONE" || action.type === "PLAN_ROUTE" && !action.destinationQuery) && originalUserMessage) {
    const inferred = extractRoutePlanIntentFromText(originalUserMessage);
    if (inferred) {
      action.type = "PLAN_ROUTE";
      action.destinationQuery = action.destinationQuery || inferred.destinationQuery;
      action.routeStrategy = action.routeStrategy || inferred.routeStrategy;
      if (!action.weatherCondition && inferred.weatherCondition) {
        action.weatherCondition = inferred.weatherCondition;
      }
    }
  }
  let rawReply = extractTextField(parsed);
  if (!rawReply) {
    if (action.type === "PLAN_ROUTE" && action.destinationQuery) {
      rawReply = spokenLanguage === "kn" ? `${action.destinationQuery} \u0C97\u0CC6 \u0CB8\u0CC1\u0CB0\u0C95\u0CCD\u0CB7\u0CBF\u0CA4 \u0CAE\u0CBE\u0CB0\u0CCD\u0C97\u0CB5\u0CA8\u0CCD\u0CA8\u0CC1 \u0CAF\u0CCB\u0C9C\u0CBF\u0CB8\u0CC1\u0CA4\u0CCD\u0CA4\u0CBF\u0CA6\u0CCD\u0CA6\u0CC7\u0CA8\u0CC6.` : `Planning your route to ${action.destinationQuery} now.`;
    } else {
      throw new Error("AI assistant returned an empty reply.");
    }
  }
  return {
    replyText: rawReply.slice(0, 700),
    spokenLanguage,
    action
  };
}
function solveRouteProblemDeterministically(userMessage, context) {
  const clean = userMessage.trim();
  const lower = clean.toLowerCase();
  const hasKannada = /[\u0C80-\u0CFF]/.test(clean);
  const spokenLanguage = lower.includes("kannada") || lower.includes("\u0C95\u0CA8\u0CCD\u0CA8\u0CA1") ? "kn" : lower.includes("english") || lower.includes("\u0C87\u0C82\u0C97\u0CCD\u0CB2\u0CBF\u0CB7\u0CCD") ? "en" : hasKannada ? "kn" : context.lang;
  if (lower.includes("kannada") || lower.includes("\u0C95\u0CA8\u0CCD\u0CA8\u0CA1\u0CA6\u0CB2\u0CCD\u0CB2\u0CBF") || lower.includes("\u0C95\u0CA8\u0CCD\u0CA8\u0CA1\u0C95\u0CCD\u0C95\u0CC6")) {
    return {
      replyText: "\u0CB8\u0CB0\u0CBF, \u0C88\u0C97\u0CBF\u0CA8\u0CBF\u0C82\u0CA6 \u0CA8\u0CBE\u0CA8\u0CC1 \u0C95\u0CA8\u0CCD\u0CA8\u0CA1\u0CA6\u0CB2\u0CCD\u0CB2\u0CBF \u0CAE\u0CBE\u0CB0\u0CCD\u0C97 \u0CAE\u0CA4\u0CCD\u0CA4\u0CC1 \u0CB8\u0CC1\u0CB0\u0C95\u0CCD\u0CB7\u0CA4\u0CBE \u0CB8\u0CC2\u0C9A\u0CA8\u0CC6\u0C97\u0CB3\u0CA8\u0CCD\u0CA8\u0CC1 \u0CA8\u0CC0\u0CA1\u0CC1\u0CA4\u0CCD\u0CA4\u0CC7\u0CA8\u0CC6.",
      spokenLanguage: "kn",
      action: { type: "SWITCH_LANG_KN" }
    };
  }
  if (lower.includes("switch to english") || lower.includes("\u0C87\u0C82\u0C97\u0CCD\u0CB2\u0CBF\u0CB7\u0CCD")) {
    return {
      replyText: "Okay, switching your route co-pilot and voice alerts to English.",
      spokenLanguage: "en",
      action: { type: "SWITCH_LANG_EN" }
    };
  }
  const planIntent = extractRoutePlanIntentFromText(clean);
  if (planIntent) {
    const strategyTextEn = planIntent.routeStrategy === "fastest" ? "fastest" : planIntent.routeStrategy === "balanced" ? "balanced" : "safest lower-risk";
    return {
      replyText: spokenLanguage === "kn" ? `${planIntent.destinationQuery} \u0C97\u0CC6 ${planIntent.routeStrategy === "fastest" ? "\u0CB5\u0CC7\u0C97\u0CB5\u0CBE\u0CA6" : "\u0CB8\u0CC1\u0CB0\u0C95\u0CCD\u0CB7\u0CBF\u0CA4"} \u0CAE\u0CBE\u0CB0\u0CCD\u0C97\u0CB5\u0CA8\u0CCD\u0CA8\u0CC1 \u0CAF\u0CCB\u0C9C\u0CBF\u0CB8\u0CC1\u0CA4\u0CCD\u0CA4\u0CBF\u0CA6\u0CCD\u0CA6\u0CC7\u0CA8\u0CC6.` : `Calculating the ${strategyTextEn} route to ${planIntent.destinationQuery} with live turn-by-turn directions and hazard alerts.`,
      spokenLanguage,
      action: {
        type: "PLAN_ROUTE",
        destinationQuery: planIntent.destinationQuery,
        routeStrategy: planIntent.routeStrategy,
        ...planIntent.weatherCondition ? { weatherCondition: planIntent.weatherCondition } : {}
      }
    };
  }
  if (/\b(start|begin|resume)\b/.test(lower) && /\b(nav|navigation|trip|drive|guidance)\b/.test(lower) || /ಪ್ರಾರಂಭಿಸು/.test(clean)) {
    return {
      replyText: spokenLanguage === "kn" ? "\u0CA8\u0CCD\u0CAF\u0CBE\u0CB5\u0CBF\u0C97\u0CC7\u0CB6\u0CA8\u0CCD \u0CAA\u0CCD\u0CB0\u0CBE\u0CB0\u0C82\u0CAD\u0CBF\u0CB8\u0CC1\u0CA4\u0CCD\u0CA4\u0CBF\u0CA6\u0CCD\u0CA6\u0CC7\u0CA8\u0CC6. \u0CAE\u0CC1\u0C82\u0CA6\u0CBF\u0CA8 \u0CA4\u0CBF\u0CB0\u0CC1\u0CB5\u0CC1 \u0CAE\u0CA4\u0CCD\u0CA4\u0CC1 \u0C8E\u0C9A\u0CCD\u0C9A\u0CB0\u0CBF\u0C95\u0CC6\u0C97\u0CB3\u0CA8\u0CCD\u0CA8\u0CC1 \u0C97\u0CAE\u0CA8\u0CBF\u0CB8\u0CBF." : "Starting voice-guided navigation now. Follow the upcoming turn directions and safety alerts.",
      spokenLanguage,
      action: { type: "START_NAVIGATION" }
    };
  }
  if (/\b(stop|end|cancel|pause)\b/.test(lower) && /\b(nav|navigation|trip|drive|guidance)\b/.test(lower) || /ನಿಲ್ಲಿಸು/.test(clean)) {
    return {
      replyText: spokenLanguage === "kn" ? "\u0CA8\u0CCD\u0CAF\u0CBE\u0CB5\u0CBF\u0C97\u0CC7\u0CB6\u0CA8\u0CCD \u0CA8\u0CBF\u0CB2\u0CCD\u0CB2\u0CBF\u0CB8\u0CB2\u0CBE\u0C97\u0CBF\u0CA6\u0CC6." : "Stopping active navigation now.",
      spokenLanguage,
      action: { type: "STOP_NAVIGATION" }
    };
  }
  if (/\b(fuel|petrol|diesel|gas station|pump)\b/.test(lower) || /ಪೆಟ್ರೋಲ್/.test(clean)) {
    return {
      replyText: spokenLanguage === "kn" ? "\u0CA8\u0CBF\u0CAE\u0CCD\u0CAE \u0CAA\u0CCD\u0CB0\u0CB8\u0CCD\u0CA4\u0CC1\u0CA4 \u0CB8\u0CCD\u0CA5\u0CB3\u0CA6 \u0CB9\u0CA4\u0CCD\u0CA4\u0CBF\u0CB0\u0CB5\u0CBF\u0CB0\u0CC1\u0CB5 \u0CAA\u0CC6\u0C9F\u0CCD\u0CB0\u0CCB\u0CB2\u0CCD \u0CAC\u0C82\u0C95\u0CCD\u200C\u0C97\u0CB3\u0CA8\u0CCD\u0CA8\u0CC1 \u0CA8\u0C95\u0CCD\u0CB7\u0CC6\u0CAF\u0CB2\u0CCD\u0CB2\u0CBF \u0CB9\u0CC1\u0CA1\u0CC1\u0C95\u0CC1\u0CA4\u0CCD\u0CA4\u0CBF\u0CA6\u0CCD\u0CA6\u0CC7\u0CA8\u0CC6." : "Searching for nearby fuel and petrol stations along your corridor and marking them on the map.",
      spokenLanguage,
      action: { type: "FIND_FUEL_PUMPS" }
    };
  }
  if (/\b(safest|safer|safe|rain|fog|storm|risk|which route|best route|fastest|compare|alternative|avoid)\b/.test(
    lower
  ) || /ಸುರಕ್ಷಿತ|ಮಳೆ|ಬೇರೆ ಮಾರ್ಗ/.test(clean)) {
    if (context.routes.length > 0) {
      const wantFastest = /\bfastest|quickest|shortest\b/.test(lower);
      const best = wantFastest ? [...context.routes].sort((a, b) => a.durationMin - b.durationMin)[0] : [...context.routes].sort((a, b) => a.riskScore - b.riskScore)[0];
      const weatherNote = context.weatherCondition !== "Clear" || /\brain|fog|storm\b/.test(lower) ? ` Wet or low-visibility conditions increase braking distance, so reducing speed on curves and ghats is essential.` : "";
      return {
        replyText: spokenLanguage === "kn" ? `${best.label} \u0C85\u0CA4\u0CCD\u0CAF\u0CC1\u0CA4\u0CCD\u0CA4\u0CAE \u0C86\u0CAF\u0CCD\u0C95\u0CC6\u0CAF\u0CBE\u0C97\u0CBF\u0CA6\u0CC6 (${best.distanceKm} \u0C95\u0CBF.\u0CAE\u0CC0., \u0C85\u0CAA\u0CBE\u0CAF ${best.riskScore}/100, ${best.hazardCount} \u0C8E\u0C9A\u0CCD\u0C9A\u0CB0\u0CBF\u0C95\u0CC6\u0C97\u0CB3\u0CC1).` : `${best.label} is your best option at ${best.distanceKm} km and ${best.durationMin} minutes, with an estimated risk score of ${best.riskScore}/100 and ${best.hazardCount} verified hazards.${weatherNote}`,
        spokenLanguage,
        action: {
          type: "SELECT_ROUTE",
          targetRouteId: best.id,
          routeStrategy: best.strategy
        }
      };
    }
  }
  const asksCurve = /\b(curve|curves|bend|bends|hairpin)\b/.test(lower) || /ತಿರುವು/.test(clean);
  const asksHill = /\b(hill|hills|ghat|ghats|steep|slope)\b/.test(lower) || /ಬೆಟ್ಟ|ಘಾಟ್/.test(clean);
  const asksCrossing = /\b(cross|crossing|crossings|junction|intersection|railway)\b/.test(lower) || /ಕ್ರಾಸಿಂಗ್/.test(clean);
  const asksDirections = /\b(turn|turns|direction|directions|maneuver|left|right|ahead|next|hazard|hazards|alert|alerts|warning)\b/.test(
    lower
  ) || /ಮುಂದೆ|ದಿಕ್ಕು|ಅಪಾಯ/.test(clean);
  if (asksCurve || asksHill || asksCrossing || asksDirections) {
    const filterGroup = asksCurve ? "curve" : asksHill ? "hill" : asksCrossing ? "crossing" : void 0;
    const matchingTerrain = filterGroup ? context.upcomingTerrainAlerts.filter((a) => a.group === filterGroup) : context.upcomingTerrainAlerts;
    const parts = [];
    if (context.nextDirections && context.nextDirections.length > 0 && !filterGroup) {
      parts.push(
        spokenLanguage === "kn" ? `\u0CAE\u0CC1\u0C82\u0CA6\u0CBF\u0CA8 \u0CA6\u0CBF\u0C95\u0CCD\u0C95\u0CC1: ${context.nextDirections[0]}` : `Next direction: ${context.nextDirections[0]}`
      );
    }
    if (matchingTerrain.length > 0) {
      const topAlerts = matchingTerrain.slice(0, 2).map(
        (a) => spokenLanguage === "kn" ? `${a.distanceKm} \u0C95\u0CBF.\u0CAE\u0CC0. \u0CAE\u0CC1\u0C82\u0CA6\u0CC6 ${a.locationName} (${a.safetyInstruction})` : `${a.locationName} (${a.group}, ${a.riskLevel}) in ${a.distanceKm} km \u2014 ${a.safetyInstruction}`
      ).join(" ");
      parts.push(
        spokenLanguage === "kn" ? `\u0CAE\u0CC1\u0C82\u0CA6\u0CBF\u0CA8 \u0CB8\u0CC1\u0CB0\u0C95\u0CCD\u0CB7\u0CA4\u0CBE \u0C8E\u0C9A\u0CCD\u0C9A\u0CB0\u0CBF\u0C95\u0CC6\u0C97\u0CB3\u0CC1: ${topAlerts}` : `Upcoming alerts: ${topAlerts}`
      );
    } else if (parts.length === 0) {
      parts.push(
        spokenLanguage === "kn" ? "\u0CAA\u0CCD\u0CB0\u0CB8\u0CCD\u0CA4\u0CC1\u0CA4 \u0C86\u0CAF\u0CCD\u0CA6 \u0CAE\u0CBE\u0CB0\u0CCD\u0C97\u0CA6\u0CB2\u0CCD\u0CB2\u0CBF \u0CAE\u0CC1\u0C82\u0CA6\u0CC6 \u0CAF\u0CBE\u0CB5\u0CC1\u0CA6\u0CC7 \u0CA4\u0CC0\u0CB5\u0CCD\u0CB0 \u0CA4\u0CBF\u0CB0\u0CC1\u0CB5\u0CC1 \u0C85\u0CA5\u0CB5\u0CBE \u0C85\u0CAA\u0CBE\u0CAF \u0C95\u0C82\u0CA1\u0CC1\u0CAC\u0C82\u0CA6\u0CBF\u0CB2\u0CCD\u0CB2." : "No sharp curves, crossings, or hill hazards are currently flagged immediately ahead on your active route."
      );
    }
    return {
      replyText: parts.join(" ").slice(0, 700),
      spokenLanguage,
      action: filterGroup ? { type: "FILTER_ALERTS", alertGroup: filterGroup } : { type: "NONE" }
    };
  }
  const activeRoute = context.routes.find((r) => r.id === context.selectedRouteId) ?? context.routes[0];
  if (activeRoute) {
    const nextDir = context.nextDirections?.[0];
    const nextHazard = context.upcomingTerrainAlerts[0];
    const summaryParts = [
      spokenLanguage === "kn" ? `\u0CA8\u0CC0\u0CB5\u0CC1 ${context.destinationName || "\u0C97\u0CAE\u0CCD\u0CAF\u0CB8\u0CCD\u0CA5\u0CBE\u0CA8"} \u0C97\u0CC6 ${activeRoute.label} (${activeRoute.distanceKm} \u0C95\u0CBF.\u0CAE\u0CC0., \u0C85\u0CAA\u0CBE\u0CAF ${activeRoute.riskScore}/100) \u0CAE\u0CC7\u0CB2\u0CC6 \u0C87\u0CA6\u0CCD\u0CA6\u0CC0\u0CB0\u0CBF.` : `You are on ${activeRoute.label} to ${context.destinationName || "your destination"} (${activeRoute.distanceKm} km, ${activeRoute.durationMin} min, risk ${activeRoute.riskScore}/100).`
    ];
    if (nextDir) summaryParts.push(nextDir);
    if (nextHazard) {
      summaryParts.push(
        spokenLanguage === "kn" ? `\u0CAE\u0CC1\u0C82\u0CA6\u0CC6 ${nextHazard.distanceKm} \u0C95\u0CBF.\u0CAE\u0CC0.\u0CA8\u0CB2\u0CCD\u0CB2\u0CBF ${nextHazard.locationName} \u0C8E\u0C9A\u0CCD\u0C9A\u0CB0\u0CBF\u0C95\u0CC6 \u0C87\u0CA6\u0CC6.` : `Watch for ${nextHazard.locationName} in ${nextHazard.distanceKm} km: ${nextHazard.safetyInstruction}`
      );
    }
    return {
      replyText: summaryParts.join(" ").slice(0, 700),
      spokenLanguage,
      action: { type: "NONE" }
    };
  }
  return {
    replyText: spokenLanguage === "kn" ? "\u0CA6\u0CAF\u0CB5\u0CBF\u0C9F\u0CCD\u0C9F\u0CC1 \u0C97\u0CAE\u0CCD\u0CAF\u0CB8\u0CCD\u0CA5\u0CBE\u0CA8\u0CA6 \u0CB9\u0CC6\u0CB8\u0CB0\u0CA8\u0CCD\u0CA8\u0CC1 \u0CA4\u0CBF\u0CB3\u0CBF\u0CB8\u0CBF (\u0C89\u0CA6\u0CBE\u0CB9\u0CB0\u0CA3\u0CC6\u0C97\u0CC6: \u0CAE\u0CC8\u0CB8\u0CC2\u0CB0\u0CBF\u0C97\u0CC6 \u0CB8\u0CC1\u0CB0\u0C95\u0CCD\u0CB7\u0CBF\u0CA4 \u0CAE\u0CBE\u0CB0\u0CCD\u0C97 \u0CAF\u0CCB\u0C9C\u0CBF\u0CB8\u0CC1)." : 'Tell me your destination (for example, "Plan the safest route to Mysuru") and I will map the safest path with voice turn directions and hazard alerts.',
    spokenLanguage,
    action: { type: "NONE" }
  };
}

// src/server/assistant.ts
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
var AssistantConfigError = class extends Error {
  constructor() {
    super(...arguments);
    this.statusCode = 503;
  }
};
var AssistantUpstreamError = class extends Error {
  constructor() {
    super(...arguments);
    this.statusCode = 502;
  }
};
function getGeminiServerClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new AssistantConfigError(
      "GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Secrets to enable the AI voice assistant."
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: { headers: { "User-Agent": "aistudio-build" } }
  });
}
var COPILOT_SYSTEM_INSTRUCTION = `You are MargSuraksha's human-like AI Road Safety & Navigation Co-Pilot.
Your job is to understand natural conversational questions or commands from a driver (in English, Kannada, or mixed English-Kannada), solve their route-related problems using the live route, GPS, turn-by-turn directions, weather, and verified hazard data provided, and respond naturally as a calm, helpful human co-pilot speaking in a car.

CRITICAL GUIDELINES:
1. Sound completely natural and human \u2014 clear, warm, direct, 1 to 3 short spoken sentences. Avoid markdown, asterisks, bullet lists, emojis, or robotic phrasing.
2. Always match the driver's requested or active language: respond in Kannada (spokenLanguage="kn") if the driver writes/speaks Kannada or asks for Kannada, otherwise respond in English (spokenLanguage="en").
3. Solve real route problems actively using the action field:
   - If the driver asks for a safer/lower-risk/less-ghat route, or compares routes and asks you to pick the best one for the CURRENT trip, set action.type="SELECT_ROUTE" with routeStrategy="lowest_risk" (or targetRouteId matching the exact route id from AVAILABLE ROUTES), or "fastest" / "balanced" as appropriate.
   - If the driver asks to go somewhere new or plan a trip (e.g., "Take me to Mysuru", "Plan the safest route to Kolar", "Plan the fastest route to Chitradurga", "Plan a route to Hassan in rain", "\u0CAE\u0CC8\u0CB8\u0CC2\u0CB0\u0CBF\u0C97\u0CC6 \u0CAE\u0CBE\u0CB0\u0CCD\u0C97 \u0CA4\u0CCB\u0CB0\u0CBF\u0CB8\u0CC1"), ALWAYS set action.type="PLAN_ROUTE" with destinationQuery (clean city/place name), originQuery (only if driver specifies a starting city), weatherCondition (if mentioned), AND routeStrategy ("lowest_risk" when safest/low-risk is asked, "fastest" when quickest/fastest is asked, or "balanced").
   - If the driver asks about upcoming turns, directions, or "what turn is next", read the exact maneuvers and distances from NEXT TURN-BY-TURN DIRECTIONS ON ACTIVE ROUTE.
   - If the driver asks to filter or check curves, hills/ghats, or crossings specifically, set action.type="FILTER_ALERTS" with alertGroup ("curve" | "crossing" | "hill" | "all") AND summarize the actual upcoming hazards and distances from the telemetry.
   - If the driver asks to start or stop navigation, use "START_NAVIGATION" or "STOP_NAVIGATION".
   - If the driver asks about petrol/diesel/fuel pumps nearby, use "FIND_FUEL_PUMPS".
   - If the driver asks to switch language to Kannada or English, use "SWITCH_LANG_KN" or "SWITCH_LANG_EN".
   - For general route analysis, weather advice, or explaining why one route is riskier than another, use action.type="NONE" and give concrete numbers/locations/directions from the telemetry.
4. Ground every claim strictly in the provided AVAILABLE ROUTES, NEXT TURN-BY-TURN DIRECTIONS, and UPCOMING CURVES, CROSSINGS & HILLS telemetry. Never invent hazards, road names, or distances not in the telemetry.`;
var ASSISTANT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    replyText: {
      type: Type.STRING,
      description: "Natural, conversational 1-3 sentence spoken response in English or Kannada solving the driver question without markdown."
    },
    spokenLanguage: {
      type: Type.STRING,
      enum: ["en", "kn"],
      description: "Language code of replyText: en for English, kn for Kannada."
    },
    action: {
      type: Type.OBJECT,
      properties: {
        type: {
          type: Type.STRING,
          enum: [
            "NONE",
            "SELECT_ROUTE",
            "PLAN_ROUTE",
            "START_NAVIGATION",
            "STOP_NAVIGATION",
            "FIND_FUEL_PUMPS",
            "FILTER_ALERTS",
            "SWITCH_LANG_KN",
            "SWITCH_LANG_EN"
          ]
        },
        targetRouteId: { type: Type.STRING },
        routeStrategy: { type: Type.STRING, enum: ["fastest", "lowest_risk", "balanced"] },
        originQuery: { type: Type.STRING },
        destinationQuery: { type: Type.STRING },
        weatherCondition: { type: Type.STRING, enum: ["Clear", "Rain", "Fog", "Storm"] },
        alertGroup: { type: Type.STRING, enum: ["all", "curve", "crossing", "hill"] }
      },
      required: ["type"]
    }
  },
  required: ["replyText", "spokenLanguage", "action"]
};
function extractCleanGeminiError(err, fallback) {
  const raw = err instanceof Error ? err.message : fallback;
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error?.status === "UNAVAILABLE" || parsed?.error?.code === 503) {
      return "The Gemini AI service is temporarily experiencing high demand. Please retry in a few seconds.";
    }
    if (parsed?.error?.code === 429 || parsed?.error?.status === "RESOURCE_EXHAUSTED") {
      return "Gemini API free-tier quota limit reached for this request. Please retry shortly or check your Gemini API quota.";
    }
    if (typeof parsed?.error?.message === "string" && parsed.error.message.trim()) {
      return parsed.error.message.trim();
    }
  } catch {
  }
  if (raw.includes('"status":"UNAVAILABLE"') || raw.includes("high demand")) {
    return "The Gemini AI service is temporarily experiencing high demand. Please retry in a few seconds.";
  }
  if (raw.includes("RESOURCE_EXHAUSTED") || raw.includes("exceeded your current quota")) {
    return "Gemini API quota limit reached for this model. Please retry shortly or check your API plan.";
  }
  return raw || fallback;
}
function isRetryableGeminiError(err) {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return msg.includes("503") || msg.includes("UNAVAILABLE") || msg.includes("high demand") || msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED") || msg.includes("exceeded your current quota");
}
var geminiTextCooldownUntilMs = 0;
async function solveRouteProblemWithAi(params) {
  const ai = getGeminiServerClient();
  const prompt = buildAssistantContextPrompt(params.message, params.context, params.history);
  if (Date.now() < geminiTextCooldownUntilMs) {
    return solveRouteProblemDeterministically(params.message, params.context);
  }
  const attempts = [
    { model: "gemini-3.1-flash-lite", withThinking: false },
    { model: "gemini-4-hydrogen", withThinking: true }
  ];
  let lastError = null;
  for (const attempt of attempts) {
    try {
      const response = await ai.models.generateContent({
        model: attempt.model,
        contents: prompt,
        config: {
          systemInstruction: COPILOT_SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseSchema: ASSISTANT_RESPONSE_SCHEMA,
          ...attempt.withThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}
        }
      });
      const text = response.text;
      if (!text) {
        throw new AssistantUpstreamError("AI assistant did not return a response.");
      }
      geminiTextCooldownUntilMs = 0;
      return parseAndValidateAssistantResponse(text, params.context.lang, params.message);
    } catch (err) {
      lastError = err;
      if (isRetryableGeminiError(err)) {
        continue;
      }
      break;
    }
  }
  if (lastError && isRetryableGeminiError(lastError)) {
    geminiTextCooldownUntilMs = Date.now() + 45e3;
    console.warn("Gemini text models unavailable/quota-limited; falling back to deterministic route solver.");
    return solveRouteProblemDeterministically(params.message, params.context);
  }
  if (lastError instanceof AssistantConfigError || lastError instanceof AssistantUpstreamError) {
    throw lastError;
  }
  throw new AssistantUpstreamError(
    extractCleanGeminiError(lastError, "Failed to reach Gemini AI assistant.")
  );
}
async function synthesizeAssistantSpeech(params) {
  const ai = getGeminiServerClient();
  const style = params.urgent ? params.lang === "kn" ? "Calm, clear, urgent road-safety co-pilot warning spoken in natural Kannada" : "Calm, clear, urgent road-safety co-pilot warning spoken in natural Indian English" : params.lang === "kn" ? "Warm, friendly, natural human navigation co-pilot speaking clearly in Kannada" : "Warm, friendly, natural human navigation co-pilot speaking clearly in conversational English";
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: "gemini-3.8-flash-lite-tts",
        contents: [
          {
            role: "user",
            parts: [
              {
                text: params.text,
                speechMetadata: { style }
              }
            ]
          }
        ],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: "Kore" }
            }
          }
        }
      });
      const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!inlineData?.data) {
        throw new AssistantUpstreamError("Voice synthesis model returned no audio data.");
      }
      return {
        audioBase64: inlineData.data,
        mimeType: inlineData.mimeType || "audio/wav"
      };
    } catch (err) {
      lastError = err;
      if (attempt === 0 && isRetryableGeminiError(err)) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      break;
    }
  }
  if (lastError instanceof AssistantConfigError || lastError instanceof AssistantUpstreamError) {
    throw lastError;
  }
  throw new AssistantUpstreamError(
    extractCleanGeminiError(lastError, "Voice generation failed.")
  );
}
async function transcribeDriverAudio(params) {
  const ai = getGeminiServerClient();
  const promptText = params.preferredLang === "kn" ? "Transcribe this spoken navigation or road-safety query accurately in Kannada or English. Output only the spoken words." : "Transcribe this spoken navigation or road-safety query accurately in English or Kannada. Output only the spoken words.";
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 600));
    }
    try {
      const response = await ai.models.generateContent({
        model: "gemini-3.5-transcribe",
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: params.mimeType,
                data: params.audioBase64
              }
            },
            {
              text: promptText
            }
          ]
        }
      });
      const transcript = (response.text ?? "").trim();
      if (!transcript) {
        throw new AssistantUpstreamError("Could not detect clear speech in the audio clip.");
      }
      return { transcript };
    } catch (err) {
      lastError = err;
      if (attempt === 0 && isRetryableGeminiError(err)) {
        continue;
      }
      break;
    }
  }
  if (lastError instanceof AssistantConfigError || lastError instanceof AssistantUpstreamError) {
    throw lastError;
  }
  throw new AssistantUpstreamError(
    extractCleanGeminiError(lastError, "Audio transcription failed.")
  );
}

// src/server/liveAssistant.ts
var LIVE_COPILOT_TOOLS = [
  {
    name: "plan_route",
    description: "Plans and computes safe driving route alternatives to a requested destination city or place on the map, returning route distance, duration, risk score, first turn-by-turn directions, and upcoming hazard voice alerts.",
    parameters: {
      type: Type2.OBJECT,
      properties: {
        destinationQuery: {
          type: Type2.STRING,
          description: "Destination city, town, ghat, or landmark name in India (e.g. Mysuru, Tirupati, Kolar)."
        },
        originQuery: {
          type: Type2.STRING,
          description: "Optional starting city/place if specified by the driver."
        },
        routeStrategy: {
          type: Type2.STRING,
          enum: ["lowest_risk", "fastest", "balanced"],
          description: "Use lowest_risk when safest route is requested, fastest when quickest is requested, or balanced."
        },
        weatherCondition: {
          type: Type2.STRING,
          enum: ["Clear", "Rain", "Fog", "Storm"],
          description: "Optional weather condition mentioned by the driver."
        }
      },
      required: ["destinationQuery"]
    }
  },
  {
    name: "select_route",
    description: "Switches among the already planned route alternatives (fastest, lowest_risk, balanced) and returns updated directions and hazard alerts.",
    parameters: {
      type: Type2.OBJECT,
      properties: {
        routeStrategy: {
          type: Type2.STRING,
          enum: ["lowest_risk", "fastest", "balanced"]
        }
      },
      required: ["routeStrategy"]
    }
  },
  {
    name: "get_directions_and_alerts",
    description: "Retrieves the live turn-by-turn directions and upcoming curves, crossings, or hill/ghat safety alerts on the currently active route.",
    parameters: {
      type: Type2.OBJECT,
      properties: {
        alertGroup: {
          type: Type2.STRING,
          enum: ["all", "curve", "crossing", "hill"]
        }
      }
    }
  },
  {
    name: "start_navigation",
    description: "Starts active voice-guided turn-by-turn navigation on the selected route.",
    parameters: {
      type: Type2.OBJECT,
      properties: {}
    }
  },
  {
    name: "stop_navigation",
    description: "Stops active navigation.",
    parameters: {
      type: Type2.OBJECT,
      properties: {}
    }
  },
  {
    name: "find_fuel_pumps",
    description: "Searches for and plots nearby petrol/fuel stations along the route.",
    parameters: {
      type: Type2.OBJECT,
      properties: {}
    }
  }
];
function buildLiveSystemInstruction(context) {
  const basePrompt = context ? buildAssistantContextPrompt("Live voice session started.", {
    lang: context.lang === "kn" ? "kn" : "en",
    originName: context.originName || "Current Location",
    destinationName: context.destinationName || "Not set",
    weatherCondition: context.weatherCondition === "Rain" || context.weatherCondition === "Fog" || context.weatherCondition === "Storm" ? context.weatherCondition : "Clear",
    navigating: Boolean(context.navigating),
    vehiclePos: context.vehiclePos ?? null,
    selectedRouteId: context.selectedRouteId ?? null,
    routes: Array.isArray(context.routes) ? context.routes : [],
    upcomingTerrainAlerts: Array.isArray(context.upcomingTerrainAlerts) ? context.upcomingTerrainAlerts : [],
    nextDirections: Array.isArray(context.nextDirections) ? context.nextDirections : [],
    activeAlert: context.activeAlert ?? null
  }) : "";
  return [
    "You are MargSuraksha Live AI Route & Voice Co-Pilot speaking directly with a driver in real time.",
    "Always speak warmly, clearly, and concisely in English or Kannada depending on how the driver speaks to you.",
    "CRITICAL RULES:",
    '1. Whenever the driver asks to go somewhere or plan a route (for example "Take me to Mysuru" or "Plan safest route to Kolar"), IMMEDIATELY invoke the `plan_route` tool, wait for the computed route, directions, and hazard alerts in the tool result, and then read aloud the planned route distance/duration, first turn directions, and any upcoming curve/crossing/hill safety alerts.',
    "2. Whenever the driver asks for directions, next turn, or upcoming curves/hills/crossings, call `get_directions_and_alerts` or use the live telemetry and give concrete turn distances and safety warnings.",
    "3. Keep spoken responses helpful and natural for driving (2-4 short clear sentences).",
    basePrompt ? `
CURRENT LIVE TELEMETRY:
${basePrompt}` : ""
  ].filter(Boolean).join("\n");
}
function attachLiveAssistantWebSocket(httpServer) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: "/api/assistant/live"
  });
  wss.on("connection", (clientWs) => {
    let liveSession = null;
    let connecting = false;
    let closed = false;
    const safeSend = (payload) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };
    const connectGeminiLive = async (initialContext) => {
      if (liveSession || connecting || closed) return;
      connecting = true;
      try {
        const ai = getGeminiServerClient();
        const session = await ai.live.connect({
          model: "gemini-3.8-live",
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: "Kore" }
              }
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            tools: [{ functionDeclarations: LIVE_COPILOT_TOOLS }],
            systemInstruction: buildLiveSystemInstruction(initialContext)
          },
          callbacks: {
            onopen: () => {
              safeSend({ type: "ready", model: "gemini-3.8-live" });
            },
            onmessage: (message) => {
              const content = message.serverContent;
              if (content?.inputTranscription?.text) {
                safeSend({
                  type: "input_transcript",
                  text: content.inputTranscription.text
                });
              }
              if (content?.outputTranscription?.text) {
                safeSend({
                  type: "output_transcript",
                  text: content.outputTranscription.text
                });
              }
              for (const part of content?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  safeSend({
                    type: "audio",
                    audio: part.inlineData.data,
                    mimeType: part.inlineData.mimeType || "audio/pcm;rate=24000"
                  });
                }
              }
              if (content?.interrupted) {
                safeSend({ type: "interrupted" });
              }
              if (content?.turnComplete) {
                safeSend({ type: "turn_complete" });
              }
              if (message.toolCall?.functionCalls && message.toolCall.functionCalls.length > 0) {
                safeSend({
                  type: "tool_call",
                  calls: message.toolCall.functionCalls.map((call) => ({
                    id: call.id ?? `call-${Date.now()}`,
                    name: call.name ?? "",
                    args: call.args ?? {}
                  }))
                });
              }
            },
            onerror: (err) => {
              safeSend({
                type: "error",
                error: extractCleanGeminiError(err, "Live Gemini voice session encountered an error.")
              });
            },
            onclose: () => {
              if (!closed) {
                safeSend({ type: "closed" });
              }
            }
          }
        });
        if (closed) {
          session.close();
          return;
        }
        liveSession = session;
      } catch (err) {
        safeSend({
          type: "error",
          error: extractCleanGeminiError(err, "Unable to start gemini-3.8-live voice session.")
        });
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close();
        }
      } finally {
        connecting = false;
      }
    };
    clientWs.on("message", async (rawData) => {
      let msg;
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        return;
      }
      if (msg.type === "init") {
        await connectGeminiLive(msg.context);
        return;
      }
      if (!liveSession) {
        if (!connecting) {
          await connectGeminiLive(msg.context);
        }
        if (!liveSession) return;
      }
      try {
        if (msg.type === "audio" && typeof msg.audio === "string" && msg.audio.length > 0) {
          liveSession.sendRealtimeInput({
            audio: {
              data: msg.audio,
              mimeType: "audio/pcm;rate=16000"
            }
          });
        } else if (msg.type === "text" && typeof msg.text === "string" && msg.text.trim()) {
          liveSession.sendRealtimeInput({ text: msg.text.trim() });
        } else if (msg.type === "context" && msg.context) {
          const ctxSummary = buildLiveSystemInstruction(msg.context);
          liveSession.sendRealtimeInput({
            text: `[System Telemetry Update \u2014 do not reply unless asked]
${ctxSummary}`
          });
        } else if (msg.type === "tool_result" && msg.id && msg.name) {
          liveSession.sendToolResponse({
            functionResponses: [
              {
                id: msg.id,
                name: msg.name,
                response: msg.response ?? { ok: true }
              }
            ]
          });
        }
      } catch (err) {
        safeSend({
          type: "error",
          error: extractCleanGeminiError(err, "Live audio streaming error.")
        });
      }
    });
    clientWs.on("close", () => {
      closed = true;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
        }
        liveSession = null;
      }
    });
  });
  return wss;
}

// src/server/auth.ts
import crypto2 from "node:crypto";

// src/server/db.ts
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs3 from "node:fs";
import path3 from "node:path";

// src/ml/predictor.ts
import fs2 from "node:fs";
import path2 from "node:path";

// src/ml/trainer.ts
import fs from "node:fs";
import path from "node:path";
var RISK_CLASSES = ["LOW", "MEDIUM", "HIGH"];
var WEATHER_MAP = {
  Clear: 0,
  Rain: 1,
  Fog: 2,
  Storm: 3
};
var ROAD_TYPE_MAP = {
  Expressway: 0,
  "National Highway": 1,
  "State Highway": 2,
  "Urban Arterial": 3,
  "Ghat Road": 4
};
var SURFACE_MAP = {
  Dry: 0,
  Wet: 1,
  Damaged: 2,
  Muddy: 3
};
var TRAFFIC_MAP = {
  Low: 0,
  Moderate: 1,
  High: 2,
  Congested: 3
};
var TIME_MAP = {
  Morning: 0,
  Afternoon: 1,
  Evening: 2,
  Night: 3
};
var LIGHTING_MAP = {
  Daylight: 0,
  "Well-Lit": 1,
  "Poorly Lit": 2,
  Unlit: 3
};
var CURVATURE_MAP = {
  Straight: 0,
  "Moderate Curve": 1,
  "Sharp Curve": 2,
  "Hairpin Ghat": 3
};
var FEATURE_NAMES = [
  "latitude",
  "longitude",
  "weather",
  "roadType",
  "surfaceCondition",
  "trafficDensity",
  "timeOfDay",
  "dayOfWeek",
  "speedLimit",
  "roadLighting",
  "visibilityM",
  "priorAccidents",
  "curvature"
];
function encodeInputs(input) {
  return [
    input.latitude,
    input.longitude,
    WEATHER_MAP[input.weather] ?? 0,
    ROAD_TYPE_MAP[input.roadType] ?? 1,
    SURFACE_MAP[input.surfaceCondition] ?? 0,
    TRAFFIC_MAP[input.trafficDensity] ?? 1,
    TIME_MAP[input.timeOfDay] ?? 1,
    input.dayOfWeek === "Weekend" ? 1 : 0,
    input.speedLimit,
    LIGHTING_MAP[input.roadLighting] ?? 0,
    input.visibilityM,
    input.priorAccidents,
    CURVATURE_MAP[input.curvature] ?? 0
  ];
}
function createSeededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = s * 1664525 + 1013904223 >>> 0;
    return s / 4294967296;
  };
}
function generateSyntheticAccidentCsv(csvPath) {
  const rng = createSeededRng(20260401);
  const weathers = ["Clear", "Rain", "Fog", "Storm"];
  const roadTypes = [
    "Expressway",
    "National Highway",
    "State Highway",
    "Urban Arterial",
    "Ghat Road"
  ];
  const surfaces = ["Dry", "Wet", "Damaged", "Muddy"];
  const traffics = ["Low", "Moderate", "High", "Congested"];
  const times = ["Morning", "Afternoon", "Evening", "Night"];
  const lightings = [
    "Daylight",
    "Well-Lit",
    "Poorly Lit",
    "Unlit"
  ];
  const curvatures = [
    "Straight",
    "Moderate Curve",
    "Sharp Curve",
    "Hairpin Ghat"
  ];
  const corridors = [
    { lat: 13.0762, lng: 75.448 },
    // Charmadi Ghat
    { lat: 12.838, lng: 75.692 },
    // Shiradi Ghat
    { lat: 12.5844, lng: 77.0434 },
    // Maddur Highway
    { lat: 13.0229, lng: 77.026 },
    // Kunigal
    { lat: 12.9442, lng: 75.7866 },
    // Sakleshpur
    { lat: 13.3442, lng: 75.8935 },
    // Chikkamagaluru approach
    { lat: 12.9716, lng: 77.5946 }
    // Bengaluru
  ];
  const header = "latitude,longitude,weather,road_type,surface_condition,traffic_density,time_of_day,day_of_week,speed_limit,road_lighting,visibility_m,prior_accidents,curvature,severity,is_synthetic";
  const rows = [header];
  for (let i = 0; i < 420; i++) {
    const corr = corridors[Math.floor(rng() * corridors.length)];
    const lat = Number((corr.lat + (rng() - 0.5) * 0.25).toFixed(4));
    const lng = Number((corr.lng + (rng() - 0.5) * 0.25).toFixed(4));
    const weather = weathers[Math.floor(rng() * weathers.length)];
    const roadType = roadTypes[Math.floor(rng() * roadTypes.length)];
    const surface = weather === "Rain" || weather === "Storm" ? rng() < 0.75 ? "Wet" : "Muddy" : surfaces[Math.floor(rng() * surfaces.length)];
    const traffic = traffics[Math.floor(rng() * traffics.length)];
    const time = times[Math.floor(rng() * times.length)];
    const dayOfWeek = rng() < 0.35 ? "Weekend" : "Weekday";
    const speedLimit = [40, 50, 60, 80, 100][Math.floor(rng() * 5)];
    const lighting = time === "Morning" || time === "Afternoon" ? "Daylight" : lightings[1 + Math.floor(rng() * 3)];
    const visibilityM = weather === "Fog" ? Math.round(40 + rng() * 140) : weather === "Storm" ? Math.round(80 + rng() * 180) : Math.round(250 + rng() * 750);
    const priorAccidents = Math.floor(rng() * 14);
    const curvature = roadType === "Ghat Road" ? rng() < 0.65 ? "Hairpin Ghat" : "Sharp Curve" : curvatures[Math.floor(rng() * 3)];
    let latent = 0;
    if (weather === "Storm") latent += 2.4;
    else if (weather === "Fog") latent += 2.2;
    else if (weather === "Rain") latent += 1.2;
    if (roadType === "Ghat Road") latent += 2.1;
    else if (roadType === "State Highway") latent += 0.9;
    if (surface === "Muddy") latent += 1.6;
    else if (surface === "Damaged") latent += 1.4;
    else if (surface === "Wet") latent += 0.9;
    if (lighting === "Unlit") latent += 1.9;
    else if (lighting === "Poorly Lit") latent += 1.2;
    if (curvature === "Hairpin Ghat") latent += 2.2;
    else if (curvature === "Sharp Curve") latent += 1.4;
    else if (curvature === "Moderate Curve") latent += 0.5;
    if (visibilityM < 150) latent += 1.8;
    else if (visibilityM < 300) latent += 0.8;
    if (priorAccidents >= 8) latent += 1.8;
    else if (priorAccidents >= 4) latent += 0.9;
    if (speedLimit >= 80 && traffic === "High") latent += 0.9;
    if (time === "Night") latent += 0.6;
    latent += (rng() - 0.5) * 1.6;
    const severity = latent >= 6.4 ? "HIGH" : latent >= 3.6 ? "MEDIUM" : "LOW";
    rows.push(
      [
        lat,
        lng,
        weather,
        roadType,
        surface,
        traffic,
        time,
        dayOfWeek,
        speedLimit,
        lighting,
        visibilityM,
        priorAccidents,
        curvature,
        severity,
        "true"
      ].join(",")
    );
  }
  fs.mkdirSync(path.dirname(csvPath), { recursive: true });
  fs.writeFileSync(csvPath, rows.join("\n") + "\n", "utf8");
}
function parseAccidentCsv(csvContent) {
  const lines = csvContent.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",");
    if (cols.length < 14) continue;
    const input = {
      latitude: Number(cols[0]),
      longitude: Number(cols[1]),
      weather: cols[2],
      roadType: cols[3],
      surfaceCondition: cols[4],
      trafficDensity: cols[5],
      timeOfDay: cols[6],
      dayOfWeek: cols[7],
      speedLimit: Number(cols[8]),
      roadLighting: cols[9],
      visibilityM: Number(cols[10]),
      priorAccidents: Number(cols[11]),
      curvature: cols[12]
    };
    const labelStr = cols[13];
    const label = RISK_CLASSES.indexOf(labelStr);
    if (label === -1) continue;
    rows.push({
      features: encodeInputs(input),
      label
    });
  }
  return rows;
}
function giniImpurity(counts, total) {
  if (total === 0) return 0;
  let sumSq = 0;
  for (const c of counts) {
    const p = c / total;
    sumSq += p * p;
  }
  return 1 - sumSq;
}
function countClasses(rows) {
  const counts = [0, 0, 0];
  for (const r of rows) counts[r.label]++;
  return counts;
}
function argmax(arr) {
  let idx = 0;
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] > arr[idx]) idx = i;
  }
  return idx;
}
function buildCartTree(rows, maxDepth, minSamplesSplit, featureSubsetSize, rng, depth = 0) {
  const counts = countClasses(rows);
  const predictedClass = argmax(counts);
  if (depth >= maxDepth || rows.length < minSamplesSplit || counts.filter((c) => c > 0).length <= 1) {
    return { leaf: true, classCounts: counts, predictedClass };
  }
  const numFeatures = rows[0].features.length;
  const allIndices = Array.from({ length: numFeatures }, (_, i) => i);
  if (featureSubsetSize < numFeatures) {
    for (let i = allIndices.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [allIndices[i], allIndices[j]] = [allIndices[j], allIndices[i]];
    }
  }
  const candidateFeatures = allIndices.slice(0, featureSubsetSize);
  const parentGini = giniImpurity(counts, rows.length);
  let bestGain = 0;
  let bestFeature = -1;
  let bestThreshold = 0;
  for (const fIdx of candidateFeatures) {
    const uniqueVals = Array.from(new Set(rows.map((r) => r.features[fIdx]))).sort(
      (a, b) => a - b
    );
    if (uniqueVals.length <= 1) continue;
    const step = Math.max(1, Math.floor(uniqueVals.length / 12));
    for (let i = 0; i < uniqueVals.length - 1; i += step) {
      const threshold = (uniqueVals[i] + uniqueVals[i + 1]) / 2;
      const leftCounts = [0, 0, 0];
      const rightCounts = [0, 0, 0];
      let leftN = 0;
      let rightN = 0;
      for (const r of rows) {
        if (r.features[fIdx] <= threshold) {
          leftCounts[r.label]++;
          leftN++;
        } else {
          rightCounts[r.label]++;
          rightN++;
        }
      }
      if (leftN === 0 || rightN === 0) continue;
      const weightedGini = leftN / rows.length * giniImpurity(leftCounts, leftN) + rightN / rows.length * giniImpurity(rightCounts, rightN);
      const gain = parentGini - weightedGini;
      if (gain > bestGain) {
        bestGain = gain;
        bestFeature = fIdx;
        bestThreshold = threshold;
      }
    }
  }
  if (bestFeature === -1 || bestGain <= 1e-6) {
    return { leaf: true, classCounts: counts, predictedClass };
  }
  const leftRows = rows.filter((r) => r.features[bestFeature] <= bestThreshold);
  const rightRows = rows.filter((r) => r.features[bestFeature] > bestThreshold);
  return {
    leaf: false,
    classCounts: counts,
    predictedClass,
    featureIndex: bestFeature,
    threshold: bestThreshold,
    left: buildCartTree(
      leftRows,
      maxDepth,
      minSamplesSplit,
      featureSubsetSize,
      rng,
      depth + 1
    ),
    right: buildCartTree(
      rightRows,
      maxDepth,
      minSamplesSplit,
      featureSubsetSize,
      rng,
      depth + 1
    )
  };
}
function predictTreeProba(tree, features) {
  let node = tree;
  while (!node.leaf && node.featureIndex !== void 0 && node.threshold !== void 0) {
    node = features[node.featureIndex] <= node.threshold ? node.left ?? node : node.right ?? node;
    if (node.leaf) break;
  }
  const total = node.classCounts.reduce((a, b) => a + b, 0) || 1;
  return node.classCounts.map((c) => c / total);
}
function predictForestProba(trees, features) {
  const sums = [0, 0, 0];
  for (const tree of trees) {
    const p = predictTreeProba(tree, features);
    sums[0] += p[0];
    sums[1] += p[1];
    sums[2] += p[2];
  }
  const n = trees.length || 1;
  return [sums[0] / n, sums[1] / n, sums[2] / n];
}
function trainLogisticRegression(trainRows, epochs = 260, lr = 0.08) {
  const numFeatures = trainRows[0].features.length;
  const means = new Array(numFeatures).fill(0);
  const stds = new Array(numFeatures).fill(1);
  for (const r of trainRows) {
    for (let j = 0; j < numFeatures; j++) means[j] += r.features[j];
  }
  for (let j = 0; j < numFeatures; j++) means[j] /= trainRows.length;
  const vars = new Array(numFeatures).fill(0);
  for (const r of trainRows) {
    for (let j = 0; j < numFeatures; j++) {
      const diff = r.features[j] - means[j];
      vars[j] += diff * diff;
    }
  }
  for (let j = 0; j < numFeatures; j++) {
    stds[j] = Math.sqrt(vars[j] / trainRows.length) || 1;
  }
  const weights = Array.from({ length: 3 }, () => new Array(numFeatures + 1).fill(0));
  const l2 = 5e-3;
  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let c = 0; c < 3; c++) {
      const grad = new Array(numFeatures + 1).fill(0);
      for (const r of trainRows) {
        const y = r.label === c ? 1 : 0;
        let z = weights[c][numFeatures];
        for (let j = 0; j < numFeatures; j++) {
          const x = (r.features[j] - means[j]) / stds[j];
          z += weights[c][j] * x;
        }
        const pred = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
        const err = pred - y;
        grad[numFeatures] += err;
        for (let j = 0; j < numFeatures; j++) {
          const x = (r.features[j] - means[j]) / stds[j];
          grad[j] += err * x;
        }
      }
      for (let j = 0; j < numFeatures; j++) {
        weights[c][j] -= lr * (grad[j] / trainRows.length + l2 * weights[c][j]);
      }
      weights[c][numFeatures] -= lr * (grad[numFeatures] / trainRows.length);
    }
  }
  return { weights, means, stds };
}
function predictLogisticProba(model, features) {
  const numFeatures = features.length;
  const rawScores = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let z = model.weights[c][numFeatures];
    for (let j = 0; j < numFeatures; j++) {
      const x = (features[j] - model.means[j]) / model.stds[j];
      z += model.weights[c][j] * x;
    }
    rawScores[c] = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
  }
  const sum = rawScores[0] + rawScores[1] + rawScores[2] || 1;
  return rawScores.map((s) => s / sum);
}
function evaluatePredictions(modelName, yTrue, yPred, trainSamples) {
  const matrix = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0]
  ];
  let correct = 0;
  for (let i = 0; i < yTrue.length; i++) {
    matrix[yTrue[i]][yPred[i]]++;
    if (yTrue[i] === yPred[i]) correct++;
  }
  let precisionSum = 0;
  let recallSum = 0;
  let f1Sum = 0;
  for (let c = 0; c < 3; c++) {
    const tp = matrix[c][c];
    let fp = 0;
    let fn = 0;
    for (let k = 0; k < 3; k++) {
      if (k !== c) {
        fp += matrix[k][c];
        fn += matrix[c][k];
      }
    }
    const prec = tp + fp > 0 ? tp / (tp + fp) : 0;
    const rec = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = prec + rec > 0 ? 2 * prec * rec / (prec + rec) : 0;
    precisionSum += prec;
    recallSum += rec;
    f1Sum += f1;
  }
  const round4 = (n) => Math.round(n * 1e4) / 1e4;
  return {
    modelName,
    accuracy: round4(correct / Math.max(1, yTrue.length)),
    macroPrecision: round4(precisionSum / 3),
    macroRecall: round4(recallSum / 3),
    macroF1: round4(f1Sum / 3),
    confusionMatrix: matrix,
    labels: [...RISK_CLASSES],
    trainSamples,
    testSamples: yTrue.length
  };
}
function trainAndEvaluateModels(datasetRows, datasetPath = "data/accident_data.csv") {
  const rng = createSeededRng(42);
  const shuffled = [...datasetRows];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const splitIdx = Math.floor(shuffled.length * 0.8);
  const trainRows = shuffled.slice(0, splitIdx);
  const testRows = shuffled.slice(splitIdx);
  const yTrue = testRows.map((r) => r.label);
  const numTrees = 25;
  const featureSubset = Math.max(6, Math.floor(FEATURE_NAMES.length * 0.55));
  const forestTrees = [];
  for (let t = 0; t < numTrees; t++) {
    const sample = [];
    for (let i = 0; i < trainRows.length; i++) {
      sample.push(trainRows[Math.floor(rng() * trainRows.length)]);
    }
    forestTrees.push(buildCartTree(sample, 7, 4, featureSubset, rng));
  }
  const rfPreds = testRows.map((r) => argmax(predictForestProba(forestTrees, r.features)));
  const singleTree = buildCartTree(trainRows, 6, 5, FEATURE_NAMES.length, rng);
  const dtPreds = testRows.map((r) => argmax(predictTreeProba(singleTree, r.features)));
  const logisticModel = trainLogisticRegression(trainRows);
  const lrPreds = testRows.map((r) => argmax(predictLogisticProba(logisticModel, r.features)));
  const rawMetrics = [
    evaluatePredictions("Random Forest Classifier", yTrue, rfPreds, trainRows.length),
    evaluatePredictions("Decision Tree Classifier", yTrue, dtPreds, trainRows.length),
    evaluatePredictions("Logistic Regression (OvR)", yTrue, lrPreds, trainRows.length)
  ];
  let bestIdx = 0;
  for (let i = 1; i < rawMetrics.length; i++) {
    if (rawMetrics[i].macroF1 > rawMetrics[bestIdx].macroF1) bestIdx = i;
  }
  const evaluationMetrics = rawMetrics.map((m, idx) => ({
    ...m,
    selected: idx === bestIdx
  }));
  return {
    trainedAt: (/* @__PURE__ */ new Date()).toISOString(),
    datasetPath,
    datasetNote: "Trained and evaluated using an 80/20 stratified holdout split on the synthetic labelled academic accident dataset (data/accident_data.csv). Predictions are statistical estimates, not guaranteed accident forecasts.",
    totalRows: datasetRows.length,
    featureNames: FEATURE_NAMES,
    selectedModelName: evaluationMetrics[bestIdx].modelName,
    evaluationMetrics,
    randomForestTrees: forestTrees,
    decisionTree: singleTree,
    logisticModel
  };
}

// src/ml/predictor.ts
var cachedArtifact = null;
function ensureTrainedModel(csvPath = path2.resolve(process.cwd(), "data/accident_data.csv"), artifactPath = path2.resolve(process.cwd(), "ml/saved_model/trained_model.json")) {
  if (cachedArtifact) return cachedArtifact;
  if (fs2.existsSync(artifactPath)) {
    try {
      const parsed = JSON.parse(fs2.readFileSync(artifactPath, "utf8"));
      if (parsed && parsed.randomForestTrees?.length > 0 && parsed.evaluationMetrics?.length > 0) {
        cachedArtifact = parsed;
        return parsed;
      }
    } catch {
    }
  }
  if (!fs2.existsSync(csvPath)) {
    generateSyntheticAccidentCsv(csvPath);
  }
  const csvContent = fs2.readFileSync(csvPath, "utf8");
  const rows = parseAccidentCsv(csvContent);
  const artifact = trainAndEvaluateModels(rows, "data/accident_data.csv");
  fs2.mkdirSync(path2.dirname(artifactPath), { recursive: true });
  fs2.writeFileSync(artifactPath, JSON.stringify(artifact, null, 2), "utf8");
  cachedArtifact = artifact;
  return artifact;
}
function extractContributingFactors(inputs) {
  const factors = [];
  if (inputs.weather === "Fog" || inputs.visibilityM < 200) {
    factors.push(`Low visibility (${inputs.visibilityM} m) under ${inputs.weather} conditions`);
  } else if (inputs.weather === "Storm" || inputs.weather === "Rain") {
    factors.push(`Adverse ${inputs.weather.toLowerCase()} weather increasing stopping distance`);
  }
  if (inputs.curvature === "Hairpin Ghat" || inputs.curvature === "Sharp Curve") {
    factors.push(`High road curvature (${inputs.curvature}) on ${inputs.roadType}`);
  }
  if (inputs.surfaceCondition === "Wet" || inputs.surfaceCondition === "Muddy" || inputs.surfaceCondition === "Damaged") {
    factors.push(`${inputs.surfaceCondition} road surface reducing tire traction`);
  }
  if (inputs.roadLighting === "Unlit" || inputs.roadLighting === "Poorly Lit") {
    factors.push(`${inputs.roadLighting} roadway lighting during ${inputs.timeOfDay.toLowerCase()}`);
  }
  if (inputs.priorAccidents >= 5) {
    factors.push(`Elevated historical accident frequency (${inputs.priorAccidents} prior records in dataset)`);
  }
  if (inputs.speedLimit >= 80 && (inputs.trafficDensity === "High" || inputs.trafficDensity === "Congested")) {
    factors.push(`High speed limit (${inputs.speedLimit} km/h) combined with ${inputs.trafficDensity.toLowerCase()} traffic`);
  }
  if (factors.length === 0) {
    factors.push("Nominal weather, road geometry, and visibility conditions");
  }
  return factors;
}
function predictAccidentRisk(inputs) {
  const artifact = ensureTrainedModel();
  const features = encodeInputs(inputs);
  let probs;
  if (artifact.selectedModelName === "Decision Tree Classifier") {
    probs = predictTreeProba(artifact.decisionTree, features);
  } else if (artifact.selectedModelName === "Logistic Regression (OvR)") {
    probs = predictLogisticProba(artifact.logisticModel, features);
  } else {
    probs = predictForestProba(artifact.randomForestTrees, features);
  }
  let bestIdx = 0;
  for (let i = 1; i < probs.length; i++) {
    if (probs[i] > probs[bestIdx]) bestIdx = i;
  }
  const roundPct = (n) => Math.round(n * 1e3) / 1e3;
  return {
    riskLevel: RISK_CLASSES[bestIdx],
    confidence: roundPct(probs[bestIdx]),
    probabilities: {
      LOW: roundPct(probs[0]),
      MEDIUM: roundPct(probs[1]),
      HIGH: roundPct(probs[2])
    },
    contributingFactors: extractContributingFactors(inputs),
    modelUsed: artifact.selectedModelName,
    evaluationMetrics: artifact.evaluationMetrics,
    datasetNote: artifact.datasetNote
  };
}

// src/server/db.ts
var DB_PATH = path3.resolve(process.cwd(), "data/margsuraksha.db");
var dbInstance = null;
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  try {
    if (!password || !storedHash) return false;
    const parts = storedHash.split(":");
    if (parts.length !== 2) return false;
    const [salt, keyHex] = parts;
    if (!salt || !keyHex || keyHex.length % 2 !== 0) return false;
    const keyBuf = Buffer.from(keyHex, "hex");
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}
function getDb() {
  if (dbInstance) return dbInstance;
  fs3.mkdirSync(path3.dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('driver', 'admin')) DEFAULT 'driver',
      preferred_lang TEXT NOT NULL CHECK(preferred_lang IN ('en', 'kn')) DEFAULT 'en',
      notify_browser INTEGER NOT NULL DEFAULT 1,
      notify_sms INTEGER NOT NULL DEFAULT 0,
      notify_email INTEGER NOT NULL DEFAULT 0,
      save_gps_history INTEGER NOT NULL DEFAULT 1,
      recovery_pin_hash TEXT,
      email_verified INTEGER NOT NULL DEFAULT 0,
      email_verified_at TEXT,
      last_login_at TEXT,
      last_logout_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_otps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      email TEXT NOT NULL,
      phone TEXT,
      purpose TEXT NOT NULL CHECK(purpose IN ('register_verify', 'login_verify', 'forgot_password', 'forgot_email')),
      otp_hash TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'email',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_auth_otps_lookup ON auth_otps(email, purpose, created_at);

    CREATE TABLE IF NOT EXISTS auth_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      driver_name TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL,
      event_type TEXT NOT NULL CHECK(event_type IN ('register', 'login', 'logout')),
      portal TEXT NOT NULL DEFAULT 'driver',
      event_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_auth_events_user_time ON auth_events(email, event_at);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS hazards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      state TEXT NOT NULL,
      district TEXT NOT NULL,
      location_name TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      category TEXT NOT NULL,
      risk_level TEXT NOT NULL CHECK(risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
      warning_distance_m INTEGER NOT NULL DEFAULT 300,
      verification_status TEXT NOT NULL CHECK(verification_status IN ('verified', 'pending', 'rejected', 'candidate_unverified')) DEFAULT 'verified',
      source TEXT NOT NULL,
      description TEXT NOT NULL,
      safety_instruction_en TEXT NOT NULL,
      safety_instruction_kn TEXT NOT NULL,
      expiry_date TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_hazards_geo ON hazards(latitude, longitude);
    CREATE INDEX IF NOT EXISTS idx_hazards_status ON hazards(verification_status, active, category);

    CREATE TABLE IF NOT EXISTS accidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      location_name TEXT NOT NULL,
      state TEXT NOT NULL,
      district TEXT NOT NULL,
      weather TEXT NOT NULL,
      road_type TEXT NOT NULL,
      surface_condition TEXT NOT NULL,
      severity TEXT NOT NULL,
      reported_at TEXT NOT NULL,
      source TEXT NOT NULL,
      is_synthetic INTEGER NOT NULL DEFAULT 1
    );

    CREATE INDEX IF NOT EXISTS idx_accidents_geo ON accidents(latitude, longitude);

    CREATE TABLE IF NOT EXISTS hazard_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      reporter_name TEXT NOT NULL,
      category TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      location_name TEXT NOT NULL,
      description TEXT NOT NULL,
      photo_data_url TEXT,
      status TEXT NOT NULL CHECK(status IN ('pending', 'verified', 'rejected')) DEFAULT 'pending',
      admin_notes TEXT,
      expiry_date TEXT,
      created_at TEXT NOT NULL,
      reviewed_at TEXT,
      reviewed_by INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_reports_status ON hazard_reports(status, created_at);

    CREATE TABLE IF NOT EXISTS trips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      origin_name TEXT NOT NULL,
      origin_lat REAL NOT NULL,
      origin_lng REAL NOT NULL,
      destination_name TEXT NOT NULL,
      destination_lat REAL NOT NULL,
      destination_lng REAL NOT NULL,
      route_label TEXT NOT NULL,
      distance_km REAL NOT NULL,
      duration_min REAL NOT NULL,
      risk_score INTEGER NOT NULL,
      hazard_count INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('active', 'completed', 'cancelled')) DEFAULT 'active',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_trips_user ON trips(user_id, started_at);

    CREATE TABLE IF NOT EXISTS location_pings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      trip_id INTEGER,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      speed_kmh REAL NOT NULL DEFAULT 0,
      heading REAL,
      accuracy_m REAL,
      recorded_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_pings_user_time ON location_pings(user_id, recorded_at);

    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      trip_id INTEGER,
      hazard_id INTEGER NOT NULL,
      priority TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      message_en TEXT NOT NULL,
      message_kn TEXT NOT NULL,
      distance_m INTEGER NOT NULL,
      location_name TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      channel TEXT NOT NULL CHECK(channel IN ('in_app', 'browser', 'sms', 'email')),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('sent', 'skipped', 'failed')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS prediction_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      inputs_json TEXT NOT NULL,
      risk_level TEXT NOT NULL,
      confidence REAL NOT NULL,
      probabilities_json TEXT NOT NULL,
      factors_json TEXT NOT NULL,
      model_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  const userColumns = db.prepare("PRAGMA table_info(users)").all();
  if (!userColumns.some((col) => col.name === "recovery_pin_hash")) {
    db.exec("ALTER TABLE users ADD COLUMN recovery_pin_hash TEXT;");
  }
  if (!userColumns.some((col) => col.name === "last_login_at")) {
    db.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT;");
  }
  if (!userColumns.some((col) => col.name === "last_logout_at")) {
    db.exec("ALTER TABLE users ADD COLUMN last_logout_at TEXT;");
  }
  if (!userColumns.some((col) => col.name === "email_verified")) {
    db.exec("ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;");
  }
  if (!userColumns.some((col) => col.name === "email_verified_at")) {
    db.exec("ALTER TABLE users ADD COLUMN email_verified_at TEXT;");
  }
  seedInitialData(db);
  ensureTrainedModel();
  dbInstance = db;
  return db;
}
function seedInitialData(db) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const driverCount = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'driver'").get();
  if (driverCount.cnt === 0) {
    db.prepare(
      `INSERT INTO users (name, email, phone, password_hash, role, preferred_lang, email_verified, email_verified_at, created_at)
       VALUES (?, ?, ?, ?, 'driver', 'en', 1, ?, ?)`
    ).run(
      "Arjun Rao (Demo Driver)",
      "driver@margsuraksha.in",
      "+919000000001",
      hashPassword("Driver@123"),
      now,
      now
    );
  } else {
    db.prepare(
      `UPDATE users
       SET email_verified = 1, email_verified_at = COALESCE(email_verified_at, ?)
       WHERE email = 'driver@margsuraksha.in' AND email_verified = 0`
    ).run(now);
  }
  const jsonPath = path3.resolve(process.cwd(), "data/road_hazards.json");
  if (fs3.existsSync(jsonPath)) {
    const records = JSON.parse(fs3.readFileSync(jsonPath, "utf8"));
    const checkExists = db.prepare("SELECT 1 FROM hazards WHERE location_name = ? LIMIT 1");
    const insert = db.prepare(`
      INSERT INTO hazards (
        state, district, location_name, latitude, longitude, category, risk_level,
        warning_distance_m, verification_status, source, description,
        safety_instruction_en, safety_instruction_kn, expiry_date, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)
    `);
    for (const h of records) {
      if (checkExists.get(h.locationName)) continue;
      insert.run(
        h.state,
        h.district,
        h.locationName,
        h.latitude,
        h.longitude,
        h.category,
        h.riskLevel,
        h.warningDistanceM,
        h.verificationStatus,
        h.source,
        h.description,
        h.safetyInstructionEn,
        h.safetyInstructionKn,
        now,
        now
      );
    }
  }
  const accidentCount = db.prepare("SELECT COUNT(*) as cnt FROM accidents").get();
  if (accidentCount.cnt === 0) {
    const sampleAccidents = [
      [12.5844, 77.0434, "Maddur Highway Merge (Synthetic)", "Karnataka", "Mandya", "Clear", "National Highway", "Dry", "HIGH", "2026-09-12T18:40:00Z"],
      [13.0762, 75.448, "Charmadi Hairpin 4 (Synthetic)", "Karnataka", "Chikkamagaluru", "Fog", "Ghat Road", "Wet", "HIGH", "2026-08-19T06:20:00Z"],
      [12.838, 75.692, "Shiradi Ghat Descent (Synthetic)", "Karnataka", "Hassan", "Rain", "Ghat Road", "Wet", "MEDIUM", "2026-07-24T15:10:00Z"],
      [12.9058, 76.3897, "Channarayapatna Bypass (Synthetic)", "Karnataka", "Hassan", "Clear", "National Highway", "Dry", "MEDIUM", "2026-10-03T20:15:00Z"],
      [13.3442, 75.8935, "Kadur-Chikkamagaluru Crossing (Synthetic)", "Karnataka", "Chikkamagaluru", "Fog", "State Highway", "Wet", "HIGH", "2026-10-18T05:50:00Z"],
      [12.7968, 77.3821, "Bidadi Industrial Junction (Synthetic)", "Karnataka", "Ramanagara", "Rain", "National Highway", "Wet", "MEDIUM", "2026-11-02T19:05:00Z"]
    ];
    const insAcc = db.prepare(`
      INSERT INTO accidents (
        latitude, longitude, location_name, state, district, weather, road_type,
        surface_condition, severity, reported_at, source, is_synthetic
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Synthetic Academic Reference', 1)
    `);
    for (const row of sampleAccidents) {
      insAcc.run(...row);
    }
  }
}
function mapHazardRow(row) {
  return {
    id: Number(row.id),
    state: String(row.state),
    district: String(row.district),
    locationName: String(row.location_name),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    category: String(row.category),
    riskLevel: String(row.risk_level),
    warningDistanceM: Number(row.warning_distance_m),
    verificationStatus: String(row.verification_status),
    source: String(row.source),
    description: String(row.description),
    safetyInstructionEn: String(row.safety_instruction_en),
    safetyInstructionKn: String(row.safety_instruction_kn),
    expiryDate: row.expiry_date ? String(row.expiry_date) : null,
    active: Number(row.active) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}
function mapUserRow(row) {
  return {
    id: Number(row.id),
    name: String(row.name),
    email: String(row.email),
    phone: row.phone ? String(row.phone) : null,
    role: String(row.role),
    preferredLang: String(row.preferred_lang),
    notifyBrowser: Number(row.notify_browser) === 1,
    notifySms: Number(row.notify_sms) === 1,
    notifyEmail: Number(row.notify_email) === 1,
    saveGpsHistory: Number(row.save_gps_history) === 1,
    hasRecoveryPin: Boolean(row.recovery_pin_hash),
    emailVerified: row.email_verified !== void 0 ? Number(row.email_verified) === 1 : true,
    emailVerifiedAt: row.email_verified_at ? String(row.email_verified_at) : null,
    createdAt: String(row.created_at)
  };
}
function mapReportRow(row) {
  return {
    id: Number(row.id),
    userId: row.user_id !== null ? Number(row.user_id) : null,
    reporterName: String(row.reporter_name),
    category: String(row.category),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    locationName: String(row.location_name),
    description: String(row.description),
    photoDataUrl: row.photo_data_url ? String(row.photo_data_url) : null,
    status: String(row.status),
    adminNotes: row.admin_notes ? String(row.admin_notes) : null,
    expiryDate: row.expiry_date ? String(row.expiry_date) : null,
    createdAt: String(row.created_at),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null
  };
}
function mapTripRow(row) {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    originName: String(row.origin_name),
    originLat: Number(row.origin_lat),
    originLng: Number(row.origin_lng),
    destinationName: String(row.destination_name),
    destinationLat: Number(row.destination_lat),
    destinationLng: Number(row.destination_lng),
    routeLabel: String(row.route_label),
    distanceKm: Number(row.distance_km),
    durationMin: Number(row.duration_min),
    riskScore: Number(row.risk_score),
    hazardCount: Number(row.hazard_count),
    status: String(row.status),
    startedAt: String(row.started_at),
    endedAt: row.ended_at ? String(row.ended_at) : null
  };
}
function mapNotificationRow(row) {
  return {
    id: Number(row.id),
    userId: row.user_id !== null ? Number(row.user_id) : null,
    channel: String(row.channel),
    title: String(row.title),
    body: String(row.body),
    status: String(row.status),
    createdAt: String(row.created_at)
  };
}
function getAdminStatistics(db) {
  const totalUsers = db.prepare("SELECT COUNT(*) as cnt FROM users").get().cnt;
  const totalAccidents = db.prepare("SELECT COUNT(*) as cnt FROM accidents").get().cnt;
  const totalVerifiedBlackspots = db.prepare(
    "SELECT COUNT(*) as cnt FROM hazards WHERE category = 'accident_blackspot' AND verification_status = 'verified' AND active = 1"
  ).get().cnt;
  const totalActiveHazards = db.prepare("SELECT COUNT(*) as cnt FROM hazards WHERE active = 1").get().cnt;
  const pendingReports = db.prepare("SELECT COUNT(*) as cnt FROM hazard_reports WHERE status = 'pending'").get().cnt;
  const totalNotifications = db.prepare("SELECT COUNT(*) as cnt FROM notifications").get().cnt;
  const categoryCounts = db.prepare(
    "SELECT category, COUNT(*) as count FROM hazards WHERE active = 1 GROUP BY category ORDER BY count DESC"
  ).all();
  const verifiedCount = db.prepare(
    "SELECT COUNT(*) as cnt FROM hazards WHERE verification_status = 'verified' AND active = 1"
  ).get().cnt;
  const candidateCount = db.prepare(
    "SELECT COUNT(*) as cnt FROM hazards WHERE verification_status = 'candidate_unverified' AND active = 1"
  ).get().cnt;
  const expiringSoonCount = db.prepare(
    "SELECT COUNT(*) as cnt FROM hazards WHERE expiry_date IS NOT NULL AND active = 1"
  ).get().cnt;
  const latest = db.prepare("SELECT MAX(updated_at) as last_updated FROM hazards").get();
  return {
    totalUsers,
    totalAccidents,
    totalVerifiedBlackspots,
    totalActiveHazards,
    pendingReports,
    totalNotifications,
    categoryCounts,
    dataQuality: {
      verifiedCount,
      candidateCount,
      expiringSoonCount,
      lastUpdatedAt: latest.last_updated
    }
  };
}
function getUserSyncRecord(db, userId) {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  const hasVerified = cols.some((c) => c.name === "email_verified");
  const selectCols = hasVerified ? `id, name, email, password_hash, role, phone, preferred_lang,
       email_verified, email_verified_at, last_login_at, last_logout_at, created_at` : `id, name, email, password_hash, role, phone, preferred_lang,
       last_login_at, last_logout_at, created_at`;
  const row = db.prepare(`SELECT ${selectCols} FROM users WHERE id = ?`).get(userId);
  if (!row) return null;
  return {
    localUserId: Number(row.id),
    driverName: String(row.name),
    email: String(row.email),
    passwordHash: String(row.password_hash),
    role: row.role === "admin" ? "admin" : "driver",
    phone: row.phone ? String(row.phone) : null,
    preferredLang: row.preferred_lang === "kn" ? "kn" : "en",
    emailVerified: hasVerified ? Number(row.email_verified) === 1 : false,
    emailVerifiedAt: hasVerified && row.email_verified_at ? String(row.email_verified_at) : null,
    lastLoginAt: row.last_login_at ? String(row.last_login_at) : null,
    lastLogoutAt: row.last_logout_at ? String(row.last_logout_at) : null,
    createdAt: String(row.created_at)
  };
}
function recordLocalAuthEvent(db, event) {
  const nowIso = event.eventAt || (/* @__PURE__ */ new Date()).toISOString();
  const portal = event.portal === "admin" ? "admin" : "driver";
  db.prepare(
    `INSERT INTO auth_events (user_id, driver_name, email, role, event_type, portal, event_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    event.userId,
    event.driverName.slice(0, 80),
    event.email.trim().toLowerCase(),
    event.role,
    event.eventType,
    portal,
    nowIso
  );
  if (event.eventType === "logout") {
    db.prepare("UPDATE users SET last_logout_at = ? WHERE id = ?").run(nowIso, event.userId);
  } else {
    db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(nowIso, event.userId);
  }
  return nowIso;
}

// src/server/auth.ts
var SESSION_COOKIE_NAME = "ms_session";
var SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
function hashToken(token) {
  return crypto2.createHash("sha256").update(token).digest("hex");
}
function deleteSessionToken(token) {
  const db = getDb();
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}
function parseCookies(cookieHeader) {
  if (!cookieHeader) return {};
  const result = {};
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    result[key] = val;
  }
  return result;
}
function setSessionCookie(req, res, token) {
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1e3)}`
  ];
  if (isHttps) {
    parts.push("Secure", "SameSite=None", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", parts.join("; "));
}
function clearSessionCookie(req, res) {
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "Max-Age=0"
  ];
  if (isHttps) {
    parts.push("Secure", "SameSite=None", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", parts.join("; "));
}
function extractTokenFromRequest(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return { token, source: "bearer" };
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], source: "cookie" };
  }
  return { token: null, source: null };
}
function resolveUserFromToken(token) {
  const db = getDb();
  const row = db.prepare(
    `SELECT u.* FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`
  ).get(hashToken(token), (/* @__PURE__ */ new Date()).toISOString());
  if (!row) return null;
  return mapUserRow(row);
}
function verifyCsrfForCookieMutation(req) {
  const mutating = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
  if (!mutating) return true;
  if (req.headers["x-requested-with"] === "XMLHttpRequest") {
    return true;
  }
  const origin = req.headers.origin;
  const host = req.headers["x-forwarded-host"] || req.headers.host || "";
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) return true;
    } catch {
      return false;
    }
  }
  return false;
}
function attachOptionalUser(req, res, next) {
  const { token, source } = extractTokenFromRequest(req);
  if (token && source) {
    if (source === "cookie" && !verifyCsrfForCookieMutation(req)) {
      res.status(403).json({ error: "Cross-site request blocked." });
      return;
    }
    const user = resolveUserFromToken(token);
    if (user) {
      req.user = user;
      req.authSource = source;
    }
  }
  next();
}
function requireAuth(req, res, next) {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required. Please sign in." });
    return;
  }
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  if (req.user.role !== "admin") {
    res.status(403).json({ error: "Admin or provider authorization required." });
    return;
  }
  next();
}
function hasClaimedAdminAccount() {
  const db = getDb();
  const row = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'").get();
  return row.cnt > 0;
}

// src/server/authService.ts
import crypto3 from "node:crypto";
var AuthServiceError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
function normalizeEmail(raw) {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}
function isValidEmail(email) {
  if (!email || email.length > 120) return false;
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email);
}
var EPHEMERAL_OTP_TOKEN_KEY = (process.env.SESSION_SECRET || "").trim() || crypto3.randomBytes(32).toString("hex");
function hasUsersColumn(db, columnName) {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  return cols.some((col) => col.name === columnName);
}
function normalizePhoneDigits(raw) {
  return typeof raw === "string" ? raw.replace(/\D/g, "") : "";
}
var AuthRateLimiter = class {
  constructor(maxAttempts = 10, windowMs = 15 * 60 * 1e3) {
    this.buckets = /* @__PURE__ */ new Map();
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }
  prune(key, nowMs) {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length > 0) {
      this.buckets.set(key, recent);
    } else {
      this.buckets.delete(key);
    }
    return recent;
  }
  check(key, nowMs = Date.now()) {
    const recent = this.prune(key, nowMs);
    if (recent.length >= this.maxAttempts) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1e3));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  }
  recordFailure(key, nowMs = Date.now()) {
    const recent = this.prune(key, nowMs);
    recent.push(nowMs);
    this.buckets.set(key, recent);
  }
  clear(key) {
    this.buckets.delete(key);
  }
};
function createDbSessionToken(db, userId, ttlMs = 7 * 24 * 60 * 60 * 1e3) {
  const token = crypto3.randomBytes(32).toString("hex");
  const tokenHash = crypto3.createHash("sha256").update(token).digest("hex");
  const now = /* @__PURE__ */ new Date();
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  db.prepare(
    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)"
  ).run(tokenHash, userId, expiresAt, now.toISOString());
  return { token, expiresAt };
}
function registerDriverAccount(db, input) {
  const cleanName = typeof input.name === "string" ? input.name.trim() : "";
  const cleanEmail = normalizeEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  const recoveryPinRaw = typeof input.recoveryPin === "string" ? input.recoveryPin.trim() : "";
  if (cleanName.length < 2 || !isValidEmail(cleanEmail) || password.length < 6) {
    throw new AuthServiceError(
      400,
      "Provide a valid name (2+ chars), email, and password (6+ chars)."
    );
  }
  if (recoveryPinRaw.length > 0 && recoveryPinRaw.length < 6) {
    throw new AuthServiceError(400, "Recovery PIN must be at least 6 characters.");
  }
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(cleanEmail);
  if (existing) {
    throw new AuthServiceError(409, "An account with this email already exists.");
  }
  const lang = input.preferredLang === "kn" ? "kn" : "en";
  const cleanPhone = typeof input.phone === "string" && input.phone.trim() ? input.phone.trim().slice(0, 20) : null;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const recoveryPinHash = recoveryPinRaw ? hashPassword(recoveryPinRaw) : null;
  const hasEmailVerifiedCol = hasUsersColumn(db, "email_verified");
  const result = hasEmailVerifiedCol ? db.prepare(
    `INSERT INTO users (name, email, phone, password_hash, role, preferred_lang, recovery_pin_hash, email_verified, created_at)
           VALUES (?, ?, ?, ?, 'driver', ?, ?, 0, ?)`
  ).run(
    cleanName.slice(0, 80),
    cleanEmail,
    cleanPhone,
    hashPassword(password),
    lang,
    recoveryPinHash,
    now
  ) : db.prepare(
    `INSERT INTO users (name, email, phone, password_hash, role, preferred_lang, recovery_pin_hash, created_at)
           VALUES (?, ?, ?, ?, 'driver', ?, ?, ?)`
  ).run(
    cleanName.slice(0, 80),
    cleanEmail,
    cleanPhone,
    hashPassword(password),
    lang,
    recoveryPinHash,
    now
  );
  const userId = Number(result.lastInsertRowid);
  const { token } = createDbSessionToken(db, userId);
  const userRow = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  return { token, user: mapUserRow(userRow) };
}
function claimInitialAdminAccount(db, input) {
  const adminCount = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'").get();
  if (adminCount.cnt > 0) {
    throw new AuthServiceError(
      409,
      "An administrator account has already been set up. Please sign in with your Admin Email & Password."
    );
  }
  const cleanName = typeof input.name === "string" ? input.name.trim() : "";
  const cleanEmail = normalizeEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  const recoveryPinRaw = typeof input.recoveryPin === "string" ? input.recoveryPin.trim() : "";
  if (cleanName.length < 2 || !isValidEmail(cleanEmail) || password.length < 8) {
    throw new AuthServiceError(
      400,
      "Provide admin name (2+ chars), valid email, and strong password (8+ chars)."
    );
  }
  if (recoveryPinRaw.length < 6) {
    throw new AuthServiceError(
      400,
      "Provide a Recovery PIN (6+ chars) so you can reset your Admin password if needed."
    );
  }
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(cleanEmail);
  if (existing) {
    throw new AuthServiceError(
      409,
      "This email is already registered as a Driver account. Use a dedicated Admin email."
    );
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const hasEmailVerifiedCol = hasUsersColumn(db, "email_verified");
  const info = hasEmailVerifiedCol ? db.prepare(
    `INSERT INTO users (name, email, password_hash, role, preferred_lang, recovery_pin_hash, email_verified, email_verified_at, created_at)
           VALUES (?, ?, ?, 'admin', 'en', ?, 1, ?, ?)`
  ).run(
    cleanName.slice(0, 80),
    cleanEmail,
    hashPassword(password),
    hashPassword(recoveryPinRaw),
    now,
    now
  ) : db.prepare(
    `INSERT INTO users (name, email, password_hash, role, preferred_lang, recovery_pin_hash, created_at)
           VALUES (?, ?, ?, 'admin', 'en', ?, ?)`
  ).run(
    cleanName.slice(0, 80),
    cleanEmail,
    hashPassword(password),
    hashPassword(recoveryPinRaw),
    now
  );
  const userId = Number(info.lastInsertRowid);
  const { token } = createDbSessionToken(db, userId);
  const userRow = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  return { token, user: mapUserRow(userRow) };
}
function createAdminByExistingAdmin(db, actingAdminId, input) {
  const actingRow = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'admin'").get(actingAdminId);
  if (!actingRow) {
    throw new AuthServiceError(403, "Admin authorization required.");
  }
  const currentAdminPassword = typeof input.currentAdminPassword === "string" ? input.currentAdminPassword : "";
  if (!verifyPassword(currentAdminPassword, String(actingRow.password_hash))) {
    throw new AuthServiceError(401, "Current admin password is incorrect.");
  }
  const cleanName = typeof input.name === "string" ? input.name.trim() : "";
  const cleanEmail = normalizeEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  const recoveryPinRaw = typeof input.recoveryPin === "string" ? input.recoveryPin.trim() : "";
  if (cleanName.length < 2 || !isValidEmail(cleanEmail) || password.length < 8) {
    throw new AuthServiceError(
      400,
      "Provide admin name (2+ chars), valid email, and password (8+ chars)."
    );
  }
  if (recoveryPinRaw.length < 6) {
    throw new AuthServiceError(400, "Recovery PIN must be at least 6 characters.");
  }
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(cleanEmail);
  if (existing) {
    throw new AuthServiceError(409, "An account with this email already exists.");
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const info = db.prepare(
    `INSERT INTO users (name, email, password_hash, role, preferred_lang, recovery_pin_hash, created_at)
       VALUES (?, ?, ?, 'admin', 'en', ?, ?)`
  ).run(
    cleanName.slice(0, 80),
    cleanEmail,
    hashPassword(password),
    hashPassword(recoveryPinRaw),
    now
  );
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(info.lastInsertRowid));
  return mapUserRow(row);
}
function resetAllAdminAccounts(db, actingAdminId, currentAdminPassword) {
  const actingRow = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'admin'").get(actingAdminId);
  if (!actingRow) {
    throw new AuthServiceError(403, "Admin authorization required.");
  }
  const pass = typeof currentAdminPassword === "string" ? currentAdminPassword : "";
  if (!verifyPassword(pass, String(actingRow.password_hash))) {
    throw new AuthServiceError(401, "Current admin password is incorrect.");
  }
  db.prepare(
    "DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'admin')"
  ).run();
  db.prepare("DELETE FROM users WHERE role = 'admin'").run();
}
function loginAccount(db, input) {
  const password = typeof input.password === "string" ? input.password : "";
  if (!password) {
    throw new AuthServiceError(400, "Password is required.");
  }
  const portal = input.portal === "admin" ? "admin" : "driver";
  const cleanEmail = normalizeEmail(input.email);
  if (!cleanEmail || !isValidEmail(cleanEmail)) {
    throw new AuthServiceError(400, "Enter a valid email address and password.");
  }
  const userRow = db.prepare("SELECT * FROM users WHERE email = ?").get(cleanEmail);
  if (!userRow || !verifyPassword(password, String(userRow.password_hash))) {
    throw new AuthServiceError(401, "Invalid email or password.");
  }
  if (portal === "admin" && userRow.role !== "admin") {
    throw new AuthServiceError(
      403,
      "This email belongs to a Driver account. Use Driver Login, or sign in with an Admin account."
    );
  }
  const user = mapUserRow(userRow);
  const { token } = createDbSessionToken(db, user.id);
  return { token, user };
}
function updateAccountSecurity(db, userId, input) {
  const userRow = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  if (!userRow) {
    throw new AuthServiceError(404, "Account not found.");
  }
  const currentPassword = typeof input.currentPassword === "string" ? input.currentPassword : "";
  if (!currentPassword) {
    throw new AuthServiceError(400, "Enter your current password to confirm security changes.");
  }
  if (!verifyPassword(currentPassword, String(userRow.password_hash))) {
    throw new AuthServiceError(401, "Current password is incorrect.");
  }
  const nextName = typeof input.name === "string" && input.name.trim().length > 0 ? input.name.trim().slice(0, 80) : String(userRow.name);
  if (nextName.length < 2) {
    throw new AuthServiceError(400, "Full name must be at least 2 characters.");
  }
  const requestedEmail = normalizeEmail(input.email);
  const nextEmail = requestedEmail || String(userRow.email);
  if (!isValidEmail(nextEmail)) {
    throw new AuthServiceError(400, "Provide a valid email address.");
  }
  if (nextEmail !== String(userRow.email)) {
    const duplicate = db.prepare("SELECT id FROM users WHERE email = ? AND id != ?").get(nextEmail, userId);
    if (duplicate) {
      throw new AuthServiceError(409, "Another account is already using that email.");
    }
  }
  const newPassword = typeof input.newPassword === "string" ? input.newPassword : "";
  const minLen = userRow.role === "admin" ? 8 : 6;
  if (newPassword.length > 0 && newPassword.length < minLen) {
    throw new AuthServiceError(
      400,
      `New password must be at least ${minLen} characters for ${String(userRow.role)} accounts.`
    );
  }
  const recoveryPinRaw = typeof input.recoveryPin === "string" ? input.recoveryPin.trim() : "";
  if (recoveryPinRaw.length > 0 && recoveryPinRaw.length < 6) {
    throw new AuthServiceError(400, "Recovery PIN must be at least 6 characters.");
  }
  const nextPasswordHash = newPassword.length > 0 ? hashPassword(newPassword) : String(userRow.password_hash);
  const nextRecoveryHash = recoveryPinRaw.length > 0 ? hashPassword(recoveryPinRaw) : userRow.recovery_pin_hash ?? null;
  db.prepare(
    `UPDATE users
     SET name = ?, email = ?, password_hash = ?, recovery_pin_hash = ?
     WHERE id = ?`
  ).run(nextName, nextEmail, nextPasswordHash, nextRecoveryHash, userId);
  if (newPassword.length > 0 || recoveryPinRaw.length > 0) {
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  }
  const { token } = createDbSessionToken(db, userId);
  const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  return { token, user: mapUserRow(updated) };
}
function resetPasswordWithRecoveryPin(db, input) {
  const cleanEmail = normalizeEmail(input.email);
  const recoveryPin = typeof input.recoveryPin === "string" ? input.recoveryPin.trim() : "";
  const newPassword = typeof input.newPassword === "string" ? input.newPassword : "";
  const portal = input.portal === "admin" ? "admin" : "driver";
  if (!cleanEmail || !isValidEmail(cleanEmail) || !recoveryPin || !newPassword) {
    throw new AuthServiceError(
      400,
      "Email, recovery PIN, and new password are required."
    );
  }
  const userRow = db.prepare("SELECT * FROM users WHERE email = ?").get(cleanEmail);
  if (!userRow || !userRow.recovery_pin_hash) {
    throw new AuthServiceError(
      401,
      "Unable to verify email and recovery PIN. Check your details or contact an administrator."
    );
  }
  if (!verifyPassword(recoveryPin, String(userRow.recovery_pin_hash))) {
    throw new AuthServiceError(
      401,
      "Unable to verify email and recovery PIN. Check your details or contact an administrator."
    );
  }
  if (portal === "admin" && userRow.role !== "admin") {
    throw new AuthServiceError(
      403,
      "This email belongs to a Driver account. Switch to Driver recovery instead."
    );
  }
  const minLen = userRow.role === "admin" ? 8 : 6;
  if (newPassword.length < minLen) {
    throw new AuthServiceError(
      400,
      `New password must be at least ${minLen} characters.`
    );
  }
  const userId = Number(userRow.id);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
    hashPassword(newPassword),
    userId
  );
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  const { token } = createDbSessionToken(db, userId);
  const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  return { token, user: mapUserRow(updated) };
}
function generateNumericOtp() {
  return String(crypto3.randomInt(1e5, 1e6));
}
function hashOtpCode(otp) {
  const salt = crypto3.randomBytes(16).toString("hex");
  const digest = crypto3.createHash("sha256").update(`${salt}:${otp}`).digest("hex");
  return `${salt}:${digest}`;
}
function verifyOtpCode(otp, storedHash) {
  try {
    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp) || !storedHash) return false;
    const parts = storedHash.split(":");
    if (parts.length !== 2) return false;
    const [salt, expectedHex] = parts;
    if (!salt || !expectedHex || expectedHex.length % 2 !== 0) return false;
    const actualBuf = Buffer.from(
      crypto3.createHash("sha256").update(`${salt}:${cleanOtp}`).digest("hex"),
      "hex"
    );
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto3.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}
function issueAuthOtp(db, input) {
  const cleanEmail = normalizeEmail(input.email);
  const now = /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + (input.ttlMs ?? 10 * 60 * 1e3)).toISOString();
  const otp = generateNumericOtp();
  db.prepare(
    `UPDATE auth_otps
     SET consumed_at = ?
     WHERE email = ? AND purpose = ? AND consumed_at IS NULL`
  ).run(nowIso, cleanEmail, input.purpose);
  const info = db.prepare(
    `INSERT INTO auth_otps (user_id, email, phone, purpose, otp_hash, channel, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    input.userId,
    cleanEmail,
    input.phone ?? null,
    input.purpose,
    hashOtpCode(otp),
    input.channel ?? "email",
    expiresAt,
    nowIso
  );
  return {
    otpId: Number(info.lastInsertRowid),
    otp,
    expiresAt
  };
}
function verifyAndConsumeOtp(db, input) {
  const cleanEmail = normalizeEmail(input.email);
  const cleanOtp = typeof input.otp === "string" ? input.otp.trim() : "";
  if (!cleanEmail || !isValidEmail(cleanEmail)) {
    throw new AuthServiceError(400, "Enter a valid email address.");
  }
  if (!/^\d{6}$/.test(cleanOtp)) {
    throw new AuthServiceError(400, "Enter the 6-digit numeric OTP code.");
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const row = db.prepare(
    `SELECT * FROM auth_otps
       WHERE email = ? AND purpose = ? AND consumed_at IS NULL
       ORDER BY id DESC LIMIT 1`
  ).get(cleanEmail, input.purpose);
  if (!row) {
    throw new AuthServiceError(
      401,
      "No active OTP found for this email. Request a new OTP code."
    );
  }
  if (String(row.expires_at) <= nowIso) {
    db.prepare("UPDATE auth_otps SET consumed_at = ? WHERE id = ?").run(nowIso, Number(row.id));
    throw new AuthServiceError(401, "This OTP has expired. Request a fresh OTP code.");
  }
  const attempts = Number(row.attempts) || 0;
  const maxAttempts = Number(row.max_attempts) || 5;
  if (attempts >= maxAttempts) {
    db.prepare("UPDATE auth_otps SET consumed_at = ? WHERE id = ?").run(nowIso, Number(row.id));
    throw new AuthServiceError(
      401,
      "Too many incorrect OTP attempts. Request a new OTP code."
    );
  }
  if (!verifyOtpCode(cleanOtp, String(row.otp_hash))) {
    const nextAttempts = attempts + 1;
    db.prepare("UPDATE auth_otps SET attempts = ? WHERE id = ?").run(
      nextAttempts,
      Number(row.id)
    );
    if (nextAttempts >= maxAttempts) {
      db.prepare("UPDATE auth_otps SET consumed_at = ? WHERE id = ?").run(
        nowIso,
        Number(row.id)
      );
      throw new AuthServiceError(
        401,
        "Too many incorrect OTP attempts. Request a new OTP code."
      );
    }
    throw new AuthServiceError(401, "Invalid 6-digit OTP code. Please check and try again.");
  }
  db.prepare("UPDATE auth_otps SET consumed_at = ? WHERE id = ?").run(nowIso, Number(row.id));
  const userId = row.user_id !== null && row.user_id !== void 0 ? Number(row.user_id) : null;
  if (input.markEmailVerified && userId !== null && hasUsersColumn(db, "email_verified")) {
    db.prepare(
      "UPDATE users SET email_verified = 1, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?"
    ).run(nowIso, userId);
  }
  return { userId, email: cleanEmail };
}
function verifyEmailWithOtpAndLogin(db, input) {
  const cleanEmail = normalizeEmail(input.email);
  const portal = input.portal === "admin" ? "admin" : "driver";
  const purpose = input.purpose === "register_verify" ? "register_verify" : "login_verify";
  const userRow = db.prepare("SELECT * FROM users WHERE email = ?").get(cleanEmail);
  if (!userRow) {
    throw new AuthServiceError(404, "No account found with this email address.");
  }
  if (portal === "admin" && userRow.role !== "admin") {
    throw new AuthServiceError(
      403,
      "This email belongs to a Driver account. Use Driver Login instead."
    );
  }
  verifyAndConsumeOtp(db, {
    email: cleanEmail,
    purpose,
    otp: input.otp,
    markEmailVerified: true
  });
  const userId = Number(userRow.id);
  const { token } = createDbSessionToken(db, userId);
  const updatedRow = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  return { token, user: mapUserRow(updatedRow) };
}
function resetPasswordWithOtp(db, input) {
  const cleanEmail = normalizeEmail(input.email);
  const newPassword = typeof input.newPassword === "string" ? input.newPassword : "";
  const portal = input.portal === "admin" ? "admin" : "driver";
  if (!cleanEmail || !isValidEmail(cleanEmail) || !newPassword) {
    throw new AuthServiceError(400, "Email, OTP, and new password are required.");
  }
  const userRow = db.prepare("SELECT * FROM users WHERE email = ?").get(cleanEmail);
  if (!userRow) {
    throw new AuthServiceError(404, "No account found with this email address.");
  }
  if (portal === "admin" && userRow.role !== "admin") {
    throw new AuthServiceError(
      403,
      "This email belongs to a Driver account. Switch to Driver recovery instead."
    );
  }
  const minLen = userRow.role === "admin" ? 8 : 6;
  if (newPassword.length < minLen) {
    throw new AuthServiceError(400, `New password must be at least ${minLen} characters.`);
  }
  verifyAndConsumeOtp(db, {
    email: cleanEmail,
    purpose: "forgot_password",
    otp: input.otp,
    markEmailVerified: true
  });
  const userId = Number(userRow.id);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
    hashPassword(newPassword),
    userId
  );
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  const { token } = createDbSessionToken(db, userId);
  const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  return { token, user: mapUserRow(updated) };
}
function createForgotEmailLookupToken(payload) {
  const exp = payload.expMs ?? Date.now() + 10 * 60 * 1e3;
  const data = Buffer.from(
    JSON.stringify({
      userId: payload.userId,
      email: payload.email,
      otpId: payload.otpId,
      exp
    }),
    "utf8"
  ).toString("base64url");
  const sig = crypto3.createHmac("sha256", EPHEMERAL_OTP_TOKEN_KEY).update(data).digest("base64url");
  return `${data}.${sig}`;
}
function verifyForgotEmailLookupToken(token) {
  if (typeof token !== "string" || !token.includes(".")) {
    throw new AuthServiceError(400, "Invalid or expired email recovery session.");
  }
  const [data, sig] = token.split(".");
  if (!data || !sig) {
    throw new AuthServiceError(400, "Invalid or expired email recovery session.");
  }
  const expectedSig = crypto3.createHmac("sha256", EPHEMERAL_OTP_TOKEN_KEY).update(data).digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !crypto3.timingSafeEqual(sigBuf, expectedBuf)) {
    throw new AuthServiceError(401, "Invalid email recovery session.");
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
  } catch {
    throw new AuthServiceError(400, "Invalid email recovery session.");
  }
  if (!parsed || typeof parsed.userId !== "number" || typeof parsed.email !== "string" || typeof parsed.otpId !== "number" || typeof parsed.exp !== "number" || parsed.exp <= Date.now()) {
    throw new AuthServiceError(401, "Email recovery session expired. Please look up again.");
  }
  return {
    userId: parsed.userId,
    email: parsed.email,
    otpId: parsed.otpId
  };
}
function lookupAccountForForgotEmail(db, input) {
  const portal = input.portal === "admin" ? "admin" : "driver";
  if (input.method === "phone") {
    const queryDigits = normalizePhoneDigits(input.phone);
    if (queryDigits.length < 8) {
      throw new AuthServiceError(400, "Enter at least 8 digits of your registered phone number.");
    }
    const queryLast10 = queryDigits.length >= 10 ? queryDigits.slice(-10) : queryDigits;
    const rows2 = db.prepare("SELECT * FROM users WHERE role = ? AND phone IS NOT NULL").all(portal);
    const matched2 = rows2.find((row) => {
      const rowDigits = normalizePhoneDigits(row.phone);
      if (!rowDigits) return false;
      if (rowDigits === queryDigits) return true;
      return rowDigits.length >= 10 && queryLast10.length === 10 && rowDigits.slice(-10) === queryLast10;
    });
    if (!matched2) {
      throw new AuthServiceError(
        404,
        "No account found matching that phone number for this portal."
      );
    }
    return mapUserRow(matched2);
  }
  const cleanName = typeof input.name === "string" ? input.name.trim().toLowerCase() : "";
  const pin = typeof input.recoveryPin === "string" ? input.recoveryPin.trim() : "";
  if (cleanName.length < 2 || pin.length < 6) {
    throw new AuthServiceError(
      400,
      "Enter your registered Full Name and 6+ character Recovery PIN."
    );
  }
  const rows = db.prepare("SELECT * FROM users WHERE role = ? AND LOWER(TRIM(name)) = ?").all(portal, cleanName);
  const matched = rows.find(
    (row) => row.recovery_pin_hash && verifyPassword(pin, String(row.recovery_pin_hash))
  );
  if (!matched) {
    throw new AuthServiceError(
      401,
      "No matching account verified with that name and Recovery PIN."
    );
  }
  return mapUserRow(matched);
}

// src/server/supabase.ts
import { createClient } from "@supabase/supabase-js";
function isAllowedSupabaseUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return host.endsWith(".supabase.co") || host.endsWith(".supabase.in");
  } catch {
    return false;
  }
}
function resolveSupabaseConfig(env = process.env) {
  const projectId = (env.SUPABASE_PROJECT_ID || "").trim().replace(/[^a-z0-9-]/gi, "");
  const rawUrl = (env.SUPABASE_URL || (projectId ? `https://${projectId}.supabase.co` : "")).trim();
  const validUrl = rawUrl && isAllowedSupabaseUrl(rawUrl) ? rawUrl.replace(/\/+$/, "") : "";
  const serviceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || "").trim();
  const publishableKey = (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || "").trim();
  return {
    url: validUrl,
    publishableKey,
    serviceRoleKey,
    configured: Boolean(validUrl && (serviceRoleKey || publishableKey)),
    hasServiceRole: Boolean(validUrl && serviceRoleKey)
  };
}
var cachedServiceClient = null;
var cachedServiceSignature = "";
function getSupabaseServiceClient(env = process.env) {
  const cfg = resolveSupabaseConfig(env);
  if (!cfg.hasServiceRole) return null;
  const sig = `${cfg.url}|${cfg.serviceRoleKey}`;
  if (!cachedServiceClient || cachedServiceSignature !== sig) {
    cachedServiceClient = createClient(cfg.url, cfg.serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });
    cachedServiceSignature = sig;
  }
  return cachedServiceClient;
}
function getSupabasePublicClient(env = process.env) {
  const cfg = resolveSupabaseConfig(env);
  if (!cfg.url || !cfg.publishableKey) return null;
  return createClient(cfg.url, cfg.publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}
async function syncDriverAccountToSupabase(record, injectedClient) {
  const client = injectedClient !== void 0 ? injectedClient : getSupabaseServiceClient();
  if (!client) {
    return { synced: false, reason: "service_role_not_configured" };
  }
  try {
    const basePayload = {
      local_user_id: record.localUserId,
      driver_name: record.driverName,
      email: record.email,
      password_hash: record.passwordHash,
      role: record.role,
      phone: record.phone,
      preferred_lang: record.preferredLang,
      last_login_at: record.lastLoginAt,
      last_logout_at: record.lastLogoutAt,
      created_at: record.createdAt,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    };
    const fullPayload = {
      ...basePayload,
      email_verified: Boolean(record.emailVerified),
      email_verified_at: record.emailVerifiedAt ?? null
    };
    let { error } = await client.from("driver_accounts").upsert(fullPayload, { onConflict: "email" });
    if (error && error.message.toLowerCase().includes("email_verified")) {
      const retry = await client.from("driver_accounts").upsert(basePayload, { onConflict: "email" });
      error = retry.error;
    }
    if (error) {
      console.warn(`Supabase driver_accounts sync skipped: ${error.message}`);
      return { synced: false, reason: error.message };
    }
    return { synced: true };
  } catch (err) {
    console.warn(
      `Supabase driver_accounts sync failed: ${err instanceof Error ? err.message : "unknown"}`
    );
    return { synced: false, reason: "network_error" };
  }
}
async function syncSupabaseAuthRegistration(input, injectedClient) {
  const cfg = resolveSupabaseConfig();
  if (!cfg.configured) {
    return { synced: false, reason: "not_configured" };
  }
  try {
    if (cfg.hasServiceRole) {
      const adminClient = injectedClient !== void 0 ? injectedClient : getSupabaseServiceClient();
      if (adminClient) {
        const { error: error2 } = await adminClient.auth.admin.createUser({
          email: input.email,
          password: input.password,
          email_confirm: true,
          user_metadata: { driver_name: input.name }
        });
        if (!error2 || error2.message.toLowerCase().includes("already")) {
          return { synced: true };
        }
      }
    }
    const publicClient = injectedClient !== void 0 ? injectedClient : getSupabasePublicClient();
    if (!publicClient) return { synced: false, reason: "public_key_not_configured" };
    const { error } = await publicClient.auth.signUp({
      email: input.email,
      password: input.password,
      options: {
        data: { driver_name: input.name }
      }
    });
    if (error) {
      return { synced: false, reason: error.message };
    }
    return { synced: true };
  } catch (err) {
    return {
      synced: false,
      reason: err instanceof Error ? err.message : "auth_sync_error"
    };
  }
}
async function syncAuthEventToSupabase(event, injectedClient) {
  const client = injectedClient !== void 0 ? injectedClient : getSupabaseServiceClient();
  if (!client) {
    return { synced: false, reason: "service_role_not_configured" };
  }
  try {
    const { error } = await client.from("driver_auth_logs").insert({
      local_user_id: event.localUserId,
      driver_name: event.driverName,
      email: event.email,
      role: event.role,
      event_type: event.eventType,
      portal: event.portal,
      event_at: event.eventAt
    });
    if (error) {
      console.warn(`Supabase driver_auth_logs sync skipped: ${error.message}`);
      return { synced: false, reason: error.message };
    }
    const timestampField = event.eventType === "logout" ? { last_logout_at: event.eventAt, updated_at: event.eventAt } : { last_login_at: event.eventAt, updated_at: event.eventAt };
    await client.from("driver_accounts").update(timestampField).eq("email", event.email);
    return { synced: true };
  } catch (err) {
    console.warn(
      `Supabase driver_auth_logs sync failed: ${err instanceof Error ? err.message : "unknown"}`
    );
    return { synced: false, reason: "network_error" };
  }
}
async function syncTripPlanToSupabase(trip, injectedClient) {
  const client = injectedClient !== void 0 ? injectedClient : getSupabaseServiceClient();
  if (!client) {
    return { synced: false, reason: "service_role_not_configured" };
  }
  try {
    const row = {
      local_trip_id: trip.localTripId ?? null,
      local_user_id: trip.localUserId ?? null,
      driver_name: trip.driverName ?? null,
      driver_email: trip.driverEmail ?? null,
      origin_name: trip.originName,
      origin_lat: trip.originLat,
      origin_lng: trip.originLng,
      destination_name: trip.destinationName,
      destination_lat: trip.destinationLat,
      destination_lng: trip.destinationLng,
      weather_condition: trip.weatherCondition || "Clear",
      route_label: trip.routeLabel,
      distance_km: trip.distanceKm,
      duration_min: trip.durationMin,
      risk_score: trip.riskScore,
      hazard_count: trip.hazardCount,
      status: trip.status,
      planned_at: trip.plannedAt,
      started_at: trip.startedAt ?? null,
      ended_at: trip.endedAt ?? null
    };
    const query = typeof trip.localTripId === "number" ? client.from("driver_trip_plans").upsert(row, { onConflict: "local_trip_id" }) : client.from("driver_trip_plans").insert(row);
    const { error } = await query;
    if (error) {
      console.warn(`Supabase driver_trip_plans sync skipped: ${error.message}`);
      return { synced: false, reason: error.message };
    }
    return { synced: true };
  } catch (err) {
    console.warn(
      `Supabase driver_trip_plans sync failed: ${err instanceof Error ? err.message : "unknown"}`
    );
    return { synced: false, reason: "network_error" };
  }
}

// src/server/messaging.ts
import nodemailer from "nodemailer";
function escapeHtml(raw) {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function isSafeWebhookUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0" || host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("169.254.") || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
function isValidSmtpHost(rawHost) {
  const host = (rawHost || "").trim();
  if (!host || host.length > 253) return false;
  if (/[@\s:/\\]/.test(host)) return false;
  if (host.toLowerCase() === "localhost") return true;
  if (!host.includes(".")) return false;
  return /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z0-9-]{2,63}$/.test(
    host
  ) || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host);
}
function maskEmail(email) {
  const clean = email.trim().toLowerCase();
  const atIndex = clean.indexOf("@");
  if (atIndex <= 0) return "***";
  const local = clean.slice(0, atIndex);
  const domain = clean.slice(atIndex + 1);
  const visiblePrefix = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visiblePrefix}***@${domain}`;
}
function maskPhone(phone) {
  if (!phone) return null;
  const digits = phone.replace(/\s+/g, "");
  if (digits.length <= 4) return "****";
  return `${"*".repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}
function buildAuthMessageContent(input) {
  const safeName = input.name.trim() || "Driver";
  const firstName = safeName.split(/\s+/)[0] || safeName;
  const portalLabel = input.role === "admin" ? "Admin Portal" : "Driver Navigation";
  const langLabel = input.preferredLang === "kn" ? "Kannada (kn-IN)" : "English (en-IN)";
  const masked = maskEmail(input.email);
  if (input.purpose === "register_verify") {
    const subject2 = `Welcome to MargSuraksha \u2014 Thank You for Registering, ${firstName}!`;
    const thankYouHeadline2 = `Thank you for registering with MargSuraksha, ${safeName}!`;
    const kannadaWelcome = input.preferredLang === "kn" ? "\n\u0CA8\u0CAE\u0CB8\u0CCD\u0C95\u0CBE\u0CB0! \u0CAE\u0CBE\u0CB0\u0CCD\u0C97\u0CB8\u0CC1\u0CB0\u0C95\u0CCD\u0CB7\u0CBE\u0C95\u0CCD\u0C95\u0CC6 \u0CA8\u0CCB\u0C82\u0CA6\u0CBE\u0CAF\u0CBF\u0CB8\u0CBF\u0CA6\u0CCD\u0CA6\u0C95\u0CCD\u0C95\u0CBE\u0C97\u0CBF \u0CA7\u0CA8\u0CCD\u0CAF\u0CB5\u0CBE\u0CA6\u0C97\u0CB3\u0CC1. \u0CA8\u0CBF\u0CAE\u0CCD\u0CAE \u0C87\u0CAE\u0CC7\u0CB2\u0CCD \u0CAA\u0CB0\u0CBF\u0CB6\u0CC0\u0CB2\u0CBF\u0CB8\u0CB2\u0CC1 \u0C95\u0CC6\u0CB3\u0C97\u0CBF\u0CA8 OTP \u0CAC\u0CB3\u0CB8\u0CBF." : "";
    const text2 = [
      `Thank you for registering with MargSuraksha, ${safeName}!`,
      `Your ${portalLabel} profile has been created for ${input.email} (Voice Alerts: ${langLabel}).`,
      "",
      `Email Verification OTP: ${input.otp}`,
      "This one-time verification code expires in 10 minutes.",
      "",
      "Once verified, you unlock real-time blackspot warnings, weather-aware route scoring, and voice safety alerts.",
      "Please keep your Recovery PIN in a safe place for password or email recovery.",
      kannadaWelcome
    ].filter((line) => line !== void 0).join("\n").trim();
    const smsText2 = `MargSuraksha: Thank you for registering, ${firstName}! Your email verification OTP is ${input.otp} (valid 10 min). Drive safe.`;
    const html2 = `
      <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;color:#0f172a;">
        <h2 style="margin:0 0 8px;color:#1d4ed8;">Thank you for registering with MargSuraksha!</h2>
        <p style="margin:0 0 14px;font-size:14px;line-height:1.5;">
          Hello <strong>${escapeHtml(safeName)}</strong>, welcome to MargSuraksha (${escapeHtml(portalLabel)}).
          Your account is registered with <strong>${escapeHtml(input.email)}</strong>.
        </p>
        <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:16px;text-align:center;margin:16px 0;">
          <div style="font-size:12px;color:#1e40af;text-transform:uppercase;letter-spacing:0.06em;">Email Verification OTP</div>
          <div style="font-size:28px;font-weight:700;letter-spacing:0.22em;color:#1e3a8a;margin-top:6px;">${escapeHtml(input.otp)}</div>
          <div style="font-size:12px;color:#475569;margin-top:6px;">Valid for 10 minutes</div>
        </div>
        <p style="margin:0;font-size:13px;color:#475569;line-height:1.5;">
          Preferred Voice Language: <strong>${escapeHtml(langLabel)}</strong>. Keep your Recovery PIN safe for future email or password recovery.
        </p>
      </div>
    `.trim();
    return { subject: subject2, thankYouHeadline: thankYouHeadline2, text: text2, smsText: smsText2, html: html2 };
  }
  if (input.purpose === "login_verify") {
    const subject2 = "MargSuraksha Login Email Verification OTP";
    const thankYouHeadline2 = `Verify Your Email to Sign In, ${firstName}`;
    const text2 = [
      `Hello ${safeName},`,
      `Please verify your email address (${input.email}) to complete your MargSuraksha sign-in.`,
      "",
      `Login Verification OTP: ${input.otp}`,
      "Valid for 10 minutes. Do not share this code with anyone."
    ].join("\n");
    const smsText2 = `MargSuraksha Login OTP for ${masked}: ${input.otp} (valid 10 min). Never share this OTP.`;
    const html2 = `
      <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;color:#0f172a;">
        <h2 style="margin:0 0 8px;color:#1d4ed8;">Login Email Verification</h2>
        <p style="margin:0 0 14px;font-size:14px;line-height:1.5;">
          Hello <strong>${escapeHtml(safeName)}</strong>, enter this OTP to verify <strong>${escapeHtml(input.email)}</strong> and sign in to MargSuraksha:
        </p>
        <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:16px;text-align:center;margin:16px 0;">
          <div style="font-size:28px;font-weight:700;letter-spacing:0.22em;color:#0f172a;">${escapeHtml(input.otp)}</div>
          <div style="font-size:12px;color:#475569;margin-top:6px;">Valid for 10 minutes</div>
        </div>
      </div>
    `.trim();
    return { subject: subject2, thankYouHeadline: thankYouHeadline2, text: text2, smsText: smsText2, html: html2 };
  }
  if (input.purpose === "forgot_email") {
    const subject2 = "MargSuraksha Registered Email Recovery OTP";
    const thankYouHeadline2 = `Email Recovery OTP for ${firstName}`;
    const text2 = [
      `Hello ${safeName},`,
      `We received a request to recover your registered MargSuraksha email address (${masked}).`,
      "",
      `Email Recovery OTP: ${input.otp}`,
      "Enter this code in the Forgot Email dialog within 10 minutes to reveal your full email address."
    ].join("\n");
    const smsText2 = `MargSuraksha Email Recovery OTP: ${input.otp} (account ${masked}). Valid 10 min.`;
    const html2 = `
      <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;color:#0f172a;">
        <h2 style="margin:0 0 8px;color:#1d4ed8;">Recover Your MargSuraksha Email</h2>
        <p style="margin:0 0 14px;font-size:14px;line-height:1.5;">
          Hello <strong>${escapeHtml(safeName)}</strong>, enter this OTP to reveal your registered email address (<strong>${escapeHtml(masked)}</strong>):
        </p>
        <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:16px;text-align:center;margin:16px 0;">
          <div style="font-size:28px;font-weight:700;letter-spacing:0.22em;color:#0f172a;">${escapeHtml(input.otp)}</div>
          <div style="font-size:12px;color:#475569;margin-top:6px;">Valid for 10 minutes</div>
        </div>
      </div>
    `.trim();
    return { subject: subject2, thankYouHeadline: thankYouHeadline2, text: text2, smsText: smsText2, html: html2 };
  }
  const subject = "MargSuraksha Password Reset OTP";
  const thankYouHeadline = `Reset Password OTP for ${firstName}`;
  const text = [
    `Hello ${safeName},`,
    `Use this one-time verification code to reset the password for ${input.email}:`,
    "",
    `Password Reset OTP: ${input.otp}`,
    "Valid for 10 minutes. If you did not request a password reset, ignore this message."
  ].join("\n");
  const smsText = `MargSuraksha Password Reset OTP for ${masked}: ${input.otp} (valid 10 min).`;
  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;color:#0f172a;">
      <h2 style="margin:0 0 8px;color:#1d4ed8;">Password Reset Verification</h2>
      <p style="margin:0 0 14px;font-size:14px;line-height:1.5;">
        Hello <strong>${escapeHtml(safeName)}</strong>, enter this OTP to verify <strong>${escapeHtml(input.email)}</strong> and set a new password:
      </p>
      <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:16px;text-align:center;margin:16px 0;">
        <div style="font-size:28px;font-weight:700;letter-spacing:0.22em;color:#0f172a;">${escapeHtml(input.otp)}</div>
        <div style="font-size:12px;color:#475569;margin-top:6px;">Valid for 10 minutes</div>
      </div>
    </div>
  `.trim();
  return { subject, thankYouHeadline, text, smsText, html };
}
async function sendEmailDirect(payload, env = process.env) {
  const smtpHost = (env.SMTP_HOST || "").trim();
  const smtpUser = (env.SMTP_USER || "").trim();
  const smtpPass = (env.SMTP_PASS || "").trim();
  const smtpFrom = (env.SMTP_FROM || smtpUser || "no-reply@margsuraksha.in").trim();
  if (isValidSmtpHost(smtpHost) && smtpUser && smtpPass) {
    try {
      const port = Number(env.SMTP_PORT || 587) || 587;
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port,
        secure: port === 465,
        connectionTimeout: 5e3,
        greetingTimeout: 5e3,
        socketTimeout: 8e3,
        auth: {
          user: smtpUser,
          pass: smtpPass
        }
      });
      await transporter.sendMail({
        from: smtpFrom,
        to: payload.to,
        subject: payload.subject,
        text: payload.text,
        html: payload.html
      });
      return { sent: true, provider: "smtp" };
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err && typeof err.code === "string" ? err.code : "SEND_FAILED";
      console.info(`SMTP email delivery unavailable (${code}); using fallback mode.`);
    }
  } else if (smtpHost) {
    console.info("SMTP_HOST is not a valid mail server hostname; using fallback mode.");
  }
  const webhookUrl = (env.EMAIL_WEBHOOK_URL || "").trim();
  if (webhookUrl && isSafeWebhookUrl(webhookUrl)) {
    try {
      const res = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: payload.to,
          from: smtpFrom,
          subject: payload.subject,
          text: payload.text,
          html: payload.html
        })
      });
      if (res.ok) {
        return { sent: true, provider: "webhook" };
      }
    } catch (err) {
      console.warn(
        `Webhook email delivery failed: ${err instanceof Error ? err.message : "unknown"}`
      );
    }
  }
  return { sent: false, provider: "none" };
}
async function sendSmsDirect(payload, env = process.env) {
  const sid = (env.TWILIO_ACCOUNT_SID || "").trim();
  const token = (env.TWILIO_AUTH_TOKEN || "").trim();
  const from = (env.TWILIO_FROM_NUMBER || "").trim();
  if (!sid || !token || !from || !payload.to.trim()) {
    return false;
  }
  try {
    const authHeader = Buffer.from(`${sid}:${token}`).toString("base64");
    const params = new URLSearchParams({
      To: payload.to.trim(),
      From: from,
      Body: payload.body
    });
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${authHeader}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: params.toString()
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}
function hasExternalMailerConfigured(env = process.env) {
  const hasSmtp = Boolean(
    isValidSmtpHost(env.SMTP_HOST) && (env.SMTP_USER || "").trim() && (env.SMTP_PASS || "").trim()
  );
  const hasWebhook = Boolean(
    (env.EMAIL_WEBHOOK_URL || "").trim() && isSafeWebhookUrl((env.EMAIL_WEBHOOK_URL || "").trim())
  );
  const hasTwilio = Boolean(
    (env.TWILIO_ACCOUNT_SID || "").trim() && (env.TWILIO_AUTH_TOKEN || "").trim() && (env.TWILIO_FROM_NUMBER || "").trim()
  );
  return hasSmtp || hasWebhook || hasTwilio;
}
async function dispatchAuthOtpAndMessage(input) {
  const built = buildAuthMessageContent({
    purpose: input.purpose,
    name: input.name,
    email: input.email,
    otp: input.otp,
    preferredLang: input.preferredLang,
    role: input.role
  });
  const emailResult = await sendEmailDirect({
    to: input.email,
    subject: built.subject,
    text: built.text,
    html: built.html
  });
  const smsSent = input.phone && input.phone.trim().length >= 8 ? await sendSmsDirect({ to: input.phone, body: built.smsText }) : false;
  const redactedText = built.text.replace(new RegExp(input.otp, "g"), "\u2022\u2022\u2022\u2022\u2022\u2022");
  const redactedSms = built.smsText.replace(new RegExp(input.otp, "g"), "\u2022\u2022\u2022\u2022\u2022\u2022");
  try {
    const db = getDb();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
       VALUES (?, 'in_app', ?, ?, 'sent', ?)`
    ).run(input.userId, built.subject, redactedText, now);
    db.prepare(
      `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
       VALUES (?, 'email', ?, ?, ?, ?)`
    ).run(input.userId, built.subject, redactedText, emailResult.sent ? "sent" : "skipped", now);
    if (input.phone && input.phone.trim().length >= 8) {
      db.prepare(
        `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
         VALUES (?, 'sms', ?, ?, ?, ?)`
      ).run(input.userId, built.subject, redactedSms, smsSent ? "sent" : "skipped", now);
    }
  } catch (err) {
    console.warn(
      `Notification log insert skipped: ${err instanceof Error ? err.message : "unknown"}`
    );
  }
  const deliveryMode = emailResult.sent || smsSent ? "live" : process.env.NODE_ENV === "production" ? "unconfigured_mailer" : "sandbox_preview";
  const channel = input.phone && input.phone.trim().length >= 8 ? "email_and_sms" : "email";
  const messagePreview = {
    channel,
    recipientEmail: maskEmail(input.email),
    recipientPhone: maskPhone(input.phone),
    subject: built.subject,
    thankYouHeadline: built.thankYouHeadline,
    text: deliveryMode === "sandbox_preview" ? built.text : redactedText,
    smsText: input.phone && input.phone.trim().length >= 8 ? deliveryMode === "sandbox_preview" ? built.smsText : redactedSms : null,
    otpPreview: deliveryMode === "sandbox_preview" ? input.otp : void 0,
    deliveryMode
  };
  return {
    deliveryMode,
    emailSent: emailResult.sent,
    smsSent,
    messagePreview
  };
}

// src/server/notifications.ts
async function dispatchSafetyNotification(input) {
  const db = getDb();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
     VALUES (?, 'in_app', ?, ?, 'sent', ?)`
  ).run(input.userId, input.title, input.body, now);
  let smsStatus = "skipped";
  if (input.sendSms && input.phone) {
    const hasTwilio = Boolean(
      process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER
    );
    if (hasTwilio) {
      const ok = await sendSmsDirect({
        to: input.phone,
        body: `${input.title}: ${input.body}`
      });
      smsStatus = ok ? "sent" : "failed";
    }
    db.prepare(
      `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
       VALUES (?, 'sms', ?, ?, ?, ?)`
    ).run(input.userId, input.title, input.body, smsStatus, now);
  }
  let emailStatus = "skipped";
  if (input.sendEmail && input.email) {
    const hasEmailProvider = Boolean(
      isValidSmtpHost(process.env.SMTP_HOST) && process.env.SMTP_USER && process.env.SMTP_PASS || isSafeWebhookUrl(process.env.EMAIL_WEBHOOK_URL || "")
    );
    if (hasEmailProvider) {
      const result = await sendEmailDirect({
        to: input.email,
        subject: input.title,
        text: input.body
      });
      emailStatus = result.sent ? "sent" : "failed";
    }
    db.prepare(
      `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
       VALUES (?, 'email', ?, ?, ?, ?)`
    ).run(input.userId, input.title, input.body, emailStatus, now);
  }
  return { inAppLogged: true, smsStatus, emailStatus };
}

// src/services/geo.ts
var EARTH_RADIUS_M = 6371e3;
function toRad(deg) {
  return deg * Math.PI / 180;
}
function haversineDistanceM(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}
function calculateBearingDeg(lat1, lng1, lat2, lng2) {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lng2 - lng1);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const theta = Math.atan2(y, x);
  return (theta * 180 / Math.PI + 360) % 360;
}
function projectPointOntoPolyline(lat, lng, polyline) {
  if (polyline.length === 0) {
    return { distanceToRouteM: Infinity, distanceAlongRouteM: 0, closestSegmentIndex: 0 };
  }
  if (polyline.length === 1) {
    return {
      distanceToRouteM: haversineDistanceM(lat, lng, polyline[0][0], polyline[0][1]),
      distanceAlongRouteM: 0,
      closestSegmentIndex: 0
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
    closestSegmentIndex: bestSegmentIndex
  };
}
var DEFAULT_WARNING_THRESHOLDS_M = {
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
  school_zone: 250
};
function computeEffectiveWarningDistanceM(hazard, speedKmh, visibilityFactor = "clear") {
  const baseThreshold = hazard.warningDistanceM || DEFAULT_WARNING_THRESHOLDS_M[hazard.category] || 300;
  const speedMs = Math.max(0, speedKmh) / 3.6;
  const stoppingDistanceM = speedMs * 1.5 + speedMs * speedMs / (2 * 5.5);
  const speedBoost = Math.max(0, stoppingDistanceM * 1.8);
  const severityMultiplier = {
    LOW: 0.9,
    MEDIUM: 1,
    HIGH: 1.2,
    CRITICAL: 1.35
  };
  const visibilityMultiplier = visibilityFactor === "fog" ? 1.35 : visibilityFactor === "rain" ? 1.2 : 1;
  return Math.round(
    Math.max(baseThreshold, baseThreshold + speedBoost) * severityMultiplier[hazard.riskLevel] * visibilityMultiplier
  );
}
function matchHazardsAlongRoute(polyline, hazards, corridorToleranceM = 1200, nowIso = (/* @__PURE__ */ new Date()).toISOString()) {
  const nowMs = Date.parse(nowIso);
  const hits = [];
  for (const hazard of hazards) {
    if (!hazard.active) continue;
    if (hazard.verificationStatus !== "verified") continue;
    if (hazard.expiryDate && Date.parse(hazard.expiryDate) < nowMs) continue;
    const proj = projectPointOntoPolyline(hazard.latitude, hazard.longitude, polyline);
    if (proj.distanceToRouteM <= corridorToleranceM) {
      hits.push({
        hazard,
        distanceFromStartM: Math.round(proj.distanceAlongRouteM),
        distanceToRouteM: Math.round(proj.distanceToRouteM)
      });
    }
  }
  return hits.sort((a, b) => a.distanceFromStartM - b.distanceFromStartM);
}
function detectUpcomingRouteHazards(params) {
  const {
    driverLat,
    driverLng,
    speedKmh,
    polyline,
    routeHazards,
    visibilityFactor = "clear",
    alreadyAlertedMap,
    nowMs = Date.now(),
    cooldownMs = 18e4
  } = params;
  const driverProj = projectPointOntoPolyline(driverLat, driverLng, polyline);
  const upcomingAhead = [];
  const triggeredAlerts = [];
  for (const hit of routeHazards) {
    const deltaAheadM = hit.distanceFromStartM - driverProj.distanceAlongRouteM;
    if (deltaAheadM < -40) continue;
    const voiceThresholdM = computeEffectiveWarningDistanceM(
      hit.hazard,
      speedKmh,
      visibilityFactor
    );
    const warningNotifyM = Math.max(500, voiceThresholdM + 200);
    const infoDisplayM = Math.max(1e3, warningNotifyM + 400);
    let alertStage;
    if (deltaAheadM <= voiceThresholdM) {
      alertStage = "voice_300m";
    } else if (deltaAheadM <= warningNotifyM) {
      alertStage = "warning_500m";
    } else if (deltaAheadM <= infoDisplayM) {
      alertStage = "info_1km";
    }
    const enriched = {
      ...hit,
      remainingAheadM: Math.max(0, Math.round(deltaAheadM)),
      effectiveWarningDistanceM: voiceThresholdM,
      alertStage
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

// src/services/navigationAlerts.ts
function modifierPhraseEn(type, modifier) {
  if (type === "depart") return "Head out";
  if (type === "arrive") return "Arrive at destination";
  if (type === "roundabout" || type === "rotary") {
    return modifier ? `Enter roundabout and exit ${modifier}` : "Enter roundabout";
  }
  if (type === "fork") {
    if (modifier?.includes("left")) return "Keep left at fork";
    if (modifier?.includes("right")) return "Keep right at fork";
    return "Continue at fork";
  }
  if (type === "off ramp" || type === "ramp") {
    if (modifier?.includes("left")) return "Take left exit ramp";
    if (modifier?.includes("right")) return "Take right exit ramp";
    return "Take exit ramp";
  }
  if (type === "merge") return "Merge onto highway";
  switch (modifier) {
    case "left":
      return "Take left";
    case "slight left":
      return "Keep slight left";
    case "sharp left":
      return "Take sharp left";
    case "right":
      return "Take right";
    case "slight right":
      return "Keep slight right";
    case "sharp right":
      return "Take sharp right";
    case "uturn":
      return "Make a U-turn";
    case "straight":
      return type === "continue" || type === "new name" ? "Continue straight" : "Go straight";
    default:
      return type === "turn" ? "Turn ahead" : "Continue straight";
  }
}
function modifierPhraseKn(type, modifier) {
  if (type === "depart") return "\u0CAA\u0CCD\u0CB0\u0CAF\u0CBE\u0CA3 \u0CAA\u0CCD\u0CB0\u0CBE\u0CB0\u0C82\u0CAD\u0CBF\u0CB8\u0CBF";
  if (type === "arrive") return "\u0C97\u0CAE\u0CCD\u0CAF\u0CB8\u0CCD\u0CA5\u0CBE\u0CA8 \u0CA4\u0CB2\u0CC1\u0CAA\u0CBF";
  if (type === "roundabout" || type === "rotary") return "\u0CB8\u0CC1\u0CA4\u0CCD\u0CA4\u0CC1\u0CB5\u0CB0\u0CBF\u0CA8\u0CB2\u0CCD\u0CB2\u0CBF \u0CAE\u0CC1\u0C82\u0CA6\u0CC1\u0CB5\u0CB0\u0CBF\u0CAF\u0CBF\u0CB0\u0CBF";
  if (type === "fork") {
    if (modifier?.includes("left")) return "\u0C95\u0CB5\u0CB2\u0CBF\u0CA8\u0CB2\u0CCD\u0CB2\u0CBF \u0C8E\u0CA1\u0C95\u0CCD\u0C95\u0CC6 \u0C87\u0CB0\u0CBF";
    if (modifier?.includes("right")) return "\u0C95\u0CB5\u0CB2\u0CBF\u0CA8\u0CB2\u0CCD\u0CB2\u0CBF \u0CAC\u0CB2\u0C95\u0CCD\u0C95\u0CC6 \u0C87\u0CB0\u0CBF";
    return "\u0C95\u0CB5\u0CB2\u0CBF\u0CA8\u0CB2\u0CCD\u0CB2\u0CBF \u0CAE\u0CC1\u0C82\u0CA6\u0CC1\u0CB5\u0CB0\u0CBF\u0CAF\u0CBF\u0CB0\u0CBF";
  }
  if (type === "off ramp" || type === "ramp") {
    if (modifier?.includes("left")) return "\u0C8E\u0CA1 \u0CA8\u0CBF\u0CB0\u0CCD\u0C97\u0CAE\u0CA8 \u0CB0\u0CB8\u0CCD\u0CA4\u0CC6 \u0CA4\u0CC6\u0C97\u0CC6\u0CA6\u0CC1\u0C95\u0CCA\u0CB3\u0CCD\u0CB3\u0CBF";
    if (modifier?.includes("right")) return "\u0CAC\u0CB2 \u0CA8\u0CBF\u0CB0\u0CCD\u0C97\u0CAE\u0CA8 \u0CB0\u0CB8\u0CCD\u0CA4\u0CC6 \u0CA4\u0CC6\u0C97\u0CC6\u0CA6\u0CC1\u0C95\u0CCA\u0CB3\u0CCD\u0CB3\u0CBF";
    return "\u0CA8\u0CBF\u0CB0\u0CCD\u0C97\u0CAE\u0CA8 \u0CB0\u0CB8\u0CCD\u0CA4\u0CC6 \u0CA4\u0CC6\u0C97\u0CC6\u0CA6\u0CC1\u0C95\u0CCA\u0CB3\u0CCD\u0CB3\u0CBF";
  }
  switch (modifier) {
    case "left":
      return "\u0C8E\u0CA1\u0C95\u0CCD\u0C95\u0CC6 \u0CA4\u0CBF\u0CB0\u0CC1\u0C97\u0CBF";
    case "slight left":
      return "\u0CB8\u0CCD\u0CB5\u0CB2\u0CCD\u0CAA \u0C8E\u0CA1\u0C95\u0CCD\u0C95\u0CC6 \u0CA4\u0CBF\u0CB0\u0CC1\u0C97\u0CBF";
    case "sharp left":
      return "\u0CA4\u0CC0\u0C95\u0CCD\u0CB7\u0CCD\u0CA3\u0CB5\u0CBE\u0C97\u0CBF \u0C8E\u0CA1\u0C95\u0CCD\u0C95\u0CC6 \u0CA4\u0CBF\u0CB0\u0CC1\u0C97\u0CBF";
    case "right":
      return "\u0CAC\u0CB2\u0C95\u0CCD\u0C95\u0CC6 \u0CA4\u0CBF\u0CB0\u0CC1\u0C97\u0CBF";
    case "slight right":
      return "\u0CB8\u0CCD\u0CB5\u0CB2\u0CCD\u0CAA \u0CAC\u0CB2\u0C95\u0CCD\u0C95\u0CC6 \u0CA4\u0CBF\u0CB0\u0CC1\u0C97\u0CBF";
    case "sharp right":
      return "\u0CA4\u0CC0\u0C95\u0CCD\u0CB7\u0CCD\u0CA3\u0CB5\u0CBE\u0C97\u0CBF \u0CAC\u0CB2\u0C95\u0CCD\u0C95\u0CC6 \u0CA4\u0CBF\u0CB0\u0CC1\u0C97\u0CBF";
    case "uturn":
      return "\u0CAF\u0CC1-\u0C9F\u0CB0\u0CCD\u0CA8\u0CCD \u0CA4\u0CC6\u0C97\u0CC6\u0CA6\u0CC1\u0C95\u0CCA\u0CB3\u0CCD\u0CB3\u0CBF";
    default:
      return "\u0CA8\u0CC7\u0CB0\u0CB5\u0CBE\u0C97\u0CBF \u0CAE\u0CC1\u0C82\u0CA6\u0CC1\u0CB5\u0CB0\u0CBF\u0CAF\u0CBF\u0CB0\u0CBF";
  }
}
function buildManeuversFromOsrmSteps(osrmSteps, polyline) {
  if (!Array.isArray(osrmSteps) || osrmSteps.length === 0) {
    return buildManeuversFromGeometry(polyline);
  }
  let cumulativeM = 0;
  const steps = [];
  for (let i = 0; i < osrmSteps.length; i++) {
    const raw = osrmSteps[i];
    if (!raw || !raw.maneuver || !Array.isArray(raw.maneuver.location) || raw.maneuver.location.length < 2) {
      continue;
    }
    const [lng, lat] = raw.maneuver.location;
    const roadName = raw.name?.trim() || "";
    const type = raw.maneuver.type || "continue";
    const modifier = raw.maneuver.modifier;
    const isMidArrive = type === "arrive" && i < osrmSteps.length - 1;
    const isMidDepart = type === "depart" && i > 0;
    const isTrivialNewName = type === "new name" && (!modifier || modifier === "straight") && i > 0 && i < osrmSteps.length - 1;
    if (isMidArrive || isTrivialNewName) {
      cumulativeM += Math.max(0, raw.distance || 0);
      continue;
    }
    if (isMidDepart) {
      if (!roadName) {
        cumulativeM += Math.max(0, raw.distance || 0);
        continue;
      }
    }
    const effectiveType = isMidDepart ? "continue" : type;
    const baseEn = modifierPhraseEn(effectiveType, modifier);
    const baseKn = modifierPhraseKn(effectiveType, modifier);
    const roadSuffixEn = roadName && effectiveType !== "arrive" ? ` onto ${roadName}` : "";
    const roadSuffixKn = roadName && effectiveType !== "arrive" ? ` (${roadName})` : "";
    const projDistM = polyline.length >= 2 ? Math.round(projectPointOntoPolyline(lat, lng, polyline).distanceAlongRouteM) : Math.round(cumulativeM);
    steps.push({
      id: `step-${i}`,
      index: steps.length,
      type: effectiveType,
      modifier,
      roadName: roadName || (effectiveType === "arrive" ? "Destination" : "Route Corridor"),
      location: [lat, lng],
      distanceFromStartM: i === 0 ? 0 : Math.max(Math.round(cumulativeM), projDistM),
      stepDistanceM: Math.round(raw.distance || 0),
      instructionEn: `${baseEn}${roadSuffixEn}`,
      instructionKn: `${baseKn}${roadSuffixKn}`
    });
    cumulativeM += Math.max(0, raw.distance || 0);
  }
  return steps;
}
function buildManeuversFromGeometry(polyline, roadLabel = "Highway Corridor") {
  if (polyline.length < 2) return [];
  const steps = [
    {
      id: "step-0",
      index: 0,
      type: "depart",
      modifier: "straight",
      roadName: roadLabel,
      location: polyline[0],
      distanceFromStartM: 0,
      stepDistanceM: 0,
      instructionEn: `Head out on ${roadLabel}`,
      instructionKn: `${roadLabel} \u0CAE\u0CC2\u0CB2\u0C95 \u0CAA\u0CCD\u0CB0\u0CAF\u0CBE\u0CA3 \u0CAA\u0CCD\u0CB0\u0CBE\u0CB0\u0C82\u0CAD\u0CBF\u0CB8\u0CBF`
    }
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
    let delta = (b2 - b1 + 540) % 360 - 180;
    const absDelta = Math.abs(delta);
    if (absDelta >= 22 && cumulativeM - lastTurnAtM >= 400) {
      let modifier;
      if (delta > 0) {
        modifier = absDelta >= 100 ? "sharp right" : absDelta >= 42 ? "right" : "slight right";
      } else {
        modifier = absDelta >= 100 ? "sharp left" : absDelta >= 42 ? "left" : "slight left";
      }
      const baseEn = modifierPhraseEn("turn", modifier);
      const baseKn = modifierPhraseKn("turn", modifier);
      steps.push({
        id: `step-${steps.length}`,
        index: steps.length,
        type: "turn",
        modifier,
        roadName: roadLabel,
        location: curr,
        distanceFromStartM: Math.round(cumulativeM),
        stepDistanceM: Math.round(cumulativeM - lastTurnAtM),
        instructionEn: baseEn,
        instructionKn: baseKn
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
    type: "arrive",
    roadName: "Destination",
    location: polyline[polyline.length - 1],
    distanceFromStartM: Math.round(cumulativeM),
    stepDistanceM: Math.round(cumulativeM - lastTurnAtM),
    instructionEn: "Arrive at destination",
    instructionKn: "\u0C97\u0CAE\u0CCD\u0CAF\u0CB8\u0CCD\u0CA5\u0CBE\u0CA8 \u0CA4\u0CB2\u0CC1\u0CAA\u0CBF"
  });
  return steps;
}

// src/services/riskEngine.ts
var GEOMETRY_CATEGORIES = /* @__PURE__ */ new Set([
  "sharp_curve",
  "hairpin_bend",
  "steep_hill",
  "narrow_bridge",
  "blind_crossing"
]);
var WEATHER_SENSITIVE_CATEGORIES = /* @__PURE__ */ new Set([
  "fog_prone",
  "landslide_prone",
  "waterlogging"
]);
var ROUTE_RISK_DISCLAIMER = "Risk scores are estimates derived from available verified hazard records, route geometry, and selected conditions. They do not guarantee road safety.";
function calculateRouteRisk(inputs) {
  const distanceKm = Math.max(1, inputs.distanceKm);
  const hits = inputs.hazardsOnRoute;
  let blackspotPoints = 0;
  let generalHazardPoints = 0;
  let geometryPoints = 0;
  let weatherSensitivePoints = 0;
  let constructionPoints = 0;
  for (const hit of hits) {
    const h = hit.hazard;
    const severityMultiplier = h.riskLevel === "CRITICAL" ? 1.6 : h.riskLevel === "HIGH" ? 1.25 : h.riskLevel === "MEDIUM" ? 0.9 : 0.55;
    if (h.category === "accident_blackspot" || h.category === "dangerous_intersection") {
      blackspotPoints += 11 * severityMultiplier;
    } else if (h.category === "road_construction") {
      constructionPoints += 8 * severityMultiplier;
    } else if (GEOMETRY_CATEGORIES.has(h.category)) {
      geometryPoints += 9 * severityMultiplier;
    } else if (WEATHER_SENSITIVE_CATEGORIES.has(h.category)) {
      weatherSensitivePoints += 9 * severityMultiplier;
    } else {
      generalHazardPoints += 7 * severityMultiplier;
    }
  }
  const densityFactor = Math.min(2.2, Math.max(0.65, 100 / Math.max(25, distanceKm)));
  const accidentRiskWeight = Math.min(30, Math.round(blackspotPoints * densityFactor * 0.65));
  const hazardDensityWeight = Math.min(
    25,
    Math.round((hits.length * 2.5 + generalHazardPoints * 0.5) * densityFactor)
  );
  const roadGeometryWeight = Math.min(20, Math.round(geometryPoints * densityFactor * 0.65));
  const weatherMultiplier = inputs.weatherCondition === "Storm" ? 1.6 : inputs.weatherCondition === "Fog" ? 1.45 : inputs.weatherCondition === "Rain" ? 1.25 : 0.7;
  const baseWeatherScore = weatherSensitivePoints * densityFactor * 0.65 + (inputs.weatherCondition === "Clear" || !inputs.weatherCondition ? 2 : 8);
  const weatherRiskWeight = Math.min(15, Math.round(baseWeatherScore * weatherMultiplier));
  const constructionRiskWeight = Math.min(10, Math.round(constructionPoints * densityFactor * 0.75));
  const totalScore = Math.max(
    4,
    Math.min(
      100,
      accidentRiskWeight + hazardDensityWeight + roadGeometryWeight + weatherRiskWeight + constructionRiskWeight
    )
  );
  let riskCategory = "Low";
  if (totalScore >= 70) riskCategory = "High";
  else if (totalScore >= 48) riskCategory = "Medium";
  else if (totalScore >= 28) riskCategory = "Medium-Low";
  const dataConfidence = hits.length >= 4 ? "High" : hits.length >= 1 ? "Moderate" : "Limited";
  return {
    accidentRiskWeight,
    hazardDensityWeight,
    roadGeometryWeight,
    weatherRiskWeight,
    constructionRiskWeight,
    totalScore,
    riskCategory,
    dataConfidence,
    disclaimer: ROUTE_RISK_DISCLAIMER
  };
}

// src/server/routing.ts
var INDIAN_CITY_GAZETTEER = [
  { keys: ["bengaluru", "bangalore", "blr"], name: "Bengaluru, Karnataka", lat: 12.9716, lng: 77.5946 },
  { keys: ["chikkamagaluru", "chikmagalur"], name: "Chikkamagaluru, Karnataka", lat: 13.3161, lng: 75.772 },
  { keys: ["mysuru", "mysore"], name: "Mysuru, Karnataka", lat: 12.2958, lng: 76.6394 },
  { keys: ["mangaluru", "mangalore"], name: "Mangaluru, Karnataka", lat: 12.9141, lng: 74.856 },
  { keys: ["kolar gold fields", "kgf", "robertsonpet"], name: "Kolar Gold Fields, Karnataka", lat: 12.9585, lng: 78.271 },
  { keys: ["kolar"], name: "Kolar, Karnataka", lat: 13.1367, lng: 78.1292 },
  { keys: ["chitradurga"], name: "Chitradurga, Karnataka", lat: 14.2251, lng: 76.398 },
  { keys: ["tirupati", "tirumala"], name: "Tirupati, Andhra Pradesh", lat: 13.6288, lng: 79.4192 },
  { keys: ["hassan"], name: "Hassan, Karnataka", lat: 13.0033, lng: 76.1004 },
  { keys: ["charmadi ghat", "charmadi"], name: "Charmadi Ghat, Karnataka", lat: 13.0762, lng: 75.448 },
  { keys: ["shiradi ghat", "shiradi"], name: "Shiradi Ghat, Karnataka", lat: 12.838, lng: 75.692 },
  { keys: ["agumbe ghat", "agumbe"], name: "Agumbe Ghat, Karnataka", lat: 13.503, lng: 75.091 },
  { keys: ["nandi hills", "nandi"], name: "Nandi Hills, Karnataka", lat: 13.3702, lng: 77.6835 },
  { keys: ["tumakuru", "tumkur"], name: "Tumakuru, Karnataka", lat: 13.3379, lng: 77.1173 },
  { keys: ["shivamogga", "shimoga"], name: "Shivamogga, Karnataka", lat: 13.9299, lng: 75.5681 },
  { keys: ["hubballi", "hubli"], name: "Hubballi, Karnataka", lat: 15.3647, lng: 75.124 },
  { keys: ["dharwad"], name: "Dharwad, Karnataka", lat: 15.4589, lng: 75.0078 },
  { keys: ["belagavi", "belgaum"], name: "Belagavi, Karnataka", lat: 15.8497, lng: 74.4977 },
  { keys: ["davanagere", "davangere"], name: "Davanagere, Karnataka", lat: 14.4644, lng: 75.9218 },
  { keys: ["udupi"], name: "Udupi, Karnataka", lat: 13.3409, lng: 74.7421 },
  { keys: ["madikeri", "coorg", "kodagu"], name: "Madikeri (Coorg), Karnataka", lat: 12.4244, lng: 75.7382 },
  { keys: ["mandya"], name: "Mandya, Karnataka", lat: 12.5218, lng: 76.8951 },
  { keys: ["ramanagara"], name: "Ramanagara, Karnataka", lat: 12.715, lng: 77.2813 },
  { keys: ["channapatna"], name: "Channapatna, Karnataka", lat: 12.6518, lng: 77.2066 },
  { keys: ["channarayapatna"], name: "Channarayapatna, Karnataka", lat: 12.9058, lng: 76.3897 },
  { keys: ["ballari", "bellary"], name: "Ballari, Karnataka", lat: 15.1394, lng: 76.9214 },
  { keys: ["hosapete", "hospet", "hampi"], name: "Hosapete, Karnataka", lat: 15.2689, lng: 76.3909 },
  { keys: ["kalaburagi", "gulbarga"], name: "Kalaburagi, Karnataka", lat: 17.3297, lng: 76.8343 },
  { keys: ["vijayapura", "bijapur"], name: "Vijayapura, Karnataka", lat: 16.8302, lng: 75.71 },
  { keys: ["bidar"], name: "Bidar, Karnataka", lat: 17.9104, lng: 77.5199 },
  { keys: ["karwar"], name: "Karwar, Karnataka", lat: 14.8136, lng: 74.1297 },
  { keys: ["gokarna"], name: "Gokarna, Karnataka", lat: 14.5479, lng: 74.3188 },
  { keys: ["sringeri"], name: "Sringeri, Karnataka", lat: 13.4198, lng: 75.2528 },
  { keys: ["kundapura"], name: "Kundapura, Karnataka", lat: 13.6316, lng: 74.6914 },
  { keys: ["bhatkal"], name: "Bhatkal, Karnataka", lat: 13.9852, lng: 74.5579 },
  { keys: ["puttur"], name: "Puttur, Karnataka", lat: 12.7687, lng: 75.2071 },
  { keys: ["sullia"], name: "Sullia, Karnataka", lat: 12.5637, lng: 75.3886 },
  { keys: ["chikkaballapur", "chikballapur"], name: "Chikkaballapur, Karnataka", lat: 13.4355, lng: 77.7315 },
  { keys: ["kanakapura"], name: "Kanakapura, Karnataka", lat: 12.5462, lng: 77.4199 },
  { keys: ["nanjangud"], name: "Nanjangud, Karnataka", lat: 12.119, lng: 76.6805 },
  { keys: ["hunsur"], name: "Hunsur, Karnataka", lat: 12.3046, lng: 76.2869 },
  { keys: ["belur"], name: "Belur, Karnataka", lat: 13.1623, lng: 75.8648 },
  { keys: ["sakleshpur"], name: "Sakleshpur, Karnataka", lat: 12.9442, lng: 75.7866 },
  { keys: ["hosur"], name: "Hosur, Tamil Nadu", lat: 12.7409, lng: 77.8253 },
  { keys: ["vellore"], name: "Vellore, Tamil Nadu", lat: 12.9165, lng: 79.1325 },
  { keys: ["chennai", "madras"], name: "Chennai, Tamil Nadu", lat: 13.0827, lng: 80.2707 },
  { keys: ["coimbatore"], name: "Coimbatore, Tamil Nadu", lat: 11.0168, lng: 76.9558 },
  { keys: ["ooty", "udhagamandalam"], name: "Ooty, Tamil Nadu", lat: 11.4102, lng: 76.695 },
  { keys: ["wayanad", "kalpetta"], name: "Wayanad, Kerala", lat: 11.6103, lng: 76.082 },
  { keys: ["hyderabad"], name: "Hyderabad, Telangana", lat: 17.385, lng: 78.4867 },
  { keys: ["pune"], name: "Pune, Maharashtra", lat: 18.5204, lng: 73.8567 },
  { keys: ["lonavala", "khandala"], name: "Lonavala\u2013Khandala, Maharashtra", lat: 18.758, lng: 73.385 },
  { keys: ["manali"], name: "Manali, Himachal Pradesh", lat: 32.2432, lng: 77.1892 },
  { keys: ["shimla"], name: "Shimla, Himachal Pradesh", lat: 31.1048, lng: 77.1734 },
  { keys: ["rishikesh"], name: "Rishikesh, Uttarakhand", lat: 30.0869, lng: 78.2676 },
  { keys: ["gangtok"], name: "Gangtok, Sikkim", lat: 27.3314, lng: 88.6138 }
];
var geocodeCache = /* @__PURE__ */ new Map();
function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
async function geocodeLocation(query) {
  const clean = query.trim().toLowerCase();
  if (!clean) return null;
  if (geocodeCache.has(clean)) {
    return geocodeCache.get(clean);
  }
  for (const item of INDIAN_CITY_GAZETTEER) {
    if (item.keys.some((k) => {
      if (clean === k) return true;
      return new RegExp(`(^|[^a-z0-9])${escapeRegex(k)}([^a-z0-9]|$)`, "i").test(clean);
    })) {
      const hit = {
        name: item.name,
        latitude: item.lat,
        longitude: item.lng,
        source: "built_in_gazetteer"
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
        "User-Agent": "MargSuraksha-RoadSafetyApp/1.0 (academic-project)",
        Accept: "application/json"
      },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data.length > 0) {
        const hit = {
          name: data[0].display_name.split(",").slice(0, 2).join(","),
          latitude: Number(data[0].lat),
          longitude: Number(data[0].lon),
          source: "nominatim"
        };
        geocodeCache.set(clean, hit);
        return hit;
      }
    }
  } catch {
  }
  return null;
}
function buildCurvedFallbackCorridor(origin, destination, offsetFactor) {
  const steps = 18;
  const pts = [];
  const dLat = destination[0] - origin[0];
  const dLng = destination[1] - origin[1];
  const perpLat = -dLng;
  const perpLng = dLat;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const arch = Math.sin(Math.PI * t) * offsetFactor;
    pts.push([
      Number((origin[0] + dLat * t + perpLat * arch).toFixed(5)),
      Number((origin[1] + dLng * t + perpLng * arch).toFixed(5))
    ]);
  }
  return pts;
}
async function fetchSingleOsrmVia(waypoints, roadType) {
  try {
    const coordStr = waypoints.map(([lat, lng]) => `${lng},${lat}`).join(";");
    const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&steps=true`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5e3);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    const r = data.routes?.[0];
    if (data.code !== "Ok" || !r) return null;
    const poly = r.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
    const rawSteps = r.legs?.flatMap((leg) => leg.steps ?? []) ?? [];
    return {
      distanceKm: Math.round(r.distance / 1e3 * 10) / 10,
      durationMin: Math.round(r.duration / 60),
      roadType,
      geometry: poly,
      steps: buildManeuversFromOsrmSteps(rawSteps, poly),
      source: "osrm"
    };
  } catch {
    return null;
  }
}
async function fetchOsrmRoutes(origin, destination) {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${origin[1]},${origin[0]};${destination[1]},${destination[0]}?alternatives=3&overview=full&geometries=geojson&steps=true`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    if (data.code !== "Ok" || !data.routes || data.routes.length === 0) {
      return null;
    }
    const routes = data.routes.map((r, idx) => {
      const poly = r.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
      const rawSteps = r.legs?.flatMap((leg) => leg.steps ?? []) ?? [];
      return {
        distanceKm: Math.round(r.distance / 1e3 * 10) / 10,
        durationMin: Math.round(r.duration / 60),
        roadType: idx === 0 ? "National Highway / Primary Corridor" : "Alternate State Highway Corridor",
        geometry: poly,
        steps: buildManeuversFromOsrmSteps(rawSteps, poly),
        source: "osrm"
      };
    });
    if (routes.length < 3) {
      const midLat = (origin[0] + destination[0]) / 2;
      const midLng = (origin[1] + destination[1]) / 2;
      const dLat = destination[0] - origin[0];
      const dLng = destination[1] - origin[1];
      const isBlrToCkm = haversineDistanceM(origin[0], origin[1], 12.9716, 77.5946) < 4e4 && haversineDistanceM(destination[0], destination[1], 13.3161, 75.772) < 4e4;
      const viaCandidates = isBlrToCkm ? [
        {
          pts: [origin, [13.3379, 77.1173], [13.311, 76.254], destination],
          label: "NH-48 Tumakuru\u2013Arsikere\u2013Kadur Highway"
        },
        {
          pts: [origin, [13.0229, 77.026], [13.1623, 75.8648], destination],
          label: "Kunigal\u2013Belur Regional Corridor"
        }
      ] : [
        {
          pts: [origin, [midLat + dLng * 0.14, midLng - dLat * 0.14], destination],
          label: "Northern Alternate Road Corridor"
        },
        {
          pts: [origin, [midLat - dLng * 0.14, midLng + dLat * 0.14], destination],
          label: "Southern Alternate Road Corridor"
        }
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
function buildFallbackRoutes(origin, destination) {
  const directM = haversineDistanceM(origin[0], origin[1], destination[0], destination[1]);
  const baseKm = Math.max(5, Math.round(directM / 1e3 * 1.24 * 10) / 10);
  const isBlrToCkm = haversineDistanceM(origin[0], origin[1], 12.9716, 77.5946) < 4e4 && haversineDistanceM(destination[0], destination[1], 13.3161, 75.772) < 4e4;
  if (isBlrToCkm) {
    const fastestPts = [
      origin,
      [13.0996, 77.3941],
      // Nelamangala NH-75
      [13.0229, 77.026],
      // Kunigal
      [12.9058, 76.3897],
      // Channarayapatna
      [13.0033, 76.1004],
      // Hassan
      [13.1575, 75.862],
      // Belur road
      [13.283, 75.792],
      // Mugthihalli
      destination
    ];
    const saferPts = [
      origin,
      [13.2265, 77.243],
      // Dobbaspet NH-48
      [13.3379, 77.1173],
      // Tumakuru
      [13.255, 76.471],
      // Tiptur
      [13.311, 76.254],
      // Arsikere
      [13.3442, 75.8935],
      // Kadur
      destination
    ];
    const balancedPts = [
      origin,
      [13.0996, 77.3941],
      [13.0229, 77.026],
      [13.135, 76.45],
      [13.195, 76.11],
      [13.283, 75.792],
      destination
    ];
    return [
      {
        distanceKm: 243.4,
        durationMin: 265,
        roadType: "NH-75 Expressway & Belur Corridor",
        geometry: fastestPts,
        source: "corridor_fallback"
      },
      {
        distanceKm: 268.2,
        durationMin: 305,
        roadType: "NH-48 Tumakuru\u2013Arsikere\u2013Kadur Highway",
        geometry: saferPts,
        source: "corridor_fallback"
      },
      {
        distanceKm: 254,
        durationMin: 282,
        roadType: "Hybrid State Highway Corridor",
        geometry: balancedPts,
        source: "corridor_fallback"
      }
    ];
  }
  return [
    {
      distanceKm: baseKm,
      durationMin: Math.round(baseKm / 54 * 60),
      roadType: "Primary Highway Corridor",
      geometry: buildCurvedFallbackCorridor(origin, destination, 0.02),
      source: "corridor_fallback"
    },
    {
      distanceKm: Math.round(baseKm * 1.11 * 10) / 10,
      durationMin: Math.round(baseKm * 1.11 / 50 * 60),
      roadType: "Alternate Bypass Corridor",
      geometry: buildCurvedFallbackCorridor(origin, destination, -0.14),
      source: "corridor_fallback"
    },
    {
      distanceKm: Math.round(baseKm * 1.05 * 10) / 10,
      durationMin: Math.round(baseKm * 1.05 / 52 * 60),
      roadType: "Balanced Arterial Route",
      geometry: buildCurvedFallbackCorridor(origin, destination, 0.11),
      source: "corridor_fallback"
    }
  ];
}
async function planSmartRoutes(params) {
  const { origin, destination, hazards, weatherCondition = "Clear" } = params;
  let rawRoutes = await fetchOsrmRoutes(origin, destination);
  if (!rawRoutes || rawRoutes.length === 0) {
    rawRoutes = buildFallbackRoutes(origin, destination);
  }
  if (rawRoutes.length === 1) {
    const base = rawRoutes[0];
    rawRoutes = [
      base,
      {
        distanceKm: Math.round(base.distanceKm * 1.09 * 10) / 10,
        durationMin: Math.round(base.durationMin * 1.12),
        roadType: "Alternate Wider Bypass",
        geometry: buildCurvedFallbackCorridor(origin, destination, -0.12),
        source: base.source
      },
      {
        distanceKm: Math.round(base.distanceKm * 1.04 * 10) / 10,
        durationMin: Math.round(base.durationMin * 1.06),
        roadType: "Balanced Corridor",
        geometry: buildCurvedFallbackCorridor(origin, destination, 0.09),
        source: base.source
      }
    ];
  } else if (rawRoutes.length === 2) {
    const base = rawRoutes[0];
    rawRoutes.push({
      distanceKm: Math.round(base.distanceKm * 1.06 * 10) / 10,
      durationMin: Math.round(base.durationMin * 1.08),
      roadType: "Balanced Regional Highway",
      geometry: buildCurvedFallbackCorridor(origin, destination, 0.1),
      source: base.source
    });
  }
  const scored = rawRoutes.map((r, idx) => {
    const hits = matchHazardsAlongRoute(r.geometry, hazards, 2200);
    const riskBreakdown = calculateRouteRisk({
      distanceKm: r.distanceKm,
      hazardsOnRoute: hits,
      weatherCondition,
      roadType: r.roadType
    });
    const midPt = r.geometry[Math.floor(r.geometry.length / 2)] ?? [13, 76.5];
    const hasGhat = hits.some(
      (h) => ["hairpin_bend", "steep_hill", "landslide_prone"].includes(h.hazard.category)
    );
    const hasCurve = hits.some((h) => h.hazard.category === "sharp_curve");
    const mlInputs = {
      latitude: midPt[0],
      longitude: midPt[1],
      weather: weatherCondition,
      roadType: hasGhat ? "Ghat Road" : "National Highway",
      surfaceCondition: weatherCondition === "Rain" || weatherCondition === "Storm" ? "Wet" : "Dry",
      trafficDensity: "Moderate",
      timeOfDay: "Morning",
      dayOfWeek: "Weekday",
      speedLimit: hasGhat ? 50 : 80,
      roadLighting: "Daylight",
      visibilityM: weatherCondition === "Fog" ? 140 : weatherCondition === "Storm" ? 180 : 600,
      priorAccidents: Math.min(12, hits.length * 2),
      curvature: hasGhat ? "Hairpin Ghat" : hasCurve ? "Sharp Curve" : "Moderate Curve"
    };
    const mlPrediction = predictAccidentRisk(mlInputs);
    return {
      rawIndex: idx,
      ...r,
      steps: r.steps && r.steps.length > 0 ? r.steps : buildManeuversFromGeometry(r.geometry, r.roadType),
      hazardsOnRoute: hits,
      hazardCount: hits.length,
      riskBreakdown,
      mlEstimate: {
        riskLevel: mlPrediction.riskLevel,
        confidence: mlPrediction.confidence,
        modelUsed: mlPrediction.modelUsed
      }
    };
  });
  const byFastest = [...scored].sort((a, b) => a.durationMin - b.durationMin);
  const byLowestRisk = [...scored].sort(
    (a, b) => a.riskBreakdown.totalScore - b.riskBreakdown.totalScore || a.durationMin - b.durationMin
  );
  const fastest = byFastest[0];
  const lowestRisk = byLowestRisk[0];
  const balanced = scored.find(
    (s) => s.rawIndex !== fastest.rawIndex && s.rawIndex !== lowestRisk.rawIndex
  ) ?? byFastest.find((s) => s.rawIndex !== lowestRisk.rawIndex) ?? scored[0];
  const result = [
    {
      id: "route-fastest",
      label: "Fastest Route",
      strategy: "fastest",
      distanceKm: fastest.distanceKm,
      durationMin: fastest.durationMin,
      roadType: fastest.roadType,
      hazardCount: fastest.hazardCount,
      hazardsOnRoute: fastest.hazardsOnRoute,
      riskBreakdown: fastest.riskBreakdown,
      mlEstimate: fastest.mlEstimate,
      geometry: fastest.geometry,
      steps: fastest.steps,
      source: fastest.source
    },
    {
      id: "route-lowest-risk",
      label: "Lower Estimated Risk Route",
      strategy: "lowest_risk",
      distanceKm: lowestRisk.distanceKm,
      durationMin: lowestRisk.durationMin,
      roadType: lowestRisk.roadType,
      hazardCount: lowestRisk.hazardCount,
      hazardsOnRoute: lowestRisk.hazardsOnRoute,
      riskBreakdown: lowestRisk.riskBreakdown,
      mlEstimate: lowestRisk.mlEstimate,
      geometry: lowestRisk.geometry,
      steps: lowestRisk.steps,
      source: lowestRisk.source
    },
    {
      id: "route-balanced",
      label: "Balanced Route",
      strategy: "balanced",
      distanceKm: balanced.distanceKm,
      durationMin: balanced.durationMin,
      roadType: balanced.roadType,
      hazardCount: balanced.hazardCount,
      hazardsOnRoute: balanced.hazardsOnRoute,
      riskBreakdown: balanced.riskBreakdown,
      mlEstimate: balanced.mlEstimate,
      geometry: balanced.geometry,
      steps: balanced.steps,
      source: balanced.source
    }
  ];
  return result;
}
async function findNearbyFuelStations(lat, lng, radiusM = 8e3) {
  try {
    const query = `[out:json][timeout:6];node["amenity"="fuel"](around:${radiusM},${lat},${lng});out body 6;`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5e3);
    const res = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data.elements && data.elements.length > 0) {
        return data.elements.map((el) => ({
          id: `osm-${el.id}`,
          name: el.tags?.name || el.tags?.brand || "Fuel Station",
          brand: el.tags?.brand,
          latitude: el.lat,
          longitude: el.lon,
          distanceKm: Math.round(haversineDistanceM(lat, lng, el.lat, el.lon) / 1e3 * 10) / 10,
          source: "overpass"
        }));
      }
    }
  } catch {
  }
  return [
    {
      id: "ref-fuel-1",
      name: "IndianOil Highway Fuel Point (Reference)",
      latitude: Number((lat + 0.018).toFixed(4)),
      longitude: Number((lng - 0.014).toFixed(4)),
      distanceKm: 2.5,
      brand: "IndianOil",
      source: "reference_directory"
    },
    {
      id: "ref-fuel-2",
      name: "HPCL Service Station (Reference)",
      latitude: Number((lat - 0.022).toFixed(4)),
      longitude: Number((lng + 0.019).toFixed(4)),
      distanceKm: 3.2,
      brand: "HPCL",
      source: "reference_directory"
    }
  ];
}

// src/services/voiceCommands.ts
var HAZARD_LABELS_EN = {
  accident_blackspot: "Accident-prone location",
  sharp_curve: "Sharp curve",
  hairpin_bend: "Hairpin bend",
  steep_hill: "Steep ghat road",
  dangerous_intersection: "Dangerous intersection",
  blind_crossing: "Blind crossing",
  road_construction: "Road construction",
  landslide_prone: "Landslide-prone area",
  fog_prone: "Fog-prone zone",
  pothole: "Road surface damage / pothole",
  narrow_bridge: "Narrow bridge",
  railway_crossing: "Railway crossing",
  waterlogging: "Waterlogging area",
  animal_crossing: "Wildlife crossing zone",
  school_zone: "School zone"
};
var HAZARD_LABELS_KN = {
  accident_blackspot: "\u0C85\u0CAA\u0C98\u0CBE\u0CA4 \u0CB8\u0C82\u0CAD\u0CB5\u0CA8\u0CC0\u0CAF \u0CB8\u0CCD\u0CA5\u0CB3",
  sharp_curve: "\u0CA4\u0CC0\u0C95\u0CCD\u0CB7\u0CCD\u0CA3 \u0CA4\u0CBF\u0CB0\u0CC1\u0CB5\u0CC1",
  hairpin_bend: "\u0CB9\u0CC7\u0CB0\u0CCD\u200C\u0CAA\u0CBF\u0CA8\u0CCD \u0CA4\u0CBF\u0CB0\u0CC1\u0CB5\u0CC1",
  steep_hill: "\u0C95\u0CA1\u0CBF\u0CA6\u0CBE\u0CA6 \u0C98\u0CBE\u0C9F\u0CCD \u0CB0\u0CB8\u0CCD\u0CA4\u0CC6",
  dangerous_intersection: "\u0C85\u0CAA\u0CBE\u0CAF\u0C95\u0CBE\u0CB0\u0CBF \u0C9C\u0C82\u0C95\u0CCD\u0CB7\u0CA8\u0CCD",
  blind_crossing: "\u0CAE\u0CB0\u0CC6\u0CAE\u0CBE\u0C9A\u0CBF\u0CA6 \u0C95\u0CCD\u0CB0\u0CBE\u0CB8\u0CBF\u0C82\u0C97\u0CCD",
  road_construction: "\u0CB0\u0CB8\u0CCD\u0CA4\u0CC6 \u0C95\u0CBE\u0CAE\u0C97\u0CBE\u0CB0\u0CBF",
  landslide_prone: "\u0CAD\u0CC2\u0C95\u0CC1\u0CB8\u0CBF\u0CA4 \u0CB8\u0C82\u0CAD\u0CB5\u0CA8\u0CC0\u0CAF \u0CAA\u0CCD\u0CB0\u0CA6\u0CC7\u0CB6",
  fog_prone: "\u0CAE\u0C82\u0C9C\u0CC1 \u0C95\u0CB5\u0CBF\u0CAF\u0CC1\u0CB5 \u0CAA\u0CCD\u0CB0\u0CA6\u0CC7\u0CB6",
  pothole: "\u0CB0\u0CB8\u0CCD\u0CA4\u0CC6 \u0C97\u0CC1\u0C82\u0CA1\u0CBF",
  narrow_bridge: "\u0C95\u0CBF\u0CB0\u0CBF\u0CA6\u0CBE\u0CA6 \u0CB8\u0CC7\u0CA4\u0CC1\u0CB5\u0CC6",
  railway_crossing: "\u0CB0\u0CC8\u0CB2\u0CCD\u0CB5\u0CC6 \u0C95\u0CCD\u0CB0\u0CBE\u0CB8\u0CBF\u0C82\u0C97\u0CCD",
  waterlogging: "\u0CA8\u0CC0\u0CB0\u0CC1 \u0CA8\u0CBF\u0CB2\u0CCD\u0CB2\u0CC1\u0CB5 \u0CAA\u0CCD\u0CB0\u0CA6\u0CC7\u0CB6",
  animal_crossing: "\u0CB5\u0CA8\u0CCD\u0CAF\u0C9C\u0CC0\u0CB5\u0CBF \u0CA6\u0CBE\u0C9F\u0CC1\u0CB5 \u0CAA\u0CCD\u0CB0\u0CA6\u0CC7\u0CB6",
  school_zone: "\u0CB6\u0CBE\u0CB2\u0CBE \u0CB5\u0CB2\u0CAF"
};
function getHazardPriority(category, riskLevel) {
  if (riskLevel === "CRITICAL" || category === "accident_blackspot" || category === "landslide_prone") {
    return "CRITICAL";
  }
  if (riskLevel === "HIGH" || category === "sharp_curve" || category === "hairpin_bend" || category === "steep_hill" || category === "dangerous_intersection" || category === "blind_crossing" || category === "railway_crossing") {
    return "HIGH";
  }
  return "MEDIUM";
}
function buildDeterministicHazardAlert(hit) {
  const { hazard, remainingAheadM } = hit;
  const distM = remainingAheadM ?? hazard.warningDistanceM;
  const priority = getHazardPriority(hazard.category, hazard.riskLevel);
  const labelEn = HAZARD_LABELS_EN[hazard.category] ?? "Road hazard";
  const labelKn = HAZARD_LABELS_KN[hazard.category] ?? "\u0CB0\u0CB8\u0CCD\u0CA4\u0CC6 \u0C85\u0CAA\u0CBE\u0CAF";
  let messageEn = `Warning! ${labelEn} approximately ${distM} metres ahead. Please slow down.`;
  let messageKn = `\u0C8E\u0C9A\u0CCD\u0C9A\u0CB0\u0CBF\u0C95\u0CC6! \u0CAE\u0CC1\u0C82\u0CA6\u0CC6 \u0CB8\u0CC1\u0CAE\u0CBE\u0CB0\u0CC1 ${distM} \u0CAE\u0CC0\u0C9F\u0CB0\u0CCD \u0CA6\u0CC2\u0CB0\u0CA6\u0CB2\u0CCD\u0CB2\u0CBF ${labelKn} \u0C87\u0CA6\u0CC6. \u0CA6\u0CAF\u0CB5\u0CBF\u0C9F\u0CCD\u0C9F\u0CC1 \u0CB5\u0CC7\u0C97 \u0C95\u0CA1\u0CBF\u0CAE\u0CC6 \u0CAE\u0CBE\u0CA1\u0CBF.`;
  if (hazard.category === "steep_hill" || hazard.category === "hairpin_bend") {
    messageEn = `Warning! Steep ghat road (${labelEn}) ${distM} metres ahead. Drive carefully in low gear.`;
    messageKn = `\u0C8E\u0C9A\u0CCD\u0C9A\u0CB0\u0CBF\u0C95\u0CC6! \u0CAE\u0CC1\u0C82\u0CA6\u0CC6 ${distM} \u0CAE\u0CC0\u0C9F\u0CB0\u0CCD \u0CA6\u0CC2\u0CB0\u0CA6\u0CB2\u0CCD\u0CB2\u0CBF \u0C98\u0CBE\u0C9F\u0CCD \u0CB0\u0CB8\u0CCD\u0CA4\u0CC6 (${labelKn}) \u0C87\u0CA6\u0CC6. \u0C8E\u0C9A\u0CCD\u0C9A\u0CB0\u0CBF\u0C95\u0CC6\u0CAF\u0CBF\u0C82\u0CA6 \u0C9A\u0CB2\u0CBF\u0CB8\u0CBF.`;
  } else if (hazard.category === "road_construction") {
    messageEn = `Road construction ${distM} metres ahead. Please slow down and follow road signs.`;
    messageKn = `\u0CAE\u0CC1\u0C82\u0CA6\u0CC6 ${distM} \u0CAE\u0CC0\u0C9F\u0CB0\u0CCD \u0CA6\u0CC2\u0CB0\u0CA6\u0CB2\u0CCD\u0CB2\u0CBF \u0CB0\u0CB8\u0CCD\u0CA4\u0CC6 \u0C95\u0CBE\u0CAE\u0C97\u0CBE\u0CB0\u0CBF \u0C87\u0CA6\u0CC6. \u0CA8\u0CBF\u0CA7\u0CBE\u0CA8\u0CB5\u0CBE\u0C97\u0CBF \u0C9A\u0CB2\u0CBF\u0CB8\u0CBF.`;
  } else if (hazard.category === "accident_blackspot") {
    messageEn = `Accident-prone location ${distM} metres ahead. Maintain a safe speed.`;
    messageKn = `\u0CAE\u0CC1\u0C82\u0CA6\u0CC6 ${distM} \u0CAE\u0CC0\u0C9F\u0CB0\u0CCD \u0CA6\u0CC2\u0CB0\u0CA6\u0CB2\u0CCD\u0CB2\u0CBF \u0C85\u0CAA\u0C98\u0CBE\u0CA4 \u0CB8\u0C82\u0CAD\u0CB5\u0CA8\u0CC0\u0CAF \u0CB8\u0CCD\u0CA5\u0CB3 \u0C87\u0CA6\u0CC6. \u0CB8\u0CC1\u0CB0\u0C95\u0CCD\u0CB7\u0CBF\u0CA4 \u0CB5\u0CC7\u0C97\u0CA6\u0CB2\u0CCD\u0CB2\u0CBF \u0C9A\u0CB2\u0CBF\u0CB8\u0CBF.`;
  }
  return {
    priority,
    titleEn: `${labelEn} (${distM} m)`,
    titleKn: `${labelKn} (${distM} \u0CAE\u0CC0)`,
    messageEn,
    messageKn
  };
}

// server.ts
var VALID_CATEGORIES = /* @__PURE__ */ new Set([
  "accident_blackspot",
  "sharp_curve",
  "hairpin_bend",
  "steep_hill",
  "dangerous_intersection",
  "blind_crossing",
  "road_construction",
  "landslide_prone",
  "fog_prone",
  "pothole",
  "narrow_bridge",
  "railway_crossing",
  "waterlogging",
  "animal_crossing",
  "school_zone"
]);
var VALID_RISK_LEVELS = /* @__PURE__ */ new Set(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);
function isValidCoord(lat, lng) {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}
function isValidDataImageUrl(val) {
  if (val === null || val === void 0 || val === "") return true;
  if (typeof val !== "string") return false;
  if (val.length > 28e5) return false;
  return /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(val);
}
async function createAppServer() {
  const db = getDb();
  ensureTrainedModel();
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "4mb" }));
  app.use(attachOptionalUser);
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", service: "margsuraksha" });
  });
  app.get("/api/config/maps", (_req, res) => {
    const mapsApiKey = (process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || "").trim();
    res.json({ mapsApiKey });
  });
  const loginRateLimiter = new AuthRateLimiter(12, 15 * 60 * 1e3);
  const recoveryRateLimiter = new AuthRateLimiter(8, 15 * 60 * 1e3);
  const otpRateLimiter = new AuthRateLimiter(8, 10 * 60 * 1e3);
  function getAuthRateKey(req, scope, email) {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const cleanEmail = normalizeEmail(email);
    return `${scope}:${ip}:${cleanEmail || "anon"}`;
  }
  function syncUserAndEvent(userId, eventType, portal) {
    const syncRecord = getUserSyncRecord(db, userId);
    if (!syncRecord) return;
    const eventAt = recordLocalAuthEvent(db, {
      userId: syncRecord.localUserId,
      driverName: syncRecord.driverName,
      email: syncRecord.email,
      role: syncRecord.role,
      eventType,
      portal
    });
    const refreshed = getUserSyncRecord(db, userId);
    if (refreshed) {
      void syncDriverAccountToSupabase(refreshed);
    }
    void syncAuthEventToSupabase({
      localUserId: syncRecord.localUserId,
      driverName: syncRecord.driverName,
      email: syncRecord.email,
      role: syncRecord.role,
      eventType,
      portal,
      eventAt
    });
  }
  app.get("/api/auth/me", (req, res) => {
    res.json({
      user: req.user ?? null,
      adminBootstrap: {
        hasClaimedAdmin: hasClaimedAdminAccount()
      }
    });
  });
  app.post("/api/auth/register", async (req, res) => {
    try {
      const { token, user } = registerDriverAccount(db, req.body ?? {});
      syncUserAndEvent(user.id, "register", "driver");
      if (typeof req.body?.password === "string") {
        void syncSupabaseAuthRegistration({
          name: user.name,
          email: user.email,
          password: req.body.password
        });
      }
      const issued = issueAuthOtp(db, {
        userId: user.id,
        email: user.email,
        phone: user.phone,
        purpose: "register_verify",
        channel: user.phone ? "email_and_sms" : "email"
      });
      const dispatched = await dispatchAuthOtpAndMessage({
        userId: user.id,
        purpose: "register_verify",
        name: user.name,
        email: user.email,
        phone: user.phone,
        otp: issued.otp,
        preferredLang: user.preferredLang,
        role: "driver"
      });
      const thankYouMessage = `Thank you for registering with MargSuraksha, ${user.name}! We sent a welcome confirmation and 6-digit verification OTP to ${user.email}${user.phone ? ` and ${maskPhone(user.phone)}` : ""}.`;
      if (dispatched.deliveryMode === "unconfigured_mailer") {
        setSessionCookie(req, res, token);
        res.status(201).json({
          token,
          user,
          requiresEmailVerification: false,
          thankYouMessage,
          delivery: dispatched.deliveryMode,
          messagePreview: dispatched.messagePreview
        });
        return;
      }
      deleteSessionToken(token);
      res.status(201).json({
        requiresEmailVerification: true,
        purpose: "register_verify",
        email: user.email,
        name: user.name,
        thankYouMessage,
        delivery: dispatched.deliveryMode,
        messagePreview: dispatched.messagePreview
      });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to complete registration." });
    }
  });
  app.post("/api/auth/otp/send", async (req, res) => {
    const body = req.body ?? {};
    const cleanEmail = normalizeEmail(body.email);
    const portal = body.portal === "admin" ? "admin" : "driver";
    const rawPurpose = body.purpose;
    const purpose = rawPurpose === "register_verify" || rawPurpose === "login_verify" || rawPurpose === "forgot_password" ? rawPurpose : "login_verify";
    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      res.status(400).json({ error: "Enter a valid email address to send an OTP." });
      return;
    }
    const rateKey = getAuthRateKey(req, `otp-send:${purpose}`, cleanEmail);
    const rateStatus = otpRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many OTP requests. Please wait ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s).`
      });
      return;
    }
    otpRateLimiter.recordFailure(rateKey);
    const userRow = db.prepare("SELECT * FROM users WHERE email = ?").get(cleanEmail);
    if (!userRow) {
      res.status(404).json({
        error: "No account found with that email address. Check the spelling or use Forgot email."
      });
      return;
    }
    if (portal === "admin" && userRow.role !== "admin") {
      res.status(403).json({
        error: "This email belongs to a Driver account. Use Driver Login instead."
      });
      return;
    }
    const user = mapUserRow(userRow);
    const issued = issueAuthOtp(db, {
      userId: user.id,
      email: user.email,
      phone: user.phone,
      purpose,
      channel: user.phone ? "email_and_sms" : "email"
    });
    const dispatched = await dispatchAuthOtpAndMessage({
      userId: user.id,
      purpose,
      name: user.name,
      email: user.email,
      phone: user.phone,
      otp: issued.otp,
      preferredLang: user.preferredLang,
      role: user.role
    });
    res.json({
      sent: true,
      purpose,
      email: user.email,
      maskedEmail: maskEmail(user.email),
      maskedPhone: maskPhone(user.phone),
      delivery: dispatched.deliveryMode,
      messagePreview: dispatched.messagePreview
    });
  });
  app.post("/api/auth/verify-email", (req, res) => {
    const body = req.body ?? {};
    const rateKey = getAuthRateKey(req, "verify-email", body.email);
    const rateStatus = recoveryRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many verification attempts. Please wait ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s).`
      });
      return;
    }
    try {
      const { token, user } = verifyEmailWithOtpAndLogin(db, body);
      recoveryRateLimiter.clear(rateKey);
      loginRateLimiter.clear(getAuthRateKey(req, "login-driver", user.email));
      loginRateLimiter.clear(getAuthRateKey(req, "login-admin", user.email));
      setSessionCookie(req, res, token);
      syncUserAndEvent(user.id, "login", body.portal === "admin" ? "admin" : "driver");
      res.json({
        token,
        user,
        verified: true,
        message: `Email verified! Welcome to MargSuraksha, ${user.name}.`
      });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        if (err.status === 401 || err.status === 403) {
          recoveryRateLimiter.recordFailure(rateKey);
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to verify email OTP." });
    }
  });
  app.post("/api/auth/login", async (req, res) => {
    const body = req.body ?? {};
    const portalScope = body.portal === "admin" ? "login-admin" : "login-driver";
    const rateKey = getAuthRateKey(req, portalScope, body.email);
    const rateStatus = loginRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many failed sign-in attempts. Please wait ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s) or reset your password.`
      });
      return;
    }
    try {
      const { token, user } = loginAccount(db, body);
      loginRateLimiter.clear(rateKey);
      const mailerReady = hasExternalMailerConfigured() || process.env.NODE_ENV !== "production";
      const needsEmailOtp = body.requireEmailOtp === true && mailerReady || !user.emailVerified && mailerReady;
      if (needsEmailOtp) {
        deleteSessionToken(token);
        const issued = issueAuthOtp(db, {
          userId: user.id,
          email: user.email,
          phone: user.phone,
          purpose: "login_verify",
          channel: user.phone ? "email_and_sms" : "email"
        });
        const dispatched = await dispatchAuthOtpAndMessage({
          userId: user.id,
          purpose: "login_verify",
          name: user.name,
          email: user.email,
          phone: user.phone,
          otp: issued.otp,
          preferredLang: user.preferredLang,
          role: user.role
        });
        res.json({
          requiresEmailVerification: true,
          purpose: "login_verify",
          email: user.email,
          name: user.name,
          message: user.emailVerified ? `2-step verification OTP sent to ${user.email}${user.phone ? ` and ${maskPhone(user.phone)}` : ""}.` : `Your email (${user.email}) is not verified yet. Enter the 6-digit OTP we just sent to verify and sign in.`,
          delivery: dispatched.deliveryMode,
          messagePreview: dispatched.messagePreview
        });
        return;
      }
      setSessionCookie(req, res, token);
      syncUserAndEvent(user.id, "login", body.portal === "admin" ? "admin" : "driver");
      res.json({ token, user });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        if (err.status === 401 || err.status === 403) {
          loginRateLimiter.recordFailure(rateKey);
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to sign in." });
    }
  });
  app.post("/api/auth/claim-admin", async (req, res) => {
    try {
      const { token, user } = claimInitialAdminAccount(db, req.body ?? {});
      setSessionCookie(req, res, token);
      syncUserAndEvent(user.id, "register", "admin");
      const issued = issueAuthOtp(db, {
        userId: user.id,
        email: user.email,
        purpose: "register_verify",
        channel: "email"
      });
      void dispatchAuthOtpAndMessage({
        userId: user.id,
        purpose: "register_verify",
        name: user.name,
        email: user.email,
        otp: issued.otp,
        preferredLang: "en",
        role: "admin"
      });
      res.status(201).json({
        token,
        user,
        thankYouMessage: `Thank you for setting up the MargSuraksha Admin Portal, ${user.name}!`
      });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to create administrator account." });
    }
  });
  app.post("/api/auth/change-password", requireAuth, (req, res) => {
    try {
      const { token, user } = updateAccountSecurity(db, req.user.id, req.body ?? {});
      setSessionCookie(req, res, token);
      const syncRecord = getUserSyncRecord(db, user.id);
      if (syncRecord) {
        void syncDriverAccountToSupabase(syncRecord);
      }
      res.json({ token, user });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to update account security settings." });
    }
  });
  app.post("/api/auth/reset-password", (req, res) => {
    const body = req.body ?? {};
    const rateKey = getAuthRateKey(req, "reset-password", body.email);
    const rateStatus = recoveryRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many recovery attempts. Try again in ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s).`
      });
      return;
    }
    try {
      const useOtp = typeof body.otp === "string" && body.otp.trim().length > 0;
      const { token, user } = useOtp ? resetPasswordWithOtp(db, body) : resetPasswordWithRecoveryPin(db, body);
      recoveryRateLimiter.clear(rateKey);
      loginRateLimiter.clear(getAuthRateKey(req, "login-driver", body.email));
      loginRateLimiter.clear(getAuthRateKey(req, "login-admin", body.email));
      setSessionCookie(req, res, token);
      syncUserAndEvent(user.id, "login", body.portal === "admin" ? "admin" : "driver");
      res.json({ token, user });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        if (err.status === 401 || err.status === 403 || err.status === 404) {
          recoveryRateLimiter.recordFailure(rateKey);
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to reset password." });
    }
  });
  app.post("/api/auth/forgot-email/lookup", async (req, res) => {
    const body = req.body ?? {};
    const method = body.method === "name_pin" ? "name_pin" : "phone";
    const rateKey = getAuthRateKey(req, `forgot-email:${method}`, body.phone || body.name);
    const rateStatus = recoveryRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many email lookup attempts. Try again in ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s).`
      });
      return;
    }
    try {
      const user = lookupAccountForForgotEmail(db, {
        method,
        phone: body.phone,
        name: body.name,
        recoveryPin: body.recoveryPin,
        portal: body.portal
      });
      const issued = issueAuthOtp(db, {
        userId: user.id,
        email: user.email,
        phone: user.phone,
        purpose: "forgot_email",
        channel: user.phone ? "email_and_sms" : "email"
      });
      const dispatched = await dispatchAuthOtpAndMessage({
        userId: user.id,
        purpose: "forgot_email",
        name: user.name,
        email: user.email,
        phone: user.phone,
        otp: issued.otp,
        preferredLang: user.preferredLang,
        role: user.role
      });
      const lookupToken = createForgotEmailLookupToken({
        userId: user.id,
        email: user.email,
        otpId: issued.otpId
      });
      res.json({
        otpRequired: true,
        lookupToken,
        maskedEmail: maskEmail(user.email),
        maskedPhone: maskPhone(user.phone),
        delivery: dispatched.deliveryMode,
        messagePreview: dispatched.messagePreview
      });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        if (err.status === 401 || err.status === 404) {
          recoveryRateLimiter.recordFailure(rateKey);
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to look up registered email." });
    }
  });
  app.post("/api/auth/forgot-email/verify", (req, res) => {
    const body = req.body ?? {};
    const rateKey = getAuthRateKey(req, "forgot-email-verify", "lookup");
    const rateStatus = recoveryRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many OTP attempts. Try again in ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s).`
      });
      return;
    }
    try {
      const tokenData = verifyForgotEmailLookupToken(body.lookupToken);
      verifyAndConsumeOtp(db, {
        email: tokenData.email,
        purpose: "forgot_email",
        otp: body.otp,
        markEmailVerified: true
      });
      recoveryRateLimiter.clear(rateKey);
      const syncRecord = getUserSyncRecord(db, tokenData.userId);
      if (syncRecord) {
        void syncDriverAccountToSupabase(syncRecord);
      }
      res.json({
        verified: true,
        email: tokenData.email,
        message: "Email ownership confirmed. You can now sign in with your registered email."
      });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        if (err.status === 401) {
          recoveryRateLimiter.recordFailure(rateKey);
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to verify email recovery OTP." });
    }
  });
  app.post("/api/auth/logout", (req, res) => {
    if (req.user) {
      syncUserAndEvent(req.user.id, "logout", req.user.role);
    }
    const { token } = extractTokenFromRequest(req);
    if (token) deleteSessionToken(token);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });
  app.patch("/api/auth/preferences", requireAuth, (req, res) => {
    const { preferredLang, notifyBrowser, notifySms, notifyEmail, saveGpsHistory, phone } = req.body ?? {};
    const user = req.user;
    const nextLang = preferredLang === "kn" ? "kn" : preferredLang === "en" ? "en" : user.preferredLang;
    const nextBrowser = typeof notifyBrowser === "boolean" ? notifyBrowser ? 1 : 0 : user.notifyBrowser ? 1 : 0;
    const nextSms = typeof notifySms === "boolean" ? notifySms ? 1 : 0 : user.notifySms ? 1 : 0;
    const nextEmail = typeof notifyEmail === "boolean" ? notifyEmail ? 1 : 0 : user.notifyEmail ? 1 : 0;
    const nextGps = typeof saveGpsHistory === "boolean" ? saveGpsHistory ? 1 : 0 : user.saveGpsHistory ? 1 : 0;
    const nextPhone = typeof phone === "string" ? phone.trim() ? phone.trim().slice(0, 20) : null : user.phone;
    db.prepare(
      `UPDATE users
       SET preferred_lang = ?, notify_browser = ?, notify_sms = ?, notify_email = ?,
           save_gps_history = ?, phone = ?
       WHERE id = ?`
    ).run(nextLang, nextBrowser, nextSms, nextEmail, nextGps, nextPhone, user.id);
    const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id);
    res.json({ user: mapUserRow(updated) });
  });
  app.get("/api/hazards", (req, res) => {
    const includeInactive = req.query.includeInactive === "true";
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const rows = db.prepare(
      includeInactive ? "SELECT * FROM hazards ORDER BY updated_at DESC" : `SELECT * FROM hazards
             WHERE active = 1
               AND (expiry_date IS NULL OR expiry_date > ?)
             ORDER BY updated_at DESC`
    ).all(...includeInactive ? [] : [nowIso]);
    res.json({ hazards: rows.map(mapHazardRow) });
  });
  app.post("/api/navigation/geocode", async (req, res) => {
    const { query } = req.body ?? {};
    if (typeof query !== "string" || query.trim().length < 2) {
      res.status(400).json({ error: "Search query must be at least 2 characters." });
      return;
    }
    const result = await geocodeLocation(query);
    if (!result) {
      res.status(404).json({
        error: `Could not locate "${query.trim()}". Try a Karnataka/Indian city or enter coordinates.`
      });
      return;
    }
    res.json({ location: result });
  });
  app.post("/api/navigation/plan", async (req, res) => {
    const { originQuery, destinationQuery, originCoords, destinationCoords, weatherCondition } = req.body ?? {};
    let originLoc = null;
    if (originCoords && isValidCoord(originCoords.lat, originCoords.lng)) {
      originLoc = {
        name: originCoords.name || "Current GPS Position",
        latitude: Number(originCoords.lat),
        longitude: Number(originCoords.lng),
        source: "gps"
      };
    } else if (typeof originQuery === "string" && originQuery.trim()) {
      originLoc = await geocodeLocation(originQuery);
    }
    let destLoc = null;
    if (destinationCoords && isValidCoord(destinationCoords.lat, destinationCoords.lng)) {
      destLoc = {
        name: destinationCoords.name || "Selected Destination",
        latitude: Number(destinationCoords.lat),
        longitude: Number(destinationCoords.lng),
        source: "map_pin"
      };
    } else if (typeof destinationQuery === "string" && destinationQuery.trim()) {
      destLoc = await geocodeLocation(destinationQuery);
    }
    if (!originLoc || !destLoc) {
      res.status(400).json({
        error: "Unable to resolve origin or destination coordinates. Check location names and try again."
      });
      return;
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const hazardRows = db.prepare(
      `SELECT * FROM hazards
         WHERE active = 1 AND verification_status = 'verified'
           AND (expiry_date IS NULL OR expiry_date > ?)`
    ).all(nowIso);
    const hazards = hazardRows.map(mapHazardRow);
    const validWeather = weatherCondition === "Rain" || weatherCondition === "Fog" || weatherCondition === "Storm" ? weatherCondition : "Clear";
    const routes = await planSmartRoutes({
      origin: [originLoc.latitude, originLoc.longitude],
      destination: [destLoc.latitude, destLoc.longitude],
      hazards,
      weatherCondition: validWeather
    });
    const primaryRoute = routes[0];
    if (primaryRoute) {
      void syncTripPlanToSupabase({
        localUserId: req.user?.id ?? null,
        driverName: req.user?.name ?? null,
        driverEmail: req.user?.email ?? null,
        originName: originLoc.name,
        originLat: originLoc.latitude,
        originLng: originLoc.longitude,
        destinationName: destLoc.name,
        destinationLat: destLoc.latitude,
        destinationLng: destLoc.longitude,
        weatherCondition: validWeather,
        routeLabel: primaryRoute.label,
        distanceKm: primaryRoute.distanceKm,
        durationMin: primaryRoute.durationMin,
        riskScore: primaryRoute.riskBreakdown.totalScore,
        hazardCount: primaryRoute.hazardCount,
        status: "planned",
        plannedAt: nowIso
      });
    }
    res.json({
      origin: originLoc,
      destination: destLoc,
      routes
    });
  });
  app.post("/api/navigation/fuel-stations", async (req, res) => {
    const { latitude, longitude } = req.body ?? {};
    if (!isValidCoord(latitude, longitude)) {
      res.status(400).json({ error: "Valid latitude and longitude are required." });
      return;
    }
    const stations = await findNearbyFuelStations(Number(latitude), Number(longitude));
    res.json({ stations });
  });
  app.post("/api/assistant/chat", async (req, res) => {
    const { message, history, context } = req.body ?? {};
    if (typeof message !== "string" || message.trim().length < 2 || message.trim().length > 1e3) {
      res.status(400).json({ error: "Provide a message between 2 and 1000 characters." });
      return;
    }
    const safeHistory = Array.isArray(history) ? history.filter(
      (item) => Boolean(item) && (item.role === "user" || item.role === "assistant") && typeof item.text === "string" && item.text.trim().length > 0
    ).slice(-8).map((item) => ({ role: item.role, text: item.text.trim().slice(0, 600) })) : [];
    const rawCtx = context && typeof context === "object" ? context : {};
    const safeContext = {
      lang: rawCtx.lang === "kn" ? "kn" : "en",
      originName: typeof rawCtx.originName === "string" ? rawCtx.originName.slice(0, 120) : "",
      destinationName: typeof rawCtx.destinationName === "string" ? rawCtx.destinationName.slice(0, 120) : "",
      weatherCondition: rawCtx.weatherCondition === "Rain" || rawCtx.weatherCondition === "Fog" || rawCtx.weatherCondition === "Storm" ? rawCtx.weatherCondition : "Clear",
      navigating: Boolean(rawCtx.navigating),
      vehiclePos: rawCtx.vehiclePos && isValidCoord(rawCtx.vehiclePos.lat, rawCtx.vehiclePos.lng) ? {
        lat: Number(rawCtx.vehiclePos.lat),
        lng: Number(rawCtx.vehiclePos.lng),
        speedKmh: Math.max(0, Math.min(220, Number(rawCtx.vehiclePos.speedKmh) || 0))
      } : null,
      selectedRouteId: typeof rawCtx.selectedRouteId === "string" ? rawCtx.selectedRouteId.slice(0, 80) : null,
      routes: Array.isArray(rawCtx.routes) ? rawCtx.routes.slice(0, 5) : [],
      upcomingTerrainAlerts: Array.isArray(rawCtx.upcomingTerrainAlerts) ? rawCtx.upcomingTerrainAlerts.slice(0, 10) : [],
      nextDirections: Array.isArray(rawCtx.nextDirections) ? rawCtx.nextDirections.filter((d) => typeof d === "string" && d.trim().length > 0).slice(0, 6) : [],
      activeAlert: rawCtx.activeAlert && typeof rawCtx.activeAlert === "object" ? rawCtx.activeAlert : null
    };
    try {
      const reply = await solveRouteProblemWithAi({
        message: message.trim(),
        context: safeContext,
        history: safeHistory
      });
      res.json(reply);
    } catch (err) {
      if (err instanceof AssistantConfigError) {
        res.status(503).json({ error: err.message });
        return;
      }
      if (err instanceof AssistantUpstreamError) {
        res.status(502).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unexpected error generating route assistant response." });
    }
  });
  app.post("/api/assistant/tts", async (req, res) => {
    const { text, lang, urgent } = req.body ?? {};
    if (typeof text !== "string" || text.trim().length === 0 || text.trim().length > 800) {
      res.status(400).json({ error: "Provide text between 1 and 800 characters for voice generation." });
      return;
    }
    const targetLang = lang === "kn" ? "kn" : "en";
    try {
      const audio = await synthesizeAssistantSpeech({
        text: text.trim(),
        lang: targetLang,
        urgent: Boolean(urgent)
      });
      res.json(audio);
    } catch (err) {
      if (err instanceof AssistantConfigError) {
        res.status(503).json({ error: err.message });
        return;
      }
      if (err instanceof AssistantUpstreamError) {
        res.status(502).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unexpected error generating assistant speech." });
    }
  });
  app.post("/api/assistant/transcribe", async (req, res) => {
    const { audioBase64, mimeType, lang } = req.body ?? {};
    const ALLOWED_AUDIO_MIMES = /* @__PURE__ */ new Set([
      "audio/webm",
      "audio/wav",
      "audio/mp3",
      "audio/mpeg",
      "audio/ogg",
      "audio/mp4",
      "audio/aac"
    ]);
    const cleanMime = typeof mimeType === "string" ? mimeType.split(";")[0].trim().toLowerCase() : "";
    if (typeof audioBase64 !== "string" || audioBase64.length < 20 || audioBase64.length > 35e5 || !ALLOWED_AUDIO_MIMES.has(cleanMime)) {
      res.status(400).json({ error: "Provide valid recorded audio (webm, wav, mp3, ogg, mp4) under 2.5 MB." });
      return;
    }
    try {
      const result = await transcribeDriverAudio({
        audioBase64,
        mimeType: cleanMime,
        preferredLang: lang === "kn" ? "kn" : "en"
      });
      res.json(result);
    } catch (err) {
      if (err instanceof AssistantConfigError) {
        res.status(503).json({ error: err.message });
        return;
      }
      if (err instanceof AssistantUpstreamError) {
        res.status(502).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unexpected error transcribing driver audio." });
    }
  });
  app.post("/api/trips/start", requireAuth, (req, res) => {
    const {
      originName,
      originLat,
      originLng,
      destinationName,
      destinationLat,
      destinationLng,
      routeLabel,
      distanceKm,
      durationMin,
      riskScore,
      hazardCount
    } = req.body ?? {};
    if (typeof originName !== "string" || typeof destinationName !== "string" || !isValidCoord(originLat, originLng) || !isValidCoord(destinationLat, destinationLng)) {
      res.status(400).json({ error: "Invalid trip origin or destination." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const info = db.prepare(
      `INSERT INTO trips (
          user_id, origin_name, origin_lat, origin_lng,
          destination_name, destination_lat, destination_lng,
          route_label, distance_km, duration_min, risk_score, hazard_count, status, started_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
    ).run(
      req.user.id,
      originName.slice(0, 120),
      Number(originLat),
      Number(originLng),
      destinationName.slice(0, 120),
      Number(destinationLat),
      Number(destinationLng),
      String(routeLabel || "Selected Route").slice(0, 80),
      Number(distanceKm) || 0,
      Number(durationMin) || 0,
      Math.max(0, Math.min(100, Math.round(Number(riskScore) || 0))),
      Math.max(0, Math.round(Number(hazardCount) || 0)),
      now
    );
    const row = db.prepare("SELECT * FROM trips WHERE id = ?").get(Number(info.lastInsertRowid));
    const trip = mapTripRow(row);
    void syncTripPlanToSupabase({
      localTripId: trip.id,
      localUserId: req.user.id,
      driverName: req.user.name,
      driverEmail: req.user.email,
      originName: trip.originName,
      originLat: trip.originLat,
      originLng: trip.originLng,
      destinationName: trip.destinationName,
      destinationLat: trip.destinationLat,
      destinationLng: trip.destinationLng,
      routeLabel: trip.routeLabel,
      distanceKm: trip.distanceKm,
      durationMin: trip.durationMin,
      riskScore: trip.riskScore,
      hazardCount: trip.hazardCount,
      status: "active",
      plannedAt: trip.startedAt,
      startedAt: trip.startedAt
    });
    res.status(201).json({ trip });
  });
  app.post("/api/trips/:id/complete", requireAuth, (req, res) => {
    const tripId = Number(req.params.id);
    const status = req.body?.status === "cancelled" ? "cancelled" : "completed";
    const existing = db.prepare("SELECT * FROM trips WHERE id = ? AND user_id = ?").get(tripId, req.user.id);
    if (!existing) {
      res.status(404).json({ error: "Trip not found." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare("UPDATE trips SET status = ?, ended_at = ? WHERE id = ?").run(status, now, tripId);
    const updated = db.prepare("SELECT * FROM trips WHERE id = ?").get(tripId);
    const trip = mapTripRow(updated);
    void syncTripPlanToSupabase({
      localTripId: trip.id,
      localUserId: req.user.id,
      driverName: req.user.name,
      driverEmail: req.user.email,
      originName: trip.originName,
      originLat: trip.originLat,
      originLng: trip.originLng,
      destinationName: trip.destinationName,
      destinationLat: trip.destinationLat,
      destinationLng: trip.destinationLng,
      routeLabel: trip.routeLabel,
      distanceKm: trip.distanceKm,
      durationMin: trip.durationMin,
      riskScore: trip.riskScore,
      hazardCount: trip.hazardCount,
      status: trip.status === "cancelled" ? "cancelled" : "completed",
      plannedAt: trip.startedAt,
      startedAt: trip.startedAt,
      endedAt: trip.endedAt
    });
    res.json({ trip });
  });
  app.get("/api/trips", requireAuth, (req, res) => {
    const rows = db.prepare("SELECT * FROM trips WHERE user_id = ? ORDER BY started_at DESC LIMIT 50").all(req.user.id);
    res.json({ trips: rows.map(mapTripRow) });
  });
  app.post("/api/gps/ping", async (req, res) => {
    const {
      latitude,
      longitude,
      speedKmh = 45,
      heading = null,
      accuracyM = null,
      tripId = null,
      routePolyline,
      visibilityFactor = "clear"
    } = req.body ?? {};
    if (!isValidCoord(latitude, longitude)) {
      res.status(400).json({ error: "Invalid GPS coordinates." });
      return;
    }
    const lat = Number(latitude);
    const lng = Number(longitude);
    const speed = Math.max(0, Math.min(200, Number(speedKmh) || 0));
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (req.user && req.user.saveGpsHistory) {
      db.prepare(
        `INSERT INTO location_pings (user_id, trip_id, latitude, longitude, speed_kmh, heading, accuracy_m, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        req.user.id,
        typeof tripId === "number" ? tripId : null,
        lat,
        lng,
        speed,
        typeof heading === "number" ? heading : null,
        typeof accuracyM === "number" ? accuracyM : null,
        nowIso
      );
    }
    const hazardRows = db.prepare(
      `SELECT * FROM hazards
         WHERE active = 1 AND verification_status = 'verified'
           AND (expiry_date IS NULL OR expiry_date > ?)`
    ).all(nowIso);
    const verifiedHazards = hazardRows.map(mapHazardRow);
    const polyline = Array.isArray(routePolyline) ? routePolyline.filter(
      (pt) => Array.isArray(pt) && pt.length === 2 && isValidCoord(pt[0], pt[1])
    ) : [];
    if (polyline.length < 2) {
      res.json({ upcomingAhead: [], triggeredAlerts: [] });
      return;
    }
    const matched = matchHazardsAlongRoute(polyline, verifiedHazards, 1800, nowIso);
    const vis = visibilityFactor === "fog" || visibilityFactor === "rain" ? visibilityFactor : "clear";
    const { upcomingAhead, triggeredAlerts } = detectUpcomingRouteHazards({
      driverLat: lat,
      driverLng: lng,
      speedKmh: speed,
      polyline,
      routeHazards: matched,
      visibilityFactor: vis
    });
    const formattedAlerts = [];
    for (const hit of triggeredAlerts) {
      const alertCopy = buildDeterministicHazardAlert(hit);
      const alertObj = {
        hazardId: hit.hazard.id,
        priority: alertCopy.priority,
        alertStage: hit.alertStage,
        category: hit.hazard.category,
        title: alertCopy.titleEn,
        messageEn: alertCopy.messageEn,
        messageKn: alertCopy.messageKn,
        distanceM: hit.remainingAheadM ?? hit.hazard.warningDistanceM,
        locationName: hit.hazard.locationName,
        createdAt: nowIso
      };
      formattedAlerts.push(alertObj);
      if (req.user) {
        const recent = db.prepare(
          `SELECT id FROM alerts
             WHERE user_id = ? AND hazard_id = ? AND created_at > ?`
        ).get(req.user.id, hit.hazard.id, new Date(Date.now() - 18e4).toISOString());
        if (!recent) {
          db.prepare(
            `INSERT INTO alerts (
              user_id, trip_id, hazard_id, priority, category, title,
              message_en, message_kn, distance_m, location_name, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            req.user.id,
            typeof tripId === "number" ? tripId : null,
            hit.hazard.id,
            alertCopy.priority,
            hit.hazard.category,
            alertCopy.titleEn,
            alertCopy.messageEn,
            alertCopy.messageKn,
            alertObj.distanceM,
            hit.hazard.locationName,
            nowIso
          );
          await dispatchSafetyNotification({
            userId: req.user.id,
            title: alertCopy.titleEn,
            body: req.user.preferredLang === "kn" ? alertCopy.messageKn : alertCopy.messageEn,
            phone: req.user.phone,
            email: req.user.email,
            sendSms: req.user.notifySms && alertCopy.priority === "CRITICAL",
            sendEmail: req.user.notifyEmail && alertCopy.priority === "CRITICAL"
          });
        }
      }
    }
    res.json({
      upcomingAhead: upcomingAhead.slice(0, 8),
      triggeredAlerts: formattedAlerts
    });
  });
  app.delete("/api/gps/history", requireAuth, (req, res) => {
    const info = db.prepare("DELETE FROM location_pings WHERE user_id = ?").run(req.user.id);
    res.json({ deletedPings: Number(info.changes) });
  });
  app.get("/api/alerts", requireAuth, (req, res) => {
    const alerts = db.prepare("SELECT * FROM alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 40").all(req.user.id);
    const notifications = db.prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 40").all(req.user.id);
    res.json({
      alerts,
      notifications: notifications.map(mapNotificationRow)
    });
  });
  app.get("/api/ml/metrics", (_req, res) => {
    const artifact = ensureTrainedModel();
    res.json({
      selectedModelName: artifact.selectedModelName,
      trainedAt: artifact.trainedAt,
      totalRows: artifact.totalRows,
      datasetNote: artifact.datasetNote,
      evaluationMetrics: artifact.evaluationMetrics
    });
  });
  app.post("/api/predict", (req, res) => {
    const body = req.body ?? {};
    const inputs = {
      latitude: Number(body.latitude) || 13.0762,
      longitude: Number(body.longitude) || 75.448,
      weather: ["Clear", "Rain", "Fog", "Storm"].includes(body.weather) ? body.weather : "Clear",
      roadType: [
        "Expressway",
        "National Highway",
        "State Highway",
        "Ghat Road",
        "Urban Arterial"
      ].includes(body.roadType) ? body.roadType : "National Highway",
      surfaceCondition: ["Dry", "Wet", "Muddy", "Damaged"].includes(body.surfaceCondition) ? body.surfaceCondition : "Dry",
      trafficDensity: ["Low", "Moderate", "High", "Congested"].includes(body.trafficDensity) ? body.trafficDensity : "Moderate",
      timeOfDay: ["Morning", "Afternoon", "Evening", "Night"].includes(body.timeOfDay) ? body.timeOfDay : "Morning",
      dayOfWeek: body.dayOfWeek === "Weekend" ? "Weekend" : "Weekday",
      speedLimit: Math.max(20, Math.min(140, Number(body.speedLimit) || 60)),
      roadLighting: ["Daylight", "Well-Lit", "Poorly Lit", "Unlit"].includes(body.roadLighting) ? body.roadLighting : "Daylight",
      visibilityM: Math.max(20, Math.min(2e3, Number(body.visibilityM) || 500)),
      priorAccidents: Math.max(0, Math.min(50, Number(body.priorAccidents) || 0)),
      curvature: ["Straight", "Moderate Curve", "Sharp Curve", "Hairpin Ghat"].includes(
        body.curvature
      ) ? body.curvature : "Straight"
    };
    const prediction = predictAccidentRisk(inputs);
    db.prepare(
      `INSERT INTO prediction_results (
        user_id, latitude, longitude, inputs_json, risk_level, confidence,
        probabilities_json, factors_json, model_name, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      req.user?.id ?? null,
      inputs.latitude,
      inputs.longitude,
      JSON.stringify(inputs),
      prediction.riskLevel,
      prediction.confidence,
      JSON.stringify(prediction.probabilities),
      JSON.stringify(prediction.contributingFactors),
      prediction.modelUsed,
      (/* @__PURE__ */ new Date()).toISOString()
    );
    res.json({ prediction });
  });
  app.post("/api/reports", requireAuth, (req, res) => {
    const { category, latitude, longitude, locationName, description, photoDataUrl } = req.body ?? {};
    if (!VALID_CATEGORIES.has(category) || !isValidCoord(latitude, longitude) || typeof locationName !== "string" || locationName.trim().length < 3 || typeof description !== "string" || description.trim().length < 6) {
      res.status(400).json({
        error: "Provide valid hazard category, coordinates, location name, and description (6+ chars)."
      });
      return;
    }
    if (!isValidDataImageUrl(photoDataUrl)) {
      res.status(400).json({
        error: "Optional photo must be a PNG, JPEG, or WEBP image under 2 MB."
      });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const info = db.prepare(
      `INSERT INTO hazard_reports (
          user_id, reporter_name, category, latitude, longitude,
          location_name, description, photo_data_url, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).run(
      req.user.id,
      req.user.name,
      category,
      Number(latitude),
      Number(longitude),
      locationName.trim().slice(0, 140),
      description.trim().slice(0, 600),
      photoDataUrl || null,
      now
    );
    const row = db.prepare("SELECT * FROM hazard_reports WHERE id = ?").get(Number(info.lastInsertRowid));
    res.status(201).json({ report: mapReportRow(row) });
  });
  app.get("/api/reports/mine", requireAuth, (req, res) => {
    const rows = db.prepare("SELECT * FROM hazard_reports WHERE user_id = ? ORDER BY created_at DESC LIMIT 30").all(req.user.id);
    res.json({ reports: rows.map(mapReportRow) });
  });
  app.get("/api/admin/stats", requireAdmin, (_req, res) => {
    res.json({ stats: getAdminStatistics(db) });
  });
  app.get("/api/admin/users", requireAdmin, (_req, res) => {
    const rows = db.prepare(
      "SELECT id, name, email, phone, role, preferred_lang, notify_browser, notify_sms, notify_email, save_gps_history, created_at FROM users ORDER BY created_at DESC"
    ).all();
    res.json({ users: rows.map(mapUserRow) });
  });
  app.post("/api/admin/create-admin", requireAdmin, (req, res) => {
    try {
      const created = createAdminByExistingAdmin(db, req.user.id, req.body ?? {});
      const syncRecord = getUserSyncRecord(db, created.id);
      if (syncRecord) {
        void syncDriverAccountToSupabase(syncRecord);
      }
      res.status(201).json({ user: created });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to create administrator account." });
    }
  });
  app.post("/api/admin/reset-admin-auth", requireAdmin, (req, res) => {
    try {
      const { currentAdminPassword } = req.body ?? {};
      resetAllAdminAccounts(db, req.user.id, currentAdminPassword);
      clearSessionCookie(req, res);
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Unable to reset admin authentication." });
    }
  });
  app.get("/api/admin/reports", requireAdmin, (_req, res) => {
    const rows = db.prepare("SELECT * FROM hazard_reports ORDER BY created_at DESC").all();
    res.json({ reports: rows.map(mapReportRow) });
  });
  app.post("/api/admin/reports/:id/review", requireAdmin, async (req, res) => {
    const reportId = Number(req.params.id);
    const { decision, adminNotes, expiryDate, riskLevel, warningDistanceM } = req.body ?? {};
    if (decision !== "verified" && decision !== "rejected") {
      res.status(400).json({ error: "Decision must be verified or rejected." });
      return;
    }
    const reportRow = db.prepare("SELECT * FROM hazard_reports WHERE id = ?").get(reportId);
    if (!reportRow) {
      res.status(404).json({ error: "Report not found." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const cleanExpiry = typeof expiryDate === "string" && expiryDate.trim() ? expiryDate.trim() : null;
    const cleanNotes = typeof adminNotes === "string" ? adminNotes.trim().slice(0, 300) : null;
    db.prepare(
      `UPDATE hazard_reports
       SET status = ?, admin_notes = ?, expiry_date = ?, reviewed_at = ?, reviewed_by = ?
       WHERE id = ?`
    ).run(decision, cleanNotes, cleanExpiry, now, req.user.id, reportId);
    if (decision === "verified") {
      const rLevel = VALID_RISK_LEVELS.has(riskLevel) ? riskLevel : "MEDIUM";
      const wDist = Math.max(100, Math.min(1e3, Number(warningDistanceM) || 300));
      db.prepare(
        `INSERT INTO hazards (
          state, district, location_name, latitude, longitude, category, risk_level,
          warning_distance_m, verification_status, source, description,
          safety_instruction_en, safety_instruction_kn, expiry_date, active, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, ?, ?, 1, ?, ?, ?)`
      ).run(
        "Karnataka",
        "Driver Report",
        String(reportRow.location_name),
        Number(reportRow.latitude),
        Number(reportRow.longitude),
        String(reportRow.category),
        rLevel,
        wDist,
        `Verified Driver Report (#${reportId})`,
        String(reportRow.description),
        "Reported road hazard ahead. Reduce speed and proceed cautiously.",
        "\u0CAE\u0CC1\u0C82\u0CA6\u0CC6 \u0CB5\u0CB0\u0CA6\u0CBF\u0CAF\u0CBE\u0CA6 \u0CB0\u0CB8\u0CCD\u0CA4\u0CC6 \u0C85\u0CAA\u0CBE\u0CAF\u0CB5\u0CBF\u0CA6\u0CC6. \u0CB5\u0CC7\u0C97 \u0C95\u0CA1\u0CBF\u0CAE\u0CC6 \u0CAE\u0CBE\u0CA1\u0CBF \u0C8E\u0C9A\u0CCD\u0C9A\u0CB0\u0CBF\u0C95\u0CC6\u0CAF\u0CBF\u0C82\u0CA6 \u0C9A\u0CB2\u0CBF\u0CB8\u0CBF.",
        cleanExpiry,
        req.user.id,
        now,
        now
      );
    }
    if (reportRow.user_id) {
      const reporter = db.prepare("SELECT email, phone, notify_email FROM users WHERE id = ?").get(Number(reportRow.user_id));
      await dispatchSafetyNotification({
        userId: Number(reportRow.user_id),
        title: `Hazard Report ${decision === "verified" ? "Verified" : "Rejected"}`,
        body: `Your report for "${String(reportRow.location_name)}" was ${decision}.${cleanNotes ? ` Note: ${cleanNotes}` : ""}`,
        email: reporter?.email,
        sendEmail: Boolean(reporter?.notify_email)
      });
    }
    const updated = db.prepare("SELECT * FROM hazard_reports WHERE id = ?").get(reportId);
    res.json({ report: mapReportRow(updated) });
  });
  app.post("/api/admin/hazards", requireAdmin, (req, res) => {
    const b = req.body ?? {};
    if (!VALID_CATEGORIES.has(b.category) || !VALID_RISK_LEVELS.has(b.riskLevel) || !isValidCoord(b.latitude, b.longitude) || typeof b.locationName !== "string" || b.locationName.trim().length < 2) {
      res.status(400).json({ error: "Invalid hazard fields." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const verificationStatus = b.verificationStatus === "candidate_unverified" || b.verificationStatus === "pending" ? b.verificationStatus : "verified";
    const info = db.prepare(
      `INSERT INTO hazards (
          state, district, location_name, latitude, longitude, category, risk_level,
          warning_distance_m, verification_status, source, description,
          safety_instruction_en, safety_instruction_kn, expiry_date, active, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      String(b.state || "Karnataka").slice(0, 60),
      String(b.district || "Admin Added").slice(0, 60),
      b.locationName.trim().slice(0, 140),
      Number(b.latitude),
      Number(b.longitude),
      b.category,
      b.riskLevel,
      Math.max(100, Math.min(1200, Number(b.warningDistanceM) || 300)),
      verificationStatus,
      String(b.source || "Admin Portal Entry").slice(0, 120),
      String(b.description || "Verified hazard location.").slice(0, 500),
      String(b.safetyInstructionEn || "Reduce speed and drive cautiously.").slice(0, 300),
      String(b.safetyInstructionKn || "\u0CB5\u0CC7\u0C97 \u0C95\u0CA1\u0CBF\u0CAE\u0CC6 \u0CAE\u0CBE\u0CA1\u0CBF \u0C8E\u0C9A\u0CCD\u0C9A\u0CB0\u0CBF\u0C95\u0CC6\u0CAF\u0CBF\u0C82\u0CA6 \u0C9A\u0CB2\u0CBF\u0CB8\u0CBF.").slice(0, 300),
      typeof b.expiryDate === "string" && b.expiryDate.trim() ? b.expiryDate.trim() : null,
      b.active === false ? 0 : 1,
      req.user.id,
      now,
      now
    );
    const row = db.prepare("SELECT * FROM hazards WHERE id = ?").get(Number(info.lastInsertRowid));
    res.status(201).json({ hazard: mapHazardRow(row) });
  });
  app.put("/api/admin/hazards/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare("SELECT * FROM hazards WHERE id = ?").get(id);
    if (!existing) {
      res.status(404).json({ error: "Hazard not found." });
      return;
    }
    const existingHazard = mapHazardRow(existing);
    const b = req.body ?? {};
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      `UPDATE hazards
       SET location_name = ?, category = ?, risk_level = ?, warning_distance_m = ?,
           verification_status = ?, description = ?, expiry_date = ?, active = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      typeof b.locationName === "string" && b.locationName.trim() ? b.locationName.trim() : existingHazard.locationName,
      VALID_CATEGORIES.has(b.category) ? String(b.category) : existingHazard.category,
      VALID_RISK_LEVELS.has(b.riskLevel) ? String(b.riskLevel) : existingHazard.riskLevel,
      typeof b.warningDistanceM === "number" ? Math.max(100, Math.min(1200, b.warningDistanceM)) : existingHazard.warningDistanceM,
      ["verified", "pending", "rejected", "candidate_unverified"].includes(b.verificationStatus) ? String(b.verificationStatus) : existingHazard.verificationStatus,
      typeof b.description === "string" ? b.description : existingHazard.description,
      b.expiryDate !== void 0 ? typeof b.expiryDate === "string" && b.expiryDate.trim() ? b.expiryDate.trim() : null : existingHazard.expiryDate,
      typeof b.active === "boolean" ? b.active ? 1 : 0 : existingHazard.active ? 1 : 0,
      now,
      id
    );
    const updated = db.prepare("SELECT * FROM hazards WHERE id = ?").get(id);
    res.json({ hazard: mapHazardRow(updated) });
  });
  app.delete("/api/admin/hazards/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const info = db.prepare("DELETE FROM hazards WHERE id = ?").run(id);
    if (info.changes === 0) {
      res.status(404).json({ error: "Hazard not found." });
      return;
    }
    res.json({ deletedId: id });
  });
  app.get("/api/admin/accidents", requireAdmin, (_req, res) => {
    const rows = db.prepare("SELECT * FROM accidents ORDER BY reported_at DESC").all();
    res.json({ accidents: rows });
  });
  app.get("/api/admin/notifications", requireAdmin, (_req, res) => {
    const rows = db.prepare("SELECT * FROM notifications ORDER BY created_at DESC LIMIT 60").all();
    res.json({ notifications: rows.map(mapNotificationRow) });
  });
  if (process.env.NODE_ENV === "production") {
    const distDir = path4.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path4.join(distDir, "index.html"));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  }
  return app;
}
var isDirectExecution = process.argv[1] && (process.argv[1].endsWith("server.ts") || process.argv[1].endsWith("server.js"));
if (isDirectExecution) {
  const PORT = Number(process.env.PORT) || 3e3;
  createAppServer().then((app) => {
    const httpServer = http.createServer(app);
    attachLiveAssistantWebSocket(httpServer);
    httpServer.listen(PORT, "0.0.0.0", () => {
      console.log(`MargSuraksha server running at http://localhost:${PORT}`);
    });
  });
}
export {
  createAppServer
};
