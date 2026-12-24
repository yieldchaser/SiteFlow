-- Migration: client_deposits was created without row security. Same policy as
-- every other company table. Idempotent.

ALTER TABLE IF EXISTS "client_deposits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "client_deposits" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "client_deposits_tenant_scoped" ON "client_deposits";
CREATE POLICY "client_deposits_tenant_scoped" ON "client_deposits"
  FOR ALL TO authenticated
  USING (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()))
  WITH CHECK (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()));
