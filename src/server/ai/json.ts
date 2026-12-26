import { z } from "zod";

/** Extracts the first JSON object from a model response that may contain fences or prose. */
export function parseJsonLoose<T>(text: string, schema: z.ZodType<T>): T {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const candidates = [cleaned];
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1));
  let lastError: unknown;
  for (const c of candidates) {
    try {
      return repairAndParse(JSON.parse(c), schema);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not parse model JSON");
}

/**
 * Models sometimes write one string where the schema asks for a list ("environment": "street"), or
 * a list where it asks for a string. Those are repaired in place (wrapped, or joined) rather than
 * failing a whole understanding; any other mismatch still fails.
 */
export function repairAndParse<T>(value: unknown, schema: z.ZodType<T>): T {
  let current = value;
  for (let round = 0; round < 3; round++) {
    const parsed = schema.safeParse(current);
    if (parsed.success) return parsed.data;
    let repaired = false;
    for (const issue of parsed.error.issues) {
      if (issue.code !== "invalid_type" || !issue.path.length) continue;
      const parent = issue.path.slice(0, -1).reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<PropertyKey, unknown>)[k as PropertyKey] : undefined), current);
      if (!parent || typeof parent !== "object") continue;
      const key = issue.path[issue.path.length - 1] as PropertyKey;
      const v = (parent as Record<PropertyKey, unknown>)[key];
      if (issue.expected === "array" && typeof v === "string") (parent as Record<PropertyKey, unknown>)[key] = v.trim() ? [v] : [];
      else if (issue.expected === "string" && Array.isArray(v) && v.every((x) => typeof x === "string")) (parent as Record<PropertyKey, unknown>)[key] = v.join(", ");
      else continue;
      repaired = true;
    }
    if (!repaired) return schema.parse(current);
  }
  return schema.parse(current);
}

/** zod 4 ships JSON Schema generation natively. */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { target: "draft-2020-12" }) as Record<string, unknown>;
}
