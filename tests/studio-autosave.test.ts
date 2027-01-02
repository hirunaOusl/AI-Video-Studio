import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {StudioDocument} from '../studio/shared/studio-document';
import {
  createStudioEditorState,
  updateStudioEditorScene,
  type StudioEditorDocumentState,
} from '../studio/client/studio-editor';
import {
  getStudioAutosaveEligibility,
  getStudioAutosaveStatus,
  getStudioDocumentSaveFingerprint,
  STUDIO_AUTOSAVE_DEBOUNCE_MS,
  STUDIO_RECOVERY_DEBOUNCE_MS,
  type StudioAutosaveEligibilityInput,
} from '../studio/client/studio-autosave';

const INITIAL_HASH = 'a'.repeat(64);

const createDocument = (slug = 'editor-fixture'): StudioDocument => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: slug,
  revision: 3,
  durationInFrames: 150,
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

const createCleanState = (): StudioEditorDocumentState => {
  return createStudioEditorState({
    document: createDocument(),
    revision: 3,
    hash: INITIAL_HASH,
  });
};

const createInput = (
  state: StudioEditorDocumentState | null,
  overrides: Partial<StudioAutosaveEligibilityInput> = {},
): StudioAutosaveEligibilityInput => {
  return {
    state,
    hasDraftFieldEdits: false,
    hasInvalidJson: false,
    hasInvalidDurationDraft: false,
    saveInFlight: false,
    conflict: false,
    autosavePaused: false,
    reloadConfirmationOpen: false,
    lastSavedContentFingerprint: getStudioDocumentSaveFingerprint(
      createDocument(),
    ),
    ...overrides,
  };
};

test('autosave and recovery debounce constants and content fingerprint are stable', () => {
  assert.equal(STUDIO_AUTOSAVE_DEBOUNCE_MS, 1500);
  assert.equal(STUDIO_RECOVERY_DEBOUNCE_MS, 500);

  const document = createDocument();
  const sameContentNewRevision: StudioDocument = {...document, revision: 9};
  assert.equal(
    getStudioDocumentSaveFingerprint(document),
    getStudioDocumentSaveFingerprint(sameContentNewRevision),
  );

  const changedTitle: StudioDocument = {
    ...document,
    scenes: [
      {
        ...(document.scenes[0] as StudioDocument['scenes'][number]),
        title: 'Changed title',
      },
    ],
  };
  assert.notEqual(
    getStudioDocumentSaveFingerprint(document),
    getStudioDocumentSaveFingerprint(changedTitle),
  );
});

test('autosave eligibility schedules only valid dirty changes and skips no-op writes', () => {
  const clean = createCleanState();
  const dirty = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Edited intro',
  });
  const savedFingerprint = getStudioDocumentSaveFingerprint(clean.document);

  assert.deepEqual(getStudioAutosaveEligibility(createInput(null)), {
    eligible: false,
    reason: 'not-ready',
  });
  assert.deepEqual(getStudioAutosaveEligibility(createInput(clean)), {
    eligible: false,
    reason: 'clean',
  });

  const eligible = getStudioAutosaveEligibility(
    createInput(dirty, {lastSavedContentFingerprint: savedFingerprint}),
  );
  assert.deepEqual(eligible, {
    eligible: true,
    delayMs: STUDIO_AUTOSAVE_DEBOUNCE_MS,
    contentFingerprint: getStudioDocumentSaveFingerprint(dirty.document),
  });

  assert.deepEqual(
    getStudioAutosaveEligibility(
      createInput(dirty, {lastSavedContentFingerprint: null}),
    ),
    {
      eligible: true,
      delayMs: STUDIO_AUTOSAVE_DEBOUNCE_MS,
      contentFingerprint: getStudioDocumentSaveFingerprint(dirty.document),
    },
  );

  const dirtyNoOp: StudioEditorDocumentState = {...clean, dirty: true};
  assert.deepEqual(
    getStudioAutosaveEligibility(
      createInput(dirtyNoOp, {
        lastSavedContentFingerprint: savedFingerprint,
      }),
    ),
    {eligible: false, reason: 'no-op'},
  );
});

