import assert from 'node:assert/strict';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import Ajv from 'ajv';
import {REUSABLE_SCENE_IDS} from '../src/registry/scenes';
import {validateProjectDirectory} from '../scripts/lib/validate-project';
import {
  isValidSceneBackgroundColor,
  resolveSceneBackground,
  SCENE_BACKGROUND_COLOR_PATTERN,
} from '../src/lib/scene-background';
import {cinematicDark} from '../styles/cinematic-dark/tokens';
import {ADDABLE_SCENE_DEFINITIONS} from '../studio/client/studio-add-scene';
import {
  getStudioScenePropFieldMetadata,
  getStudioScenePropMetadata,
  validateStudioSceneProps,
  validateStudioScenePropsAgainstMetadata,
} from '../studio/client/studio-scene-props';
import {
  applyStudioEditorDocumentContent,
  canSaveStudioEditorDocument,
  createStudioEditorState,
  formatScenePropertyLabel,
  getEditableSceneProperties,
  getStudioEditorValidationIssues,
  removeStudioEditorSceneProperty,
  studioDocumentContentFromDocument,
  updateStudioEditorSceneProperty,
} from '../studio/client/studio-editor';
import {getStudioAutosaveEligibility} from '../studio/client/studio-autosave';
import {
  EMPTY_STUDIO_EDITOR_HISTORY,
  recordStudioHistoryEdit,
  redoStudioHistory,
  undoStudioHistory,
} from '../studio/client/studio-history';
import {
  createStudioRecoveryRecord,
  isStudioRecoveryRecord,
  restoreStudioRecoveryIntoEditor,
} from '../studio/client/studio-recovery';
import type {StudioDocument} from '../studio/shared/studio-document';
import {validateStudioDocumentContent} from '../studio/shared/studio-timeline';
import {loadStudioDocumentProjectContext} from '../studio/server/studio-document-validation';
import {validateStudioDocumentContentForProject} from '../studio/server/studio-document-validation';
import {createStudioDocumentContentFromProject} from '../studio/server/studio-publish';
import {readStudioDocument, writeStudioDocument} from '../studio/server/studio-store';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const SLUG = 'bg-fixture';
const VALID_BG = '#123ABC';
const VALID_BG_LOWER = '#123abc';
const DEFAULT_BG = '#07090D';

const createBackgroundDocument = (): StudioDocument => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: SLUG,
  revision: 2,
  durationInFrames: 150,
  scenes: [
    {
      id: 'scene-hook',
      component: 'hook',
      slot: 'hook',
      title: 'Hook',
      durationInFrames: 150,
      props: {
        eyebrow: 'Eyebrow',
        headline: 'Headline',
        support: 'Support',
      },
      sourceSceneId: 'hook',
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
      id: 'clip-hook',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-hook',
      startFrame: 0,
      durationInFrames: 150,
      sourceStartFrame: 0,
    },
  ],
  overlays: [],
  transitions: [],
  audio: [],
});

const propsByScene = new Map(
  ADDABLE_SCENE_DEFINITIONS.map((definition) => [
    definition.id,
    definition.id === 'image'
      ? {
          ...definition.props,
          src: `projects/${SLUG}/assets/hero.png`,
        }
      : definition.props,
  ]),
);

