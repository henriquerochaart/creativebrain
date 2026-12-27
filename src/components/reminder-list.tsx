"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Check } from "lucide-react";
import { api, errorText } from "@/lib/api";
import { cn, displayTitle } from "@/lib/utils";
import { platformLabel } from "@/lib/i18n";
import { AREA_ICON } from "@/lib/emoji";
import type { PublicReference } from "@/server/references";
import { useLang, useT } from "./lang-provider";
import { useAdd } from "./add-sheet";
import { Thumb } from "./thumb";
import { Thing } from "./thing";

type Row = PublicReference;

/**
 * A reminder list (places to go, AI ideas to try), as Reminders keeps one: a ticked row stays where
 * it is, checked and dimmed, until the person leaves the screen, so nothing moves under the finger
 * and focus stays on the check. A toast says what changed and offers Desfazer. The page refreshes
 * behind it (counts in the tiles and the sidebar); rows ticked here are kept in place through that.
 */
export function ReminderList({ rows, area }: { rows: Row[]; area: string }) {
  const router = useRouter();
  const d = useT();
  const lang = useLang();
  const { notify } = useAdd();
  // Rows ticked or unticked on this screen: their state, and the row itself with its place in the
  // list, so a refresh that drops them from `rows` does not take them away.
  const [kept, setKept] = useState<Map<string, { row: Row; index: number; done: boolean }>>(new Map());

  const shown = [...rows];
  for (const [id, k] of kept) if (!shown.some((r) => r.id === id)) shown.splice(Math.min(k.index, shown.length), 0, k.row);

  async function save(row: Row, index: number, done: boolean, quiet = false) {
    setKept((m) => new Map(m).set(row.id, { row, index, done }));
    // The toast comes with the tap, so its Desfazer is always this row's: waiting for the server
    // left the previous row's toast (and its undo) on screen during a slow request.
    if (!quiet) {
      const name = row.ai.place?.name ?? displayTitle(row.title, d.card.untitled);
      notify({
        kind: "done",
        text: done ? `${d.areas.doneLabel[area]}: ${name}` : `${d.areas.todo[area]}: ${name}`,
        action: { label: d.areas.undo, run: () => void save(row, index, !done, true) },
      });
    }
    try {
      await api(`/api/references/${row.id}`, { method: "PATCH", body: JSON.stringify({ done }) });
      router.refresh();
    } catch (err) {
      setKept((m) => new Map(m).set(row.id, { row, index, done: !done }));
      notify({ kind: "err", text: errorText(err) });
    }
  }


  // Places in more than one city read as Reminders' sections: one list per city, the biggest first.
  const cityOf = (r: Row) => (area === "places" ? (r.ai.place?.city ?? null) : null);
  const cities = [...new Set(shown.map(cityOf))];
  const grouped = area === "places" && cities.filter(Boolean).length > 1;
  const groups: { city: string | null; rows: Row[] }[] = grouped
    ? cities.map((city) => ({ city, rows: shown.filter((r) => cityOf(r) === city) })).sort((a, b) => (a.city === null ? 1 : b.city === null ? -1 : b.rows.length - a.rows.length))
    : [{ city: null, rows: shown }];

  const row = (r: Row) => {
    const i = shown.indexOf(r);

    const done = kept.get(r.id)?.done ?? r.doneAt !== null;
    const name = r.ai.place?.name ?? displayTitle(r.title, d.card.untitled);
    const where = area === "places" ? [grouped ? null : r.ai.place?.city, r.ai.place?.country !== "Brasil" ? r.ai.place?.country : null].filter(Boolean).join(", ") : null;
    return (
      <li key={r.id} className="flex items-start gap-1 py-2 pl-1.5 pr-3">
        <button
          type="button"
          aria-pressed={done}
          aria-label={`${d.areas.doneLabel[area]}: ${name}`}
          onClick={() => void save(r, i, !done)}
          className="mt-1.5 grid h-11 w-11 shrink-0 place-items-center rounded-full transition-transform active:scale-90"
        >
          <span className={cn("grid h-[26px] w-[26px] place-items-center rounded-full border-2 transition-colors", done ? "border-accent bg-accent text-on-accent" : "border-ink-3")}>
            {done && <Check className="h-4 w-4" strokeWidth={3} />}
          </span>
        </button>
        <Link href={`/r/${r.id}`} className="flex min-w-0 flex-1 items-start gap-3 rounded-[14px] py-1 transition-opacity hover:opacity-80">
          <span className="min-w-0 flex-1">
            <span className={cn("line-clamp-2 text-[17px] font-semibold leading-[22px]", done && "text-ink-3 line-through decoration-1")}>{name}</span>
            {/* What to do first: it is the reminder. Where, after it. */}
            {r.ai.todo && <span className={cn("mt-0.5 line-clamp-2 text-[15px] leading-5", done ? "text-ink-3" : "text-ink")}>{r.ai.todo}</span>}
            <span className="mt-0.5 block truncate text-[13px] leading-[18px] text-ink-2">{where || platformLabel(lang, r.sourcePlatform)}</span>
          </span>
          <span className={cn("grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-[12px] bg-fill sm:h-14 sm:w-14", done && "opacity-60")}>
            {/* A written idea has no picture: the area's icon holds its place rather than a blank tile. */}
            {r.thumbnailUrl ? (
              <Thumb decorative reference={r} lang={lang} sizes="56px" className="aspect-square h-full w-full object-cover [&_p]:hidden [&_svg]:h-6 [&_svg]:w-6" />
            ) : (
              <Thing name={AREA_ICON[area]} className="h-8 w-8" />
            )}
          </span>
        </Link>
      </li>
    );
  };

  return (
    <div className="space-y-6">
      {groups.map((g) => (
        <section key={g.city ?? "none"}>
          {grouped && <h2 className="eyebrow mb-2 px-1">{g.city ?? d.areas.noCity}</h2>}
          <ul className="divide-y divide-line overflow-hidden rounded-[22px] bg-paper-2">{g.rows.map(row)}</ul>
        </section>
      ))}
    </div>
  );
}
