import { cookies, headers } from "next/headers";
import { DEFAULT_LANG, LANG_COOKIE, isLang, t, type Lang } from "@/lib/i18n";

/**
 * The language a browser asks for first, among the two the Brain speaks: "en-US,en;q=0.9" is en,
 * "pt-BR" is pt. Anything else (or nothing) is the default.
 */
export function langFromHeader(accept: string | null | undefined): Lang {
  if (!accept) return DEFAULT_LANG;
  const ranked = accept
    .split(",")
    .map((part, i) => {
      const [tag, ...params] = part.trim().toLowerCase().split(";");
      const q = Number(params.find((p) => p.trim().startsWith("q="))?.split("=")[1] ?? 1);
      return { base: tag.split("-")[0], q: Number.isFinite(q) ? q : 0, i };
    })
    .filter((x) => x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  const hit = ranked.find((x) => isLang(x.base));
  return hit ? (hit.base as Lang) : DEFAULT_LANG;
}

/**
 * The reader's language, for server components and route handlers: the choice made in Ajustes, or,
 * before there is one (Welcome, Login, Register on a first visit), the browser's own language.
 */
export async function getLang(): Promise<Lang> {
  const value = (await cookies()).get(LANG_COOKIE)?.value;
  if (isLang(value)) return value;
  return langFromHeader((await headers()).get("accept-language"));
}

/** Convenience for server components: `const { lang, d } = await dict();` */
export async function dict() {
  const lang = await getLang();
  return { lang, d: t(lang) };
}
