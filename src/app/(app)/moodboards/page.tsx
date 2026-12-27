import Link from "next/link";
import { listBoards } from "@/server/creative";
import { MoodboardGenerator } from "@/components/moodboard-generator";
import { timeAgo, localeOf } from "@/lib/utils";
import { dict } from "@/server/lang";
import { titled } from "@/server/page-title";

export const generateMetadata = titled((d) => d.nav.moodboards);

export default async function MoodboardsPage() {
  const { lang, d } = await dict();
  const boards = await listBoards();
  return (
    // The title sits on the same column as the content below it.
    <div className="mx-auto max-w-3xl space-y-10">
      <header>
        <h1 className="large-title">{d.moodboards.title}</h1>
      </header>
      <MoodboardGenerator />
      <section>
        <h2 className="eyebrow mb-3">{d.moodboards.boards} · {boards.length}</h2>
        <ul className="divide-y divide-line overflow-hidden rounded-[14px] bg-paper-2">
          {boards.map((b) => (
            <li key={b.id}>
              <Link href={`/moodboards/${b.id}`} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-fill">
                <div className="min-w-0">
                  <p className="truncate text-lg font-medium">{b.title}</p>
                  <p className="truncate text-[13px] text-ink-2">{b.brief}</p>
                </div>
                <span className="shrink-0 text-[12px] text-ink-3">{timeAgo(b.createdAt, d, localeOf(lang))}</span>
              </Link>
            </li>
          ))}
          {!boards.length && <li className="px-5 py-10 text-center text-sm text-ink-3">{d.moodboards.empty}</li>}
        </ul>
      </section>
    </div>
  );
}
