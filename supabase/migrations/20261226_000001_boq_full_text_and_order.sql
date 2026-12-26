-- Migration: hold a tender BOQ exactly as the client issued it. Idempotent.
--
-- item_name: tender descriptions run well past 255 characters, and Postgres
--            refused the whole sheet over one long line.
-- rate:      tender rates carry more than two decimals (546236.645625). Rounding
--            them made quantity x rate disagree with the client's own total.
-- line_no:   the order of the sheet. Sub-items such as "Pin to Pin Length = 6.8m"
--            only make sense under the line above them.

ALTER TABLE "boq_items" ALTER COLUMN "item_name" TYPE TEXT;
ALTER TABLE "boq_items" ALTER COLUMN "rate" TYPE NUMERIC(20, 6);
ALTER TABLE "boq_items" ALTER COLUMN "supply_rate" TYPE NUMERIC(20, 6);
ALTER TABLE "boq_items" ALTER COLUMN "installation_rate" TYPE NUMERIC(20, 6);
ALTER TABLE "boq_items" ADD COLUMN IF NOT EXISTS "line_no" INTEGER;
