import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {loadStudioDocumentProjectContext} from '../studio/server/studio-document-validation';
import {validateStudioDocumentContentForProject} from '../studio/server/studio-document-validation';
import {createStudioDocumentContentFromProject} from '../studio/server/studio-publish';
import {readStudioDocument, writeStudioDocument} from '../studio/server/studio-store';
import {REUSABLE_SCENE_IDS} from '../src/registry/scenes';
import {
  ADDABLE_SCENE_DEFINITIONS,
  ADDABLE_SCENE_IDS,
  addSceneToStudioDocument,
  createUniqueStudioId,
  getAddableSceneDefinition,
} from '../studio/client/studio-add-scene';
import {
  applyStudioDocumentSaveResponse,
  addStudioEditorScene,
  buildStudioDocumentWriteRequest,
  canSaveStudioEditorDocument,
  createStudioEditorState,
  getStudioEditorValidationIssues,
  removeStudioEditorSceneProperty,
  studioDocumentContentFromDocument,
  type StudioEditorDocumentState,
} from '../studio/client/studio-editor';
import {
  getStudioDocumentSaveFingerprint,
  getStudioAutosaveEligibility,
} from '../studio/client/studio-autosave';
import {
  EMPTY_STUDIO_EDITOR_HISTORY,
  recordStudioHistoryEdit,
  redoStudioHistory,
  undoStudioHistory,
} from '../studio/client/studio-history';
import {
  createStudioRecoveryRecord,
  inspectStudioRecovery,
  isStudioRecoveryRecord,
  restoreStudioRecoveryIntoEditor,
} from '../studio/client/studio-recovery';
import type {StudioDocumentContent} from '../studio/shared/studio-document';
import {validateStudioDocumentContent} from '../studio/shared/studio-timeline';
import {
  getStudioScenePropMetadata,
  validateStudioScenePropsAgainstMetadata,
} from '../studio/client/studio-scene-props';
import type {
  StudioDocumentResponse,
  StudioDocumentWriteResponse,
} from '../studio/shared/api';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const SLUG = 'fixture-project';

const createBaseDocument = (): StudioDocumentContent => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: SLUG,
  durationInFrames: 360,
  scenes: [
    {
      id: 'scene-hook',
      component: 'hook',
      slot: 'hook',
      title: 'Hook',
      durationInFrames: 120,
      props: {
        eyebrow: 'Eyebrow',
        headline: 'Headline',
        support: 'Support',
      },
    },
    {
      id: 'scene-cta',
      component: 'cta',
      slot: 'cta',
      title: 'CTA',
      durationInFrames: 120,
      props: {
        eyebrow: 'Eyebrow',
        headline: 'Headline',
        support: 'Support',
        action: 'Act',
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
    {
      id: 'track-overlay',
      kind: 'overlay',
      name: 'Overlays',
      order: 1,
      locked: false,
      hidden: false,
      muted: false,
    },
    {
      id: 'track-audio',
      kind: 'audio',
      name: 'Audio',
      order: 2,
      locked: false,
      hidden: false,
      muted: false,
    },
  ],
  clips: [
    {
      id: 'clip-hook',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-hook',
      startFrame: 0,
      durationInFrames: 120,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-cta',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-cta',
      startFrame: 120,
      durationInFrames: 120,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-overlay',
      trackId: 'track-overlay',
      kind: 'overlay',
      refId: 'overlay-text',
      startFrame: 250,
      durationInFrames: 50,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-audio',
      trackId: 'track-audio',
      kind: 'audio',
      refId: 'audio-bed',
      startFrame: 280,
      durationInFrames: 60,
      sourceStartFrame: 0,
    },
  ],
  overlays: [
    {
      id: 'overlay-text',
      kind: 'text',
      durationInFrames: 50,
      position: {x: 0.1, y: 0.1, width: 0.4, height: 0.1},
      text: 'Overlay',
    },
  ],
  transitions: [],
  audio: [
    {
      id: 'audio-bed',
      src: `projects/${SLUG}/assets/bed.mp3`,
      durationInFrames: 60,
      title: 'Bed',
    },
  ],
});

