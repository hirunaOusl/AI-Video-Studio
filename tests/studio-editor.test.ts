import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import type {
  StudioDocumentResponse,
  StudioDocumentWriteResponse,
} from '../studio/shared/api';
import type {
  StudioDocument,
  StudioDocumentContent,
} from '../studio/shared/studio-document';
import {validateStudioDocumentContent} from '../studio/shared/studio-timeline';
import {
  fetchProjectAssets,
  fetchStudioDocument,
  initializeStudioDocument,
  publishStudioDocument,
  saveStudioDocument,
  StudioApiError,
} from '../studio/client/api';
import {getSafeStudioImageAssets} from '../studio/client/studio-image-assets';
import {
  applyStudioDocumentSaveResponse,
  applyStudioDocumentSaveResponseIfCurrent,
  applyStudioDocumentSaveResponseWithDrafts,
  applyStudioEditorDocumentContent,
  areStudioEditorDraftSnapshotsEqual,
  buildStudioDocumentWriteRequest,
  canSaveStudioEditorDocument,
  createStudioEditorSaveErrorState,
  createStudioEditorSavedState,
  createStudioEditorSaveSnapshot,
  createStudioEditorSavingState,
  createStudioEditorState,
  describeStudioSaveFailure,
  formatScenePropertyLabel,
  getEditableSceneProperties,
  getSceneMinimumDurationInFrames,
  getStudioEditorDraftFieldState,
  getStudioEditorValidationIssues,
  isStudioDocumentNotFoundError,
  parseStudioJsonProperty,
  requiresStudioEditorReloadConfirmation,
  selectStudioEditorScene,
  selectStudioScene,
  studioDocumentContentFromDocument,
  updateStudioEditorScene,
  updateStudioEditorSceneProperty,
  updateStudioScene,
  validateSceneDurationInFrames,
  validateSceneNotes,
  validateSceneTitle,
  type StudioEditorDocumentState,
} from '../studio/client/studio-editor';
import {createStudioRecoveryRecord} from '../studio/client/studio-recovery';
import {
  getStudioAutosaveEligibility,
  getStudioAutosaveStatus,
  getStudioDocumentSaveFingerprint,
  STUDIO_AUTOSAVE_DEBOUNCE_MS,
} from '../studio/client/studio-autosave';
import {
  EMPTY_STUDIO_EDITOR_HISTORY,
  recordStudioHistoryEdit,
  redoStudioHistory,
  undoStudioHistory,
} from '../studio/client/studio-history';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const INITIAL_HASH = 'a'.repeat(64);
const SAVED_HASH = 'b'.repeat(64);

const createEditorDocument = (): StudioDocument => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: 'editor-fixture',
  revision: 3,
  durationInFrames: 300,
  scenes: [
    {
      id: 'scene-intro',
      component: 'hook',
      slot: 'hook',
      title: 'Intro',
      durationInFrames: 150,
      props: {
        eyebrow: 'Eyebrow',
        headline: 'Headline',
        support: 'Support',
      },
      notes: 'Initial notes.',
      sourceSceneId: 'hook',
    },
    {
      id: 'scene-outro',
      component: 'cta',
      slot: 'cta',
      title: 'Outro',
      durationInFrames: 150,
      props: {
        action: 'Act',
        eyebrow: 'Eyebrow',
        headline: 'Headline',
        support: 'Support',
      },
      sourceSceneId: 'cta',
    },
    {
      id: 'scene-local',
      component: 'S01Local',
      title: 'Local scene',
      durationInFrames: 90,
      props: {
        accentColor: '#e0b15c',
        background: '#0b0f16',
        columns: 2,
        highlighted: true,
        items: ['one', 'two'],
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
    {
      id: 'clip-outro',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-outro',
      startFrame: 150,
      durationInFrames: 150,
      sourceStartFrame: 0,
    },
  ],
  overlays: [],
  transitions: [],
  audio: [],
});

const createLoadedResponse = (): StudioDocumentResponse => ({
  document: createEditorDocument(),
  revision: 3,
  hash: INITIAL_HASH,
});

test('scene selection updates the active scene without mutating the document or dirty state', () => {
  const loaded = createLoadedResponse();
  const initial = createStudioEditorState(loaded);
  assert.equal(initial.selectedSceneId, 'scene-intro');
  assert.equal(initial.dirty, false);
  assert.equal(initial.savedRevision, 3);
  assert.equal(initial.savedHash, INITIAL_HASH);
  assert.deepEqual(selectStudioScene(initial.document, 'scene-intro'), {
    ...(loaded.document.scenes[0] as StudioDocument['scenes'][number]),
  });
  assert.equal(selectStudioScene(initial.document, 'missing-scene'), null);

  const selected = selectStudioEditorScene(initial, 'scene-outro');
  assert.notEqual(selected, initial);
  assert.equal(selected.selectedSceneId, 'scene-outro');
  assert.equal(selected.document, initial.document);
  assert.equal(selected.dirty, false);
  assert.equal(selected.savedRevision, 3);
  assert.equal(selected.savedHash, INITIAL_HASH);
  assert.equal(initial.selectedSceneId, 'scene-intro');

  assert.equal(selectStudioEditorScene(selected, 'scene-outro'), selected);
  assert.equal(selectStudioEditorScene(selected, 'missing-scene'), selected);
});

test('scene updates and supported property edits are immutable', () => {
  const original = createEditorDocument();
  const snapshot = structuredClone(original);
  const originalScene = original.scenes[0];
  const unchangedScene = original.scenes[1];
  assert.ok(originalScene && unchangedScene);

  const updated = updateStudioScene(original, 'scene-intro', {
    title: 'Updated intro',
    durationInFrames: 180,
    notes: 'Updated notes.',
    props: {
      headline: 'Updated headline',
    },
  });
  assert.notEqual(updated, original);
  assert.notEqual(updated.scenes, original.scenes);
  assert.notEqual(updated.scenes[0], originalScene);
  assert.equal(updated.scenes[1], unchangedScene);
  assert.equal(updated.revision, original.revision);
  const updatedScene = updated.scenes[0];
  assert.ok(updatedScene);
  assert.notEqual(updatedScene.props, originalScene.props);
  assert.equal(updatedScene.title, 'Updated intro');
  assert.equal(updatedScene.durationInFrames, 180);
  assert.equal(updatedScene.notes, 'Updated notes.');
  assert.equal(updatedScene.props.eyebrow, 'Eyebrow');
  assert.equal(updatedScene.props.headline, 'Updated headline');
  assert.equal(updatedScene.props.support, 'Support');
  assert.equal(updatedScene.props.background, undefined);
  assert.deepEqual(original, snapshot);

  assert.equal(
    updateStudioScene(original, 'missing-scene', {title: 'Ignored'}),
    original,
  );

  const loaded = createStudioEditorState(createLoadedResponse());
  const edited = updateStudioEditorScene(loaded, 'scene-intro', {
    title: 'Dirty intro',
  });
  assert.notEqual(edited, loaded);
  assert.equal(edited.dirty, true);
  assert.equal(loaded.dirty, false);
  assert.equal(loaded.document.scenes[0]?.title, 'Intro');
  assert.equal(edited.document.scenes[0]?.title, 'Dirty intro');
  assert.equal(edited.savedRevision, 3);
  assert.equal(edited.savedHash, INITIAL_HASH);

  const backgroundEdited = updateStudioEditorSceneProperty(
    edited,
    'scene-local',
    'background',
    '#223344',
  );
  assert.equal(
    backgroundEdited.document.scenes[2]?.props.background,
    '#223344',
  );
  assert.equal(
    edited.document.scenes[2]?.props.background,
    '#0b0f16',
  );
  assert.equal(backgroundEdited.dirty, true);

  const missingEdit = updateStudioEditorScene(edited, 'missing-scene', {
    title: 'Ignored',
  });
  assert.equal(missingEdit, edited);
});

test('editable scene properties expose text, visual, boolean, number, and JSON fields', () => {
  const document = createEditorDocument();
  const scene = document.scenes[2];
  assert.ok(scene);
  const properties = getEditableSceneProperties(scene);
  assert.deepEqual(
    properties.map((property) => ({
      name: property.name,
      kind: property.kind,
      isBackground: property.isBackground,
      isColor: property.isColor,
    })),
    [
      {
        name: 'accentColor',
        kind: 'string',
        isBackground: false,
        isColor: true,
      },
      {
        name: 'background',
        kind: 'string',
        isBackground: true,
        isColor: true,
      },
      {
        name: 'columns',
        kind: 'number',
        isBackground: false,
        isColor: false,
      },
      {
        name: 'highlighted',
        kind: 'boolean',
        isBackground: false,
        isColor: false,
      },
      {
        name: 'items',
        kind: 'json',
        isBackground: false,
        isColor: false,
      },
    ],
  );
  assert.equal(formatScenePropertyLabel('background'), 'Background');
  assert.equal(formatScenePropertyLabel('accentColor'), 'Accent Color');
  assert.equal(formatScenePropertyLabel('support_text'), 'Support Text');
  assert.equal(
    getSceneMinimumDurationInFrames(document, 'scene-intro'),
    150,
  );
  assert.equal(
    getSceneMinimumDurationInFrames(document, 'missing-scene'),
    1,
  );
  const localScene = document.scenes[2];
  assert.ok(localScene);
  assert.equal(getSceneMinimumDurationInFrames(document, localScene.id), 1);
  assert.deepEqual(getStudioEditorValidationIssues(document), []);

  const content = studioDocumentContentFromDocument(document);
  assert.equal(Object.hasOwn(content, 'revision'), false);
  assert.equal(content.projectSlug, 'editor-fixture');
  const contentSnapshot = structuredClone(content);
  assert.deepEqual(content, contentSnapshot);
});

