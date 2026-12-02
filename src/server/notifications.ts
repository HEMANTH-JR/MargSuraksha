import { getDb } from './db';
import { isSafeWebhookUrl, isValidSmtpHost, sendEmailDirect, sendSmsDirect } from './messaging';

export interface NotificationDispatchInput {
  userId: number | null;
  title: string;
  body: string;
  phone?: string | null;
  email?: string | null;
  sendSms?: boolean;
  sendEmail?: boolean;
}

export async function dispatchSafetyNotification(
  input: NotificationDispatchInput
): Promise<{ inAppLogged: boolean; smsStatus: string; emailStatus: string }> {
  const db = getDb();
  const now = new Date().toISOString();

  // Always record the in-app notification
  db.prepare(
    `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
     VALUES (?, 'in_app', ?, ?, 'sent', ?)`
  ).run(input.userId, input.title, input.body, now);

  let smsStatus: 'sent' | 'skipped' | 'failed' = 'skipped';
  if (input.sendSms && input.phone) {
    const hasTwilio = Boolean(
      process.env.TWILIO_ACCOUNT_SID &&
        process.env.TWILIO_AUTH_TOKEN &&
        process.env.TWILIO_FROM_NUMBER
    );
    if (hasTwilio) {
      const ok = await sendSmsDirect({
        to: input.phone,
        body: `${input.title}: ${input.body}`,
      });
      smsStatus = ok ? 'sent' : 'failed';
    }

    db.prepare(
      `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
       VALUES (?, 'sms', ?, ?, ?, ?)`
    ).run(input.userId, input.title, input.body, smsStatus, now);
  }

  let emailStatus: 'sent' | 'skipped' | 'failed' = 'skipped';
  if (input.sendEmail && input.email) {
    const hasEmailProvider = Boolean(
      (isValidSmtpHost(process.env.SMTP_HOST) &&
        process.env.SMTP_USER &&
        process.env.SMTP_PASS) ||
        isSafeWebhookUrl(process.env.EMAIL_WEBHOOK_URL || '')
    );
    if (hasEmailProvider) {
      const result = await sendEmailDirect({
        to: input.email,
        subject: input.title,
        text: input.body,
      });
      emailStatus = result.sent ? 'sent' : 'failed';
    }

    db.prepare(
      `INSERT INTO notifications (user_id, channel, title, body, status, created_at)
       VALUES (?, 'email', ?, ?, ?, ?)`
    ).run(input.userId, input.title, input.body, emailStatus, now);
  }

  return { inAppLogged: true, smsStatus, emailStatus };
}
