// The `pi-web-access` package ships web search, URL/PDF/YouTube fetching and repo
// cloning tools as a pi extension. It is part of this build, not an optional plugin:
// registered as an inline extension here, it cannot be removed, disabled or hidden
// by the Plugins panel (which only manages `packages` entries in pi's settings).
//
// The compiled entry is imported lazily and behind a try/catch: a broken bundle must
// never take down session creation, and `PI_WEB_DISABLE_ACCESS=1` must avoid loading
// it at all.
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

export const BUILTIN_WEB_ACCESS_NAME = "pi-web-access";
export const BUILTIN_WEB_ACCESS_DESCRIPTION =
  "网页搜索、抓取、GitHub 仓库、PDF 与视频读取（随安装包内置，不可删除）";

export function webAccessEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PI_WEB_DISABLE_ACCESS !== "1";
}

/** The inline extension pi expects; `null` when disabled or when the bundle failed. */
export async function createBuiltinWebAccessExtension(): Promise<{ name: string; hidden: boolean; factory: ExtensionFactory } | null> {
  if (!webAccessEnabled()) return null;
  try {
    // The package's factory is `(pi: ExtensionAPI) => void | Promise<void>`; the cast
    // keeps the boundary honest without importing types from a JS-only package.
    const loaded = await import("pi-web-access/dist/index.js");
    const factory = loaded.default as ExtensionFactory;
    if (typeof factory !== "function") return null;
    return { name: BUILTIN_WEB_ACCESS_NAME, hidden: false, factory };
  } catch (error) {
    console.error(`[lucas] built-in pi-web-access failed to load: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
