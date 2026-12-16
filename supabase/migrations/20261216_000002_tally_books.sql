-- Migration: read-only mirror of the Tally books (all ledgers + every voucher). Idempotent.
--
-- VCPL keeps its accounts in TallyPrime. SiteFlow already brings in parties,
-- banks and retention; this mirrors the rest so the whole set of books
-- (trial balance, day book, any ledger) can be read inside SiteFlow. It is a
-- copy only: nothing here feeds SiteFlow bills or balances, so nothing is
-- counted twice. `source` names the Tally company (Mumbai / Goa / Gujarat).

CREATE TABLE IF NOT EXISTS "tally_book_ledgers" (
    "id" UUID PRIMARY KEY,
    "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
    "source" VARCHAR(100) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "parent" VARCHAR(255),
    "primary_group" VARCHAR(255),
    "nature" VARCHAR(30),
    "period_start" DATE,
    "opening_balance" NUMERIC(18, 2) NOT NULL DEFAULT 0,
    "closing_balance" NUMERIC(18, 2) NOT NULL DEFAULT 0,
    "gstin" VARCHAR(20),
    "pan" VARCHAR(20),
    "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "ux_tally_book_ledgers_name" ON "tally_book_ledgers" ("company_id", "source", "name");
CREATE INDEX IF NOT EXISTS "ix_tally_book_ledgers_company_id" ON "tally_book_ledgers" ("company_id");

CREATE TABLE IF NOT EXISTS "tally_book_vouchers" (
    "id" UUID PRIMARY KEY,
    "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
    "source" VARCHAR(100) NOT NULL,
    "guid" VARCHAR(120) NOT NULL,
    "voucher_date" DATE NOT NULL,
    "voucher_type" VARCHAR(100),
    "voucher_number" VARCHAR(100),
    "party" VARCHAR(255),
    "narration" TEXT,
    "reference" VARCHAR(255),
    "amount" NUMERIC(18, 2) NOT NULL DEFAULT 0,
    "items" TEXT,
    "cancelled" BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ux_tally_book_vouchers_guid" ON "tally_book_vouchers" ("company_id", "source", "guid");
CREATE INDEX IF NOT EXISTS "ix_tally_book_vouchers_date" ON "tally_book_vouchers" ("company_id", "source", "voucher_date");

CREATE TABLE IF NOT EXISTS "tally_book_entries" (
    "id" UUID PRIMARY KEY,
    "voucher_id" UUID NOT NULL REFERENCES "tally_book_vouchers"("id") ON DELETE CASCADE,
    "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
    "source" VARCHAR(100) NOT NULL,
    "ledger" VARCHAR(255) NOT NULL,
    "amount" NUMERIC(18, 2) NOT NULL
);
CREATE INDEX IF NOT EXISTS "ix_tally_book_entries_voucher_id" ON "tally_book_entries" ("voucher_id");
CREATE INDEX IF NOT EXISTS "ix_tally_book_entries_ledger" ON "tally_book_entries" ("company_id", "source", "ledger");

ALTER TABLE IF EXISTS "tally_book_ledgers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "tally_book_ledgers" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tally_book_ledgers_tenant_scoped" ON "tally_book_ledgers";
CREATE POLICY "tally_book_ledgers_tenant_scoped" ON "tally_book_ledgers"
  FOR ALL TO authenticated
  USING (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()))
  WITH CHECK (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()));

ALTER TABLE IF EXISTS "tally_book_vouchers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "tally_book_vouchers" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tally_book_vouchers_tenant_scoped" ON "tally_book_vouchers";
CREATE POLICY "tally_book_vouchers_tenant_scoped" ON "tally_book_vouchers"
  FOR ALL TO authenticated
  USING (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()))
  WITH CHECK (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()));

ALTER TABLE IF EXISTS "tally_book_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS "tally_book_entries" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tally_book_entries_tenant_scoped" ON "tally_book_entries";
CREATE POLICY "tally_book_entries_tenant_scoped" ON "tally_book_entries"
  FOR ALL TO authenticated
  USING (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()))
  WITH CHECK (company_id IN (SELECT ct.company_id FROM company_team ct WHERE ct.user_id = auth.uid()));

-- RFQ number on a Purchase Order: which RFQ the PO was placed against, and the
-- vendor's own quotation number/date (printed on the PO like VCPL's paper PO).
ALTER TABLE IF EXISTS "purchase_orders" ADD COLUMN IF NOT EXISTS "rfq_id" UUID REFERENCES "rfqs"("id") ON DELETE SET NULL;
ALTER TABLE IF EXISTS "purchase_orders" ADD COLUMN IF NOT EXISTS "vendor_quote_ref" VARCHAR(255);
ALTER TABLE IF EXISTS "purchase_orders" ADD COLUMN IF NOT EXISTS "vendor_quote_date" DATE;
CREATE INDEX IF NOT EXISTS "ix_purchase_orders_rfq_id" ON "purchase_orders" ("rfq_id");
