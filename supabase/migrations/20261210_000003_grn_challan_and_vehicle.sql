-- Migration: a goods receipt records the supplier's challan and the truck. Idempotent.
--
-- Every delivery to an Indian site comes with a delivery challan, and RMC
-- comes one transit mixer at a time. The store keeper writes both down; a
-- receipt without them cannot be matched to the supplier's bill or traced
-- back to a load.

ALTER TABLE "goods_receipt_notes" ADD COLUMN IF NOT EXISTS "challan_number" VARCHAR(100);
ALTER TABLE "goods_receipt_notes" ADD COLUMN IF NOT EXISTS "vehicle_number" VARCHAR(50);
