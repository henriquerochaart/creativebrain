import Link from "next/link";
import { notFound } from "next/navigation";
import { listReferences, toPublic } from "@/server/references";
import { AREAS, TODO_AREAS, type Area } from "@/server/taxonomy";
import { ReferenceGrid } from "@/components/reference-grid";
import { Thing } from "@/components/thing";
import { Mascot } from "@/components/mascot";
import { AddButton } from "@/components/library-client";
import { ReminderList } from "@/components/reminder-list";
import { dict } from "@/server/lang";
import { AREA_ICON } from "@/lib/emoji";
import { cn } from "@/lib/utils";

/**
 * One area of the library. Places and AI ideas are reminders: a list to tick off, split in what is
 * still to do and what is done. The other areas are a masonry of pictures.
 */
export async function generateMetadata({ params }: { params: Promise<{ area: string }> }) {
  const { d } = await dict();
  const { area } = await params;
  if (!d.areas.names[area]) notFound();
  return { title: d.areas.names[area] };
}

export default async function AreaPage({ params, searchParams }: { params: Promise<{ area: string }>; searchParams: Promise<{ done?: string }> }) {
  const { lang, d } = await dict();
  const { area: raw } = await params;
  if (!AREAS.includes(raw as Area)) notFound();
  const area = raw as Area;
  const todoArea = TODO_AREAS.includes(area);
  const done = todoArea && (await searchParams).done === "1";
  const rows = await listReferences({ area, limit: 300, ...(todoArea ? { done } : {}) });
  const refs = rows.map(toPublic);

  return (
    <div className="space-y-6">
      <h1 className="large-title">
        <Thing name={AREA_ICON[area]} className="-mt-1 mr-2 h-11 w-11 align-middle" />
        {d.areas.names[area]}
      </h1>

      {todoArea && (
        <nav aria-label={d.areas.names[area]} className="grid max-w-sm grid-cols-2 rounded-[10px] bg-fill p-0.5">
          {[false, true].map((isDone) => (
            <Link
              key={String(isDone)}
              href={isDone ? `/a/${area}?done=1` : `/a/${area}`}
              replace
              aria-current={done === isDone ? "page" : undefined}
              className={cn(
                "grid h-10 place-items-center rounded-[8px] text-[15px] font-semibold transition-colors desk:h-8 desk:text-[13px]",
                done === isDone ? "bg-surface text-ink shadow-[var(--card-shadow)] dark:bg-[#636366]" : "text-ink-2",
              )}
            >
              {isDone ? d.areas.done[area] : d.areas.todo[area]}
            </Link>
          ))}
        </nav>
      )}

      {refs.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-[28px] bg-paper-2 px-6 py-12 text-center">
          <Mascot pose="dormindo" className="h-28 w-28" />
          <p className="max-w-sm text-[17px] leading-[22px] text-ink">{done ? d.areas.emptyDone[area] : (d.areas.empty[area] ?? d.areas.emptyOther)}</p>
          {!done && <AddButton />}
        </div>
      ) : todoArea ? (
        <ReminderList key={done ? "done" : "todo"} rows={refs} area={area} />
      ) : (
        <ReferenceGrid references={refs} lang={lang} showStatus />
      )}
    </div>
  );
}
