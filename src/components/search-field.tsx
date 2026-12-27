"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { withBase } from "@/lib/base-path";
import { useT } from "./lang-provider";

/**
 * The search field, under the Search tab's large title as in iOS. With no header it is the only
 * field: a phone reaches it from the tab bar, a wide screen from the sidebar. Empty, it takes focus.
 * Submitting keeps the mode the reader picked.
 *
 * It is a plain GET form too (`name="q"`), so a submit before the page hydrates still searches, and
 * a client navigation the router drops (seen on a /search opened from the tab bar's prefetch) falls
 * back to loading the address after a moment instead of leaving Enter doing nothing.
 */
export function SearchField({ initial, mode }: { initial: string; mode: string }) {
  const router = useRouter();
  const d = useT();
  const [q, setQ] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const fallback = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const modeParam = mode && mode !== "hybrid" ? `&mode=${mode}` : "";
  // The page keys this field on the query, so an arrived navigation unmounts it: no fallback needed.
  useEffect(() => () => clearTimeout(fallback.current), []);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const v = q.trim();
    if (!v) return;
    const href = `/search?q=${encodeURIComponent(v)}${modeParam}`;
    router.push(href);
    clearTimeout(fallback.current);
    fallback.current = setTimeout(() => {
      if (new URLSearchParams(window.location.search).get("q") !== v) window.location.assign(withBase(href));
    }, 1200);
  };
  const clear = () => {
    setQ("");
    input.current?.focus();
    // The old results go with the old words.
    if (initial) router.replace(`/search${modeParam ? `?${modeParam.slice(1)}` : ""}`);
  };
  return (
    <form action={withBase("/search")} method="get" onSubmit={submit} role="search" className="flex h-11 w-full items-center gap-2 rounded-[10px] bg-fill px-3 focus-within:ring-2 focus-within:ring-accent-ink/70 lg:h-10 lg:max-w-xl">
      <Search className="h-[18px] w-[18px] shrink-0 text-ink-3" aria-hidden />
      <input
        ref={input}
        type="search"
        name="q"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={d.header.search}
        aria-label={d.header.search}
        enterKeyHint="search"
        autoFocus={!initial}
        className="h-full w-full min-w-0 bg-transparent text-[17px] outline-none placeholder:text-ink-3 lg:text-[15px] [&::-webkit-search-cancel-button]:hidden"
      />
      {mode && mode !== "hybrid" && <input type="hidden" name="mode" value={mode} />}
      {q && (
        <button type="button" onClick={clear} aria-label={d.header.clear} className="-mr-2.5 grid h-11 w-11 shrink-0 place-items-center lg:mr-0 desk:h-6 lg:w-6">
          <span className="grid h-[18px] w-[18px] place-items-center rounded-full bg-ink-3/60 text-paper">
            <X className="h-3 w-3" strokeWidth={3} />
          </span>
        </button>
      )}
    </form>
  );
}
