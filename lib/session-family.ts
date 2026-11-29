import type { SessionInfo } from "./types";

/** The hidden message at the end of a side chat's inherited history; the chat draws its line there. */
export const SIDE_BOUNDARY_MESSAGE_TYPE = "pi-web:side-boundary";

/** The name a side chat starts with, until its first question replaces it. */
export const SIDE_SESSION_NAME = "Side chat";

const SIDE_NAME_MAX_LENGTH = 40;

/** Text as a side chat's name: its first line, shortened. */
export function sideChatNameFromText(text: string): string | null {
  const line = text.trim().split("\n")[0].trim();
  if (!line) return null;
  return line.length > SIDE_NAME_MAX_LENGTH ? `${line.slice(0, SIDE_NAME_MAX_LENGTH).trimEnd()}…` : line;
}

/** A side chat's name from a message it is sent. Commands name nothing. */
export function sideChatNameFrom(message: string): string | null {
  const text = message.trim();
  return text.startsWith("/") || text.startsWith("!") ? null : sideChatNameFromText(text);
}

/** An unnamed side chat has the same number in the tab and the Agents family. */
export function sideChatTitle(session: Pick<SessionInfo, "id" | "name">, untitled: string, family: readonly SessionInfo[]): string {
  if (session.name && session.name !== SIDE_SESSION_NAME) return session.name;
  const sides = family.filter((item) => item.relation?.kind === "side")
    .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
  const index = sides.findIndex((item) => item.id === session.id);
  return index < 0 ? untitled : `${untitled} ${index + 1}`;
}

/** Relation kinds that hide a session as a family member instead of a sidebar row. */
export type HiddenRelationKind = "subagent" | "side";
export type HiddenRelation = Extract<SessionInfo["relation"], { kind: HiddenRelationKind }>;

export function isHiddenRelation(relation: SessionInfo["relation"]): relation is HiddenRelation {
  return relation?.kind === "subagent" || relation?.kind === "side";
}

export interface SessionFamily {
  root: SessionInfo;
  /** Every hidden member of the family: subagent runs and side chats (ADR 0007). */
  subagents: SessionInfo[];
  latestModified: string;
}

function resolveFamilyRoots(sessions: readonly SessionInfo[]): Map<string, string | null> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const roots = new Map<string, string | null>();

  for (const session of sessions) {
    if (roots.has(session.id)) continue;

    const path: string[] = [];
    const visited = new Set<string>();
    let currentId = session.id;
    let rootId: string | null = null;

    while (true) {
      if (roots.has(currentId)) {
        rootId = roots.get(currentId) ?? null;
        break;
      }
      if (visited.has(currentId)) break;

      visited.add(currentId);
      path.push(currentId);
      const current = byId.get(currentId);
      if (!current) break;
      if (!isHiddenRelation(current.relation)) {
        rootId = current.id;
        break;
      }
      currentId = current.relation.parentSessionId;
    }

    for (const id of path) roots.set(id, rootId);
  }

  return roots;
}

/** Groups visible main/fork sessions with every persisted subagent descendant. */
export function listSessionFamilies(sessions: readonly SessionInfo[]): SessionFamily[] {
  const rootsBySessionId = resolveFamilyRoots(sessions);
  const families = new Map<string, SessionFamily>();

  for (const session of sessions) {
    if (isHiddenRelation(session.relation)) continue;
    families.set(session.id, {
      root: session,
      subagents: [],
      latestModified: session.modified,
    });
  }

  for (const session of sessions) {
    if (!isHiddenRelation(session.relation)) continue;
    const rootId = rootsBySessionId.get(session.id);
    const family = rootId ? families.get(rootId) : undefined;
    if (!family) continue;
    family.subagents.push(session);
    if (session.modified > family.latestModified) family.latestModified = session.modified;
  }

  return [...families.values()].sort((a, b) => b.latestModified.localeCompare(a.latestModified));
}

export function getSessionFamily(
  sessions: readonly SessionInfo[],
  sessionId: string | null | undefined,
): SessionFamily | null {
  if (!sessionId) return null;
  return listSessionFamilies(sessions).find((family) => (
    family.root.id === sessionId
    || family.subagents.some((session) => session.id === sessionId)
  )) ?? null;
}

/**
 * The Agents strip under the chat toolbar (#1658): while the main chat shows a member of a
 * family other than its root, the family's members in creation order. With a `running` set,
 * a chip stays only while its run is live, while it is the shown member, or for a side chat,
 * which has no run to watch — so finished subagents stop taking strip space. On the root
 * only while the strip is locked and at least one member is left; null otherwise, and while
 * the main chat shows no family member.
 */
export function getAgentStripMembers(
  family: SessionFamily | null,
  selectedSessionId: string | null | undefined,
  locked = false,
  running?: ReadonlySet<string>,
): SessionInfo[] | null {
  if (!family || !selectedSessionId) return null;
  if (family.root.id === selectedSessionId) {
    if (!locked || family.subagents.length === 0) return null;
  } else if (!family.subagents.some((session) => session.id === selectedSessionId)) {
    return null;
  }
  const members = [...family.subagents].sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
  if (!running) return members;
  // A chip stays while its run is live, while it is the one on screen, and for side
  // chats, which have no run to watch and would otherwise vanish between turns. A
  // finished subagent keeps its row in the Agents panel and its transcript.
  const kept = members.filter((session) => (
    running.has(session.id) || session.id === selectedSessionId || session.relation?.kind === "side"
  ));
  // Only a locked root can reach here with nothing kept: any other caller shows a member,
  // and that member is always kept. An empty strip is right there — the padlock that turns
  // the lock off lives in it, so hiding the strip would leave the lock stuck on.
  return kept;
}

/** Subagents of a family that the sidebar's running poll lists. */
export function countRunningSubagents(
  subagents: readonly SessionInfo[],
  runningSessionIds: ReadonlySet<string>,
): number {
  return subagents.filter((session) => runningSessionIds.has(session.id)).length;
}

/** The top bar's Agents badge: how many run while any does, else how many there are. */
export function getAgentsBadge(
  subagents: readonly SessionInfo[],
  runningSessionIds: ReadonlySet<string>,
): { count: number; running: boolean } {
  const running = countRunningSubagents(subagents, runningSessionIds);
  return running > 0 ? { count: running, running: true } : { count: subagents.length, running: false };
}
