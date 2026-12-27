import type { Metadata } from "next";
import type { Dict } from "@/lib/i18n";
import { dict } from "./lang";

/**
 * A screen's own <title> ("Lugares · Brain" through the root template). Next announces a client
 * navigation to screen readers by the new title, so a screen without one is silent.
 */
export function titled(pick: (d: Dict) => string) {
  return async function generateMetadata(): Promise<Metadata> {
    const { d } = await dict();
    return { title: pick(d) };
  };
}
