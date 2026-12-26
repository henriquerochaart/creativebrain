-- The first run of the weekly video check (26 Dec 2026) met a suspended Vercel Blob store and
-- recorded those videos as checked. The failure was storage's, so they are due again.
UPDATE "references" SET metadata = metadata - 'health' WHERE metadata->'health'->>'note' ILIKE '%store has been suspended%';
