import { resolve } from 'node:path';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { AppError } from './platform/errors.js';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Env } from './config/env.js';
import { AuthService } from './modules/authentication/auth.service.js';
import { authRouter } from './modules/authentication/auth.routes.js';
import {
  GoogleAuthService,
  GoogleIdTokenVerifier,
  type GoogleVerifier,
} from './modules/authentication/google.service.js';
import { crewRouter } from './modules/crew/crew.routes.js';
import { CrewService } from './modules/crew/crew.service.js';
import { MaintenanceService } from './modules/crew/maintenance.service.js';
import { MonimeGateway, type PaymentGateway } from './modules/payment/gateway.js';
import { deriveTicketKey } from './modules/ticket/ticket-core.js';
import { ticketRouter } from './modules/ticket/ticket.routes.js';
import { TicketService } from './modules/ticket/ticket.service.js';
import { ComplaintService } from './modules/complaint/complaint.service.js';
import { complaintRouter } from './modules/complaint/complaint.routes.js';
import { RecruitmentService } from './modules/recruitment/recruitment.service.js';
import { salaryRouter } from './modules/salary/salary.routes.js';
import { SalaryService } from './modules/salary/salary.service.js';
import { recruitmentRouter } from './modules/recruitment/recruitment.routes.js';
import { FileService } from './modules/files/file.service.js';
import { devFilesRouter, fileRouter } from './modules/files/file.routes.js';
import { randomBytes } from 'node:crypto';
import { deriveSubkey } from './platform/crypto.js';
import { idempotency } from './platform/idempotency.js';
import { LocalDiskStorage, R2Storage, type FileStorage } from './platform/storage.js';
import { reportRouter } from './modules/report/report.routes.js';
import { ReportService } from './modules/report/report.service.js';
import { InboxService } from './modules/notifications/inbox.service.js';
import { inboxRouter } from './modules/notifications/inbox.routes.js';
import { CloudinaryStorage, parseCloudinaryUrl } from './platform/cloudinary.js';
import { OtpService } from './modules/authentication/otp.service.js';
import type { SmsSender } from './platform/sms.js';
import { passengerRouter } from './modules/passenger/passenger.routes.js';
import { PassengerService } from './modules/passenger/passenger.service.js';
import { PaymentService } from './modules/payment/payment.service.js';
import { paymentRouter, webhookRouter } from './modules/payment/payment.routes.js';
import {
  MaintenanceModeService,
  maintenanceGate,
  maintenanceRouter,
} from './modules/platform-settings/maintenance.js';
import { bookingRouter } from './modules/booking/booking.routes.js';
import { BookingService } from './modules/booking/booking.service.js';
import { CalendarService } from './modules/catalog/calendar.service.js';
import { catalogRouter } from './modules/catalog/catalog.routes.js';
import { DispatchService } from './modules/catalog/dispatch.service.js';
import { dispatchRouter } from './modules/catalog/dispatch.routes.js';
import { SeatLayoutService } from './modules/catalog/seatlayout.service.js';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { FleetService } from './modules/catalog/fleet.service.js';
import { ScheduleService } from './modules/catalog/schedule.service.js';
import { MembershipService } from './modules/tenants/membership.service.js';
import { PlatformReportService } from './modules/report/platform-report.service.js';
import { PlatformAuditService } from './modules/audit/platform-audit.service.js';
import { BrandingService } from './modules/branding/branding.service.js';
import { brandingRouter } from './modules/branding/branding.routes.js';
import { BackupService } from './modules/backup/backup.service.js';
import { dataRouter } from './modules/data/data.routes.js';
import { backupRouter } from './modules/backup/backup.routes.js';
import { platformEmailRouter } from './modules/notifications/platform-email.routes.js';
import { passengerRoleGuard } from './modules/tenants/tenant.guards.js';
import { platformRouter } from './modules/tenants/platform.routes.js';
import { RoleService } from './modules/tenants/role.service.js';
import { TenantService } from './modules/tenants/tenant.service.js';
import { tenantRouter } from './modules/tenants/tenant.routes.js';
import { MfaService } from './modules/authentication/mfa.service.js';
import {
  gateLogout,
  platformGate,
  PlatformGateService,
  registerGates,
} from './modules/platform-gate/gate.js';
import { gateRouter } from './modules/platform-gate/gate.routes.js';
import { originGuard, sessionLoader } from './modules/authentication/session.middleware.js';
import { SecretBox } from './platform/secretbox.js';
import type { Mailer } from './modules/notifications/mailer.js';
import type { Db } from './platform/db.js';
import type { RateLimitStoreFactory } from './platform/redis.js';
import { healthRouter, type ReadinessCheck } from './modules/health/health.routes.js';
import { mountWeb, siblingSiteDir } from './web-static.js';
import { buildSubscriptionServices } from './modules/subscription/factory.js';
import { subscriptionRouter } from './modules/subscription/subscription.routes.js';
import { inquiryRouter } from './modules/inquiry/inquiry.routes.js';
import { InquiryService } from './modules/inquiry/inquiry.service.js';
import { feedbackRouter } from './modules/inquiry/feedback.routes.js';
import { FeedbackService } from './modules/inquiry/feedback.service.js';
import { errorHandler, notFoundHandler, requestId } from './platform/http.js';
import { mountApiDocs } from './openapi/docs.js';
import { Router, routesOf, type RouteInfo } from './platform/router.js';

