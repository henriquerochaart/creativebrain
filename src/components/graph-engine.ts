import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type ForceLink,
  type ForceManyBody,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import type { GraphLink, GraphNode } from "@/lib/graph";

type SimNode = GraphNode & SimulationNodeDatum & { r: number; x: number; y: number };
type SimLink = SimulationLinkDatum<SimNode> & { score: number; hub: boolean };
type View = { x: number; y: number; k: number };
type Colors = { bg: string; node: string; label: string; line: string; accent: string; principle: string; brand: string; lineAlpha: number };

export type Forces = { repel: number; distance: number };
export type EngineEvents = {
  /** The node under a mouse pointer, or null. */
  hover: (id: string | null) => void;
  /** A tap or click without movement, on a node or on empty space. */
  tap: (id: string | null, pointer: string) => void;
};

const MIN_K = 0.08;
const MAX_K = 6;
const WARMUP = 160;
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const endId = (e: string | number | SimNode) => (typeof e === "object" ? e.id : String(e));

/**
 * The graph drawn the way Obsidian draws a vault: small dots sized by their links, thin lines, a
 * force layout that keeps settling, pan and zoom (wheel, pinch), nodes that can be dragged, names
 * that fade in as you zoom, and the hovered node's neighbourhood lit while the rest dims.
 *
 * Canvas cannot use CSS classes, so colors are read from the design tokens on screen, and again
 * when the appearance changes: dots in systemGray, principles purple, brands green, focus the tint.
 */
export class GraphEngine {
  private ctx: CanvasRenderingContext2D;
  private sim: Simulation<SimNode, SimLink>;
  private nodes: SimNode[] = [];
  private links: SimLink[] = [];
  private byId = new Map<string, SimNode>();
  private near = new Map<string, Set<string>>();
  private view: View = { x: 0, y: 0, k: 1 };
  private size = { w: 0, h: 0 };
  private colors: Colors;
  private focus: string | null = null;
  private matches = new Set<string>();
  private frame = 0;
  private placed = false;
  private touched = false;
  private reduced: boolean;
  private pointers = new Map<number, { x: number; y: number }>();
  private gesture: {
    mode: "none" | "pan" | "drag" | "pinch";
    node?: SimNode;
    start: { x: number; y: number; t: number };
    view: View;
    moved: boolean;
    dist?: number;
    center?: { x: number; y: number };
  } = { mode: "none", start: { x: 0, y: 0, t: 0 }, view: { x: 0, y: 0, k: 1 }, moved: false };
  private cleanup: (() => void)[] = [];

  constructor(
    private canvas: HTMLCanvasElement,
    private events: EngineEvents,
    forces: Forces,
  ) {
    this.ctx = canvas.getContext("2d")!;
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.colors = this.readColors();
    this.sim = forceSimulation<SimNode, SimLink>([])
      .force("link", forceLink<SimNode, SimLink>([]).id((d) => d.id))
      .force("charge", forceManyBody<SimNode>().distanceMax(600).theta(0.9))
      .force("x", forceX<SimNode>(0).strength(0.045))
      .force("y", forceY<SimNode>(0).strength(0.045))
      .force("collide", forceCollide<SimNode>((d) => d.r + 1.5))
      .velocityDecay(0.38)
      .alphaDecay(0.028)
      .on("tick", () => this.invalidate())
      .stop();
    this.setForces(forces);

    const observer = new ResizeObserver(() => this.resize());
    observer.observe(canvas);
    this.cleanup.push(() => observer.disconnect());
    this.listen(canvas, "pointerdown", (e) => this.down(e as PointerEvent));
    this.listen(canvas, "pointermove", (e) => this.move(e as PointerEvent));
    this.listen(canvas, "pointerup", (e) => this.up(e as PointerEvent));
    this.listen(canvas, "pointercancel", (e) => this.up(e as PointerEvent, true));
    this.listen(canvas, "pointerleave", (e) => (e as PointerEvent).pointerType === "mouse" && !this.pointers.size && this.events.hover(null));
    this.listen(canvas, "wheel", (e) => this.wheel(e as WheelEvent), { passive: false });
    for (const q of ["(prefers-color-scheme: dark)", "(prefers-contrast: more)"]) {
      const m = matchMedia(q);
      const on = () => {
        this.colors = this.readColors();
        this.invalidate();
      };
      m.addEventListener("change", on);
      this.cleanup.push(() => m.removeEventListener("change", on));
    }
    this.resize();
  }

  destroy() {
    this.sim.stop();
    cancelAnimationFrame(this.frame);
    for (const off of this.cleanup) off();
  }

