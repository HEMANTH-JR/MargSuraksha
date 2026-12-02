import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, verifyPassword } from '../server/db';
import {
  AuthRateLimiter,
  AuthServiceError,
  claimInitialAdminAccount,
  createAdminByExistingAdmin,
  createForgotEmailLookupToken,
  issueAuthOtp,
  loginAccount,
  lookupAccountForForgotEmail,
  registerDriverAccount,
  resetAllAdminAccounts,
  resetPasswordWithOtp,
  resetPasswordWithRecoveryPin,
  updateAccountSecurity,
  verifyAndConsumeOtp,
  verifyEmailWithOtpAndLogin,
  verifyForgotEmailLookupToken,
} from '../server/authService';
import {
  buildAuthMessageContent,
  isSafeWebhookUrl,
  isValidSmtpHost,
  maskEmail,
  sendEmailDirect,
} from '../server/messaging';

function createTestAuthDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (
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
      created_at TEXT NOT NULL
    );
    CREATE TABLE auth_otps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      email TEXT NOT NULL,
      phone TEXT,
      purpose TEXT NOT NULL,
      otp_hash TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'email',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);
  return db;
}

test('verifyPassword safely rejects malformed hashes without throwing', () => {
  const valid = hashPassword('SafePass@123');
  assert.equal(verifyPassword('SafePass@123', valid), true);
  assert.equal(verifyPassword('WrongPass', valid), false);
  assert.equal(verifyPassword('SafePass@123', ''), false);
  assert.equal(verifyPassword('SafePass@123', 'not-a-hash'), false);
  assert.equal(verifyPassword('SafePass@123', 'salt:zzzz'), false);
});

test('driver registration trims/lowercases email, persists recovery PIN, and allows re-login', () => {
  const db = createTestAuthDb();

  const reg = registerDriverAccount(db, {
    name: '  Hemanth Kumar ',
    email: '  Hemanth.Kumar@Example.COM ',
    password: 'DriverPassword99',
    phone: '+91 9876543210',
    preferredLang: 'kn',
    recoveryPin: 'PIN-884422',
  });

  assert.equal(reg.user.email, 'hemanth.kumar@example.com');
  assert.equal(reg.user.role, 'driver');
  assert.equal(reg.user.hasRecoveryPin, true);

  const relogin = loginAccount(db, {
    email: ' HEMANTH.KUMAR@example.com ',
    password: 'DriverPassword99',
    portal: 'driver',
  });
  assert.equal(relogin.user.id, reg.user.id);
  assert.ok(relogin.token.length >= 32);

  assert.throws(
    () =>
      loginAccount(db, {
        email: 'hemanth.kumar@example.com',
        password: 'DriverPassword99',
        portal: 'admin',
      }),
    (err: unknown) => err instanceof AuthServiceError && err.status === 403
  );
});

test('fresh admin setup claims sole admin, enforces lock after claim, and supports adding/resetting admin auth', () => {
  const db = createTestAuthDb();

  // Keep a driver account to verify resetAllAdminAccounts preserves drivers
  const driver = registerDriverAccount(db, {
    name: 'Driver One',
    email: 'driver1@example.com',
    password: 'DriverPass123',
    recoveryPin: 'DriverPin99',
  });

  // 1. Fresh setup requires recovery PIN and creates admin
  assert.throws(
    () =>
      claimInitialAdminAccount(db, {
        name: 'Admin',
        email: 'admin@margsuraksha.in',
        password: 'AdminPassword#2026',
        recoveryPin: '123',
      }),
    (err: unknown) => err instanceof AuthServiceError && err.status === 400
  );

  const claimed = claimInitialAdminAccount(db, {
    name: 'Hemanth Admin',
    email: 'hemanth.admin@margsuraksha.in',
    password: 'AdminPassword#2026',
    recoveryPin: 'AdminRescue#99',
  });
  assert.equal(claimed.user.role, 'admin');
  assert.equal(claimed.user.hasRecoveryPin, true);

  // 2. Unauthenticated second claim is blocked (409)
  assert.throws(
    () =>
      claimInitialAdminAccount(db, {
        name: 'Attacker Admin',
        email: 'attacker@margsuraksha.in',
        password: 'AttackerPassword1',
        recoveryPin: 'AttackPin123',
      }),
    (err: unknown) => err instanceof AuthServiceError && err.status === 409
  );

  // 3. Authenticated admin can add another admin after verifying current password
  const secondAdmin = createAdminByExistingAdmin(db, claimed.user.id, {
    currentAdminPassword: 'AdminPassword#2026',
    name: 'Operations Admin',
    email: 'ops.admin@margsuraksha.in',
    password: 'OpsPassword#2026',
    recoveryPin: 'OpsRescue#77',
  });
  assert.equal(secondAdmin.role, 'admin');

  const secondLogin = loginAccount(db, {
    email: 'ops.admin@margsuraksha.in',
    password: 'OpsPassword#2026',
    portal: 'admin',
  });
  assert.equal(secondLogin.user.id, secondAdmin.id);

  // 4. Reset Admin Auth requires valid admin password, clears all admin rows, keeps drivers, and unlocks fresh setup
  assert.throws(
    () => resetAllAdminAccounts(db, claimed.user.id, 'WrongAdminPass'),
    (err: unknown) => err instanceof AuthServiceError && err.status === 401
  );

  resetAllAdminAccounts(db, claimed.user.id, 'AdminPassword#2026');

  const remainingAdmins = (
    db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'").get() as { cnt: number }
  ).cnt;
  assert.equal(remainingAdmins, 0);

  // Driver account is untouched and still signs in
  const driverStillWorks = loginAccount(db, {
    email: driver.user.email,
    password: 'DriverPass123',
    portal: 'driver',
  });
  assert.equal(driverStillWorks.user.id, driver.user.id);

  // Fresh admin setup now succeeds again from new
  const freshAdmin = claimInitialAdminAccount(db, {
    name: 'New Admin',
    email: 'new.admin@margsuraksha.in',
    password: 'BrandNewAdmin#2026',
    recoveryPin: 'FreshPin#2026',
  });
  assert.equal(freshAdmin.user.email, 'new.admin@margsuraksha.in');
});

