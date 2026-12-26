-- The second run (26 Dec 2026) could not watch 14 videos and recorded no reason, and one failed on a
-- model slip the parser now repairs. Due again, so the next run retries them and says why.
UPDATE "references" SET metadata = metadata - 'health' WHERE metadata->'health'->>'outcome' = 'failed';
