import type { AlertPriority, HazardCategory, LanguageCode, RouteHazardHit } from '../types';

export type VoiceIntentType =
  | 'START_NAVIGATION'
  | 'STOP_NAVIGATION'
  | 'FIND_ALTERNATIVE_ROUTE'
  | 'QUERY_UPCOMING_HAZARDS'
  | 'SHOW_FUEL_PUMPS'
  | 'SWITCH_LANG_KN'
  | 'SWITCH_LANG_EN'
  | 'UNKNOWN';

export interface VoiceCommandResult {
  intent: VoiceIntentType;
  confidence: number;
  transcript: string;
}

const HAZARD_LABELS_EN: Record<HazardCategory, string> = {
  accident_blackspot: 'Accident-prone location',
  sharp_curve: 'Sharp curve',
  hairpin_bend: 'Hairpin bend',
  steep_hill: 'Steep ghat road',
  dangerous_intersection: 'Dangerous intersection',
  blind_crossing: 'Blind crossing',
  road_construction: 'Road construction',
  landslide_prone: 'Landslide-prone area',
  fog_prone: 'Fog-prone zone',
  pothole: 'Road surface damage / pothole',
  narrow_bridge: 'Narrow bridge',
  railway_crossing: 'Railway crossing',
  waterlogging: 'Waterlogging area',
  animal_crossing: 'Wildlife crossing zone',
  school_zone: 'School zone',
};

const HAZARD_LABELS_KN: Record<HazardCategory, string> = {
  accident_blackspot: 'ಅಪಘಾತ ಸಂಭವನೀಯ ಸ್ಥಳ',
  sharp_curve: 'ತೀಕ್ಷ್ಣ ತಿರುವು',
  hairpin_bend: 'ಹೇರ್‌ಪಿನ್ ತಿರುವು',
  steep_hill: 'ಕಡಿದಾದ ಘಾಟ್ ರಸ್ತೆ',
  dangerous_intersection: 'ಅಪಾಯಕಾರಿ ಜಂಕ್ಷನ್',
  blind_crossing: 'ಮರೆಮಾಚಿದ ಕ್ರಾಸಿಂಗ್',
  road_construction: 'ರಸ್ತೆ ಕಾಮಗಾರಿ',
  landslide_prone: 'ಭೂಕುಸಿತ ಸಂಭವನೀಯ ಪ್ರದೇಶ',
  fog_prone: 'ಮಂಜು ಕವಿಯುವ ಪ್ರದೇಶ',
  pothole: 'ರಸ್ತೆ ಗುಂಡಿ',
  narrow_bridge: 'ಕಿರಿದಾದ ಸೇತುವೆ',
  railway_crossing: 'ರೈಲ್ವೆ ಕ್ರಾಸಿಂಗ್',
  waterlogging: 'ನೀರು ನಿಲ್ಲುವ ಪ್ರದೇಶ',
  animal_crossing: 'ವನ್ಯಜೀವಿ ದಾಟುವ ಪ್ರದೇಶ',
  school_zone: 'ಶಾಲಾ ವಲಯ',
};

export function parseVoiceCommand(rawTranscript: string): VoiceCommandResult {
  const text = rawTranscript.trim().toLowerCase();
  if (!text) {
    return { intent: 'UNKNOWN', confidence: 0, transcript: rawTranscript };
  }

  // Language switches (EN & KN)
  if (
    text.includes('kannada') ||
    text.includes('ಕನ್ನಡ') ||
    text.includes('ಕನ್ನಡದಲ್ಲಿ')
  ) {
    return { intent: 'SWITCH_LANG_KN', confidence: 0.96, transcript: rawTranscript };
  }

  if (
    text.includes('english') ||
    text.includes('ಇಂಗ್ಲಿಷ್') ||
    text.includes('ಇಂಗ್ಲಿಷ್ಗೆ')
  ) {
    return { intent: 'SWITCH_LANG_EN', confidence: 0.96, transcript: rawTranscript };
  }

  // Start navigation
  if (
    (text.includes('start') && (text.includes('nav') || text.includes('trip') || text.includes('route'))) ||
    (text.includes('ನ್ಯಾವಿಗೇಶನ್') && text.includes('ಪ್ರಾರಂಭ')) ||
    text.includes('ಪ್ರಾರಂಭಿಸು')
  ) {
    return { intent: 'START_NAVIGATION', confidence: 0.94, transcript: rawTranscript };
  }

  // Stop navigation
  if (
    (text.includes('stop') && (text.includes('nav') || text.includes('trip') || text.includes('route'))) ||
    (text.includes('ನ್ಯಾವಿಗೇಶನ್') && text.includes('ನಿಲ್ಲಿಸ')) ||
    text.includes('ನಿಲ್ಲಿಸು')
  ) {
    return { intent: 'STOP_NAVIGATION', confidence: 0.94, transcript: rawTranscript };
  }

  // Alternative route
  if (
    text.includes('another route') ||
    text.includes('alternate route') ||
    text.includes('alternative route') ||
    text.includes('safer route') ||
    text.includes('ಬೇರೆ ಮಾರ್ಗ') ||
    text.includes('ಮಾರ್ಗ ತೋರಿಸು')
  ) {
    return { intent: 'FIND_ALTERNATIVE_ROUTE', confidence: 0.92, transcript: rawTranscript };
  }

  // Upcoming hazards query
  if (
    text.includes('hazard') ||
    text.includes('danger') ||
    text.includes('ahead') ||
    text.includes('warning') ||
    text.includes('ಅಪಾಯ') ||
    text.includes('ಮುಂದೆ ಏನಾದರೂ')
  ) {
    return { intent: 'QUERY_UPCOMING_HAZARDS', confidence: 0.93, transcript: rawTranscript };
  }

  // Nearby petrol pumps / fuel
  if (
    text.includes('petrol') ||
    text.includes('fuel') ||
    text.includes('gas station') ||
    text.includes('ಪೆಟ್ರೋಲ್')
  ) {
    return { intent: 'SHOW_FUEL_PUMPS', confidence: 0.91, transcript: rawTranscript };
  }

  return { intent: 'UNKNOWN', confidence: 0.25, transcript: rawTranscript };
}