test('recovery-PIN password reset and updateAccountSecurity rotate sessions and enforce verification', () => {
  const db = createTestAuthDb();

  const claimed = claimInitialAdminAccount(db, {
    name: 'Chief Road Admin',
    email: 'chief@margsuraksha.in',
    password: 'InitialAdminPassword1',
    recoveryPin: 'RescueCode7788',
  });

  // Update email + password while signed in
  const updated = updateAccountSecurity(db, claimed.user.id, {
    currentPassword: 'InitialAdminPassword1',
    email: 'chief.updated@margsuraksha.in',
    newPassword: 'UpdatedAdminPassword2',
  });
  assert.equal(updated.user.email, 'chief.updated@margsuraksha.in');

  // Wrong recovery PIN fails
  assert.throws(
    () =>
      resetPasswordWithRecoveryPin(db, {
        email: 'chief.updated@margsuraksha.in',
        recoveryPin: 'WrongPin000',
        newPassword: 'ResetAdminPassword3',
        portal: 'admin',
      }),
    (err: unknown) => err instanceof AuthServiceError && err.status === 401
  );

  // Valid recovery PIN resets password and rotates sessions
  const reset = resetPasswordWithRecoveryPin(db, {
    email: 'chief.updated@margsuraksha.in',
    recoveryPin: 'RescueCode7788',
    newPassword: 'ResetAdminPassword3',
    portal: 'admin',
  });
  assert.equal(reset.user.id, claimed.user.id);

  const relogin = loginAccount(db, {
    email: 'chief.updated@margsuraksha.in',
    password: 'ResetAdminPassword3',
    portal: 'admin',
  });
  assert.equal(relogin.user.email, 'chief.updated@margsuraksha.in');
});

test('AuthRateLimiter blocks repeated failures and clears after success', () => {
  const limiter = new AuthRateLimiter(3, 60_000);
  const key = 'login:127.0.0.1:user@example.com';

  assert.equal(limiter.check(key, 1000).allowed, true);
  limiter.recordFailure(key, 1000);
  limiter.recordFailure(key, 2000);
  limiter.recordFailure(key, 3000);

  const blocked = limiter.check(key, 4000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);

  limiter.clear(key);
  assert.equal(limiter.check(key, 5000).allowed, true);
});

test('OTP verification marks email verified, locks after 5 bad tries, and prevents reuse', () => {
  const db = createTestAuthDb();
  const reg = registerDriverAccount(db, {
    name: 'Priya Nair',
    email: 'priya@example.com',
    password: 'DriverPass#1',
    phone: '+91 9845012345',
    recoveryPin: 'PriyaPin#99',
  });
  assert.equal(reg.user.emailVerified, false);

  const issued = issueAuthOtp(db, {
    userId: reg.user.id,
    email: reg.user.email,
    phone: reg.user.phone,
    purpose: 'register_verify',
  });
  assert.match(issued.otp, /^\d{6}$/);

  const badOtp = issued.otp === '111111' ? '222222' : '111111';
  assert.throws(
    () =>
      verifyEmailWithOtpAndLogin(db, {
        email: reg.user.email,
        otp: badOtp,
        purpose: 'register_verify',
      }),
    (err: unknown) => err instanceof AuthServiceError && err.status === 401
  );

  const verifiedLogin = verifyEmailWithOtpAndLogin(db, {
    email: reg.user.email,
    otp: issued.otp,
    purpose: 'register_verify',
  });
  assert.equal(verifiedLogin.user.emailVerified, true);
  assert.ok(verifiedLogin.user.emailVerifiedAt);
  assert.ok(verifiedLogin.token.length >= 32);

  // Reusing same OTP fails
  assert.throws(
    () =>
      verifyEmailWithOtpAndLogin(db, {
        email: reg.user.email,
        otp: issued.otp,
        purpose: 'register_verify',
      }),
    (err: unknown) => err instanceof AuthServiceError && err.status === 401
  );

  // 5 bad attempts invalidate an OTP
  const secondIssued = issueAuthOtp(db, {
    userId: reg.user.id,
    email: reg.user.email,
    purpose: 'login_verify',
  });
  const wrong2 = secondIssued.otp === '999999' ? '888888' : '999999';
  for (let i = 0; i < 5; i += 1) {
    assert.throws(() =>
      verifyAndConsumeOtp(db, {
        email: reg.user.email,
        purpose: 'login_verify',
        otp: wrong2,
      })
    );
  }
  assert.throws(() =>
    verifyAndConsumeOtp(db, {
      email: reg.user.email,
      purpose: 'login_verify',
      otp: secondIssued.otp,
    })
  );
});

