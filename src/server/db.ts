import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AdminStats,
  HazardCategory,
  HazardRecord,
  HazardReportRecord,
  NotificationLogRecord,
  TripRecord,
  UserProfile,
} from '../types';
import { ensureTrainedModel } from '../ml/predictor';

const DB_PATH = path.resolve(process.cwd(), 'data/margsuraksha.db');

let dbInstance: DatabaseSync | null = null;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    if (!password || !storedHash) return false;
    const parts = storedHash.split(':');
    if (parts.length !== 2) return false;
    const [salt, keyHex] = parts;
    if (!salt || !keyHex || keyHex.length % 2 !== 0) return false;
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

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

  // Ensure older SQLite files receive schema additions cleanly
  const userColumns = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userColumns.some((col) => col.name === 'recovery_pin_hash')) {
    db.exec('ALTER TABLE users ADD COLUMN recovery_pin_hash TEXT;');
  }
  if (!userColumns.some((col) => col.name === 'last_login_at')) {
    db.exec('ALTER TABLE users ADD COLUMN last_login_at TEXT;');
  }
  if (!userColumns.some((col) => col.name === 'last_logout_at')) {
    db.exec('ALTER TABLE users ADD COLUMN last_logout_at TEXT;');
  }
  if (!userColumns.some((col) => col.name === 'email_verified')) {
    db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;');
  }
  if (!userColumns.some((col) => col.name === 'email_verified_at')) {
    db.exec('ALTER TABLE users ADD COLUMN email_verified_at TEXT;');
  }

  seedInitialData(db);
  ensureTrainedModel();

  dbInstance = db;
  return db;
}

