import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Compass,
  Fuel,
  Layers,
  MapPin,
  Navigation,
  Play,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { apiRequest } from '../utils/api';
import { CATEGORY_LABELS, UI_TEXT } from '../i18n/translations';
import type {
  AssistantActionPayload,
  AssistantExecutionResult,
} from '../services/assistantSchema';
import {
  calculateBearingDeg,
  computeNearbyCurveCrossHillAlerts,
  filterHazardsForRoute,
} from '../services/geo';
import {
  buildUnifiedUpcomingAlerts,
  detectUpcomingTurnManeuvers,
  findNextSimulationStopIndex,
  type UnifiedAlertFilter,
} from '../services/navigationAlerts';
import { AiVoiceAssistant } from './AiVoiceAssistant';
import { HazardMap, type MapLayerVisibility } from './HazardMap';
import {
  PlacesAutocompleteInput,
  type SelectedPlaceCoords,
} from './PlacesAutocompleteInput';
import { RouteProgress } from './RouteProgress';
import { StepByStepPanel } from './StepByStepPanel';
import { TurnByTurnHud } from './TurnByTurnHud';
import type {
  AlertRecord,
  HazardRecord,
  LanguageCode,
  RouteAlternative,
  RouteHazardHit,
  RouteManeuverStep,
  UserProfile,
} from '../types';
import type { FuelStationPlace } from '../server/routing';

interface NavigationWorkspaceProps {
  hazards: HazardRecord[];
  user: UserProfile | null;
  lang: LanguageCode;
  onChangeLang: (lang: LanguageCode) => void;
  onOpenAuth: () => void;
}

