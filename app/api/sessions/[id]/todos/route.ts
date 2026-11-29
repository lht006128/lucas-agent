import { NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import {
  TODO_STATE_ENTRY_TYPE,
  applyTodoMutation,
  readTodoState,
  type TodoMutationParams,
} from "@/lib/todo-store";

export const dynamic = "force-dynamic";

/**
 * POST /api/sessions/[id]/todos — a `todo` call from the panel rather than from the model.
 *
 * The body is the tool's own parameters, so a click and a model call go through the
 * same reducer. The resulting snapshot is appended as the state entry the tool would
 * have written, which is what makes the edit durable: the next `todo` call in that
 * session reads the entry back and sees the panel's change.
 *
 * Only a session a wrapper holds can be edited: appending to a session file another
 * process owns would desync its in-memory branch.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const wrapper = getRpcSession(id);
  if (!wrapper) {
    return NextResponse.json({ error: "Session is not running; open it to edit its list." }, { status: 409 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Expected one todo call as an object" }, { status: 400 });
  }
  try {
    const manager = wrapper.inner.sessionManager;
    const state = readTodoState(manager.getEntries());
    const result = applyTodoMutation(state, body as TodoMutationParams);
    if (result.changed) manager.appendCustomEntry(TODO_STATE_ENTRY_TYPE, result.details);
    return NextResponse.json(
      { ok: result.details.error === undefined, text: result.text, details: result.details },
      { status: result.details.error ? 422 : 200 },
    );
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
