-- Thumbnails move into Postgres: Vercel Blob's free tier suspended the store (limits exceeded) and
-- every picture went with it. A few dozen KB per reference; larger files stay with the driver.
CREATE TABLE IF NOT EXISTS "media_objects" (
  "key" text PRIMARY KEY,
  "reference_id" uuid REFERENCES "references"("id") ON DELETE CASCADE,
  "mime" text NOT NULL,
  "bytes" integer NOT NULL,
  "data" bytea NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_objects_reference_idx" ON "media_objects" ("reference_id");
