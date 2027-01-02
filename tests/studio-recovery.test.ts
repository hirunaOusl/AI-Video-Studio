import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {
  StudioDocumentResponse,
  StudioDocumentWriteResponse,
} from '../studio/shared/api';
import type {StudioDocument} from '../studio/shared/studio-document';
import {
  applyStudioDocumentSaveResponseWithDrafts,
  createStudioEditorSaveSnapshot,
  createStudioEditorState,
  updateStudioEditorScene,
} from '../studio/client/studio-editor';
import {
  canClearStudioRecoveryAfterSave,
  convertStudioRecoveryPromptToConflict,
  createStudioRecoveryAdapter,
  createStudioRecoveryRecord,
  getStudioRecoveryRecordFingerprint,
  getStudioRecoveryStorageKey,
  inspectStudioRecovery,
  isStudioRecoveryRecord,
  restoreStudioRecoveryIntoEditor,
  revalidateStudioRecoveryForRestore,
  STUDIO_RECOVERY_STORAGE_KEY_PREFIX,
  type StudioRecoveryRecord,
  type StudioRecoveryStorage,
} from '../studio/client/studio-recovery';

const INITIAL_HASH = 'a'.repeat(64);
const OTHER_HASH = 'b'.repeat(64);

const createDocument = (slug = 'recovery-fixture'): StudioDocument => ({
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
        details: {metric: 1},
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

const createServerResponse = (
  slug = 'recovery-fixture',
): StudioDocumentResponse => ({
  document: createDocument(slug),
  revision: 3,
  hash: INITIAL_HASH,
});

const createDirtyRecord = (): StudioRecoveryRecord => {
  const clean = createStudioEditorState(createServerResponse());
  const dirty = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Recovered edit',
  });
  return createStudioRecoveryRecord(
    dirty,
    {'scene-intro:details': '{"broken":'},
    {sceneId: 'scene-intro', rawValue: '149'},
    12345,
  );
};

const createFakeStorage = () => {
  const data = new Map<string, string>();
  let getCalls = 0;
  let setCalls = 0;
  let removeCalls = 0;
  const storage: StudioRecoveryStorage = {
    getItem: (key) => {
      getCalls += 1;
      return data.get(key) ?? null;
    },
    setItem: (key, value) => {
      setCalls += 1;
      data.set(key, value);
    },
    removeItem: (key) => {
      removeCalls += 1;
      data.delete(key);
    },
  };
  return {
    storage,
    data,
    calls: () => ({getCalls, setCalls, removeCalls}),
  };
};

test('recovery records round trip through project-scoped adapter storage', () => {
  const fake = createFakeStorage();
  const adapter = createStudioRecoveryAdapter(fake.storage);
  const jsonDrafts = {'scene-intro:details': '{"broken":'};
  const durationDraft = {sceneId: 'scene-intro', rawValue: '149'};
  const record = createDirtyRecord();

  assert.equal(record.schemaVersion, 1);
  assert.equal(record.projectSlug, 'recovery-fixture');
  assert.equal(record.baseRevision, 3);
  assert.equal(record.baseHash, INITIAL_HASH);
  assert.equal(record.savedAt, 12345);
  assert.deepEqual(record.jsonDrafts, jsonDrafts);
  assert.deepEqual(record.durationDraft, durationDraft);
  assert.equal(record.selectedSceneId, 'scene-intro');
  assert.equal(Object.hasOwn(record.documentContent, 'revision'), false);
  assert.equal(isStudioRecoveryRecord(record), true);
  assert.equal(isStudioRecoveryRecord(record, 'recovery-fixture'), true);
  assert.equal(isStudioRecoveryRecord(record, 'other-project'), false);

  assert.equal(
    getStudioRecoveryStorageKey('recovery-fixture'),
    `${STUDIO_RECOVERY_STORAGE_KEY_PREFIX}recovery-fixture`,
  );
  assert.equal(getStudioRecoveryStorageKey('../escape'), null);

  assert.deepEqual(adapter.write('recovery-fixture', record), {ok: true});
  assert.equal(
    fake.data.has(
      `${STUDIO_RECOVERY_STORAGE_KEY_PREFIX}recovery-fixture`,
    ),
    true,
  );
  assert.deepEqual(adapter.read('recovery-fixture'), {
    ok: true,
    record,
  });

  assert.deepEqual(adapter.remove('recovery-fixture'), {ok: true});
  assert.deepEqual(adapter.read('recovery-fixture'), {
    ok: true,
    record: null,
  });

  for (const invalidSlug of ['', '..', '../escape', 'Bad_Slug']) {
    const before = fake.calls();
    assert.equal(getStudioRecoveryStorageKey(invalidSlug), null);
    const readResult = adapter.read(invalidSlug);
    assert.equal(readResult.ok, false);
    if (!readResult.ok) {
      assert.equal(readResult.code, 'INVALID_SLUG');
    }
    const writeResult = adapter.write(invalidSlug, record);
    assert.equal(writeResult.ok, false);
    if (!writeResult.ok) {
      assert.equal(writeResult.code, 'INVALID_SLUG');
    }
    const removeResult = adapter.remove(invalidSlug);
    assert.equal(removeResult.ok, false);
    if (!removeResult.ok) {
      assert.equal(removeResult.code, 'INVALID_SLUG');
    }
    assert.deepEqual(fake.calls(), before);
  }
});

