-- Migration: tools and attachments kept with each machine. Idempotent.
--
-- A piling rig works with expensive tools (kelly bar, augers, drilling
-- buckets, casing, chisels, tremie pipes) that travel with it and sometimes
-- go missing. equipment_tools is one row per tool: which machine it is with
-- (none = in the yard), its value, and whether it is ok, missing, written off
-- as lost, or scrapped. A tool written off is charged to the site where it
-- went missing.
-- equipment_tool_events is each tool's history (added, checked, missing,
-- found, written off, moved), which the daily progress report reads.

CREATE TABLE IF NOT EXISTS "equipment_tools" (
    "id" UUID PRIMARY KEY,
    "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
    "equipment_id" UUID REFERENCES "equipment"("id") ON DELETE SET NULL,
    "name" VARCHAR(255) NOT NULL,
    "tool_type" VARCHAR(100),
    "size" VARCHAR(50),
    "tag_number" VARCHAR(100),
    "value" NUMERIC(14, 2) NOT NULL DEFAULT 0,
    "status" VARCHAR(20) NOT NULL DEFAULT 'ok',
    "missing_since" DATE,
    "missing_at_project_id" UUID REFERENCES "projects"("id") ON DELETE SET NULL,
    "lost_on" DATE,
    "last_checked_on" DATE,
    "notes" TEXT,
    "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "ix_equipment_tools_company" ON "equipment_tools" ("company_id");
CREATE INDEX IF NOT EXISTS "ix_equipment_tools_equipment" ON "equipment_tools" ("equipment_id");
CREATE INDEX IF NOT EXISTS "ix_equipment_tools_missing_site" ON "equipment_tools" ("missing_at_project_id");

CREATE TABLE IF NOT EXISTS "equipment_tool_events" (
    "id" UUID PRIMARY KEY,
    "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
    "tool_id" UUID NOT NULL REFERENCES "equipment_tools"("id") ON DELETE CASCADE,
    "event" VARCHAR(20) NOT NULL,
    "event_date" DATE NOT NULL,
    "equipment_id" UUID REFERENCES "equipment"("id") ON DELETE SET NULL,
    "project_id" UUID REFERENCES "projects"("id") ON DELETE SET NULL,
    "note" TEXT,
    "created_by" VARCHAR(255),
    "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "ix_equipment_tool_events_tool" ON "equipment_tool_events" ("tool_id");
CREATE INDEX IF NOT EXISTS "ix_equipment_tool_events_company_day" ON "equipment_tool_events" ("company_id", "event_date");

ALTER TABLE IF EXISTS "equipment_tools" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "equipment_tools" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "equipment_tools_tenant_scoped" ON "equipment_tools";
CREATE POLICY "equipment_tools_tenant_scoped" ON "equipment_tools"
  FOR ALL TO authenticated
  USING (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()))
  WITH CHECK (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()));

ALTER TABLE IF EXISTS "equipment_tool_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "equipment_tool_events" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "equipment_tool_events_tenant_scoped" ON "equipment_tool_events";
CREATE POLICY "equipment_tool_events_tenant_scoped" ON "equipment_tool_events"
  FOR ALL TO authenticated
  USING (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()))
  WITH CHECK (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()));