test('all reusable scene schemas accept optional valid backgroundColor and reject invalid colors/paths', () => {
  assert.equal(SCENE_BACKGROUND_COLOR_PATTERN.source, '^#[0-9A-Fa-f]{6}$');
  for (const id of REUSABLE_SCENE_IDS) {
    const schemaPath = path.join(
      repoRoot,
      'contracts',
      'scene-props',
      `${id}.schema.json`,
    );
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
      properties?: Record<string, {type?: string; pattern?: string}>;
    };
    assert.equal(schema.properties?.backgroundColor?.type, 'string', id);
    assert.equal(
      schema.properties?.backgroundColor?.pattern,
      '^#[0-9A-Fa-f]{6}$',
      id,
    );
    const validate = new Ajv({allErrors: true, strict: true}).compile(
      schema as Record<string, unknown>,
    );
    const baseProps = propsByScene.get(id);
    assert.ok(baseProps, id);
    assert.equal(validate(baseProps), true, `${id}: background absent`);
    for (const color of [VALID_BG, VALID_BG_LOWER, '#000000', '#FFFFFF']) {
      assert.equal(
        validate({...baseProps, backgroundColor: color}),
        true,
        `${id}: valid ${color}`,
      );
    }
    for (const invalid of [
      '',
      'red',
      '#fff',
      '#12345',
      '#1234567',
      '#12345G',
      '#GGGGGG',
      ' #123456',
      'https://example.com/background.png',
      'projects/studio-intro/background.png',
      'C:\\images\\bg.png',
      '/images/bg.png',
      123,
      null,
    ]) {
      assert.equal(
        validate({...baseProps, backgroundColor: invalid}),
        false,
        `${id}: invalid ${String(invalid)}`,
      );
    }
  }
});

test('scene props metadata validates backgroundColor and rejects unsupported background fields', () => {
  for (const id of REUSABLE_SCENE_IDS) {
    const metadata = getStudioScenePropMetadata(id);
    assert.ok(metadata, id);
    const field = getStudioScenePropFieldMetadata(id, 'backgroundColor');
    assert.ok(field, id);
    assert.equal(field.kind, 'string');
    assert.equal(field.required, false);
    assert.equal(field.pattern, 'hex-color');
    const baseProps = propsByScene.get(id);
    assert.ok(baseProps, id);
    assert.deepEqual(
      validateStudioSceneProps(id, {...baseProps, backgroundColor: VALID_BG}, SLUG),
      [],
      id,
    );
    const issues = validateStudioSceneProps(
      id,
      {...baseProps, backgroundColor: 'red'},
      SLUG,
    );
    assert.equal(issues.some((issue) => issue.path === 'backgroundColor'), true, id);
    assert.match(
      issues.find((issue) => issue.path === 'backgroundColor')?.message ?? '',
      /6-digit hex color/,
    );

    for (const invalidColor of [
      'https://example.com/background.png',
      'projects/bg-fixture/../secret.png',
      'projects/bg-fixture/background.png',
      '/etc/passwd',
    ]) {
      const result = validateStudioSceneProps(
        id,
        {...baseProps, backgroundColor: invalidColor},
        SLUG,
      );
      assert.equal(
        result.some((issue) => issue.path === 'backgroundColor'),
        true,
        `${id}: ${invalidColor}`,
      );
    }
    const unsupported = validateStudioSceneProps(
      id,
      {...baseProps, backgroundImage: 'https://example.com/bg.png'},
      SLUG,
    );
    assert.equal(
      unsupported.some((issue) => issue.path === 'backgroundImage'),
      true,
      `${id}: backgroundImage remains unsupported`,
    );
    // Validation output remains stable when metadata validates a valid props object.
    if (metadata !== null) {
      assert.deepEqual(
        validateStudioScenePropsAgainstMetadata(
          metadata,
          {...baseProps, backgroundColor: VALID_BG},
          SLUG,
        ),
        [],
      );
    }
  }
});

test('background resolution preserves legacy default appearance and applies valid custom colors', () => {
  for (const value of [
    undefined,
    null,
    '',
    'red',
    '#fff',
    '#1234567',
    'https://example.com/bg.png',
    'projects/bg-fixture/bg.png',
  ]) {
    const resolved = resolveSceneBackground(value, cinematicDark);
    assert.equal(resolved.custom, false, String(value));
    assert.equal(resolved.baseColor, DEFAULT_BG);
    assert.equal(
      resolved.overlay,
      `radial-gradient(circle at 16% 10%, ${cinematicDark.colors.accentSoft}, transparent 44%), linear-gradient(155deg, ${cinematicDark.colors.background} 0%, ${cinematicDark.colors.surface} 100%)`,
    );
  }
  assert.equal(isValidSceneBackgroundColor(VALID_BG), true);
  assert.equal(isValidSceneBackgroundColor(VALID_BG_LOWER), true);
  assert.equal(isValidSceneBackgroundColor('red'), false);
  const custom = resolveSceneBackground(VALID_BG, cinematicDark);
  assert.equal(custom.custom, true);
  assert.equal(custom.baseColor, VALID_BG);
  assert.equal(
    custom.overlay,
    `radial-gradient(circle at 16% 10%, ${cinematicDark.colors.accentSoft}, transparent 44%)`,
  );
  assert.equal(custom.overlay.includes('linear-gradient'), false);
});