test('recovery storage is isolated per project slug', () => {
  const fake = createFakeStorage();
  const adapter = createStudioRecoveryAdapter(fake.storage);
  const recordA = createDirtyRecord();
  const stateB = createStudioEditorState(createServerResponse('project-b'));
  const recordB = createStudioRecoveryRecord(
    updateStudioEditorScene(stateB, 'scene-intro', {title: 'B draft'}),
    {},
    null,
    22222,
  );

  assert.deepEqual(adapter.write('recovery-fixture', recordA), {ok: true});
  assert.deepEqual(adapter.write('project-b', recordB), {ok: true});
  assert.deepEqual(adapter.read('recovery-fixture'), {
    ok: true,
    record: recordA,
  });
  assert.deepEqual(adapter.read('project-b'), {
    ok: true,
    record: recordB,
  });

  assert.deepEqual(adapter.remove('recovery-fixture'), {ok: true});
  assert.deepEqual(adapter.read('recovery-fixture'), {
    ok: true,
    record: null,
  });
  assert.deepEqual(adapter.read('project-b'), {
    ok: true,
    record: recordB,
  });
});

test('malformed, wrong-version, and wrong-project recovery records are rejected and discarded', () => {
  const validRecord = createDirtyRecord();
  const cases: Array<{readonly name: string; readonly raw: string}> = [
    {name: 'malformed JSON', raw: '{not-json'},
    {
      name: 'version mismatch',
      raw: JSON.stringify({...validRecord, schemaVersion: 2}),
    },
    {
      name: 'wrong project slug',
      raw: JSON.stringify({
        ...validRecord,
        projectSlug: 'other-project',
      }),
    },
    {
      name: 'invalid document revision field',
      raw: JSON.stringify({
        ...validRecord,
        documentContent: {
          ...validRecord.documentContent,
          revision: 3,
        },
      }),
    },
    {
      name: 'unexpected document root property',
      raw: JSON.stringify({
        ...validRecord,
        documentContent: {
          ...validRecord.documentContent,
          extra: true,
        },
      }),
    },
    {
      name: 'dangling duration draft scene',
      raw: JSON.stringify({
        ...validRecord,
        durationDraft: {sceneId: 'missing-scene', rawValue: '149'},
      }),
    },
    {
      name: 'invalid revision',
      raw: JSON.stringify({...validRecord, baseRevision: 0}),
    },
    {
      name: 'invalid hash',
      raw: JSON.stringify({...validRecord, baseHash: 'not-a-hash'}),
    },
    {
      name: 'invalid drafts',
      raw: JSON.stringify({
        ...validRecord,
        jsonDrafts: {'scene-intro:details': 123},
      }),
    },
    {
      name: 'invalid duration draft',
      raw: JSON.stringify({
        ...validRecord,
        durationDraft: {sceneId: 'scene-intro', rawValue: 149},
      }),
    },
  ];

  for (const entry of cases) {
    const fake = createFakeStorage();
    const adapter = createStudioRecoveryAdapter(fake.storage);
    const key = `${STUDIO_RECOVERY_STORAGE_KEY_PREFIX}recovery-fixture`;
    fake.data.set(key, entry.raw);
    const result = adapter.read('recovery-fixture');
    assert.equal(result.ok, false, entry.name);
    if (!result.ok) {
      assert.equal(result.code, 'INVALID_RECORD', entry.name);
    }
    assert.equal(fake.data.has(key), false, entry.name);
  }

  const invalidWriteFake = createFakeStorage();
  const invalidWriteAdapter = createStudioRecoveryAdapter(
    invalidWriteFake.storage,
  );
  const before = invalidWriteFake.calls();
  const invalidWrite = invalidWriteAdapter.write('recovery-fixture', {
    ...validRecord,
    projectSlug: 'other-project',
  });
  assert.equal(invalidWrite.ok, false);
  if (!invalidWrite.ok) {
    assert.equal(invalidWrite.code, 'INVALID_RECORD');
  }
  assert.deepEqual(invalidWriteFake.calls(), before);

  assert.equal(
    isStudioRecoveryRecord({
      ...validRecord,
      extra: true,
    }),
    false,
  );
});

