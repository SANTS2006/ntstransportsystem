-- Feedback from the platform website (tenant_id NULL) and from companies' own websites.
CREATE TABLE "feedback" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID,
    "rating" INTEGER NOT NULL,
    "message" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "status" "InquiryStatus" NOT NULL DEFAULT 'NEW',
    "handled_by" UUID,
    "handled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "feedback_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "feedback_tenant_id_status_created_at_idx" ON "feedback"("tenant_id", "status", "created_at" DESC);
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_chk" CHECK (
  "rating" BETWEEN 1 AND 5 AND char_length("message") BETWEEN 5 AND 3000
  AND ("name" IS NULL OR char_length("name") <= 120) AND ("email" IS NULL OR char_length("email") <= 254));

-- Anyone may send one. Platform scope reads all; a company reads only its own.
ALTER TABLE "feedback" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "feedback" FORCE ROW LEVEL SECURITY;
CREATE POLICY "feedback_insert" ON "feedback" FOR INSERT WITH CHECK (true);
CREATE POLICY "feedback_read" ON "feedback" FOR SELECT
  USING (app_is_platform() OR ("tenant_id" IS NOT NULL AND "tenant_id" = app_tenant_id()));
CREATE POLICY "feedback_update" ON "feedback" FOR UPDATE
  USING (app_is_platform() OR ("tenant_id" IS NOT NULL AND "tenant_id" = app_tenant_id()))
  WITH CHECK (app_is_platform() OR ("tenant_id" IS NOT NULL AND "tenant_id" = app_tenant_id()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nts_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "feedback" TO nts_app;
    REVOKE DELETE ON "feedback" FROM nts_app;
  END IF;
END $$;
