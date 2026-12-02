import nodemailer from 'nodemailer';
import { getDb } from './db';
import type { AuthMessagePreview, LanguageCode } from '../types';

export type OtpPurpose =
  | 'register_verify'
  | 'login_verify'
  | 'forgot_password'
  | 'forgot_email';

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isSafeWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isValidSmtpHost(rawHost: string | undefined): boolean {
  const host = (rawHost || '').trim();
  if (!host || host.length > 253) return false;
  // Reject email addresses, passwords, URLs, or whitespace mistakenly placed in SMTP_HOST
  if (/[@\s:/\\]/.test(host)) return false;
  if (host.toLowerCase() === 'localhost') return true;
  // Must be a valid hostname with at least one dot (e.g. smtp.gmail.com) or IPv4
  if (!host.includes('.')) return false;
  return /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z0-9-]{2,63}$/.test(
    host
  ) || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host);
}

export function maskEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  const atIndex = clean.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = clean.slice(0, atIndex);
  const domain = clean.slice(atIndex + 1);
  const visiblePrefix = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visiblePrefix}***@${domain}`;
}

export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\s+/g, '');
  if (digits.length <= 4) return '****';
  return `${'*'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}

export interface AuthMessageBuildInput {
  purpose: OtpPurpose;
  name: string;
  email: string;
  otp: string;
  preferredLang?: LanguageCode;
  role?: 'driver' | 'admin';
}

export interface BuiltAuthMessage {
  subject: string;
  thankYouHeadline: string;
  text: string;
  smsText: string;
  html: string;
}

