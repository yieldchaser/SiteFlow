-- Migration: machine log book and machine photo. Idempotent.
--
-- equipment_daily_logs: one line per machine per day, the way a rig operator
-- writes it at site (hours worked, hour meter, worked / idle / breakdown).
-- A site's machine cost is the hours written here times the machine's rate,
-- instead of one number typed when the machine leaves the site.
-- equipment.photo_path: a photo of each machine.

ALTER TABLE "equipment" ADD COLUMN IF NOT EXISTS "photo_path" VARCHAR(500);

CREATE TABLE IF NOT EXISTS "equipment_daily_logs" (
    "id" UUID PRIMARY KEY,
    "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
    "equipment_id" UUID NOT NULL REFERENCES "equipment"("id") ON DELETE CASCADE,
    "deployment_id" UUID REFERENCES "equipment_deployments"("id") ON DELETE SET NULL,
    "project_id" UUID NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
    "log_date" DATE NOT NULL,
    "hours_worked" NUMERIC(6, 2) NOT NULL DEFAULT 0,
    "meter_reading" NUMERIC(12, 2),
    "work_status" VARCHAR(20) NOT NULL DEFAULT 'worked',
    "remarks" TEXT,
    "created_by" VARCHAR(255),
    "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    CONSTRAINT "uq_equipment_daily_logs_machine_day" UNIQUE ("equipment_id", "log_date")
);

CREATE INDEX IF NOT EXISTS "ix_equipment_daily_logs_project_day" ON "equipment_daily_logs" ("project_id", "log_date");
CREATE INDEX IF NOT EXISTS "ix_equipment_daily_logs_deployment" ON "equipment_daily_logs" ("deployment_id");
CREATE INDEX IF NOT EXISTS "ix_equipment_daily_logs_company_day" ON "equipment_daily_logs" ("company_id", "log_date");

ALTER TABLE IF EXISTS "equipment_daily_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "equipment_daily_logs" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "equipment_daily_logs_tenant_scoped" ON "equipment_daily_logs";
CREATE POLICY "equipment_daily_logs_tenant_scoped" ON "equipment_daily_logs"
  FOR ALL TO authenticated
  USING (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()))
  WITH CHECK (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()));
