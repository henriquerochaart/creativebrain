import Link from "next/link";
import { Bookmark, Compass, Folder, FolderKanban, Inbox, LayoutDashboard, LayoutGrid, LineChart, Network, Search, Settings, Sparkles, WandSparkles } from "lucide-react";
import { NavLink } from "./nav-link";
import { areaCounts, listCollections, statusCounts } from "@/server/references";
import { AREAS, TODO_AREAS } from "@/server/taxonomy";
import { AREA_ICON } from "@/lib/emoji";
import { Thing } from "@/components/thing";
import { dict } from "@/server/lang";
import { Emoji } from "@/components/emoji";
import { AddButton } from "@/components/library-client";

async function safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

export async function Sidebar() {
  const { d } = await dict();
  const [counts, collections, areas] = await Promise.all([
    safe(statusCounts, {} as Record<string, number>),
    safe(listCollections, []),
    safe(areaCounts, {} as Record<string, { total: number; todo: number }>),
  ]);
  const inbox = (counts.queued ?? 0) + (counts.processing ?? 0) + (counts.failed ?? 0);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    // The wide-screen navigation, with no header above it: Add (the screen's primary action) and
    // Search lead, the way a Mac app's sidebar carries its search. Position, width and visibility
    // live on the wrapper in the root layout; a phone uses the tab bar and Settings instead.
    <aside className="px-3 py-5">
      <AddButton className="mb-4 h-9 w-full text-[13px]" />
      <nav aria-label={d.app.short} className="space-y-0.5">
        <NavLink href="/search" label={d.tabs.search} icon={<Search />} />
        <NavLink href="/" label={d.nav.all} count={total} icon={<LayoutGrid />} />
        <NavLink href="/inbox" label={d.nav.inbox} count={inbox} accent={inbox > 0} icon={<Inbox />} />
        <NavLink href="/saved" label={d.nav.saved} icon={<Bookmark />} />
        <NavLink href="/discover" label={d.nav.discover} icon={<Compass />} />
      </nav>

      <div className="mt-6">
        <h2 id="side-areas" className="eyebrow mb-1 block px-2.5">{d.home.categories}</h2>
        <nav aria-labelledby="side-areas" className="space-y-0.5">
          {AREAS.map((a) => (
            <NavLink
              key={a}
              href={`/a/${a}`}
              label={d.areas.names[a]}
              count={TODO_AREAS.includes(a) ? areas[a]?.todo : areas[a]?.total}
              icon={<Thing name={AREA_ICON[a]} className="h-5 w-5" />}
            />
          ))}
        </nav>
      </div>

      <div className="mt-6">
        <h2 id="side-brain" className="eyebrow mb-1 block px-2.5">{d.nav.brain}</h2>
        <nav aria-labelledby="side-brain" className="space-y-0.5">
          <NavLink href="/think" label={d.nav.think} icon={<Sparkles />} />
          <NavLink href="/assist" label={d.nav.assistant} icon={<WandSparkles />} />
          <NavLink href="/moodboards" label={d.nav.moodboards} icon={<LayoutDashboard />} />
          <NavLink href="/projects" label={d.nav.projects} icon={<FolderKanban />} />
          <NavLink href="/graph" label={d.nav.graph} icon={<Network />} />
          <NavLink href="/patterns" label={d.nav.patterns} icon={<LineChart />} />
        </nav>
      </div>

      <div className="mt-6">
        <div className="mb-1 flex items-center justify-between px-2.5">
          <h2 id="side-collections" className="eyebrow">{d.nav.collections}</h2>
          <Link href="/collections" className="text-[13px] text-accent-ink hover:opacity-80">
            {d.nav.seeAll}
          </Link>
        </div>
        <nav aria-labelledby="side-collections" className="space-y-0.5">
          {collections.slice(0, 12).map((c) => (
            <NavLink key={c.id} href={`/collections/${c.slug}`} label={c.name} count={c.count} icon={c.emoji ? <span className="text-[15px] leading-none"><Emoji char={c.emoji} /></span> : <Folder />} />
          ))}
          {!collections.length && <p className="px-2.5 py-1 text-[13px] text-ink-3">{d.nav.noCollections}</p>}
        </nav>
      </div>

      <nav aria-label={d.nav.settings} className="mt-6">
        <NavLink href="/settings" label={d.nav.settings} icon={<Settings />} />
      </nav>

    </aside>
  );
}