export function getHazardPriority(category: HazardCategory, riskLevel: string): AlertPriority {
  if (riskLevel === 'CRITICAL' || category === 'accident_blackspot' || category === 'landslide_prone') {
    return 'CRITICAL';
  }
  if (
    riskLevel === 'HIGH' ||
    category === 'sharp_curve' ||
    category === 'hairpin_bend' ||
    category === 'steep_hill' ||
    category === 'dangerous_intersection' ||
    category === 'blind_crossing' ||
    category === 'railway_crossing'
  ) {
    return 'HIGH';
  }
  return 'MEDIUM';
}

export function buildDeterministicHazardAlert(hit: RouteHazardHit): {
  priority: AlertPriority;
  titleEn: string;
  titleKn: string;
  messageEn: string;
  messageKn: string;
} {
  const { hazard, remainingAheadM } = hit;
  const distM = remainingAheadM ?? hazard.warningDistanceM;
  const priority = getHazardPriority(hazard.category, hazard.riskLevel);
  const labelEn = HAZARD_LABELS_EN[hazard.category] ?? 'Road hazard';
  const labelKn = HAZARD_LABELS_KN[hazard.category] ?? 'ರಸ್ತೆ ಅಪಾಯ';

  let messageEn = `Warning! ${labelEn} approximately ${distM} metres ahead. Please slow down.`;
  let messageKn = `ಎಚ್ಚರಿಕೆ! ಮುಂದೆ ಸುಮಾರು ${distM} ಮೀಟರ್ ದೂರದಲ್ಲಿ ${labelKn} ಇದೆ. ದಯವಿಟ್ಟು ವೇಗ ಕಡಿಮೆ ಮಾಡಿ.`;

  if (hazard.category === 'steep_hill' || hazard.category === 'hairpin_bend') {
    messageEn = `Warning! Steep ghat road (${labelEn}) ${distM} metres ahead. Drive carefully in low gear.`;
    messageKn = `ಎಚ್ಚರಿಕೆ! ಮುಂದೆ ${distM} ಮೀಟರ್ ದೂರದಲ್ಲಿ ಘಾಟ್ ರಸ್ತೆ (${labelKn}) ಇದೆ. ಎಚ್ಚರಿಕೆಯಿಂದ ಚಲಿಸಿ.`;
  } else if (hazard.category === 'road_construction') {
    messageEn = `Road construction ${distM} metres ahead. Please slow down and follow road signs.`;
    messageKn = `ಮುಂದೆ ${distM} ಮೀಟರ್ ದೂರದಲ್ಲಿ ರಸ್ತೆ ಕಾಮಗಾರಿ ಇದೆ. ನಿಧಾನವಾಗಿ ಚಲಿಸಿ.`;
  } else if (hazard.category === 'accident_blackspot') {
    messageEn = `Accident-prone location ${distM} metres ahead. Maintain a safe speed.`;
    messageKn = `ಮುಂದೆ ${distM} ಮೀಟರ್ ದೂರದಲ್ಲಿ ಅಪಘಾತ ಸಂಭವನೀಯ ಸ್ಥಳ ಇದೆ. ಸುರಕ್ಷಿತ ವೇಗದಲ್ಲಿ ಚಲಿಸಿ.`;
  }

  return {
    priority,
    titleEn: `${labelEn} (${distM} m)`,
    titleKn: `${labelKn} (${distM} ಮೀ)`,
    messageEn,
    messageKn,
  };
}

export function formatUpcomingHazardsSpeech(
  upcoming: RouteHazardHit[],
  lang: LanguageCode
): string {
  if (upcoming.length === 0) {
    return lang === 'kn'
      ? 'ಪ್ರಸ್ತುತ ಆಯ್ದ ಮಾರ್ಗದ ಮುಂದೆ ಯಾವುದೇ ದೃಢೀಕೃತ ಅಪಾಯಗಳು ಪತ್ತೆಯಾಗಿಲ್ಲ. ಸುರಕ್ಷಿತವಾಗಿ ಚಲಿಸಿ.'
      : 'No verified hazards are detected immediately ahead on your selected route. Drive safely.';
  }

  const next = upcoming[0];
  const distM = next.remainingAheadM ?? next.hazard.warningDistanceM;
  if (lang === 'kn') {
    const labelKn = HAZARD_LABELS_KN[next.hazard.category];
    return `ಮುಂದೆ ಸುಮಾರು ${distM} ಮೀಟರ್ ದೂರದಲ್ಲಿ ${labelKn} (${next.hazard.locationName}) ಇದೆ. ${next.hazard.safetyInstructionKn}`;
  }

  const labelEn = HAZARD_LABELS_EN[next.hazard.category];
  return `There is a ${labelEn.toLowerCase()} approximately ${distM} metres ahead at ${next.hazard.locationName}. ${next.hazard.safetyInstructionEn}`;
}
