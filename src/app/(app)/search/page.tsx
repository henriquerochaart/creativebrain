import Link from "next/link";
import { search, type SearchMode } from "@/server/search";
import { toPublic } from "@/server/references";
import { ReferenceGrid } from "@/components/reference-grid";
import { WhyThese } from "@/components/why-these";
import { SearchField } from "@/components/search-field";
import { cn } from "@/lib/utils";
import { dict } from "@/server/lang";
import { titled } from "@/server/page-title";

const MODES: SearchMode[] = ["hybrid", "keyword", "semantic", "conceptual", "visual"];

export const generateMetadata = titled((d) => d.tabs.search);

export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { lang, d } = await dict();
  const sp = await searchParams;
  const q = sp.q?.trim() ?? "";
  const mode = (sp.mode as SearchMode) ?? "hybrid";
  const result = q ? await search(q, { mode, limit: 40 }) : null;
  const refs = result?.hits.map((h) => toPublic(h.reference)) ?? [];
  const titles = Object.fromEntries(refs.map((r) => [r.id, r.title ?? d.card.untitled]));
  const sourcesById: Record<string, string[]> = Object.fromEntries((result?.hits ?? []).map((h) => [h.reference.id, Object.keys(h.sources)]));
  return (
    <div className="space-y-8">
      <header>
        <h1 className="large-title">{d.tabs.search}</h1>
        <div className="mt-3">
          <SearchField key={q} initial={q} mode={mode} />
        </div>
        {result && (
          <>
            {/* No "0 referências" over the empty state, which already says nothing was found. */}
            {(result.total > 0 || result.degraded) && (
              // The results' heading: the cards' titles sit under it in the outline.
              <h2 className="mt-3 text-sm font-normal text-ink-2">
                {result.total > 0 ? d.search.references(result.total) : null}
                {result.degraded ? `${result.total > 0 ? " · " : ""}${result.degraded}` : ""}
              </h2>
            )}
            {/* One sideways row on a phone, as Início's rows: five 44 pt pills would wrap into two. */}
            <div data-no-pull className="scroll-row -mx-4 mt-3 gap-1 scroll-px-4 px-4 sm:-mx-6 sm:scroll-px-6 sm:px-6 lg:mx-0 lg:flex-wrap lg:px-0">
              {MODES.map((m) => (
                <Link key={m} href={`/search?q=${encodeURIComponent(q)}&mode=${m}`} title={d.search.modes[m].hint} className={cn("inline-flex h-11 items-center rounded-full px-3.5 text-[15px] desk:h-7 desk:px-3 desk:text-[13px]", mode === m ? "bg-accent font-medium text-on-accent" : "text-ink-2 hover:bg-fill")}>
                  {d.search.modes[m].label}
                </Link>
              ))}
            </div>
          </>
        )}
      </header>
      <ReferenceGrid references={refs} lang={lang} kindsById={sourcesById} empty={q ? d.search.emptyNoMatch : d.search.emptyType} mascot={q ? "surpreso" : "pensando"} />
      {/* The explanation follows the results: it is about them, and above a short list it pushed them off a phone screen. */}
      {q && refs.length > 1 && <WhyThese query={q} ids={refs.slice(0, 12).map((r) => r.id)} titles={titles} />}
    </div>
  );
}
