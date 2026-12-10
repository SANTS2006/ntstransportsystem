
-- CreateEnum
CREATE TYPE "PlanStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "BillingInterval" AS ENUM ('MONTHLY', 'ANNUAL');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('OPEN', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "SubPaymentStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "WithdrawalScope" AS ENUM ('PLATFORM', 'TENANT');

-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('REQUESTED', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'SLE',
    "status" "PlanStatus" NOT NULL DEFAULT 'ACTIVE',
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "max_users" INTEGER NOT NULL,
    "max_locations" INTEGER NOT NULL,
    "max_vehicles" INTEGER NOT NULL,
    "trial_days" INTEGER NOT NULL DEFAULT 14,
    "features" TEXT[],
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "archived_at" TIMESTAMPTZ(6),

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_prices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "plan_id" UUID NOT NULL,
    "interval" "BillingInterval" NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "previous_minor" INTEGER,
    "reason" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "tenant_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "interval" "BillingInterval" NOT NULL,
    "status" "SubscriptionStatus" NOT NULL,
    "price_minor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "trial_ends_at" TIMESTAMPTZ(6),
    "current_period_start" TIMESTAMPTZ(6),
    "current_period_end" TIMESTAMPTZ(6),
    "scheduled_plan_id" UUID,
    "scheduled_interval" "BillingInterval",
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "subscription_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "event" TEXT NOT NULL,
    "from_plan_id" UUID,
    "to_plan_id" UUID,
    "from_status" "SubscriptionStatus",
    "to_status" "SubscriptionStatus",
    "actor_user_id" UUID,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_invoices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "interval" "BillingInterval" NOT NULL,
    "period_start" TIMESTAMPTZ(6) NOT NULL,
    "period_end" TIMESTAMPTZ(6) NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'OPEN',
    "due_at" TIMESTAMPTZ(6) NOT NULL,
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "SubPaymentStatus" NOT NULL DEFAULT 'PENDING',
    "provider" TEXT NOT NULL DEFAULT 'MONIME',
    "provider_session_id" TEXT,
    "redirect_url" TEXT,
    "reference" TEXT NOT NULL,
    "last_error" TEXT,
    "confirmed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "withdrawals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "scope" "WithdrawalScope" NOT NULL,
    "tenant_id" UUID,
    "amount_minor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "WithdrawalStatus" NOT NULL DEFAULT 'REQUESTED',
    "destination" JSONB NOT NULL,
    "reference" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "external_reference" TEXT,
    "note" TEXT,
    "requested_by" UUID NOT NULL,
    "processed_by" UUID,
    "processed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "withdrawals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "plans_code_key" ON "plans"("code");

-- CreateIndex
CREATE INDEX "plan_prices_plan_id_interval_effective_from_idx" ON "plan_prices"("plan_id", "interval", "effective_from" DESC);

-- CreateIndex
CREATE INDEX "subscriptions_status_current_period_end_idx" ON "subscriptions"("status", "current_period_end");

-- CreateIndex
CREATE INDEX "subscriptions_plan_id_idx" ON "subscriptions"("plan_id");

-- CreateIndex
CREATE INDEX "subscription_history_tenant_id_created_at_idx" ON "subscription_history"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "subscription_invoices_number_key" ON "subscription_invoices"("number");

-- CreateIndex
CREATE INDEX "subscription_invoices_tenant_id_status_idx" ON "subscription_invoices"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_payments_reference_key" ON "subscription_payments"("reference");

-- CreateIndex
CREATE INDEX "subscription_payments_tenant_id_created_at_idx" ON "subscription_payments"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "subscription_payments_status_created_at_idx" ON "subscription_payments"("status", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "withdrawals_reference_key" ON "withdrawals"("reference");

-- CreateIndex
CREATE INDEX "withdrawals_scope_tenant_id_status_idx" ON "withdrawals"("scope", "tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "withdrawals_scope_tenant_id_idempotency_key_key" ON "withdrawals"("scope", "tenant_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "plan_prices" ADD CONSTRAINT "plan_prices_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_history" ADD CONSTRAINT "subscription_history_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "subscription_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---- Hand-written: data guards, row-level security, grants, new permissions -------------------------
SELECT set_config('app.platform', 'on', true);

ALTER TABLE "plans" ADD CONSTRAINT "plans_chk" CHECK (
  "code" ~ '^[a-z0-9][a-z0-9_-]{1,39}$' AND char_length(btrim("name")) BETWEEN 2 AND 80
  AND "max_users" BETWEEN 1 AND 100000 AND "max_locations" BETWEEN 1 AND 10000
  AND "max_vehicles" BETWEEN 1 AND 100000 AND "trial_days" BETWEEN 0 AND 365 AND "currency" ~ '^[A-Z]{3}$');
ALTER TABLE "plan_prices" ADD CONSTRAINT "plan_prices_chk" CHECK ("amount_minor" >= 0 AND "currency" ~ '^[A-Z]{3}$');
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_chk" CHECK ("price_minor" >= 0);
ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_chk" CHECK ("amount_minor" >= 0 AND "period_end" > "period_start");
-- One invoice per company per period and kind: a retried sweep cannot bill the same period twice.
CREATE UNIQUE INDEX "subscription_invoices_period_key" ON "subscription_invoices"("tenant_id", "kind", "period_start");
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_chk" CHECK ("amount_minor" >= 0);
-- A finished payment is confirmed exactly once.
CREATE UNIQUE INDEX "subscription_payments_one_success" ON "subscription_payments"("invoice_id") WHERE "status" = 'SUCCEEDED';
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_chk" CHECK (
  "amount_minor" > 0 AND (("scope" = 'PLATFORM' AND "tenant_id" IS NULL) OR ("scope" = 'TENANT' AND "tenant_id" IS NOT NULL)));
-- NULL tenant ids are distinct in a unique index, so the platform's idempotency keys need their own.
CREATE UNIQUE INDEX "withdrawals_platform_idem" ON "withdrawals"("idempotency_key") WHERE "scope" = 'PLATFORM';

-- Plans and prices: every signed-in company may read them, only platform scope may change them.
ALTER TABLE "plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "plans" FORCE ROW LEVEL SECURITY;
CREATE POLICY "plans_read" ON "plans" FOR SELECT USING (true);
CREATE POLICY "plans_write" ON "plans" FOR ALL USING (app_is_platform()) WITH CHECK (app_is_platform());
ALTER TABLE "plan_prices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "plan_prices" FORCE ROW LEVEL SECURITY;
CREATE POLICY "plan_prices_read" ON "plan_prices" FOR SELECT USING (true);
CREATE POLICY "plan_prices_write" ON "plan_prices" FOR ALL USING (app_is_platform()) WITH CHECK (app_is_platform());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscriptions','subscription_history','subscription_invoices','subscription_payments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING ("tenant_id" = app_tenant_id() OR app_is_platform()) WITH CHECK ("tenant_id" = app_tenant_id() OR app_is_platform())',
      t || '_isolation', t);
  END LOOP;
END $$;

-- Withdrawals: a company sees only its own; the platform's own (no tenant) are for platform scope.
ALTER TABLE "withdrawals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "withdrawals" FORCE ROW LEVEL SECURITY;
CREATE POLICY "withdrawals_isolation" ON "withdrawals"
  USING (app_is_platform() OR ("tenant_id" IS NOT NULL AND "tenant_id" = app_tenant_id()))
  WITH CHECK (app_is_platform() OR ("tenant_id" IS NOT NULL AND "tenant_id" = app_tenant_id()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nts_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "plans" TO nts_app;
    GRANT SELECT, INSERT, DELETE ON "plan_prices" TO nts_app;
    GRANT SELECT, INSERT, UPDATE ON "subscriptions", "subscription_invoices", "subscription_payments", "withdrawals" TO nts_app;
    GRANT SELECT, INSERT ON "subscription_history" TO nts_app;
  END IF;
END $$;

-- New permissions: billing for owners and administrators, business funds for owners and finance officers.
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", 'billing.manage' FROM "roles" r WHERE r."key" IN ('owner', 'admin')
ON CONFLICT DO NOTHING;
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", 'funds.manage' FROM "roles" r WHERE r."key" IN ('owner', 'finance_officer')
ON CONFLICT DO NOTHING;