const createBaseDocumentWithRevision = () => ({
  ...createBaseDocument(),
  revision: 4,
});

test('addable scene IDs match all reusable scene registry entries', () => {
  assert.deepEqual([...ADDABLE_SCENE_IDS], [...REUSABLE_SCENE_IDS]);
  assert.deepEqual(
    ADDABLE_SCENE_DEFINITIONS.map((definition) => definition.id),
    [...REUSABLE_SCENE_IDS],
  );
  for (const definition of ADDABLE_SCENE_DEFINITIONS) {
    assert.equal(getAddableSceneDefinition(definition.id), definition);
    assert.ok(definition.label.length > 0);
    assert.ok(definition.description.length > 0);
    assert.equal(Number.isInteger(definition.durationInFrames), true);
    assert.ok(definition.durationInFrames >= 1);
  }
  assert.equal(getAddableSceneDefinition('not-a-scene'), null);
  assert.equal(getAddableSceneDefinition(null), null);
});

test('every reusable scene type gets valid defaults, unique IDs, timeline insertion, and preserved data', () => {
  const base = createBaseDocument();
  assert.equal(validateStudioDocumentContent(base).ok, true);
  const baseSnapshot = structuredClone(base);

  for (const definition of ADDABLE_SCENE_DEFINITIONS) {
    const result = addSceneToStudioDocument(
      base,
      definition.id === 'image'
        ? {
            sceneType: definition.id,
            imageSrc: `projects/${SLUG}/assets/hero.png`,
          }
        : definition.id,
    );
    assert.equal(result.ok, true, definition.id);
    if (!result.ok) {
      continue;
    }
    assert.equal(result.scene.component, definition.id);
    assert.equal(result.scene.slot, definition.slot);
    assert.equal(result.scene.title, definition.defaultTitle);
    assert.equal(result.scene.durationInFrames, definition.durationInFrames);
    assert.equal(result.scene.sourceSceneId, undefined);
    assert.match(result.scene.id, /^[A-Za-z][A-Za-z0-9_-]*$/);
    assert.match(result.clip.id, /^[A-Za-z][A-Za-z0-9_-]*$/);
    assert.notEqual(result.scene.id, 'scene-hook');
    assert.notEqual(result.scene.id, 'scene-cta');
    assert.equal(
      result.document.scenes.filter((scene) => scene.id === result.scene.id)
        .length,
      1,
    );
    assert.equal(
      new Set(result.document.scenes.map((scene) => scene.id)).size,
      result.document.scenes.length,
    );
    assert.equal(
      new Set(result.document.clips.map((clip) => clip.id)).size,
      result.document.clips.length,
    );
    assert.equal(result.clip.trackId, 'track-video');
    assert.equal(result.clip.kind, 'scene');
    assert.equal(result.clip.refId, result.scene.id);
    assert.equal(result.clip.startFrame, 240);
    assert.equal(result.clip.durationInFrames, definition.durationInFrames);
    assert.equal(result.clip.sourceStartFrame, 0);
    assert.equal(
      result.documentDurationInFrames,
      Math.max(base.durationInFrames, 240 + definition.durationInFrames),
    );
    assert.equal(result.document.durationInFrames, result.documentDurationInFrames);

    // Existing scenes, tracks, overlays, audio, and clips are preserved.
    assert.deepEqual(result.document.scenes.slice(0, base.scenes.length), base.scenes);
    assert.deepEqual(result.document.tracks, base.tracks);
    assert.deepEqual(result.document.clips.slice(0, base.clips.length), base.clips);
    assert.deepEqual(result.document.overlays, base.overlays);
    assert.deepEqual(result.document.audio, base.audio);
    assert.deepEqual(result.document.transitions, base.transitions);
    assert.deepEqual(base, baseSnapshot);

    // New props validate against both metadata and the shared timeline model.
    const metadata = getStudioScenePropMetadata(definition.id);
    assert.ok(metadata, definition.id);
    if (metadata !== null) {
      const metadataIssues = validateStudioScenePropsAgainstMetadata(
        metadata,
        result.scene.props,
        SLUG,
      );
      assert.deepEqual(metadataIssues, [], definition.id);
    }
    const contentResult = validateStudioDocumentContent(result.document);
    assert.equal(contentResult.ok, true, definition.id);
    if (definition.id === 'image') {
      assert.equal(
        result.scene.props.src,
        `projects/${SLUG}/assets/hero.png`,
      );
    }
  }

  // Adding the same scene type twice generates unique IDs and extends the timeline.
  const first = addSceneToStudioDocument(base, 'hook');
  assert.equal(first.ok, true);
  if (first.ok) {
    const second = addSceneToStudioDocument(first.document, 'hook');
    assert.equal(second.ok, true);
    if (second.ok) {
      assert.notEqual(second.scene.id, first.scene.id);
      assert.notEqual(second.clip.id, first.clip.id);
      assert.equal(second.clip.startFrame, first.clip.startFrame + first.clip.durationInFrames);
      assert.equal(
        second.document.durationInFrames,
        Math.max(360, second.clip.startFrame + second.clip.durationInFrames),
      );
    }
  }

  assert.equal(createUniqueStudioId('scene_hook', new Set(['scene_hook', 'scene_hook_2'])), 'scene_hook_3');
  assert.equal(createUniqueStudioId('9invalid', new Set(['9invalid'])), 'id_9invalid');
});

