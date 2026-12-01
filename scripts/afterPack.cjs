// Post-pack fixup for the pi SDK.
//
// Turbopack emits its externals as *hashed* package names into
// `.next/node_modules/@earendil-works/pi-coding-agent-<hash>`. Two problems follow:
//
//  1. That folder must ship, or every server chunk fails with
//     `Cannot find package '@earendil-works/pi-coding-agent-<hash>'`.
//  2. Pi Web refuses to enable MCP unless the SDK it loaded is the same package it
//     resolves from the app directory — and the plain name in `app/node_modules`
//     is a *different* copy, so MCP stays off.
//
// Linking the plain name to the hashed folder solves both: Node resolves the plain
// name to the same real path the running process loaded, so the identity check passes
// and there is exactly one SDK in the installer.
const { existsSync, readdirSync, rmSync, symlinkSync } = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const appDir = path.join(context.appOutDir, "resources", "app");
  const hashedRoot = path.join(appDir, ".next", "node_modules", "@earendil-works");
  const plainRoot = path.join(appDir, "node_modules", "@earendil-works");
  if (!existsSync(hashedRoot)) return;
  if (!existsSync(plainRoot)) {
    console.warn("[lucas] no plain @earendil-works in node_modules; MCP will stay disabled");
    return;
  }
  for (const entry of readdirSync(hashedRoot)) {
    // `pi-coding-agent-4cdde81112ef3dc5` -> `pi-coding-agent`
    const name = entry.replace(/-[0-9a-f]{8,}$/, "");
    if (name === entry) continue;
    const target = path.join(plainRoot, name);
    rmSync(target, { recursive: true, force: true });
    symlinkSync(path.join(hashedRoot, entry), target, "junction");
    console.log(`[lucas] linked @earendil-works/${name} -> .next/node_modules/@earendil-works/${entry}`);
  }
};