export function buildAuthMessageContent(input: AuthMessageBuildInput): BuiltAuthMessage {
  const safeName = input.name.trim() || 'Driver';
  const firstName = safeName.split(/\s+/)[0] || safeName;
  const portalLabel = input.role === 'admin' ? 'Admin Portal' : 'Driver Navigation';
  const langLabel = input.preferredLang === 'kn' ? 'Kannada (kn-IN)' : 'English (en-IN)';
  const masked = maskEmail(input.email);

  if (input.purpose === 'register_verify') {
    const subject = `Welcome to MargSuraksha — Thank You for Registering, ${firstName}!`;
    const thankYouHeadline = `Thank you for registering with MargSuraksha, ${safeName}!`;
    const kannadaWelcome =
      input.preferredLang === 'kn'
        ? '\nನಮಸ್ಕಾರ! ಮಾರ್ಗಸುರಕ್ಷಾಕ್ಕೆ ನೋಂದಾಯಿಸಿದ್ದಕ್ಕಾಗಿ ಧನ್ಯವಾದಗಳು. ನಿಮ್ಮ ಇಮೇಲ್ ಪರಿಶೀಲಿಸಲು ಕೆಳಗಿನ OTP ಬಳಸಿ.'
        : '';
    const text = [
      `Thank you for registering with MargSuraksha, ${safeName}!`,
      `Your ${portalLabel} profile has been created for ${input.email} (Voice Alerts: ${langLabel}).`,
      '',
      `Email Verification OTP: ${input.otp}`,
      'This one-time verification code expires in 10 minutes.',
      '',
      'Once verified, you unlock real-time blackspot warnings, weather-aware route scoring, and voice safety alerts.',
      'Please keep your Recovery PIN in a safe place for password or email recovery.',
      kannadaWelcome,
    ]
      .filter((line) => line !== undefined)
      .join('\n')
      .trim();

    const smsText = `MargSuraksha: Thank you for registering, ${firstName}! Your email verification OTP is ${input.otp} (valid 10 min). Drive safe.`;

    const html = `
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

    return { subject, thankYouHeadline, text, smsText, html };
  }

  if (input.purpose === 'login_verify') {
    const subject = 'MargSuraksha Login Email Verification OTP';
    const thankYouHeadline = `Verify Your Email to Sign In, ${firstName}`;
    const text = [
      `Hello ${safeName},`,
      `Please verify your email address (${input.email}) to complete your MargSuraksha sign-in.`,
      '',
      `Login Verification OTP: ${input.otp}`,
      'Valid for 10 minutes. Do not share this code with anyone.',
    ].join('\n');
    const smsText = `MargSuraksha Login OTP for ${masked}: ${input.otp} (valid 10 min). Never share this OTP.`;
    const html = `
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
    return { subject, thankYouHeadline, text, smsText, html };
  }

  if (input.purpose === 'forgot_email') {
    const subject = 'MargSuraksha Registered Email Recovery OTP';
    const thankYouHeadline = `Email Recovery OTP for ${firstName}`;
    const text = [
      `Hello ${safeName},`,
      `We received a request to recover your registered MargSuraksha email address (${masked}).`,
      '',
      `Email Recovery OTP: ${input.otp}`,
      'Enter this code in the Forgot Email dialog within 10 minutes to reveal your full email address.',
    ].join('\n');
    const smsText = `MargSuraksha Email Recovery OTP: ${input.otp} (account ${masked}). Valid 10 min.`;
    const html = `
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
    return { subject, thankYouHeadline, text, smsText, html };
  }

  const subject = 'MargSuraksha Password Reset OTP';
  const thankYouHeadline = `Reset Password OTP for ${firstName}`;
  const text = [
    `Hello ${safeName},`,
    `Use this one-time verification code to reset the password for ${input.email}:`,
    '',
    `Password Reset OTP: ${input.otp}`,
    'Valid for 10 minutes. If you did not request a password reset, ignore this message.',
  ].join('\n');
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

export async function sendEmailDirect(
  payload: { to: string; subject: string; text: string; html?: string },
  env: Record<string, string | undefined> = process.env
): Promise<{ sent: boolean; provider: 'smtp' | 'webhook' | 'none' }> {
  const smtpHost = (env.SMTP_HOST || '').trim();
  const smtpUser = (env.SMTP_USER || '').trim();
  const smtpPass = (env.SMTP_PASS || '').trim();
  const smtpFrom = (env.SMTP_FROM || smtpUser || 'no-reply@margsuraksha.in').trim();

  if (isValidSmtpHost(smtpHost) && smtpUser && smtpPass) {
    try {
      const port = Number(env.SMTP_PORT || 587) || 587;
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port,
        secure: port === 465,
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 8000,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
      });
      await transporter.sendMail({
        from: smtpFrom,
        to: payload.to,
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
      });
      return { sent: true, provider: 'smtp' };
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
          ? err.code
          : 'SEND_FAILED';
      console.info(`SMTP email delivery unavailable (${code}); using fallback mode.`);
    }
  } else if (smtpHost) {
    console.info('SMTP_HOST is not a valid mail server hostname; using fallback mode.');
  }

  const webhookUrl = (env.EMAIL_WEBHOOK_URL || '').trim();
  if (webhookUrl && isSafeWebhookUrl(webhookUrl)) {
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: payload.to,
          from: smtpFrom,
          subject: payload.subject,
          text: payload.text,
          html: payload.html,
        }),
      });
      if (res.ok) {
        return { sent: true, provider: 'webhook' };
      }
    } catch (err) {
      console.warn(
        `Webhook email delivery failed: ${err instanceof Error ? err.message : 'unknown'}`
      );
    }
  }

  return { sent: false, provider: 'none' };
}

export async function sendSmsDirect(
  payload: { to: string; body: string },
  env: Record<string, string | undefined> = process.env
): Promise<boolean> {
  const sid = (env.TWILIO_ACCOUNT_SID || '').trim();
  const token = (env.TWILIO_AUTH_TOKEN || '').trim();
  const from = (env.TWILIO_FROM_NUMBER || '').trim();
  if (!sid || !token || !from || !payload.to.trim()) {
    return false;
  }

  try {
    const authHeader = Buffer.from(`${sid}:${token}`).toString('base64');
    const params = new URLSearchParams({
      To: payload.to.trim(),
      From: from,
      Body: payload.body,
    });
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export function hasExternalMailerConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  const hasSmtp = Boolean(
    isValidSmtpHost(env.SMTP_HOST) &&
      (env.SMTP_USER || '').trim() &&
      (env.SMTP_PASS || '').trim()
  );
  const hasWebhook = Boolean(
    (env.EMAIL_WEBHOOK_URL || '').trim() &&
      isSafeWebhookUrl((env.EMAIL_WEBHOOK_URL || '').trim())
  );
  const hasTwilio = Boolean(
    (env.TWILIO_ACCOUNT_SID || '').trim() &&
      (env.TWILIO_AUTH_TOKEN || '').trim() &&
      (env.TWILIO_FROM_NUMBER || '').trim()
  );
  return hasSmtp || hasWebhook || hasTwilio;
}

export async function dispatchAuthOtpAndMessage(input: {
  userId: number | null;
  purpose: OtpPurpose;
  name: string;
  email: string;
  phone?: string | null;
  otp: string;
  preferredLang?: LanguageCode;
  role?: 'driver' | 'admin';
}): Promise<{
  deliveryMode: AuthMessagePreview['deliveryMode'];
  emailSent: boolean;
  smsSent: boolean;
  messagePreview: AuthMessagePreview;
}> {
  const built = buildAuthMessageContent({
    purpose: input.purpose,
    name: input.name,
    email: input.email,
    otp: input.otp,
    preferredLang: input.preferredLang,
    role: input.role,
  });

  const emailResult = await sendEmailDirect({
    to: input.email,
    subject: built.subject,
    text: built.text,
    html: built.html,
  });

  const smsSent =
    input.phone && input.phone.trim().length >= 8
      ? await sendSmsDirect({ to: input.phone, body: built.smsText })
      : false;

  const redactedText = built.text.replace(new RegExp(input.otp, 'g'), '••••••');
  const redactedSms = built.smsText.replace(new RegExp(input.otp, 'g'), '••••••');

  try {
    const db = getDb();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
       VALUES (?, 'in_app', ?, ?, 'sent', ?)`
    ).run(input.userId, built.subject, redactedText, now);

    db.prepare(
      `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
       VALUES (?, 'email', ?, ?, ?, ?)`
    ).run(input.userId, built.subject, redactedText, emailResult.sent ? 'sent' : 'skipped', now);

    if (input.phone && input.phone.trim().length >= 8) {
      db.prepare(
        `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
         VALUES (?, 'sms', ?, ?, ?, ?)`
      ).run(input.userId, built.subject, redactedSms, smsSent ? 'sent' : 'skipped', now);
    }
  } catch (err) {
    console.warn(
      `Notification log insert skipped: ${err instanceof Error ? err.message : 'unknown'}`
    );
  }

  const deliveryMode: AuthMessagePreview['deliveryMode'] =
    emailResult.sent || smsSent
      ? 'live'
      : process.env.NODE_ENV === 'production'
      ? 'unconfigured_mailer'
      : 'sandbox_preview';

  const channel: AuthMessagePreview['channel'] =
    input.phone && input.phone.trim().length >= 8 ? 'email_and_sms' : 'email';

  const messagePreview: AuthMessagePreview = {
    channel,
    recipientEmail: maskEmail(input.email),
    recipientPhone: maskPhone(input.phone),
    subject: built.subject,
    thankYouHeadline: built.thankYouHeadline,
    text: deliveryMode === 'sandbox_preview' ? built.text : redactedText,
    smsText:
      input.phone && input.phone.trim().length >= 8
        ? deliveryMode === 'sandbox_preview'
          ? built.smsText
          : redactedSms
        : null,
    otpPreview: deliveryMode === 'sandbox_preview' ? input.otp : undefined,
    deliveryMode,
  };

  return {
    deliveryMode,
    emailSent: emailResult.sent,
    smsSent,
    messagePreview,
  };
}