test('image scene defaults reuse project-local image paths and reject unsafe image inputs', () => {
  const base = createBaseDocument();
  const withoutImage = {
    ...base,
    scenes: base.scenes,
  };
  const withoutImageSnapshot = structuredClone(withoutImage);
  const standard = addSceneToStudioDocument(withoutImage, 'image');
  assert.equal(standard.ok, false);
  if (!standard.ok) {
    assert.equal(standard.code, 'IMAGE_ASSET_REQUIRED');
    assert.match(standard.message, /Import or select an image/i);
  }
  assert.deepEqual(withoutImage, withoutImageSnapshot);
  assert.equal(
    JSON.stringify(withoutImage).includes('placeholder.png'),
    false,
  );

  const withExistingImage: StudioDocumentContent = {
    ...base,
    scenes: [
      ...base.scenes,
      {
        id: 'existing-image',
        component: 'image',
        slot: 'proof',
        title: 'Existing image',
        durationInFrames: 30,
        props: {
          src: `projects/${SLUG}/assets/hero.png`,
          alt: 'Existing image',
        },
      },
    ],
  };
  const reused = addSceneToStudioDocument(withExistingImage, 'image');
  assert.equal(reused.ok, true);
  if (reused.ok) {
    assert.equal(
      reused.scene.props.src,
      `projects/${SLUG}/assets/hero.png`,
    );
  }

  const selected = addSceneToStudioDocument(base, {
    sceneType: 'image',
    imageSrc: `projects/${SLUG}/nested/picked.webp`,
  });
  assert.equal(selected.ok, true);
  if (selected.ok) {
    assert.equal(
      selected.scene.props.src,
      `projects/${SLUG}/nested/picked.webp`,
    );
  }

  for (const invalidSrc of [
    'https://example.com/image.png',
    '/tmp/image.png',
    'C:\\images\\image.png',
    `projects/${SLUG}/../secret.png`,
    'projects/other-project/image.png',
    'projects/fixture-project/image.svg',
  ]) {
    const result = addSceneToStudioDocument(base, {
      sceneType: 'image',
      imageSrc: invalidSrc,
    });
    assert.equal(result.ok, false, invalidSrc);
    if (!result.ok) {
      assert.equal(result.code, 'INVALID_SCENE_DATA');
    }
  }
});

