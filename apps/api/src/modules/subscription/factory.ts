import type { Env } from '../../config/env.js';
import type { Db } from '../../platform/db.js';
import type { Mailer } from '../notifications/mailer.js';
import type { PaymentGateway } from '../payment/gateway.js';
import { FinanceService } from './finance.service.js';
import { PlanService } from './plan.service.js';
import { SubscriptionService } from './subscription.service.js';

/** The subscription services, wired the same way for the web server and the background worker. */
export function buildSubscriptionServices(
  db: Db,
  gateway: PaymentGateway,
  mailer: Mailer | undefined,
  env: Pick<
    Env,
    | 'APP_URL'
    | 'PLATFORM_MONIME_SPACE_ID'
    | 'PLATFORM_MONIME_TOKEN'
    | 'PLATFORM_MONIME_WEBHOOK_SECRET'
  >,
) {
  const platformMonime =
    env.PLATFORM_MONIME_SPACE_ID && env.PLATFORM_MONIME_TOKEN && env.PLATFORM_MONIME_WEBHOOK_SECRET
      ? {
          spaceId: env.PLATFORM_MONIME_SPACE_ID,
          token: env.PLATFORM_MONIME_TOKEN,
          webhookSecret: env.PLATFORM_MONIME_WEBHOOK_SECRET,
        }
      : undefined;
  return {
    plans: new PlanService(db, mailer),
    subs: new SubscriptionService(db, gateway, mailer, { appUrl: env.APP_URL, platformMonime }),
    finance: new FinanceService(db),
  };
}
