/**
 * The knowledge graph as the Graph screen draws it, from /api/graph: references, principle and brand
 * hubs, and the similarity relations between references. Pure, so it is tested without a canvas.
 */

export type GraphNodeType = "reference" | "principle" | "brand";
export type GraphApiNode = { id: string; type: GraphNodeType; label: string; thumb?: string | null; platform?: string; weight: number };
export type GraphApiEdge = { source: string; target: string; kind: string; score: number };

export const RELATIONS = ["conceptual", "visual", "strategic", "execution"] as const;
export type Relation = (typeof RELATIONS)[number];

/** `label` is what the screen shows; `value` is the stored one (a principle stays in English). */
export type GraphNode = GraphApiNode & { value: string; degree: number };
export type GraphLink = { source: string; target: string; score: number; hub: boolean };

export type GraphFilters = {
  relations: Record<Relation, boolean>;
  principles: boolean;
  brands: boolean;
  orphans: boolean;
  query: string;
};

/**
 * Strongest similarity links kept per reference. Each reference is related to five others per kind,
 * so drawing all of them is a hairball; a link stays when it is among the strongest of either end.
 */
export const TOP_LINKS = 4;

export function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export function buildGraph(
  data: { nodes: GraphApiNode[]; edges: GraphApiEdge[] },
  filters: GraphFilters,
  labelOf: (n: GraphApiNode) => string = (n) => n.label,
): { nodes: GraphNode[]; links: GraphLink[]; matches: Set<string> } {
  const keep = (n: GraphApiNode) => n.type === "reference" || (n.type === "principle" ? filters.principles : filters.brands);
  const nodes = new Map(data.nodes.filter(keep).map((n) => [n.id, n]));

  // One link per pair of references, at the strongest score among the relations shown.
  const pairs = new Map<string, GraphLink>();
  const hubLinks: GraphLink[] = [];
  for (const e of data.edges) {
    if (!nodes.has(e.source) || !nodes.has(e.target) || e.source === e.target) continue;
    if (e.kind === "principle" || e.kind === "brand") {
      hubLinks.push({ source: e.source, target: e.target, score: 1, hub: true });
      continue;
    }
    if (!filters.relations[e.kind as Relation]) continue;
    const key = pairKey(e.source, e.target);
    const had = pairs.get(key);
    if (!had || e.score > had.score) pairs.set(key, { source: e.source, target: e.target, score: e.score, hub: false });
  }

  const ranked = new Map<string, GraphLink[]>();
  for (const l of pairs.values()) for (const end of [l.source, l.target]) ranked.set(end, [...(ranked.get(end) ?? []), l]);
  const strong = new Set<GraphLink>();
  for (const list of ranked.values()) for (const l of list.sort((a, b) => b.score - a.score).slice(0, TOP_LINKS)) strong.add(l);
  let links = [...strong, ...hubLinks];

  // A filter keeps what matches and what it touches, so a match is seen in context.
  const matches = new Set<string>();
  const q = normalize(filters.query);
  if (q) {
    for (const n of nodes.values()) if (normalize(labelOf(n)).includes(q)) matches.add(n.id);
    const shown = new Set(matches);
    for (const l of links) {
      if (matches.has(l.source)) shown.add(l.target);
      if (matches.has(l.target)) shown.add(l.source);
    }
    for (const id of [...nodes.keys()]) if (!shown.has(id)) nodes.delete(id);
    links = links.filter((l) => nodes.has(l.source) && nodes.has(l.target));
  }

  const degree = new Map<string, number>();
  for (const l of links) for (const end of [l.source, l.target]) degree.set(end, (degree.get(end) ?? 0) + 1);
  const out: GraphNode[] = [];
  for (const n of nodes.values()) {
    const d = degree.get(n.id) ?? 0;
    if (!d && (n.type !== "reference" || !filters.orphans) && !matches.has(n.id)) continue;
    out.push({ ...n, value: n.label, label: labelOf(n), degree: d });
  }
  return { nodes: out, links, matches };
}

/** Where a node leads: the reference, or the principle's or brand's page. */
export function nodeHref(n: { id: string; type: GraphNodeType; value: string }): string {
  if (n.type === "reference") return `/r/${n.id}`;
  return `/c/${n.type}/${encodeURIComponent(n.value)}`;
}
