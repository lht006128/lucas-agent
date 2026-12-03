// The review level's vocabulary, shared by the server rule and the studio picker.
// Client-safe on purpose: `lib/review-level.ts` imports `node:fs` and the agent dir, so
// the picker cannot import it, and a second copy of these strings is how the menu and the
// tooltip drift apart.
export const REVIEW_LEVELS = ["low", "mid", "max"] as const;
export type ReviewLevel = (typeof REVIEW_LEVELS)[number];

/** The shipped behavior: forced review after the first edit, forced audit at run end. */
export const DEFAULT_REVIEW_LEVEL: ReviewLevel = "max";

/** Menu label: one short phrase, never a sentence. */
export const REVIEW_LEVEL_SHORT: Record<ReviewLevel, string> = {
  low: "低 · 少打扰",
  mid: "中 · 按需",
  max: "最高 · 强制",
};
/** The chip is narrower than the menu. */
export const REVIEW_LEVEL_CHIP: Record<ReviewLevel, string> = { low: "低", mid: "中", max: "最高" };
/** Hover text on the chip; the menu stays terse. */
export const REVIEW_LEVEL_HINT: Record<ReviewLevel, string> = {
  low: "系统不派复查；是否复查由模型自己判断，通常只在它不确定时",
  mid: "系统不派复查；改完文件后由模型判断是否需要复查",
  max: "每轮首改后强制 review，结束后强制 audit（默认）",
};

export function isReviewLevel(value: unknown): value is ReviewLevel {
  return typeof value === "string" && (REVIEW_LEVELS as readonly string[]).includes(value);
}
