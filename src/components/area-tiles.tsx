import Link from "next/link";
import { Thing } from "./thing";
import { AREA_ICON } from "@/lib/emoji";
import { AREAS, TODO_AREAS } from "@/server/taxonomy";
import type { Dict } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * The library's areas, first on Início, as Reminders shows its lists: an icon, a count, a name. For
 * places and AI ideas the count is what is still to do.
 */
export function AreaTiles({ counts, d }: { counts: Record<string, { total: number; todo: number }>; d: Dict }) {
  return (
    <nav aria-label={d.areas.edit} className="grid grid-cols-2 gap-2.5 sm:grid-cols-10 xl:grid-cols-7">
      {AREAS.map((a) => {
        const c = counts[a] ?? { total: 0, todo: 0 };
        const todo = TODO_AREAS.includes(a);
        const n = todo ? c.todo : c.total;
        return (
          <Link
            key={a}
            href={`/a/${a}`}
            aria-label={todo ? `${d.areas.names[a]}: ${d.areas.todoCount[a](n)}` : `${d.areas.names[a]}: ${d.areas.count(n)}`}
            // Phone: two columns, the last tile across both. From sm, the two reminder lists share
            // the first row and the five visual areas the second; at xl all seven in one row.
            className={cn(
              "flex flex-col justify-between rounded-[20px] bg-paper-2 p-3 transition-[transform,background-color] duration-150 hover:bg-fill active:scale-[0.97]",
              "min-h-[76px] sm:min-h-[92px] xl:col-span-1",
              todo ? "sm:col-span-5" : "sm:col-span-2",
              a === AREAS[AREAS.length - 1] && "col-span-2 sm:col-span-2",
            )}
          >
            <span className="flex items-start justify-between gap-2" aria-hidden>
              <Thing name={AREA_ICON[a]} className="h-9 w-9 sm:h-10 sm:w-10" />
              {/* No number for an empty area: a row of zeros reads as a scoreboard, not a library. */}
              {n > 0 && (
                <span className="text-right">
                  <span className="block text-[22px] font-bold leading-7 tabular-nums">{n}</span>
                  {/* Says what the number counts where it is not everything: what is still to do. */}
                  {todo && <span className="block text-[11px] font-semibold leading-[13px] text-ink-2">{d.areas.todo[a]}</span>}
                </span>
              )}
            </span>
            <span className="mt-1 text-[15px] font-semibold leading-5" aria-hidden>{d.areas.names[a]}</span>
          </Link>
        );
      })}
    </nav>
  );
}
