import { Suspense } from "react";
import { Sidebar } from "@/components/sidebar";
import { SectionBack } from "@/components/section-back";
import { AddFromQuery, AddProvider } from "@/components/add-sheet";
import { TabBar } from "@/components/tab-bar";
import { TabBarWithCounts } from "@/components/tab-bar-counts";
import { PullToRefresh } from "@/components/pull-to-refresh";
import { NavTracker } from "@/components/nav-tracker";
import { dict } from "@/server/lang";

/**
 * The app's shell, for every screen behind the login: no header; a phone navigates with the tab
 * bar, a wide screen with the sidebar. Pulling the content down refreshes it.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { d } = await dict();
  return (
    <AddProvider>
      {/* Keyboard: past the sidebar's two dozen stops straight to the screen. */}
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2.5 focus:text-[15px] focus:font-semibold focus:text-paper">
        {d.nav.skipToContent}
      </a>
      <NavTracker />
      <Suspense>
        <AddFromQuery />
      </Suspense>
      <div className="flex">
        <div className="hidden lg:sticky lg:top-0 lg:block lg:h-screen lg:w-60 lg:shrink-0 lg:overflow-y-auto lg:border-r lg:border-line lg:bg-paper-2/60">
          <Suspense fallback={<div className="h-full" />}>
            <Sidebar />
          </Suspense>
        </div>
        {/* Bottom padding clears the floating tab bar on a phone. */}
        <main id="content" tabIndex={-1} className="min-w-0 flex-1 px-4 pb-32 pt-6 outline-none sm:px-6 lg:px-10 lg:py-8">
          <PullToRefresh>
            <SectionBack />
            {children}
          </PullToRefresh>
        </main>
      </div>
      <Suspense fallback={<TabBar failed={0} />}>
        <TabBarWithCounts />
      </Suspense>
    </AddProvider>
  );
}