test('recovery record validation rejects unexpected root fields, malformed nested structures, and dangling draft references', () => {
  const validRecord = createDirtyRecord();
  const withContent = (overrides: Record<string, unknown>): unknown => ({
    ...validRecord,
    documentContent: {...validRecord.documentContent, ...overrides},
  });
  const invalidRecords: Array<{
    readonly name: string;
    readonly value: unknown;
  }> = [
    {
      name: 'unexpected document root property',
      value: withContent({extra: true}),
    },
    {
      name: 'document revision root property',
      value: withContent({revision: 3}),
    },
    {
      name: 'malformed track record',
      value: withContent({tracks: [{}]}),
    },
    {
      name: 'track with unexpected property',
      value: withContent({
        tracks: [
          {
            id: 'track-video',
            kind: 'video',
            name: 'Main video',
            order: 0,
            locked: false,
            hidden: false,
            muted: false,
            extra: true,
          },
        ],
      }),
    },
    {
      name: 'malformed clip record',
      value: withContent({clips: [{}]}),
    },
    {
      name: 'clip with invalid start frame',
      value: withContent({
        clips: [
          {
            id: 'clip-intro',
            trackId: 'track-video',
            kind: 'scene',
            refId: 'scene-intro',
            startFrame: -1,
            durationInFrames: 150,
            sourceStartFrame: 0,
          },
        ],
      }),
    },
    {
      name: 'malformed overlay record',
      value: withContent({overlays: [{}]}),
    },
    {
      name: 'overlay with unexpected property',
      value: withContent({
        overlays: [
          {
            id: 'overlay-test',
            kind: 'shape',
            durationInFrames: 10,
            position: {x: 0, y: 0, width: 1, height: 1},
            shape: 'rectangle',
            extra: true,
          },
        ],
      }),
    },
    {
      name: 'malformed transition record',
      value: withContent({transitions: [{}]}),
    },
    {
      name: 'malformed audio record',
      value: withContent({audio: [{}]}),
    },
    {
      name: 'audio with invalid local path',
      value: withContent({
        audio: [
          {
            id: 'audio-main',
            src: 'https://example.com/audio.mp3',
            durationInFrames: 10,
          },
        ],
      }),
    },
    {
      name: 'dangling duration draft scene',
      value: {
        ...validRecord,
        durationDraft: {sceneId: 'missing-scene', rawValue: '149'},
      },
    },
    {
      name: 'dangling json draft scene',
      value: {
        ...validRecord,
        jsonDrafts: {'missing-scene:details': '{"broken":'},
      },
    },
    {
      name: 'dangling json draft property',
      value: {
        ...validRecord,
        jsonDrafts: {'scene-intro:missing-prop': '{"broken":'},
      },
    },
    {
      name: 'malformed json draft key',
      value: {
        ...validRecord,
        jsonDrafts: {'scene-intro:': '{"broken":'},
      },
    },
    {
      name: 'dangling selected scene',
      value: {
        ...validRecord,
        selectedSceneId: 'missing-scene',
      },
    },
  ];

  for (const entry of invalidRecords) {
    assert.equal(
      isStudioRecoveryRecord(entry.value),
      false,
      entry.name,
    );
  }
});

