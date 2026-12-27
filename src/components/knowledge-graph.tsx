"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, LocateFixed, Search, SlidersHorizontal } from "lucide-react";
import { api } from "@/lib/api";
import { buildGraph, nodeHref, RELATIONS, type GraphApiEdge, type GraphApiNode, type GraphFilters } from "@/lib/graph";
import { platformLabel, taxonomyLabel } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { GraphEngine, type Forces } from "./graph-engine";
import { useLang, useT } from "./lang-provider";
import { Mascot } from "./mascot";

const DEFAULT_FILTERS: GraphFilters = {
  relations: { conceptual: true, visual: true, strategic: true, execution: true },
  principles: true,
  brands: true,
  orphans: true,
  query: "",
};
const DEFAULT_FORCES: Forces = { repel: 70, distance: 55 };

/** The library as a graph, after Obsidian's graph view: see graph-engine.ts for the drawing. */
export function KnowledgeGraph() {
  const router = useRouter();
  const d = useT();
  const lang = useLang();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engine = useRef<GraphEngine | null>(null);
  const [data, setData] = useState<{ nodes: GraphApiNode[]; edges: GraphApiEdge[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [forces, setForces] = useState(DEFAULT_FORCES);
  const [panel, setPanel] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    api<{ nodes: GraphApiNode[]; edges: GraphApiEdge[] }>("/api/graph?limit=600")
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : "failed"));
  }, []);

  const graph = useMemo(
    () => (data ? buildGraph(data, filters, (n) => (n.type === "principle" ? taxonomyLabel(lang, "principles", n.label) : n.label)) : null),
    [data, filters, lang],
  );
  const byId = useMemo(() => new Map(graph?.nodes.map((n) => [n.id, n]) ?? []), [graph]);

  // The tap handler lives in a ref so the engine, made once, always sees the current selection.
  const tap = useRef<(id: string | null, pointer: string) => void>(() => {});
  tap.current = (id, pointer) => {
    if (!id) return setSelected(null);
    const n = byId.get(id);
    if (!n) return;
    // A mouse opens on click; a finger selects first, and opens with a second tap or from the card.
    if (pointer === "mouse" || selected === id) router.push(nodeHref(n));
    else setSelected(id);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const e = new GraphEngine(canvas, { hover: setHover, tap: (id, p) => tap.current(id, p) }, DEFAULT_FORCES);
    engine.current = e;
    return () => {
      e.destroy();
      engine.current = null;
    };
  }, []);

  // A new filter frames what it found.
  const lastQuery = useRef("");
  useEffect(() => {
    if (!graph) return;
    engine.current?.setGraph(graph.nodes, graph.links, graph.matches);
    if (filters.query !== lastQuery.current) {
      lastQuery.current = filters.query;
      engine.current?.fit();
    }
  }, [graph, filters.query]);
  useEffect(() => engine.current?.setForces(forces), [forces]);

  const focus = hover ?? selected;
  useEffect(() => engine.current?.setFocus(focus), [focus]);
  useEffect(() => {
    if (selected && !byId.has(selected)) setSelected(null);
  }, [byId, selected]);

  const card = focus ? byId.get(focus) : undefined;
  const refs = graph?.nodes.filter((n) => n.type === "reference").length ?? 0;
  const empty = data !== null && !data.nodes.some((n) => n.type === "reference");
  const set = (patch: Partial<GraphFilters>) => setFilters((f) => ({ ...f, ...patch }));

  return (
    <div data-no-pull className="relative -mx-4 h-[calc(100dvh-15rem)] min-h-[420px] overflow-hidden bg-paper-2 sm:-mx-6 lg:mx-0 lg:h-[calc(100dvh-9.5rem)] lg:rounded-[24px]">
      <canvas ref={canvasRef} role="img" aria-label={graph ? d.graph.summary(refs, graph.links.length) : d.graph.title} className="h-full w-full cursor-grab touch-none select-none" />

      {error && <p className="absolute inset-x-0 top-0 p-6 text-sm text-danger">{error}</p>}
      {!data && !error && <p className="pulse-soft absolute inset-x-0 top-0 p-6 text-sm text-ink-3">{d.graph.loading}</p>}
      {empty && (
        <div className="absolute inset-0 grid place-items-center p-8 text-center">
          <div>
            <Mascot pose="dormindo" className="mx-auto h-28 w-28" />
            <p className="mt-3 text-[15px] text-ink-2">{d.graph.empty}</p>
          </div>
        </div>
      )}

      {card && (
        <NodeCard
          node={card}
          sticky={card.id === selected && !hover}
          eyebrow={card.type === "reference" ? platformLabel(lang, card.platform ?? "") : d.graph.kinds[card.type]}
          open={d.graph.open}
        />
      )}

      <div className="absolute right-3 top-3 flex gap-2">
        <button type="button" onClick={() => engine.current?.fit()} aria-label={d.graph.fit} className="material grid h-11 w-11 place-items-center rounded-full text-ink-2 shadow-sm desk:h-9 desk:w-9">
          <LocateFixed className="h-[18px] w-[18px]" />
        </button>
        <button type="button" onClick={() => setPanel((p) => !p)} aria-label={d.graph.settings} aria-expanded={panel} className={cn("material grid h-11 w-11 place-items-center rounded-full shadow-sm desk:h-9 desk:w-9", panel ? "text-accent-ink" : "text-ink-2")}>
          <SlidersHorizontal className="h-[18px] w-[18px]" />
        </button>
      </div>

      {panel && (
        <div className="material absolute right-3 top-16 max-h-[calc(100%-5rem)] w-[min(280px,calc(100%-1.5rem))] space-y-5 overflow-y-auto rounded-[20px] p-4 shadow-lg lg:top-14">
          <label className="flex h-11 items-center gap-2 rounded-[10px] bg-fill px-3 desk:h-9">
            <Search className="h-4 w-4 shrink-0 text-ink-3" />
            <input value={filters.query} onChange={(e) => set({ query: e.target.value })} placeholder={d.graph.filter} aria-label={d.graph.filter} className="w-full bg-transparent text-[15px] outline-none placeholder:text-ink-3" />
          </label>

          <section className="space-y-1">
            <h2 className="eyebrow">{d.graph.filters}</h2>
            <Toggle label={d.graph.groups.principle} dot="principle" on={filters.principles} onChange={(v) => set({ principles: v })} />
            <Toggle label={d.graph.groups.brand} dot="brand" on={filters.brands} onChange={(v) => set({ brands: v })} />
            <Toggle label={d.graph.orphans} on={filters.orphans} onChange={(v) => set({ orphans: v })} />
          </section>

          <section className="space-y-2">
            <h2 className="eyebrow">{d.graph.relations}</h2>
            <div className="flex flex-wrap gap-1.5">
              {RELATIONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  aria-pressed={filters.relations[r]}
                  onClick={() => set({ relations: { ...filters.relations, [r]: !filters.relations[r] } })}
                  className={cn("h-8 rounded-full px-3 text-[13px] font-medium first-letter:uppercase", filters.relations[r] ? "bg-accent/25 text-accent-ink" : "bg-fill text-ink-3")}
                >
                  {d.graph.kinds[r]}
                </button>
              ))}
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="eyebrow">{d.graph.forces}</h2>
            <Slider label={d.graph.repel} min={10} max={300} value={forces.repel} onChange={(repel) => setForces((f) => ({ ...f, repel }))} />
            <Slider label={d.graph.distance} min={15} max={200} value={forces.distance} onChange={(distance) => setForces((f) => ({ ...f, distance }))} />
          </section>
        </div>
      )}

      {graph && !empty && <p className="pointer-events-none absolute bottom-3 left-4 text-[12px] text-ink-3">{d.graph.summary(refs, graph.links.length)}</p>}
    </div>
  );
}