test('add scene rejects invalid types, data, and limits safely without mutating the document', () => {
  const base = createBaseDocument();
  const snapshot = structuredClone(base);
  const invalidInputs: Array<{readonly input: unknown; readonly code: string}> = [
    {input: 'missing-scene', code: 'INVALID_SCENE_TYPE'},
    {input: null, code: 'INVALID_SCENE_INPUT'},
    {input: 42, code: 'INVALID_SCENE_INPUT'},
    {input: {}, code: 'INVALID_SCENE_TYPE'},
    {input: {sceneType: 'hook', unexpected: true}, code: 'INVALID_SCENE_INPUT'},
    {input: {sceneType: 'hook', title: '   '}, code: 'INVALID_SCENE_DATA'},
    {input: {sceneType: 'hook', title: 'x'.repeat(101)}, code: 'INVALID_SCENE_DATA'},
    {input: {sceneType: 'hook', title: 12}, code: 'INVALID_SCENE_DATA'},
    {input: {sceneType: 'hook', durationInFrames: 0}, code: 'INVALID_SCENE_DATA'},
    {input: {sceneType: 'hook', durationInFrames: 1.5}, code: 'INVALID_SCENE_DATA'},
    {input: {sceneType: 'hook', durationInFrames: '10'}, code: 'INVALID_SCENE_DATA'},
    {input: {sceneType: 'hook', imageSrc: 123}, code: 'INVALID_SCENE_DATA'},
    {input: {sceneType: 'hook', imageSrc: `projects/${SLUG}/assets/hero.png`}, code: 'INVALID_SCENE_DATA'},
  ];
  for (const {input, code} of invalidInputs) {
    const result = addSceneToStudioDocument(base, input);
    assert.equal(result.ok, false, JSON.stringify(input));
    if (!result.ok) {
      assert.equal(result.code, code, JSON.stringify(input));
      assert.ok(result.message.length > 0);
    }
  }
  assert.deepEqual(base, snapshot);

  const frameLimit = addSceneToStudioDocument(base, {
    sceneType: 'hook',
    durationInFrames: 2147483647,
  });
  assert.equal(frameLimit.ok, false);
  if (!frameLimit.ok) {
    assert.equal(frameLimit.code, 'TIMELINE_FRAME_LIMIT');
  }

  // Locked video tracks are preserved; a new unlocked video track is created instead.
  const lockedDocument: StudioDocumentContent = {
    ...base,
    tracks: base.tracks.map((track) =>
      track.id === 'track-video' ? {...track, locked: true} : track,
    ),
  };
  const addedToLocked = addSceneToStudioDocument(lockedDocument, 'quote');
  assert.equal(addedToLocked.ok, true);
  if (addedToLocked.ok) {
    assert.notEqual(addedToLocked.trackId, 'track-video');
    assert.equal(
      addedToLocked.document.tracks.some(
        (track) => track.id === 'track-video' && track.locked === true,
      ),
      true,
    );
    const newTrack = addedToLocked.document.tracks.find(
      (track) => track.id === addedToLocked.trackId,
    );
    assert.equal(newTrack?.kind, 'video');
    assert.equal(newTrack?.locked, false);
    assert.equal(addedToLocked.clip.startFrame, 0);
    assert.equal(validateStudioDocumentContent(addedToLocked.document).ok, true);
  }
});

