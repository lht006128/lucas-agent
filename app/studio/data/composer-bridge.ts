"use client";

// One line of glue between the right-hand panel and the composer: the panel sits beside
// the chat but cannot reach its state, and threading a callback through the shell for a
// single "insert this path here" action would be worse than one small registry.
//
// The conversation registers its inserter while it is mounted; the panel calls it. With
// no conversation on screen the call is a no-op, which is the correct behaviour.

export interface ComposerBridge {
  /** Insert text at the caret (the composer appends and focuses). */
  insert: (text: string) => void;
}

export const composerBridge: ComposerBridge = {
  insert: () => {},
};
