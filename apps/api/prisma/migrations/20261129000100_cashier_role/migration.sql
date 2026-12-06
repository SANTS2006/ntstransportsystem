-- The 'Cashier (POS)' role sells tickets at the terminal. New companies get it when they are
-- created; add it to the companies that already exist (idempotent).
SELECT set_config('app.platform', 'on', true);

INSERT INTO "roles" ("tenant_id", "key", "name", "is_system")
SELECT t."id", 'cashier', 'Cashier (POS)', false FROM "tenants" t
WHERE NOT EXISTS (SELECT 1 FROM "roles" r WHERE r."tenant_id" = t."id" AND r."key" = 'cashier');

INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p.perm FROM "roles" r
CROSS JOIN (VALUES ('route.read'), ('trip.read'), ('booking.read'), ('booking.manage'), ('payment.collect')) AS p(perm)
WHERE r."key" = 'cashier'
ON CONFLICT DO NOTHING;