test('addStudioEditorScene selects the new scene and integrates with CAS, autosave, recovery, Undo, and Redo', () => {
  const base = createBaseDocumentWithRevision();
  const savedResponse: StudioDocumentResponse = {
    document: base,
    revision: 4,
    hash: 'a'.repeat(64),
  };
  const initial = createStudioEditorState(savedResponse);
  const previousContent = studioDocumentContentFromDocument(initial.document);
  assert.deepEqual(getStudioEditorValidationIssues(base), []);

  const added = addStudioEditorScene(initial, 'statistics');
  assert.equal(added.ok, true);
  if (!added.ok) {
    return;
  }
  assert.equal(added.state.selectedSceneId, added.sceneId);
  assert.equal(added.state.document.revision, 4);
  assert.equal(added.state.savedRevision, 4);
  assert.equal(added.state.savedHash, 'a'.repeat(64));
  assert.equal(added.state.dirty, true);
  assert.equal(initial.selectedSceneId, 'scene-hook');
  assert.equal(initial.dirty, false);
  assert.equal(
    initial.document.scenes.some((scene) => scene.id === added.sceneId),
    false,
  );
  assert.deepEqual(getStudioEditorValidationIssues(added.state.document), []);
  assert.equal(canSaveStudioEditorDocument(added.state), true);

  const request = buildStudioDocumentWriteRequest(added.state);
  assert.equal(request.expectedRevision, 4);
  assert.equal(request.expectedHash, 'a'.repeat(64));
  assert.equal(
    request.content.scenes.some((scene) => scene.id === added.sceneId),
    true,
  );

  const saveResponse: StudioDocumentWriteResponse = {
    created: false,
    document: {...added.state.document, revision: 5},
    revision: 5,
    hash: 'b'.repeat(64),
  };
  const saved = applyStudioDocumentSaveResponse(added.state, saveResponse);
  assert.equal(saved.dirty, false);
  assert.equal(saved.savedRevision, 5);
  assert.equal(saved.selectedSceneId, added.sceneId);

  // Invalid add through editor keeps state untouched.
  const invalid = addStudioEditorScene(initial, 'not-a-real-scene');
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.equal(invalid.code, 'INVALID_SCENE_TYPE');
  }
  assert.equal(initial.document.scenes.length, 2);

  // Undo/Redo integration through document content snapshots.
  const nextContent = studioDocumentContentFromDocument(added.state.document);
  const history = recordStudioHistoryEdit(EMPTY_STUDIO_EDITOR_HISTORY, {
    previousContent,
    nextContent,
    mergeKey: null,
    now: 1000,
  });
  const undone = undoStudioHistory(history, nextContent);
  assert.ok(undone);
  assert.equal(
    undone.content.scenes.some((scene) => scene.id === added.sceneId),
    false,
  );
  assert.equal(undone.content.scenes.length, 2);
  const redone = redoStudioHistory(undone.history, undone.content);
  assert.ok(redone);
  assert.equal(
    redone.content.scenes.some((scene) => scene.id === added.sceneId),
    true,
  );
  assert.equal(redone.content.scenes.length, 3);

  // Autosave eligibility for the added scene.
  const eligibility = getStudioAutosaveEligibility({
    state: added.state,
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
    assert.equal(
      eligibility.contentFingerprint,
      getStudioDocumentSaveFingerprint(added.state.document),
    );
  }

  // Recovery snapshot and restore preserve the added scene and selection.
  const record = createStudioRecoveryRecord(added.state, {}, null, 1234);
  assert.equal(isStudioRecoveryRecord(record, SLUG), true);
  assert.equal(record.selectedSceneId, added.sceneId);
  assert.equal(
    record.documentContent.scenes.some((scene) => scene.id === added.sceneId),
    true,
  );
  const inspection = inspectStudioRecovery(record, savedResponse);
  assert.equal(inspection.status, 'available');
  const restored = restoreStudioRecoveryIntoEditor(record, savedResponse);
  assert.equal(restored.state.selectedSceneId, added.sceneId);
  assert.equal(
    restored.state.document.scenes.some((scene) => scene.id === added.sceneId),
    true,
  );
  assert.equal(restored.state.dirty, true);
});

