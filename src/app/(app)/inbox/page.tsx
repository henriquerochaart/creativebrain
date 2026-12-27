import Link from "next/link";
import { LIST_COLUMNS } from "@/server/db/columns";
import { ReferenceGrid } from "@/components/reference-grid";
import { LiveRefresh } from "@/components/live-refresh";
import { StatusDot } from "@/components/status-dot";
import { db } from "@/server/db/client";
import { references } from "@/server/db/schema";
import { toPublic, failStuck } from "@/server/references";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { userId } from "@/server/tenant";
import { ReprocessButton } from "@/components/reference-actions";
import { dict } from "@/server/lang";
import { failureText } from "@/lib/failure";
import { ReprocessStale } from "@/components/reprocess-stale";
import { titled } from "@/server/page-title";

// A bit past the pipeline routes' own maxDuration=300s. Past this, a reference still reading
// "queued"/"processing" almost certainly isn't being worked on: the serverless function that was
// understanding it got killed by the platform before its own try/catch could mark it failed.
const STALE_MS = 6 * 60 * 1000;

export const generateMetadata = titled((d) => d.nav.inbox);

export default async function InboxPage() {
  await failStuck().catch(() => 0);
  const { lang, d } = await dict();
  const uid = await userId();
  const active = await db.select(LIST_COLUMNS).from(references).where(and(eq(references.userId, uid), inArray(references.status, ["queued", "processing", "failed"]))).orderBy(desc(references.createdAt)).limit(100);
  const recent = await db
    .select(LIST_COLUMNS)
    .from(references)
    .where(and(eq(references.userId, uid), sql`${references.status} = \'understood\' AND ${references.processedAt} > now() - interval \'48 hours\'`))
    .orderBy(desc(references.processedAt))
    .limit(60);
  const failed = active.filter((r) => r.status === "failed");
  const stale = active.filter((r) => r.status !== "failed" && Date.now() - r.updatedAt.getTime() > STALE_MS);
  const staleIds = new Set(stale.map((r) => r.id));
  const running = active.filter((r) => r.status !== "failed" && !staleIds.has(r.id));
  return (
    <div className="space-y-10">
      <header>
        <h1 className="large-title">{d.inbox.title}</h1>
      </header>

      {running.length > 0 && (
        <section>
          <h2 className="eyebrow mb-3">{d.inbox.processing} · {running.length}</h2>
          <ReferenceGrid references={running.map(toPublic)} lang={lang} showStatus />
        </section>
      )}

      {stale.length > 0 && (
        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="eyebrow">{d.inbox.stale} · {stale.length}</h2>
            <ReprocessStale ids={stale.map((r) => r.id)} />
          </div>
          <ul className="divide-y divide-line overflow-hidden rounded-[14px] bg-paper-2">
            {stale.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <Link href={`/r/${r.id}`} className="font-medium hover:underline">
                    {r.title ?? r.originalUrl ?? d.card.untitled}
                  </Link>
                </div>
                <div className="flex items-center gap-3">
                  <StatusDot status={r.status} step={r.processingStep} lang={lang} />
                  <ReprocessButton id={r.id} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {failed.length > 0 && (
        <section>
          <h2 className="eyebrow mb-3">{d.inbox.failed} · {failed.length}</h2>
          <ul className="divide-y divide-line overflow-hidden rounded-[14px] bg-paper-2">
            {failed.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <Link href={`/r/${r.id}`} className="font-medium hover:underline">
                    {r.title ?? r.originalUrl ?? d.card.untitled}
                  </Link>
                  {/* The whole line, not a tooltip a finger cannot reach; the raw error sits behind Detalhes on the reference. */}
                  <p className="line-clamp-2 text-[12px] text-danger">{failureText(d, r.error)}</p>
                </div>
                <div className="flex items-center gap-3">
                  <StatusDot status={r.status} lang={lang} />
                  <ReprocessButton id={r.id} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2 className="eyebrow mb-3">{d.inbox.recent} · {recent.length}</h2>
        <ReferenceGrid references={recent.map(toPublic)} lang={lang} empty={d.inbox.nothing48h} />
      </section>
      <LiveRefresh active={running.length > 0} />
    </div>
  );
}
