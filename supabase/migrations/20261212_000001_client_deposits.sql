-- Migration: security deposits and EMD lodged with clients. Idempotent.
--
-- A piling subcontractor lodges a security deposit or EMD with the client
-- (Godrej, Adani and so on) for a site. client_deposits is one row per
-- deposit: how much, when, what for, whether it comes back, and how much has
-- been refunded so far. Retention held back from running bills is not stored
-- here; it already lives on transaction_deductions.

CREATE TABLE IF NOT EXISTS "client_deposits" (
    "id" UUID PRIMARY KEY,
    "company_id" UUID NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
    "project_id" UUID NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
    "client_name" VARCHAR(255) NOT NULL,
    "deposit_type" VARCHAR(50) NOT NULL DEFAULT 'Security Deposit',
    "amount" NUMERIC(18, 2) NOT NULL,
    "deposit_date" DATE NOT NULL,
    "purpose" VARCHAR(500),
    "reference" VARCHAR(255),
    "refundable" BOOLEAN NOT NULL DEFAULT TRUE,
    "refund_due_date" DATE,
    "refunded_amount" NUMERIC(18, 2) NOT NULL DEFAULT 0,
    "refunded_on" DATE,
    "notes" TEXT,
    "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "ix_client_deposits_company" ON "client_deposits" ("company_id");
CREATE INDEX IF NOT EXISTS "ix_client_deposits_project" ON "client_deposits" ("project_id");