function seedInitialData(db: DatabaseSync): void {
  const now = new Date().toISOString();

  // Seed default non-privileged demo driver account if none exists
  const driverCount = db
    .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'driver'")
    .get() as { cnt: number };

  if (driverCount.cnt === 0) {
    db.prepare(
      `INSERT INTO users (name, email, phone, password_hash, role, preferred_lang, email_verified, email_verified_at, created_at)
       VALUES (?, ?, ?, ?, 'driver', 'en', 1, ?, ?)`
    ).run(
      'Arjun Rao (Demo Driver)',
      'driver@margsuraksha.in',
      '+919000000001',
      hashPassword('Driver@123'),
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

  // Seed missing Indian Road Hazards from data/road_hazards.json
  const jsonPath = path.resolve(process.cwd(), 'data/road_hazards.json');
  if (fs.existsSync(jsonPath)) {
    const records = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Array<{
      state: string;
      district: string;
      locationName: string;
      latitude: number;
      longitude: number;
      category: string;
      riskLevel: string;
      warningDistanceM: number;
      verificationStatus: string;
      source: string;
      description: string;
      safetyInstructionEn: string;
      safetyInstructionKn: string;
    }>;

    const checkExists = db.prepare('SELECT 1 FROM hazards WHERE location_name = ? LIMIT 1');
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

  // Seed sample synthetic accident records for analytics
  const accidentCount = db.prepare('SELECT COUNT(*) as cnt FROM accidents').get() as { cnt: number };
  if (accidentCount.cnt === 0) {
    const sampleAccidents = [
      [12.5844, 77.0434, 'Maddur Highway Merge (Synthetic)', 'Karnataka', 'Mandya', 'Clear', 'National Highway', 'Dry', 'HIGH', '2026-09-12T18:40:00Z'],
      [13.0762, 75.448, 'Charmadi Hairpin 4 (Synthetic)', 'Karnataka', 'Chikkamagaluru', 'Fog', 'Ghat Road', 'Wet', 'HIGH', '2026-08-19T06:20:00Z'],
      [12.838, 75.692, 'Shiradi Ghat Descent (Synthetic)', 'Karnataka', 'Hassan', 'Rain', 'Ghat Road', 'Wet', 'MEDIUM', '2026-07-24T15:10:00Z'],
      [12.9058, 76.3897, 'Channarayapatna Bypass (Synthetic)', 'Karnataka', 'Hassan', 'Clear', 'National Highway', 'Dry', 'MEDIUM', '2026-10-03T20:15:00Z'],
      [13.3442, 75.8935, 'Kadur-Chikkamagaluru Crossing (Synthetic)', 'Karnataka', 'Chikkamagaluru', 'Fog', 'State Highway', 'Wet', 'HIGH', '2026-10-18T05:50:00Z'],
      [12.7968, 77.3821, 'Bidadi Industrial Junction (Synthetic)', 'Karnataka', 'Ramanagara', 'Rain', 'National Highway', 'Wet', 'MEDIUM', '2026-11-02T19:05:00Z'],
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

export function mapHazardRow(row: Record<string, unknown>): HazardRecord {
  return {
    id: Number(row.id),
    state: String(row.state),
    district: String(row.district),
    locationName: String(row.location_name),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    category: String(row.category) as HazardCategory,
    riskLevel: String(row.risk_level) as HazardRecord['riskLevel'],
    warningDistanceM: Number(row.warning_distance_m),
    verificationStatus: String(row.verification_status) as HazardRecord['verificationStatus'],
    source: String(row.source),
    description: String(row.description),
    safetyInstructionEn: String(row.safety_instruction_en),
    safetyInstructionKn: String(row.safety_instruction_kn),
    expiryDate: row.expiry_date ? String(row.expiry_date) : null,
    active: Number(row.active) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapUserRow(row: Record<string, unknown>): UserProfile {
  return {
    id: Number(row.id),
    name: String(row.name),
    email: String(row.email),
    phone: row.phone ? String(row.phone) : null,
    role: String(row.role) as UserProfile['role'],
    preferredLang: String(row.preferred_lang) as UserProfile['preferredLang'],
    notifyBrowser: Number(row.notify_browser) === 1,
    notifySms: Number(row.notify_sms) === 1,
    notifyEmail: Number(row.notify_email) === 1,
    saveGpsHistory: Number(row.save_gps_history) === 1,
    hasRecoveryPin: Boolean(row.recovery_pin_hash),
    emailVerified:
      row.email_verified !== undefined ? Number(row.email_verified) === 1 : true,
    emailVerifiedAt: row.email_verified_at ? String(row.email_verified_at) : null,
    createdAt: String(row.created_at),
  };
}

export function mapReportRow(row: Record<string, unknown>): HazardReportRecord {
  return {
    id: Number(row.id),
    userId: row.user_id !== null ? Number(row.user_id) : null,
    reporterName: String(row.reporter_name),
    category: String(row.category) as HazardCategory,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    locationName: String(row.location_name),
    description: String(row.description),
    photoDataUrl: row.photo_data_url ? String(row.photo_data_url) : null,
    status: String(row.status) as HazardReportRecord['status'],
    adminNotes: row.admin_notes ? String(row.admin_notes) : null,
    expiryDate: row.expiry_date ? String(row.expiry_date) : null,
    createdAt: String(row.created_at),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
  };
}

export function mapTripRow(row: Record<string, unknown>): TripRecord {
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
    status: String(row.status) as TripRecord['status'],
    startedAt: String(row.started_at),
    endedAt: row.ended_at ? String(row.ended_at) : null,
  };
}

export function mapNotificationRow(row: Record<string, unknown>): NotificationLogRecord {
  return {
    id: Number(row.id),
    userId: row.user_id !== null ? Number(row.user_id) : null,
    channel: String(row.channel) as NotificationLogRecord['channel'],
    title: String(row.title),
    body: String(row.body),
    status: String(row.status) as NotificationLogRecord['status'],
    createdAt: String(row.created_at),
  };
}

export function getAdminStatistics(db: DatabaseSync): AdminStats {
  const totalUsers = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
  const totalAccidents = (db.prepare('SELECT COUNT(*) as cnt FROM accidents').get() as { cnt: number }).cnt;
  const totalVerifiedBlackspots = (
    db
      .prepare(
        "SELECT COUNT(*) as cnt FROM hazards WHERE category = 'accident_blackspot' AND verification_status = 'verified' AND active = 1"
      )
      .get() as { cnt: number }
  ).cnt;
  const totalActiveHazards = (
    db.prepare('SELECT COUNT(*) as cnt FROM hazards WHERE active = 1').get() as { cnt: number }
  ).cnt;
  const pendingReports = (
    db.prepare("SELECT COUNT(*) as cnt FROM hazard_reports WHERE status = 'pending'").get() as {
      cnt: number;
    }
  ).cnt;
  const totalNotifications = (
    db.prepare('SELECT COUNT(*) as cnt FROM notifications').get() as { cnt: number }
  ).cnt;

  const categoryCounts = db
    .prepare(
      'SELECT category, COUNT(*) as count FROM hazards WHERE active = 1 GROUP BY category ORDER BY count DESC'
    )
    .all() as { category: string; count: number }[];

  const verifiedCount = (
    db
      .prepare(
        "SELECT COUNT(*) as cnt FROM hazards WHERE verification_status = 'verified' AND active = 1"
      )
      .get() as { cnt: number }
  ).cnt;
  const candidateCount = (
    db
      .prepare(
        "SELECT COUNT(*) as cnt FROM hazards WHERE verification_status = 'candidate_unverified' AND active = 1"
      )
      .get() as { cnt: number }
  ).cnt;
  const expiringSoonCount = (
    db
      .prepare(
        "SELECT COUNT(*) as cnt FROM hazards WHERE expiry_date IS NOT NULL AND active = 1"
      )
      .get() as { cnt: number }
  ).cnt;
  const latest = db
    .prepare('SELECT MAX(updated_at) as last_updated FROM hazards')
    .get() as { last_updated: string | null };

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
      lastUpdatedAt: latest.last_updated,
    },
  };
}

export interface UserSyncRecord {
  localUserId: number;
  driverName: string;
  email: string;
  passwordHash: string;
  role: 'driver' | 'admin';
  phone: string | null;
  preferredLang: 'en' | 'kn';
  emailVerified?: boolean;
  emailVerifiedAt?: string | null;
  lastLoginAt: string | null;
  lastLogoutAt: string | null;
  createdAt: string;
}

export function getUserSyncRecord(db: DatabaseSync, userId: number): UserSyncRecord | null {
  const cols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  const hasVerified = cols.some((c) => c.name === 'email_verified');
  const selectCols = hasVerified
    ? `id, name, email, password_hash, role, phone, preferred_lang,
       email_verified, email_verified_at, last_login_at, last_logout_at, created_at`
    : `id, name, email, password_hash, role, phone, preferred_lang,
       last_login_at, last_logout_at, created_at`;

  const row = db
    .prepare(`SELECT ${selectCols} FROM users WHERE id = ?`)
    .get(userId) as Record<string, unknown> | undefined;

  if (!row) return null;
  return {
    localUserId: Number(row.id),
    driverName: String(row.name),
    email: String(row.email),
    passwordHash: String(row.password_hash),
    role: row.role === 'admin' ? 'admin' : 'driver',
    phone: row.phone ? String(row.phone) : null,
    preferredLang: row.preferred_lang === 'kn' ? 'kn' : 'en',
    emailVerified: hasVerified ? Number(row.email_verified) === 1 : false,
    emailVerifiedAt:
      hasVerified && row.email_verified_at ? String(row.email_verified_at) : null,
    lastLoginAt: row.last_login_at ? String(row.last_login_at) : null,
    lastLogoutAt: row.last_logout_at ? String(row.last_logout_at) : null,
    createdAt: String(row.created_at),
  };
}

export function recordLocalAuthEvent(
  db: DatabaseSync,
  event: {
    userId: number;
    driverName: string;
    email: string;
    role: 'driver' | 'admin';
    eventType: 'register' | 'login' | 'logout';
    portal?: 'driver' | 'admin';
    eventAt?: string;
  }
): string {
  const nowIso = event.eventAt || new Date().toISOString();
  const portal = event.portal === 'admin' ? 'admin' : 'driver';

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

  if (event.eventType === 'logout') {
    db.prepare('UPDATE users SET last_logout_at = ? WHERE id = ?').run(nowIso, event.userId);
  } else {
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso, event.userId);
  }

  return nowIso;
}
