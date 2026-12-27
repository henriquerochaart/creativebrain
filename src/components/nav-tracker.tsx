"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { trackPath } from "@/lib/nav-history";

/** Feeds `nav-history`: every path the app shows in this tab. Renders nothing. */
export function NavTracker() {
  const pathname = usePathname();
  useEffect(() => trackPath(pathname), [pathname]);
  return null;
}
