-- Multiple named signatures per company, with one default that prints on PDFs.
-- Additive, idempotent: adds two nullable/default columns to company_files.
-- Logo/stamp/watermark rows ignore these; only asset_type='signature' uses them.

ALTER TABLE company_files ADD COLUMN IF NOT EXISTS label VARCHAR(255);
ALTER TABLE company_files ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false;

-- Promote any pre-existing single signature to the default so current PDFs keep
-- stamping it unchanged.
UPDATE company_files SET is_default = true
WHERE asset_type = 'signature'
  AND is_default = false
  AND id IN (
    SELECT DISTINCT ON (company_id) id
    FROM company_files
    WHERE asset_type = 'signature'
    ORDER BY company_id, created_at
  );
