import type { HazardCategory, LanguageCode } from '../types';

export const CATEGORY_LABELS: Record<HazardCategory, { en: string; kn: string }> = {
  accident_blackspot: { en: 'Accident Blackspot', kn: 'ಅಪಘಾತ ಸಂಭವನೀಯ ಸ್ಥಳ' },
  sharp_curve: { en: 'Sharp Curve', kn: 'ತೀಕ್ಷ್ಣ ತಿರುವು' },
  hairpin_bend: { en: 'Hairpin Bend', kn: 'ಹೇರ್‌ಪಿನ್ ತಿರುವು' },
  steep_hill: { en: 'Steep Hill / Ghat', kn: 'ಕಡಿದಾದ ಘಾಟ್ ರಸ್ತೆ' },
  dangerous_intersection: { en: 'Dangerous Intersection', kn: 'ಅಪಾಯಕಾರಿ ಜಂಕ್ಷನ್' },
  blind_crossing: { en: 'Blind Crossing', kn: 'ಮರೆಮಾಚಿದ ಕ್ರಾಸಿಂಗ್' },
  road_construction: { en: 'Road Construction', kn: 'ರಸ್ತೆ ಕಾಮಗಾರಿ' },
  landslide_prone: { en: 'Landslide-Prone Area', kn: 'ಭೂಕುಸಿತ ಪ್ರದೇಶ' },
  fog_prone: { en: 'Fog-Prone Area', kn: 'ಮಂಜು ಕವಿಯುವ ಪ್ರದೇಶ' },
  pothole: { en: 'Pothole / Road Damage', kn: 'ರಸ್ತೆ ಗುಂಡಿ' },
  narrow_bridge: { en: 'Narrow Bridge', kn: 'ಕಿರಿದಾದ ಸೇತುವೆ' },
  railway_crossing: { en: 'Railway Crossing', kn: 'ರೈಲ್ವೆ ಕ್ರಾಸಿಂಗ್' },
  waterlogging: { en: 'Waterlogging Area', kn: 'ನೀರು ನಿಲ್ಲುವ ಪ್ರದೇಶ' },
  animal_crossing: { en: 'Animal Crossing', kn: 'ಪ್ರಾಣಿ ದಾಟುವ ವಲಯ' },
  school_zone: { en: 'School Zone', kn: 'ಶಾಲಾ ವಲಯ' },
};

export const UI_TEXT: Record<
  LanguageCode,
  {
    navNavigation: string;
    navPredictor: string;
    navReport: string;
    navTrips: string;
    navAdmin: string;
    signIn: string;
    signOut: string;
    originLabel: string;
    destinationLabel: string;
    useMyGps: string;
    planRoutes: string;
    planningRoutes: string;
    startNavigation: string;
    stopNavigation: string;
    simulateDrive: string;
    voiceListen: string;
    voiceListening: string;
    voiceMute: string;
    voiceUnmute: string;
    enableBrowserAlerts: string;
    upcomingHazards: string;
    routeAlternatives: string;
    noRoutesYet: string;
    weatherCondition: string;
    speedKmh: string;
    fuelStations: string;
    verifiedOnlyNote: string;
    routeProgressTitle: string;
    coveredLabel: string;
    remainingLabel: string;
    etaLeftSuffix: string;
    arrivedLabel: string;
    offRouteLabel: string;
    nearbyTerrainAlertsTitle: string;
    curveAlertLabel: string;
    crossingAlertLabel: string;
    hillAlertLabel: string;
    roadAlertLabel: string;
    aheadSuffix: string;
    awaySuffix: string;
    approachingPrefix: string;
    nextHazardPrefix: string;
    aheadTypesPrefix: string;
    clearRouteAhead: string;
    turnsFilterLabel: string;
    turnAlertLabel: string;
    nextManeuverLabel: string;
    directionsPanelTitle: string;
    nextManeuverIn: string;
    hideDirections: string;
    showDirections: string;
    stepsCountSuffix: string;
    noStepsAvailable: string;
  }
