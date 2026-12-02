import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { attachLiveAssistantWebSocket } from './src/server/liveAssistant';
import {
  attachOptionalUser,
  clearSessionCookie,
  deleteSessionToken,
  extractTokenFromRequest,
  hasClaimedAdminAccount,
  requireAdmin,
  requireAuth,
  setSessionCookie,
  type AuthenticatedRequest,
} from './src/server/auth';
import {
  AuthRateLimiter,
  AuthServiceError,
  claimInitialAdminAccount,
  createAdminByExistingAdmin,
  createForgotEmailLookupToken,
  isValidEmail,
  issueAuthOtp,
  loginAccount,
  lookupAccountForForgotEmail,
  normalizeEmail,
  registerDriverAccount,
  resetAllAdminAccounts,
  resetPasswordWithOtp,
  resetPasswordWithRecoveryPin,
  updateAccountSecurity,
  verifyAndConsumeOtp,
  verifyEmailWithOtpAndLogin,
  verifyForgotEmailLookupToken,
} from './src/server/authService';
import {
  getAdminStatistics,
  getDb,
  getUserSyncRecord,
  mapHazardRow,
  mapNotificationRow,
  mapReportRow,
  mapTripRow,
  mapUserRow,
  recordLocalAuthEvent,
} from './src/server/db';
import {
  syncAuthEventToSupabase,
  syncDriverAccountToSupabase,
  syncSupabaseAuthRegistration,
  syncTripPlanToSupabase,
} from './src/server/supabase';
import {
  dispatchAuthOtpAndMessage,
  hasExternalMailerConfigured,
  maskEmail,
  maskPhone,
} from './src/server/messaging';
import { dispatchSafetyNotification } from './src/server/notifications';
import { findNearbyFuelStations, geocodeLocation, planSmartRoutes } from './src/server/routing';
import {
  AssistantConfigError,
  AssistantUpstreamError,
  solveRouteProblemWithAi,
  synthesizeAssistantSpeech,
  transcribeDriverAudio,
} from './src/server/assistant';
import type { AssistantHistoryTurn, AssistantLiveContext } from './src/services/assistantSchema';
import { detectUpcomingRouteHazards, matchHazardsAlongRoute } from './src/services/geo';
import { buildDeterministicHazardAlert } from './src/services/voiceCommands';
import { ensureTrainedModel, predictAccidentRisk } from './src/ml/predictor';
import type { HazardCategory, PredictionInputs, RiskLevel } from './src/types';

const VALID_CATEGORIES = new Set<HazardCategory>([
  'accident_blackspot',
  'sharp_curve',
  'hairpin_bend',
  'steep_hill',
  'dangerous_intersection',
  'blind_crossing',
  'road_construction',
  'landslide_prone',
  'fog_prone',
  'pothole',
  'narrow_bridge',
  'railway_crossing',
  'waterlogging',
  'animal_crossing',
  'school_zone',
]);

