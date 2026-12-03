import { NextResponse } from "next/server";
import { resolve } from "node:path";
import { existsSync, statSync } from "node:fs";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { DEFAULT_REVIEW_LEVEL, isReviewLevel, readReviewLevel, writeReviewLevel } from "@/lib/review-level";

export const dynamic = "force-dynamic";

/** GET ?cwd= — the level chosen for this project, `max` when never set. */
export async function GET(req: Request) {
  const cwd = new URL(req.url).searchParams.get("cwd")?.trim();
  if (!cwd) return NextResponse.json({ error: "cwd required" }, { status: 400 });
  try {
    const allowed = await getAllowedFileRoots();
    const path = resolve(cwd);
    if (!existsSync(path) || !statSync(path).isDirectory() || !isExistingFilePathAllowed(path, allowed)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    return NextResponse.json({ level: readReviewLevel(path), default: DEFAULT_REVIEW_LEVEL });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

/** PUT { cwd, level } — one project's choice, no effect on any other folder. */
export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  if (!hasJsonContentType(req)) return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  try {
    const body = await req.json() as { cwd?: unknown; level?: unknown };
    const cwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
    if (!cwd) return NextResponse.json({ error: "cwd required" }, { status: 400 });
    if (!isReviewLevel(body.level)) return NextResponse.json({ error: "level must be low, mid or max" }, { status: 400 });
    const allowed = await getAllowedFileRoots();
    const path = resolve(cwd);
    if (!existsSync(path) || !statSync(path).isDirectory() || !isExistingFilePathAllowed(path, allowed)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    return NextResponse.json({ level: writeReviewLevel(path, body.level) });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