test('canonical project validation accepts backgroundColor and rejects invalid colors', (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'ai-video-studio-bg-canonical-'));
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  cpSync(
    path.join(repoRoot, 'projects', 'how-ai-works'),
    path.join(tempRoot, 'projects', 'how-ai-works'),
    {recursive: true},
  );
  const scriptPath = path.join(
    tempRoot,
    'projects',
    'how-ai-works',
    'script.json',
  );
  const script = JSON.parse(readFileSync(scriptPath, 'utf8')) as {
    scenes: Array<{props: Record<string, unknown>}>;
  };
  script.scenes[0]!.props.backgroundColor = VALID_BG;
  writeFileSync(scriptPath, `${JSON.stringify(script, null, 2)}\n`, 'utf8');
  assert.equal(
    validateProjectDirectory({
      rootDir: tempRoot,
      folderSlug: 'how-ai-works',
    }).valid,
    true,
  );

  script.scenes[0]!.props.backgroundColor = 'not-a-color';
  writeFileSync(scriptPath, `${JSON.stringify(script, null, 2)}\n`, 'utf8');
  const invalid = validateProjectDirectory({
    rootDir: tempRoot,
    folderSlug: 'how-ai-works',
  });
  assert.equal(invalid.valid, false);
  if (!invalid.valid) {
    assert.equal(
      invalid.errors.some((error) => error.includes('backgroundColor')),
      true,
    );
  }
});

test('Studio server validation and persistence accept valid background color and reject invalid color safely', async (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'ai-video-studio-bg-server-'));
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  cpSync(
    path.join(repoRoot, 'projects', 'how-ai-works'),
    path.join(tempRoot, 'projects', 'how-ai-works'),
    {recursive: true},
  );
  const contextResult = await loadStudioDocumentProjectContext(
    tempRoot,
    'how-ai-works',
  );
  assert.equal(contextResult.valid, true);
  if (!contextResult.valid) {
    return;
  }
  const base = createStudioDocumentContentFromProject(contextResult.context);
  assert.equal(base.scenes[0]?.component, 'hook');

  const validContent = structuredClone(base) as typeof base & {
    scenes: Array<{props: Record<string, unknown>}>;
  };
  validContent.scenes[0]!.props.backgroundColor = VALID_BG;
  const validResult = validateStudioDocumentContentForProject(
    validContent,
    contextResult.context,
  );
  assert.equal(validResult.valid, true);

  const written = await writeStudioDocument({
    rootDir: tempRoot,
    slug: 'how-ai-works',
    content: validContent,
    expectedRevision: null,
  });
  assert.equal(written.ok, true);
  if (!written.ok) {
    return;
  }
  assert.equal(
    written.document.scenes[0]?.props.backgroundColor,
    VALID_BG,
  );
  const readBack = await readStudioDocument(tempRoot, 'how-ai-works');
  assert.equal(readBack.ok, true);
  if (readBack.ok) {
    assert.equal(
      readBack.snapshot.document?.scenes[0]?.props.backgroundColor,
      VALID_BG,
    );
  }

  const invalidContent = structuredClone(validContent);
  invalidContent.scenes[0]!.props.backgroundColor = 'https://example.com/bg.png';
  const invalidValidation = validateStudioDocumentContentForProject(
    invalidContent,
    contextResult.context,
  );
  assert.equal(invalidValidation.valid, false);
  if (!invalidValidation.valid) {
    assert.equal(
      invalidValidation.errors.some(
        (error) =>
          error.code === 'INVALID_SCENE_PROPS' &&
          error.path?.includes('backgroundColor'),
      ),
      true,
    );
  }
  const rejectedWrite = await writeStudioDocument({
    rootDir: tempRoot,
    slug: 'how-ai-works',
    content: invalidContent,
    expectedRevision: written.document.revision,
  });
  assert.equal(rejectedWrite.ok, false);
  const afterRejected = await readStudioDocument(tempRoot, 'how-ai-works');
  assert.equal(afterRejected.ok, true);
  if (afterRejected.ok) {
    assert.equal(
      afterRejected.snapshot.document?.scenes[0]?.props.backgroundColor,
      VALID_BG,
    );
  }
});