test('recovery validation preserves invalid raw JSON drafts and locally invalid titles', () => {
  const server = createServerResponse();
  const cleanState = createStudioEditorState(server);
  const rawJsonRecord = createStudioRecoveryRecord(
    cleanState,
    {'scene-intro:details': '{"broken":'},
    null,
    61000,
  );
  assert.equal(isStudioRecoveryRecord(rawJsonRecord), true);
  assert.equal(
    inspectStudioRecovery(rawJsonRecord, server).status,
    'available',
  );

  const existingPropertyDraft = createStudioRecoveryRecord(
    cleanState,
    {'scene-intro:headline': '{"broken":'},
    null,
    61500,
  );
  assert.equal(isStudioRecoveryRecord(existingPropertyDraft), true);

  for (const title of ['', '   ', 'x'.repeat(101)]) {
    const invalidTitleState = updateStudioEditorScene(
      cleanState,
      'scene-intro',
      {title},
    );
    const record = createStudioRecoveryRecord(
      invalidTitleState,
      {},
      null,
      62000,
    );
    assert.equal(
      isStudioRecoveryRecord(record),
      true,
      `invalid title of length ${title.length} must remain recoverable`,
    );
    assert.equal(record.documentContent.scenes[0]?.title, title);
    assert.equal(inspectStudioRecovery(record, server).status, 'available');
  }

  const nullSelection = {...createDirtyRecord(), selectedSceneId: null};
  assert.equal(isStudioRecoveryRecord(nullSelection), true);
});

test('recovery inspection treats matching drafts as redundant and genuine drafts as available', () => {
  const server = createServerResponse();
  const cleanState = createStudioEditorState(server);

  const matchingDuration = createStudioRecoveryRecord(
    cleanState,
    {},
    {sceneId: 'scene-intro', rawValue: '150'},
    71000,
  );
  assert.equal(isStudioRecoveryRecord(matchingDuration), true);
  assert.equal(
    inspectStudioRecovery(matchingDuration, server).status,
    'redundant',
  );

  const matchingJson = createStudioRecoveryRecord(
    cleanState,
    {'scene-intro:details': '{\n  "metric": 1\n}'},
    null,
    72000,
  );
  assert.equal(isStudioRecoveryRecord(matchingJson), true);
  assert.equal(
    inspectStudioRecovery(matchingJson, server).status,
    'redundant',
  );

  const pendingDuration = createStudioRecoveryRecord(
    cleanState,
    {},
    {sceneId: 'scene-intro', rawValue: '149'},
    73000,
  );
  assert.equal(
    inspectStudioRecovery(pendingDuration, server).status,
    'available',
  );

  const emptyDuration = createStudioRecoveryRecord(
    cleanState,
    {},
    {sceneId: 'scene-intro', rawValue: ''},
    74000,
  );
  assert.equal(isStudioRecoveryRecord(emptyDuration), true);
  assert.equal(
    inspectStudioRecovery(emptyDuration, server).status,
    'available',
  );

  const pendingJson = createStudioRecoveryRecord(
    cleanState,
    {'scene-intro:details': '{"metric": 2}'},
    null,
    75000,
  );
  assert.equal(isStudioRecoveryRecord(pendingJson), true);
  assert.equal(
    inspectStudioRecovery(pendingJson, server).status,
    'available',
  );

  const dirtyState = updateStudioEditorScene(
    cleanState,
    'scene-intro',
    {title: 'Edited'},
  );
  const dirtyWithMatchingDrafts = createStudioRecoveryRecord(
    dirtyState,
    {'scene-intro:details': '{"metric": 1}'},
    {sceneId: 'scene-intro', rawValue: '150'},
    76000,
  );
  assert.equal(
    inspectStudioRecovery(dirtyWithMatchingDrafts, server).status,
    'available',
  );

  assert.equal(
    inspectStudioRecovery(
      {...pendingDuration, baseHash: OTHER_HASH},
      server,
    ).status,
    'conflict',
  );
});

