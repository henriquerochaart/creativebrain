import { describe, expect, it } from "vitest";
import { planCheck, type VideoState } from "@/server/health-plan";

const base: VideoState = { status: "understood", hasUnderstanding: true, hasSource: true, noFilePlatform: false, hadMedia: true, mediaOk: true, pictureOk: true };
const s = (patch: Partial<VideoState>): VideoState => ({ ...base, ...patch });

describe("weekly video check: what to do with one video", () => {
  it("leaves a video whose file and picture are in storage alone, without asking the platform", () => {
    expect(planCheck(base)).toEqual({ do: "healthy" });
  });

  it("asks the platform before touching anything that came from a link", () => {
    expect(planCheck(s({ mediaOk: false }))).toEqual({ do: "resolve" });
    expect(planCheck(s({ status: "failed" }))).toEqual({ do: "resolve" });
    expect(planCheck(s({ hadMedia: false, mediaOk: false }))).toEqual({ do: "resolve" });
  });

  it("watches it again when the platform hands over the file, guarding an earlier understanding", () => {
    expect(planCheck(s({ mediaOk: false, source: { answers: true, hasFile: true } }))).toEqual({ do: "reinterpret", safe: true });
    expect(planCheck(s({ status: "failed", hasUnderstanding: false, hadMedia: false, mediaOk: false, source: { answers: true, hasFile: true } }))).toEqual({ do: "reinterpret", safe: false });
  });

  it("keeps the understanding when the post is gone, and never rebuilds one from nothing", () => {
    expect(planCheck(s({ mediaOk: false, source: { answers: false, hasFile: false } }))).toEqual({ do: "gone" });
    expect(planCheck(s({ status: "failed", hasUnderstanding: false, source: { answers: false, hasFile: false } }))).toEqual({ do: "gone" });
  });

  it("puts a failed reference with an earlier understanding back rather than guessing from the caption", () => {
    expect(planCheck(s({ status: "failed", hadMedia: false, mediaOk: false, source: { answers: true, hasFile: false } }))).toEqual({ do: "restore" });
  });

  it("understands a failed reference with no understanding yet from what the platform still shows, like a new capture", () => {
    expect(planCheck(s({ status: "failed", hasUnderstanding: false, hadMedia: false, mediaOk: false, source: { answers: true, hasFile: false } }))).toEqual({ do: "reinterpret", safe: false });
  });

  it("only puts the picture back when that is all that is missing", () => {
    expect(planCheck(s({ pictureOk: false, source: { answers: true, hasFile: false } }))).toEqual({ do: "picture" });
    expect(planCheck(s({ hadMedia: false, mediaOk: false, source: { answers: true, hasFile: false } }))).toEqual({ do: "kept" });
  });

  it("does not ask YouTube every week for a file it never hands over", () => {
    expect(planCheck(s({ noFilePlatform: true, hadMedia: false, mediaOk: false }))).toEqual({ do: "kept" });
    expect(planCheck(s({ noFilePlatform: true, hadMedia: false, mediaOk: false, pictureOk: false }))).toEqual({ do: "resolve" });
  });

  it("treats an uploaded file as the only copy there is", () => {
    const upload = s({ hasSource: false });
    expect(planCheck({ ...upload, mediaOk: false })).toEqual({ do: "gone" });
    expect(planCheck({ ...upload, status: "failed" })).toEqual({ do: "reinterpret", safe: true });
    expect(planCheck({ ...upload, pictureOk: false })).toEqual({ do: "picture" });
  });
});

describe("model unavailable", () => {
  it("reads quota and overload errors as 'not now', and nothing else", async () => {
    const { modelUnavailable } = await import("@/server/health");
    expect(modelUnavailable('{"error":{"code":429,"message":"You exceeded your current quota","status":"RESOURCE_EXHAUSTED"}}')).toBe(true);
    expect(modelUnavailable('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}')).toBe(true);
    expect(modelUnavailable("Fetch failed: 404")).toBe(false);
    expect(modelUnavailable('[{"code":"invalid_type","path":["visualAnalysis"]}]')).toBe(false);
    expect(modelUnavailable(null)).toBe(false);
  });
});
