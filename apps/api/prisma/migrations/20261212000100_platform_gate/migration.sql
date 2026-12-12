CREATE TABLE "platform_gates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "secret_hash" TEXT NOT NULL,
    "issuer_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_reason" TEXT,
    "bound_user_id" UUID,
    "bound_at" TIMESTAMPTZ(6),
    CONSTRAINT "platform_gates_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "platform_gates_secret_hash_key" ON "platform_gates"("secret_hash");
CREATE INDEX "platform_gates_bound_user_id_idx" ON "platform_gates"("bound_user_id");
CREATE INDEX "platform_gates_expires_at_idx" ON "platform_gates"("expires_at");
CREATE INDEX "platform_gates_issuer_hash_idx" ON "platform_gates"("issuer_hash");

-- Not company data: no company column, only hashes. The application role may not read it from a
-- tenant context in any useful way, because it holds nothing but hashes.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nts_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "platform_gates" TO nts_app;
  END IF;
END $$;