test('recovery inspection compares revision, hash, content, and pending drafts safely', () => {
  const server = createServerResponse();
  const record = createDirtyRecord();

  assert.deepEqual(inspectStudioRecovery(null, server), {status: 'none'});
  assert.equal(inspectStudioRecovery(record, server).status, 'available');

  const revisionConflict = {...record, baseRevision: 2};
  assert.equal(
    inspectStudioRecovery(revisionConflict, server).status,
    'conflict',
  );
  const hashConflict = {...record, baseHash: OTHER_HASH};
  assert.equal(
    inspectStudioRecovery(hashConflict, server).status,
    'conflict',
  );

  const cleanState = createStudioEditorState(server);
  const redundantRecord = createStudioRecoveryRecord(
    cleanState,
    {},
    null,
    33333,
  );
  assert.equal(
    inspectStudioRecovery(redundantRecord, server).status,
    'redundant',
  );

  const draftsOnlyRecord = createStudioRecoveryRecord(
    cleanState,
    {'scene-intro:details': '{"broken":'},
    null,
    44444,
  );
  assert.equal(
    inspectStudioRecovery(draftsOnlyRecord, server).status,
    'available',
  );
  assert.equal(
    inspectStudioRecovery(
      {...draftsOnlyRecord, baseHash: OTHER_HASH},
      server,
    ).status,
    'conflict',
  );

  const otherProjectServer = createServerResponse('project-b');
  assert.equal(
    inspectStudioRecovery(record, otherProjectServer).status,
    'conflict',
  );

  const invalidTitleState = updateStudioEditorScene(
    cleanState,
    'scene-intro',
    {title: ''},
  );
  const invalidTitleRecord = createStudioRecoveryRecord(
    invalidTitleState,
    {},
    null,
    55555,
  );
  assert.equal(isStudioRecoveryRecord(invalidTitleRecord), true);
});

test('restoreStudioRecoveryIntoEditor restores exact document, drafts, errors, and valid selected scene', () => {
  const server = createServerResponse();
  const clean = createStudioEditorState(server);
  const restoredState = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Recovered title',
  });
  const jsonDrafts = {
    'scene-intro:details': '{"broken":',
    'scene-intro:headline': '"Recovered headline"',
  };
  const durationDraft = {sceneId: 'scene-intro', rawValue: '149'};
  const record = createStudioRecoveryRecord(
    restoredState,
    jsonDrafts,
    durationDraft,
    90000,
  );

  const restored = restoreStudioRecoveryIntoEditor(record, server);
  assert.deepEqual(restored.state.document, {
    ...record.documentContent,
    revision: server.document.revision,
  });
  assert.equal(restored.state.document.scenes[0]?.title, 'Recovered title');
  assert.equal(restored.state.savedRevision, server.revision);
  assert.equal(restored.state.savedHash, server.hash);
  assert.equal(restored.state.selectedSceneId, 'scene-intro');
  assert.equal(restored.state.dirty, true);
  assert.deepEqual(restored.jsonDrafts, jsonDrafts);
  assert.deepEqual(restored.jsonErrors, {
    'scene-intro:details':
      'Enter valid JSON before this value can be applied.',
  });
  assert.deepEqual(restored.durationDraft, durationDraft);
  assert.notEqual(restored.jsonDrafts, jsonDrafts);
  assert.notEqual(restored.durationDraft, durationDraft);

  const invalidSelection = restoreStudioRecoveryIntoEditor(
    {...record, selectedSceneId: 'missing-scene'},
    server,
  );
  assert.equal(invalidSelection.state.selectedSceneId, 'scene-intro');

  const nullSelection = restoreStudioRecoveryIntoEditor(
    {...record, selectedSceneId: null},
    server,
  );
  assert.equal(nullSelection.state.selectedSceneId, 'scene-intro');
});

test('recovery record fingerprints ignore savedAt and detect snapshot changes', () => {
  const server = createServerResponse();
  const clean = createStudioEditorState(server);
  const dirty = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Recovered edit',
  });
  const jsonDrafts = {'scene-intro:details': '{"broken":'};
  const durationDraft = {sceneId: 'scene-intro', rawValue: '149'};
  const record = createStudioRecoveryRecord(
    dirty,
    jsonDrafts,
    durationDraft,
    1000,
  );
  const sameRecord = createStudioRecoveryRecord(
    dirty,
    jsonDrafts,
    durationDraft,
    9999,
  );
  assert.equal(
    getStudioRecoveryRecordFingerprint(record),
    getStudioRecoveryRecordFingerprint(sameRecord),
  );

  const changedDocument = createStudioRecoveryRecord(
    updateStudioEditorScene(dirty, 'scene-intro', {
      title: 'Different edit',
    }),
    jsonDrafts,
    durationDraft,
    1000,
  );
  assert.notEqual(
    getStudioRecoveryRecordFingerprint(record),
    getStudioRecoveryRecordFingerprint(changedDocument),
  );

  const changedDraft = createStudioRecoveryRecord(
    dirty,
    {'scene-intro:details': '{"other":'},
    durationDraft,
    1000,
  );
  assert.notEqual(
    getStudioRecoveryRecordFingerprint(record),
    getStudioRecoveryRecordFingerprint(changedDraft),
  );

  const changedDuration = createStudioRecoveryRecord(
    dirty,
    jsonDrafts,
    {sceneId: 'scene-intro', rawValue: '148'},
    1000,
  );
  assert.notEqual(
    getStudioRecoveryRecordFingerprint(record),
    getStudioRecoveryRecordFingerprint(changedDuration),
  );

  const changedSelection = createStudioRecoveryRecord(
    {...dirty, selectedSceneId: null},
    jsonDrafts,
    durationDraft,
    1000,
  );
  assert.notEqual(
    getStudioRecoveryRecordFingerprint(record),
    getStudioRecoveryRecordFingerprint(changedSelection),
  );

  const changedBase = createStudioRecoveryRecord(
    {...dirty, savedRevision: 4},
    jsonDrafts,
    durationDraft,
    1000,
  );
  assert.notEqual(
    getStudioRecoveryRecordFingerprint(record),
    getStudioRecoveryRecordFingerprint(changedBase),
  );
});

