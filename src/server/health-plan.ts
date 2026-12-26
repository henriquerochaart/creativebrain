/**
 * The decision behind the weekly video check (server/health.ts), kept free of the database and
 * the network so every branch is tested (tests/health.test.ts).
 */
export type VideoState = {
  status: string;
  /** An understanding from an earlier run: what must never be made worse. */
  hasUnderstanding: boolean;
  /** An address to ask the platform with (false for an uploaded file). */
  hasSource: boolean;
  noFilePlatform: boolean;
  /** A media key was recorded… */
  hadMedia: boolean;
  /** …and the object is still in storage. */
  mediaOk: boolean;
  pictureOk: boolean;
  /** What the platform answered, once asked. */
  source?: { answers: boolean; hasFile: boolean };
};

export type Action =
  | { do: "healthy" }
  | { do: "resolve" }
  | { do: "reinterpret"; safe: boolean }
  | { do: "restore" }
  | { do: "picture" }
  | { do: "kept" }
  | { do: "gone" };

/**
 * What to do with one video, given what storage holds and, once asked, what the platform said.
 * `resolve` means: ask the platform, then
 * call again with `source` filled in.
 */
export function planCheck(s: VideoState): Action {
  const understood = s.status === "understood";
  if (understood && s.mediaOk && s.pictureOk) return { do: "healthy" };

  if (!s.hasSource) {
    // An uploaded file: storage is the only copy there ever was.
    if (!s.mediaOk) return { do: "gone" };
    if (!understood) return { do: "reinterpret", safe: s.hasUnderstanding };
    return { do: "picture" };
  }

  // YouTube and the like: understood from the page, the picture in place, nothing more to get.
  if (understood && s.pictureOk && !s.hadMedia && s.noFilePlatform) return { do: "kept" };
  if (!s.source) return { do: "resolve" };

  if (s.source.hasFile && (!s.mediaOk || !understood)) return { do: "reinterpret", safe: s.hasUnderstanding };
  if (!s.source.answers) return { do: "gone" };
  if (!understood) return s.hasUnderstanding ? { do: "restore" } : { do: "reinterpret", safe: false };
  return s.pictureOk ? { do: "kept" } : { do: "picture" };
}
