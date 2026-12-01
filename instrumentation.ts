export async function register(): Promise<void> {
  // Next builds this file for both the Node and the Edge instrumentation entry.
  // The Edge graph rejects Node APIs, so `process.on` and undici live in
  // ./instrumentation-node, reached only through this compile-time-eliminated
  // NEXT_RUNTIME branch. An early `return` instead of this `if` would leave the
  // Node calls in the Edge module.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Before anything else loads: this build keeps pi's settings, profiles and
    // sessions inside the app, and `PI_CODING_AGENT_DIR` must be set before a
    // module that reads it is evaluated.
    const { ensureRuntimeAgentDir } = await import("./lib/lucas-runtime");
    ensureRuntimeAgentDir();
    const { registerNodeInstrumentation } = await import("./instrumentation-node");
    registerNodeInstrumentation();
  }
}