  setGraph(nodes: GraphNode[], links: GraphLink[], matches: Set<string>) {
    // Keep where everything was, so a filter change rearranges rather than explodes.
    const before = new Map(this.nodes.map((n) => [n.id, n]));
    const degree = new Map(nodes.map((n) => [n.id, n.degree]));
    const near = new Map<string, Set<string>>();
    for (const l of links) {
      if (!near.has(l.source)) near.set(l.source, new Set());
      if (!near.has(l.target)) near.set(l.target, new Set());
      near.get(l.source)!.add(l.target);
      near.get(l.target)!.add(l.source);
    }
    const spread = 40 + Math.sqrt(nodes.length) * 18;
    this.nodes = nodes.map((n, i) => {
      const old = before.get(n.id);
      const anchor = old ?? [...(near.get(n.id) ?? [])].map((id) => before.get(id)).find(Boolean);
      const angle = i * 2.39996;
      const r = n.type === "reference" ? 3 + Math.sqrt(n.degree) * 1.35 : 4.5 + Math.sqrt(n.degree) * 1.9;
      return {
        ...n,
        r,
        x: old ? old.x : anchor ? anchor.x + Math.cos(angle) * 12 : Math.cos(angle) * spread * Math.sqrt((i + 1) / nodes.length),
        y: old ? old.y : anchor ? anchor.y + Math.sin(angle) * 12 : Math.sin(angle) * spread * Math.sqrt((i + 1) / nodes.length),
        vx: old?.vx ?? 0,
        vy: old?.vy ?? 0,
      };
    });
    this.byId = new Map(this.nodes.map((n) => [n.id, n]));
    this.near = near;
    this.matches = matches;
    this.links = links.map((l) => ({ ...l }));
    const deg = (e: string | number | SimNode) => Math.max(1, degree.get(endId(e)) ?? 1);
    this.sim.nodes(this.nodes);
    (this.sim.force("link") as ForceLink<SimNode, SimLink>)
      .links(this.links)
      .strength((l) => (l.hub ? 0.4 : 0.35 + 0.65 * l.score) / Math.min(deg(l.source), deg(l.target)));

    if (!this.placed || this.reduced) {
      // First time (or without motion): settle out of sight, then frame it.
      this.sim.alpha(1);
      this.sim.tick(this.placed ? 120 : WARMUP);
      if (!this.placed || !this.touched) this.fit();
      this.placed = true;
      if (!this.reduced) this.sim.alpha(0.25).restart();
    } else {
      this.sim.alpha(0.5).restart();
    }
    if (this.focus && !this.byId.has(this.focus)) this.focus = null;
    this.invalidate();
  }

  setForces({ repel, distance }: Forces) {
    (this.sim.force("charge") as ForceManyBody<SimNode>).strength(-repel);
    (this.sim.force("link") as ForceLink<SimNode, SimLink>).distance((l) => (l.hub ? 1.3 : 1.45 - 0.6 * l.score) * distance);
    if (!this.placed) return;
    if (this.reduced) {
      this.sim.alpha(0.6).tick(120);
      this.invalidate();
    } else this.sim.alpha(0.4).restart();
  }

  setFocus(id: string | null) {
    this.focus = id;
    this.invalidate();
  }

