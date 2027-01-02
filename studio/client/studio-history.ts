import type {StudioDocumentContent} from '../shared/studio-document';
import {getStudioDocumentSaveFingerprint} from './studio-autosave';

export const STUDIO_HISTORY_LIMIT = 50;
export const STUDIO_HISTORY_GROUP_WINDOW_MS = 750;

export type StudioHistoryEntry = {
  readonly content: StudioDocumentContent;
};

export type StudioEditorHistory = {
  readonly past: readonly StudioHistoryEntry[];
  readonly future: readonly StudioHistoryEntry[];
  readonly lastMergeKey: string | null;
  readonly lastMergeAt: number;
};

export type StudioHistoryEdit = {
  readonly previousContent: StudioDocumentContent;
  readonly nextContent: StudioDocumentContent;
  readonly mergeKey?: string | null;
  readonly now: number;
};

export type StudioHistoryNavigationResult = {
  readonly history: StudioEditorHistory;
  readonly content: StudioDocumentContent;
};

export const EMPTY_STUDIO_EDITOR_HISTORY: StudioEditorHistory = {
  past: [],
  future: [],
  lastMergeKey: null,
  lastMergeAt: 0,
};

const copyStudioDocumentContent = (
  content: StudioDocumentContent,
): StudioDocumentContent => {
  return {
    schemaVersion: content.schemaVersion,
    kind: content.kind,
    projectSlug: content.projectSlug,
    durationInFrames: content.durationInFrames,
    scenes: content.scenes,
    tracks: content.tracks,
    clips: content.clips,
    overlays: content.overlays,
    transitions: content.transitions,
    audio: content.audio,
    ...(content.voiceovers !== undefined
      ? {voiceovers: content.voiceovers}
      : {}),
    ...(content.imagePlans !== undefined
      ? {imagePlans: content.imagePlans}
      : {}),
  };
};

const appendBounded = <T>(
  entries: readonly T[],
  entry: T,
): readonly T[] => {
  const next = [...entries, entry];
  return next.length > STUDIO_HISTORY_LIMIT
    ? next.slice(next.length - STUDIO_HISTORY_LIMIT)
    : next;
};

export const canUndoStudioHistory = (
  history: StudioEditorHistory,
): boolean => {
  return history.past.length > 0;
};

export const canRedoStudioHistory = (
  history: StudioEditorHistory,
): boolean => {
  return history.future.length > 0;
};

export const recordStudioHistoryEdit = (
  history: StudioEditorHistory,
  edit: StudioHistoryEdit,
): StudioEditorHistory => {
  if (
    getStudioDocumentSaveFingerprint(edit.previousContent) ===
    getStudioDocumentSaveFingerprint(edit.nextContent)
  ) {
    return history;
  }

  const mergeKey = edit.mergeKey ?? null;
  const canMerge =
    mergeKey !== null &&
    history.past.length > 0 &&
    history.future.length === 0 &&
    history.lastMergeKey === mergeKey &&
    edit.now >= history.lastMergeAt &&
    edit.now - history.lastMergeAt <= STUDIO_HISTORY_GROUP_WINDOW_MS;

  if (canMerge) {
    return {
      past: history.past,
      future: [],
      lastMergeKey: mergeKey,
      lastMergeAt: edit.now,
    };
  }

  return {
    past: appendBounded(history.past, {
      content: copyStudioDocumentContent(edit.previousContent),
    }),
    future: [],
    lastMergeKey: mergeKey,
    lastMergeAt: edit.now,
  };
};

export const undoStudioHistory = (
  history: StudioEditorHistory,
  currentContent: StudioDocumentContent,
): StudioHistoryNavigationResult | null => {
  const previousEntry = history.past[history.past.length - 1];
  if (previousEntry === undefined) {
    return null;
  }
  return {
    history: {
      past: history.past.slice(0, -1),
      future: appendBounded(history.future, {
        content: copyStudioDocumentContent(currentContent),
      }),
      lastMergeKey: null,
      lastMergeAt: 0,
    },
    content: previousEntry.content,
  };
};

export const redoStudioHistory = (
  history: StudioEditorHistory,
  currentContent: StudioDocumentContent,
): StudioHistoryNavigationResult | null => {
  const nextEntry = history.future[history.future.length - 1];
  if (nextEntry === undefined) {
    return null;
  }
  return {
    history: {
      past: appendBounded(history.past, {
        content: copyStudioDocumentContent(currentContent),
      }),
      future: history.future.slice(0, -1),
      lastMergeKey: null,
      lastMergeAt: 0,
    },
    content: nextEntry.content,
  };
};
