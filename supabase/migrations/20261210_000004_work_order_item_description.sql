-- Migration: a work order line can say what the work is. Idempotent.
--
-- A piling subcontract is priced per running metre of boring or per pile,
-- often with no BOQ line or schedule task to point at. A line with neither
-- carried only a quantity and a rate, so nobody could tell what it paid for.

ALTER TABLE "work_order_items" ADD COLUMN IF NOT EXISTS "description" TEXT;
ALTER TABLE "work_order_items" ADD COLUMN IF NOT EXISTS "unit" VARCHAR(50);
