import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {
  StudioDocument,
  StudioDocumentContent,
} from '../studio/shared/studio-document';
import {updateStudioScene} from '../studio/client/studio-editor';
import {
  canRedoStudioHistory,
  canUndoStudioHistory,
  EMPTY_STUDIO_EDITOR_HISTORY,
  recordStudioHistoryEdit,
  redoStudioHistory,
  STUDIO_HISTORY_GROUP_WINDOW_MS,
  STUDIO_HISTORY_LIMIT,
  undoStudioHistory,
  type StudioEditorHistory,
} from '../studio/client/studio-history';

const createDocument = (title = 'Intro'): StudioDocument => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: 'history-fixture',
  revision: 3,
  durationInFrames: 150,
  scenes: [
    {
      id: 'scene-intro',
      component: 'hook',
      slot: 'hook',
      title,
      durationInFrames: 150,
      props: {
        eyebrow: 'Eyebrow',
        headline: 'Headline',
        support: 'Support',
      },
    },
  ],
  tracks: [
    {
      id: 'track-video',
      kind: 'video',
      name: 'Main video',
      order: 0,
      locked: false,
      hidden: false,
      muted: false,
    },
  ],
  clips: [
    {
      id: 'clip-intro',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-intro',
      startFrame: 0,
      durationInFrames: 150,
      sourceStartFrame: 0,
    },
  ],
  overlays: [],
  transitions: [],
  audio: [],
});

const contentFromDocument = (
  document: StudioDocument,
): StudioDocumentContent => {
  return {
    schemaVersion: document.schemaVersion,
    kind: document.kind,
    projectSlug: document.projectSlug,
    durationInFrames: document.durationInFrames,
    scenes: document.scenes,
    tracks: document.tracks,
    clips: document.clips,
    overlays: document.overlays,
    transitions: document.transitions,
    audio: document.audio,
  };
};

const contentWithTitle = (title: string): StudioDocumentContent => {
  return contentFromDocument(
    updateStudioScene(createDocument(), 'scene-intro', {title}),
  );
};

const record = (
  history: StudioEditorHistory,
  previousContent: StudioDocumentContent,
  nextContent: StudioDocumentContent,
  now: number,
  mergeKey: string | null = null,
): StudioEditorHistory => {
  return recordStudioHistoryEdit(history, {
    previousContent,
    nextContent,
    mergeKey,
    now,
  });
};

test('undo and redo walk recorded document content snapshots in order', () => {
  assert.equal(STUDIO_HISTORY_LIMIT, 50);
  assert.equal(STUDIO_HISTORY_GROUP_WINDOW_MS, 750);

  const c0 = contentWithTitle('Initial');
  const c1 = contentWithTitle('First edit');
  const c2 = contentWithTitle('Second edit');
  let history = record(EMPTY_STUDIO_EDITOR_HISTORY, c0, c1, 1000);
  history = record(history, c1, c2, 2000);
  assert.equal(canUndoStudioHistory(history), true);
  assert.equal(canRedoStudioHistory(history), false);

  const undoOne = undoStudioHistory(history, c2);
  assert.ok(undoOne);
  assert.deepEqual(undoOne.content, c1);
  assert.equal(canUndoStudioHistory(undoOne.history), true);
  assert.equal(canRedoStudioHistory(undoOne.history), true);

  const undoTwo = undoStudioHistory(undoOne.history, undoOne.content);
  assert.ok(undoTwo);
  assert.deepEqual(undoTwo.content, c0);
  assert.equal(canUndoStudioHistory(undoTwo.history), false);
  assert.equal(canRedoStudioHistory(undoTwo.history), true);

  const redoOne = redoStudioHistory(undoTwo.history, undoTwo.content);
  assert.ok(redoOne);
  assert.deepEqual(redoOne.content, c1);
  const redoTwo = redoStudioHistory(redoOne.history, redoOne.content);
  assert.ok(redoTwo);
  assert.deepEqual(redoTwo.content, c2);
  assert.equal(canRedoStudioHistory(redoTwo.history), false);
});

test('new edit after undo clears redo history', () => {
  const c0 = contentWithTitle('Initial');
  const c1 = contentWithTitle('First edit');
  const c2 = contentWithTitle('Second edit');
  const branch = contentWithTitle('Branch edit');
  let history = record(EMPTY_STUDIO_EDITOR_HISTORY, c0, c1, 1000);
  history = record(history, c1, c2, 2000);
  const undone = undoStudioHistory(history, c2);
  assert.ok(undone);
  assert.deepEqual(undone.content, c1);
  assert.equal(canRedoStudioHistory(undone.history), true);

  const branched = record(undone.history, undone.content, branch, 3000);
  assert.equal(canRedoStudioHistory(branched), false);
  assert.equal(redoStudioHistory(branched, branch), null);
  const undoBranch = undoStudioHistory(branched, branch);
  assert.ok(undoBranch);
  assert.deepEqual(undoBranch.content, c1);
});