  /** Frames every node, or the given ones. */
  fit(ids?: Iterable<string>) {
    const list = ids ? [...ids].map((id) => this.byId.get(id)).filter((n): n is SimNode => Boolean(n)) : this.nodes;
    if (!list.length || !this.size.w) return;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const n of list) {
      x0 = Math.min(x0, n.x - n.r);
      y0 = Math.min(y0, n.y - n.r);
      x1 = Math.max(x1, n.x + n.r);
      y1 = Math.max(y1, n.y + n.r);
    }
    const pad = 36;
    const k = clamp(Math.min((this.size.w - pad * 2) / Math.max(x1 - x0, 1), (this.size.h - pad * 2) / Math.max(y1 - y0, 1)), MIN_K, 2.4);
    this.view = { k, x: this.size.w / 2 - (k * (x0 + x1)) / 2, y: this.size.h / 2 - (k * (y0 + y1)) / 2 };
    this.invalidate();
  }

  private listen(target: EventTarget, type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions) {
    target.addEventListener(type, fn, opts);
    this.cleanup.push(() => target.removeEventListener(type, fn, opts));
  }

  private readColors(): Colors {
    const s = getComputedStyle(this.canvas);
    const v = (name: string, fallback: string) => s.getPropertyValue(name).trim() || fallback;
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const more = matchMedia("(prefers-contrast: more)").matches;
    return {
      bg: v("--paper-2", dark ? "#1c1c1e" : "#f2f2f7"),
      node: v("--ink-3", dark ? "#8e8e93" : "#76767b"),
      label: v("--ink", dark ? "#ffffff" : "#000000"),
      line: v("--ink-3", dark ? "#8e8e93" : "#76767b"),
      accent: v("--pink", "#ff6270"),
      principle: v("--purple", dark ? "#bf5af2" : "#af52de"),
      brand: v("--success", dark ? "#30d158" : "#34c759"),
      lineAlpha: more ? 0.6 : dark ? 0.34 : 0.3,
    };
  }

  private resize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (this.size.w) {
      // Keep the middle of the picture in the middle.
      this.view.x += (w - this.size.w) / 2;
      this.view.y += (h - this.size.h) / 2;
    } else this.view = { x: w / 2, y: h / 2, k: 1 };
    this.size = { w, h };
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    // Until the person pans or zooms, the whole graph stays framed (a rotated phone, a wider window).
    if (this.placed && !this.touched) this.fit();
    this.draw();
  }

  private invalidate() {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.draw());
  }

  private draw() {
    this.frame = 0;
    const { ctx, view, colors: c, focus } = this;
    const dpr = window.devicePixelRatio || 1;
    const { w, h } = this.size;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!this.nodes.length) return;
    const near = focus ? (this.near.get(focus) ?? new Set<string>()) : null;
    const lit = (id: string) => !near || id === focus || near.has(id);
    const touches = (l: SimLink) => focus !== null && (endId(l.source!) === focus || endId(l.target!) === focus);

    // Lines, in one path each: the dimmed ones, then the focused node's.
    ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);
    ctx.lineWidth = 1 / view.k;
    ctx.strokeStyle = c.line;
    ctx.globalAlpha = near ? c.lineAlpha * 0.3 : c.lineAlpha;
    ctx.beginPath();
    for (const l of this.links) {
      if (touches(l)) continue;
      const a = l.source as SimNode;
      const b = l.target as SimNode;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
    if (near) {
      ctx.strokeStyle = c.accent;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1.6 / view.k;
      ctx.beginPath();
      for (const l of this.links) {
        if (!touches(l)) continue;
        const a = l.source as SimNode;
        const b = l.target as SimNode;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    }

    // Dots.
    for (const n of this.nodes) {
      ctx.globalAlpha = lit(n.id) ? 1 : 0.16;
      ctx.fillStyle = n.id === focus || (!near && this.matches.has(n.id)) ? c.accent : n.type === "principle" ? c.principle : n.type === "brand" ? c.brand : c.node;
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.id === focus ? n.r + 1.5 / view.k : n.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Names, in screen pixels so they stay sharp. They fade in as you zoom (hubs first), and a name
    // that would overlap one already placed waits for more zoom: the focused node and its
    // neighbours, matches, hubs and the best connected go first. A halo of the background keeps
    // them readable over the lines.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = c.bg;
    const rank = (n: SimNode) => (n.id === focus ? 4000 : near?.has(n.id) ? 3000 : this.matches.has(n.id) ? 2000 : n.type === "reference" ? 0 : 1000) + n.degree;
    const placed: number[] = [];
    for (const n of [...this.nodes].sort((a, b) => rank(b) - rank(a))) {
      let a = n.type === "reference" ? clamp((view.k - 1) / 0.5, 0, 1) : clamp((view.k - 0.22) / 0.25, 0, 1);
      if (this.matches.has(n.id)) a = 1;
      if (near) a = lit(n.id) ? 1 : 0;
      if (a < 0.03) continue;
      const sx = n.x * view.k + view.x;
      const sy = (n.y + n.r) * view.k + view.y + 4;
      if (sx < -120 || sx > w + 120 || sy < -20 || sy > h + 20) continue;
      const weight = n.type === "reference" ? 400 : 600;
      const text = n.label.length > 34 ? `${n.label.slice(0, 33)}…` : n.label;
      const half = this.measure(text, weight) / 2 + 3;
      const box = [sx - half, sy - 1, sx + half, sy + 15];
      let free = true;
      for (let i = 0; i < placed.length && free; i += 4) free = box[2] < placed[i] || box[0] > placed[i + 2] || box[3] < placed[i + 1] || box[1] > placed[i + 3];
      if (!free && n.id !== focus) continue;
      placed.push(...box);
      ctx.globalAlpha = a;
      ctx.font = `${weight} 12px ${FONT}`;
      ctx.strokeText(text, sx, sy);
      ctx.fillStyle = c.label;
      ctx.fillText(text, sx, sy);
    }
    ctx.globalAlpha = 1;
  }

  private widths = new Map<string, number>();
  private measure(text: string, weight: number): number {
    const key = `${weight}|${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      this.ctx.font = `${weight} 12px ${FONT}`;
      w = this.ctx.measureText(text).width;
      this.widths.set(key, w);
    }
    return w;
  }

  private point(e: PointerEvent | WheelEvent) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private world(p: { x: number; y: number }) {
    return { x: (p.x - this.view.x) / this.view.k, y: (p.y - this.view.y) / this.view.k };
  }

  private hit(p: { x: number; y: number }): SimNode | null {
    const at = this.world(p);
    const slop = 8 / this.view.k;
    let best: SimNode | null = null;
    let bestD = Infinity;
    for (const n of this.nodes) {
      const d = Math.hypot(n.x - at.x, n.y - at.y);
      if (d < n.r + slop && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  private down(e: PointerEvent) {
    this.canvas.setPointerCapture(e.pointerId);
    const p = this.point(e);
    this.pointers.set(e.pointerId, p);
    this.touched = true;
    if (this.pointers.size === 2) {
      this.release();
      const [a, b] = [...this.pointers.values()];
      this.gesture = { mode: "pinch", start: { ...p, t: performance.now() }, view: { ...this.view }, moved: true, dist: Math.hypot(a.x - b.x, a.y - b.y), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      return;
    }
    if (this.pointers.size > 2) return;
    const node = this.hit(p);
    this.gesture = { mode: node ? "drag" : "pan", node: node ?? undefined, start: { ...p, t: performance.now() }, view: { ...this.view }, moved: false };
    if (node) {
      node.fx = node.x;
      node.fy = node.y;
      if (!this.reduced) this.sim.alphaTarget(0.2).restart();
    }
  }

  private move(e: PointerEvent) {
    const p = this.point(e);
    if (!this.pointers.has(e.pointerId)) {
      if (e.pointerType === "mouse") {
        const node = this.hit(p);
        this.canvas.style.cursor = node ? "pointer" : "grab";
        this.events.hover(node?.id ?? null);
      }
      return;
    }
    this.pointers.set(e.pointerId, p);
    const g = this.gesture;
    if (Math.hypot(p.x - g.start.x, p.y - g.start.y) > 4) g.moved = true;
    if (g.mode === "drag" && g.node && g.moved) {
      const at = this.world(p);
      g.node.fx = at.x;
      g.node.fy = at.y;
      if (this.reduced) {
        g.node.x = at.x;
        g.node.y = at.y;
      }
      this.canvas.style.cursor = "grabbing";
      this.invalidate();
    } else if (g.mode === "pan") {
      this.view = { ...g.view, x: g.view.x + p.x - g.start.x, y: g.view.y + p.y - g.start.y };
      if (g.moved) this.canvas.style.cursor = "grabbing";
      this.invalidate();
    } else if (g.mode === "pinch" && this.pointers.size === 2 && g.dist && g.center) {
      const [a, b] = [...this.pointers.values()];
      const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const k = clamp((g.view.k * Math.hypot(a.x - b.x, a.y - b.y)) / g.dist, MIN_K, MAX_K);
      const wx = (g.center.x - g.view.x) / g.view.k;
      const wy = (g.center.y - g.view.y) / g.view.k;
      this.view = { k, x: center.x - wx * k, y: center.y - wy * k };
      this.invalidate();
    }
  }

  private up(e: PointerEvent, cancelled = false) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    const g = this.gesture;
    const tapped = !cancelled && !g.moved && g.mode !== "pinch" && performance.now() - g.start.t < 600;
    this.release();
    if (tapped) this.events.tap(g.node?.id ?? null, e.pointerType);
    this.canvas.style.cursor = "";
    if (this.pointers.size === 1) {
      // One finger left after a pinch: carry on panning from where it is.
      const [rest] = [...this.pointers.values()];
      this.gesture = { mode: "pan", start: { ...rest, t: performance.now() }, view: { ...this.view }, moved: true };
    } else this.gesture = { mode: "none", start: { x: 0, y: 0, t: 0 }, view: { ...this.view }, moved: false };
  }

  /** Lets go of a dragged node: it rejoins the layout, as in Obsidian. */
  private release() {
    const node = this.gesture.node;
    if (this.gesture.mode !== "drag" || !node) return;
    node.fx = null;
    node.fy = null;
    if (!this.reduced) this.sim.alphaTarget(0);
    this.invalidate();
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    this.touched = true;
    const p = this.point(e);
    // A trackpad pinch arrives as a wheel with ctrlKey and small deltas.
    const k = clamp(this.view.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0016)), MIN_K, MAX_K);
    const at = this.world(p);
    this.view = { k, x: p.x - at.x * k, y: p.y - at.y * k };
    this.invalidate();
  }
}
