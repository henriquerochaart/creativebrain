import Link from "next/link";
import { dict } from "@/server/lang";
import { Mascot } from "@/components/mascot";

/**
 * A reference, area or collection that is not there, inside the app's shell: the tab bar and the
 * sidebar stay, so the way out is where it always is. Brain sits on a fill, which keeps his dark
 * strokes visible on a black background.
 */
export async function generateMetadata() {
  const { d } = await dict();
  return { title: d.notFound.title.replace(/\.$/, "") };
}

export default async function NotFound() {
  const { d } = await dict();
  return (
    <div className="flex flex-col items-center gap-4 rounded-[28px] bg-paper-2 px-6 py-14 text-center">
      <Mascot pose="surpreso" className="h-36 w-36" />
      <h1 className="title-2">{d.notFound.title}</h1>
      <Link href="/" className="btn-gray mt-1 h-11 px-4 text-[15px] desk:h-9 desk:text-[13px]">
        {d.errorPage.home}
      </Link>
    </div>
  );
}
