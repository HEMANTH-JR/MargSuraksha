export type UserRole = 'driver' | 'admin';
export type LanguageCode = 'en' | 'kn';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type VerificationStatus = 'verified' | 'pending' | 'rejected' | 'candidate_unverified';
export type AlertPriority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'INFO';

export type HazardCategory =
  | 'accident_blackspot'
  | 'sharp_curve'
  | 'hairpin_bend'
  | 'steep_hill'
  | 'dangerous_intersection'
  | 'blind_crossing'
  | 'road_construction'
  | 'landslide_prone'
  | 'fog_prone'
  | 'pothole'
  | 'narrow_bridge'
  | 'railway_crossing'
  | 'waterlogging'
  | 'animal_crossing'
  | 'school_zone';

export interface HazardRecord {
  id: number;
  state: string;
  district: string;
  locationName: string;
  latitude: number;
  longitude: number;
  category: HazardCategory;
  riskLevel: RiskLevel;
  warningDistanceM: number;
  verificationStatus: VerificationStatus;
  source: string;
  description: string;
  safetyInstructionEn: string;
  safetyInstructionKn: string;
  expiryDate: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserProfile {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  preferredLang: LanguageCode;
  notifyBrowser: boolean;
  notifySms: boolean;
  notifyEmail: boolean;
  saveGpsHistory: boolean;
  hasRecoveryPin?: boolean;
  emailVerified?: boolean;
  emailVerifiedAt?: string | null;
  createdAt: string;
}

export interface AuthMessagePreview {
  channel: 'email' | 'sms' | 'email_and_sms';
  recipientEmail?: string;
  recipientPhone?: string | null;
  subject: string;
  thankYouHeadline?: string;
  text: string;
  smsText?: string | null;
  otpPreview?: string;
  deliveryMode: 'live' | 'sandbox_preview' | 'unconfigured_mailer';
}

export interface HazardReportRecord {
  id: number;
  userId: number | null;
  reporterName: string;
  category: HazardCategory;
  latitude: number;
  longitude: number;
  locationName: string;
  description: string;
  photoDataUrl: string | null;
  status: 'pending' | 'verified' | 'rejected';
  adminNotes: string | null;
  expiryDate: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export type AlertStage = 'info_1km' | 'warning_500m' | 'voice_300m';

export interface RouteHazardHit {
  hazard: HazardRecord;
  distanceFromStartM: number;
  distanceToRouteM: number;
  remainingAheadM?: number;
  effectiveWarningDistanceM?: number;
  alertStage?: AlertStage;
}

export interface RiskBreakdown {
  accidentRiskWeight: number;
  hazardDensityWeight: number;
  roadGeometryWeight: number;
  weatherRiskWeight: number;
  constructionRiskWeight: number;
  totalScore: number;
  riskCategory: 'Low' | 'Medium-Low' | 'Medium' | 'High';
  dataConfidence: 'High' | 'Moderate' | 'Limited';
  disclaimer: string;
}

export interface RouteManeuverStep {
  id: string;
  index: number;
  type: string;
  modifier?: string;
  roadName: string;
  location: [number, number]; // [lat, lng]
  distanceFromStartM: number;
  stepDistanceM: number;
  instructionEn: string;
  instructionKn: string;
}

export interface RouteAlternative {
  id: string;
  label: 'Fastest Route' | 'Lower Estimated Risk Route' | 'Balanced Route';
  strategy: 'fastest' | 'lowest_risk' | 'balanced';
  distanceKm: number;
  durationMin: number;
  roadType: string;
  hazardCount: number;
  hazardsOnRoute: RouteHazardHit[];
  riskBreakdown: RiskBreakdown;
  mlEstimate?: {
    riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
    confidence: number;
    modelUsed: string;
  };
  geometry: [number, number][]; // [lat, lng]
  steps?: RouteManeuverStep[];
  source: 'osrm' | 'corridor_fallback';
}

export interface TripRecord {
  id: number;
  userId: number;
  originName: string;
  originLat: number;
  originLng: number;
  destinationName: string;
  destinationLat: number;
  destinationLng: number;
  routeLabel: string;
  distanceKm: number;
  durationMin: number;
  riskScore: number;
  hazardCount: number;
  status: 'active' | 'completed' | 'cancelled';
  startedAt: string;
  endedAt: string | null;
}

export interface AlertRecord {
  id?: number;
  hazardId: number;
  priority: AlertPriority;
  alertStage?: AlertStage;
  category: HazardCategory | 'navigation_turn';
  title: string;
  messageEn: string;
  messageKn: string;
  distanceM: number;
  locationName: string;
  createdAt: string;
}

export interface NotificationLogRecord {
  id: number;
  userId: number | null;
  channel: 'in_app' | 'browser' | 'sms' | 'email';
  title: string;
  body: string;
  status: 'sent' | 'skipped' | 'failed';
  createdAt: string;
}

export interface PredictionInputs {
  latitude: number;
  longitude: number;
  weather: 'Clear' | 'Rain' | 'Fog' | 'Storm';
  roadType: 'Expressway' | 'National Highway' | 'State Highway' | 'Ghat Road' | 'Urban Arterial';
  surfaceCondition: 'Dry' | 'Wet' | 'Muddy' | 'Damaged';
  trafficDensity: 'Low' | 'Moderate' | 'High' | 'Congested';
  timeOfDay: 'Morning' | 'Afternoon' | 'Evening' | 'Night';
  dayOfWeek: 'Weekday' | 'Weekend';
  speedLimit: number;
  roadLighting: 'Daylight' | 'Well-Lit' | 'Poorly Lit' | 'Unlit';
  visibilityM: number;
  priorAccidents: number;
  curvature: 'Straight' | 'Moderate Curve' | 'Sharp Curve' | 'Hairpin Ghat';
}

export interface ModelEvaluationMetric {
  modelName: string;
  accuracy: number;
  macroPrecision: number;
  macroRecall: number;
  macroF1: number;
  confusionMatrix: number[][];
  labels: string[];
  trainSamples: number;
  testSamples: number;
  selected: boolean;
}

export interface PredictionOutput {
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  confidence: number;
  probabilities: {
    LOW: number;
    MEDIUM: number;
    HIGH: number;
  };
  contributingFactors: string[];
  modelUsed: string;
  evaluationMetrics: ModelEvaluationMetric[];
  datasetNote: string;
}

export interface AdminStats {
  totalUsers: number;
  totalAccidents: number;
  totalVerifiedBlackspots: number;
  totalActiveHazards: number;
  pendingReports: number;
  totalNotifications: number;
  categoryCounts: { category: string; count: number }[];
  dataQuality: {
    verifiedCount: number;
    candidateCount: number;
    expiringSoonCount: number;
    lastUpdatedAt: string | null;
  };
}