test('recovery clearing requires a clean applied save response with no newer edits or drafts', () => {
  const server = createServerResponse();
  const clean = createStudioEditorState(server);
  const submittedState = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Saved edit',
  });
  const submitted = createStudioEditorSaveSnapshot(
    submittedState,
    {},
    {},
    null,
  );
  const current = createStudioEditorSaveSnapshot(
    submittedState,
    {},
    {},
    null,
  );
  const response: StudioDocumentWriteResponse = {
    created: false,
    document: {...submittedState.document, revision: 4},
    revision: 4,
    hash: OTHER_HASH,
  };
  const applied = applyStudioDocumentSaveResponseWithDrafts(
    current,
    submitted,
    response,
  );
  assert.equal(canClearStudioRecoveryAfterSave(applied, response), true);
  assert.equal(
    canClearStudioRecoveryAfterSave(applied, {
      ...response,
      hash: INITIAL_HASH,
    }),
    false,
  );

  const newerDocument = createStudioEditorSaveSnapshot(
    updateStudioEditorScene(submittedState, 'scene-intro', {
      title: 'Newer edit',
    }),
    {},
    {},
    null,
  );
  const staleDocument = applyStudioDocumentSaveResponseWithDrafts(
    newerDocument,
    submitted,
    response,
  );
  assert.equal(canClearStudioRecoveryAfterSave(staleDocument, response), false);

  const newerDraft = createStudioEditorSaveSnapshot(
    submittedState,
    {'scene-intro:details': '{"broken":'},
    {},
    null,
  );
  const draftApplication = applyStudioDocumentSaveResponseWithDrafts(
    newerDraft,
    submitted,
    response,
  );
  assert.equal(
    canClearStudioRecoveryAfterSave(draftApplication, response),
    false,
  );

  const submittedWithDraft = createStudioEditorSaveSnapshot(
    submittedState,
    {'scene-intro:details': '{"broken":'},
    {},
    null,
  );
  const currentWithSameDraft = createStudioEditorSaveSnapshot(
    submittedState,
    {'scene-intro:details': '{"broken":'},
    {},
    null,
  );
  const sameDraftApplication = applyStudioDocumentSaveResponseWithDrafts(
    currentWithSameDraft,
    submittedWithDraft,
    response,
  );
  assert.equal(sameDraftApplication.preservedNewerDrafts, false);
  assert.equal(
    canClearStudioRecoveryAfterSave(sameDraftApplication, response),
    false,
  );

  const newerDuration = createStudioEditorSaveSnapshot(
    submittedState,
    {},
    {},
    {sceneId: 'scene-intro', rawValue: '149'},
  );
  const durationApplication = applyStudioDocumentSaveResponseWithDrafts(
    newerDuration,
    submitted,
    response,
  );
  assert.equal(
    canClearStudioRecoveryAfterSave(durationApplication, response),
    false,
  );
});

