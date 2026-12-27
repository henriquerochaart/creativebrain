import { AssistMode } from "@/components/assist-mode";
import { dict } from "@/server/lang";
import { titled } from "@/server/page-title";

export const generateMetadata = titled((d) => d.nav.assistant);

export default async function AssistPage() {
  const { d } = await dict();
  return (
    // The title sits on the same column as the content below it.
    <div className="mx-auto max-w-6xl space-y-8">
      <header>
        <h1 className="large-title">{d.assist.title}</h1>
      </header>
      <AssistMode />
    </div>
  );
}