const withMockFetch = async <T>(
  handler: (url: string, init: RequestInit | undefined) => Promise<Response>,
  callback: () => Promise<T>,
): Promise<T> => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return handler(url, init);
  }) as typeof fetch;
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
};

const jsonResponse = (payload: unknown, status = 200): Response => {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {'Content-Type': 'application/json; charset=utf-8'},
  });
};

test('loading and saving uses the Studio document API with expected revision and hash', async () => {
  const loaded = createLoadedResponse();
  const savedDocument: StudioDocument = {
    ...loaded.document,
    revision: 4,
    scenes: [
      {
        ...(loaded.document.scenes[0] as StudioDocument['scenes'][number]),
        title: 'Edited intro',
        props: {
          ...(loaded.document.scenes[0] as StudioDocument['scenes'][number])
            .props,
          headline: 'Edited headline',
        },
      },
      loaded.document.scenes[1] as StudioDocument['scenes'][number],
    ],
  };
  const savedResponse: StudioDocumentWriteResponse = {
    created: false,
    document: savedDocument,
    revision: 4,
    hash: SAVED_HASH,
  };
  const calls: Array<{readonly url: string; readonly init: RequestInit | undefined}> = [];

  await withMockFetch(
    async (url, init) => {
      calls.push({url, init});
      if (init?.method === 'GET') {
        return jsonResponse(loaded);
      }
      return jsonResponse(savedResponse);
    },
    async () => {
      const response = await fetchStudioDocument('editor-fixture');
      assert.deepEqual(response, loaded);
      assert.equal(calls[0]?.url, '/api/projects/editor-fixture/studio-document');
      assert.equal(calls[0]?.init?.method, 'GET');
      assert.equal(
        (calls[0]?.init?.headers as Record<string, string> | undefined)
          ?.Accept,
        'application/json',
      );
      assert.equal(calls[0]?.init?.credentials, 'same-origin');
      assert.equal(calls[0]?.init?.cache, 'no-store');

      const initial = createStudioEditorState(response);
      const selected = selectStudioEditorScene(initial, 'scene-outro');
      const edited = updateStudioEditorSceneProperty(
        updateStudioEditorScene(selected, 'scene-intro', {
          title: 'Edited intro',
        }),
        'scene-intro',
        'headline',
        'Edited headline',
      );
      const request = buildStudioDocumentWriteRequest(edited);
      assert.deepEqual(request, {
        content: studioDocumentContentFromDocument(edited.document),
        expectedRevision: 3,
        expectedHash: INITIAL_HASH,
      });
      assert.equal(Object.hasOwn(request.content, 'revision'), false);
      assert.equal(request.content.scenes[0]?.title, 'Edited intro');
      assert.equal(
        request.content.scenes[0]?.props.headline,
        'Edited headline',
      );

      const saved = await saveStudioDocument('editor-fixture', request);
      assert.deepEqual(saved, savedResponse);
      assert.equal(calls[1]?.url, '/api/projects/editor-fixture/studio-document');
      assert.equal(calls[1]?.init?.method, 'PUT');
      const headers = calls[1]?.init?.headers as
        | Record<string, string>
        | undefined;
      assert.equal(headers?.Accept, 'application/json');
      assert.match(
        headers?.['Content-Type'] ?? '',
        /^application\/json/,
      );
      assert.deepEqual(JSON.parse(String(calls[1]?.init?.body)), request);
      assert.equal(calls[1]?.init?.credentials, 'same-origin');
      assert.equal(calls[1]?.init?.cache, 'no-store');

      const savedState = applyStudioDocumentSaveResponse(edited, saved);
      assert.equal(savedState.dirty, false);
      assert.equal(savedState.savedRevision, 4);
      assert.equal(savedState.savedHash, SAVED_HASH);
      assert.equal(savedState.document.revision, 4);
      assert.equal(savedState.selectedSceneId, 'scene-outro');
      assert.equal(
        savedState.document.scenes[0]?.props.headline,
        'Edited headline',
      );
    },
  );
});

test('save failures and revision/hash conflicts do not silently overwrite local state', async () => {
  const loaded = createLoadedResponse();
  const initial = createStudioEditorState(loaded);
  const edited = updateStudioEditorScene(initial, 'scene-intro', {
    title: 'Local edit',
  });
  const request = buildStudioDocumentWriteRequest(edited);

  for (const code of ['REVISION_CONFLICT', 'HASH_CONFLICT']) {
    await withMockFetch(
      async () =>
        jsonResponse(
          {
            error: code,
            message: 'Studio document conflict.',
          },
          409,
        ),
      async () => {
        await assert.rejects(
          saveStudioDocument('editor-fixture', request),
          (error: unknown) => {
            assert.ok(error instanceof StudioApiError);
            assert.equal(error.status, 409);
            assert.equal(error.code, code);
            return true;
          },
        );
      },
    );
    const failure = describeStudioSaveFailure(
      new StudioApiError(409, code, 'Studio document conflict.'),
    );
    assert.equal(failure.kind, 'conflict');
    assert.match(failure.message, /Reload the latest version/);
    assert.equal(edited.dirty, true);
    assert.equal(edited.savedRevision, 3);
    assert.equal(edited.savedHash, INITIAL_HASH);
    assert.equal(edited.document.scenes[0]?.title, 'Local edit');
    assert.equal(request.expectedRevision, 3);
    assert.equal(request.expectedHash, INITIAL_HASH);
  }

  const validationFailure = describeStudioSaveFailure(
    new StudioApiError(
      400,
      'PROJECT_SLUG_MISMATCH',
      'Studio document projectSlug must match project.',
    ),
  );
  assert.deepEqual(validationFailure, {
    kind: 'error',
    message: 'Studio document projectSlug must match project.',
  });
  assert.equal(describeStudioSaveFailure(new Error('')).kind, 'error');

  await withMockFetch(
    async () => {
      throw new TypeError('simulated network failure');
    },
    async () => {
      await assert.rejects(
        saveStudioDocument('editor-fixture', request),
        (error: unknown) => {
          assert.ok(error instanceof StudioApiError);
          assert.equal(error.code, 'NETWORK_ERROR');
          assert.equal(error.status, 0);
          return true;
        },
      );
    },
  );

  const workspaceSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/ProjectWorkspace.tsx'),
    'utf8',
  );
  assert.match(
    workspaceSource,
    /<ProjectPreview\s+project=\{project\}\s+studioDocument=\{studioDocument\}\s+playheadFrame=\{playheadFrame\}\s*\/>/,
  );
  assert.match(
    workspaceSource,
    /<StudioDocumentEditor\s+slug=\{slug\}\s+fps=\{project\.fps\}\s+onDocumentChange=\{setStudioDocument\}/,
  );
  const previewSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/ProjectPreview.tsx'),
    'utf8',
  );
  assert.match(previewSource, /component=\{StudioComposition\}/);
  assert.match(previewSource, /import \{StudioComposition\}/);
  assert.match(previewSource, /component=\{ProjectComposition\}/);
  assert.match(previewSource, /import \{ProjectComposition\}/);
});

test('loading a missing Studio document is distinguishable from other load errors', async () => {
  await withMockFetch(
    async () =>
      jsonResponse(
        {
          error: 'STUDIO_DOCUMENT_NOT_FOUND',
          message: 'Studio document was not found.',
        },
        404,
      ),
    async () => {
      await assert.rejects(
        fetchStudioDocument('editor-fixture'),
        (error: unknown) => {
          assert.ok(error instanceof StudioApiError);
          assert.equal(error.status, 404);
          assert.equal(error.code, 'STUDIO_DOCUMENT_NOT_FOUND');
          assert.equal(isStudioDocumentNotFoundError(error), true);
          return true;
        },
      );
    },
  );

  await withMockFetch(
    async () =>
      jsonResponse(
        {
          error: 'PROJECT_NOT_FOUND',
          message: 'Project was not found.',
        },
        404,
      ),
    async () => {
      await assert.rejects(
        fetchStudioDocument('missing-project'),
        (error: unknown) => {
          assert.ok(error instanceof StudioApiError);
          assert.equal(isStudioDocumentNotFoundError(error), false);
          return true;
        },
      );
    },
  );
});