test('same merge key within 750ms groups consecutive edits', () => {
  const c0 = contentWithTitle('Initial');
  const c1 = contentWithTitle('Typing A');
  const c2 = contentWithTitle('Typing B');
  let history = record(
    EMPTY_STUDIO_EDITOR_HISTORY,
    c0,
    c1,
    1000,
    'scene-intro:title',
  );
  history = record(
    history,
    c1,
    c2,
    1000 + STUDIO_HISTORY_GROUP_WINDOW_MS,
    'scene-intro:title',
  );
  assert.equal(history.past.length, 1);
  const undone = undoStudioHistory(history, c2);
  assert.ok(undone);
  assert.deepEqual(undone.content, c0);
});

test('different merge keys and expired windows start separate history groups', () => {
  const c0 = contentWithTitle('Initial');
  const c1 = contentWithTitle('Title edit');
  const c2 = contentWithTitle('Notes edit');
  const c3 = contentWithTitle('Late title edit');

  let differentKey = record(
    EMPTY_STUDIO_EDITOR_HISTORY,
    c0,
    c1,
    1000,
    'scene-intro:title',
  );
  differentKey = record(
    differentKey,
    c1,
    c2,
    1100,
    'scene-intro:notes',
  );
  assert.equal(differentKey.past.length, 2);
  const undoDifferent = undoStudioHistory(differentKey, c2);
  assert.ok(undoDifferent);
  assert.deepEqual(undoDifferent.content, c1);

  let expired = record(
    EMPTY_STUDIO_EDITOR_HISTORY,
    c0,
    c1,
    1000,
    'scene-intro:title',
  );
  expired = record(
    expired,
    c1,
    c3,
    1000 + STUDIO_HISTORY_GROUP_WINDOW_MS + 1,
    'scene-intro:title',
  );
  assert.equal(expired.past.length, 2);
  const undoExpired = undoStudioHistory(expired, c3);
  assert.ok(undoExpired);
  assert.deepEqual(undoExpired.content, c1);
});

test('undo and redo reset grouping state', () => {
  const c0 = contentWithTitle('Initial');
  const c1 = contentWithTitle('First edit');
  const c2 = contentWithTitle('Second edit');
  const afterUndoEdit = contentWithTitle('After undo');
  let history = record(
    EMPTY_STUDIO_EDITOR_HISTORY,
    c0,
    c1,
    1000,
    'scene-intro:title',
  );
  history = record(history, c1, c2, 2000, 'scene-intro:title');
  const undone = undoStudioHistory(history, c2);
  assert.ok(undone);
  assert.equal(undone.history.lastMergeKey, null);
  assert.equal(undone.history.lastMergeAt, 0);

  const editedAfterUndo = record(
    undone.history,
    undone.content,
    afterUndoEdit,
    2100,
    'scene-intro:title',
  );
  assert.equal(editedAfterUndo.past.length, 2);
  const undoAgain = undoStudioHistory(editedAfterUndo, afterUndoEdit);
  assert.ok(undoAgain);
  assert.deepEqual(undoAgain.content, c1);

  const redone = redoStudioHistory(undone.history, undone.content);
  assert.ok(redone);
  assert.equal(redone.history.lastMergeKey, null);
  assert.equal(redone.history.lastMergeAt, 0);
});

test('history is bounded to 50 entries and evicts the oldest snapshots', () => {
  const contents = Array.from({length: STUDIO_HISTORY_LIMIT + 11}, (_, index) =>
    contentWithTitle(`Edit ${index}`),
  );
  let history = EMPTY_STUDIO_EDITOR_HISTORY;
  let current = contents[0];
  assert.ok(current);
  for (let index = 1; index < contents.length; index += 1) {
    const next = contents[index];
    assert.ok(next);
    history = record(history, current, next, 1000 + index * 1000);
    current = next;
  }
  assert.equal(history.past.length, STUDIO_HISTORY_LIMIT);
  assert.deepEqual(history.past[0]?.content, contents[10]);

  let undoHistory = history;
  let undoContent = current;
  for (let index = 0; index < STUDIO_HISTORY_LIMIT; index += 1) {
    const undone = undoStudioHistory(undoHistory, undoContent);
    assert.ok(undone);
    undoHistory = undone.history;
    undoContent = undone.content;
  }
  assert.deepEqual(undoContent, contents[10]);
  assert.equal(undoStudioHistory(undoHistory, undoContent), null);
});

