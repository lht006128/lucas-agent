"use client";

// Resolves the session before mounting the view: `useAgentSession` treats a null
// session as a *new* one, so it must only ever be given the real record.
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import type { SessionInfo } from "@/lib/types";
import { useSessions, sessionTitle } from "../../data/sessions";
import { SessionView } from "../../chat/SessionView";
import { PageHeader } from "../../shell/StudioShell";
import { useProjectPicker } from "../../shell/project-picker";
import { Spinner } from "../../ui/controls";

export default function StudioSessionPage() {
  const params = useParams<{ id: string }>();
  // Next hands the segment over decoded; a second decode would corrupt a `%` in an id
  // and throw on a malformed escape.
  const id = params?.id ?? "";
  const { rows, loading } = useSessions();
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  // The rail's chip follows the open session: “新建会话” must land in the same project.
  const { setCurrent } = useProjectPicker();
  const sessionCwd = info?.cwd ?? "";
  useEffect(() => {
    if (sessionCwd !== "") setCurrent(sessionCwd);
  }, [sessionCwd, setCurrent]);

  useEffect(() => {
    if (id === "") return;
    // Already resolved for this id: a poll that returns new row objects must not
    // re-mount the conversation.
    if (info?.id === id) {
      // A failure of *another* id must not keep this one behind an error screen
      // (setting "" over "" is a no-op, so this cannot loop).
      setError("");
      return;
    }
    const found = rows.find((row) => row.id === id);
    if (found) {
      setInfo(found);
      setName(sessionTitle(found));
      setError("");
      return;
    }
    if (loading) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(id)}?tail=1`, { cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { info?: SessionInfo; error?: string };
        if (cancelled) return;
        if (res.status === 404) throw new Error("找不到这个会话，它可能已被删除");
        if (!res.ok || body.error || !body.info) throw new Error(body.error ?? "读取会话失败");
        setInfo(body.info);
        setName(sessionTitle(body.info));
        setError("");
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, info, rows, loading]);

  if (error !== "") {
    return (
      <>
        <PageHeader title="会话" />
        <div className="s-transcript-empty">
          <div className="s-error-bar">{error}</div>
        </div>
      </>
    );
  }

  if (!info || info.id !== id) {
    return (
      <>
        <PageHeader title="会话" />
        <div className="s-transcript-empty">
          <Spinner />
          <span>打开会话…</span>
        </div>
      </>
    );
  }

  return <SessionView key={info.id} session={info} initialName={name || sessionTitle(info)} />;
}
