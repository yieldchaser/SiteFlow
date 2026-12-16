-- Migration: retention money and deposits carried in from Tally. Idempotent.
--
-- Tally keeps retention and deposits in their own ledger groups (Retention
-- Money Receivable, Security Deposit Payable, Deposits (Asset)). One row per
-- ledger, company-wide, with how much has since been received back / paid out.

CREATE TABLE IF NOT EXISTS "retention_deposit_balances" (
    "id" UUID PRIMARY KEY,
    "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
    "kind" VARCHAR(30) NOT NULL,
    "ledger_name" VARCHAR(255) NOT NULL,
    "party_name" VARCHAR(255) NOT NULL,
    "amount" NUMERIC(18, 2) NOT NULL,
    "settled_amount" NUMERIC(18, 2) NOT NULL DEFAULT 0,
    "settled_on" DATE,
    "source" VARCHAR(100) NOT NULL DEFAULT 'Manual',
    "notes" TEXT,
    "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "ix_retention_deposit_balances_company" ON "retention_deposit_balances" ("company_id");
CREATE UNIQUE INDEX IF NOT EXISTS "ux_retention_deposit_balances_ledger" ON "retention_deposit_balances" ("company_id", "source", "ledger_name");

ALTER TABLE IF EXISTS "retention_deposit_balances" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "retention_deposit_balances" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "retention_deposit_balances_tenant_scoped" ON "retention_deposit_balances";
CREATE POLICY "retention_deposit_balances_tenant_scoped" ON "retention_deposit_balances"
  FOR ALL TO authenticated
  USING (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()))
  WITH CHECK (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()));