> = {
  en: {
    navNavigation: 'Navigation',
    navPredictor: 'Risk Predictor',
    navReport: 'Report Hazard',
    navTrips: 'Trip History',
    navAdmin: 'Admin Portal',
    signIn: 'Sign In',
    signOut: 'Sign Out',
    originLabel: 'Starting Location',
    destinationLabel: 'Destination',
    useMyGps: 'Use GPS',
    planRoutes: 'Plan Routes',
    planningRoutes: 'Planning...',
    startNavigation: 'Start Navigation',
    stopNavigation: 'Stop Navigation',
    simulateDrive: 'Simulate Route Drive',
    voiceListen: 'Voice Command',
    voiceListening: 'Listening...',
    voiceMute: 'Mute Voice',
    voiceUnmute: 'Unmute Voice',
    enableBrowserAlerts: 'Browser Alerts',
    upcomingHazards: 'Upcoming Hazards Ahead',
    routeAlternatives: 'Route Comparison',
    noRoutesYet: 'Enter a destination from your current location or any city to compare fastest, lowest-risk, and balanced routes.',
    weatherCondition: 'Weather',
    speedKmh: 'Speed',
    fuelStations: 'Nearby Fuel Pumps',
    verifiedOnlyNote: 'Only verified, non-expired hazards trigger critical automatic warnings.',
    routeProgressTitle: 'Route Progress',
    coveredLabel: 'Covered',
    remainingLabel: 'Remaining',
    etaLeftSuffix: 'left',
    arrivedLabel: 'Arrived',
    offRouteLabel: 'Off route by',
    nearbyTerrainAlertsTitle: 'Upcoming Route Alerts',
    curveAlertLabel: 'Curve Alert',
    crossingAlertLabel: 'Crossing Alert',
    hillAlertLabel: 'Hill / Ghat Alert',
    roadAlertLabel: 'Route Hazard Alert',
    aheadSuffix: 'ahead',
    awaySuffix: 'away',
    approachingPrefix: 'Approaching',
    nextHazardPrefix: 'Next ahead',
    aheadTypesPrefix: 'Upcoming types',
    clearRouteAhead: 'No verified hazards remaining on route',
    turnsFilterLabel: 'Turns',
    turnAlertLabel: 'Turn Alert',
    nextManeuverLabel: 'Next Turn',
    directionsPanelTitle: 'Step-by-Step Directions',
    nextManeuverIn: 'Next maneuver in',
    hideDirections: 'Hide Steps',
    showDirections: 'Directions',
    stepsCountSuffix: 'steps',
    noStepsAvailable: 'No turn-by-turn steps computed for this corridor.',
  },
  kn: {
    navNavigation: 'ನ್ಯಾವಿಗೇಶನ್',
    navPredictor: 'ಅಪಾಯ ಮುನ್ಸೂಚನೆ',
    navReport: 'ಅಪಾಯ ವರದಿ',
    navTrips: 'ಪ್ರಯಾಣ ಇತಿಹಾಸ',
    navAdmin: 'ನಿರ್ವಾಹಕ ಪೋರ್ಟಲ್',
    signIn: 'ಸೈನ್ ಇನ್',
    signOut: 'ಸೈನ್ ಔಟ್',
    originLabel: 'ಪ್ರಾರಂಭದ ಸ್ಥಳ',
    destinationLabel: 'ಗಮ್ಯಸ್ಥಾನ',
    useMyGps: 'GPS ಬಳಸಿ',
    planRoutes: 'ಮಾರ್ಗ ಯೋಜಿಸಿ',
    planningRoutes: 'ಹುಡುಕುತ್ತಿದೆ...',
    startNavigation: 'ನ್ಯಾವಿಗೇಶನ್ ಪ್ರಾರಂಭಿಸು',
    stopNavigation: 'ನ್ಯಾವಿಗೇಶನ್ ನಿಲ್ಲಿಸು',
    simulateDrive: 'ಮಾರ್ಗ ಚಾಲನೆ ಅನುಕರಿಸು',
    voiceListen: 'ಧ್ವನಿ ಆಜ್ಞೆ',
    voiceListening: 'ಕೇಳುತ್ತಿದೆ...',
    voiceMute: 'ಧ್ವನಿ ಮ್ಯೂಟ್',
    voiceUnmute: 'ಧ್ವನಿ ಆನ್',
    enableBrowserAlerts: 'ಬ್ರೌಸರ್ ಎಚ್ಚರಿಕೆ',
    upcomingHazards: 'ಮುಂದಿರುವ ರಸ್ತೆ ಅಪಾಯಗಳು',
    routeAlternatives: 'ಮಾರ್ಗಗಳ ಹೋಲಿಕೆ',
    noRoutesYet: 'ವೇಗದ, ಕಡಿಮೆ ಅಪಾಯದ ಮತ್ತು ಸಮತೋಲಿತ ಮಾರ್ಗಗಳನ್ನು ಹೋಲಿಸಲು ಸ್ಥಳಗಳನ್ನು ನಮೂದಿಸಿ.',
    weatherCondition: 'ಹವಾಮಾನ',
    speedKmh: 'ವೇಗ',
    fuelStations: 'ಹತ್ತಿರದ ಪೆಟ್ರೋಲ್ ಬಂಕ್‌ಗಳು',
    verifiedOnlyNote: 'ದೃಢೀಕೃತ ಮತ್ತು ಅವಧಿ ಮೀರದ ಅಪಾಯಗಳು ಮಾತ್ರ ಸ್ವಯಂಚಾಲಿತ ಎಚ್ಚರಿಕೆ ನೀಡುತ್ತವೆ.',
    routeProgressTitle: 'ಮಾರ್ಗ ಪ್ರಗತಿ',
    coveredLabel: 'ಕ್ರಮಿಸಿದ ದೂರ',
    remainingLabel: 'ಬಾಕಿ ದೂರ',
    etaLeftSuffix: 'ಬಾಕಿ',
    arrivedLabel: 'ತಲುಪಲಾಗಿದೆ',
    offRouteLabel: 'ಮಾರ್ಗದಿಂದ ದೂರ',
    nearbyTerrainAlertsTitle: 'ಮುಂದಿರುವ ಮಾರ್ಗ ಎಚ್ಚರಿಕೆಗಳು',
    curveAlertLabel: 'ತಿರುವು ಎಚ್ಚರಿಕೆ',
    crossingAlertLabel: 'ಕ್ರಾಸಿಂಗ್ ಎಚ್ಚರಿಕೆ',
    hillAlertLabel: 'ಬೆಟ್ಟ / ಘಾಟ್ ಎಚ್ಚರಿಕೆ',
    roadAlertLabel: 'ಮಾರ್ಗ ಅಪಾಯ ಎಚ್ಚರಿಕೆ',
    aheadSuffix: 'ಮುಂದೆ',
    awaySuffix: 'ದೂರ',
    approachingPrefix: 'ಸಮೀಪಿಸುತ್ತಿದೆ',
    nextHazardPrefix: 'ಮುಂದಿರುವುದು',
    aheadTypesPrefix: 'ಮುಂದಿನ ಅಪಾಯ ಪ್ರಕಾರಗಳು',
    clearRouteAhead: 'ಮಾರ್ಗದಲ್ಲಿ ಬಾಕಿ ಅಪಾಯಗಳಿಲ್ಲ',
    turnsFilterLabel: 'ತಿರುವು ದಿಕ್ಕು',
    turnAlertLabel: 'ತಿರುವು ಸೂಚನೆ',
    nextManeuverLabel: 'ಮುಂದಿನ ತಿರುವು',
    directionsPanelTitle: 'ಹಂತ-ಹಂತದ ಮಾರ್ಗಸೂಚಿ',
    nextManeuverIn: 'ಮುಂದಿನ ತಿರುವು:',
    hideDirections: 'ಹಂತಗಳನ್ನು ಮರೆಮಾಡಿ',
    showDirections: 'ಮಾರ್ಗ ಹಂತಗಳು',
    stepsCountSuffix: 'ಹಂತಗಳು',
    noStepsAvailable: 'ಈ ಮಾರ್ಗಕ್ಕೆ ಹಂತ-ಹಂತದ ಸೂಚನೆಗಳು ಲಭ್ಯವಿಲ್ಲ.',
  },
};
