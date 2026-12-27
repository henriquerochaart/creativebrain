/**
 * A thumbnail made small enough to keep in Postgres: at most 1080 px on its long side, as WebP.
 * Still the material's own picture, only smaller. Uses the optional @napi-rs/canvas; without it,
 * or for anything it cannot read, the picture is kept as it came.
 */
const LONG_SIDE = 1080;
const QUALITY = 82;
/** Already small: a re-encode would only cost quality. */
const SMALL_ENOUGH = 120 * 1024;

export async function shrinkPicture(data: Buffer, mime: string): Promise<{ data: Buffer; mime: string }> {
  if (mime === "image/svg+xml") return { data, mime };
  try {
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const img = await loadImage(data);
    const long = Math.max(img.width, img.height);
    if (!long || (long <= LONG_SIDE && data.length <= SMALL_ENOUGH)) return { data, mime };
    const scale = Math.min(1, LONG_SIDE / long);
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = createCanvas(w, h);
    canvas.getContext("2d").drawImage(img, 0, 0, w, h);
    const out = Buffer.from(await canvas.encode("webp", QUALITY));
    // Made smaller in size: always the smaller one. Same size, only lighter: only if it is.
    return scale < 1 || out.length < data.length ? { data: out, mime: "image/webp" } : { data, mime };
  } catch {
    return { data, mime };
  }
}
