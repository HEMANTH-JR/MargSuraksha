import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, hashPassword, mapUserRow, verifyPassword } from './db';
import type { UserProfile } from '../types';

export class AuthServiceError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function normalizeEmail(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function isValidEmail(email: string): boolean {
  if (!email || email.length > 120) return false;
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email);
}

const EPHEMERAL_OTP_TOKEN_KEY =
  (process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');

function hasUsersColumn(db: DatabaseSync, columnName: string): boolean {
  const cols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  return cols.some((col) => col.name === columnName);
}

export function normalizePhoneDigits(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\D/g, '') : '';
}

// Sliding-window rate limiter for auth & recovery endpoints
export class AuthRateLimiter {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(maxAttempts = 10, windowMs = 15 * 60 * 1000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  private prune(key: string, nowMs: number): number[] {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length > 0) {
      this.buckets.set(key, recent);
    } else {
      this.buckets.delete(key);
    }
    return recent;
  }

  check(key: string, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const recent = this.prune(key, nowMs);
    if (recent.length >= this.maxAttempts) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(key: string, nowMs = Date.now()): void {
    const recent = this.prune(key, nowMs);
    recent.push(nowMs);
    this.buckets.set(key, recent);
  }

  clear(key: string): void {
    this.buckets.delete(key);
  }
}

export function createDbSessionToken(
  db: DatabaseSync,
  userId: number,
  ttlMs = 7 * 24 * 60 * 60 * 1000
): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
  ).run(tokenHash, userId, expiresAt, now.toISOString());
  return { token, expiresAt };
}

