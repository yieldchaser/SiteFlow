-- Migration: worker logins. Idempotent.
--
-- staff_employees.user_id links a staff record to the login that person uses to
-- mark their own attendance and leave. One login per person per company.

ALTER TABLE "staff_employees" ADD COLUMN IF NOT EXISTS "user_id" UUID;

-- The app adds missing columns at start-up without their foreign key, so the
-- key is added on its own rather than with the column.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_staff_employees_user_id') THEN
        ALTER TABLE "staff_employees"
            ADD CONSTRAINT "fk_staff_employees_user_id"
            FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE SET NULL;
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "ux_staff_employees_company_user"
    ON "staff_employees" ("company_id", "user_id") WHERE "user_id" IS NOT NULL;

-- Every company gets the Worker role. A company that already made a role with
-- this name keeps its own.
INSERT INTO "company_roles" ("id", "company_id", "role_name", "permissions", "created_at")
SELECT gen_random_uuid(), c."id", 'Worker', '{"self:only": true}'::jsonb, now()
FROM "companies" c
WHERE NOT EXISTS (
    SELECT 1 FROM "company_roles" r
    WHERE r."company_id" = c."id" AND lower(trim(r."role_name")) = 'worker'
);
