import './config/dotenv.js';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { BrandedMailer } from './modules/notifications/branded-mailer.js';
import { BrevoMailer } from './modules/notifications/brevo.mailer.js';
import { DevLogMailer, type Mailer } from './modules/notifications/mailer.js';
import { createDb } from './platform/db.js';
import { createLogger } from './platform/logger.js';
import { createRedis, redisRateLimitStores } from './platform/redis.js';
import { BrevoSms, DevLogSms, TwilioSms, type SmsSender } from './platform/sms.js';
import { startWorkers } from './workers.js';
import { buildSubscriptionServices } from './modules/subscription/factory.js';
import { MonimeGateway } from './modules/payment/gateway.js';

const env = loadEnv();
const logger = createLogger(env);

function buildMailer(): Mailer {
  if (env.BREVO_API_KEY && env.MAIL_FROM_EMAIL) {
    return new BrevoMailer({
      apiKey: env.BREVO_API_KEY,
      senderEmail: env.MAIL_FROM_EMAIL,
      senderName: env.MAIL_FROM_NAME,
    });
  }
  // loadEnv guarantees Brevo settings exist in production unless ALLOW_DEV_MAILER is set.
  logger.warn(
    env.NODE_ENV === 'production'
      ? 'ALLOW_DEV_MAILER is on: emails (with their links) are logged, NOT sent. Test deployments only.'
      : 'BREVO_API_KEY/MAIL_FROM_EMAIL not set: emails are logged, not sent (development only)',
  );
  return new DevLogMailer(logger);
}

/**
 * How sign-up codes are sent: Twilio when configured, else Brevo when BREVO_SMS_SENDER is set, else
 * only written to the log (development, or ALLOW_DEV_SMS), else phone sign-up is off. A real
 * provider always wins over ALLOW_DEV_SMS.
 */
function buildSms(): SmsSender | undefined {
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN) {
    return new TwilioSms({
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      from: env.TWILIO_FROM,
      messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID,
    });
  }
  if (env.BREVO_API_KEY && env.BREVO_SMS_SENDER) {
    logger.info('Sign-up codes are sent as text messages through Brevo');
    return new BrevoSms({ apiKey: env.BREVO_API_KEY, sender: env.BREVO_SMS_SENDER });
  }
  if (env.NODE_ENV !== 'production' || env.ALLOW_DEV_SMS) {
    logger.warn(
      env.NODE_ENV === 'production'
        ? 'ALLOW_DEV_SMS is on: sign-up codes are logged, NOT sent. Test deployments only.'
        : 'Twilio not configured: sign-up codes are logged, not sent (development only)',
    );
    return new DevLogSms(logger);
  }
  logger.info('No text-message provider configured: sign-up with a phone number is off');
  return undefined;
}

const db = env.DATABASE_URL ? createDb(env.DATABASE_URL) : undefined;
const sms = db ? buildSms() : undefined;
const redis = env.REDIS_URL ? createRedis(env.REDIS_URL) : undefined;
redis?.on('error', (err: Error) => logger.error({ err: err.message }, 'redis error'));

const readinessChecks = [
  ...(db ? [{ name: 'database', check: async () => void (await db.$queryRaw`SELECT 1`) }] : []),
  ...(redis ? [{ name: 'redis', check: async () => void (await redis.ping()) }] : []),
];
if (!db) logger.warn('DATABASE_URL not set: auth and data routes are disabled');
if (!redis) logger.warn('REDIS_URL not set: rate limits are per-instance, in memory');

const app = createApp({
  env,
  logger,
  readinessChecks,
  ...(db ? { db, mailer: new BrandedMailer(buildMailer(), db, env.APP_URL) } : {}),
  ...(sms ? { sms } : {}),
  ...(redis ? { rateLimitStores: redisRateLimitStores(redis) } : {}),
});

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'api listening');
});

// Background work: expire unpaid bookings, deliver passenger/staff emails from the outbox.
const stopWorkers = db
  ? startWorkers({
      db,
      mailer: new BrandedMailer(buildMailer(), db, env.APP_URL),
      appUrl: env.APP_URL,
      logger,
      subscriptions: buildSubscriptionServices(
        db,
        new MonimeGateway(env.MONIME_API_BASE),
        undefined,
        env,
      ).subs,
    })
  : () => undefined;

function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  stopWorkers();
  server.close(() => {
    void Promise.allSettled([db?.$disconnect(), redis?.quit()]).finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