test('all addable scene defaults pass full server project context validation and Studio persistence', async (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'ai-video-studio-add-scene-'));
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  cpSync(
    path.join(repoRoot, 'projects', 'how-ai-works'),
    path.join(tempRoot, 'projects', 'how-ai-works'),
    {recursive: true},
  );
  mkdirSync(
    path.join(tempRoot, 'public', 'projects', 'how-ai-works', 'assets'),
    {recursive: true},
  );
  writeFileSync(
    path.join(tempRoot, 'public', 'projects', 'how-ai-works', 'assets', 'hero.png'),
    Buffer.from('fixture-image'),
  );
  const contextResult = await loadStudioDocumentProjectContext(
    tempRoot,
    'how-ai-works',
  );
  assert.equal(contextResult.valid, true);
  if (!contextResult.valid) {
    return;
  }
  let document: StudioDocumentContent =
    createStudioDocumentContentFromProject(contextResult.context);
  assert.equal(validateStudioDocumentContentForProject(document, contextResult.context).valid, true);
  for (const sceneType of ADDABLE_SCENE_IDS) {
    const result = addSceneToStudioDocument(
      document,
      sceneType === 'image'
        ? {
            sceneType,
            imageSrc: 'projects/how-ai-works/assets/hero.png',
          }
        : sceneType,
    );
    assert.equal(result.ok, true, sceneType);
    if (!result.ok) {
      continue;
    }
    const validation = validateStudioDocumentContentForProject(
      result.document,
      contextResult.context,
    );
    assert.equal(
      validation.valid,
      true,
      `${sceneType}: ${validation.valid ? '' : validation.errors.map((error) => error.message).join('; ')}`,
    );
    document = result.document;
  }
  assert.equal(document.scenes.length, 15);
  assert.equal(
    document.scenes[document.scenes.length - 1]?.component,
    'cta',
  );

  const writeResult = await writeStudioDocument({
    rootDir: tempRoot,
    slug: 'how-ai-works',
    content: document,
    expectedRevision: null,
  });
  assert.equal(writeResult.ok, true, writeResult.ok ? '' : JSON.stringify(writeResult.errors));
  if (!writeResult.ok) {
    return;
  }
  assert.equal(writeResult.created, true);
  assert.equal(writeResult.document.revision, 1);
  assert.equal(writeResult.document.scenes.length, 15);
  const readResult = await readStudioDocument(tempRoot, 'how-ai-works');
  assert.equal(readResult.ok, true);
  if (readResult.ok) {
    assert.equal(readResult.snapshot.exists, true);
    assert.equal(readResult.snapshot.document?.scenes.length, 15);
  }
  const removed = removeStudioEditorSceneProperty(
    createStudioEditorState({
      document: writeResult.document,
      revision: 1,
      hash: writeResult.snapshot.hash ?? 'a'.repeat(64),
    }),
    'hook',
    'backgroundColor',
  );
  assert.equal(removed.dirty, false);
});