test('autosave eligibility blocks invalid drafts, validation errors, conflicts, and in-flight saves', () => {
  const dirty = updateStudioEditorScene(createCleanState(), 'scene-intro', {
    title: 'Edited intro',
  });

  assert.deepEqual(
    getStudioAutosaveEligibility(createInput(dirty, {hasInvalidJson: true})),
    {eligible: false, reason: 'pending-field-drafts'},
  );
  assert.deepEqual(
    getStudioAutosaveEligibility(
      createInput(dirty, {hasInvalidDurationDraft: true}),
    ),
    {eligible: false, reason: 'pending-field-drafts'},
  );
  assert.deepEqual(
    getStudioAutosaveEligibility(
      createInput(dirty, {hasDraftFieldEdits: true}),
    ),
    {eligible: false, reason: 'pending-field-drafts'},
  );

  const invalidValidationState = updateStudioEditorScene(
    createCleanState(),
    'scene-intro',
    {title: '   '},
  );
  assert.deepEqual(
    getStudioAutosaveEligibility(createInput(invalidValidationState)),
    {eligible: false, reason: 'validation-errors'},
  );

  assert.deepEqual(
    getStudioAutosaveEligibility(createInput(dirty, {conflict: true})),
    {eligible: false, reason: 'conflict'},
  );
  assert.deepEqual(
    getStudioAutosaveEligibility(createInput(dirty, {saveInFlight: true})),
    {eligible: false, reason: 'save-in-flight'},
  );
  assert.deepEqual(
    getStudioAutosaveEligibility(
      createInput(dirty, {autosavePaused: true}),
    ),
    {eligible: false, reason: 'autosave-paused'},
  );
  assert.deepEqual(
    getStudioAutosaveEligibility(
      createInput(dirty, {reloadConfirmationOpen: true}),
    ),
    {eligible: false, reason: 'reload-confirmation'},
  );
  assert.deepEqual(
    getStudioAutosaveEligibility(
      createInput(dirty, {
        conflict: true,
        saveInFlight: true,
        hasInvalidJson: true,
      }),
    ),
    {eligible: false, reason: 'conflict'},
  );
});

test('autosave status helper maps eligibility and save state to clear phases', () => {
  const clean = createCleanState();
  const dirty = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Edited intro',
  });
  const eligible = getStudioAutosaveEligibility(createInput(dirty));
  assert.equal(eligible.eligible, true);

  assert.deepEqual(
    getStudioAutosaveStatus(eligible, {status: 'idle', conflict: false}),
    {phase: 'scheduled', label: 'Autosave scheduled'},
  );
  assert.deepEqual(
    getStudioAutosaveStatus(
      getStudioAutosaveEligibility(createInput(clean)),
      {status: 'saved', conflict: false},
    ),
    {phase: 'saved', label: 'Saved'},
  );
  assert.deepEqual(
    getStudioAutosaveStatus(eligible, {status: 'saving', conflict: false}),
    {phase: 'saving', label: 'Saving…'},
  );
  assert.deepEqual(
    getStudioAutosaveStatus(eligible, {status: 'error', conflict: true}),
    {phase: 'conflict', label: 'Conflict'},
  );
  assert.deepEqual(
    getStudioAutosaveStatus(eligible, {status: 'error', conflict: false}),
    {phase: 'paused', label: 'Autosave paused'},
  );
  assert.deepEqual(
    getStudioAutosaveStatus(
      getStudioAutosaveEligibility(
        createInput(dirty, {hasInvalidJson: true}),
      ),
      {status: 'idle', conflict: false},
    ),
    {phase: 'blocked', label: 'Unsaved changes'},
  );
  assert.deepEqual(
    getStudioAutosaveStatus(
      getStudioAutosaveEligibility(
        createInput(dirty, {reloadConfirmationOpen: true}),
      ),
      {status: 'idle', conflict: false},
    ),
    {phase: 'blocked', label: 'Reload confirmation open'},
  );
  assert.deepEqual(
    getStudioAutosaveStatus(
      getStudioAutosaveEligibility(createInput(null)),
      {status: 'idle', conflict: false},
    ),
    {phase: 'idle', label: 'Idle'},
  );
});