test('local validation enforces title, notes, and duration contract bounds', () => {
  assert.equal(validateSceneTitle('Intro'), null);
  assert.match(validateSceneTitle('   ') ?? '', /not be empty/);
  assert.match(
    validateSceneTitle('x'.repeat(101)) ?? '',
    /100 characters or fewer/,
  );
  assert.equal(validateSceneNotes(undefined), null);
  assert.equal(validateSceneNotes('x'.repeat(500)), null);
  assert.match(
    validateSceneNotes('x'.repeat(501)) ?? '',
    /500 characters or fewer/,
  );

  const document = createEditorDocument();
  assert.equal(
    validateSceneDurationInFrames(document, 'scene-intro', 150),
    null,
  );
  assert.match(
    validateSceneDurationInFrames(document, 'scene-intro', 149) ?? '',
    /at least 150 frames/,
  );
  assert.match(
    validateSceneDurationInFrames(document, 'scene-intro', 0) ?? '',
    /between 1 and 2147483647/,
  );
  assert.match(
    validateSceneDurationInFrames(document, 'scene-intro', 1.5) ?? '',
    /integer/,
  );
  assert.match(
    validateSceneDurationInFrames(document, 'scene-intro', 2147483648) ?? '',
    /between 1 and 2147483647/,
  );

  const invalidDocument = updateStudioScene(document, 'scene-intro', {
    title: '   ',
    durationInFrames: 149,
    notes: 'x'.repeat(501),
  });
  assert.deepEqual(
    getStudioEditorValidationIssues(invalidDocument).map((issue) => [
      issue.sceneId,
      issue.field,
    ]),
    [
      ['scene-intro', 'title'],
      ['scene-intro', 'durationInFrames'],
      ['scene-intro', 'notes'],
    ],
  );
  const dirtyInvalid = updateStudioEditorScene(
    createStudioEditorState(createLoadedResponse()),
    'scene-intro',
    {title: '   '},
  );
  assert.equal(dirtyInvalid.dirty, true);
  assert.equal(canSaveStudioEditorDocument(dirtyInvalid), false);
});

test('dirty and conflict reload confirmation is required only for unsaved drafts', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  assert.equal(requiresStudioEditorReloadConfirmation(clean), false);

  const dirty = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Dirty intro',
  });
  assert.equal(requiresStudioEditorReloadConfirmation(dirty), true);

  const conflictState = createStudioEditorSaveErrorState(
    new StudioApiError(409, 'REVISION_CONFLICT', 'Conflict.'),
  );
  assert.equal(conflictState.status, 'error');
  assert.equal(conflictState.conflict, true);
  assert.equal(requiresStudioEditorReloadConfirmation(dirty), true);

  const savedResponse: StudioDocumentWriteResponse = {
    created: false,
    document: {...dirty.document, revision: 4},
    revision: 4,
    hash: SAVED_HASH,
  };
  const saved = applyStudioDocumentSaveResponse(dirty, savedResponse);
  assert.equal(saved.dirty, false);
  assert.equal(requiresStudioEditorReloadConfirmation(saved), false);

  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(editorSource, /Discard changes and reload/);
  assert.match(editorSource, /Confirm discard and reload/);
  assert.match(editorSource, /Reload latest/);
  assert.match(editorSource, /registerUnsavedChangesGuard/);
  assert.match(editorSource, /addEventListener\('beforeunload'/);
  assert.match(editorSource, /getStudioEditorDraftFieldState/);
  assert.match(editorSource, /dirtyRef\.current = isEditorDirty/);
  assert.match(
    editorSource,
    /requiresStudioEditorReloadConfirmation\(\s*editor,\s*hasDraftFieldEdits/,
  );
  assert.match(editorSource, /isEditorDirty \? 'Discard changes and reload' : 'Reload'/);
});

test('invalid JSON blocks saving while valid JSON edits apply cleanly', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  const edited = updateStudioEditorScene(clean, 'scene-local', {
    title: 'Local edit',
  });
  assert.equal(canSaveStudioEditorDocument(edited), true);

  const invalidJson = parseStudioJsonProperty('{"broken":');
  assert.equal(invalidJson.ok, false);
  if (!invalidJson.ok) {
    assert.match(invalidJson.message, /valid JSON/);
  }
  assert.equal(
    canSaveStudioEditorDocument(edited, {invalidJson: true}),
    false,
  );
  assert.deepEqual(edited.document.scenes[2]?.props.items, ['one', 'two']);

  const validJson = parseStudioJsonProperty('["one", "two", "three"]');
  assert.equal(validJson.ok, true);
  if (validJson.ok) {
    const applied = updateStudioEditorSceneProperty(
      edited,
      'scene-local',
      'items',
      validJson.value,
    );
    assert.deepEqual(applied.document.scenes[2]?.props.items, [
      'one',
      'two',
      'three',
    ]);
    assert.equal(applied.dirty, true);
    assert.equal(canSaveStudioEditorDocument(applied), true);
  }
});

test('stale save responses preserve newer local edits and advance concurrency markers', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  const submitted = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Submitted edit',
  });
  const newer = updateStudioEditorScene(submitted, 'scene-outro', {
    title: 'Newer local edit',
  });
  const response: StudioDocumentWriteResponse = {
    created: false,
    document: {
      ...submitted.document,
      revision: 4,
    },
    revision: 4,
    hash: SAVED_HASH,
  };

  const stale = applyStudioDocumentSaveResponseIfCurrent(
    newer,
    submitted,
    response,
  );
  assert.equal(stale.applied, false);
  assert.equal(stale.preservedNewerEdits, true);
  assert.equal(stale.state.dirty, true);
  assert.equal(stale.state.savedRevision, 4);
  assert.equal(stale.state.savedHash, SAVED_HASH);
  assert.equal(stale.state.document.revision, 4);
  assert.equal(stale.state.document.scenes[0]?.title, 'Submitted edit');
  assert.equal(stale.state.document.scenes[1]?.title, 'Newer local edit');
  const nextRequest = buildStudioDocumentWriteRequest(stale.state);
  assert.equal(nextRequest.expectedRevision, 4);
  assert.equal(nextRequest.expectedHash, SAVED_HASH);
  assert.equal(
    nextRequest.content.scenes[1]?.title,
    'Newer local edit',
  );

  const current = applyStudioDocumentSaveResponseIfCurrent(
    submitted,
    submitted,
    response,
  );
  assert.equal(current.applied, true);
  assert.equal(current.preservedNewerEdits, false);
  assert.equal(current.state.dirty, false);
  assert.equal(current.state.document, response.document);
});

test('save snapshots capture exact submitted document and pending draft state', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  const submitted = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Submitted edit',
  });
  const jsonDrafts = {'scene-local:items': '["one",'};
  const jsonErrors = {
    'scene-local:items': 'Enter valid JSON before this value can be applied.',
  };
  const durationDraft = {sceneId: 'scene-intro', rawValue: '149'};
  const snapshot = createStudioEditorSaveSnapshot(
    submitted,
    jsonDrafts,
    jsonErrors,
    durationDraft,
  );
  assert.equal(snapshot.editor.document, submitted.document);
  assert.equal(snapshot.editor.dirty, true);
  assert.deepEqual(snapshot.drafts.jsonDrafts, jsonDrafts);
  assert.deepEqual(snapshot.drafts.jsonErrors, jsonErrors);
  assert.deepEqual(snapshot.drafts.durationDraft, durationDraft);
  assert.notEqual(snapshot.drafts.jsonDrafts, jsonDrafts);
  assert.notEqual(snapshot.drafts.jsonErrors, jsonErrors);
  assert.notEqual(snapshot.drafts.durationDraft, durationDraft);
  assert.equal(
    areStudioEditorDraftSnapshotsEqual(
      snapshot.drafts,
      createStudioEditorSaveSnapshot(
        submitted,
        jsonDrafts,
        jsonErrors,
        durationDraft,
      ).drafts,
    ),
    true,
  );
  assert.equal(
    areStudioEditorDraftSnapshotsEqual(
      snapshot.drafts,
      createStudioEditorSaveSnapshot(
        submitted,
        {'scene-local:items': '["one", "two"'},
        jsonErrors,
        durationDraft,
      ).drafts,
    ),
    false,
  );
  assert.equal(
    areStudioEditorDraftSnapshotsEqual(
      snapshot.drafts,
      createStudioEditorSaveSnapshot(
        submitted,
        jsonDrafts,
        jsonErrors,
        {sceneId: 'scene-intro', rawValue: '149 '},
      ).drafts,
    ),
    false,
  );
  assert.equal(
    areStudioEditorDraftSnapshotsEqual(
      snapshot.drafts,
      createStudioEditorSaveSnapshot(
        submitted,
        jsonDrafts,
        {'scene-local:items': 'Changed error.'},
        durationDraft,
      ).drafts,
    ),
    false,
  );
});

