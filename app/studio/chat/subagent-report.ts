// Background subagent reports arrive as `custom` messages with an internal English
// preamble addressed to the model, not the reader. Both the main transcript and the
// side panel's run view strip it; keep the rule in one place.

const MARKER = "not a message from the user";

export function subagentReportText(text: string): string {
  const at = text.indexOf(MARKER);
  if (at < 0) return text;
  const next = text.indexOf("\n", at);
  return next < 0 ? text : text.slice(next + 1).trim();
}
