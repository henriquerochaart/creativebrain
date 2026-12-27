/**
 * The three simultaneous classification systems plus creative principles.
 * A reference can live in many of these at once without duplicating the file.
 */
export const PLATFORMS = [
  "instagram",
  "tiktok",
  "youtube",
  "behance",
  "pinterest",
  "website",
  "pdf",
  "image",
  "video",
  "app",
  "text",
  "other",
] as const;
export type Platform = (typeof PLATFORMS)[number];

export const SUBJECTS = [
  "Advertising",
  "Branding",
  "Design",
  "Technology",
  "AI",
  "Apps",
  "Websites",
  "UX",
  "Social",
  "Content",
  "Copywriting",
  "Film",
  "Photography",
  "Fashion",
  "Culture",
  "Music",
  "Architecture",
  "Business",
] as const;
export type Subject = (typeof SUBJECTS)[number];

export const FORMATS = [
  "Campaign",
  "Film",
  "Activation",
  "Experience",
  "Website",
  "App",
  "Product",
  "Packaging",
  "Typography",
  "Identity",
  "Social Post",
  "OOH",
  "Installation",
  "Presentation",
  "Interface",
  "Case Study",
  "Article",
] as const;
export type Format = (typeof FORMATS)[number];

export const CREATIVE_PRINCIPLES = [
  "Surprise",
  "Participation",
  "Humor",
  "Scarcity",
  "Personalization",
  "Transformation",
  "Provocation",
  "Nostalgia",
  "Utility",
  "Immersion",
  "Interaction",
  "Unexpectedness",
  "Community",
  "Simplicity",
  "Craft",
  "Data Storytelling",
  "Cultural Tension",
  "Shareability",
] as const;
export type CreativePrinciple = (typeof CREATIVE_PRINCIPLES)[number];

/**
 * The uses Henrique keeps the Brain for: the library's areas, shown first on Início. A reference
 * can serve more than one (a hotel is a place and decor). Places and AI ideas are reminders: each
 * can be marked done (visited, tested). The model picks them from these definitions.
 */
export const AREAS = ["places", "ai", "design", "fashion", "film", "decor", "content"] as const;
export type Area = (typeof AREAS)[number];
export const AREA_DEFINITIONS: Record<Area, string> = {
  places: "a real place someone could go to: restaurant, bar, café, shop, hotel, museum, gallery, exhibition, park, neighbourhood, city, trip destination, venue",
  ai: "something to do or test with AI: an AI tool, model, app, workflow, automation, prompt technique or tutorial to try",
  design: "a visual reference: graphic design, branding, typography, illustration, interface, art direction, photography style, packaging, poster",
  fashion: "clothes, looks, styling, accessories, fashion brands and shows, beauty",
  film: "films, series, shorts, trailers, music videos, cinematography, directors, scenes, film craft in ads",
  decor: "interiors, furniture, objects, lighting, plants, home decor, the architecture of a space",
  content: "social media content: formats, creators, hooks, editing styles, posts and series to replicate",
};
/** Areas whose references are things to do; their screens split to do and done. */
export const TODO_AREAS: readonly Area[] = ["places", "ai"];

export const MEDIA_TYPES = ["video", "image", "website", "pdf", "text", "audio"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export const REFERENCE_STATUSES = ["queued", "processing", "understood", "failed"] as const;
export type ReferenceStatus = (typeof REFERENCE_STATUSES)[number];

export const PROCESSING_STEPS = [
  "detect",
  "resolve",
  "metadata",
  "media",
  "frames",
  "audio",
  "transcribe",
  "ocr",
  "vision",
  "synthesis",
  "embeddings",
  "relationships",
  "save",
] as const;
export type ProcessingStep = (typeof PROCESSING_STEPS)[number];

export const SIMILARITY_KINDS = ["visual", "conceptual", "strategic", "execution"] as const;
export type SimilarityKind = (typeof SIMILARITY_KINDS)[number];

export function slugify(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

export function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#+/, "").toLowerCase().replace(/\s+/g, "");
}

/** Case-insensitive lookup that maps free-form model output back to our canonical labels. */
export function canonical<T extends readonly string[]>(list: T, value: string): T[number] | null {
  const needle = slugify(value);
  for (const item of list) if (slugify(item) === needle) return item;
  return null;
}