test('save response preserves newer document edits and exact invalid drafts during an in-flight save', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  const submittedState = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Submitted edit',
  });
  const submitted = createStudioEditorSaveSnapshot(
    submittedState,
    {},
    {},
    null,
  );
  const currentState = updateStudioEditorScene(
    submittedState,
    'scene-outro',
    {title: 'Newer local edit'},
  );
  const jsonDrafts = {'scene-local:items': '["one",'};
  const jsonErrors = {
    'scene-local:items': 'Enter valid JSON before this value can be applied.',
  };
  const durationDraft = {sceneId: 'scene-intro', rawValue: '149'};
  const current = createStudioEditorSaveSnapshot(
    currentState,
    jsonDrafts,
    jsonErrors,
    durationDraft,
  );
  const response: StudioDocumentWriteResponse = {
    created: false,
    document: {...submittedState.document, revision: 4},
    revision: 4,
    hash: SAVED_HASH,
  };

  const result = applyStudioDocumentSaveResponseWithDrafts(
    current,
    submitted,
    response,
  );
  assert.equal(result.applied, false);
  assert.equal(result.preservedNewerEdits, true);
  assert.equal(result.preservedNewerDrafts, true);
  assert.equal(result.editor.savedRevision, 4);
  assert.equal(result.editor.savedHash, SAVED_HASH);
  assert.equal(result.editor.document.revision, 4);
  assert.equal(result.editor.dirty, true);
  assert.equal(result.editor.document.scenes[0]?.title, 'Submitted edit');
  assert.equal(result.editor.document.scenes[1]?.title, 'Newer local edit');
  assert.equal(result.drafts, current.drafts);
  assert.deepEqual(result.drafts.jsonDrafts, jsonDrafts);
  assert.deepEqual(result.drafts.jsonErrors, jsonErrors);
  assert.deepEqual(result.drafts.durationDraft, durationDraft);

  const draftState = getStudioEditorDraftFieldState(
    result.editor,
    result.drafts.jsonDrafts,
    result.drafts.durationDraft,
  );
  assert.equal(draftState.isDirty, true);
  assert.equal(
    requiresStudioEditorReloadConfirmation(
      result.editor,
      draftState.hasDraftFieldEdits,
    ),
    true,
  );

  const recovery = createStudioRecoveryRecord(
    result.editor,
    result.drafts.jsonDrafts,
    result.drafts.durationDraft,
    777,
  );
  assert.equal(recovery.baseRevision, 4);
  assert.equal(recovery.baseHash, SAVED_HASH);
  assert.equal(
    recovery.documentContent.scenes[0]?.title,
    'Submitted edit',
  );
  assert.equal(
    recovery.documentContent.scenes[1]?.title,
    'Newer local edit',
  );
  assert.deepEqual(recovery.jsonDrafts, jsonDrafts);
  assert.deepEqual(recovery.durationDraft, durationDraft);

  const nextRequest = buildStudioDocumentWriteRequest(result.editor);
  assert.equal(nextRequest.expectedRevision, 4);
  assert.equal(nextRequest.expectedHash, SAVED_HASH);
  assert.equal(
    nextRequest.content.scenes[1]?.title,
    'Newer local edit',
  );
});

test('save response with only newer pending drafts preserves exact invalid draft text', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  const submittedState = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Submitted edit',
  });
  const submitted = createStudioEditorSaveSnapshot(
    submittedState,
    {},
    {},
    null,
  );
  const jsonDrafts = {'scene-local:items': '{"broken":'};
  const jsonErrors = {
    'scene-local:items': 'Enter valid JSON before this value can be applied.',
  };
  const durationDraft = {sceneId: 'scene-intro', rawValue: '149'};
  const current = createStudioEditorSaveSnapshot(
    submittedState,
    jsonDrafts,
    jsonErrors,
    durationDraft,
  );
  const response: StudioDocumentWriteResponse = {
    created: false,
    document: {...submittedState.document, revision: 4},
    revision: 4,
    hash: SAVED_HASH,
  };

  const result = applyStudioDocumentSaveResponseWithDrafts(
    current,
    submitted,
    response,
  );
  assert.equal(result.applied, true);
  assert.equal(result.preservedNewerDrafts, true);
  assert.equal(result.preservedNewerEdits, true);
  assert.equal(result.editor.savedRevision, 4);
  assert.equal(result.editor.savedHash, SAVED_HASH);
  assert.equal(result.editor.document, response.document);
  assert.equal(result.editor.dirty, false);
  assert.equal(result.drafts, current.drafts);
  assert.deepEqual(result.drafts.jsonDrafts, jsonDrafts);
  assert.deepEqual(result.drafts.jsonErrors, jsonErrors);
  assert.deepEqual(result.drafts.durationDraft, durationDraft);

  const draftState = getStudioEditorDraftFieldState(
    result.editor,
    result.drafts.jsonDrafts,
    result.drafts.durationDraft,
  );
  assert.equal(draftState.hasDraftFieldEdits, true);
  assert.equal(draftState.isDirty, true);
  assert.equal(
    requiresStudioEditorReloadConfirmation(
      result.editor,
      draftState.hasDraftFieldEdits,
    ),
    true,
  );
});

test('save response with no newer work applies cleanly without draft state changes', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  const submittedState = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Submitted edit',
  });
  const submitted = createStudioEditorSaveSnapshot(
    submittedState,
    {},
    {},
    null,
  );
  const current = createStudioEditorSaveSnapshot(
    {...submittedState},
    {},
    {},
    null,
  );
  const response: StudioDocumentWriteResponse = {
    created: false,
    document: {...submittedState.document, revision: 4},
    revision: 4,
    hash: SAVED_HASH,
  };

  const result = applyStudioDocumentSaveResponseWithDrafts(
    current,
    submitted,
    response,
  );
  assert.equal(result.applied, true);
  assert.equal(result.preservedNewerDrafts, false);
  assert.equal(result.preservedNewerEdits, false);
  assert.equal(result.editor.document, response.document);
  assert.equal(result.editor.savedRevision, 4);
  assert.equal(result.editor.savedHash, SAVED_HASH);
  assert.equal(result.editor.dirty, false);
  assert.equal(result.drafts, current.drafts);
  assert.deepEqual(result.drafts.jsonDrafts, {});
  assert.deepEqual(result.drafts.jsonErrors, {});
  assert.equal(result.drafts.durationDraft, null);

  const alreadySettledState = {
    document: response.document,
    savedRevision: response.revision,
    savedHash: response.hash,
    selectedSceneId: submittedState.selectedSceneId,
    dirty: true,
  };
  const alreadySettled = createStudioEditorSaveSnapshot(
    alreadySettledState,
    {},
    {},
    null,
  );
  const unchanged = applyStudioDocumentSaveResponseWithDrafts(
    alreadySettled,
    submitted,
    response,
  );
  assert.equal(unchanged.editor, alreadySettled.editor);
  assert.equal(unchanged.drafts, alreadySettled.drafts);
  assert.equal(unchanged.preservedNewerDrafts, false);
});

