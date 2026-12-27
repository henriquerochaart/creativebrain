"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { api, errorText } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useT } from "./lang-provider";
import { Thing } from "./thing";
import { AREA_ICON } from "@/lib/emoji";

/** The check of a reminder (a place visited, an AI idea tried), as a labelled button for the reference page. */
export function DoneButton({ id, done, area }: { id: string; done: boolean; area: string }) {
  const router = useRouter();
  const d = useT();
  const [on, setOn] = useState(done);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        aria-pressed={on}
        onClick={async () => {
          const next = !on;
          setOn(next);
          setError(null);
          try {
            await api(`/api/references/${id}`, { method: "PATCH", body: JSON.stringify({ done: next }) });
            router.refresh();
          } catch (err) {
            setOn(!next);
            setError(errorText(err) || d.areas.saveFailed);
          }
        }}
        // Gray either way: the page's one filled button is Original. Done shows as a filled check.
        className="btn-gray h-11 px-3.5 text-[15px] desk:h-9 desk:text-[13px]"
      >
        {on ? (
          <span className="grid h-[18px] w-[18px] place-items-center rounded-full bg-accent text-on-accent">
            <Check className="h-3 w-3" strokeWidth={3.5} />
          </span>
        ) : (
          <span className="h-[18px] w-[18px] rounded-full border-2 border-current" />
        )}
        {on ? d.areas.doneLabel[area] : d.areas.mark[area]}
      </button>
      {error && (
        <span role="alert" className="self-center text-[13px] text-danger">
          {error}
        </span>
      )}
    </>
  );
}

/** Which areas a reference is in, as pills to switch on and off. A choice by hand outlives a new reading. */
export function AreaPicker({ id, areas, all }: { id: string; areas: string[]; all: readonly string[] }) {
  const router = useRouter();
  const d = useT();
  const [on, setOn] = useState<string[]>(areas);
  const [error, setError] = useState<string | null>(null);
  async function toggle(area: string) {
    const before = on;
    const next = on.includes(area) ? on.filter((a) => a !== area) : [...on, area];
    setOn(next);
    setError(null);
    try {
      await api(`/api/references/${id}`, { method: "PATCH", body: JSON.stringify({ areas: next }) });
      router.refresh();
    } catch (err) {
      setOn(before);
      setError(errorText(err) || d.areas.saveFailed);
    }
  }
  return (
    <div>
      <div className="scroll-row -mx-4 gap-2 scroll-px-4 px-4 sm:mx-0 sm:flex-wrap sm:px-0" data-no-pull role="group" aria-label={d.areas.edit}>
        {all.map((a) => {
          const selected = on.includes(a);
          return (
            <button
              key={a}
              type="button"
              aria-pressed={selected}
              onClick={() => toggle(a)}
              className={cn(
                "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full pl-1.5 pr-3.5 text-[15px] font-medium transition-colors desk:h-9 desk:text-[13px]",
                selected ? "bg-accent text-on-accent" : "bg-fill text-ink hover:bg-fill-2",
              )}
            >
              <Thing name={AREA_ICON[a]} className="h-7 w-7 desk:h-6 desk:w-6" />
              {d.areas.names[a]}
            </button>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-[13px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
