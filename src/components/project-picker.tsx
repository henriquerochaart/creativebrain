"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FolderPlus, Check } from "lucide-react";
import { api, errorText } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useT } from "./lang-provider";
import { usePopover } from "./use-popover";

type P = { id: string; name: string };

export function ProjectPicker({ referenceId, projects, member }: { referenceId: string; projects: P[]; member: P[] }) {
  const router = useRouter();
  const d = useT();
  const { open, wrapper, trigger, toggle: toggleMenu, up } = usePopover();
  const [name, setName] = useState("");
  // As in the collection picker: membership changes at the tap, the server confirms it.
  const [memberIds, setMemberIds] = useState(() => new Set(member.map((m) => m.id)));
  const [made, setMade] = useState<P[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = [...projects, ...made.filter((m) => !projects.some((p) => p.id === m.id))];
  const flip = (id: string, on: boolean) =>
    setMemberIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  async function toggle(p: P) {
    const had = memberIds.has(p.id);
    flip(p.id, !had);
    setBusy(p.id);
    setError(null);
    try {
      if (had) await api(`/api/projects/${p.id}/references?referenceId=${referenceId}`, { method: "DELETE" });
      else await api(`/api/projects/${p.id}/references`, { method: "POST", body: JSON.stringify({ referenceId }) });
      router.refresh();
    } catch (err) {
      flip(p.id, had);
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }
  async function create() {
    if (!name.trim()) return;
    setError(null);
    try {
      const res = await api<{ project: P }>("/api/projects", { method: "POST", body: JSON.stringify({ name }) });
      await api(`/api/projects/${res.project.id}/references`, { method: "POST", body: JSON.stringify({ referenceId }) });
      setMade((m) => [...m, res.project]);
      flip(res.project.id, true);
      setName("");
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <div ref={wrapper} className="relative">
      <button ref={trigger} type="button" onClick={toggleMenu} aria-expanded={open} aria-haspopup="true" className="btn-gray h-11 px-3.5 text-[15px] desk:h-9 desk:text-[13px]">
        <FolderPlus className="h-3.5 w-3.5" /> {memberIds.size ? d.reference.projects(memberIds.size) : d.reference.addToProject}
      </button>
      {open && (
        <div className={cn("material fixed inset-x-4 bottom-28 z-50 rounded-[20px] p-2 shadow-[0_10px_40px_rgba(0,0,0,0.22)] ring-1 ring-black/5 lg:absolute lg:inset-x-auto lg:left-0 lg:w-64 lg:rounded-[14px] lg:p-1.5 dark:ring-white/10", up ? "lg:bottom-full lg:mb-2" : "lg:bottom-auto lg:mt-2")}>
          <ul className="max-h-64 overflow-y-auto">
            {projects.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => void toggle(p)} className="flex min-h-11 w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[15px] hover:bg-paper-2 focus-visible:bg-paper-2 desk:min-h-0 desk:text-[13px]">
                  <span className="truncate">{p.name}</span>
                  {memberIds.has(p.id) && <Check className="h-3.5 w-3.5" />}
                </button>
              </li>
            ))}
            {!projects.length && <li className="px-2 py-1.5 text-[13px] text-ink-3">{d.reference.noOpenProjects}</li>}
          </ul>
          <form
            className="mt-1 flex gap-1 border-t border-line pt-2"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={d.reference.newProject} aria-label={d.reference.newProject} className="h-11 w-full rounded-lg bg-paper-2 px-2 text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-accent-ink/70 desk:h-8 desk:text-[13px]" />
            <button type="submit" className="btn-filled h-11 shrink-0 px-3 text-[15px] desk:h-8 desk:text-[12px]">
              {d.reference.add}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