test('editor save pipeline uses captured snapshots, latest draft refs, and preserves drafts on errors', () => {
  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(editorSource, /jsonDraftsRef\.current = jsonDrafts/);
  assert.match(editorSource, /jsonErrorsRef\.current = jsonErrors/);
  assert.match(editorSource, /durationDraftRef\.current = durationDraft/);
  assert.match(
    editorSource,
    /const submittedSnapshot = createStudioEditorSaveSnapshot\(/,
  );
  assert.match(
    editorSource,
    /const currentSnapshot = createStudioEditorSaveSnapshot\(/,
  );
  assert.match(
    editorSource,
    /applyStudioDocumentSaveResponseWithDrafts\(\s*currentSnapshot,\s*submittedSnapshot,\s*response/,
  );
  assert.match(
    editorSource,
    /if \(application\.editor !== currentEditor\) \{\s*setEditor\(application\.editor\);\s*\}/,
  );
  assert.doesNotMatch(
    editorSource,
    /if \(application\.applied\)[\s\S]{0,200}setJsonDrafts/,
  );
  assert.match(
    editorSource,
    /const nextSaveState = createStudioEditorSaveErrorState\(caught\);/,
  );
  assert.doesNotMatch(
    editorSource,
    /if \(editor === null \|\| isSaving\)/,
  );
  assert.doesNotMatch(
    editorSource,
    /if \(editor === null \|\| selectedScene === null \|\| isSaving\)/,
  );
});

test('editor recovery lifecycle inspects on load, restores explicitly, debounces snapshots, and clears safely', () => {
  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(editorSource, /createBrowserStudioRecoveryAdapter/);
  assert.match(editorSource, /inspectStudioRecovery\(/);
  assert.match(editorSource, /restoreStudioRecoveryIntoEditor\(/);
  assert.match(editorSource, /getStudioRecoveryRecordFingerprint\(/);
  assert.match(editorSource, /createStudioRecoveryRecord\(/);
  assert.match(editorSource, /canClearStudioRecoveryAfterSave\(/);
  assert.match(editorSource, /STUDIO_RECOVERY_DEBOUNCE_MS/);
  assert.match(editorSource, /window\.setTimeout\(/);
  assert.match(editorSource, /Restore recovery/);
  assert.match(editorSource, /Discard recovery/);
  assert.match(editorSource, /Recovered local draft available/);
  assert.match(editorSource, /Recovery conflict/);
  assert.match(editorSource, /The server Studio document changed/);
  assert.match(editorSource, /Recovery storage warning:/);
  assert.match(editorSource, /setRecoveryPrompt\(\{status: 'available'/);
  assert.match(editorSource, /setRecoveryPrompt\(\{status: 'conflict'/);
  assert.match(editorSource, /clearRecoveryRecord\(saveSlug\)/);
  assert.match(editorSource, /performReload\(true\)/);
  assert.match(editorSource, /activeSlugRef\.current !== pending\.slug/);
  assert.match(editorSource, /loadGenerationRef\.current !== pending\.generation/);
  assert.match(editorSource, /recoveryAdapter\.write\(pending\.slug, pending\.record\)/);
  assert.match(editorSource, /activeSlugRef\.current !== saveSlug/);
  assert.match(editorSource, /loadGenerationRef\.current !== saveGeneration/);
  assert.match(editorSource, /recoveryPrompt !== null/);
  assert.match(editorSource, /revalidateStudioRecoveryForRestore\(/);
  assert.match(editorSource, /convertStudioRecoveryPromptToConflict\(/);
  assert.match(editorSource, /fetchStudioDocument\(restoreSlug\)/);
  assert.match(editorSource, /recoveryRestoreRequestRef\.current === requestId/);
  assert.match(editorSource, /recoveryPromptRef\.current\.record === record/);
  assert.match(editorSource, /!saveStateRef\.current\.conflict/);
  assert.match(editorSource, /recoveryRestorePending/);
  assert.match(editorSource, /Recovery restore check failed:/);
  assert.match(editorSource, /if \(nextSaveState\.conflict\)/);
  assert.match(editorSource, /cancelRecoveryRestoreRequest\(\)/);
  assert.match(
    editorSource,
    /setRecoveryPrompt\(\(current\) =>\s*convertStudioRecoveryPromptToConflict\(current\)/,
  );
});

test('autosave helpers enforce debounce, no-op suppression, pause/resume, conflict, and recovery metadata sync', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  const savedFingerprint = getStudioDocumentSaveFingerprint(clean.document);
  const createInput = (
    state: StudioEditorDocumentState,
    overrides: Partial<
      Parameters<typeof getStudioAutosaveEligibility>[0]
    > = {},
  ) => ({
    state,
    hasDraftFieldEdits: false,
    hasInvalidJson: false,
    hasInvalidDurationDraft: false,
    saveInFlight: false,
    conflict: false,
    autosavePaused: false,
    reloadConfirmationOpen: false,
    lastSavedContentFingerprint: savedFingerprint,
    ...overrides,
  });

  const editOne = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'First autosave edit',
  });
  const eligibleOne = getStudioAutosaveEligibility(createInput(editOne));
  assert.equal(STUDIO_AUTOSAVE_DEBOUNCE_MS, 1500);
  assert.deepEqual(eligibleOne, {
    eligible: true,
    delayMs: 1500,
    contentFingerprint: getStudioDocumentSaveFingerprint(editOne.document),
  });

  const editTwo = updateStudioEditorScene(editOne, 'scene-intro', {
    title: 'Second autosave edit',
  });
  const eligibleTwo = getStudioAutosaveEligibility(createInput(editTwo));
  assert.equal(eligibleTwo.eligible, true);
  if (eligibleOne.eligible && eligibleTwo.eligible) {
    assert.notEqual(
      eligibleOne.contentFingerprint,
      eligibleTwo.contentFingerprint,
    );
    assert.equal(eligibleTwo.delayMs, 1500);
  }

  for (const overrides of [
    {hasInvalidJson: true},
    {hasInvalidDurationDraft: true},
    {hasDraftFieldEdits: true},
  ]) {
    assert.deepEqual(
      getStudioAutosaveEligibility(createInput(editTwo, overrides)),
      {eligible: false, reason: 'pending-field-drafts'},
    );
  }
  const validationInvalid = updateStudioEditorScene(clean, 'scene-intro', {
    title: '   ',
  });
  assert.deepEqual(
    getStudioAutosaveEligibility(createInput(validationInvalid)),
    {eligible: false, reason: 'validation-errors'},
  );

  const dirtyNoOp = {...editOne, document: clean.document};
  assert.deepEqual(
    getStudioAutosaveEligibility(createInput(dirtyNoOp)),
    {eligible: false, reason: 'no-op'},
  );

  const paused = getStudioAutosaveEligibility(
    createInput(editTwo, {autosavePaused: true}),
  );
  assert.deepEqual(paused, {eligible: false, reason: 'autosave-paused'});
  assert.equal(
    getStudioAutosaveStatus(paused, {status: 'idle', conflict: false}).phase,
    'paused',
  );
  assert.equal(
    getStudioAutosaveEligibility(
      createInput(editTwo, {autosavePaused: false}),
    ).eligible,
    true,
  );
  assert.deepEqual(
    getStudioAutosaveEligibility(createInput(editTwo, {saveInFlight: true})),
    {eligible: false, reason: 'save-in-flight'},
  );
  const conflictEligibility = getStudioAutosaveEligibility(
    createInput(editTwo, {conflict: true}),
  );
  assert.deepEqual(conflictEligibility, {
    eligible: false,
    reason: 'conflict',
  });
  assert.equal(
    getStudioAutosaveStatus(conflictEligibility, {
      status: 'idle',
      conflict: false,
    }).phase,
    'conflict',
  );

  const submitted = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Submitted autosave',
  });
  const response: StudioDocumentWriteResponse = {
    created: false,
    document: {...submitted.document, revision: 4},
    revision: 4,
    hash: SAVED_HASH,
  };
  const editedDuringSave = updateStudioEditorScene(
    submitted,
    'scene-outro',
    {title: 'Edited during autosave'},
  );
  const stale = applyStudioDocumentSaveResponseIfCurrent(
    editedDuringSave,
    submitted,
    response,
  );
  assert.equal(stale.state.savedRevision, 4);
  assert.equal(stale.state.savedHash, SAVED_HASH);
  assert.equal(stale.state.dirty, true);
  const recovery = createStudioRecoveryRecord(stale.state, {}, null, 93000);
  assert.equal(recovery.baseRevision, response.revision);
  assert.equal(recovery.baseHash, response.hash);

  const nextEligibility = getStudioAutosaveEligibility(
    createInput(stale.state, {
      lastSavedContentFingerprint: getStudioDocumentSaveFingerprint(
        response.document,
      ),
    }),
  );
  assert.equal(nextEligibility.eligible, true);
  if (nextEligibility.eligible) {
    assert.equal(
      nextEligibility.contentFingerprint,
      getStudioDocumentSaveFingerprint(stale.state.document),
    );
  }
  assert.deepEqual(
    getStudioAutosaveEligibility(
      createInput(stale.state, {
        lastSavedContentFingerprint: getStudioDocumentSaveFingerprint(
          stale.state.document,
        ),
      }),
    ),
    {eligible: false, reason: 'no-op'},
  );
});

test('editor autosave wiring uses debounce timer, shared save pipeline, pause/resume, and recovery guards', () => {
  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(editorSource, /getStudioAutosaveEligibility\(/);
  assert.match(editorSource, /getStudioAutosaveStatus\(/);
  assert.match(editorSource, /getStudioDocumentSaveFingerprint\(/);
  assert.match(editorSource, /void save\('manual'\)/);
  assert.match(editorSource, /void saveRef\.current\('autosave'\)/);
  assert.match(editorSource, /saveRef\.current = save/);
  assert.match(editorSource, /autosaveEligibility\.delayMs/);
  assert.match(
    editorSource,
    /autosaveEligibility\.eligible \? autosaveEligibility\.contentFingerprint : null/,
  );
  assert.match(
    editorSource,
    /autosaveEligibility\.eligible \? autosaveEligibility\.delayMs : null/,
  );
  assert.match(editorSource, /autosaveFingerprintRef\.current !== fingerprint/);
  assert.match(
    editorSource,
    /window\.clearTimeout\(timer\)/,
  );
  assert.match(editorSource, /saveInFlight: isSaving/);
  assert.match(
    editorSource,
    /conflict: saveConflict \|\| recoveryPrompt\?\.status === 'conflict'/,
  );
  assert.match(
    editorSource,
    /autosavePaused:\s*autosavePaused \|\| recoveryPrompt !== null \|\| recoveryRestorePending/,
  );
  assert.match(editorSource, /setAutosavePaused\(true\)/);
  assert.match(editorSource, /resetAutosaveAfterValidEdit/);
  assert.match(editorSource, /'Autosave paused'/);
  assert.match(editorSource, /'Invalid changes'/);
  assert.match(editorSource, /'Conflict'/);
  assert.match(editorSource, /'Saving…'/);
  assert.match(editorSource, /'Saved'/);
  assert.match(editorSource, /'Unsaved changes'/);
  assert.match(editorSource, /disabled=\{recoveryRestorePending\}/);
  assert.match(
    editorSource,
    /if \(editor === null \|\| recoveryRestorePending\)/,
  );
  assert.doesNotMatch(editorSource, /setInterval\(/);
});

test('history content application preserves server metadata and drives autosave dirty state', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  const edited = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Edited before history',
  });
  const cleanContent = studioDocumentContentFromDocument(clean.document);
  const editedContent = studioDocumentContentFromDocument(edited.document);
  const history = recordStudioHistoryEdit(EMPTY_STUDIO_EDITOR_HISTORY, {
    previousContent: cleanContent,
    nextContent: editedContent,
    mergeKey: 'scene:scene-intro:title',
    now: 1000,
  });
  const savedFingerprint = getStudioDocumentSaveFingerprint(clean.document);
  const undo = undoStudioHistory(history, editedContent);
  assert.ok(undo);
  const undoDirty =
    getStudioDocumentSaveFingerprint(undo.content) !== savedFingerprint;
  assert.equal(undoDirty, false);
  const undoEditor = applyStudioEditorDocumentContent(
    edited,
    undo.content,
    undoDirty,
  );
  assert.equal(undoEditor.savedRevision, 3);
  assert.equal(undoEditor.savedHash, INITIAL_HASH);
  assert.equal(undoEditor.document.revision, 3);
  assert.equal(undoEditor.selectedSceneId, 'scene-intro');
  assert.equal(undoEditor.dirty, false);
  assert.equal(undoEditor.document.scenes[0]?.title, 'Intro');
  assert.deepEqual(
    getStudioAutosaveEligibility({
      state: undoEditor,
      hasDraftFieldEdits: false,
      hasInvalidJson: false,
      hasInvalidDurationDraft: false,
      saveInFlight: false,
      conflict: false,
      autosavePaused: false,
      reloadConfirmationOpen: false,
      lastSavedContentFingerprint: savedFingerprint,
    }),
    {eligible: false, reason: 'clean'},
  );

  const redo = redoStudioHistory(undo.history, undo.content);
  assert.ok(redo);
  const redoDirty =
    getStudioDocumentSaveFingerprint(redo.content) !== savedFingerprint;
  assert.equal(redoDirty, true);
  const redoEditor = applyStudioEditorDocumentContent(
    undoEditor,
    redo.content,
    redoDirty,
  );
  assert.equal(redoEditor.savedRevision, 3);
  assert.equal(redoEditor.savedHash, INITIAL_HASH);
  assert.equal(redoEditor.document.revision, 3);
  assert.equal(redoEditor.dirty, true);
  assert.equal(
    redoEditor.document.scenes[0]?.title,
    'Edited before history',
  );
  const redoEligibility = getStudioAutosaveEligibility({
    state: redoEditor,
    hasDraftFieldEdits: false,
    hasInvalidJson: false,
    hasInvalidDurationDraft: false,
    saveInFlight: false,
    conflict: false,
    autosavePaused: false,
    reloadConfirmationOpen: false,
    lastSavedContentFingerprint: savedFingerprint,
  });
  assert.equal(redoEligibility.eligible, true);
  if (redoEligibility.eligible) {
    assert.equal(redoEligibility.delayMs, 1500);
    assert.equal(
      redoEligibility.contentFingerprint,
      getStudioDocumentSaveFingerprint(redo.content),
    );
  }

  const response: StudioDocumentWriteResponse = {
    created: false,
    document: {...redoEditor.document, revision: 4},
    revision: 4,
    hash: SAVED_HASH,
  };
  const saved = applyStudioDocumentSaveResponseIfCurrent(
    redoEditor,
    redoEditor,
    response,
  );
  assert.equal(saved.state.savedRevision, 4);
  assert.equal(saved.state.savedHash, SAVED_HASH);
  const undoAfterSave = applyStudioEditorDocumentContent(
    saved.state,
    cleanContent,
    true,
  );
  assert.equal(undoAfterSave.savedRevision, 4);
  assert.equal(undoAfterSave.savedHash, SAVED_HASH);
  assert.equal(undoAfterSave.document.revision, 4);
  const nextRequest = buildStudioDocumentWriteRequest(undoAfterSave);
  assert.equal(nextRequest.expectedRevision, 4);
  assert.equal(nextRequest.expectedHash, SAVED_HASH);
  assert.equal(nextRequest.content.scenes[0]?.title, 'Intro');
});

test('editor undo/redo wiring records document edits, preserves metadata, and blocks unsafe states', () => {
  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(editorSource, /recordStudioHistoryEdit\(/);
  assert.match(editorSource, /undoStudioHistory\(/);
  assert.match(editorSource, /redoStudioHistory\(/);
  assert.match(editorSource, /canUndoStudioHistory\(history\)/);
  assert.match(editorSource, /canRedoStudioHistory\(history\)/);
  assert.match(editorSource, /applyStudioEditorDocumentContent\(/);
  assert.match(editorSource, /Undo last document edit/);
  assert.match(editorSource, /Redo last undone document edit/);
  assert.match(editorSource, /disabled=\{!canUndoHistoryAction\}/);
  assert.match(editorSource, /disabled=\{!canRedoHistoryAction\}/);
  assert.match(
    editorSource,
    /changeEditor\(\(current\) =>\s*selectStudioEditorScene\(current, scene\.id\),\s*\);/,
  );

  const resetCount = (
    editorSource.match(/setHistory\(EMPTY_STUDIO_EDITOR_HISTORY\)/g) ?? []
  ).length;
  assert.equal(resetCount, 2);

  const blockedMatch = /const historyBlocked =([\s\S]*?);/.exec(
    editorSource,
  );
  assert.ok(blockedMatch);
  const blockedSection = blockedMatch[1] ?? '';
  for (const token of [
    'isSaving',
    'saveInFlightRef.current',
    'recoveryRestorePending',
    'hasDraftFieldEdits',
    'durationDraft !== null',
    'hasInvalidJson',
    'saveConflict',
    'recoveryPrompt !== null',
    'reloadConfirmOpen',
  ]) {
    assert.ok(
      blockedSection.includes(token),
      `historyBlocked missing ${token}`,
    );
  }

  const navigateMatch = /const navigateHistory =[\s\S]*?\n  \};/.exec(
    editorSource,
  );
  assert.ok(navigateMatch);
  for (const token of [
    'cancelAutosaveTimer()',
    'cancelRecoveryTimer()',
    'pendingRecoveryRef.current = null',
    'applyStudioEditorDocumentContent(',
    'resetAutosaveAfterValidEdit()',
    'setReloadConfirmOpen(false)',
  ]) {
    assert.ok(
      navigateMatch[0].includes(token),
      `navigateHistory missing ${token}`,
    );
  }
  assert.equal(navigateMatch[0].includes('setJsonDrafts'), false);
  assert.equal(navigateMatch[0].includes('setJsonErrors'), false);
  assert.equal(navigateMatch[0].includes('setDurationDraft'), false);

  assert.match(editorSource, /fields\.push\('title'\)/);
  assert.match(editorSource, /fields\.push\('notes'\)/);
  assert.match(editorSource, /fields\.push\('durationInFrames'\)/);
  assert.match(editorSource, /fields\.push\(`prop:\$\{propertyName\}`\)/);
  assert.match(
    editorSource,
    /scene:\$\{selectedScene\.id\}:\$\{fields\.join\('\+'\)\}/,
  );
  assert.match(
    editorSource,
    /scene:\$\{selectedScene\.id\}:prop:\$\{propertyName\}/,
  );
  assert.match(
    editorSource,
    /scene:\$\{sceneId\}:prop:\$\{propertyName\}/,
  );
});

test('metadata prop validation blocks save/autosave and metadata edits integrate with history', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  const invalidProps = updateStudioEditorSceneProperty(
    clean,
    'scene-intro',
    'headline',
    'x'.repeat(91),
  );
  const propIssues = getStudioEditorValidationIssues(
    invalidProps.document,
  ).filter((issue) => issue.field === 'props');
  assert.deepEqual(
    propIssues.map((issue) => [
      issue.sceneId,
      issue.field,
      issue.propertyPath,
    ]),
    [['scene-intro', 'props', 'headline']],
  );
  assert.equal(canSaveStudioEditorDocument(invalidProps), false);
  assert.deepEqual(
    getStudioAutosaveEligibility({
      state: invalidProps,
      hasDraftFieldEdits: false,
      hasInvalidJson: false,
      hasInvalidDurationDraft: false,
      saveInFlight: false,
      conflict: false,
      autosavePaused: false,
      reloadConfirmationOpen: false,
      lastSavedContentFingerprint: getStudioDocumentSaveFingerprint(
        clean.document,
      ),
    }),
    {eligible: false, reason: 'validation-errors'},
  );

  const validEdit = updateStudioEditorSceneProperty(
    clean,
    'scene-intro',
    'headline',
    'Updated headline',
  );
  const cleanContent = studioDocumentContentFromDocument(clean.document);
  const editedContent = studioDocumentContentFromDocument(validEdit.document);
  const history = recordStudioHistoryEdit(EMPTY_STUDIO_EDITOR_HISTORY, {
    previousContent: cleanContent,
    nextContent: editedContent,
    mergeKey: 'scene:scene-intro:prop:headline',
    now: 1000,
  });
  const undone = undoStudioHistory(history, editedContent);
  assert.ok(undone);
  assert.deepEqual(undone.content, cleanContent);
  assert.deepEqual(getStudioEditorValidationIssues(undone.content), []);

  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(editorSource, /getStudioScenePropMetadata\(/);
  assert.match(editorSource, /MetadataValueEditor/);
  assert.match(editorSource, /metadataField=\{metadataField\}/);
  assert.match(editorSource, /validationErrors=\{propValidationIssues\}/);
  assert.match(editorSource, /forceJsonEditor=/);
  assert.match(editorSource, /Add \{formatScenePropertyLabel\(label\)\} item/);
  assert.match(editorSource, /Remove/);
  assert.match(editorSource, /editor-field__error/);
});

test('image asset selection uses local assets API and integrates with editor state, history, autosave, and recovery', async () => {
  const calls: Array<{readonly url: string; readonly init: RequestInit | undefined}> = [];
  const assetsResponse = {
    slug: 'editor-fixture',
    assets: [
      {
        path: 'projects/editor-fixture/new/hero.webp',
        relativePath: 'new/hero.webp',
        name: 'hero.webp',
      },
    ],
  };
  const base = createEditorDocument();
  const imageDocument: StudioDocument = {
    ...base,
    scenes: [
      ...base.scenes,
      {
        id: 'scene-image',
        component: 'image',
        title: 'Image scene',
        durationInFrames: 90,
        props: {
          src: 'projects/editor-fixture/old.png',
          alt: 'Old image',
          eyebrow: 'Eyebrow',
        },
      },
    ],
  };
  const loaded: StudioDocumentResponse = {
    document: imageDocument,
    revision: 3,
    hash: INITIAL_HASH,
  };
  const selectedPath = assetsResponse.assets[0]?.path ?? '';

  await withMockFetch(
    async (url, init) => {
      calls.push({url, init});
      return jsonResponse(assetsResponse);
    },
    async () => {
      const fetched = await fetchProjectAssets('editor-fixture');
      assert.deepEqual(fetched, assetsResponse);
      assert.equal(calls[0]?.url, '/api/projects/editor-fixture/assets');
      assert.equal(calls[0]?.init?.method, 'GET');
      assert.equal(
        (calls[0]?.init?.headers as Record<string, string> | undefined)
          ?.Accept,
        'application/json',
      );
      assert.equal(calls[0]?.init?.credentials, 'same-origin');
      assert.equal(calls[0]?.init?.cache, 'no-store');

      const safeAssets = getSafeStudioImageAssets('editor-fixture', fetched);
      assert.deepEqual(safeAssets, assetsResponse.assets);
      assert.equal(selectedPath, 'projects/editor-fixture/new/hero.webp');

      const initial = createStudioEditorState(loaded);
      const updated = updateStudioEditorSceneProperty(
        initial,
        'scene-image',
        'src',
        selectedPath,
      );
      assert.notEqual(updated.document, initial.document);
      assert.equal(
        initial.document.scenes[3]?.props.src,
        'projects/editor-fixture/old.png',
      );
      assert.equal(updated.document.scenes[3]?.props.src, selectedPath);
      assert.equal(updated.dirty, true);
      assert.deepEqual(getStudioEditorValidationIssues(updated.document), []);
      assert.equal(canSaveStudioEditorDocument(updated), true);

      const eligibility = getStudioAutosaveEligibility({
        state: updated,
        hasDraftFieldEdits: false,
        hasInvalidJson: false,
        hasInvalidDurationDraft: false,
        saveInFlight: false,
        conflict: false,
        autosavePaused: false,
        reloadConfirmationOpen: false,
        lastSavedContentFingerprint: getStudioDocumentSaveFingerprint(
          initial.document,
        ),
      });
      assert.equal(eligibility.eligible, true);
      if (eligibility.eligible) {
        assert.equal(eligibility.delayMs, STUDIO_AUTOSAVE_DEBOUNCE_MS);
        assert.equal(
          eligibility.contentFingerprint,
          getStudioDocumentSaveFingerprint(updated.document),
        );
      }

      const cleanContent = studioDocumentContentFromDocument(initial.document);
      const editedContent = studioDocumentContentFromDocument(updated.document);
      const history = recordStudioHistoryEdit(EMPTY_STUDIO_EDITOR_HISTORY, {
        previousContent: cleanContent,
        nextContent: editedContent,
        mergeKey: 'scene:scene-image:prop:src',
        now: 1000,
      });
      const undone = undoStudioHistory(history, editedContent);
      assert.ok(undone);
      assert.deepEqual(undone.content, cleanContent);
      assert.deepEqual(getStudioEditorValidationIssues(undone.content), []);
      const redone = redoStudioHistory(undone.history, undone.content);
      assert.ok(redone);
      assert.deepEqual(redone.content, editedContent);

      const recovery = createStudioRecoveryRecord(updated, {}, null, 2000);
      assert.equal(
        recovery.documentContent.scenes[3]?.props.src,
        selectedPath,
      );
    },
  );

  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(editorSource, /fetchProjectAssets\(slug\)/);
  assert.match(editorSource, /getSafeStudioImageAssets\(slug, response\)/);
  assert.match(editorSource, /isStudioImageSrcProperty\(/);
  assert.match(editorSource, /<ImageAssetPicker/);
  assert.match(
    editorSource,
    /onSelect=\{\(assetPath\) =>\s*updateProperty\(property\.name, assetPath\)/,
  );
  assert.match(editorSource, /setImageAssetReloadKey/);
  const pickerSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/ImageAssetPicker.tsx'),
    'utf8',
  );
  assert.match(pickerSource, /Choose local image/);
  assert.match(pickerSource, /Loading local images/);
  assert.match(pickerSource, /No local images found under/);
  assert.match(pickerSource, /Refresh asset list/);
  assert.match(pickerSource, /aria-pressed=\{selected\}/);
  assert.match(pickerSource, /`Select \$\{asset\.relativePath\}`/);
});

test('Studio visual editor panels, preview bridge, initialize, and publish are wired', async () => {
  const calls: Array<{readonly url: string; readonly init: RequestInit | undefined}> = [];
  await withMockFetch(
    async (url, init) => {
      calls.push({url, init});
      if (url.endsWith('/publish')) {
        return jsonResponse({
          slug: 'editor-fixture',
          planKind: 'script',
          durationInFrames: 300,
          updatedFiles: [
            'projects/editor-fixture/script.json',
            'projects/editor-fixture/project.json',
          ],
          backupPath: 'out/studio-backups/editor-fixture/backup',
          warnings: [],
        });
      }
      return jsonResponse({
        created: true,
        document: createLoadedResponse().document,
        revision: 3,
        hash: INITIAL_HASH,
      });
    },
    async () => {
      const initialized = await initializeStudioDocument('editor-fixture');
      assert.equal(initialized.created, true);
      assert.equal(
        calls[0]?.url,
        '/api/projects/editor-fixture/studio-document/initialize',
      );
      assert.equal(calls[0]?.init?.method, 'POST');
      const published = await publishStudioDocument('editor-fixture');
      assert.equal(published.planKind, 'script');
      assert.equal(calls[1]?.url, '/api/projects/editor-fixture/publish');
      assert.equal(calls[1]?.init?.method, 'POST');
    },
  );

  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  for (const pattern of [
    /ImageVisualControls/,
    /StudioTimelineEditor/,
    /StudioOverlayEditor/,
    /StudioAssetManager/,
    /StudioAudioEditor/,
    /initializeStudioDocument\(/,
    /publishStudioDocument\(/,
    /onPlayheadChange/,
    /Publish to project/,
    /Create Studio document from project/,
  ]) {
    assert.match(editorSource, pattern);
  }
  const previewSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/ProjectPreview.tsx'),
    'utf8',
  );
  assert.match(previewSource, /StudioComposition/);
  assert.match(previewSource, /resolveStudioPreview/);
  assert.match(previewSource, /Studio document preview/);
  assert.match(previewSource, /player\.seekTo\(frame\)/);

  const timelineSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioTimelineEditor.tsx'),
    'utf8',
  );
  for (const pattern of [
    /moveClip\(/,
    /trimClip\(/,
    /splitClip\(/,
    /removeClip\(/,
    /reorderClip\(/,
    /updateTrackState\(/,
    /drag/i,
    /Split at playhead/,
    /Delete clip/,
  ]) {
    assert.match(timelineSource, pattern);
  }
  const overlaySource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioOverlayEditor.tsx'),
    'utf8',
  );
  for (const pattern of [
    /handleAdd/,
    /handleUpdate/,
    /handleMove/,
    /handleRemove/,
    /Add text/,
    /Add shape/,
    /Add image/,
  ]) {
    assert.match(overlaySource, pattern);
  }
  const imageSceneSource = readFileSync(
    path.join(repoRoot, 'src/components/scenes/ImageScene.tsx'),
    'utf8',
  );
  for (const pattern of [
    /positionX/,
    /positionY/,
    /safeCropTop/,
    /safeCropLeft/,
    /safeScale/,
    /objectFit: safeFit/,
  ]) {
    assert.match(imageSceneSource, pattern);
  }
});

test('pending JSON and duration drafts mark the editor dirty and require reload confirmation', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  assert.deepEqual(getStudioEditorDraftFieldState(clean, {}, null), {
    hasJsonDrafts: false,
    hasDurationDraft: false,
    hasDraftFieldEdits: false,
    isDirty: false,
  });
  assert.equal(requiresStudioEditorReloadConfirmation(clean), false);

  const invalidJsonDrafts = {'scene-local:items': '{"broken":'};
  const jsonDraftState = getStudioEditorDraftFieldState(
    clean,
    invalidJsonDrafts,
    null,
  );
  assert.equal(jsonDraftState.hasJsonDrafts, true);
  assert.equal(jsonDraftState.hasDraftFieldEdits, true);
  assert.equal(jsonDraftState.isDirty, true);
  assert.equal(clean.dirty, false);
  assert.equal(
    requiresStudioEditorReloadConfirmation(
      clean,
      jsonDraftState.hasDraftFieldEdits,
    ),
    true,
  );

  const invalidDurationDraft = {
    sceneId: 'scene-intro',
    rawValue: '149',
  };
  const durationDraftState = getStudioEditorDraftFieldState(
    clean,
    {},
    invalidDurationDraft,
  );
  assert.equal(durationDraftState.hasDurationDraft, true);
  assert.equal(durationDraftState.hasDraftFieldEdits, true);
  assert.equal(durationDraftState.isDirty, true);
  assert.equal(
    requiresStudioEditorReloadConfirmation(
      clean,
      durationDraftState.hasDraftFieldEdits,
    ),
    true,
  );

  const clearedDurationDraft = getStudioEditorDraftFieldState(
    clean,
    {},
    {sceneId: 'scene-intro', rawValue: ''},
  );
  assert.equal(clearedDurationDraft.hasDurationDraft, true);
  assert.equal(clearedDurationDraft.isDirty, true);

  const matchingDurationDraft = getStudioEditorDraftFieldState(
    clean,
    {},
    {sceneId: 'scene-intro', rawValue: '150'},
  );
  assert.equal(matchingDurationDraft.hasDurationDraft, false);
  assert.equal(matchingDurationDraft.hasDraftFieldEdits, false);
  assert.equal(matchingDurationDraft.isDirty, false);
  assert.equal(
    requiresStudioEditorReloadConfirmation(
      clean,
      matchingDurationDraft.hasDraftFieldEdits,
    ),
    false,
  );
});

test('canceling reload preserves pending draft values and validation state', () => {
  const clean = createStudioEditorState(createLoadedResponse());
  const pendingJsonDrafts = {'scene-local:items': '["one",'};
  const pendingJsonErrors = {
    'scene-local:items': 'Enter valid JSON before this value can be applied.',
  };
  const pendingDurationDraft = {sceneId: 'scene-intro', rawValue: '149'};
  const jsonSnapshot = structuredClone(pendingJsonDrafts);
  const errorSnapshot = structuredClone(pendingJsonErrors);
  const durationSnapshot = structuredClone(pendingDurationDraft);

  const beforeCancel = getStudioEditorDraftFieldState(
    clean,
    pendingJsonDrafts,
    pendingDurationDraft,
  );
  assert.equal(beforeCancel.hasDraftFieldEdits, true);
  assert.equal(beforeCancel.isDirty, true);

  // Closing the reload confirmation only hides the prompt; pending drafts,
  // their validation errors, and their dirty contribution remain unchanged.
  const afterCancel = getStudioEditorDraftFieldState(
    clean,
    pendingJsonDrafts,
    pendingDurationDraft,
  );
  assert.deepEqual(afterCancel, beforeCancel);
  assert.deepEqual(pendingJsonDrafts, jsonSnapshot);
  assert.deepEqual(pendingJsonErrors, errorSnapshot);
  assert.deepEqual(pendingDurationDraft, durationSnapshot);

  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(
    editorSource,
    /const cancelReload = \(\): void => \{\s*setReloadConfirmOpen\(false\);\s*\};/,
  );
});

test('correcting pending fields clears their draft status accurately', () => {
  const clean = createStudioEditorState(createLoadedResponse());

  const invalidJsonDrafts = {'scene-local:items': '["one",'};
  assert.equal(
    getStudioEditorDraftFieldState(clean, invalidJsonDrafts, null)
      .isDirty,
    true,
  );
  const parsed = parseStudioJsonProperty('["one", "two", "three"]');
  assert.equal(parsed.ok, true);
  assert.equal(
    getStudioEditorDraftFieldState(clean, {}, null).isDirty,
    false,
  );
  if (parsed.ok) {
    const applied = updateStudioEditorSceneProperty(
      clean,
      'scene-local',
      'items',
      parsed.value,
    );
    assert.deepEqual(applied.document.scenes[2]?.props.items, [
      'one',
      'two',
      'three',
    ]);
    const appliedDraftState = getStudioEditorDraftFieldState(
      applied,
      {},
      null,
    );
    assert.equal(appliedDraftState.hasDraftFieldEdits, false);
    assert.equal(appliedDraftState.isDirty, true);
  }

  const invalidDurationDraft = {sceneId: 'scene-intro', rawValue: '149'};
  assert.equal(
    getStudioEditorDraftFieldState(clean, {}, invalidDurationDraft)
      .isDirty,
    true,
  );
  assert.equal(
    getStudioEditorDraftFieldState(clean, {}, null).isDirty,
    false,
  );
  const validDurationState = updateStudioEditorScene(
    clean,
    'scene-intro',
    {durationInFrames: 180},
  );
  const validDurationDraft = getStudioEditorDraftFieldState(
    validDurationState,
    {},
    {sceneId: 'scene-intro', rawValue: '180'},
  );
  assert.equal(validDurationDraft.hasDurationDraft, false);
  assert.equal(validDurationDraft.hasDraftFieldEdits, false);
  assert.equal(validDurationDraft.isDirty, true);
});

test('save state transitions report saving, saved, validation errors, and conflicts', () => {
  const response: StudioDocumentWriteResponse = {
    created: false,
    document: {
      ...createEditorDocument(),
      revision: 4,
    },
    revision: 4,
    hash: SAVED_HASH,
  };
  assert.deepEqual(createStudioEditorSavingState(), {
    status: 'saving',
    message: null,
    conflict: false,
  });
  assert.deepEqual(createStudioEditorSavedState(response), {
    status: 'saved',
    message: 'Saved revision 4.',
    conflict: false,
  });
  assert.deepEqual(createStudioEditorSavedState(response, true), {
    status: 'saved',
    message: 'Saved revision 4; newer local edits remain unsaved.',
    conflict: false,
  });
  assert.deepEqual(
    createStudioEditorSaveErrorState(
      new StudioApiError(409, 'HASH_CONFLICT', 'Hash conflict.'),
    ),
    {
      status: 'error',
      message:
        'This Studio document was changed elsewhere after it was loaded. Reload the latest version before saving again.',
      conflict: true,
    },
  );
  assert.deepEqual(
    createStudioEditorSaveErrorState(
      new StudioApiError(400, 'INVALID_SCENE_PROPS', 'Props are invalid.'),
    ),
    {
      status: 'error',
      message: 'Props are invalid.',
      conflict: false,
    },
  );
});

test('editor document content fixture remains compatible with the timeline contract', () => {
  const content: StudioDocumentContent =
    studioDocumentContentFromDocument(createEditorDocument());
  assert.equal(content.scenes.length, 3);
  assert.equal(content.clips.length, 2);
  assert.equal(content.schemaVersion, 1);
  assert.equal(content.kind, 'studio-document');
  assert.equal(Object.hasOwn(content, 'revision'), false);
  assert.deepEqual(content.scenes[0]?.props, {
    eyebrow: 'Eyebrow',
    headline: 'Headline',
    support: 'Support',
  });
  assert.deepEqual(content.scenes[1]?.props, {
    action: 'Act',
    eyebrow: 'Eyebrow',
    headline: 'Headline',
    support: 'Support',
  });
  assert.deepEqual(validateStudioDocumentContent(content), {
    ok: true,
    value: true,
  });
});