export function NavigationWorkspace({
  hazards,
  user,
  lang,
  onChangeLang,
  onOpenAuth,
}: NavigationWorkspaceProps) {
  const t = UI_TEXT[lang];

  const [originQuery, setOriginQuery] = useState('');
  const [destinationQuery, setDestinationQuery] = useState('');
  const [selectedOriginCoords, setSelectedOriginCoords] = useState<SelectedPlaceCoords | null>(null);
  const [selectedDestCoords, setSelectedDestCoords] = useState<SelectedPlaceCoords | null>(null);
  const [weatherCondition, setWeatherCondition] = useState<'Clear' | 'Rain' | 'Fog' | 'Storm'>('Clear');
  const [routes, setRoutes] = useState<RouteAlternative[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [originPos, setOriginPos] = useState<{ lat: number; lng: number; name: string } | null>(null);
  const [destinationPos, setDestinationPos] = useState<{ lat: number; lng: number; name: string } | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  // GPS & Navigation state
  const [gpsActive, setGpsActive] = useState(false);
  const [navigating, setNavigating] = useState(false);
  const [simulatingDrive, setSimulatingDrive] = useState(false);
  const [simProgressIdx, setSimProgressIdx] = useState(0);
  const [vehiclePos, setVehiclePos] = useState<{
    lat: number;
    lng: number;
    speedKmh: number;
    heading: number | null;
    accuracyM: number | null;
  } | null>(null);
  const [locationStatus, setLocationStatus] = useState<'locating' | 'ready' | 'unavailable'>(
    'locating'
  );
  const [activeTripId, setActiveTripId] = useState<number | null>(null);

  // Hazards ahead & alerts
  const [upcomingAhead, setUpcomingAhead] = useState<RouteHazardHit[]>([]);
  const [terrainFilter, setTerrainFilter] = useState<UnifiedAlertFilter>('all');
  const [activeAlert, setActiveAlert] = useState<AlertRecord | null>(null);
  const [alertFeed, setAlertFeed] = useState<AlertRecord[]>([]);
  const [fuelStations, setFuelStations] = useState<FuelStationPlace[]>([]);

  // Map layer toggles
  const [showLayerMenu, setShowLayerMenu] = useState(false);
  const [showStepsPanel, setShowStepsPanel] = useState(true);
  const [focusedStepId, setFocusedStepId] = useState<string | null>(null);
  const [focusedMapPoint, setFocusedMapPoint] = useState<{
    lat: number;
    lng: number;
    title: string;
    subtitle?: string;
  } | null>(null);
  const [layers, setLayers] = useState<MapLayerVisibility>({
    blackspots: true,
    roadHazards: true,
    construction: true,
    hillGhat: true,
    candidateReports: false,
    routeInfo: true,
  });

  // Voice & Notifications
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [notifPermission, setNotifPermission] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  const watchIdRef = useRef<number | null>(null);
  const lastPingTsRef = useRef<number>(0);
  const spokenHazardIdsRef = useRef<Map<number, number>>(new Map());
  const spokenTurnKeysRef = useRef<Map<string, number>>(new Map());
  const alertAudioRef = useRef<HTMLAudioElement | null>(null);
  const assistantSectionRef = useRef<HTMLDivElement | null>(null);
  const originTouchedRef = useRef<boolean>(false);

  const selectedRoute = useMemo(
    () => routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null,
    [routes, selectedRouteId]
  );

  const activeRouteMapHazards = useMemo(() => {
    if (!selectedRoute) return hazards;
    return filterHazardsForRoute({
      hazards,
      routeHazards: selectedRoute.hazardsOnRoute,
      routePolyline: selectedRoute.geometry,
    });
  }, [hazards, selectedRoute]);

  const nearbyTerrainAlerts = useMemo(() => {
    const refPos = vehiclePos ?? originPos;
    if (!refPos) return [];
    return computeNearbyCurveCrossHillAlerts({
      vehicleLat: refPos.lat,
      vehicleLng: refPos.lng,
      hazards,
      upcomingRouteHazards: upcomingAhead,
      routePolyline: selectedRoute?.geometry,
      hasActiveRoute: Boolean(selectedRoute),
    });
  }, [hazards, originPos, selectedRoute, upcomingAhead, vehiclePos]);

  const turnManeuverState = useMemo(() => {
    const refPos = vehiclePos ?? originPos;
    if (!selectedRoute || !selectedRoute.steps || selectedRoute.steps.length === 0 || !refPos) {
      return { nextTurn: null, upcomingTurns: [], triggeredTurnAlerts: [] };
    }
    return detectUpcomingTurnManeuvers({
      driverLat: refPos.lat,
      driverLng: refPos.lng,
      polyline: selectedRoute.geometry,
      steps: selectedRoute.steps,
    });
  }, [originPos, selectedRoute, vehiclePos]);

  const unifiedRouteAlerts = useMemo(
    () =>
      buildUnifiedUpcomingAlerts({
        upcomingTurns: turnManeuverState.upcomingTurns,
        terrainAlerts: nearbyTerrainAlerts,
        filter: terrainFilter,
      }),
    [nearbyTerrainAlerts, terrainFilter, turnManeuverState.upcomingTurns]
  );

  const speakMessage = useCallback(
    async (text: string, overrideLang?: LanguageCode, urgent = false) => {
      if (voiceMuted || typeof window === 'undefined') {
        return;
      }
      const targetLang = overrideLang ?? lang;

      // Prefer natural Gemini human TTS for alerts; fall back to browser speechSynthesis only if unavailable
      try {
        const res = await apiRequest<{ audioBase64: string; mimeType: string }>(
          '/api/assistant/tts',
          {
            method: 'POST',
            body: JSON.stringify({ text, lang: targetLang, urgent }),
          }
        );
        if (alertAudioRef.current) {
          alertAudioRef.current.pause();
          alertAudioRef.current = null;
        }
        const binary = window.atob(res.audioBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: res.mimeType || 'audio/wav' });
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        alertAudioRef.current = audio;
        audio.onended = () => URL.revokeObjectURL(url);
        await audio.play();
        return;
      } catch {
        // Fallback to browser SpeechSynthesis for background navigation safety alerts
      }

      if (!('speechSynthesis' in window)) return;
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = targetLang === 'kn' ? 'kn-IN' : 'en-IN';
        utter.rate = 0.98;
        const voices = window.speechSynthesis.getVoices();
        const match = voices.find((v) =>
          v.lang.toLowerCase().startsWith(targetLang === 'kn' ? 'kn' : 'en')
        );
        if (match) utter.voice = match;
        window.speechSynthesis.speak(utter);
      } catch {
        // Ignore speech synthesis failures in headless environments
      }
    },
    [lang, voiceMuted]
  );

  const pushBrowserNotification = useCallback(
    (title: string, body: string) => {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      try {
        new Notification(title, { body });
      } catch {
        // Ignore notification errors in restricted contexts
      }
    },
    []
  );

  const handlePlanRoutes = useCallback(
    async (
      customOrigin?: { lat: number; lng: number; name: string },
      overrides?: {
        originQuery?: string;
        destinationQuery?: string;
        weatherCondition?: 'Clear' | 'Rain' | 'Fog' | 'Storm';
        routeStrategy?: 'fastest' | 'lowest_risk' | 'balanced';
      }
    ): Promise<{
      routes: RouteAlternative[];
      selectedRoute: RouteAlternative | null;
      destinationName?: string;
      error?: string;
    }> => {
      setPlanning(true);
      setPlanError(null);
      const effectiveOrigin = overrides?.originQuery ?? originQuery;
      const effectiveDest = overrides?.destinationQuery ?? destinationQuery;
      const effectiveWeather = overrides?.weatherCondition ?? weatherCondition;
      const desiredStrategy = overrides?.routeStrategy ?? 'lowest_risk';

      if (overrides?.originQuery) {
        originTouchedRef.current = true;
        setOriginQuery(overrides.originQuery);
        setSelectedOriginCoords(null);
      }
      if (overrides?.destinationQuery) {
        setDestinationQuery(overrides.destinationQuery);
        setSelectedDestCoords(null);
      }
      if (overrides?.weatherCondition) setWeatherCondition(overrides.weatherCondition);

      const isCurrentLocationLabel = /^(current\s*(gps\s*)?location|ಪ್ರಸ್ತುತ\s*ಸ್ಥಳ)$/i.test(
        effectiveOrigin.trim()
      );
      const activeOriginCoords = customOrigin
        ? customOrigin
        : !overrides?.originQuery && selectedOriginCoords
        ? selectedOriginCoords
        : (!effectiveOrigin.trim() || isCurrentLocationLabel) && vehiclePos
        ? {
            lat: vehiclePos.lat,
            lng: vehiclePos.lng,
            name: lang === 'kn' ? 'ಪ್ರಸ್ತುತ ಸ್ಥಳ' : 'Current Location',
          }
        : undefined;
      const activeDestCoords =
        !overrides?.destinationQuery && selectedDestCoords ? selectedDestCoords : undefined;

      if (!activeOriginCoords && !effectiveOrigin.trim()) {
        const msg =
          lang === 'kn'
            ? 'ದಯವಿಟ್ಟು ಪ್ರಸ್ತುತ GPS ಸ್ಥಳವನ್ನು ಅನುಮತಿಸಿ ಅಥವಾ ಪ್ರಾರಂಭದ ಸ್ಥಳವನ್ನು ನಮೂದಿಸಿ.'
            : 'Please enable GPS for Current Location or enter a starting location.';
        setPlanError(msg);
        setPlanning(false);
        return { routes: [], selectedRoute: null, error: msg };
      }

      if (!activeDestCoords && !effectiveDest.trim()) {
        const msg =
          lang === 'kn'
            ? 'ಮಾರ್ಗ ಯೋಜಿಸಲು ದಯವಿಟ್ಟು ಗಮ್ಯಸ್ಥಾನವನ್ನು ನಮೂದಿಸಿ.'
            : 'Please enter a destination to plan a route.';
        setPlanError(msg);
        setPlanning(false);
        return { routes: [], selectedRoute: null, error: msg };
      }

      try {
        const res = await apiRequest<{
          origin: { name: string; latitude: number; longitude: number };
          destination: { name: string; latitude: number; longitude: number };
          routes: RouteAlternative[];
        }>('/api/navigation/plan', {
          method: 'POST',
          body: JSON.stringify({
            originQuery: activeOriginCoords ? undefined : effectiveOrigin,
            originCoords: activeOriginCoords
              ? {
                  lat: activeOriginCoords.lat,
                  lng: activeOriginCoords.lng,
                  name: activeOriginCoords.name,
                }
              : undefined,
            destinationQuery: activeDestCoords ? undefined : effectiveDest,
            destinationCoords: activeDestCoords
              ? {
                  lat: activeDestCoords.lat,
                  lng: activeDestCoords.lng,
                  name: activeDestCoords.name,
                }
              : undefined,
            weatherCondition: effectiveWeather,
          }),
        });

        setOriginPos({
          lat: res.origin.latitude,
          lng: res.origin.longitude,
          name: res.origin.name,
        });
        setDestinationPos({
          lat: res.destination.latitude,
          lng: res.destination.longitude,
          name: res.destination.name,
        });
        setRoutes(res.routes);
        const preferred =
          res.routes.find((r) => r.strategy === desiredStrategy) ??
          res.routes.find((r) => r.strategy === 'lowest_risk') ??
          res.routes[0] ??
          null;
        setSelectedRouteId(preferred?.id ?? null);
        setUpcomingAhead(preferred?.hazardsOnRoute ?? []);
        setVehiclePos({
          lat: res.origin.latitude,
          lng: res.origin.longitude,
          speedKmh: 0,
          heading: 0,
          accuracyM: 10,
        });
        setSimProgressIdx(0);
        setActiveAlert(null);
        setFocusedStepId(null);
        setFocusedMapPoint(null);
        spokenTurnKeysRef.current.clear();
        return {
          routes: res.routes,
          selectedRoute: preferred,
          destinationName: res.destination.name,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to plan route.';
        setPlanError(msg);
        return { routes: [], selectedRoute: null, error: msg };
      } finally {
        setPlanning(false);
      }
    },
    [
      destinationQuery,
      lang,
      originQuery,
      selectedDestCoords,
      selectedOriginCoords,
      vehiclePos,
      weatherCondition,
    ]
  );

  // Detect browser GPS Current Location on initial mount (no pre-planned default route)
  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = Number(pos.coords.latitude.toFixed(5));
          const lng = Number(pos.coords.longitude.toFixed(5));
          setVehiclePos({
            lat,
            lng,
            speedKmh: pos.coords.speed ? Math.round(pos.coords.speed * 3.6) : 0,
            heading: pos.coords.heading ?? 0,
            accuracyM: pos.coords.accuracy ?? null,
          });
          setLocationStatus('ready');
          if (!originTouchedRef.current) {
            const label = lang === 'kn' ? 'ಪ್ರಸ್ತುತ ಸ್ಥಳ' : 'Current Location';
            setOriginQuery(label);
            setSelectedOriginCoords({ lat, lng, name: label });
          }
        },
        () => {
          setLocationStatus('unavailable');
        },
        { enableHighAccuracy: true, timeout: 6000 }
      );
    } else {
      setLocationStatus('unavailable');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sendGpsUpdate = useCallback(
    async (lat: number, lng: number, speedKmh: number, heading: number | null, accuracyM: number | null) => {
      try {
        const visFactor =
          weatherCondition === 'Fog'
            ? 'fog'
            : weatherCondition === 'Rain' || weatherCondition === 'Storm'
            ? 'rain'
            : 'clear';

        const res = await apiRequest<{
          upcomingAhead: RouteHazardHit[];
          triggeredAlerts: AlertRecord[];
        }>('/api/gps/ping', {
          method: 'POST',
          body: JSON.stringify({
            latitude: lat,
            longitude: lng,
            speedKmh,
            heading,
            accuracyM,
            tripId: activeTripId,
            routePolyline: selectedRoute?.geometry ?? [],
            visibilityFactor: visFactor,
          }),
        });

        setUpcomingAhead(res.upcomingAhead);

        const turnCheck =
          selectedRoute && selectedRoute.steps && selectedRoute.steps.length > 0
            ? detectUpcomingTurnManeuvers({
                driverLat: lat,
                driverLng: lng,
                polyline: selectedRoute.geometry,
                steps: selectedRoute.steps,
                spokenTurnKeys: spokenTurnKeysRef.current,
              })
            : { nextTurn: null, upcomingTurns: [], triggeredTurnAlerts: [] };

        if (res.triggeredAlerts.length > 0) {
          const top = res.triggeredAlerts[0];
          const now = Date.now();
          const stageKey = top.hazardId * 10 + (top.alertStage === 'voice_300m' ? 3 : top.alertStage === 'warning_500m' ? 2 : 1);
          const lastTriggered = spokenHazardIdsRef.current.get(stageKey) ?? 0;

          setActiveAlert(top);
          setAlertFeed((prev) => [top, ...prev.filter((a) => a.hazardId !== top.hazardId)].slice(0, 12));

          if (now - lastTriggered > 90_000) {
            spokenHazardIdsRef.current.set(stageKey, now);
            const msg = lang === 'kn' ? top.messageKn : top.messageEn;
            if (top.alertStage === 'voice_300m' || !top.alertStage) {
              void speakMessage(msg, undefined, true);
            }
            if (top.alertStage === 'warning_500m' || top.alertStage === 'voice_300m' || !top.alertStage) {
              pushBrowserNotification(top.title, msg);
            }
          }
        } else if (turnCheck.triggeredTurnAlerts.length > 0) {
          const turnHit = turnCheck.triggeredTurnAlerts[0];
          const dedupeKey = `${turnHit.step.id}:${turnHit.stage}`;
          const now = Date.now();
          spokenTurnKeysRef.current.set(dedupeKey, now);

          const turnAlertObj: AlertRecord = {
            hazardId: -(turnHit.step.index + 1),
            priority: turnHit.stage === 'turn_30m' ? 'HIGH' : 'INFO',
            category: 'navigation_turn',
            title: lang === 'kn' ? turnHit.shortBannerKn : turnHit.shortBannerEn,
            messageEn: turnHit.speechEn,
            messageKn: turnHit.speechKn,
            distanceM: turnHit.remainingM,
            locationName: turnHit.step.roadName,
            createdAt: new Date(now).toISOString(),
          };
          setActiveAlert(turnAlertObj);
          setAlertFeed((prev) =>
            [turnAlertObj, ...prev.filter((a) => a.title !== turnAlertObj.title)].slice(0, 12)
          );

          if (turnHit.stage === 'turn_30m' || turnHit.stage === 'turn_150m') {
            const turnMsg = lang === 'kn' ? turnHit.speechKn : turnHit.speechEn;
            void speakMessage(turnMsg, undefined, turnHit.stage === 'turn_30m');
            if (turnHit.stage === 'turn_30m') {
              pushBrowserNotification(turnAlertObj.title, turnMsg);
            }
          }
        } else {
          setActiveAlert((prev) => {
            if (!prev) return null;
            if (prev.category === 'navigation_turn') {
              return turnCheck.nextTurn && turnCheck.nextTurn.remainingM <= 260 ? prev : null;
            }
            return !res.upcomingAhead.some((h) => h.hazard.id === prev.hazardId) ? null : prev;
          });
        }
      } catch {
        // Keep navigation responsive if ping fails transiently
      }
    },
    [activeTripId, lang, pushBrowserNotification, selectedRoute, speakMessage, weatherCondition]
  );

  const handleUseCurrentGps = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationStatus('unavailable');
      setPlanError('Browser geolocation is unavailable on this device.');
      return;
    }
    setLocationStatus('locating');
    setPlanError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(5));
        const lng = Number(pos.coords.longitude.toFixed(5));
        const label = lang === 'kn' ? 'ಪ್ರಸ್ತುತ ಸ್ಥಳ' : 'Current Location';
        originTouchedRef.current = true;
        setLocationStatus('ready');
        setOriginQuery(label);
        setSelectedOriginCoords({ lat, lng, name: label });
        setVehiclePos({
          lat,
          lng,
          speedKmh: pos.coords.speed ? Math.round(pos.coords.speed * 3.6) : 0,
          heading: pos.coords.heading ?? 0,
          accuracyM: pos.coords.accuracy ?? null,
        });
        if (destinationQuery.trim().length > 0 || selectedDestCoords !== null) {
          void handlePlanRoutes({ lat, lng, name: label });
        } else {
          setFocusedMapPoint({
            lat,
            lng,
            title: label,
            subtitle: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
          });
        }
      },
      () => {
        setLocationStatus('unavailable');
        setPlanError('Location permission denied or unavailable. Enter a city name instead.');
      },
      { enableHighAccuracy: true, timeout: 6000 }
    );
  }, [destinationQuery, handlePlanRoutes, lang, selectedDestCoords]);

  // Live navigator.geolocation.watchPosition when GPS tracking is enabled
  useEffect(() => {
    if (!gpsActive || typeof navigator === 'undefined' || !navigator.geolocation) {
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      return;
    }

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const speedKmh = pos.coords.speed ? Math.round(pos.coords.speed * 3.6) : 45;
        setVehiclePos({
          lat,
          lng,
          speedKmh,
          heading: pos.coords.heading ?? 0,
          accuracyM: pos.coords.accuracy ?? null,
        });

        const now = Date.now();
        if (now - lastPingTsRef.current >= 4000) {
          lastPingTsRef.current = now;
          void sendGpsUpdate(lat, lng, speedKmh, pos.coords.heading ?? null, pos.coords.accuracy ?? null);
        }
      },
      () => {
        setGpsActive(false);
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 }
    );

    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [gpsActive, sendGpsUpdate]);

  const startNavigation = useCallback(async () => {
    if (!selectedRoute || !originPos || !destinationPos) return;
    setNavigating(true);
    setSimProgressIdx(0);
    spokenHazardIdsRef.current.clear();
    spokenTurnKeysRef.current.clear();

    if (user) {
      try {
        const res = await apiRequest<{ trip: { id: number } }>('/api/trips/start', {
          method: 'POST',
          body: JSON.stringify({
            originName: originPos.name,
            originLat: originPos.lat,
            originLng: originPos.lng,
            destinationName: destinationPos.name,
            destinationLat: destinationPos.lat,
            destinationLng: destinationPos.lng,
            routeLabel: selectedRoute.label,
            distanceKm: selectedRoute.distanceKm,
            durationMin: selectedRoute.durationMin,
            riskScore: selectedRoute.riskBreakdown.totalScore,
            hazardCount: selectedRoute.hazardCount,
          }),
        });
        setActiveTripId(res.trip.id);
      } catch {
        // Continue navigation even if trip history request fails
      }
    }

    const parts: string[] = [
      lang === 'kn'
        ? `${destinationPos.name} ಗೆ ನ್ಯಾವಿಗೇಶನ್ ಪ್ರಾರಂಭವಾಗಿದೆ.`
        : `Navigation started to ${destinationPos.name} on ${selectedRoute.label}.`,
    ];

    if (turnManeuverState.nextTurn) {
      parts.push(
        lang === 'kn'
          ? turnManeuverState.nextTurn.speechKn
          : turnManeuverState.nextTurn.speechEn
      );
    }
    if (nearbyTerrainAlerts[0]) {
      const topAlert = nearbyTerrainAlerts[0];
      const distKm = (topAlert.distanceM / 1000).toFixed(1);
      parts.push(
        lang === 'kn'
          ? `ಮುಂದೆ ${distKm} ಕಿಲೋಮೀಟರ್‌ನಲ್ಲಿ ${topAlert.hazard.locationName} ಎಚ್ಚರಿಕೆ ಇದೆ. ${topAlert.hazard.safetyInstructionKn}`
          : `Upcoming ${topAlert.group} alert in ${distKm} kilometres at ${topAlert.hazard.locationName}. ${topAlert.hazard.safetyInstructionEn}`
      );
    }

    void speakMessage(parts.join(' '));
  }, [
    destinationPos,
    lang,
    nearbyTerrainAlerts,
    originPos,
    selectedRoute,
    speakMessage,
    turnManeuverState.nextTurn,
    user,
  ]);

  const stopNavigation = useCallback(async () => {
    setNavigating(false);
    setSimulatingDrive(false);
    if (activeTripId && user) {
      try {
        await apiRequest(`/api/trips/${activeTripId}/complete`, {
          method: 'POST',
          body: JSON.stringify({ status: 'completed' }),
        });
      } catch {
        // Ignore
      }
    }
    setActiveTripId(null);
    const msg = lang === 'kn' ? 'ನ್ಯಾವಿಗೇಶನ್ ನಿಲ್ಲಿಸಲಾಗಿದೆ.' : 'Navigation stopped.';
    void speakMessage(msg);
  }, [activeTripId, lang, speakMessage, user]);

  // Simulated GPS advance along selected route polyline
  useEffect(() => {
    if (!simulatingDrive || !selectedRoute || selectedRoute.geometry.length < 2) return;

    const stride = Math.max(1, Math.floor(selectedRoute.geometry.length / 80));
    const timer = setInterval(() => {
      setSimProgressIdx((prev) => {
        const nextIdx = findNextSimulationStopIndex({
          geometry: selectedRoute.geometry,
          currentIdx: prev,
          stride,
          steps: selectedRoute.steps,
          hazardsOnRoute: selectedRoute.hazardsOnRoute,
        });
        if (nextIdx <= prev) {
          setSimulatingDrive(false);
          return prev;
        }
        const curr = selectedRoute.geometry[nextIdx];
        const prevPt = selectedRoute.geometry[Math.max(0, nextIdx - 1)];
        const heading = calculateBearingDeg(prevPt[0], prevPt[1], curr[0], curr[1]);
        setVehiclePos({
          lat: curr[0],
          lng: curr[1],
          speedKmh: 58,
          heading,
          accuracyM: 8,
        });
        void sendGpsUpdate(curr[0], curr[1], 58, heading, 8);
        if (nextIdx >= selectedRoute.geometry.length - 1) {
          setSimulatingDrive(false);
        }
        return nextIdx;
      });
    }, 1800);

    return () => clearInterval(timer);
  }, [selectedRoute, sendGpsUpdate, simulatingDrive]);

  const handleLoadFuelStations = useCallback(async () => {
    const center = vehiclePos ?? originPos;
    if (!center) {
      setPlanError(
        lang === 'kn'
          ? 'ಹತ್ತಿರದ ಪೆಟ್ರೋಲ್ ಬಂಕ್‌ಗಳನ್ನು ಹುಡುಕಲು ದಯವಿಟ್ಟು GPS ಬಳಸಿ ಅಥವಾ ಸ್ಥಳವನ್ನು ನಮೂದಿಸಿ.'
          : 'Enable GPS or enter a starting location to find nearby fuel pumps.'
      );
      return 0;
    }
    try {
      const res = await apiRequest<{ stations: FuelStationPlace[] }>(
        '/api/navigation/fuel-stations',
        {
          method: 'POST',
          body: JSON.stringify({ latitude: center.lat, longitude: center.lng }),
        }
      );
      setFuelStations(res.stations);
      return res.stations.length;
    } catch {
      return 0;
    }
  }, [lang, originPos, vehiclePos]);

  const buildRouteDirectionBriefing = useCallback(
    (route: RouteAlternative, destLabel: string): string => {
      const hours = Math.floor(route.durationMin / 60);
      const mins = route.durationMin % 60;
      const etaEn = hours > 0 ? `${hours} hours ${mins} minutes` : `${mins} minutes`;
      const etaKn = hours > 0 ? `${hours} ಗಂಟೆ ${mins} ನಿಮಿಷ` : `${mins} ನಿಮಿಷ`;

      const steps = (route.steps ?? []).filter((s) => s.type !== 'arrive').slice(0, 2);
      const topHazards = route.hazardsOnRoute.slice(0, 2);

      if (lang === 'kn') {
        const parts = [
          `${destLabel} ಗೆ ${route.label} ಸಿದ್ಧವಾಗಿದೆ: ${route.distanceKm} ಕಿ.ಮೀ., ಸುಮಾರು ${etaKn}, ಅಪಾಯ ಸೂಚ್ಯಂಕ ${route.riskBreakdown.totalScore}/100.`,
        ];
        if (steps.length > 0) {
          parts.push(`ಮೊದಲ ದಿಕ್ಕು: ${steps.map((s) => s.instructionKn).join(' ನಂತರ ')}`);
        }
        if (topHazards.length > 0) {
          const h = topHazards[0];
          parts.push(
            `ಮುಂದಿನ ಸುರಕ್ಷತಾ ಎಚ್ಚರಿಕೆ: ${h.hazard.locationName} (${(h.distanceFromStartM / 1000).toFixed(1)} ಕಿ.ಮೀ.) — ${h.hazard.safetyInstructionKn}`
          );
        }
        return parts.join(' ');
      }

      const parts = [
        `${route.label} to ${destLabel} is ready: ${route.distanceKm} km, ${etaEn}, risk score ${route.riskBreakdown.totalScore}/100 (${route.riskBreakdown.riskCategory}).`,
      ];
      if (steps.length > 0) {
        parts.push(`Directions: ${steps.map((s) => s.instructionEn).join(' Then ')}`);
      }
      if (topHazards.length > 0) {
        const h = topHazards[0];
        parts.push(
          `Safety alert ahead at ${(h.distanceFromStartM / 1000).toFixed(1)} km — ${h.hazard.locationName}: ${h.hazard.safetyInstructionEn}`
        );
      }
      return parts.join(' ');
    },
    [lang]
  );

  const handleExecuteAssistantAction = useCallback(
    async (action?: AssistantActionPayload | null): Promise<AssistantExecutionResult> => {
      if (!action || typeof action.type !== 'string') {
        return { summary: null };
      }
      switch (action.type) {
        case 'SELECT_ROUTE': {
          const match =
            (action.targetRouteId && routes.find((r) => r.id === action.targetRouteId)) ||
            (action.routeStrategy && routes.find((r) => r.strategy === action.routeStrategy)) ||
            null;
          if (!match) return { summary: null };
          setSelectedRouteId(match.id);
          setUpcomingAhead(match.hazardsOnRoute);
          setSimProgressIdx(0);
          setFocusedStepId(null);
          setFocusedMapPoint(null);
          const destLabel = destinationPos?.name ?? destinationQuery;
          return {
            summary: `Route switched: ${match.label} (${match.distanceKm} km, Risk ${match.riskBreakdown.totalScore}/100)`,
            spokenBriefing: buildRouteDirectionBriefing(match, destLabel),
            spokenLanguage: lang,
          };
        }
        case 'PLAN_ROUTE': {
          const result = await handlePlanRoutes(undefined, {
            originQuery: action.originQuery,
            destinationQuery: action.destinationQuery,
            weatherCondition: action.weatherCondition,
            routeStrategy: action.routeStrategy,
          });
          if (result.routes.length > 0 && result.selectedRoute) {
            setShowStepsPanel(true);
            const destLabel = result.destinationName ?? action.destinationQuery ?? destinationQuery;
            return {
              summary: `Planned ${result.routes.length} routes to ${destLabel} · Active: ${result.selectedRoute.label} (${result.selectedRoute.distanceKm} km, Risk ${result.selectedRoute.riskBreakdown.totalScore}/100)`,
              spokenBriefing: buildRouteDirectionBriefing(result.selectedRoute, destLabel),
              spokenLanguage: lang,
            };
          }
          if (result.error) {
            return {
              summary: `Route update issue: ${result.error}`,
              spokenBriefing: result.error,
              spokenLanguage: lang,
            };
          }
          return { summary: null };
        }
        case 'START_NAVIGATION':
          await startNavigation();
          return {
            summary: 'Navigation started',
            spokenBriefing: null,
            spokenLanguage: lang,
          };
        case 'STOP_NAVIGATION':
          await stopNavigation();
          return {
            summary: 'Navigation stopped',
            spokenBriefing: null,
            spokenLanguage: lang,
          };
        case 'FIND_FUEL_PUMPS': {
          const count = await handleLoadFuelStations();
          return {
            summary: count > 0 ? `Mapped ${count} nearby fuel stations` : null,
            spokenBriefing:
              count > 0
                ? lang === 'kn'
                  ? `ಹತ್ತಿರದಲ್ಲಿ ${count} ಪೆಟ್ರೋಲ್ ಬಂಕ್‌ಗಳನ್ನು ನಕ್ಷೆಯಲ್ಲಿ ಗುರುತಿಸಲಾಗಿದೆ.`
                  : `I mapped ${count} nearby fuel stations along your route.`
                : undefined,
            spokenLanguage: lang,
          };
        }
        case 'FILTER_ALERTS': {
          if (action.alertGroup) {
            setTerrainFilter(action.alertGroup);
            const labelMap = {
              all: 'All upcoming hazards',
              curve: 'Curves only',
              crossing: 'Crossings only',
              hill: 'Hills & Ghats only',
            };
            const firstMatch =
              action.alertGroup === 'all'
                ? nearbyTerrainAlerts[0]
                : nearbyTerrainAlerts.find((a) => a.group === action.alertGroup);
            if (firstMatch) {
              setFocusedMapPoint({
                lat: firstMatch.hazard.latitude,
                lng: firstMatch.hazard.longitude,
                title: firstMatch.hazard.locationName,
                subtitle: `${firstMatch.group.toUpperCase()} · ${(firstMatch.distanceM / 1000).toFixed(1)} km ahead`,
              });
            }
            return {
              summary: `Filtered alerts: ${labelMap[action.alertGroup]}`,
              spokenBriefing: firstMatch
                ? lang === 'kn'
                  ? `ಮುಂದೆ ${(firstMatch.distanceM / 1000).toFixed(1)} ಕಿ.ಮೀ.ನಲ್ಲಿ ${firstMatch.hazard.locationName} ಇದೆ. ${firstMatch.hazard.safetyInstructionKn}`
                  : `Nearest ${firstMatch.group} ahead in ${(firstMatch.distanceM / 1000).toFixed(1)} km at ${firstMatch.hazard.locationName}. ${firstMatch.hazard.safetyInstructionEn}`
                : undefined,
              spokenLanguage: lang,
            };
          }
          return { summary: null };
        }
        case 'SWITCH_LANG_KN':
          onChangeLang('kn');
          return {
            summary: 'Switched language to Kannada',
            spokenLanguage: 'kn',
          };
        case 'SWITCH_LANG_EN':
          onChangeLang('en');
          return {
            summary: 'Switched language to English',
            spokenLanguage: 'en',
          };
        default:
          return { summary: null };
      }
    },
    [
      buildRouteDirectionBriefing,
      destinationPos?.name,
      destinationQuery,
      handleLoadFuelStations,
      handlePlanRoutes,
      lang,
      nearbyTerrainAlerts,
      onChangeLang,
      routes,
      startNavigation,
      stopNavigation,
    ]
  );

  const scrollToAiAssistant = () => {
    assistantSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const requestBrowserNotifications = async () => {
    if (typeof Notification === 'undefined') return;
    const perm = await Notification.requestPermission();
    setNotifPermission(perm);
  };

  const stepSimulationForward = () => {
    if (!selectedRoute || selectedRoute.geometry.length < 2) return;
    const stride = Math.max(1, Math.floor(selectedRoute.geometry.length / 25));
    const nextIdx = findNextSimulationStopIndex({
      geometry: selectedRoute.geometry,
      currentIdx: simProgressIdx,
      stride,
      steps: selectedRoute.steps,
      hazardsOnRoute: selectedRoute.hazardsOnRoute,
    });
    setSimProgressIdx(nextIdx);
    const curr = selectedRoute.geometry[nextIdx];
    const prevPt = selectedRoute.geometry[Math.max(0, nextIdx - 1)];
    const heading = calculateBearingDeg(prevPt[0], prevPt[1], curr[0], curr[1]);
    setVehiclePos({
      lat: curr[0],
      lng: curr[1],
      speedKmh: 55,
      heading,
      accuracyM: 8,
    });
    void sendGpsUpdate(curr[0], curr[1], 55, heading, 8);
  };

  const handleSpeakCurrentHud = useCallback(() => {
    const parts: string[] = [];
    if (turnManeuverState.nextTurn) {
      parts.push(
        lang === 'kn'
          ? turnManeuverState.nextTurn.speechKn
          : turnManeuverState.nextTurn.speechEn
      );
    }
    if (nearbyTerrainAlerts[0]) {
      const top = nearbyTerrainAlerts[0];
      const distText =
        top.distanceM < 1000
          ? lang === 'kn'
            ? `${top.distanceM} ಮೀಟರ್ ಮುಂದೆ`
            : `${top.distanceM} metres ahead`
          : lang === 'kn'
          ? `${(top.distanceM / 1000).toFixed(1)} ಕಿಲೋಮೀಟರ್ ಮುಂದೆ`
          : `${(top.distanceM / 1000).toFixed(1)} kilometres ahead`;
      parts.push(
        lang === 'kn'
          ? `${distText} ${top.hazard.locationName}. ${top.hazard.safetyInstructionKn}`
          : `Upcoming ${top.group} alert ${distText} at ${top.hazard.locationName}. ${top.hazard.safetyInstructionEn}`
      );
    }
    if (parts.length > 0) {
      void speakMessage(parts.join(' '), lang, false);
    }
  }, [lang, nearbyTerrainAlerts, speakMessage, turnManeuverState.nextTurn]);



  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Workspace Toolbar */}
      <div className="bg-white border-b border-slate-200 px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 flex-wrap">
          {/* Language Switcher */}
          <div className="flex items-center gap-1 p-0.5 bg-slate-100 border border-slate-200 rounded-md">
            <button
              type="button"
              onClick={() => onChangeLang('en')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                lang === 'en' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              English (en-IN)
            </button>
            <button
              type="button"
              onClick={() => onChangeLang('kn')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                lang === 'kn' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              ಕನ್ನಡ (kn-IN)
            </button>
          </div>

          <button
            type="button"
            onClick={() => setGpsActive((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
              gpsActive
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Compass className="w-3.5 h-3.5" />
            {gpsActive ? 'Live GPS Active' : 'Enable Live GPS'}
          </button>

          <button
            type="button"
            onClick={handleLoadFuelStations}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Fuel className="w-3.5 h-3.5" />
            {t.fuelStations}
          </button>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={scrollToAiAssistant}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5 text-blue-700" />
            {lang === 'kn' ? 'AI ಧ್ವನಿ ಸಹಾಯಕ' : 'AI Co-Pilot'}
          </button>

          <button
            type="button"
            onClick={() => setVoiceMuted((m) => !m)}
            aria-label={voiceMuted ? t.voiceUnmute : t.voiceMute}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            {voiceMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            {voiceMuted ? t.voiceUnmute : t.voiceMute}
          </button>

          {notifPermission !== 'granted' && notifPermission !== 'unsupported' && (
            <button
              type="button"
              onClick={requestBrowserNotifications}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <Bell className="w-3.5 h-3.5" />
              {t.enableBrowserAlerts}
            </button>
          )}
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="flex flex-col-reverse lg:flex-row flex-1 min-h-0 lg:overflow-hidden">
        {/* Left Control Panel */}
        <aside className="w-full lg:w-[420px] bg-white border-t lg:border-t-0 lg:border-r border-slate-200 lg:overflow-y-auto shrink-0 p-4 space-y-5">
          {/* Active Warning Banner */}
          {activeAlert && (
            <div
              role="alert"
              className={`p-3.5 rounded-lg border ${
                activeAlert.category === 'navigation_turn'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                  : activeAlert.priority === 'CRITICAL'
                  ? 'bg-red-50 border-red-300 text-red-950'
                  : 'bg-amber-50 border-amber-300 text-amber-950'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-xs uppercase tracking-wide">
                  {activeAlert.category === 'navigation_turn' ? (
                    <Navigation className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                  )}
                  <span>
                    {activeAlert.category === 'navigation_turn'
                      ? `${t.turnAlertLabel} · ${activeAlert.distanceM} m`
                      : `${activeAlert.priority} RISK ALERT · ${activeAlert.distanceM} m`}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveAlert(null)}
                  className="text-xs underline cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              <p className="text-sm font-semibold mt-1">{activeAlert.locationName}</p>
              <p className="text-xs mt-1 leading-relaxed">
                {lang === 'kn' ? activeAlert.messageKn : activeAlert.messageEn}
              </p>
            </div>
          )}

          {/* Smart Trip Planner Form */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">Smart Trip Planner</h2>
              {!user && (
                <button
                  type="button"
                  onClick={onOpenAuth}
                  className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                >
                  Sign in to save trips
                </button>
              )}
            </div>

            <div className="space-y-2.5">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="origin-input" className="text-xs font-medium text-slate-700">
                    {t.originLabel}
                  </label>
                  <button
                    type="button"
                    onClick={handleUseCurrentGps}
                    className="text-xs font-medium text-blue-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <MapPin className="w-3 h-3" />
                    {t.useMyGps}
                  </button>
                </div>
                <PlacesAutocompleteInput
                  id="origin-input"
                  value={originQuery}
                  onChangeText={(text) => {
                    originTouchedRef.current = true;
                    setOriginQuery(text);
                    setSelectedOriginCoords(null);
                  }}
                  onSelectPlace={(place) => {
                    originTouchedRef.current = true;
                    setSelectedOriginCoords(place);
                  }}
                  placeholder={
                    lang === 'kn'
                      ? 'ಪ್ರಸ್ತುತ ಸ್ಥಳ ಅಥವಾ ನಗರ...'
                      : 'Current Location or city (e.g., Mysuru...)'
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label htmlFor="dest-input" className="block text-xs font-medium text-slate-700 mb-1">
                    {t.destinationLabel}
                  </label>
                  <PlacesAutocompleteInput
                    id="dest-input"
                    value={destinationQuery}
                    onChangeText={(text) => {
                      setDestinationQuery(text);
                      setSelectedDestCoords(null);
                    }}
                    onSelectPlace={(place) => setSelectedDestCoords(place)}
                    placeholder={
                      lang === 'kn'
                        ? 'ಗಮ್ಯಸ್ಥಾನ ನಮೂದಿಸಿ (ಮೈಸೂರು, ಹಾಸನ...)'
                        : 'Enter destination (e.g., Mysuru, Hassan...)'
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="weather-select" className="block text-xs font-medium text-slate-700 mb-1">
                    {t.weatherCondition}
                  </label>
                  <select
                    id="weather-select"
                    value={weatherCondition}
                    onChange={(e) =>
                      setWeatherCondition(e.target.value as 'Clear' | 'Rain' | 'Fog' | 'Storm')
                    }
                    className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    <option value="Clear">Clear</option>
                    <option value="Rain">Rain</option>
                    <option value="Fog">Fog</option>
                    <option value="Storm">Storm</option>
                  </select>
                </div>
              </div>

              {planError && (
                <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
                  {planError}
                </p>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handlePlanRoutes()}
                  disabled={planning}
                  className="flex-1 py-2 px-4 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  {planning ? t.planningRoutes : t.planRoutes}
                </button>

                {selectedRoute && (
                  <button
                    type="button"
                    onClick={navigating ? stopNavigation : startNavigation}
                    className={`inline-flex items-center gap-1.5 py-2 px-3.5 text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                      navigating
                        ? 'bg-red-700 hover:bg-red-800 text-white'
                        : 'bg-slate-900 hover:bg-slate-800 text-white'
                    }`}
                  >
                    {navigating ? <Square className="w-3.5 h-3.5" /> : <Navigation className="w-3.5 h-3.5" />}
                    {navigating ? t.stopNavigation : t.startNavigation}
                  </button>
                )}
              </div>
            </div>
          </section>

          {/* Navigation Telemetry & Route Drive Simulation */}
          {selectedRoute && (
            <section className="pt-4 border-t border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span className="font-semibold text-slate-900">GPS & Route Simulation</span>
                <span className="font-mono tabular-nums">
                  {vehiclePos ? `${vehiclePos.lat.toFixed(4)}, ${vehiclePos.lng.toFixed(4)}` : '—'} ·{' '}
                  {vehiclePos?.speedKmh ?? 0} km/h
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (!navigating) void startNavigation();
                    setSimulatingDrive((s) => !s);
                  }}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-3 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                    simulatingDrive
                      ? 'bg-blue-50 border-blue-300 text-blue-800'
                      : 'bg-slate-50 border-slate-300 text-slate-800 hover:bg-slate-100'
                  }`}
                >
                  <Play className="w-3.5 h-3.5" />
                  {simulatingDrive ? 'Pause Simulation' : t.simulateDrive}
                </button>

                <button
                  type="button"
                  onClick={stepSimulationForward}
                  className="py-1.5 px-3 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  Step Ahead
                </button>
              </div>

              {vehiclePos && (
                <RouteProgress
                  route={selectedRoute}
                  originName={originPos?.name ?? originQuery}
                  destinationName={destinationPos?.name ?? destinationQuery}
                  vehicleLat={vehiclePos.lat}
                  vehicleLng={vehiclePos.lng}
                  lang={lang}
                />
              )}
            </section>
          )}

          {/* Route Comparison List */}
          <section className="pt-4 border-t border-slate-200 space-y-2.5">
            <h3 className="text-sm font-bold text-slate-900">{t.routeAlternatives}</h3>
            {routes.length === 0 ? (
              <p className="text-xs text-slate-500">{t.noRoutesYet}</p>
            ) : (
              <div className="space-y-2">
                {routes.map((route) => {
                  const isSelected = route.id === selectedRoute?.id;
                  const score = route.riskBreakdown.totalScore;
                  const riskColor =
                    score >= 70
                      ? 'text-red-700'
                      : score >= 48
                      ? 'text-amber-700'
                      : 'text-emerald-700';

                  return (
                    <button
                      key={route.id}
                      type="button"
                      onClick={() => {
                        setSelectedRouteId(route.id);
                        setUpcomingAhead(route.hazardsOnRoute);
                        setSimProgressIdx(0);
                      }}
                      className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-blue-50/60 border-blue-600'
                          : 'bg-white border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900">{route.label}</span>
                        <span className={`font-mono text-xs font-bold tabular-nums ${riskColor}`}>
                          Risk {score}/100 ({route.riskBreakdown.riskCategory})
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-slate-600 tabular-nums">
                        {route.distanceKm} km · {Math.floor(route.durationMin / 60)}h{' '}
                        {route.durationMin % 60}m · {route.hazardCount} verified hazards
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500">
                        {route.roadType} · Confidence: {route.riskBreakdown.dataConfidence}
                        {route.mlEstimate && (
                          <>
                            {' '}
                            · ML Estimate: <strong className="text-slate-700">{route.mlEstimate.riskLevel}</strong> (
                            {Math.round(route.mlEstimate.confidence * 100)}%)
                          </>
                        )}
                      </div>
                    </button>
                  );
                })}
                <p className="text-[11px] text-slate-500 leading-relaxed pt-1">
                  {routes[0].riskBreakdown.disclaimer}
                </p>
              </div>
            )}
          </section>

          {/* Upcoming Turn-by-Turn & Terrain Alerts (Turns, Curves, Crossings & Hills) */}
          <section data-testid="nearby-terrain-alerts" className="pt-4 border-t border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">{t.nearbyTerrainAlertsTitle}</h3>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {unifiedRouteAlerts.length}
              </span>
            </div>

            <div
              role="group"
              aria-label="Filter upcoming alerts by turns and terrain type"
              className="grid grid-cols-5 gap-1 p-1 bg-slate-100 rounded-lg"
            >
              {(
                [
                  ['all', lang === 'kn' ? 'ಎಲ್ಲಾ' : 'All'],
                  ['turn', t.turnsFilterLabel],
                  ['curve', lang === 'kn' ? 'ತಿರುವು' : 'Curves'],
                  ['crossing', lang === 'kn' ? 'ಕ್ರಾಸ್' : 'Crossings'],
                  ['hill', lang === 'kn' ? 'ಬೆಟ್ಟ' : 'Hills'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTerrainFilter(key)}
                  className={`px-1.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    terrainFilter === key
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {unifiedRouteAlerts.length === 0 ? (
              <p className="text-xs text-slate-500">
                {selectedRoute
                  ? 'No upcoming turns, curves, hills, crossings, or ghats ahead in this category on your selected route.'
                  : vehiclePos
                  ? 'No verified curve, crossing, or hill alerts near your current location.'
                  : 'Enable GPS or plan a route to view nearby curves, crossings, and hill alerts.'}
              </p>
            ) : (
              <ul className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {unifiedRouteAlerts.slice(0, 14).map((entry) => {
                  if (entry.kind === 'turn' && entry.turn) {
                    const turn = entry.turn;
                    const distDisplay =
                      turn.remainingM < 1000
                        ? `${Math.max(10, Math.round(turn.remainingM / 10) * 10)} m ${t.aheadSuffix}`
                        : `${(turn.remainingM / 1000).toFixed(1)} km ${t.aheadSuffix}`;
                    return (
                      <li
                        key={entry.id}
                        className={`p-2.5 text-xs ${
                          entry.isImminent ? 'bg-emerald-50/70' : 'bg-white'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-emerald-800">
                            {t.turnAlertLabel}
                          </span>
                          <span className="font-mono text-slate-700 whitespace-nowrap tabular-nums">
                            {distDisplay}
                          </span>
                        </div>
                        <p className="font-semibold text-slate-900 mt-0.5 truncate">
                          {lang === 'kn' ? turn.shortBannerKn : turn.shortBannerEn}
                        </p>
                        <p className="text-slate-600 mt-0.5 truncate">
                          {turn.step.roadName}
                        </p>
                      </li>
                    );
                  }

                  const item = entry.terrain!;
                  const groupLabel =
                    item.group === 'curve'
                      ? t.curveAlertLabel
                      : item.group === 'crossing'
                      ? t.crossingAlertLabel
                      : item.group === 'hill'
                      ? t.hillAlertLabel
                      : t.roadAlertLabel;
                  const categoryLabel =
                    CATEGORY_LABELS[item.hazard.category]?.[lang] ?? item.hazard.category;
                  const distDisplay =
                    item.distanceM < 1000
                      ? `${item.distanceM} m ${item.onActiveRoute ? t.aheadSuffix : t.awaySuffix}`
                      : `${(item.distanceM / 1000).toFixed(1)} km ${
                          item.onActiveRoute ? t.aheadSuffix : t.awaySuffix
                        }`;
                  const alertTone =
                    item.isImminent || item.hazard.riskLevel === 'CRITICAL'
                      ? 'text-red-700'
                      : item.hazard.riskLevel === 'HIGH'
                      ? 'text-amber-700'
                      : 'text-blue-700';

                  return (
                    <li
                      key={entry.id}
                      className={`p-2.5 text-xs ${
                        item.isImminent ? 'bg-amber-50/60' : 'bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`font-semibold ${alertTone}`}>
                          {groupLabel} · {item.hazard.riskLevel}
                        </span>
                        <span className="font-mono text-slate-700 whitespace-nowrap tabular-nums">
                          {distDisplay}
                        </span>
                      </div>
                      <p className="font-semibold text-slate-900 mt-0.5 truncate">
                        {item.hazard.locationName}
                      </p>
                      <p className="text-slate-600 mt-0.5">
                        {categoryLabel} —{' '}
                        {lang === 'kn'
                          ? item.hazard.safetyInstructionKn
                          : item.hazard.safetyInstructionEn}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="text-[11px] text-slate-500">{t.verifiedOnlyNote}</p>
          </section>

          {/* Conversational AI Route & Voice Assistant */}
          <div ref={assistantSectionRef}>
            <AiVoiceAssistant
              lang={lang}
              voiceMuted={voiceMuted}
              originName={
                originPos?.name ?? (originQuery.trim() || (vehiclePos ? 'Current Location' : ''))
              }
              destinationName={destinationPos?.name ?? destinationQuery.trim()}
              weatherCondition={weatherCondition}
              navigating={navigating}
              vehiclePos={vehiclePos}
              selectedRouteId={selectedRoute?.id ?? null}
              routes={routes}
              nearbyTerrainAlerts={nearbyTerrainAlerts}
              upcomingTurns={turnManeuverState.upcomingTurns}
              activeAlert={activeAlert}
              onExecuteAction={handleExecuteAssistantAction}
            />
          </div>

          {/* Recent Alerts Log */}
          {alertFeed.length > 0 && (
            <section className="pt-4 border-t border-slate-200 space-y-2">
              <h3 className="text-sm font-bold text-slate-900">Session Alert Log</h3>
              <ul className="space-y-1.5">
                {alertFeed.slice(0, 5).map((a, i) => (
                  <li
                    key={`${a.hazardId}-${i}`}
                    className="text-xs p-2 rounded border border-slate-200 bg-slate-50"
                  >
                    <span className="font-semibold text-slate-900">{a.priority}:</span>{' '}
                    {lang === 'kn' ? a.messageKn : a.messageEn}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>

        {/* Right Area: Interactive Map Viewport + Step-by-Step Instruction List Panel */}
        <div className="flex flex-col lg:flex-row flex-1 min-w-0 min-h-0">
          <main className="relative w-full h-[340px] lg:h-auto lg:flex-1 min-w-0 shrink-0 lg:shrink">
            {selectedRoute ? (
              <TurnByTurnHud
                nextTurn={turnManeuverState.nextTurn}
                nextTerrainAlert={nearbyTerrainAlerts[0] ?? null}
                lang={lang}
                onSpeakCurrent={handleSpeakCurrentHud}
              />
            ) : (
              <div
                data-testid="current-location-hud"
                className="pointer-events-auto absolute top-3 left-3 z-20 max-w-xs sm:max-w-sm bg-white/95 backdrop-blur border border-slate-200 rounded-xl shadow-md px-3.5 py-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                        vehiclePos
                          ? 'bg-emerald-500'
                          : locationStatus === 'locating'
                          ? 'bg-amber-500 animate-pulse'
                          : 'bg-slate-400'
                      }`}
                    />
                    <span className="font-bold text-slate-900 truncate">
                      {vehiclePos
                        ? lang === 'kn'
                          ? 'ಪ್ರಸ್ತುತ ಸ್ಥಳ'
                          : 'Current Location'
                        : locationStatus === 'locating'
                        ? lang === 'kn'
                          ? 'ಪ್ರಸ್ತುತ ಸ್ಥಳವನ್ನು ಪತ್ತೆಹಚ್ಚಲಾಗುತ್ತಿದೆ...'
                          : 'Detecting Current Location...'
                        : lang === 'kn'
                        ? 'ಪ್ರಸ್ತುತ ಸ್ಥಳ ಲಭ್ಯವಿಲ್ಲ'
                        : 'Current Location Unavailable'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleUseCurrentGps}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:underline shrink-0 cursor-pointer"
                  >
                    <MapPin className="w-3 h-3" />
                    {t.useMyGps}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-600 tabular-nums">
                  {vehiclePos
                    ? `${vehiclePos.lat.toFixed(5)}, ${vehiclePos.lng.toFixed(5)} · ${
                        lang === 'kn'
                          ? 'ಮಾರ್ಗ ಯೋಜಿಸಲು ಗಮ್ಯಸ್ಥಾನವನ್ನು ನಮೂದಿಸಿ'
                          : 'Enter a destination to plan your route'
                      }`
                    : lang === 'kn'
                    ? 'GPS ಅನುಮತಿಸಿ ಅಥವಾ ಪ್ರಾರಂಭದ ಸ್ಥಳ ಮತ್ತು ಗಮ್ಯಸ್ಥಾನವನ್ನು ನಮೂದಿಸಿ.'
                    : 'Allow GPS or enter starting location and destination.'}
                </p>
              </div>
            )}

            <HazardMap
              hazards={activeRouteMapHazards}
              routes={routes}
              selectedRouteId={selectedRoute?.id ?? null}
              onSelectRoute={(id) => {
                setSelectedRouteId(id);
                const found = routes.find((r) => r.id === id);
                if (found) setUpcomingAhead(found.hazardsOnRoute);
                setSimProgressIdx(0);
                setFocusedStepId(null);
                setFocusedMapPoint(null);
                spokenTurnKeysRef.current.clear();
              }}
              vehiclePos={vehiclePos}
              originPos={originPos}
              destinationPos={destinationPos}
              fuelStations={fuelStations}
              layers={layers}
              lang={lang}
              focusedPoint={focusedMapPoint}
            />

            {/* Floating Map Controls (Directions Toggle + Map Layers) */}
            <div className="absolute bottom-7 right-3 sm:top-3 sm:bottom-auto z-20 flex flex-col-reverse sm:flex-col items-end gap-2">
              <div className="flex items-center gap-1.5">
                {selectedRoute && (
                  <button
                    type="button"
                    onClick={() => setShowStepsPanel((v) => !v)}
                    aria-expanded={showStepsPanel}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 border rounded-lg shadow-sm text-xs font-semibold transition-colors cursor-pointer ${
                      showStepsPanel
                        ? 'bg-slate-900 border-slate-900 text-white'
                        : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <Navigation className="w-3.5 h-3.5" />
                    {showStepsPanel ? t.hideDirections : t.showDirections}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowLayerMenu((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 rounded-lg shadow-sm text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  Map Layers
                </button>
              </div>

              {showLayerMenu && (
                <div className="bg-white border border-slate-200 rounded-lg shadow-lg p-3 w-56 space-y-2 text-xs">
                  <p className="font-bold text-slate-900 pb-1 border-b border-slate-100">
                    Toggle Map Layers
                  </p>
                  {(
                    [
                      ['blackspots', 'Accident Blackspots'],
                      ['roadHazards', 'Road Hazards & Crossings'],
                      ['construction', 'Construction Areas'],
                      ['hillGhat', 'Hill & Ghat Roads'],
                      ['candidateReports', 'Candidate / Unverified'],
                      ['routeInfo', 'Route Polylines'],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="flex items-center justify-between gap-2 cursor-pointer">
                      <span className="text-slate-700">{label}</span>
                      <input
                        type="checkbox"
                        checked={layers[key]}
                        onChange={(e) =>
                          setLayers((prev) => ({ ...prev, [key]: e.target.checked }))
                        }
                        className="rounded border-slate-300 text-blue-700"
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>
          </main>

          {selectedRoute && showStepsPanel && (
            <StepByStepPanel
              route={selectedRoute}
              nextTurn={turnManeuverState.nextTurn}
              vehicleLat={vehiclePos?.lat ?? originPos?.lat ?? 12.9716}
              vehicleLng={vehiclePos?.lng ?? originPos?.lng ?? 77.5946}
              lang={lang}
              focusedStepId={focusedStepId}
              onFocusStep={(step: RouteManeuverStep) => {
                setFocusedStepId(step.id);
                setFocusedMapPoint({
                  lat: step.location[0],
                  lng: step.location[1],
                  title: lang === 'kn' ? step.instructionKn : step.instructionEn,
                  subtitle: step.roadName,
                });
              }}
              onSpeakStep={(speechText) => void speakMessage(speechText, lang, false)}
              onClose={() => setShowStepsPanel(false)}
            />
          )}
        </div>
      </div>
    </div>
  );
}