export interface AppDeps {
  env: Env;
  logger: Logger;
  readinessChecks?: ReadinessCheck[];
  db?: Db;
  mailer?: Mailer;
  /** Override for tests; otherwise built from GOOGLE_CLIENT_ID. */
  googleVerifier?: GoogleVerifier;
  /** Shared (Redis) rate-limit counters; in-memory counters are used when omitted. */
  rateLimitStores?: RateLimitStoreFactory;
  /** Override for tests; otherwise Monime over HTTPS. */
  paymentGateway?: PaymentGateway;
  /** Override for tests; otherwise R2 or a development directory, or uploads are off. */
  storage?: FileStorage;
  /** How sign-up codes are sent. Without it, sign-up and sign-in by phone number are off. */
  sms?: SmsSender;
}

export function createApp({
  env,
  logger,
  readinessChecks = [],
  db,
  mailer,
  googleVerifier,
  rateLimitStores,
  paymentGateway,
  storage,
  sms,
}: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  if (env.NODE_ENV === 'production') app.set('trust proxy', 1);

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).id,
      customProps: (req) => ({ requestId: (req as express.Request).id }),
      serializers: {
        req: (req) => ({
          id: req.id,
          method: req.method,
          url: req.url?.split('?')[0]?.replace(/^\/[A-Za-z0-9]{32}(?=\/|$)/, '/[gate]'),
        }),
      },
    }),
  );
  // Google's sign-in window talks back to this page, which the default same-origin policy would cut off
  // (the window opens blank): popups opened by this page are allowed to keep their link to it.
  app.use(helmet({ crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' } }));
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || env.CORS_ORIGINS.includes(origin)),
      credentials: true,
    }),
  );
  // The raw bytes are kept for webhook signature verification (re-serialised JSON would differ).
  const keepRaw = (req: unknown, _res: unknown, buf: Buffer) => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
  };
  const jsonSmall = express.json({ limit: '100kb', verify: keepRaw });
  // Platform e-mail carries attachments (4 MB, a third larger once encoded); only that route may.
  const jsonLarge = express.json({ limit: '7mb', verify: keepRaw });
  app.use((req, res, next) =>
    req.path === '/api/v1/platform/email' && /(^|;\s*)sid=/.test(req.headers.cookie ?? '')
      ? jsonLarge(req, res, next)
      : jsonSmall(req, res, next),
  );
  app.use(cookieParser());

  const health = healthRouter(readinessChecks);
  app.use('/health', health);

  const v1 = Router();
  v1.use(originGuard(env));
  // Nothing signed-in is kept by the browser or a proxy (so Back after sign-out cannot show it).
  // Routes that are meant to be cached (logos, public lists) set their own header afterwards.
  v1.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Flood control for the whole API: generous for real use (a busy dispatcher), hard on scripts.
  // Reads and writes are counted apart, and the limit holds across instances when Redis is set.
  const flood = (name: string, windowMs: number, max: number, writes: boolean) =>
    rateLimit({
      windowMs,
      limit: max * env.RATE_LIMIT_SCALE,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: (req) => (req.method === 'GET' || req.method === 'HEAD') === writes,
      ...(rateLimitStores ? { store: rateLimitStores(`api:${name}`) } : {}),
      passOnStoreError: true,
      handler: (_req, _res, next) =>
        next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please slow down a little.')),
    });
  v1.use(flood('read', 60_000, 900, false));
  v1.use(flood('write', 60_000, 240, true));
  if (db && mailer) {
    const box = env.MFA_ENCRYPTION_KEY ? new SecretBox(env.MFA_ENCRYPTION_KEY) : undefined;
    const mfa = box ? new MfaService(db, box, 'NTS Transport') : undefined;
    const otp = sms
      ? new OtpService(
          db,
          sms,
          env.MFA_ENCRYPTION_KEY ? deriveSubkey(env.MFA_ENCRYPTION_KEY, 'otp') : randomBytes(32),
          {
            onSendError: (err) =>
              logger.warn({ err: err.message }, 'sign-up text could not be sent'),
          },
        )
      : undefined;
    const emailCodes = new OtpService(
      db,
      { send: () => Promise.reject(new Error('e-mail codes are not texted')) },
      env.MFA_ENCRYPTION_KEY ? deriveSubkey(env.MFA_ENCRYPTION_KEY, 'otp-email') : randomBytes(32),
    );
    const auth = new AuthService(db, mailer, env.APP_URL, mfa, undefined, otp, emailCodes);
    const features: {
      fileUploads: boolean;
      phoneSignup: boolean;
      googleClientId: string | null;
    } = { fileUploads: false, phoneSignup: otp !== undefined, googleClientId: null };
    v1.get('/features', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json(features);
    });
    const verifier =
      googleVerifier ??
      (env.GOOGLE_CLIENT_ID ? new GoogleIdTokenVerifier(env.GOOGLE_CLIENT_ID) : undefined);
    const google = verifier ? new GoogleAuthService(db, auth, verifier) : undefined;
    // The client ID is public (it is in the page Google shows); the browser needs it to draw the button.
    if (verifier && env.GOOGLE_CLIENT_ID) features.googleClientId = env.GOOGLE_CLIENT_ID;
    v1.use(sessionLoader(auth, env));
    // The platform area's secret address: its own doors, sign-out revocation, and the gate itself.
    const gates = new PlatformGateService(db, {
      ttlMinutes: env.PLATFORM_GATE_TTL_MIN,
      sessionHours: env.PLATFORM_GATE_SESSION_HOURS,
      key: env.MFA_ENCRYPTION_KEY ?? 'platform-gate',
    });
    registerGates(gates);
    v1.use(gateRouter(gates, env));
    {
      const revoke = gateLogout(gates);
      v1.use('/auth/logout', (req, res, next) =>
        req.method === 'POST' ? revoke(req, res, next) : next(),
      );
    }
    v1.use('/platform', platformGate(gates));
    // A write sent twice (double click, retry on a slow link) runs once and gets the same answer.
    v1.use(idempotency());
    // Passenger features belong to the Passenger role: staff acting as a company role switch first.
    v1.use(['/passenger', '/applicant'], passengerRoleGuard(db));
    // Maintenance switch: its own endpoints first, then the gate in front of everything else.
    const maintenance = new MaintenanceModeService(db, logger);
    v1.use(maintenanceRouter(db, maintenance));
    v1.use(maintenanceGate(maintenance));
    // Credentials, codes and recovery codes pass through here: never cache.
    v1.use('/auth', (_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      next();
    });
    v1.use(
      '/auth',
      authRouter({ auth, db, env, mfa, google, phone: otp !== undefined, rateLimitStores }),
    );

    const tenants = new TenantService(db);
    const members = new MembershipService(db, mailer, env.APP_URL);
    v1.use(tenantRouter({ db, tenants, members, roles: new RoleService(db) }));
    v1.use(brandingRouter(db, new BrandingService(db)));
    v1.use(platformEmailRouter(db, mailer));
    v1.use(backupRouter(db, new BackupService(db)));
    v1.use(dataRouter(db));
    v1.use(
      '/platform',
      platformRouter(
        db,
        tenants,
        new PlatformReportService(db),
        members,
        new PlatformAuditService(db),
      ),
    );
    v1.use(
      catalogRouter({
        db,
        catalog: new CatalogService(db),
        fleet: new FleetService(db),
        schedules: new ScheduleService(db),
      }),
    );
    v1.use(
      dispatchRouter({
        db,
        calendar: new CalendarService(db),
        layouts: new SeatLayoutService(db),
        dispatch: new DispatchService(db),
      }),
    );
    v1.use(bookingRouter({ db, bookings: new BookingService(db) }));
    v1.use(inboxRouter({ inbox: new InboxService(db) }));
    if (box) {
      const payments = new PaymentService(
        db,
        box,
        paymentGateway ?? new MonimeGateway(env.MONIME_API_BASE),
        { appUrl: env.APP_URL, apiUrl: env.API_URL },
      );
      const tickets = new TicketService(db, deriveTicketKey(env.MFA_ENCRYPTION_KEY as string));
      v1.use(ticketRouter({ db, tickets }));
      v1.use(complaintRouter({ db, complaints: new ComplaintService(db), env, rateLimitStores }));
      v1.use(reportRouter({ db, reports: new ReportService(db) }));
      v1.use(
        recruitmentRouter({
          db,
          recruitment: new RecruitmentService(db, mailer, env.APP_URL),
          env,
          rateLimitStores,
        }),
      );
      const fileStorage: FileStorage | undefined =
        storage ??
        (env.CLOUDINARY_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET
          ? new CloudinaryStorage({
              cloudName: env.CLOUDINARY_NAME,
              apiKey: env.CLOUDINARY_API_KEY,
              apiSecret: env.CLOUDINARY_API_SECRET,
            })
          : undefined) ??
        (env.CLOUDINARY_URL
          ? new CloudinaryStorage(parseCloudinaryUrl(env.CLOUDINARY_URL))
          : undefined) ??
        (env.R2_BUCKET && env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY
          ? new R2Storage({
              accountId: env.R2_ACCOUNT_ID,
              accessKeyId: env.R2_ACCESS_KEY_ID,
              secretAccessKey: env.R2_SECRET_ACCESS_KEY,
              bucket: env.R2_BUCKET,
            })
          : env.STORAGE_DEV_DIR && env.NODE_ENV !== 'production'
            ? new LocalDiskStorage(
                resolve(env.STORAGE_DEV_DIR),
                deriveSubkey(env.MFA_ENCRYPTION_KEY as string, 'dev-files'),
                env.API_URL,
              )
            : undefined);
      features.fileUploads = fileStorage !== undefined;
      if (fileStorage) {
        v1.use(fileRouter({ db, files: new FileService(db, fileStorage), env, rateLimitStores }));
        if (fileStorage instanceof LocalDiskStorage) v1.use(devFilesRouter(fileStorage));
      }
      v1.use(paymentRouter({ db, payments }));
      v1.use(
        passengerRouter({
          passenger: new PassengerService(db, new BookingService(db), payments, tickets),
          env,
          rateLimitStores,
        }),
      );
      v1.use(webhookRouter({ payments }));
    }
    v1.use(salaryRouter({ db, salary: new SalaryService(db) }));
    {
      const sv = buildSubscriptionServices(
        db,
        paymentGateway ?? new MonimeGateway(env.MONIME_API_BASE),
        mailer,
        env,
      );
      v1.use(subscriptionRouter({ db, ...sv, env, rateLimitStores }));
    }
    v1.use(
      feedbackRouter({
        db,
        feedback: new FeedbackService(db, mailer, env.CONTACT_INBOX_EMAIL),
        env,
        rateLimitStores,
      }),
    );
    v1.use(
      inquiryRouter({
        db,
        inquiries: new InquiryService(db, mailer, env.CONTACT_INBOX_EMAIL),
        env,
        rateLimitStores,
      }),
    );
    v1.use(
      crewRouter({
        db,
        crew: new CrewService(db, members),
        maintenance: new MaintenanceService(db),
      }),
    );
  }
  // Further feature modules are mounted here phase by phase.
  if (env.API_DOCS_ENABLED ?? env.NODE_ENV !== 'production') mountApiDocs(app, v1);
  app.use('/api/v1', v1);
  if (env.WEB_DIST_DIR)
    mountWeb(app, env.WEB_DIST_DIR, env.SITE_DIST_DIR ?? siblingSiteDir(env.WEB_DIST_DIR));
  // Every registered route with its full path: the API documentation is generated from, and
  // tested against, this table so the two cannot drift apart.
  app.locals.routeTable = [
    ...routesOf(health).map((r) => ({ ...r, path: `/health${r.path}` })),
    ...routesOf(v1).map((r) => ({ ...r, path: `/api/v1${r.path}` })),
  ] satisfies RouteInfo[];

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