test('background color updates integrate with editor state, validation, Undo/Redo, autosave, and recovery', () => {
  const document = createBackgroundDocument();
  assert.equal(validateStudioDocumentContent(document).ok, true);
  const state = createStudioEditorState({
    document,
    revision: 2,
    hash: 'c'.repeat(64),
  });
  const previousContent = studioDocumentContentFromDocument(state.document);
  assert.equal(
    getEditableSceneProperties(document.scenes[0]!).some(
      (property) => property.name === 'backgroundColor',
    ),
    false,
  );
  assert.deepEqual(getStudioEditorValidationIssues(document), []);

  const withColor = updateStudioEditorSceneProperty(
    state,
    'scene-hook',
    'backgroundColor',
    VALID_BG,
  );
  assert.equal(withColor.dirty, true);
  assert.equal(withColor.document.scenes[0]?.props.backgroundColor, VALID_BG);
  assert.equal(state.document.scenes[0]?.props.backgroundColor, undefined);
  assert.deepEqual(getStudioEditorValidationIssues(withColor.document), []);
  assert.equal(canSaveStudioEditorDocument(withColor), true);
  const backgroundProperty = getEditableSceneProperties(
    withColor.document.scenes[0]!,
  ).find((property) => property.name === 'backgroundColor');
  assert.equal(backgroundProperty?.isBackground, true);
  assert.equal(backgroundProperty?.isColor, true);
  assert.equal(formatScenePropertyLabel('backgroundColor'), 'Background Color');

  const autosaveEligibility = getStudioAutosaveEligibility({
    state: withColor,
    hasDraftFieldEdits: false,
    hasInvalidJson: false,
    hasInvalidDurationDraft: false,
    saveInFlight: false,
    conflict: false,
    autosavePaused: false,
    reloadConfirmationOpen: false,
    lastSavedContentFingerprint: null,
  });
  assert.equal(autosaveEligibility.eligible, true);

  const record = createStudioRecoveryRecord(withColor, {}, null, 4321);
  assert.equal(isStudioRecoveryRecord(record, SLUG), true);
  const restored = restoreStudioRecoveryIntoEditor(record, {
    document,
    revision: 2,
    hash: 'c'.repeat(64),
  });
  assert.equal(
    restored.state.document.scenes[0]?.props.backgroundColor,
    VALID_BG,
  );
  assert.equal(restored.state.dirty, true);

  const invalidColor = updateStudioEditorSceneProperty(
    state,
    'scene-hook',
    'backgroundColor',
    'red',
  );
  const issues = getStudioEditorValidationIssues(invalidColor.document);
  const backgroundIssue = issues.find(
    (issue) => issue.propertyPath === 'backgroundColor',
  );
  assert.ok(backgroundIssue);
  assert.match(backgroundIssue?.message ?? '', /6-digit hex color/);
  assert.equal(canSaveStudioEditorDocument(invalidColor), false);
  const invalidEligibility = getStudioAutosaveEligibility({
    state: invalidColor,
    hasDraftFieldEdits: false,
    hasInvalidJson: false,
    hasInvalidDurationDraft: false,
    saveInFlight: false,
    conflict: false,
    autosavePaused: false,
    reloadConfirmationOpen: false,
    lastSavedContentFingerprint: null,
  });
  assert.equal(invalidEligibility.eligible, false);
  if (!invalidEligibility.eligible) {
    assert.equal(invalidEligibility.reason, 'validation-errors');
  }

  const removed = removeStudioEditorSceneProperty(
    withColor,
    'scene-hook',
    'backgroundColor',
  );
  assert.equal(
    Object.hasOwn(removed.document.scenes[0]?.props ?? {}, 'backgroundColor'),
    false,
  );
  assert.deepEqual(getStudioEditorValidationIssues(removed.document), []);
  assert.equal(
    removeStudioEditorSceneProperty(state, 'scene-hook', 'backgroundColor'),
    state,
  );

  const nextContent = studioDocumentContentFromDocument(withColor.document);
  const history = recordStudioHistoryEdit(EMPTY_STUDIO_EDITOR_HISTORY, {
    previousContent,
    nextContent,
    mergeKey: null,
    now: 100,
  });
  const undone = undoStudioHistory(history, nextContent);
  assert.ok(undone);
  assert.equal(undone.content.scenes[0]?.props.backgroundColor, undefined);
  const redone = redoStudioHistory(undone.history, undone.content);
  assert.ok(redone);
  assert.equal(redone.content.scenes[0]?.props.backgroundColor, VALID_BG);
  const applied = applyStudioEditorDocumentContent(
    state,
    redone.content,
    true,
  );
  assert.equal(applied.document.scenes[0]?.props.backgroundColor, VALID_BG);
  assert.equal(applied.dirty, true);
});