export function registerDriverAccount(
  db: DatabaseSync,
  input: {
    name: unknown;
    email: unknown;
    password: unknown;
    phone?: unknown;
    preferredLang?: unknown;
    recoveryPin?: unknown;
  }
): { token: string; user: UserProfile } {
  const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
  const cleanEmail = normalizeEmail(input.email);
  const password = typeof input.password === 'string' ? input.password : '';
  const recoveryPinRaw = typeof input.recoveryPin === 'string' ? input.recoveryPin.trim() : '';

  if (cleanName.length < 2 || !isValidEmail(cleanEmail) || password.length < 6) {
    throw new AuthServiceError(
      400,
      'Provide a valid name (2+ chars), email, and password (6+ chars).'
    );
  }

  if (recoveryPinRaw.length > 0 && recoveryPinRaw.length < 6) {
    throw new AuthServiceError(400, 'Recovery PIN must be at least 6 characters.');
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
  if (existing) {
    throw new AuthServiceError(409, 'An account with this email already exists.');
  }

  const lang = input.preferredLang === 'kn' ? 'kn' : 'en';
  const cleanPhone =
    typeof input.phone === 'string' && input.phone.trim()
      ? input.phone.trim().slice(0, 20)
      : null;
  const now = new Date().toISOString();
  const recoveryPinHash = recoveryPinRaw ? hashPassword(recoveryPinRaw) : null;

  const hasEmailVerifiedCol = hasUsersColumn(db, 'email_verified');
  const result = hasEmailVerifiedCol
    ? db
        .prepare(
          `INSERT INTO users (name, email, phone, password_hash, role, preferred_lang, recovery_pin_hash, email_verified, created_at)
           VALUES (?, ?, ?, ?, 'driver', ?, ?, 0, ?)`
        )
        .run(
          cleanName.slice(0, 80),
          cleanEmail,
          cleanPhone,
          hashPassword(password),
          lang,
          recoveryPinHash,
          now
        )
    : db
        .prepare(
          `INSERT INTO users (name, email, phone, password_hash, role, preferred_lang, recovery_pin_hash, created_at)
           VALUES (?, ?, ?, ?, 'driver', ?, ?, ?)`
        )
        .run(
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
  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<
    string,
    unknown
  >;
  return { token, user: mapUserRow(userRow) };
}

export function claimInitialAdminAccount(
  db: DatabaseSync,
  input: {
    name: unknown;
    email: unknown;
    password: unknown;
    recoveryPin?: unknown;
  }
): { token: string; user: UserProfile } {
  const adminCount = db
    .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'")
    .get() as { cnt: number };
  if (adminCount.cnt > 0) {
    throw new AuthServiceError(
      409,
      'An administrator account has already been set up. Please sign in with your Admin Email & Password.'
    );
  }

  const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
  const cleanEmail = normalizeEmail(input.email);
  const password = typeof input.password === 'string' ? input.password : '';
  const recoveryPinRaw = typeof input.recoveryPin === 'string' ? input.recoveryPin.trim() : '';

  if (cleanName.length < 2 || !isValidEmail(cleanEmail) || password.length < 8) {
    throw new AuthServiceError(
      400,
      'Provide admin name (2+ chars), valid email, and strong password (8+ chars).'
    );
  }

  if (recoveryPinRaw.length < 6) {
    throw new AuthServiceError(
      400,
      'Provide a Recovery PIN (6+ chars) so you can reset your Admin password if needed.'
    );
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
  if (existing) {
    throw new AuthServiceError(
      409,
      'This email is already registered as a Driver account. Use a dedicated Admin email.'
    );
  }

  const now = new Date().toISOString();
  const hasEmailVerifiedCol = hasUsersColumn(db, 'email_verified');
  const info = hasEmailVerifiedCol
    ? db
        .prepare(
          `INSERT INTO users (name, email, password_hash, role, preferred_lang, recovery_pin_hash, email_verified, email_verified_at, created_at)
           VALUES (?, ?, ?, 'admin', 'en', ?, 1, ?, ?)`
        )
        .run(
          cleanName.slice(0, 80),
          cleanEmail,
          hashPassword(password),
          hashPassword(recoveryPinRaw),
          now,
          now
        )
    : db
        .prepare(
          `INSERT INTO users (name, email, password_hash, role, preferred_lang, recovery_pin_hash, created_at)
           VALUES (?, ?, ?, 'admin', 'en', ?, ?)`
        )
        .run(
          cleanName.slice(0, 80),
          cleanEmail,
          hashPassword(password),
          hashPassword(recoveryPinRaw),
          now
        );

  const userId = Number(info.lastInsertRowid);
  const { token } = createDbSessionToken(db, userId);
  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<
    string,
    unknown
  >;
  return { token, user: mapUserRow(userRow) };
}

export function createAdminByExistingAdmin(
  db: DatabaseSync,
  actingAdminId: number,
  input: {
    currentAdminPassword: unknown;
    name: unknown;
    email: unknown;
    password: unknown;
    recoveryPin: unknown;
  }
): UserProfile {
  const actingRow = db
    .prepare("SELECT * FROM users WHERE id = ? AND role = 'admin'")
    .get(actingAdminId) as Record<string, unknown> | undefined;
  if (!actingRow) {
    throw new AuthServiceError(403, 'Admin authorization required.');
  }

  const currentAdminPassword =
    typeof input.currentAdminPassword === 'string' ? input.currentAdminPassword : '';
  if (!verifyPassword(currentAdminPassword, String(actingRow.password_hash))) {
    throw new AuthServiceError(401, 'Current admin password is incorrect.');
  }

  const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
  const cleanEmail = normalizeEmail(input.email);
  const password = typeof input.password === 'string' ? input.password : '';
  const recoveryPinRaw = typeof input.recoveryPin === 'string' ? input.recoveryPin.trim() : '';

  if (cleanName.length < 2 || !isValidEmail(cleanEmail) || password.length < 8) {
    throw new AuthServiceError(
      400,
      'Provide admin name (2+ chars), valid email, and password (8+ chars).'
    );
  }
  if (recoveryPinRaw.length < 6) {
    throw new AuthServiceError(400, 'Recovery PIN must be at least 6 characters.');
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
  if (existing) {
    throw new AuthServiceError(409, 'An account with this email already exists.');
  }

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO users (name, email, password_hash, role, preferred_lang, recovery_pin_hash, created_at)
       VALUES (?, ?, ?, 'admin', 'en', ?, ?)`
    )
    .run(
      cleanName.slice(0, 80),
      cleanEmail,
      hashPassword(password),
      hashPassword(recoveryPinRaw),
      now
    );

  const row = db
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(Number(info.lastInsertRowid)) as Record<string, unknown>;
  return mapUserRow(row);
}

export function resetAllAdminAccounts(
  db: DatabaseSync,
  actingAdminId: number,
  currentAdminPassword: unknown
): void {
  const actingRow = db
    .prepare("SELECT * FROM users WHERE id = ? AND role = 'admin'")
    .get(actingAdminId) as Record<string, unknown> | undefined;
  if (!actingRow) {
    throw new AuthServiceError(403, 'Admin authorization required.');
  }
  const pass = typeof currentAdminPassword === 'string' ? currentAdminPassword : '';
  if (!verifyPassword(pass, String(actingRow.password_hash))) {
    throw new AuthServiceError(401, 'Current admin password is incorrect.');
  }

  db.prepare(
    "DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'admin')"
  ).run();
  db.prepare("DELETE FROM users WHERE role = 'admin'").run();
}

export function loginAccount(
  db: DatabaseSync,
  input: {
    email?: unknown;
    password: unknown;
    portal?: unknown;
  }
): { token: string; user: UserProfile } {
  const password = typeof input.password === 'string' ? input.password : '';
  if (!password) {
    throw new AuthServiceError(400, 'Password is required.');
  }

  const portal = input.portal === 'admin' ? 'admin' : 'driver';
  const cleanEmail = normalizeEmail(input.email);

  if (!cleanEmail || !isValidEmail(cleanEmail)) {
    throw new AuthServiceError(400, 'Enter a valid email address and password.');
  }

  const userRow = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(cleanEmail) as Record<string, unknown> | undefined;

  if (!userRow || !verifyPassword(password, String(userRow.password_hash))) {
    throw new AuthServiceError(401, 'Invalid email or password.');
  }

  if (portal === 'admin' && userRow.role !== 'admin') {
    throw new AuthServiceError(
      403,
      'This email belongs to a Driver account. Use Driver Login, or sign in with an Admin account.'
    );
  }

  const user = mapUserRow(userRow);
  const { token } = createDbSessionToken(db, user.id);
  return { token, user };
}

export function updateAccountSecurity(
  db: DatabaseSync,
  userId: number,
  input: {
    currentPassword: unknown;
    name?: unknown;
    email?: unknown;
    newPassword?: unknown;
    recoveryPin?: unknown;
  }
): { token: string; user: UserProfile } {
  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
    | Record<string, unknown>
    | undefined;
  if (!userRow) {
    throw new AuthServiceError(404, 'Account not found.');
  }

  const currentPassword =
    typeof input.currentPassword === 'string' ? input.currentPassword : '';
  if (!currentPassword) {
    throw new AuthServiceError(400, 'Enter your current password to confirm security changes.');
  }

  if (!verifyPassword(currentPassword, String(userRow.password_hash))) {
    throw new AuthServiceError(401, 'Current password is incorrect.');
  }

  const nextName =
    typeof input.name === 'string' && input.name.trim().length > 0
      ? input.name.trim().slice(0, 80)
      : String(userRow.name);
  if (nextName.length < 2) {
    throw new AuthServiceError(400, 'Full name must be at least 2 characters.');
  }

  const requestedEmail = normalizeEmail(input.email);
  const nextEmail = requestedEmail || String(userRow.email);
  if (!isValidEmail(nextEmail)) {
    throw new AuthServiceError(400, 'Provide a valid email address.');
  }
  if (nextEmail !== String(userRow.email)) {
    const duplicate = db
      .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
      .get(nextEmail, userId);
    if (duplicate) {
      throw new AuthServiceError(409, 'Another account is already using that email.');
    }
  }

  const newPassword = typeof input.newPassword === 'string' ? input.newPassword : '';
  const minLen = userRow.role === 'admin' ? 8 : 6;
  if (newPassword.length > 0 && newPassword.length < minLen) {
    throw new AuthServiceError(
      400,
      `New password must be at least ${minLen} characters for ${String(userRow.role)} accounts.`
    );
  }

  const recoveryPinRaw = typeof input.recoveryPin === 'string' ? input.recoveryPin.trim() : '';
  if (recoveryPinRaw.length > 0 && recoveryPinRaw.length < 6) {
    throw new AuthServiceError(400, 'Recovery PIN must be at least 6 characters.');
  }

  const nextPasswordHash =
    newPassword.length > 0 ? hashPassword(newPassword) : String(userRow.password_hash);
  const nextRecoveryHash =
    recoveryPinRaw.length > 0
      ? hashPassword(recoveryPinRaw)
      : (userRow.recovery_pin_hash as string | null) ?? null;

  db.prepare(
    `UPDATE users
     SET name = ?, email = ?, password_hash = ?, recovery_pin_hash = ?
     WHERE id = ?`
  ).run(nextName, nextEmail, nextPasswordHash, nextRecoveryHash, userId);

  // Rotate sessions when password or recovery PIN changes
  if (newPassword.length > 0 || recoveryPinRaw.length > 0) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  const { token } = createDbSessionToken(db, userId);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<
    string,
    unknown
  >;
  return { token, user: mapUserRow(updated) };
}

export function resetPasswordWithRecoveryPin(
  db: DatabaseSync,
  input: {
    email: unknown;
    recoveryPin: unknown;
    newPassword: unknown;
    portal?: unknown;
  }
): { token: string; user: UserProfile } {
  const cleanEmail = normalizeEmail(input.email);
  const recoveryPin = typeof input.recoveryPin === 'string' ? input.recoveryPin.trim() : '';
  const newPassword = typeof input.newPassword === 'string' ? input.newPassword : '';
  const portal = input.portal === 'admin' ? 'admin' : 'driver';

  if (!cleanEmail || !isValidEmail(cleanEmail) || !recoveryPin || !newPassword) {
    throw new AuthServiceError(
      400,
      'Email, recovery PIN, and new password are required.'
    );
  }

  const userRow = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(cleanEmail) as Record<string, unknown> | undefined;

  if (!userRow || !userRow.recovery_pin_hash) {
    throw new AuthServiceError(
      401,
      'Unable to verify email and recovery PIN. Check your details or contact an administrator.'
    );
  }

  if (!verifyPassword(recoveryPin, String(userRow.recovery_pin_hash))) {
    throw new AuthServiceError(
      401,
      'Unable to verify email and recovery PIN. Check your details or contact an administrator.'
    );
  }

  if (portal === 'admin' && userRow.role !== 'admin') {
    throw new AuthServiceError(
      403,
      'This email belongs to a Driver account. Switch to Driver recovery instead.'
    );
  }

  const minLen = userRow.role === 'admin' ? 8 : 6;
  if (newPassword.length < minLen) {
    throw new AuthServiceError(
      400,
      `New password must be at least ${minLen} characters.`
    );
  }

  const userId = Number(userRow.id);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
    hashPassword(newPassword),
    userId
  );
  // Invalidate all older sessions on password reset
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);

  const { token } = createDbSessionToken(db, userId);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<
    string,
    unknown
  >;
  return { token, user: mapUserRow(updated) };
}

export type AuthOtpPurpose =
  | 'register_verify'
  | 'login_verify'
  | 'forgot_password'
  | 'forgot_email';

export function generateNumericOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function hashOtpCode(otp: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.createHash('sha256').update(`${salt}:${otp}`).digest('hex');
  return `${salt}:${digest}`;
}

export function verifyOtpCode(otp: string, storedHash: string): boolean {
  try {
    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp) || !storedHash) return false;
    const parts = storedHash.split(':');
    if (parts.length !== 2) return false;
    const [salt, expectedHex] = parts;
    if (!salt || !expectedHex || expectedHex.length % 2 !== 0) return false;
    const actualBuf = Buffer.from(
      crypto.createHash('sha256').update(`${salt}:${cleanOtp}`).digest('hex'),
      'hex'
    );
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

export function issueAuthOtp(
  db: DatabaseSync,
  input: {
    userId: number | null;
    email: string;
    phone?: string | null;
    purpose: AuthOtpPurpose;
    channel?: 'email' | 'sms' | 'email_and_sms';
    ttlMs?: number;
  }
): { otpId: number; otp: string; expiresAt: string } {
  const cleanEmail = normalizeEmail(input.email);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + (input.ttlMs ?? 10 * 60 * 1000)).toISOString();
  const otp = generateNumericOtp();

  db.prepare(
    `UPDATE auth_otps
     SET consumed_at = ?
     WHERE email = ? AND purpose = ? AND consumed_at IS NULL`
  ).run(nowIso, cleanEmail, input.purpose);

  const info = db
    .prepare(
      `INSERT INTO auth_otps (user_id, email, phone, purpose, otp_hash, channel, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.userId,
      cleanEmail,
      input.phone ?? null,
      input.purpose,
      hashOtpCode(otp),
      input.channel ?? 'email',
      expiresAt,
      nowIso
    );

  return {
    otpId: Number(info.lastInsertRowid),
    otp,
    expiresAt,
  };
}

export function verifyAndConsumeOtp(
  db: DatabaseSync,
  input: {
    email: unknown;
    purpose: AuthOtpPurpose;
    otp: unknown;
    markEmailVerified?: boolean;
  }
): { userId: number | null; email: string } {
  const cleanEmail = normalizeEmail(input.email);
  const cleanOtp = typeof input.otp === 'string' ? input.otp.trim() : '';

  if (!cleanEmail || !isValidEmail(cleanEmail)) {
    throw new AuthServiceError(400, 'Enter a valid email address.');
  }
  if (!/^\d{6}$/.test(cleanOtp)) {
    throw new AuthServiceError(400, 'Enter the 6-digit numeric OTP code.');
  }

  const nowIso = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT * FROM auth_otps
       WHERE email = ? AND purpose = ? AND consumed_at IS NULL
       ORDER BY id DESC LIMIT 1`
    )
    .get(cleanEmail, input.purpose) as Record<string, unknown> | undefined;

  if (!row) {
    throw new AuthServiceError(
      401,
      'No active OTP found for this email. Request a new OTP code.'
    );
  }

  if (String(row.expires_at) <= nowIso) {
    db.prepare('UPDATE auth_otps SET consumed_at = ? WHERE id = ?').run(nowIso, Number(row.id));
    throw new AuthServiceError(401, 'This OTP has expired. Request a fresh OTP code.');
  }

  const attempts = Number(row.attempts) || 0;
  const maxAttempts = Number(row.max_attempts) || 5;
  if (attempts >= maxAttempts) {
    db.prepare('UPDATE auth_otps SET consumed_at = ? WHERE id = ?').run(nowIso, Number(row.id));
    throw new AuthServiceError(
      401,
      'Too many incorrect OTP attempts. Request a new OTP code.'
    );
  }

  if (!verifyOtpCode(cleanOtp, String(row.otp_hash))) {
    const nextAttempts = attempts + 1;
    db.prepare('UPDATE auth_otps SET attempts = ? WHERE id = ?').run(
      nextAttempts,
      Number(row.id)
    );
    if (nextAttempts >= maxAttempts) {
      db.prepare('UPDATE auth_otps SET consumed_at = ? WHERE id = ?').run(
        nowIso,
        Number(row.id)
      );
      throw new AuthServiceError(
        401,
        'Too many incorrect OTP attempts. Request a new OTP code.'
      );
    }
    throw new AuthServiceError(401, 'Invalid 6-digit OTP code. Please check and try again.');
  }

  db.prepare('UPDATE auth_otps SET consumed_at = ? WHERE id = ?').run(nowIso, Number(row.id));

  const userId = row.user_id !== null && row.user_id !== undefined ? Number(row.user_id) : null;
  if (input.markEmailVerified && userId !== null && hasUsersColumn(db, 'email_verified')) {
    db.prepare(
      'UPDATE users SET email_verified = 1, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?'
    ).run(nowIso, userId);
  }

  return { userId, email: cleanEmail };
}

export function verifyEmailWithOtpAndLogin(
  db: DatabaseSync,
  input: {
    email: unknown;
    otp: unknown;
    purpose?: AuthOtpPurpose;
    portal?: unknown;
  }
): { token: string; user: UserProfile } {
  const cleanEmail = normalizeEmail(input.email);
  const portal = input.portal === 'admin' ? 'admin' : 'driver';
  const purpose: AuthOtpPurpose =
    input.purpose === 'register_verify' ? 'register_verify' : 'login_verify';

  const userRow = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(cleanEmail) as Record<string, unknown> | undefined;
  if (!userRow) {
    throw new AuthServiceError(404, 'No account found with this email address.');
  }
  if (portal === 'admin' && userRow.role !== 'admin') {
    throw new AuthServiceError(
      403,
      'This email belongs to a Driver account. Use Driver Login instead.'
    );
  }

  verifyAndConsumeOtp(db, {
    email: cleanEmail,
    purpose,
    otp: input.otp,
    markEmailVerified: true,
  });

  const userId = Number(userRow.id);
  const { token } = createDbSessionToken(db, userId);
  const updatedRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<
    string,
    unknown
  >;
  return { token, user: mapUserRow(updatedRow) };
}

export function resetPasswordWithOtp(
  db: DatabaseSync,
  input: {
    email: unknown;
    otp: unknown;
    newPassword: unknown;
    portal?: unknown;
  }
): { token: string; user: UserProfile } {
  const cleanEmail = normalizeEmail(input.email);
  const newPassword = typeof input.newPassword === 'string' ? input.newPassword : '';
  const portal = input.portal === 'admin' ? 'admin' : 'driver';

  if (!cleanEmail || !isValidEmail(cleanEmail) || !newPassword) {
    throw new AuthServiceError(400, 'Email, OTP, and new password are required.');
  }

  const userRow = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(cleanEmail) as Record<string, unknown> | undefined;
  if (!userRow) {
    throw new AuthServiceError(404, 'No account found with this email address.');
  }
  if (portal === 'admin' && userRow.role !== 'admin') {
    throw new AuthServiceError(
      403,
      'This email belongs to a Driver account. Switch to Driver recovery instead.'
    );
  }

  const minLen = userRow.role === 'admin' ? 8 : 6;
  if (newPassword.length < minLen) {
    throw new AuthServiceError(400, `New password must be at least ${minLen} characters.`);
  }

  verifyAndConsumeOtp(db, {
    email: cleanEmail,
    purpose: 'forgot_password',
    otp: input.otp,
    markEmailVerified: true,
  });

  const userId = Number(userRow.id);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
    hashPassword(newPassword),
    userId
  );
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);

  const { token } = createDbSessionToken(db, userId);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<
    string,
    unknown
  >;
  return { token, user: mapUserRow(updated) };
}

export function createForgotEmailLookupToken(payload: {
  userId: number;
  email: string;
  otpId: number;
  expMs?: number;
}): string {
  const exp = payload.expMs ?? Date.now() + 10 * 60 * 1000;
  const data = Buffer.from(
    JSON.stringify({
      userId: payload.userId,
      email: payload.email,
      otpId: payload.otpId,
      exp,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', EPHEMERAL_OTP_TOKEN_KEY)
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

export function verifyForgotEmailLookupToken(token: unknown): {
  userId: number;
  email: string;
  otpId: number;
} {
  if (typeof token !== 'string' || !token.includes('.')) {
    throw new AuthServiceError(400, 'Invalid or expired email recovery session.');
  }
  const [data, sig] = token.split('.');
  if (!data || !sig) {
    throw new AuthServiceError(400, 'Invalid or expired email recovery session.');
  }
  const expectedSig = crypto
    .createHmac('sha256', EPHEMERAL_OTP_TOKEN_KEY)
    .update(data)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw new AuthServiceError(401, 'Invalid email recovery session.');
  }

  let parsed: { userId?: number; email?: string; otpId?: number; exp?: number };
  try {
    parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    throw new AuthServiceError(400, 'Invalid email recovery session.');
  }

  if (
    !parsed ||
    typeof parsed.userId !== 'number' ||
    typeof parsed.email !== 'string' ||
    typeof parsed.otpId !== 'number' ||
    typeof parsed.exp !== 'number' ||
    parsed.exp <= Date.now()
  ) {
    throw new AuthServiceError(401, 'Email recovery session expired. Please look up again.');
  }

  return {
    userId: parsed.userId,
    email: parsed.email,
    otpId: parsed.otpId,
  };
}

export function lookupAccountForForgotEmail(
  db: DatabaseSync,
  input: {
    method: 'phone' | 'name_pin';
    phone?: unknown;
    name?: unknown;
    recoveryPin?: unknown;
    portal?: unknown;
  }
): UserProfile {
  const portal = input.portal === 'admin' ? 'admin' : 'driver';

  if (input.method === 'phone') {
    const queryDigits = normalizePhoneDigits(input.phone);
    if (queryDigits.length < 8) {
      throw new AuthServiceError(400, 'Enter at least 8 digits of your registered phone number.');
    }
    const queryLast10 = queryDigits.length >= 10 ? queryDigits.slice(-10) : queryDigits;

    const rows = db
      .prepare('SELECT * FROM users WHERE role = ? AND phone IS NOT NULL')
      .all(portal) as Record<string, unknown>[];

    const matched = rows.find((row) => {
      const rowDigits = normalizePhoneDigits(row.phone);
      if (!rowDigits) return false;
      if (rowDigits === queryDigits) return true;
      return rowDigits.length >= 10 && queryLast10.length === 10 && rowDigits.slice(-10) === queryLast10;
    });

    if (!matched) {
      throw new AuthServiceError(
        404,
        'No account found matching that phone number for this portal.'
      );
    }
    return mapUserRow(matched);
  }

  const cleanName = typeof input.name === 'string' ? input.name.trim().toLowerCase() : '';
  const pin = typeof input.recoveryPin === 'string' ? input.recoveryPin.trim() : '';
  if (cleanName.length < 2 || pin.length < 6) {
    throw new AuthServiceError(
      400,
      'Enter your registered Full Name and 6+ character Recovery PIN.'
    );
  }

  const rows = db
    .prepare('SELECT * FROM users WHERE role = ? AND LOWER(TRIM(name)) = ?')
    .all(portal, cleanName) as Record<string, unknown>[];

  const matched = rows.find(
    (row) => row.recovery_pin_hash && verifyPassword(pin, String(row.recovery_pin_hash))
  );
  if (!matched) {
    throw new AuthServiceError(
      401,
      'No matching account verified with that name and Recovery PIN.'
    );
  }
  return mapUserRow(matched);
}

export function getDefaultDb(): DatabaseSync {
  return getDb();
}