test('Studio editor wires the Add Scene button, dialog, and helper integration', () => {
  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  const dialogSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/AddSceneDialog.tsx'),
    'utf8',
  );
  assert.match(editorSource, />\s*Add Scene\s*</);
  assert.match(editorSource, /AddSceneDialog/);
  assert.match(editorSource, /addStudioEditorScene\(/);
  assert.match(editorSource, /setAddSceneOpen\(true\)/);
  assert.match(editorSource, /handleAddScene/);
  assert.match(editorSource, /onPlayheadChange\?\.\(result\.startFrame\)/);
  assert.match(editorSource, /insertionMode: insertAtPlayhead \? 'playhead' : 'append'/);
  assert.match(editorSource, /imageAssets=\{imageAssets\}/);
  assert.match(editorSource, /setImageAssetReloadKey/);
  assert.match(dialogSource, /ADDABLE_SCENE_DEFINITIONS/);
  assert.match(dialogSource, /aria-label={`Add \$\{definition\.label\} scene`}/);
  assert.match(dialogSource, /role="dialog"/);
  assert.match(dialogSource, /aria-modal="true"/);
  assert.match(dialogSource, /aria-labelledby=\{titleId\}/);
  assert.match(dialogSource, /aria-describedby=\{descriptionId\}/);
  assert.match(dialogSource, /opener\.focus\(\)/);
  assert.match(dialogSource, /window\.addEventListener\('keydown'/);
  assert.match(dialogSource, /event\.key (?:===|!==) 'Tab'/);
  assert.match(dialogSource, /ArrowRight/);
  assert.match(dialogSource, /No local image assets found/);
  assert.match(dialogSource, /insertAtPlayhead/);
});

test('image scene missing-asset state leaves editor state untouched and does not dirty autosave', () => {
  const initial = createStudioEditorState({
    document: createBaseDocumentWithRevision(),
    revision: 4,
    hash: 'a'.repeat(64),
  });
  const result = addStudioEditorScene(initial, 'image');
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'IMAGE_ASSET_REQUIRED');
    assert.match(result.message, /Import or select an image/i);
  }
  assert.equal(initial.dirty, false);
  assert.equal(initial.document.scenes.length, 2);
  assert.equal(
    JSON.stringify(initial.document).includes('placeholder.png'),
    false,
  );
  const eligibility = getStudioAutosaveEligibility({
    state: initial,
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
  assert.equal(eligibility.eligible, false);
});

test('add scene supports playhead insertion with ripple shifting and respects locked tracks', () => {
  const base = createBaseDocument();
  const baseSnapshot = structuredClone(base);
  assert.equal(validateStudioDocumentContent(base).ok, true);

  const inserted = addSceneToStudioDocument(base, {
    sceneType: 'quote',
    insertionMode: 'playhead',
    playheadFrame: 120,
  });
  assert.equal(inserted.ok, true);
  if (!inserted.ok) {
    return;
  }
  assert.equal(inserted.clip.startFrame, 120);
  assert.equal(inserted.clip.durationInFrames, 150);
  assert.equal(inserted.document.scenes.length, 3);
  assert.equal(inserted.document.scenes[1]?.id, inserted.sceneId);
  assert.deepEqual(base, baseSnapshot);
  const clipById = new Map(
    inserted.document.clips.map((clip) => [clip.id, clip]),
  );
  assert.equal(clipById.get('clip-hook')?.startFrame, 0);
  assert.equal(clipById.get('clip-cta')?.startFrame, 270);
  assert.equal(clipById.get('clip-overlay')?.startFrame, 400);
  assert.equal(clipById.get('clip-audio')?.startFrame, 430);
  assert.equal(inserted.document.durationInFrames, 490);
  assert.equal(inserted.startFrame, 120);
  assert.equal(validateStudioDocumentContent(inserted.document).ok, true);
  const newClip = inserted.document.clips.find(
    (clip) => clip.id === inserted.clipId,
  );
  assert.equal(newClip?.startFrame, 120);
  assert.equal(newClip?.trackId, 'track-video');

  // Inserting inside an existing clip is rejected without mutation.
  const insideClip = addSceneToStudioDocument(base, {
    sceneType: 'quote',
    insertionMode: 'playhead',
    playheadFrame: 60,
  });
  assert.equal(insideClip.ok, false);
  if (!insideClip.ok) {
    assert.equal(insideClip.code, 'INSERTION_CONFLICT');
  }
  assert.deepEqual(base, baseSnapshot);

  // Locked tracks are never shifted; safe conflict error is returned.
  const lockedOverlay: StudioDocumentContent = {
    ...base,
    tracks: base.tracks.map((track) =>
      track.id === 'track-overlay' ? {...track, locked: true} : track,
    ),
  };
  const lockedSnapshot = structuredClone(lockedOverlay);
  const blocked = addSceneToStudioDocument(lockedOverlay, {
    sceneType: 'quote',
    insertionMode: 'playhead',
    playheadFrame: 120,
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.code, 'INSERTION_CONFLICT');
    assert.match(blocked.message, /locked track/i);
  }
  assert.deepEqual(lockedOverlay, lockedSnapshot);

  // Insertion at or after the end of the target track does not shift clips.
  const atEnd = addSceneToStudioDocument(base, {
    sceneType: 'quote',
    insertionMode: 'playhead',
    playheadFrame: 240,
  });
  assert.equal(atEnd.ok, true);
  if (atEnd.ok) {
    assert.equal(atEnd.startFrame, 240);
    const endClipById = new Map(
      atEnd.document.clips.map((clip) => [clip.id, clip]),
    );
    assert.equal(endClipById.get('clip-cta')?.startFrame, 120);
    assert.equal(endClipById.get('clip-overlay')?.startFrame, 250);
    assert.equal(endClipById.get('clip-audio')?.startFrame, 280);
    assert.equal(validateStudioDocumentContent(atEnd.document).ok, true);
  }

  // Invalid insertion payloads are rejected.
  for (const invalid of [
    {sceneType: 'quote', insertionMode: 'playhead'},
    {sceneType: 'quote', insertionMode: 'overwrite'},
    {sceneType: 'quote', insertionMode: 'playhead', playheadFrame: -1},
    {sceneType: 'quote', insertionMode: 'playhead', playheadFrame: 1.5},
  ]) {
    const rejected = addSceneToStudioDocument(base, invalid);
    assert.equal(rejected.ok, false, JSON.stringify(invalid));
    if (!rejected.ok) {
      assert.equal(rejected.code, 'INVALID_SCENE_DATA');
    }
  }
});