test('scene backgrounds flow through preview and export scene rendering without bypassing shared shell', () => {
  const sceneShellSource = readFileSync(
    path.join(repoRoot, 'src/components/primitives/SceneShell.tsx'),
    'utf8',
  );
  assert.match(sceneShellSource, /resolveSceneBackground/);
  assert.match(sceneShellSource, /backgroundColor\?: string/);
  assert.match(sceneShellSource, /backgroundColor: background\.baseColor/);
  assert.match(sceneShellSource, /background: background\.overlay/);

  const fileByScene: Record<string, string> = {
    hook: 'HookScene.tsx',
    title: 'TitleScene.tsx',
    text: 'TextScene.tsx',
    image: 'ImageScene.tsx',
    'split-screen': 'SplitScreenScene.tsx',
    comparison: 'ComparisonScene.tsx',
    timeline: 'TimelineScene.tsx',
    quote: 'QuoteScene.tsx',
    statistics: 'StatisticsScene.tsx',
    cta: 'CtaScene.tsx',
  };
  for (const id of REUSABLE_SCENE_IDS) {
    const source = readFileSync(
      path.join(repoRoot, 'src/components/scenes', fileByScene[id]!),
      'utf8',
    );
    assert.match(source, /backgroundColor\?: string;/, id);
    assert.match(source, /backgroundColor=\{backgroundColor\}/, id);
  }

  const studioComposition = readFileSync(
    path.join(repoRoot, 'src/compositions/StudioComposition.tsx'),
    'utf8',
  );
  const projectComposition = readFileSync(
    path.join(repoRoot, 'src/compositions/ProjectComposition.tsx'),
    'utf8',
  );
  assert.match(studioComposition, /\{\.\.\.placement\.scene\.props\}/);
  assert.match(projectComposition, /\{\.\.\.scene\.props\}/);

  const editorSource = readFileSync(
    path.join(repoRoot, 'studio/client/components/StudioDocumentEditor.tsx'),
    'utf8',
  );
  assert.match(editorSource, /SceneBackgroundColorField/);
  assert.match(editorSource, />Background color</);
  assert.match(editorSource, /aria-label="Background color picker"/);
  assert.match(editorSource, /updateBackgroundColor/);
  assert.match(editorSource, /Reset background/);
  assert.match(editorSource, /metadata\.pattern === 'hex-color'/);
});