test('recovery revalidation rejects changed revision or hash and preserves the record on failure', async () => {
  const server = createServerResponse();
  const record = createDirtyRecord();

  const valid = await revalidateStudioRecoveryForRestore(
    record,
    async () => server,
    () => true,
  );
  assert.equal(valid.status, 'valid');
  if (valid.status === 'valid') {
    assert.equal(valid.record, record);
    assert.equal(valid.server, server);
  }

  const revisionChanged = await revalidateStudioRecoveryForRestore(
    record,
    async () => ({...server, revision: 4}),
    () => true,
  );
  assert.equal(revisionChanged.status, 'conflict');
  if (revisionChanged.status === 'conflict') {
    assert.equal(revisionChanged.record, record);
  }

  const hashChanged = await revalidateStudioRecoveryForRestore(
    record,
    async () => ({...server, hash: OTHER_HASH}),
    () => true,
  );
  assert.equal(hashChanged.status, 'conflict');
  if (hashChanged.status === 'conflict') {
    assert.equal(hashChanged.record, record);
  }

  const failed = await revalidateStudioRecoveryForRestore(
    record,
    async () => {
      throw new Error('network unavailable');
    },
    () => true,
  );
  assert.equal(failed.status, 'error');
  if (failed.status === 'error') {
    assert.match(failed.message, /network unavailable/);
  }

  const silentFailure = await revalidateStudioRecoveryForRestore(
    record,
    async () => {
      throw new Error('');
    },
    () => true,
  );
  assert.equal(silentFailure.status, 'error');
  if (silentFailure.status === 'error') {
    assert.match(silentFailure.message, /could not be rechecked safely/);
  }
  assert.deepEqual(record, createDirtyRecord());
});

test('recovery revalidation ignores stale responses after project or load generation changes', async () => {
  const server = createServerResponse();
  const record = createDirtyRecord();

  let checks = 0;
  const staleAfter = await revalidateStudioRecoveryForRestore(
    record,
    async () => server,
    () => {
      checks += 1;
      return checks === 1;
    },
  );
  assert.equal(staleAfter.status, 'stale');

  let fetched = false;
  const staleBefore = await revalidateStudioRecoveryForRestore(
    record,
    async () => {
      fetched = true;
      return server;
    },
    () => false,
  );
  assert.equal(staleBefore.status, 'stale');
  assert.equal(fetched, false);

  let errorChecks = 0;
  const staleError = await revalidateStudioRecoveryForRestore(
    record,
    async () => {
      throw new Error('network unavailable');
    },
    () => {
      errorChecks += 1;
      return errorChecks === 1;
    },
  );
  assert.equal(staleError.status, 'stale');
});

test('recovery prompt conversion makes restore unavailable on save conflict and preserves the record', () => {
  const record = createDirtyRecord();
  const available = {status: 'available' as const, record};
  const converted = convertStudioRecoveryPromptToConflict(available);
  assert.equal(converted?.status, 'conflict');
  assert.equal(converted?.record, record);
  assert.equal(convertStudioRecoveryPromptToConflict(null), null);

  const existing = {status: 'conflict' as const, record};
  assert.equal(convertStudioRecoveryPromptToConflict(existing), existing);
});

test('valid revalidated recovery restores exact document and pending drafts', async () => {
  const server = createServerResponse();
  const clean = createStudioEditorState(server);
  const dirty = updateStudioEditorScene(clean, 'scene-intro', {
    title: 'Recovered after revalidation',
  });
  const jsonDrafts = {'scene-intro:details': '{"broken":'};
  const durationDraft = {sceneId: 'scene-intro', rawValue: '149'};
  const record = createStudioRecoveryRecord(
    dirty,
    jsonDrafts,
    durationDraft,
    92000,
  );

  const revalidation = await revalidateStudioRecoveryForRestore(
    record,
    async () => server,
    () => true,
  );
  assert.equal(revalidation.status, 'valid');
  if (revalidation.status !== 'valid') {
    return;
  }
  const restored = restoreStudioRecoveryIntoEditor(
    revalidation.record,
    revalidation.server,
  );
  assert.equal(
    restored.state.document.scenes[0]?.title,
    'Recovered after revalidation',
  );
  assert.equal(restored.state.savedRevision, server.revision);
  assert.equal(restored.state.savedHash, server.hash);
  assert.equal(restored.state.dirty, true);
  assert.deepEqual(restored.jsonDrafts, jsonDrafts);
  assert.deepEqual(restored.jsonErrors, {
    'scene-intro:details':
      'Enter valid JSON before this value can be applied.',
  });
  assert.deepEqual(restored.durationDraft, durationDraft);
});