const VALID_RISK_LEVELS = new Set<RiskLevel>(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

function isValidCoord(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function isValidDataImageUrl(val: unknown): boolean {
  if (val === null || val === undefined || val === '') return true;
  if (typeof val !== 'string') return false;
  if (val.length > 2_800_000) return false; // ~2 MB image limit
  return /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(val);
}

export async function createAppServer() {
  // Initialize DB & ML model upfront
  const db = getDb();
  ensureTrainedModel();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));
  app.use(attachOptionalUser);

  // Health
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'margsuraksha' });
  });

  // Public Google Maps JS browser key configuration (for client-side Maps JS SDK)
  app.get('/api/config/maps', (_req, res) => {
    const mapsApiKey = (
      process.env.VITE_GOOGLE_MAPS_API_KEY ||
      process.env.GOOGLE_MAPS_API_KEY ||
      ''
    ).trim();
    res.json({ mapsApiKey });
  });

  const loginRateLimiter = new AuthRateLimiter(12, 15 * 60 * 1000);
  const recoveryRateLimiter = new AuthRateLimiter(8, 15 * 60 * 1000);
  const otpRateLimiter = new AuthRateLimiter(8, 10 * 60 * 1000);

  function getAuthRateKey(req: express.Request, scope: string, email?: unknown): string {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const cleanEmail = normalizeEmail(email);
    return `${scope}:${ip}:${cleanEmail || 'anon'}`;
  }

  function syncUserAndEvent(
    userId: number,
    eventType: 'register' | 'login' | 'logout',
    portal: 'driver' | 'admin'
  ) {
    const syncRecord = getUserSyncRecord(db, userId);
    if (!syncRecord) return;
    const eventAt = recordLocalAuthEvent(db, {
      userId: syncRecord.localUserId,
      driverName: syncRecord.driverName,
      email: syncRecord.email,
      role: syncRecord.role,
      eventType,
      portal,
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
      eventAt,
    });
  }

  // Auth status & admin bootstrap state
  app.get('/api/auth/me', (req: AuthenticatedRequest, res) => {
    res.json({
      user: req.user ?? null,
      adminBootstrap: {
        hasClaimedAdmin: hasClaimedAdminAccount(),
      },
    });
  });

  app.post('/api/auth/register', async (req, res) => {
    try {
      const { token, user } = registerDriverAccount(db, req.body ?? {});
      syncUserAndEvent(user.id, 'register', 'driver');
      if (typeof req.body?.password === 'string') {
        void syncSupabaseAuthRegistration({
          name: user.name,
          email: user.email,
          password: req.body.password,
        });
      }

      const issued = issueAuthOtp(db, {
        userId: user.id,
        email: user.email,
        phone: user.phone,
        purpose: 'register_verify',
        channel: user.phone ? 'email_and_sms' : 'email',
      });

      const dispatched = await dispatchAuthOtpAndMessage({
        userId: user.id,
        purpose: 'register_verify',
        name: user.name,
        email: user.email,
        phone: user.phone,
        otp: issued.otp,
        preferredLang: user.preferredLang,
        role: 'driver',
      });

      const thankYouMessage = `Thank you for registering with MargSuraksha, ${user.name}! We sent a welcome confirmation and 6-digit verification OTP to ${user.email}${
        user.phone ? ` and ${maskPhone(user.phone)}` : ''
      }.`;

      if (dispatched.deliveryMode === 'unconfigured_mailer') {
        // In production when no SMTP/Webhook/Twilio secrets are set yet, keep registration usable
        setSessionCookie(req, res, token);
        res.status(201).json({
          token,
          user,
          requiresEmailVerification: false,
          thankYouMessage,
          delivery: dispatched.deliveryMode,
          messagePreview: dispatched.messagePreview,
        });
        return;
      }

      // Hold session until email OTP is verified
      deleteSessionToken(token);
      res.status(201).json({
        requiresEmailVerification: true,
        purpose: 'register_verify',
        email: user.email,
        name: user.name,
        thankYouMessage,
        delivery: dispatched.deliveryMode,
        messagePreview: dispatched.messagePreview,
      });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to complete registration.' });
    }
  });

  app.post('/api/auth/otp/send', async (req, res) => {
    const body = req.body ?? {};
    const cleanEmail = normalizeEmail(body.email);
    const portal = body.portal === 'admin' ? 'admin' : 'driver';
    const rawPurpose = body.purpose;
    const purpose =
      rawPurpose === 'register_verify' ||
      rawPurpose === 'login_verify' ||
      rawPurpose === 'forgot_password'
        ? rawPurpose
        : 'login_verify';

    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      res.status(400).json({ error: 'Enter a valid email address to send an OTP.' });
      return;
    }

    const rateKey = getAuthRateKey(req, `otp-send:${purpose}`, cleanEmail);
    const rateStatus = otpRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many OTP requests. Please wait ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s).`,
      });
      return;
    }
    otpRateLimiter.recordFailure(rateKey);

    const userRow = db
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(cleanEmail) as Record<string, unknown> | undefined;

    if (!userRow) {
      res.status(404).json({
        error: 'No account found with that email address. Check the spelling or use Forgot email.',
      });
      return;
    }

    if (portal === 'admin' && userRow.role !== 'admin') {
      res.status(403).json({
        error: 'This email belongs to a Driver account. Use Driver Login instead.',
      });
      return;
    }

    const user = mapUserRow(userRow);
    const issued = issueAuthOtp(db, {
      userId: user.id,
      email: user.email,
      phone: user.phone,
      purpose,
      channel: user.phone ? 'email_and_sms' : 'email',
    });

    const dispatched = await dispatchAuthOtpAndMessage({
      userId: user.id,
      purpose,
      name: user.name,
      email: user.email,
      phone: user.phone,
      otp: issued.otp,
      preferredLang: user.preferredLang,
      role: user.role,
    });

    res.json({
      sent: true,
      purpose,
      email: user.email,
      maskedEmail: maskEmail(user.email),
      maskedPhone: maskPhone(user.phone),
      delivery: dispatched.deliveryMode,
      messagePreview: dispatched.messagePreview,
    });
  });

  app.post('/api/auth/verify-email', (req, res) => {
    const body = req.body ?? {};
    const rateKey = getAuthRateKey(req, 'verify-email', body.email);
    const rateStatus = recoveryRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many verification attempts. Please wait ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s).`,
      });
      return;
    }

    try {
      const { token, user } = verifyEmailWithOtpAndLogin(db, body);
      recoveryRateLimiter.clear(rateKey);
      loginRateLimiter.clear(getAuthRateKey(req, 'login-driver', user.email));
      loginRateLimiter.clear(getAuthRateKey(req, 'login-admin', user.email));
      setSessionCookie(req, res, token);
      syncUserAndEvent(user.id, 'login', body.portal === 'admin' ? 'admin' : 'driver');
      res.json({
        token,
        user,
        verified: true,
        message: `Email verified! Welcome to MargSuraksha, ${user.name}.`,
      });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        if (err.status === 401 || err.status === 403) {
          recoveryRateLimiter.recordFailure(rateKey);
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to verify email OTP.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const body = req.body ?? {};
    const portalScope = body.portal === 'admin' ? 'login-admin' : 'login-driver';
    const rateKey = getAuthRateKey(req, portalScope, body.email);
    const rateStatus = loginRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many failed sign-in attempts. Please wait ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s) or reset your password.`,
      });
      return;
    }

    try {
      const { token, user } = loginAccount(db, body);
      loginRateLimiter.clear(rateKey);

      const mailerReady =
        hasExternalMailerConfigured() || process.env.NODE_ENV !== 'production';
      const needsEmailOtp =
        (body.requireEmailOtp === true && mailerReady) ||
        (!user.emailVerified && mailerReady);

      if (needsEmailOtp) {
        deleteSessionToken(token);
        const issued = issueAuthOtp(db, {
          userId: user.id,
          email: user.email,
          phone: user.phone,
          purpose: 'login_verify',
          channel: user.phone ? 'email_and_sms' : 'email',
        });

        const dispatched = await dispatchAuthOtpAndMessage({
          userId: user.id,
          purpose: 'login_verify',
          name: user.name,
          email: user.email,
          phone: user.phone,
          otp: issued.otp,
          preferredLang: user.preferredLang,
          role: user.role,
        });

        res.json({
          requiresEmailVerification: true,
          purpose: 'login_verify',
          email: user.email,
          name: user.name,
          message: user.emailVerified
            ? `2-step verification OTP sent to ${user.email}${
                user.phone ? ` and ${maskPhone(user.phone)}` : ''
              }.`
            : `Your email (${user.email}) is not verified yet. Enter the 6-digit OTP we just sent to verify and sign in.`,
          delivery: dispatched.deliveryMode,
          messagePreview: dispatched.messagePreview,
        });
        return;
      }

      setSessionCookie(req, res, token);
      syncUserAndEvent(user.id, 'login', body.portal === 'admin' ? 'admin' : 'driver');
      res.json({ token, user });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        if (err.status === 401 || err.status === 403) {
          loginRateLimiter.recordFailure(rateKey);
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to sign in.' });
    }
  });

  app.post('/api/auth/claim-admin', async (req, res) => {
    try {
      const { token, user } = claimInitialAdminAccount(db, req.body ?? {});
      setSessionCookie(req, res, token);
      syncUserAndEvent(user.id, 'register', 'admin');
      const issued = issueAuthOtp(db, {
        userId: user.id,
        email: user.email,
        purpose: 'register_verify',
        channel: 'email',
      });
      void dispatchAuthOtpAndMessage({
        userId: user.id,
        purpose: 'register_verify',
        name: user.name,
        email: user.email,
        otp: issued.otp,
        preferredLang: 'en',
        role: 'admin',
      });
      res.status(201).json({
        token,
        user,
        thankYouMessage: `Thank you for setting up the MargSuraksha Admin Portal, ${user.name}!`,
      });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to create administrator account.' });
    }
  });

  app.post('/api/auth/change-password', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const { token, user } = updateAccountSecurity(db, req.user!.id, req.body ?? {});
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
      res.status(500).json({ error: 'Unable to update account security settings.' });
    }
  });

  app.post('/api/auth/reset-password', (req, res) => {
    const body = req.body ?? {};
    const rateKey = getAuthRateKey(req, 'reset-password', body.email);
    const rateStatus = recoveryRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many recovery attempts. Try again in ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s).`,
      });
      return;
    }

    try {
      const useOtp = typeof body.otp === 'string' && body.otp.trim().length > 0;
      const { token, user } = useOtp
        ? resetPasswordWithOtp(db, body)
        : resetPasswordWithRecoveryPin(db, body);
      recoveryRateLimiter.clear(rateKey);
      loginRateLimiter.clear(getAuthRateKey(req, 'login-driver', body.email));
      loginRateLimiter.clear(getAuthRateKey(req, 'login-admin', body.email));
      setSessionCookie(req, res, token);
      syncUserAndEvent(user.id, 'login', body.portal === 'admin' ? 'admin' : 'driver');
      res.json({ token, user });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        if (err.status === 401 || err.status === 403 || err.status === 404) {
          recoveryRateLimiter.recordFailure(rateKey);
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to reset password.' });
    }
  });

  app.post('/api/auth/forgot-email/lookup', async (req, res) => {
    const body = req.body ?? {};
    const method = body.method === 'name_pin' ? 'name_pin' : 'phone';
    const rateKey = getAuthRateKey(req, `forgot-email:${method}`, body.phone || body.name);
    const rateStatus = recoveryRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many email lookup attempts. Try again in ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s).`,
      });
      return;
    }

    try {
      const user = lookupAccountForForgotEmail(db, {
        method,
        phone: body.phone,
        name: body.name,
        recoveryPin: body.recoveryPin,
        portal: body.portal,
      });

      const issued = issueAuthOtp(db, {
        userId: user.id,
        email: user.email,
        phone: user.phone,
        purpose: 'forgot_email',
        channel: user.phone ? 'email_and_sms' : 'email',
      });

      const dispatched = await dispatchAuthOtpAndMessage({
        userId: user.id,
        purpose: 'forgot_email',
        name: user.name,
        email: user.email,
        phone: user.phone,
        otp: issued.otp,
        preferredLang: user.preferredLang,
        role: user.role,
      });

      const lookupToken = createForgotEmailLookupToken({
        userId: user.id,
        email: user.email,
        otpId: issued.otpId,
      });

      res.json({
        otpRequired: true,
        lookupToken,
        maskedEmail: maskEmail(user.email),
        maskedPhone: maskPhone(user.phone),
        delivery: dispatched.deliveryMode,
        messagePreview: dispatched.messagePreview,
      });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        if (err.status === 401 || err.status === 404) {
          recoveryRateLimiter.recordFailure(rateKey);
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to look up registered email.' });
    }
  });

  app.post('/api/auth/forgot-email/verify', (req, res) => {
    const body = req.body ?? {};
    const rateKey = getAuthRateKey(req, 'forgot-email-verify', 'lookup');
    const rateStatus = recoveryRateLimiter.check(rateKey);
    if (!rateStatus.allowed) {
      res.status(429).json({
        error: `Too many OTP attempts. Try again in ${Math.ceil(
          rateStatus.retryAfterSec / 60
        )} minute(s).`,
      });
      return;
    }

    try {
      const tokenData = verifyForgotEmailLookupToken(body.lookupToken);
      verifyAndConsumeOtp(db, {
        email: tokenData.email,
        purpose: 'forgot_email',
        otp: body.otp,
        markEmailVerified: true,
      });
      recoveryRateLimiter.clear(rateKey);

      const syncRecord = getUserSyncRecord(db, tokenData.userId);
      if (syncRecord) {
        void syncDriverAccountToSupabase(syncRecord);
      }

      res.json({
        verified: true,
        email: tokenData.email,
        message: 'Email ownership confirmed. You can now sign in with your registered email.',
      });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        if (err.status === 401) {
          recoveryRateLimiter.recordFailure(rateKey);
        }
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to verify email recovery OTP.' });
    }
  });

  app.post('/api/auth/logout', (req: AuthenticatedRequest, res) => {
    if (req.user) {
      syncUserAndEvent(req.user.id, 'logout', req.user.role);
    }
    const { token } = extractTokenFromRequest(req);
    if (token) deleteSessionToken(token);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.patch('/api/auth/preferences', requireAuth, (req: AuthenticatedRequest, res) => {
    const { preferredLang, notifyBrowser, notifySms, notifyEmail, saveGpsHistory, phone } =
      req.body ?? {};
    const user = req.user!;

    const nextLang = preferredLang === 'kn' ? 'kn' : preferredLang === 'en' ? 'en' : user.preferredLang;
    const nextBrowser = typeof notifyBrowser === 'boolean' ? (notifyBrowser ? 1 : 0) : user.notifyBrowser ? 1 : 0;
    const nextSms = typeof notifySms === 'boolean' ? (notifySms ? 1 : 0) : user.notifySms ? 1 : 0;
    const nextEmail = typeof notifyEmail === 'boolean' ? (notifyEmail ? 1 : 0) : user.notifyEmail ? 1 : 0;
    const nextGps = typeof saveGpsHistory === 'boolean' ? (saveGpsHistory ? 1 : 0) : user.saveGpsHistory ? 1 : 0;
    const nextPhone =
      typeof phone === 'string' ? (phone.trim() ? phone.trim().slice(0, 20) : null) : user.phone;

    db.prepare(
      `UPDATE users
       SET preferred_lang = ?, notify_browser = ?, notify_sms = ?, notify_email = ?,
           save_gps_history = ?, phone = ?
       WHERE id = ?`
    ).run(nextLang, nextBrowser, nextSms, nextEmail, nextGps, nextPhone, user.id);

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as Record<
      string,
      unknown
    >;
    res.json({ user: mapUserRow(updated) });
  });

  // Public verified + candidate hazards for map display
  app.get('/api/hazards', (req, res) => {
    const includeInactive = req.query.includeInactive === 'true';
    const nowIso = new Date().toISOString();

    const rows = db
      .prepare(
        includeInactive
          ? 'SELECT * FROM hazards ORDER BY updated_at DESC'
          : `SELECT * FROM hazards
             WHERE active = 1
               AND (expiry_date IS NULL OR expiry_date > ?)
             ORDER BY updated_at DESC`
      )
      .all(...(includeInactive ? [] : [nowIso])) as Record<string, unknown>[];

    res.json({ hazards: rows.map(mapHazardRow) });
  });

  // Geocode search
  app.post('/api/navigation/geocode', async (req, res) => {
    const { query } = req.body ?? {};
    if (typeof query !== 'string' || query.trim().length < 2) {
      res.status(400).json({ error: 'Search query must be at least 2 characters.' });
      return;
    }

    const result = await geocodeLocation(query);
    if (!result) {
      res.status(404).json({
        error: `Could not locate "${query.trim()}". Try a Karnataka/Indian city or enter coordinates.`,
      });
      return;
    }
    res.json({ location: result });
  });

  // Smart trip route planning & 3-option comparison
  app.post('/api/navigation/plan', async (req: AuthenticatedRequest, res) => {
    const { originQuery, destinationQuery, originCoords, destinationCoords, weatherCondition } =
      req.body ?? {};

    let originLoc = null;
    if (originCoords && isValidCoord(originCoords.lat, originCoords.lng)) {
      originLoc = {
        name: originCoords.name || 'Current GPS Position',
        latitude: Number(originCoords.lat),
        longitude: Number(originCoords.lng),
        source: 'gps',
      };
    } else if (typeof originQuery === 'string' && originQuery.trim()) {
      originLoc = await geocodeLocation(originQuery);
    }

    let destLoc = null;
    if (destinationCoords && isValidCoord(destinationCoords.lat, destinationCoords.lng)) {
      destLoc = {
        name: destinationCoords.name || 'Selected Destination',
        latitude: Number(destinationCoords.lat),
        longitude: Number(destinationCoords.lng),
        source: 'map_pin',
      };
    } else if (typeof destinationQuery === 'string' && destinationQuery.trim()) {
      destLoc = await geocodeLocation(destinationQuery);
    }

    if (!originLoc || !destLoc) {
      res.status(400).json({
        error: 'Unable to resolve origin or destination coordinates. Check location names and try again.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const hazardRows = db
      .prepare(
        `SELECT * FROM hazards
         WHERE active = 1 AND verification_status = 'verified'
           AND (expiry_date IS NULL OR expiry_date > ?)`
      )
      .all(nowIso) as Record<string, unknown>[];

    const hazards = hazardRows.map(mapHazardRow);
    const validWeather =
      weatherCondition === 'Rain' || weatherCondition === 'Fog' || weatherCondition === 'Storm'
        ? weatherCondition
        : 'Clear';

    const routes = await planSmartRoutes({
      origin: [originLoc.latitude, originLoc.longitude],
      destination: [destLoc.latitude, destLoc.longitude],
      hazards,
      weatherCondition: validWeather,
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
        status: 'planned',
        plannedAt: nowIso,
      });
    }

    res.json({
      origin: originLoc,
      destination: destLoc,
      routes,
    });
  });

  // Fuel / petrol station finder
  app.post('/api/navigation/fuel-stations', async (req, res) => {
    const { latitude, longitude } = req.body ?? {};
    if (!isValidCoord(latitude, longitude)) {
      res.status(400).json({ error: 'Valid latitude and longitude are required.' });
      return;
    }
    const stations = await findNearbyFuelStations(Number(latitude), Number(longitude));
    res.json({ stations });
  });

  // Conversational AI Route Safety Assistant (Natural-language reasoning + route action solver)
  app.post('/api/assistant/chat', async (req, res) => {
    const { message, history, context } = req.body ?? {};
    if (typeof message !== 'string' || message.trim().length < 2 || message.trim().length > 1000) {
      res.status(400).json({ error: 'Provide a message between 2 and 1000 characters.' });
      return;
    }

    const safeHistory: AssistantHistoryTurn[] = Array.isArray(history)
      ? history
          .filter(
            (item): item is AssistantHistoryTurn =>
              Boolean(item) &&
              (item.role === 'user' || item.role === 'assistant') &&
              typeof item.text === 'string' &&
              item.text.trim().length > 0
          )
          .slice(-8)
          .map((item) => ({ role: item.role, text: item.text.trim().slice(0, 600) }))
      : [];

    const rawCtx = context && typeof context === 'object' ? (context as Partial<AssistantLiveContext>) : {};
    const safeContext: AssistantLiveContext = {
      lang: rawCtx.lang === 'kn' ? 'kn' : 'en',
      originName: typeof rawCtx.originName === 'string' ? rawCtx.originName.slice(0, 120) : '',
      destinationName:
        typeof rawCtx.destinationName === 'string' ? rawCtx.destinationName.slice(0, 120) : '',
      weatherCondition:
        rawCtx.weatherCondition === 'Rain' ||
        rawCtx.weatherCondition === 'Fog' ||
        rawCtx.weatherCondition === 'Storm'
          ? rawCtx.weatherCondition
          : 'Clear',
      navigating: Boolean(rawCtx.navigating),
      vehiclePos:
        rawCtx.vehiclePos && isValidCoord(rawCtx.vehiclePos.lat, rawCtx.vehiclePos.lng)
          ? {
              lat: Number(rawCtx.vehiclePos.lat),
              lng: Number(rawCtx.vehiclePos.lng),
              speedKmh: Math.max(0, Math.min(220, Number(rawCtx.vehiclePos.speedKmh) || 0)),
            }
          : null,
      selectedRouteId:
        typeof rawCtx.selectedRouteId === 'string' ? rawCtx.selectedRouteId.slice(0, 80) : null,
      routes: Array.isArray(rawCtx.routes) ? rawCtx.routes.slice(0, 5) : [],
      upcomingTerrainAlerts: Array.isArray(rawCtx.upcomingTerrainAlerts)
        ? rawCtx.upcomingTerrainAlerts.slice(0, 10)
        : [],
      nextDirections: Array.isArray(rawCtx.nextDirections)
        ? rawCtx.nextDirections
            .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
            .slice(0, 6)
        : [],
      activeAlert:
        rawCtx.activeAlert && typeof rawCtx.activeAlert === 'object' ? rawCtx.activeAlert : null,
    };

    try {
      const reply = await solveRouteProblemWithAi({
        message: message.trim(),
        context: safeContext,
        history: safeHistory,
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
      res.status(500).json({ error: 'Unexpected error generating route assistant response.' });
    }
  });

  // Natural Human-Like Voice Synthesis (Gemini 3.8 TTS)
  app.post('/api/assistant/tts', async (req, res) => {
    const { text, lang, urgent } = req.body ?? {};
    if (typeof text !== 'string' || text.trim().length === 0 || text.trim().length > 800) {
      res.status(400).json({ error: 'Provide text between 1 and 800 characters for voice generation.' });
      return;
    }
    const targetLang = lang === 'kn' ? 'kn' : 'en';

    try {
      const audio = await synthesizeAssistantSpeech({
        text: text.trim(),
        lang: targetLang,
        urgent: Boolean(urgent),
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
      res.status(500).json({ error: 'Unexpected error generating assistant speech.' });
    }
  });

  // Spoken Audio Transcription (Gemini 3.5 Transcribe)
  app.post('/api/assistant/transcribe', async (req, res) => {
    const { audioBase64, mimeType, lang } = req.body ?? {};
    const ALLOWED_AUDIO_MIMES = new Set([
      'audio/webm',
      'audio/wav',
      'audio/mp3',
      'audio/mpeg',
      'audio/ogg',
      'audio/mp4',
      'audio/aac',
    ]);
    const cleanMime = typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : '';
    if (
      typeof audioBase64 !== 'string' ||
      audioBase64.length < 20 ||
      audioBase64.length > 3_500_000 ||
      !ALLOWED_AUDIO_MIMES.has(cleanMime)
    ) {
      res.status(400).json({ error: 'Provide valid recorded audio (webm, wav, mp3, ogg, mp4) under 2.5 MB.' });
      return;
    }

    try {
      const result = await transcribeDriverAudio({
        audioBase64,
        mimeType: cleanMime,
        preferredLang: lang === 'kn' ? 'kn' : 'en',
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
      res.status(500).json({ error: 'Unexpected error transcribing driver audio.' });
    }
  });

  // Trip start & completion
  app.post('/api/trips/start', requireAuth, (req: AuthenticatedRequest, res) => {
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
      hazardCount,
    } = req.body ?? {};

    if (
      typeof originName !== 'string' ||
      typeof destinationName !== 'string' ||
      !isValidCoord(originLat, originLng) ||
      !isValidCoord(destinationLat, destinationLng)
    ) {
      res.status(400).json({ error: 'Invalid trip origin or destination.' });
      return;
    }

    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO trips (
          user_id, origin_name, origin_lat, origin_lng,
          destination_name, destination_lat, destination_lng,
          route_label, distance_km, duration_min, risk_score, hazard_count, status, started_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
      )
      .run(
        req.user!.id,
        originName.slice(0, 120),
        Number(originLat),
        Number(originLng),
        destinationName.slice(0, 120),
        Number(destinationLat),
        Number(destinationLng),
        String(routeLabel || 'Selected Route').slice(0, 80),
        Number(distanceKm) || 0,
        Number(durationMin) || 0,
        Math.max(0, Math.min(100, Math.round(Number(riskScore) || 0))),
        Math.max(0, Math.round(Number(hazardCount) || 0)),
        now
      );

    const row = db.prepare('SELECT * FROM trips WHERE id = ?').get(Number(info.lastInsertRowid)) as Record<
      string,
      unknown
    >;
    const trip = mapTripRow(row);
    void syncTripPlanToSupabase({
      localTripId: trip.id,
      localUserId: req.user!.id,
      driverName: req.user!.name,
      driverEmail: req.user!.email,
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
      status: 'active',
      plannedAt: trip.startedAt,
      startedAt: trip.startedAt,
    });
    res.status(201).json({ trip });
  });

  app.post('/api/trips/:id/complete', requireAuth, (req: AuthenticatedRequest, res) => {
    const tripId = Number(req.params.id);
    const status = req.body?.status === 'cancelled' ? 'cancelled' : 'completed';
    const existing = db
      .prepare('SELECT * FROM trips WHERE id = ? AND user_id = ?')
      .get(tripId, req.user!.id) as Record<string, unknown> | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE trips SET status = ?, ended_at = ? WHERE id = ?').run(status, now, tripId);
    const updated = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId) as Record<
      string,
      unknown
    >;
    const trip = mapTripRow(updated);
    void syncTripPlanToSupabase({
      localTripId: trip.id,
      localUserId: req.user!.id,
      driverName: req.user!.name,
      driverEmail: req.user!.email,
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
      status: trip.status === 'cancelled' ? 'cancelled' : 'completed',
      plannedAt: trip.startedAt,
      startedAt: trip.startedAt,
      endedAt: trip.endedAt,
    });
    res.json({ trip });
  });

  app.get('/api/trips', requireAuth, (req: AuthenticatedRequest, res) => {
    const rows = db
      .prepare('SELECT * FROM trips WHERE user_id = ? ORDER BY started_at DESC LIMIT 50')
      .all(req.user!.id) as Record<string, unknown>[];
    res.json({ trips: rows.map(mapTripRow) });
  });

  // GPS tracking & route-ahead hazard detection
  app.post('/api/gps/ping', async (req: AuthenticatedRequest, res) => {
    const {
      latitude,
      longitude,
      speedKmh = 45,
      heading = null,
      accuracyM = null,
      tripId = null,
      routePolyline,
      visibilityFactor = 'clear',
    } = req.body ?? {};

    if (!isValidCoord(latitude, longitude)) {
      res.status(400).json({ error: 'Invalid GPS coordinates.' });
      return;
    }

    const lat = Number(latitude);
    const lng = Number(longitude);
    const speed = Math.max(0, Math.min(200, Number(speedKmh) || 0));
    const nowIso = new Date().toISOString();

    // Respect user privacy preference for storing location pings
    if (req.user && req.user.saveGpsHistory) {
      db.prepare(
        `INSERT INTO location_pings (user_id, trip_id, latitude, longitude, speed_kmh, heading, accuracy_m, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        req.user.id,
        typeof tripId === 'number' ? tripId : null,
        lat,
        lng,
        speed,
        typeof heading === 'number' ? heading : null,
        typeof accuracyM === 'number' ? accuracyM : null,
        nowIso
      );
    }

    const hazardRows = db
      .prepare(
        `SELECT * FROM hazards
         WHERE active = 1 AND verification_status = 'verified'
           AND (expiry_date IS NULL OR expiry_date > ?)`
      )
      .all(nowIso) as Record<string, unknown>[];
    const verifiedHazards = hazardRows.map(mapHazardRow);

    const polyline: [number, number][] = Array.isArray(routePolyline)
      ? routePolyline.filter(
          (pt): pt is [number, number] =>
            Array.isArray(pt) && pt.length === 2 && isValidCoord(pt[0], pt[1])
        )
      : [];

    if (polyline.length < 2) {
      res.json({ upcomingAhead: [], triggeredAlerts: [] });
      return;
    }

    const matched = matchHazardsAlongRoute(polyline, verifiedHazards, 1800, nowIso);
    const vis = visibilityFactor === 'fog' || visibilityFactor === 'rain' ? visibilityFactor : 'clear';
    const { upcomingAhead, triggeredAlerts } = detectUpcomingRouteHazards({
      driverLat: lat,
      driverLng: lng,
      speedKmh: speed,
      polyline,
      routeHazards: matched,
      visibilityFactor: vis,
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
        createdAt: nowIso,
      };
      formattedAlerts.push(alertObj);

      if (req.user) {
        // Deduplicate DB alerts per hazard within 3 minutes for the same user
        const recent = db
          .prepare(
            `SELECT id FROM alerts
             WHERE user_id = ? AND hazard_id = ? AND created_at > ?`
          )
          .get(req.user.id, hit.hazard.id, new Date(Date.now() - 180_000).toISOString());

        if (!recent) {
          db.prepare(
            `INSERT INTO alerts (
              user_id, trip_id, hazard_id, priority, category, title,
              message_en, message_kn, distance_m, location_name, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            req.user.id,
            typeof tripId === 'number' ? tripId : null,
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
            body: req.user.preferredLang === 'kn' ? alertCopy.messageKn : alertCopy.messageEn,
            phone: req.user.phone,
            email: req.user.email,
            sendSms: req.user.notifySms && alertCopy.priority === 'CRITICAL',
            sendEmail: req.user.notifyEmail && alertCopy.priority === 'CRITICAL',
          });
        }
      }
    }

    res.json({
      upcomingAhead: upcomingAhead.slice(0, 8),
      triggeredAlerts: formattedAlerts,
    });
  });

  app.delete('/api/gps/history', requireAuth, (req: AuthenticatedRequest, res) => {
    const info = db
      .prepare('DELETE FROM location_pings WHERE user_id = ?')
      .run(req.user!.id);
    res.json({ deletedPings: Number(info.changes) });
  });

  app.get('/api/alerts', requireAuth, (req: AuthenticatedRequest, res) => {
    const alerts = db
      .prepare('SELECT * FROM alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 40')
      .all(req.user!.id);
    const notifications = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 40')
      .all(req.user!.id) as Record<string, unknown>[];
    res.json({
      alerts,
      notifications: notifications.map(mapNotificationRow),
    });
  });

  // Machine Learning Prediction & Evaluation Metrics
  app.get('/api/ml/metrics', (_req, res) => {
    const artifact = ensureTrainedModel();
    res.json({
      selectedModelName: artifact.selectedModelName,
      trainedAt: artifact.trainedAt,
      totalRows: artifact.totalRows,
      datasetNote: artifact.datasetNote,
      evaluationMetrics: artifact.evaluationMetrics,
    });
  });

  app.post('/api/predict', (req: AuthenticatedRequest, res) => {
    const body = req.body ?? {};
    const inputs: PredictionInputs = {
      latitude: Number(body.latitude) || 13.0762,
      longitude: Number(body.longitude) || 75.448,
      weather: ['Clear', 'Rain', 'Fog', 'Storm'].includes(body.weather) ? body.weather : 'Clear',
      roadType: [
        'Expressway',
        'National Highway',
        'State Highway',
        'Ghat Road',
        'Urban Arterial',
      ].includes(body.roadType)
        ? body.roadType
        : 'National Highway',
      surfaceCondition: ['Dry', 'Wet', 'Muddy', 'Damaged'].includes(body.surfaceCondition)
        ? body.surfaceCondition
        : 'Dry',
      trafficDensity: ['Low', 'Moderate', 'High', 'Congested'].includes(body.trafficDensity)
        ? body.trafficDensity
        : 'Moderate',
      timeOfDay: ['Morning', 'Afternoon', 'Evening', 'Night'].includes(body.timeOfDay)
        ? body.timeOfDay
        : 'Morning',
      dayOfWeek: body.dayOfWeek === 'Weekend' ? 'Weekend' : 'Weekday',
      speedLimit: Math.max(20, Math.min(140, Number(body.speedLimit) || 60)),
      roadLighting: ['Daylight', 'Well-Lit', 'Poorly Lit', 'Unlit'].includes(body.roadLighting)
        ? body.roadLighting
        : 'Daylight',
      visibilityM: Math.max(20, Math.min(2000, Number(body.visibilityM) || 500)),
      priorAccidents: Math.max(0, Math.min(50, Number(body.priorAccidents) || 0)),
      curvature: ['Straight', 'Moderate Curve', 'Sharp Curve', 'Hairpin Ghat'].includes(
        body.curvature
      )
        ? body.curvature
        : 'Straight',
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
      new Date().toISOString()
    );

    res.json({ prediction });
  });

  // User Hazard Reporting
  app.post('/api/reports', requireAuth, (req: AuthenticatedRequest, res) => {
    const { category, latitude, longitude, locationName, description, photoDataUrl } =
      req.body ?? {};

    if (
      !VALID_CATEGORIES.has(category) ||
      !isValidCoord(latitude, longitude) ||
      typeof locationName !== 'string' ||
      locationName.trim().length < 3 ||
      typeof description !== 'string' ||
      description.trim().length < 6
    ) {
      res.status(400).json({
        error: 'Provide valid hazard category, coordinates, location name, and description (6+ chars).',
      });
      return;
    }

    if (!isValidDataImageUrl(photoDataUrl)) {
      res.status(400).json({
        error: 'Optional photo must be a PNG, JPEG, or WEBP image under 2 MB.',
      });
      return;
    }

    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO hazard_reports (
          user_id, reporter_name, category, latitude, longitude,
          location_name, description, photo_data_url, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        req.user!.id,
        req.user!.name,
        category,
        Number(latitude),
        Number(longitude),
        locationName.trim().slice(0, 140),
        description.trim().slice(0, 600),
        photoDataUrl || null,
        now
      );

    const row = db
      .prepare('SELECT * FROM hazard_reports WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as Record<string, unknown>;
    res.status(201).json({ report: mapReportRow(row) });
  });

  app.get('/api/reports/mine', requireAuth, (req: AuthenticatedRequest, res) => {
    const rows = db
      .prepare('SELECT * FROM hazard_reports WHERE user_id = ? ORDER BY created_at DESC LIMIT 30')
      .all(req.user!.id) as Record<string, unknown>[];
    res.json({ reports: rows.map(mapReportRow) });
  });

  // Admin / Provider Routes
  app.get('/api/admin/stats', requireAdmin, (_req, res) => {
    res.json({ stats: getAdminStatistics(db) });
  });

  app.get('/api/admin/users', requireAdmin, (_req, res) => {
    const rows = db
      .prepare(
        'SELECT id, name, email, phone, role, preferred_lang, notify_browser, notify_sms, notify_email, save_gps_history, created_at FROM users ORDER BY created_at DESC'
      )
      .all() as Record<string, unknown>[];
    res.json({ users: rows.map(mapUserRow) });
  });

  app.post('/api/admin/create-admin', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const created = createAdminByExistingAdmin(db, req.user!.id, req.body ?? {});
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
      res.status(500).json({ error: 'Unable to create administrator account.' });
    }
  });

  app.post('/api/admin/reset-admin-auth', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const { currentAdminPassword } = req.body ?? {};
      resetAllAdminAccounts(db, req.user!.id, currentAdminPassword);
      clearSessionCookie(req, res);
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof AuthServiceError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to reset admin authentication.' });
    }
  });

  app.get('/api/admin/reports', requireAdmin, (_req, res) => {
    const rows = db
      .prepare('SELECT * FROM hazard_reports ORDER BY created_at DESC')
      .all() as Record<string, unknown>[];
    res.json({ reports: rows.map(mapReportRow) });
  });

  app.post('/api/admin/reports/:id/review', requireAdmin, async (req: AuthenticatedRequest, res) => {
    const reportId = Number(req.params.id);
    const { decision, adminNotes, expiryDate, riskLevel, warningDistanceM } = req.body ?? {};
    if (decision !== 'verified' && decision !== 'rejected') {
      res.status(400).json({ error: 'Decision must be verified or rejected.' });
      return;
    }

    const reportRow = db
      .prepare('SELECT * FROM hazard_reports WHERE id = ?')
      .get(reportId) as Record<string, unknown> | undefined;
    if (!reportRow) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }

    const now = new Date().toISOString();
    const cleanExpiry = typeof expiryDate === 'string' && expiryDate.trim() ? expiryDate.trim() : null;
    const cleanNotes = typeof adminNotes === 'string' ? adminNotes.trim().slice(0, 300) : null;

    db.prepare(
      `UPDATE hazard_reports
       SET status = ?, admin_notes = ?, expiry_date = ?, reviewed_at = ?, reviewed_by = ?
       WHERE id = ?`
    ).run(decision, cleanNotes, cleanExpiry, now, req.user!.id, reportId);

    // Promote verified user report into active hazards table
    if (decision === 'verified') {
      const rLevel = VALID_RISK_LEVELS.has(riskLevel) ? riskLevel : 'MEDIUM';
      const wDist = Math.max(100, Math.min(1000, Number(warningDistanceM) || 300));
      db.prepare(
        `INSERT INTO hazards (
          state, district, location_name, latitude, longitude, category, risk_level,
          warning_distance_m, verification_status, source, description,
          safety_instruction_en, safety_instruction_kn, expiry_date, active, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, ?, ?, 1, ?, ?, ?)`
      ).run(
        'Karnataka',
        'Driver Report',
        String(reportRow.location_name),
        Number(reportRow.latitude),
        Number(reportRow.longitude),
        String(reportRow.category),
        rLevel,
        wDist,
        `Verified Driver Report (#${reportId})`,
        String(reportRow.description),
        'Reported road hazard ahead. Reduce speed and proceed cautiously.',
        'ಮುಂದೆ ವರದಿಯಾದ ರಸ್ತೆ ಅಪಾಯವಿದೆ. ವೇಗ ಕಡಿಮೆ ಮಾಡಿ ಎಚ್ಚರಿಕೆಯಿಂದ ಚಲಿಸಿ.',
        cleanExpiry,
        req.user!.id,
        now,
        now
      );
    }

    if (reportRow.user_id) {
      const reporter = db
        .prepare('SELECT email, phone, notify_email FROM users WHERE id = ?')
        .get(Number(reportRow.user_id)) as
        | { email: string; phone: string | null; notify_email: number }
        | undefined;
      await dispatchSafetyNotification({
        userId: Number(reportRow.user_id),
        title: `Hazard Report ${decision === 'verified' ? 'Verified' : 'Rejected'}`,
        body: `Your report for "${String(reportRow.location_name)}" was ${decision}.${
          cleanNotes ? ` Note: ${cleanNotes}` : ''
        }`,
        email: reporter?.email,
        sendEmail: Boolean(reporter?.notify_email),
      });
    }

    const updated = db.prepare('SELECT * FROM hazard_reports WHERE id = ?').get(reportId) as Record<
      string,
      unknown
    >;
    res.json({ report: mapReportRow(updated) });
  });

  app.post('/api/admin/hazards', requireAdmin, (req: AuthenticatedRequest, res) => {
    const b = req.body ?? {};
    if (
      !VALID_CATEGORIES.has(b.category) ||
      !VALID_RISK_LEVELS.has(b.riskLevel) ||
      !isValidCoord(b.latitude, b.longitude) ||
      typeof b.locationName !== 'string' ||
      b.locationName.trim().length < 2
    ) {
      res.status(400).json({ error: 'Invalid hazard fields.' });
      return;
    }

    const now = new Date().toISOString();
    const verificationStatus =
      b.verificationStatus === 'candidate_unverified' || b.verificationStatus === 'pending'
        ? b.verificationStatus
        : 'verified';

    const info = db
      .prepare(
        `INSERT INTO hazards (
          state, district, location_name, latitude, longitude, category, risk_level,
          warning_distance_m, verification_status, source, description,
          safety_instruction_en, safety_instruction_kn, expiry_date, active, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(b.state || 'Karnataka').slice(0, 60),
        String(b.district || 'Admin Added').slice(0, 60),
        b.locationName.trim().slice(0, 140),
        Number(b.latitude),
        Number(b.longitude),
        b.category,
        b.riskLevel,
        Math.max(100, Math.min(1200, Number(b.warningDistanceM) || 300)),
        verificationStatus,
        String(b.source || 'Admin Portal Entry').slice(0, 120),
        String(b.description || 'Verified hazard location.').slice(0, 500),
        String(b.safetyInstructionEn || 'Reduce speed and drive cautiously.').slice(0, 300),
        String(b.safetyInstructionKn || 'ವೇಗ ಕಡಿಮೆ ಮಾಡಿ ಎಚ್ಚರಿಕೆಯಿಂದ ಚಲಿಸಿ.').slice(0, 300),
        typeof b.expiryDate === 'string' && b.expiryDate.trim() ? b.expiryDate.trim() : null,
        b.active === false ? 0 : 1,
        req.user!.id,
        now,
        now
      );

    const row = db
      .prepare('SELECT * FROM hazards WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as Record<string, unknown>;
    res.status(201).json({ hazard: mapHazardRow(row) });
  });

  app.put('/api/admin/hazards/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM hazards WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Hazard not found.' });
      return;
    }

    const existingHazard = mapHazardRow(existing);
    const b = req.body ?? {};
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE hazards
       SET location_name = ?, category = ?, risk_level = ?, warning_distance_m = ?,
           verification_status = ?, description = ?, expiry_date = ?, active = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      typeof b.locationName === 'string' && b.locationName.trim()
        ? b.locationName.trim()
        : existingHazard.locationName,
      VALID_CATEGORIES.has(b.category) ? String(b.category) : existingHazard.category,
      VALID_RISK_LEVELS.has(b.riskLevel) ? String(b.riskLevel) : existingHazard.riskLevel,
      typeof b.warningDistanceM === 'number'
        ? Math.max(100, Math.min(1200, b.warningDistanceM))
        : existingHazard.warningDistanceM,
      ['verified', 'pending', 'rejected', 'candidate_unverified'].includes(b.verificationStatus)
        ? String(b.verificationStatus)
        : existingHazard.verificationStatus,
      typeof b.description === 'string' ? b.description : existingHazard.description,
      b.expiryDate !== undefined
        ? typeof b.expiryDate === 'string' && b.expiryDate.trim()
          ? b.expiryDate.trim()
          : null
        : existingHazard.expiryDate,
      typeof b.active === 'boolean' ? (b.active ? 1 : 0) : existingHazard.active ? 1 : 0,
      now,
      id
    );

    const updated = db.prepare('SELECT * FROM hazards WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    res.json({ hazard: mapHazardRow(updated) });
  });

  app.delete('/api/admin/hazards/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const info = db.prepare('DELETE FROM hazards WHERE id = ?').run(id);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Hazard not found.' });
      return;
    }
    res.json({ deletedId: id });
  });

  app.get('/api/admin/accidents', requireAdmin, (_req, res) => {
    const rows = db.prepare('SELECT * FROM accidents ORDER BY reported_at DESC').all();
    res.json({ accidents: rows });
  });

  app.get('/api/admin/notifications', requireAdmin, (_req, res) => {
    const rows = db
      .prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 60')
      .all() as Record<string, unknown>[];
    res.json({ notifications: rows.map(mapNotificationRow) });
  });

  // Vite dev middleware or production static assets
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  return app;
}

const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectExecution) {
  const PORT = Number(process.env.PORT) || 3000;
  createAppServer().then((app) => {
    const httpServer = http.createServer(app);
    attachLiveAssistantWebSocket(httpServer);
    httpServer.listen(PORT, '0.0.0.0', () => {
      console.log(`MargSuraksha server running at http://localhost:${PORT}`);
    });
  });
}
