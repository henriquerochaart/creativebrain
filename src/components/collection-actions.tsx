"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import { api, errorText } from "@/lib/api";
import { useT } from "./lang-provider";
import { Emoji } from "./emoji";

export function NewCollection() {
  const router = useRouter();
  const d = useT();
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex w-full items-center gap-2 sm:w-auto"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim() || busy) return;
        setBusy(true);
        try {
          await api("/api/collections", { method: "POST", body: JSON.stringify({ name, emoji: emoji || null }) });
          setName("");
          setEmoji("");
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      <input value={emoji} onChange={(e) => setEmoji(e.target.value)} placeholder="🔥" aria-label={d.collections.emoji} className="h-11 w-12 rounded-[10px] bg-fill text-center text-[17px] outline-none focus:ring-2 focus:ring-accent-ink/70 lg:h-10 lg:text-sm" />
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder={d.collections.namePlaceholder} aria-label={d.collections.namePlaceholder} className="h-11 min-w-0 flex-1 rounded-[10px] bg-fill px-3.5 sm:w-56 sm:flex-none text-[15px] outline-none placeholder:text-ink-3 focus:ring-2 focus:ring-accent-ink/70 lg:h-10 lg:text-sm" />
      <button type="submit" disabled={busy} className="btn-filled h-11 shrink-0 whitespace-nowrap px-4 text-[15px] desk:h-10 desk:text-sm">
        {d.collections.create}
      </button>
    </form>
  );
}

/**
 * The collection's title, renamed in place: Renomear turns the name and emoji into fields, Salvar
 * keeps them. The address stays the same, so links to the collection keep working.
 */
export function CollectionTitle({ id, name, emoji, auto }: { id: string; name: string; emoji: string | null; auto: boolean }) {
  const router = useRouter();
  const d = useT();
  const [editing, setEditing] = useState(false);
  const [n, setN] = useState(name);
  const [e, setE] = useState(emoji ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!editing)
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          {auto && <p className="eyebrow">{d.collections.auto}</p>}
          <h1 className="large-title mt-1 break-words">
            {emoji ? <Emoji char={emoji} className="mr-2" /> : null}
            {name}
          </h1>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setEditing(true)} className="btn-gray h-11 px-3.5 text-[15px] desk:h-9 desk:text-[13px]">
            <Pencil className="h-3.5 w-3.5" aria-hidden /> {d.collections.rename}
          </button>
          <DeleteCollection id={id} />
        </div>
      </div>
    );
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={async (ev) => {
        ev.preventDefault();
        const next = n.trim();
        if (!next || busy) return;
        setBusy(true);
        setError(null);
        try {
          await api(`/api/collections/${id}`, { method: "PATCH", body: JSON.stringify({ name: next, emoji: e.trim() || null }) });
          setEditing(false);
          router.refresh();
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <input value={e} onChange={(ev) => setE(ev.target.value)} placeholder="🔥" aria-label={d.collections.emoji} className="h-12 w-14 rounded-[12px] bg-fill text-center text-[22px] outline-none focus:ring-2 focus:ring-accent-ink/70" />
      <input value={n} onChange={(ev) => setN(ev.target.value)} autoFocus aria-label={d.collections.namePlaceholder} className="h-12 min-w-0 flex-1 rounded-[12px] bg-fill px-3.5 text-[22px] font-bold outline-none focus:ring-2 focus:ring-accent-ink/70" />
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !n.trim()} className="btn-filled h-11 px-4 text-[15px] desk:h-9 desk:text-[13px]">
          {d.collections.save}
        </button>
        <button
          type="button"
          onClick={() => {
            setN(name);
            setE(emoji ?? "");
            setEditing(false);
          }}
          className="btn-gray h-11 px-4 text-[15px] desk:h-9 desk:text-[13px]"
        >
          {d.collections.cancel}
        </button>
      </div>
      {error && (
        <p role="alert" className="w-full text-[13px] text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

export function DeleteCollection({ id }: { id: string }) {
  const router = useRouter();
  const d = useT();
  const [confirm, setConfirm] = useState(false);
  return (
    <button
      type="button"
      onBlur={() => setConfirm(false)}
      onClick={async () => {
        if (!confirm) return setConfirm(true);
        await api(`/api/collections/${id}`, { method: "DELETE" });
        router.push("/collections");
        router.refresh();
      }}
      className="btn-gray h-11 px-3.5 text-[15px] text-danger desk:h-9 desk:text-[13px]"
    >
      {confirm ? d.collections.confirmDelete : d.collections.delete}
    </button>
  );
}
