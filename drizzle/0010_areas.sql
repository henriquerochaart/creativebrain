-- Areas: the uses the library is kept for (taxonomy.ts AREAS), and done for places and AI ideas.
ALTER TABLE "references" ADD COLUMN IF NOT EXISTS "areas" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
ALTER TABLE "references" ADD COLUMN IF NOT EXISTS "done_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "references_areas_idx" ON "references" USING gin ("areas");
--> statement-breakpoint
-- References understood before areas existed: read from what the model already said, no model call.
UPDATE "references" r SET areas = a.areas FROM (
  SELECT id, array_remove(ARRAY[
    CASE WHEN tags && ARRAY['restaurant','restaurante','restaurants','bar','cafe','cafeteria','coffee','hotel','museum','museu','gallery','galeria','exhibition','exposicao','travel','viagem','trip','roteiro','destination','destino','rooftop','park','parque','store','loja','shop','neighborhood','bairro','food','gastronomia']::text[] THEN 'places' END,
    CASE WHEN 'AI' = ANY(subjects) THEN 'ai' END,
    CASE WHEN subjects && ARRAY['Design','Branding','Photography','UX','Websites']::text[] OR formats && ARRAY['Identity','Typography','Packaging','Interface','Website']::text[] THEN 'design' END,
    CASE WHEN 'Fashion' = ANY(subjects) THEN 'fashion' END,
    CASE WHEN 'Film' = ANY(subjects) OR 'Film' = ANY(formats) THEN 'film' END,
    CASE WHEN 'Architecture' = ANY(subjects) OR tags && ARRAY['interiordesign','interiores','decor','decoracao','homedecor','furniture','moveis','interior','designdeinteriores']::text[] THEN 'decor' END,
    CASE WHEN subjects && ARRAY['Social','Content','Copywriting']::text[] OR 'Social Post' = ANY(formats) THEN 'content' END
  ], NULL) AS areas
  FROM "references" WHERE areas = '{}'::text[] AND status = 'understood'
) a WHERE r.id = a.id;
