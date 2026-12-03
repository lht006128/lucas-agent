// A probe extension for `scripts/live-extension.mjs`: it asks one blocking question when a
// session starts, so the studio's extension dialog can be exercised with a real request.
// The script copies this file into the agent directory, runs the check, and deletes it —
// a blocking question on every session start is not something to leave installed.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    try {
      const ok = await ctx.ui.confirm("Studio probe", "扩展对话框能不能弹出来？");
      ctx.ui.notify(ok ? "studio-probe: yes" : "studio-probe: no", "info");
    } catch {
      // A cancelled or unanswered request is the check's business, not the session's.
    }
  });
}