function NodeCard({ node, sticky, eyebrow, open }: { node: { id: string; type: "reference" | "principle" | "brand"; value: string; label: string; thumb?: string | null }; sticky: boolean; eyebrow: string; open: string }) {
  const body = (
    <>
      {node.thumb && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={node.thumb} alt="" className="h-14 w-14 shrink-0 rounded-[10px] object-cover" />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-[12px] text-ink-3">{eyebrow}</p>
        <p className="line-clamp-2 text-[15px] font-semibold leading-snug">{node.label}</p>
      </div>
      {sticky && <ChevronRight aria-label={open} className="h-5 w-5 shrink-0 text-ink-3" />}
    </>
  );
  const box = "material absolute left-3 top-3 flex w-[min(320px,calc(100%-8rem))] items-center gap-3 rounded-[18px] p-3 shadow-lg";
  return sticky ? (
    <Link href={nodeHref(node)} className={box}>
      {body}
    </Link>
  ) : (
    <div className={cn(box, "pointer-events-none")}>{body}</div>
  );
}

function Toggle({ label, on, onChange, dot }: { label: string; on: boolean; onChange: (v: boolean) => void; dot?: "principle" | "brand" }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex min-h-11 w-full items-center gap-2 text-left text-[15px] desk:min-h-9">
      {dot && <span aria-hidden className={cn("h-2.5 w-2.5 rounded-full", dot === "principle" ? "bg-purple" : "bg-success")} />}
      <span className="flex-1">{label}</span>
      <span aria-hidden className={cn("relative h-[26px] w-[44px] shrink-0 rounded-full transition-colors", on ? "bg-accent" : "bg-fill-2")}>
        <span className={cn("absolute top-[2px] h-[22px] w-[22px] rounded-full bg-white shadow transition-transform", on ? "translate-x-[20px]" : "translate-x-[2px]")} />
      </span>
    </button>
  );
}

function Slider({ label, min, max, value, onChange }: { label: string; min: number; max: number; value: number; onChange: (v: number) => void }) {
  return (
    <label className="block space-y-1">
      <span className="text-[15px]">{label}</span>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-accent" />
    </label>
  );
}
