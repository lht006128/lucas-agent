import { NextRequest, NextResponse } from "next/server";
import { getGitBranches, getGitCommit, getGitLog, GitActionError, gitErrorMessage, requireGitCwd, runGitAction } from "@/lib/git-actions";

const STATUS: Record<string, number> = { "bad-request": 400, denied: 403, "not-found": 404, server: 500 };

function errorResponse(error: unknown): NextResponse {
  if (error instanceof GitActionError) {
    return NextResponse.json({ error: error.message }, { status: STATUS[error.kind] ?? 400 });
  }
  // An unexpected fault (allowed-roots read failing, git binary missing, …): never echo
  // Node's own message, which embeds argv and the absolute cwd.
  return NextResponse.json({ error: gitErrorMessage(error) }, { status: 500 });
}

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const cwd = params.get("cwd") ?? "";
    const action = params.get("action") ?? "";
    // Validate the action first: an unknown action is a client error whatever the cwd.
    if (!["branches", "log", "show"].includes(action)) {
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
    const allowedCwd = await requireGitCwd(cwd);
    if (action === "branches") return NextResponse.json(await getGitBranches(allowedCwd));
    if (action === "log") {
      // An empty `?limit=` is not 0: keep the documented default.
      const rawLimit = params.get("limit");
      const parsed = rawLimit === null || rawLimit.trim() === "" ? 60 : Number(rawLimit);
      const limit = Number.isFinite(parsed) ? parsed : 60;
      const rawSkip = params.get("skip");
      const skipParsed = rawSkip === null || rawSkip.trim() === "" ? 0 : Number(rawSkip);
      const skip = Number.isFinite(skipParsed) ? skipParsed : 0;
      const ref = params.get("ref") ?? "HEAD";
      return NextResponse.json(await getGitLog(allowedCwd, limit, ref, skip));
    }
    if (action === "show") {
      const hash = params.get("hash") ?? "";
      if (hash === "") return NextResponse.json({ error: "hash is required" }, { status: 400 });
      return NextResponse.json(await getGitCommit(allowedCwd, hash));
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (body === null || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const action = body.action;
    if (typeof action !== "string" || action === "") {
      return NextResponse.json({ error: "action is required" }, { status: 400 });
    }
    const allowedCwd = await requireGitCwd(body.cwd);
    return NextResponse.json(await runGitAction(allowedCwd, action, body));
  } catch (error) {
    return errorResponse(error);
  }
}