test('storage exceptions are returned safely without throwing', () => {
  const throwingStorage: StudioRecoveryStorage = {
    getItem: () => {
      throw new Error('read denied');
    },
    setItem: () => {
      throw new Error('quota exceeded');
    },
    removeItem: () => {
      throw new Error('remove denied');
    },
  };
  const adapter = createStudioRecoveryAdapter(throwingStorage);
  const record = createDirtyRecord();

  const read = adapter.read('recovery-fixture');
  assert.equal(read.ok, false);
  if (!read.ok) {
    assert.equal(read.code, 'STORAGE_ERROR');
    assert.equal(read.message.includes('denied'), false);
  }
  const write = adapter.write('recovery-fixture', record);
  assert.equal(write.ok, false);
  if (!write.ok) {
    assert.equal(write.code, 'STORAGE_ERROR');
    assert.equal(write.message.includes('quota'), false);
  }
  const remove = adapter.remove('recovery-fixture');
  assert.equal(remove.ok, false);
  if (!remove.ok) {
    assert.equal(remove.code, 'STORAGE_ERROR');
  }

  const unavailableAdapter = createStudioRecoveryAdapter(null);
  const unavailableRead = unavailableAdapter.read('recovery-fixture');
  assert.equal(unavailableRead.ok, false);
  if (!unavailableRead.ok) {
    assert.equal(unavailableRead.code, 'STORAGE_UNAVAILABLE');
  }
  const unavailableWrite = unavailableAdapter.write(
    'recovery-fixture',
    record,
  );
  assert.equal(unavailableWrite.ok, false);
  if (!unavailableWrite.ok) {
    assert.equal(unavailableWrite.code, 'STORAGE_UNAVAILABLE');
  }
  const unavailableRemove = unavailableAdapter.remove('recovery-fixture');
  assert.equal(unavailableRemove.ok, false);
  if (!unavailableRemove.ok) {
    assert.equal(unavailableRemove.code, 'STORAGE_UNAVAILABLE');
  }

  const key = `${STUDIO_RECOVERY_STORAGE_KEY_PREFIX}recovery-fixture`;
  const corruptAdapter = createStudioRecoveryAdapter({
    getItem: () => '{bad',
    setItem: () => undefined,
    removeItem: () => {
      throw new Error('cleanup denied');
    },
  });
  const corruptRead = corruptAdapter.read('recovery-fixture');
  assert.equal(corruptRead.ok, false);
  if (!corruptRead.ok) {
    assert.equal(corruptRead.code, 'INVALID_RECORD');
    assert.equal(corruptRead.message.includes(key), false);
  }
});

test('recovery records preserve scene animations and extended transition fields', () => {
  const base = createDocument();
  const animatedDocument: StudioDocument = {
    ...base,
    durationInFrames: 180,
    scenes: [
      {
        ...base.scenes[0]!,
        animation: {
          entrance: 'fade',
          exit: 'slide',
          durationInFrames: 12,
          easing: 'ease-out',
          direction: 'up',
          delayInFrames: 2,
        },
      },
      {
        ...base.scenes[0]!,
        id: 'scene-second',
        title: 'Second scene',
        durationInFrames: 30,
      },
    ],
    clips: [
      base.clips[0]!,
      {
        ...base.clips[0]!,
        id: 'clip-second',
        refId: 'scene-second',
        startFrame: 150,
        durationInFrames: 30,
      },
    ],
    transitions: [
      {
        id: 'transition-1',
        clipId: 'clip-intro',
        edge: 'out',
        kind: 'crossfade',
        durationInFrames: 10,
        direction: 'up',
        easing: 'ease-in-out',
      },
    ],
  };
  const state = createStudioEditorState({
    document: animatedDocument,
    revision: 3,
    hash: INITIAL_HASH,
  });
  const record = createStudioRecoveryRecord(state, {}, null, 12345);
  assert.equal(isStudioRecoveryRecord(record), true);
  assert.deepEqual(record.documentContent.scenes[0]?.animation, {
    entrance: 'fade',
    exit: 'slide',
    durationInFrames: 12,
    easing: 'ease-out',
    direction: 'up',
    delayInFrames: 2,
  });
  assert.equal(record.documentContent.transitions[0]?.direction, 'up');
  assert.equal(record.documentContent.transitions[0]?.easing, 'ease-in-out');

  const malformed = {
    ...record,
    documentContent: {
      ...record.documentContent,
      scenes: [
        {
          ...record.documentContent.scenes[0]!,
          animation: {unknownField: true},
        },
        record.documentContent.scenes[1]!,
      ],
    },
  };
  assert.equal(isStudioRecoveryRecord(malformed), false);
});
