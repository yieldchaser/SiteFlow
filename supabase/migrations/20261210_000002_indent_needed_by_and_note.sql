-- Migration: a material request says when it is needed and what for. Idempotent.
--
-- A piling site asks for concrete for a pour on a set day. The request
-- carried only material and quantity, so the office could not tell an
-- order needed tomorrow from one needed next month, nor which pile it was for.

ALTER TABLE "material_indents" ADD COLUMN IF NOT EXISTS "required_by" DATE;
ALTER TABLE "material_indents" ADD COLUMN IF NOT EXISTS "notes" TEXT;
