"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { api, errorText } from "@/lib/api";
import { useT } from "./lang-provider";

type Why = { headline: string; mechanisms: { name: string; explanation: string; referenceIds: string[] }[]; direction: string };

const cacheKey = (query: string, ids: string[]) => `why:${query}:${ids.join(",")}`;
function cached(query: string, ids: string[]): Why | null {
  try {
    const raw = sessionStorage.getItem(cacheKey(query, ids));
    return raw ? (JSON.parse(raw) as Why) : null;
  } catch {
    return null;
  }
}

/**
 * Turns a result set into creative direction: shared mechanisms, and why. It asks the model only
 * when tapped, and keeps the answer for the session: firing on every search (and again on every
 * return to the results) spent the free tier's few daily model calls on reading, not on saving.
 */
export function WhyThese({ query, ids, titles }: { query: string; ids: string[]; titles: Record<string, string> }) {
  const d = useT();
  const [why, setWhy] = useState<Why | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An answer already read this session shows again without a new model call.
  useEffect(() => {
    const hit = cached(query, ids);
    setWhy(hit);
    setOpen(Boolean(hit));
    setError(null);
  }, [query, ids.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ids.length) return null;

  const ask = async () => {
    if (why || busy) return setOpen((o) => !o);
    setOpen(true);
    setBusy(true);
    setError(null);
    try {
      const w = await api<Why>("/api/search/explain", { method: "POST", body: JSON.stringify({ query, ids }) });
      setWhy(w);
      try {
        sessionStorage.setItem(cacheKey(query, ids), JSON.stringify(w));
      } catch {
        // Storage full or off: the answer still shows, it just is not kept.
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-[20px] bg-paper-2 p-2">
      <button type="button" onClick={() => void ask()} aria-expanded={open} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-[14px] px-4 text-left text-[17px] font-semibold hover:bg-fill">
        {d.search.whyThese}
        <ChevronDown className={`h-5 w-5 shrink-0 text-ink-2 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && (
        <div className="px-4 pb-4 pt-2">
          {error && <p role="alert" className="text-sm text-ink-2">{d.search.couldNotExplain} {error}</p>}
          {busy && <p role="status" className="pulse-soft text-sm text-ink-2">{d.search.readingSet}</p>}
          {why && (
            <div className="space-y-5">
              <p className="text-lg font-medium">{why.headline}</p>
              <ol className="grid gap-4 md:grid-cols-3">
                {why.mechanisms.map((m, i) => (
                  <li key={m.name}>
                    <p className="text-[13px] font-semibold tabular-nums text-ink-2">{i + 1}</p>
                    <p className="font-semibold">{m.name}</p>
                    <p className="mt-1 text-sm text-ink-2">{m.explanation}</p>
                    <p className="mt-2 text-[13px] text-ink-2">
                      {m.referenceIds
                        .filter((id) => titles[id])
                        .slice(0, 4)
                        .map((id, j) => (
                          <span key={id}>
                            {j > 0 && " · "}
                            <Link href={`/r/${id}`} className="underline decoration-line underline-offset-2 hover:text-ink">
                              {titles[id]}
                            </Link>
                          </span>
                        ))}
                    </p>
                  </li>
                ))}
              </ol>
              <p className="border-t border-line pt-4 text-sm text-ink-2">
                <span className="eyebrow mr-2">{d.search.direction}</span>
                {why.direction}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
