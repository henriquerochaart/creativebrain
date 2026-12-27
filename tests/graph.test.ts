import { describe, expect, it } from "vitest";
import { buildGraph, nodeHref, TOP_LINKS, type GraphApiEdge, type GraphApiNode, type GraphFilters } from "@/lib/graph";

const all: GraphFilters = { relations: { conceptual: true, visual: true, strategic: true, execution: true }, principles: true, brands: true, orphans: true, query: "" };
const ref = (id: string, label = id): GraphApiNode => ({ id, type: "reference", label, weight: 1 });

describe("graph", () => {
  it("draws one link per pair of references, at its strongest relation", () => {
    const g = buildGraph(
      { nodes: [ref("a"), ref("b")], edges: [{ source: "a", target: "b", kind: "visual", score: 0.4 }, { source: "b", target: "a", kind: "conceptual", score: 0.9 }] },
      all,
    );
    expect(g.links).toEqual([{ source: "b", target: "a", score: 0.9, hub: false }]);
    expect(g.nodes.map((n) => n.degree)).toEqual([1, 1]);
  });

  it("keeps the strongest links of each reference, not all of them", () => {
    // Seven references all related to each other, the pair (i, j) at (i + j) / 20.
    const nodes = Array.from({ length: 7 }, (_, i) => ref(`n${i}`));
    const edges: GraphApiEdge[] = [];
    for (let i = 0; i < 7; i++) for (let j = i + 1; j < 7; j++) edges.push({ source: `n${i}`, target: `n${j}`, kind: "conceptual", score: (i + j) / 20 });
    const g = buildGraph({ nodes, edges }, all);
    expect(g.links.length).toBeLessThan(edges.length);
    // n0 and n1 each have four stronger links, so the weakest pair is left out.
    expect(g.links.find((l) => l.score === 0.05)).toBeUndefined();
    for (const n of g.nodes) expect(n.degree).toBeGreaterThanOrEqual(TOP_LINKS);
  });

  it("hides the relation kinds, hubs and unconnected references that are switched off", () => {
    const data = {
      nodes: [ref("a"), ref("b"), ref("lonely"), { id: "principle:Humor", type: "principle" as const, label: "Humor", weight: 2 }],
      edges: [
        { source: "a", target: "b", kind: "visual", score: 0.8 },
        { source: "principle:Humor", target: "a", kind: "principle", score: 1 },
        { source: "principle:Humor", target: "b", kind: "principle", score: 1 },
      ],
    };
    expect(buildGraph(data, all).nodes.map((n) => n.id).sort()).toEqual(["a", "b", "lonely", "principle:Humor"]);
    const off = buildGraph(data, { ...all, relations: { ...all.relations, visual: false }, principles: false, orphans: false });
    expect(off.nodes).toEqual([]);
    expect(off.links).toEqual([]);
  });

  it("filters to what matches, accents aside, with what it touches", () => {
    const data = {
      nodes: [ref("a", "Máquina de abraços"), ref("b", "Outdoor"), ref("c", "Filme"), { id: "principle:Humor", type: "principle" as const, label: "Humor", weight: 2 }],
      edges: [
        { source: "a", target: "b", kind: "visual", score: 0.8 },
        { source: "principle:Humor", target: "b", kind: "principle", score: 1 },
        { source: "principle:Humor", target: "c", kind: "principle", score: 1 },
      ],
    };
    const g = buildGraph(data, { ...all, query: "abraco" });
    expect([...g.matches]).toEqual(["a"]);
    expect(g.nodes.map((n) => n.id).sort()).toEqual(["a", "b"]);
    // A principle is found by the name the reader sees.
    const pt = buildGraph(data, { ...all, query: "humor" }, (n) => (n.type === "principle" ? "Humor (pt)" : n.label));
    expect(pt.nodes.find((n) => n.id === "principle:Humor")).toMatchObject({ label: "Humor (pt)", value: "Humor" });
  });

  it("leads to the reference, or to the principle's or brand's page by its stored name", () => {
    expect(nodeHref({ id: "r1", type: "reference", value: "x" })).toBe("/r/r1");
    expect(nodeHref({ id: "principle:Surprise", type: "principle", value: "Surprise" })).toBe("/c/principle/Surprise");
    expect(nodeHref({ id: "brand:Burger King", type: "brand", value: "Burger King" })).toBe("/c/brand/Burger%20King");
  });
});
