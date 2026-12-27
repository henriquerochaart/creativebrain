import { describe, expect, it } from "vitest";
import { foldWord, looseWords } from "@/server/search";
import { langFromHeader } from "@/server/lang";

describe("forgiving search words", () => {
  it("folds accents and case, so joao finds João", () => {
    expect(foldWord("João")).toBe("joao");
    expect(foldWord("AÇAÍ")).toBe("acai");
  });
  it("keeps the words of a plain question and drops the filler", () => {
    expect(looseWords("o restaurante que o João recomendou")).toEqual(["restaurante", "joao", "recomendou"]);
    expect(looseWords("the restaurant João recommended")).toEqual(["restaurant", "joao", "recommended"]);
    expect(looseWords("de a o")).toEqual([]);
  });
  it("caps a long query and drops repeats", () => {
    expect(looseWords("café café café")).toEqual(["cafe"]);
    expect(looseWords("um dois tres quatro cinco seis sete oito nove dez onze").length).toBeLessThanOrEqual(8);
  });
});

describe("first visit language", () => {
  it("follows the browser among the two languages", () => {
    expect(langFromHeader("en-US,en;q=0.9")).toBe("en");
    expect(langFromHeader("pt-BR,pt;q=0.9,en;q=0.8")).toBe("pt");
    expect(langFromHeader("fr-FR,fr;q=0.9,en;q=0.5")).toBe("en");
    expect(langFromHeader("en;q=0.4,pt;q=0.8")).toBe("pt");
  });
  it("falls back to Portuguese with nothing it speaks", () => {
    expect(langFromHeader(null)).toBe("pt");
    expect(langFromHeader("de-DE")).toBe("pt");
    expect(langFromHeader("")).toBe("pt");
  });
});

describe("failure lines", () => {
  it("names a login wall instead of a vague failure", async () => {
    const { failureKind } = await import("@/lib/failure");
    expect(failureKind("Instagram returned no OpenGraph image (login wall)")).toBe("loginWall");
    expect(failureKind("something odd")).toBe("generic");
  });
});