test('forgot-email lookup + OTP verification + OTP password reset work end-to-end', () => {
  const db = createTestAuthDb();
  const reg = registerDriverAccount(db, {
    name: 'Kiran Gowda',
    email: 'kiran.gowda@example.com',
    password: 'InitialPass#1',
    phone: '+91 9900112233',
    recoveryPin: 'KiranPin2026',
  });

  // Lookup by phone (with formatting variations)
  const matchedByPhone = lookupAccountForForgotEmail(db, {
    method: 'phone',
    phone: '99001 12233',
    portal: 'driver',
  });
  assert.equal(matchedByPhone.email, 'kiran.gowda@example.com');

  // Lookup by name + recovery PIN
  const matchedByPin = lookupAccountForForgotEmail(db, {
    method: 'name_pin',
    name: 'kiran gowda',
    recoveryPin: 'KiranPin2026',
    portal: 'driver',
  });
  assert.equal(matchedByPin.id, reg.user.id);

  // Signed lookup token + OTP reveal verification
  const emailOtp = issueAuthOtp(db, {
    userId: reg.user.id,
    email: reg.user.email,
    purpose: 'forgot_email',
  });
  const lookupToken = createForgotEmailLookupToken({
    userId: reg.user.id,
    email: reg.user.email,
    otpId: emailOtp.otpId,
  });
  const tokenPayload = verifyForgotEmailLookupToken(lookupToken);
  assert.equal(tokenPayload.email, 'kiran.gowda@example.com');

  verifyAndConsumeOtp(db, {
    email: tokenPayload.email,
    purpose: 'forgot_email',
    otp: emailOtp.otp,
    markEmailVerified: true,
  });

  // Forgot password via OTP
  const pwdOtp = issueAuthOtp(db, {
    userId: reg.user.id,
    email: reg.user.email,
    purpose: 'forgot_password',
  });
  const reset = resetPasswordWithOtp(db, {
    email: reg.user.email,
    otp: pwdOtp.otp,
    newPassword: 'UpdatedOtpPassword#2',
    portal: 'driver',
  });
  assert.equal(reset.user.emailVerified, true);

  const relogin = loginAccount(db, {
    email: reg.user.email,
    password: 'UpdatedOtpPassword#2',
    portal: 'driver',
  });
  assert.equal(relogin.user.id, reg.user.id);
});

test('Thank-You registration message, masking, and SSRF webhook guard behave safely', () => {
  assert.equal(maskEmail('hemanth@gmail.com'), 'he***@gmail.com');
  assert.equal(isSafeWebhookUrl('https://hooks.example.com/mail'), true);
  assert.equal(isSafeWebhookUrl('http://127.0.0.1:8080/hook'), false);
  assert.equal(isSafeWebhookUrl('http://169.254.169.254/latest'), false);

  const built = buildAuthMessageContent({
    purpose: 'register_verify',
    name: 'Arjun <Test>',
    email: 'arjun@example.com',
    otp: '654321',
    preferredLang: 'kn',
    role: 'driver',
  });
  assert.match(built.subject, /Thank You for Registering, Arjun/i);
  assert.match(built.text, /Thank you for registering with MargSuraksha/i);
  assert.match(built.text, /654321/);
  assert.match(built.smsText, /654321/);
  assert.ok(!built.html.includes('<Test>'));
  assert.ok(built.html.includes('&lt;Test&gt;'));
});

test('isValidSmtpHost rejects credential/email values and sendEmailDirect skips invalid hosts safely', async () => {
  assert.equal(isValidSmtpHost('smtp.gmail.com'), true);
  assert.equal(isValidSmtpHost('smtp.sendgrid.net'), true);
  assert.equal(isValidSmtpHost('PASSME@8948'), false);
  assert.equal(isValidSmtpHost('driver@gmail.com'), false);
  assert.equal(isValidSmtpHost('https://smtp.gmail.com'), false);
  assert.equal(isValidSmtpHost(''), false);

  const res = await sendEmailDirect(
    {
      to: 'driver@example.com',
      subject: 'Test',
      text: 'Hello',
    },
    {
      SMTP_HOST: 'PASSME@8948',
      SMTP_USER: 'user@gmail.com',
      SMTP_PASS: 'secret',
    }
  );
  assert.deepEqual(res, { sent: false, provider: 'none' });
});