test('no-op content fingerprints do not create history entries', () => {
  const content = contentWithTitle('Same content');
  const copy = structuredClone(content);
  const unchanged = record(
    EMPTY_STUDIO_EDITOR_HISTORY,
    content,
    copy,
    1000,
    'scene-intro:title',
  );
  assert.equal(unchanged, EMPTY_STUDIO_EDITOR_HISTORY);
  assert.equal(canUndoStudioHistory(unchanged), false);
  assert.equal(canRedoStudioHistory(unchanged), false);
});

test('empty history behavior returns no-op navigation results', () => {
  const content = contentWithTitle('Initial');
  assert.equal(canUndoStudioHistory(EMPTY_STUDIO_EDITOR_HISTORY), false);
  assert.equal(canRedoStudioHistory(EMPTY_STUDIO_EDITOR_HISTORY), false);
  assert.equal(
    undoStudioHistory(EMPTY_STUDIO_EDITOR_HISTORY, content),
    null,
  );
  assert.equal(
    redoStudioHistory(EMPTY_STUDIO_EDITOR_HISTORY, content),
    null,
  );
});

test('history operations do not mutate inputs and snapshots remain independent', () => {
  const c0 = contentWithTitle('Initial');
  const c1 = contentWithTitle('First edit');
  const c2 = contentWithTitle('Second edit');
  const c0Snapshot = structuredClone(c0);
  const c1Snapshot = structuredClone(c1);
  const c2Snapshot = structuredClone(c2);
  const initialHistorySnapshot = structuredClone(
    EMPTY_STUDIO_EDITOR_HISTORY,
  );

  const first = record(EMPTY_STUDIO_EDITOR_HISTORY, c0, c1, 1000);
  assert.deepEqual(
    structuredClone(EMPTY_STUDIO_EDITOR_HISTORY),
    initialHistorySnapshot,
  );
  const firstSnapshot = structuredClone(first);
  const second = record(first, c1, c2, 2000);
  assert.deepEqual(structuredClone(first), firstSnapshot);
  const secondSnapshot = structuredClone(second);
  assert.deepEqual(second.past[0]?.content, c0);
  assert.deepEqual(second.past[1]?.content, c1);

  const undo = undoStudioHistory(second, c2);
  assert.ok(undo);
  assert.deepEqual(undo.content, c1);
  assert.deepEqual(undo.history.future[0]?.content, c2);
  assert.deepEqual(structuredClone(second), secondSnapshot);
  assert.deepEqual(c0, c0Snapshot);
  assert.deepEqual(c1, c1Snapshot);
  assert.deepEqual(c2, c2Snapshot);

  const undoSnapshot = structuredClone(undo);
  const redo = redoStudioHistory(undo.history, undo.content);
  assert.ok(redo);
  assert.deepEqual(redo.content, c2);
  assert.deepEqual(structuredClone(undo), undoSnapshot);
});

test('revision and extra metadata are stripped from stored history snapshots', () => {
  const c0 = contentWithTitle('Initial');
  const c1 = contentWithTitle('First edit');
  const documentLikeContent = {
    ...c0,
    revision: 9,
    selectedSceneId: 'scene-intro',
  } as unknown as StudioDocumentContent;
  const first = record(
    EMPTY_STUDIO_EDITOR_HISTORY,
    documentLikeContent,
    c1,
    1000,
  );
  const stored = first.past[0]?.content;
  assert.ok(stored);
  assert.equal(Object.hasOwn(stored, 'revision'), false);
  assert.equal(Object.hasOwn(stored, 'selectedSceneId'), false);
  assert.deepEqual(stored, c0);
  assert.notEqual(stored, documentLikeContent);

  const undo = undoStudioHistory(first, c1);
  assert.ok(undo);
  const futureContent = undo.history.future[0]?.content;
  assert.ok(futureContent);
  assert.equal(Object.hasOwn(futureContent, 'revision'), false);
  assert.deepEqual(futureContent, c1);
});

test('timestamps are deterministic through injected now values', () => {
  const c0 = contentWithTitle('Initial');
  const c1 = contentWithTitle('First edit');
  const c2 = contentWithTitle('Second edit');

  const run = (): StudioEditorHistory => {
    let history = record(
      EMPTY_STUDIO_EDITOR_HISTORY,
      c0,
      c1,
      12345,
      'scene-intro:title',
    );
    history = record(
      history,
      c1,
      c2,
      12345 + 500,
      'scene-intro:title',
    );
    return history;
  };

  assert.deepEqual(run(), run());
  const grouped = run();
  assert.equal(grouped.past.length, 1);
  assert.equal(grouped.lastMergeAt, 12845);
});
