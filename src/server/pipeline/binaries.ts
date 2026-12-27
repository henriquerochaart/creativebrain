import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { env } from "../env";

const run = promisify(execFile);

/**
 * Resolves ffmpeg/ffprobe in this order: FFMPEG_PATH / FFPROBE_PATH env, a system binary on PATH,
 * then the static binaries shipped as optional dependencies (ffmpeg-static, ffprobe-static).
 * The static fallback is what makes video understanding work on Vercel and other serverless hosts.
 */
async function works(bin: string): Promise<boolean> {
  try {
    // A cold serverless function loads the ~70 MB static binary from a lazy disk on first run.
    await run(bin, ["-version"], { timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * One lookup at a time per process, and only a found binary is kept: a first probe that timed out
 * on a cold start must not leave every later video in that function without frames.
 */
function memo(find: () => Promise<string | null>): () => Promise<string | null> {
  let pending: Promise<string | null> | undefined;
  return () => {
    pending ??= find().then((found) => {
      if (!found) pending = undefined;
      return found;
    });
    return pending;
  };
}

export const ffmpegBinary = memo(async () => {
  const candidates = [env.connectors.ffmpegPath, "ffmpeg"].filter((c): c is string => Boolean(c));
  for (const c of candidates) if (await works(c)) return c;
  try {
    const mod = (await import("ffmpeg-static")) as { default?: string | null };
    if (mod.default && (await works(mod.default))) return mod.default;
  } catch {
    /* optional dependency not installed */
  }
  return null;
});

export const ffprobeBinary = memo(async () => {
  const candidates = [env.connectors.ffprobePath, "ffprobe"].filter((c): c is string => Boolean(c));
  for (const c of candidates) if (await works(c)) return c;
  try {
    const mod = (await import("ffprobe-static")) as { default?: { path?: string }; path?: string };
    const p = mod.default?.path ?? mod.path;
    if (p && (await works(p))) return p;
  } catch {
    /* optional dependency not installed */
  }
  return null;
});
