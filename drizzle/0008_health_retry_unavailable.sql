-- The third run (27 Dec 2026) met Gemini's free-tier quota (429), overload (503) and a cold-start
-- ffmpeg probe that was cached as missing. None of that was about the videos: due again.
UPDATE "references" SET metadata = metadata - 'health'
WHERE metadata->'health'->>'outcome' = 'failed'
  AND (metadata->'health'->>'note' ~* 'RESOURCE_EXHAUSTED|"code":\s*(429|503)|UNAVAILABLE|high demand|quota|ffmpeg not available');
