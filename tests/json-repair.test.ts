import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseJsonLoose } from "@/server/ai/json";

const Schema = z.object({ title: z.string(), tags: z.array(z.string()), visual: z.object({ environment: z.array(z.string()), mood: z.string() }) });

describe("model JSON", () => {
  it("wraps a string the schema wanted as a list, and joins a list it wanted as a string", () => {
    const out = parseJsonLoose('```json\n{"title":"A","tags":"stunt","visual":{"environment":"street at night","mood":["warm","grainy"]}}\n```', Schema);
    expect(out).toEqual({ title: "A", tags: ["stunt"], visual: { environment: ["street at night"], mood: "warm, grainy" } });
  });

  it("turns an empty string into an empty list", () => {
    expect(parseJsonLoose('{"title":"A","tags":"","visual":{"environment":[],"mood":"calm"}}', Schema).tags).toEqual([]);
  });

  it("still fails on anything else", () => {
    expect(() => parseJsonLoose('{"title":3,"tags":[],"visual":{"environment":[],"mood":"x"}}', Schema)).toThrow();
    expect(() => parseJsonLoose('{"tags":[]}', Schema)).toThrow();
  });
});
