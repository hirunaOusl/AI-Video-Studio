import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  MAX_STUDIO_DOCUMENT_REVISION,
  STUDIO_DOCUMENT_FILE_NAME,
  readStudioDocument,
  writeStudioDocument,
  type StudioDocumentReadResult,
  type StudioDocumentWriteResult,
} from '../studio/server/studio-store';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const SCRIPT_FIXTURE_SLUG = 'studio-fixture';
const LEGACY_FIXTURE_SLUG = 'legacy-studio-fixture';
const SECOND_PROJECT_SLUG = 'other-project';

const HOOK_PROPS = {
  eyebrow: 'AI Video Studio',
  headline: 'A clear hook for the fixture.',
  support: 'A short supporting line that frames the idea.',
};

const sha256 = (content: string): string => {
  return createHash('sha256').update(content, 'utf8').digest('hex');
};

const writeText = (filePath: string, content: string): void => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, content, 'utf8');
};

const writeJson = (filePath: string, value: unknown): void => {
  writeText(filePath, `${JSON.stringify(value, null, 2)}\n`);
};

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-store-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  return tempRoot;
};

const compositionIdForSlug = (slug: string): string => {
  return `Studio${slug
    .split('-')
    .filter((part) => part.length > 0)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join('')}`;
};

const writeValidScriptProject = (
  tempRoot: string,
  slug = SCRIPT_FIXTURE_SLUG,
): string => {
  const projectDir = path.join(tempRoot, 'projects', slug);
  const title = 'Studio Fixture Project';
  writeJson(path.join(projectDir, 'project.json'), {
    slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: compositionIdForSlug(slug),
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: 720,
    script: 'script.json',
  });
  writeJson(path.join(projectDir, 'script.json'), {
    projectSlug: slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    scenes: [
      {
        id: 'hook',
        component: 'hook',
        slot: 'hook',
        title: 'Hook',
        durationInFrames: 150,
        props: {...HOOK_PROPS},
      },
      {
        id: 'problem-stats',
        component: 'statistics',
        slot: 'problem',
        title: 'Problem',
        durationInFrames: 180,
        props: {
          heading: 'By the numbers',
          stats: [
            {value: '3', label: 'Layers reused'},
            {value: '100%', label: 'Consistent style'},
          ],
        },
      },
      {
        id: 'solution-comparison',
        component: 'comparison',
        slot: 'solution',
        title: 'Solution',
        durationInFrames: 240,
        props: {
          heading: 'Manual vs reusable',
          left: {
            label: 'Manual',
            title: 'Start from zero',
            points: ['Rebuild the layout', 'Re-time every scene'],
          },
          right: {
            label: 'Reusable',
            title: 'Start from a library',
            points: ['Pick a validated scene', 'Let timing calculate itself'],
          },
        },
      },
      {
        id: 'cta',
        component: 'cta',
        slot: 'cta',
        title: 'Call to Action',
        durationInFrames: 150,
        props: {
          eyebrow: 'The takeaway',
          headline: 'Build once. Re-render anytime.',
          support: 'Keep every scene structured and reusable.',
          action: 'Start with one reusable scene.',
        },
      },
    ],
  });
  return projectDir;
};

const writeValidLegacyProject = (
  tempRoot: string,
  slug = LEGACY_FIXTURE_SLUG,
): string => {
  const projectDir = path.join(tempRoot, 'projects', slug);
  const title = 'Legacy Studio Fixture';
  const scenes = [
    {
      id: 'L01Hook',
      slot: 'hook',
      title: 'Legacy Hook',
      startFrame: 0,
      durationInFrames: 30,
      props: {label: 'Legacy hook'},
      notes: 'Legacy opening note.',
    },
    {
      id: 'L02Problem',
      slot: 'problem',
      title: 'Legacy Problem',
      startFrame: 30,
      durationInFrames: 60,
      props: {label: 'Legacy problem'},
    },
    {
      id: 'L03Solution',
      slot: 'solution',
      title: 'Legacy Solution',
      startFrame: 90,
      durationInFrames: 90,
      props: {label: 'Legacy solution'},
      notes: 'Legacy solution note.',
    },
    {
      id: 'L04Cta',
      slot: 'cta',
      title: 'Legacy CTA',
      startFrame: 180,
      durationInFrames: 30,
      props: {label: 'Legacy cta'},
    },
  ];
  const totalDuration = scenes.reduce(
    (total, scene) => total + scene.durationInFrames,
    0,
  );

  writeJson(path.join(projectDir, 'project.json'), {
    slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: compositionIdForSlug(slug),
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: totalDuration,
    scenePlan: 'scene-plan.json',
  });
  writeJson(path.join(projectDir, 'scene-plan.json'), {
    projectSlug: slug,
    template: 'explainer',
    style: 'cinematic-dark',
    scenes,
  });
  writeText(
    path.join(projectDir, 'scenes', 'index.ts'),
    [
      'export const sceneRegistry = {',
      ...scenes.map(
        (scene) => `  ${JSON.stringify(scene.id)}: () => null,`,
      ),
      '};',
      '',
    ].join('\n'),
  );
  return projectDir;
};

const writeBrokenProject = (tempRoot: string, slug = 'broken-project'): void => {
  const projectDir = path.join(tempRoot, 'projects', slug);
  writeJson(path.join(projectDir, 'project.json'), {
    slug,
    title: 'Broken Project',
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: compositionIdForSlug(slug),
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: 30,
    script: 'script.json',
  });
  writeText(
    path.join(projectDir, 'scenes', 'index.ts'),
    "throw new Error('fixture local scene load failure');\n",
  );
};

const createStudioContent = (
  slug = SCRIPT_FIXTURE_SLUG,
): Record<string, unknown> => {
  return {
    schemaVersion: 1,
    kind: 'studio-document',
    projectSlug: slug,
    durationInFrames: 300,
    scenes: [
      {
        id: 'scene-hook',
        component: 'hook',
        slot: 'hook',
        title: 'Studio Hook',
        durationInFrames: 150,
        props: {...HOOK_PROPS},
        sourceSceneId: 'hook',
      },
    ],
    tracks: [
      {
        id: 'track-video',
        kind: 'video',
        name: 'Main Video',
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
        durationInFrames: 150,
        sourceStartFrame: 0,
      },
    ],
    overlays: [],
    transitions: [],
    audio: [],
  };
};

const createLegacyStudioContent = (
  slug = LEGACY_FIXTURE_SLUG,
): Record<string, unknown> => {
  return {
    schemaVersion: 1,
    kind: 'studio-document',
    projectSlug: slug,
    durationInFrames: 30,
    scenes: [
      {
        id: 'scene-legacy',
        component: 'L01Hook',
        slot: 'hook',
        title: 'Legacy Hook',
        durationInFrames: 30,
        props: {label: 'Legacy hook'},
        sourceSceneId: 'L01Hook',
      },
    ],
    tracks: [
      {
        id: 'track-video',
        kind: 'video',
        name: 'Main Video',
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
        id: 'clip-legacy',
        trackId: 'track-video',
        kind: 'scene',
        refId: 'scene-legacy',
        startFrame: 0,
        durationInFrames: 30,
        sourceStartFrame: 0,
      },
    ],
    overlays: [],
    transitions: [],
    audio: [],
  };
};

const getScenes = (content: Record<string, unknown>): Array<Record<string, unknown>> => {
  return content.scenes as Array<Record<string, unknown>>;
};

const getClips = (content: Record<string, unknown>): Array<Record<string, unknown>> => {
  return content.clips as Array<Record<string, unknown>>;
};

const addImageOverlay = (
  content: Record<string, unknown>,
  src: string,
): void => {
  content.overlays = [
    {
      id: 'overlay-image',
      kind: 'image',
      durationInFrames: 60,
      src,
      alt: 'Hero image',
      position: {x: 0.1, y: 0.1, width: 0.4, height: 0.4},
    },
  ];
};

const addAudio = (content: Record<string, unknown>, src: string): void => {
  content.audio = [
    {
      id: 'audio-bed',
      src,
      durationInFrames: 300,
      title: 'Bed',
      volume: 0.5,
      fadeInFrames: 15,
      fadeOutFrames: 30,
      loop: false,
    },
  ];
};

const expectReadFailure = (
  result: StudioDocumentReadResult,
): Extract<StudioDocumentReadResult, {readonly ok: false}> => {
  assert.equal(result.ok, false);
  if (result.ok) {
    throw new Error('Expected read failure.');
  }
  return result;
};

const expectWriteFailure = (
  result: StudioDocumentWriteResult,
): Extract<StudioDocumentWriteResult, {readonly ok: false}> => {
  assert.equal(result.ok, false);
  if (result.ok) {
    throw new Error('Expected write failure.');
  }
  return result;
};

const expectWriteSuccess = (
  result: StudioDocumentWriteResult,
): Extract<StudioDocumentWriteResult, {readonly ok: true}> => {
  if (!result.ok) {
    throw new Error(
      `Expected write success, received: ${result.errors
        .map((error) => `${error.code}: ${error.message}`)
        .join('; ')}`,
    );
  }
  assert.deepEqual(result.errors, []);
  return result;
};

const expectReadSuccess = (
  result: StudioDocumentReadResult,
): Extract<StudioDocumentReadResult, {readonly ok: true}> => {
  if (!result.ok) {
    throw new Error(
      `Expected read success, received: ${result.errors
        .map((error) => `${error.code}: ${error.message}`)
        .join('; ')}`,
    );
  }
  assert.deepEqual(result.errors, []);
  return result;
};

const expectWriteErrorCode = (
  result: StudioDocumentWriteResult,
  code: string,
): Extract<StudioDocumentWriteResult, {readonly ok: false}> => {
  const failure = expectWriteFailure(result);
  assert.equal(failure.code, code);
  assert.ok(
    failure.errors.some((error) => error.code === code),
    `expected error code ${code}, received ${failure.errors
      .map((error) => error.code)
      .join(', ')}`,
  );
  return failure;
};

const expectReadErrorCode = (
  result: StudioDocumentReadResult,
  code: string,
): Extract<StudioDocumentReadResult, {readonly ok: false}> => {
  const failure = expectReadFailure(result);
  assert.equal(failure.code, code);
  assert.ok(failure.errors.some((error) => error.code === code));
  return failure;
};

const tryCreateSymlink = (
  t: {skip: (message?: string) => void},
  target: string,
  linkPath: string,
  type: 'file' | 'dir' | 'junction',
): boolean => {
  try {
    symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') {
      t.skip(`Symbolic links are unavailable in this environment (${code}).`);
      return false;
    }
    throw error;
  }
};

const listProjectEntries = (projectDir: string): string[] => {
  return readdirSync(projectDir).sort();
};

test('readStudioDocument returns absent snapshots and rejects unsafe or invalid project context', async (t) => {
  const tempRoot = createTempRoot(t);
  const projectDir = writeValidScriptProject(tempRoot);
  let brokenDir = '';
  writeBrokenProject(tempRoot);
  brokenDir = path.join(tempRoot, 'projects', 'broken-project');

  const absent = expectReadSuccess(
    await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
  );
  assert.equal(absent.snapshot.exists, false);
  assert.equal(absent.snapshot.document, null);
  assert.equal(absent.snapshot.revision, null);
  assert.equal(absent.snapshot.hash, null);
  assert.equal(absent.snapshot.content, null);
  assert.equal(
    absent.snapshot.relativePath,
    `projects/${SCRIPT_FIXTURE_SLUG}/${STUDIO_DOCUMENT_FILE_NAME}`,
  );
  assert.equal(
    absent.snapshot.filePath,
    path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME),
  );
  assert.equal(existsSync(absent.snapshot.filePath), false);

  for (const invalidSlug of [
    '',
    '.',
    '..',
    '../other',
    'folder/project',
    'folder\\project',
    'Studio-Fixture',
    'studio fixture',
  ]) {
    expectReadErrorCode(
      await readStudioDocument(tempRoot, invalidSlug),
      'INVALID_SLUG',
    );
  }

  expectReadErrorCode(
    await readStudioDocument(tempRoot, 'missing-project'),
    'PROJECT_NOT_FOUND',
  );
  expectReadErrorCode(
    await readStudioDocument(tempRoot, 'broken-project'),
    'PROJECT_INVALID',
  );
  expectReadErrorCode(
    await readStudioDocument(tempRoot, '../broken-project'),
    'INVALID_SLUG',
  );

  const missingRoot = path.join(tempRoot, 'missing-root');
  expectReadErrorCode(
    await readStudioDocument(missingRoot, SCRIPT_FIXTURE_SLUG),
    'STUDIO_ROOT_UNAVAILABLE',
  );
  assert.equal(existsSync(brokenDir), true);
});

test('writeStudioDocument rejects schema, semantic, project-context, and asset-path violations without writing', async (t) => {
  const tempRoot = createTempRoot(t);
  const projectDir = writeValidScriptProject(tempRoot);
  const targetPath = path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME);
  const entriesBefore = listProjectEntries(projectDir);

  const withClientRevision = {
    ...createStudioContent(),
    revision: 1,
  };
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: withClientRevision,
      expectedRevision: null,
    }),
    'CLIENT_REVISION_NOT_ALLOWED',
  );

  const wrongSlug = createStudioContent(SECOND_PROJECT_SLUG);
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: wrongSlug,
      expectedRevision: null,
    }),
    'PROJECT_SLUG_MISMATCH',
  );

  const unknownComponent = createStudioContent();
  getScenes(unknownComponent)[0] = {
    ...(getScenes(unknownComponent)[0] ?? {}),
    component: 'not-a-real-component',
  };
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: unknownComponent,
      expectedRevision: null,
    }),
    'UNKNOWN_SCENE_COMPONENT',
  );

  const invalidProps = createStudioContent();
  getScenes(invalidProps)[0] = {
    ...(getScenes(invalidProps)[0] ?? {}),
    props: {eyebrow: 'Only one field'},
  };
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: invalidProps,
      expectedRevision: null,
    }),
    'INVALID_SCENE_PROPS',
  );

  const invalidSlot = createStudioContent();
  getScenes(invalidSlot)[0] = {
    ...(getScenes(invalidSlot)[0] ?? {}),
    slot: 'not-a-slot',
  };
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: invalidSlot,
      expectedRevision: null,
    }),
    'INVALID_SCENE_SLOT',
  );

  const unknownSource = createStudioContent();
  getScenes(unknownSource)[0] = {
    ...(getScenes(unknownSource)[0] ?? {}),
    sourceSceneId: 'missing-source-scene',
  };
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: unknownSource,
      expectedRevision: null,
    }),
    'UNKNOWN_SOURCE_SCENE_ID',
  );

  const overlapping = createStudioContent();
  overlapping.clips = [
    ...getClips(overlapping),
    {
      id: 'clip-overlap',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-hook',
      startFrame: 100,
      durationInFrames: 50,
      sourceStartFrame: 0,
    },
  ];
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: overlapping,
      expectedRevision: null,
    }),
    'CLIP_OVERLAP',
  );

  const crossProjectOverlay = createStudioContent();
  addImageOverlay(
    crossProjectOverlay,
    `projects/${SECOND_PROJECT_SLUG}/hero.png`,
  );
  const overlayFailure = expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: crossProjectOverlay,
      expectedRevision: null,
    }),
    'INVALID_OVERLAY',
  );
  assert.equal(overlayFailure.errors[0]?.path, 'overlays[0].src');

  const crossProjectAudio = createStudioContent();
  addAudio(
    crossProjectAudio,
    `projects/${SECOND_PROJECT_SLUG}/audio/bed.mp3`,
  );
  const audioFailure = expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: crossProjectAudio,
      expectedRevision: null,
    }),
    'INVALID_AUDIO',
  );
  assert.equal(audioFailure.errors[0]?.path, 'audio[0].src');

  const traversalOverlay = createStudioContent();
  addImageOverlay(
    traversalOverlay,
    `projects/${SCRIPT_FIXTURE_SLUG}/../secret.png`,
  );
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: traversalOverlay,
      expectedRevision: null,
    }),
    'STUDIO_DOCUMENT_SCHEMA_ERROR',
  );

  const crossProjectImageScene = createStudioContent();
  getScenes(crossProjectImageScene)[0] = {
    id: 'scene-image',
    component: 'image',
    slot: 'hook',
    title: 'Image scene',
    durationInFrames: 150,
    props: {
      src: `projects/${SECOND_PROJECT_SLUG}/hero.png`,
      alt: 'Hero image',
    },
    sourceSceneId: 'hook',
  };
  getClips(crossProjectImageScene)[0] = {
    ...(getClips(crossProjectImageScene)[0] ?? {}),
    refId: 'scene-image',
  };
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: crossProjectImageScene,
      expectedRevision: null,
    }),
    'INVALID_SCENE_PROPS',
  );

  const sameProjectAssets = createStudioContent();
  addImageOverlay(
    sameProjectAssets,
    `projects/${SCRIPT_FIXTURE_SLUG}/hero.png`,
  );
  addAudio(
    sameProjectAssets,
    `projects/${SCRIPT_FIXTURE_SLUG}/audio/bed.mp3`,
  );
  const validAssets = expectWriteSuccess(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: sameProjectAssets,
      expectedRevision: null,
    }),
  );
  assert.equal(validAssets.document.revision, 1);
  assert.equal(
    existsSync(targetPath),
    true,
    'valid asset paths should be persisted',
  );

  const entriesAfter = listProjectEntries(projectDir);
  assert.deepEqual(
    entriesAfter,
    [...entriesBefore, STUDIO_DOCUMENT_FILE_NAME].sort(),
  );
  assert.equal(entriesAfter.some((name) => name.endsWith('.tmp')), false);
});

test('writeStudioDocument creates and updates revisioned sidecars without touching canonical files', async (t) => {
  const tempRoot = createTempRoot(t);
  const projectDir = writeValidScriptProject(tempRoot);
  const legacyDir = writeValidLegacyProject(tempRoot);
  const projectPath = path.join(projectDir, 'project.json');
  const scriptPath = path.join(projectDir, 'script.json');
  const legacyProjectPath = path.join(legacyDir, 'project.json');
  const scenePlanPath = path.join(legacyDir, 'scene-plan.json');
  const canonicalBefore = {
    project: readFileSync(projectPath),
    script: readFileSync(scriptPath),
    legacyProject: readFileSync(legacyProjectPath),
    scenePlan: readFileSync(scenePlanPath),
  };
  const content = createStudioContent();
  const contentSnapshot = structuredClone(content);

  const created = expectWriteSuccess(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
    }),
  );
  assert.equal(created.created, true);
  assert.equal(created.previous.exists, false);
  assert.equal(created.previous.document, null);
  assert.equal(created.document.revision, 1);
  assert.equal(created.document.projectSlug, SCRIPT_FIXTURE_SLUG);
  assert.equal(created.snapshot.exists, true);
  assert.equal(created.snapshot.revision, 1);
  assert.equal(created.snapshot.document?.revision, 1);
  assert.deepEqual(content, contentSnapshot);
  assert.equal(Object.hasOwn(content, 'revision'), false);

  const targetPath = path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME);
  const firstRaw = readFileSync(targetPath, 'utf8');
  assert.equal(firstRaw.endsWith('\n'), true);
  assert.equal(firstRaw, created.snapshot.content);
  assert.equal(created.snapshot.hash, sha256(firstRaw));
  assert.deepEqual(JSON.parse(firstRaw), created.document);

  const read = expectReadSuccess(
    await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
  );
  assert.equal(read.snapshot.exists, true);
  assert.equal(read.snapshot.content, firstRaw);
  assert.equal(read.snapshot.hash, created.snapshot.hash);
  assert.deepEqual(read.snapshot.document, created.document);

  const updatedContent = createStudioContent();
  getScenes(updatedContent)[0] = {
    ...(getScenes(updatedContent)[0] ?? {}),
    title: 'Updated Hook',
  };
  const updated = expectWriteSuccess(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: updatedContent,
      expectedRevision: 1,
    }),
  );
  assert.equal(updated.created, false);
  assert.equal(updated.previous.revision, 1);
  assert.equal(updated.previous.content, firstRaw);
  assert.equal(updated.previous.hash, sha256(firstRaw));
  assert.equal(updated.document.revision, 2);
  assert.equal(getScenes(updatedContent)[0]?.title, 'Updated Hook');
  assert.equal(updated.document.scenes[0]?.title, 'Updated Hook');
  assert.equal(updated.snapshot.revision, 2);

  const secondRaw = readFileSync(targetPath, 'utf8');
  assert.notEqual(secondRaw, firstRaw);
  assert.equal(updated.snapshot.hash, sha256(secondRaw));
  assert.equal(
    expectReadSuccess(
      await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
    ).snapshot.document?.revision,
    2,
  );

  const legacyContent = createLegacyStudioContent();
  const legacyCreated = expectWriteSuccess(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: LEGACY_FIXTURE_SLUG,
      content: legacyContent,
      expectedRevision: null,
    }),
  );
  assert.equal(legacyCreated.document.revision, 1);
  assert.equal(legacyCreated.document.scenes[0]?.component, 'L01Hook');
  assert.deepEqual(legacyCreated.document.scenes[0]?.props, {
    label: 'Legacy hook',
  });

  const legacyUpdatedContent = createLegacyStudioContent();
  getScenes(legacyUpdatedContent)[0] = {
    ...(getScenes(legacyUpdatedContent)[0] ?? {}),
    title: 'Legacy Hook Updated',
  };
  const legacyUpdated = expectWriteSuccess(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: LEGACY_FIXTURE_SLUG,
      content: legacyUpdatedContent,
      expectedRevision: 1,
    }),
  );
  assert.equal(legacyUpdated.document.revision, 2);
  assert.equal(legacyUpdated.document.scenes[0]?.title, 'Legacy Hook Updated');
  assert.equal(
    expectReadSuccess(
      await readStudioDocument(tempRoot, LEGACY_FIXTURE_SLUG),
    ).snapshot.document?.revision,
    2,
  );

  assert.deepEqual(readFileSync(projectPath), canonicalBefore.project);
  assert.deepEqual(readFileSync(scriptPath), canonicalBefore.script);
  assert.deepEqual(
    readFileSync(legacyProjectPath),
    canonicalBefore.legacyProject,
  );
  assert.deepEqual(readFileSync(scenePlanPath), canonicalBefore.scenePlan);
  assert.equal(
    listProjectEntries(projectDir).filter((name) => name.endsWith('.tmp'))
      .length,
    0,
  );
  assert.equal(
    listProjectEntries(legacyDir).filter((name) => name.endsWith('.tmp'))
      .length,
    0,
  );
  assert.deepEqual(
    listProjectEntries(projectDir),
    ['project.json', 'script.json', STUDIO_DOCUMENT_FILE_NAME].sort(),
  );
  assert.deepEqual(
    listProjectEntries(legacyDir),
    [
      'project.json',
      'scene-plan.json',
      'scenes',
      STUDIO_DOCUMENT_FILE_NAME,
    ].sort(),
  );
});

test('writeStudioDocument enforces expectedRevision and expectedHash conflicts', async (t) => {
  const tempRoot = createTempRoot(t);
  const projectDir = writeValidScriptProject(tempRoot);
  const targetPath = path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME);
  const content = createStudioContent();

  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: 1,
    }),
    'REVISION_CONFLICT',
  );
  assert.equal(existsSync(targetPath), false);

  const created = expectWriteSuccess(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
    }),
  );
  const firstRaw = readFileSync(targetPath, 'utf8');
  const firstHash = sha256(firstRaw);

  const createAgain = expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
    }),
    'REVISION_CONFLICT',
  );
  assert.deepEqual(createAgain.conflict, {
    expectedRevision: null,
    currentRevision: 1,
    expectedHash: null,
    currentHash: firstHash,
  });
  assert.equal(readFileSync(targetPath, 'utf8'), firstRaw);

  const staleRevision = expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: 2,
    }),
    'REVISION_CONFLICT',
  );
  assert.deepEqual(staleRevision.conflict, {
    expectedRevision: 2,
    currentRevision: 1,
    expectedHash: null,
    currentHash: firstHash,
  });
  assert.equal(readFileSync(targetPath, 'utf8'), firstRaw);

  for (const invalidRevision of [
    0,
    -1,
    1.5,
    Number.NaN,
    '1',
    MAX_STUDIO_DOCUMENT_REVISION + 1,
  ]) {
    expectWriteErrorCode(
      await writeStudioDocument({
        rootDir: tempRoot,
        slug: SCRIPT_FIXTURE_SLUG,
        content,
        expectedRevision: invalidRevision as number,
      }),
      'INVALID_EXPECTED_REVISION',
    );
  }

  for (const invalidHash of [
    '',
    'ABC',
    'A'.repeat(64),
    '0'.repeat(63),
    'g'.repeat(64),
    123,
  ]) {
    expectWriteErrorCode(
      await writeStudioDocument({
        rootDir: tempRoot,
        slug: SCRIPT_FIXTURE_SLUG,
        content,
        expectedRevision: 1,
        expectedHash: invalidHash as string,
      }),
      'INVALID_EXPECTED_HASH',
    );
  }

  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
      expectedHash: firstHash,
    }),
    'INVALID_EXPECTED_HASH',
  );

  const wrongHash = expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: 1,
      expectedHash: '0'.repeat(64),
    }),
    'HASH_CONFLICT',
  );
  assert.deepEqual(wrongHash.conflict, {
    expectedRevision: 1,
    currentRevision: 1,
    expectedHash: '0'.repeat(64),
    currentHash: firstHash,
  });
  assert.equal(readFileSync(targetPath, 'utf8'), firstRaw);

  const updatedContent = createStudioContent();
  getScenes(updatedContent)[0] = {
    ...(getScenes(updatedContent)[0] ?? {}),
    title: 'Hash-checked update',
  };
  const updated = expectWriteSuccess(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: updatedContent,
      expectedRevision: 1,
      expectedHash: firstHash,
    }),
  );
  assert.equal(updated.document.revision, created.document.revision + 1);
  assert.equal(
    expectReadSuccess(
      await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
    ).snapshot.document?.scenes[0]?.title,
    'Hash-checked update',
  );
});

test('writeStudioDocument refuses to overwrite corrupt, invalid, or revision-limit sidecars', async (t) => {
  const tempRoot = createTempRoot(t);
  const projectDir = writeValidScriptProject(tempRoot);
  const targetPath = path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME);
  const content = createStudioContent();

  writeText(targetPath, '{not valid json\n');
  const corruptRaw = readFileSync(targetPath, 'utf8');
  expectReadErrorCode(
    await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
    'STUDIO_DOCUMENT_INVALID',
  );
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: 1,
    }),
    'STUDIO_DOCUMENT_INVALID',
  );
  assert.equal(readFileSync(targetPath, 'utf8'), corruptRaw);

  const invalidDocument = {...content, revision: 0};
  writeJson(targetPath, invalidDocument);
  const invalidRaw = readFileSync(targetPath, 'utf8');
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
    }),
    'STUDIO_DOCUMENT_SCHEMA_ERROR',
  );
  assert.equal(readFileSync(targetPath, 'utf8'), invalidRaw);

  const maxRevisionDocument = {
    ...structuredClone(content),
    revision: MAX_STUDIO_DOCUMENT_REVISION,
  };
  writeJson(targetPath, maxRevisionDocument);
  const maxRaw = readFileSync(targetPath, 'utf8');
  const maxRead = expectReadSuccess(
    await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
  );
  assert.equal(maxRead.snapshot.revision, MAX_STUDIO_DOCUMENT_REVISION);
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: MAX_STUDIO_DOCUMENT_REVISION,
    }),
    'REVISION_LIMIT_REACHED',
  );
  assert.equal(readFileSync(targetPath, 'utf8'), maxRaw);
});

test('writeStudioDocument serializes concurrent in-process writes and allows one revision winner', async (t) => {
  const tempRoot = createTempRoot(t);
  const projectDir = writeValidScriptProject(tempRoot);
  const targetPath = path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME);

  const createResults = await Promise.all(
    Array.from({length: 4}, (_, index) => {
      const content = createStudioContent();
      getScenes(content)[0] = {
        ...(getScenes(content)[0] ?? {}),
        title: `Concurrent create ${index}`,
      };
      return writeStudioDocument({
        rootDir: tempRoot,
        slug: SCRIPT_FIXTURE_SLUG,
        content,
        expectedRevision: null,
      });
    }),
  );
  const createSuccesses = createResults.filter((result) => result.ok);
  const createConflicts = createResults.filter(
    (result) => !result.ok && result.code === 'REVISION_CONFLICT',
  );
  assert.equal(createSuccesses.length, 1);
  assert.equal(createConflicts.length, 3);
  assert.equal(
    expectReadSuccess(
      await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
    ).snapshot.revision,
    1,
  );

  const updateResults = await Promise.all(
    Array.from({length: 4}, (_, index) => {
      const content = createStudioContent();
      getScenes(content)[0] = {
        ...(getScenes(content)[0] ?? {}),
        title: `Concurrent update ${index}`,
      };
      return writeStudioDocument({
        rootDir: tempRoot,
        slug: SCRIPT_FIXTURE_SLUG,
        content,
        expectedRevision: 1,
      });
    }),
  );
  const updateSuccesses = updateResults.filter((result) => result.ok);
  const updateConflicts = updateResults.filter(
    (result) => !result.ok && result.code === 'REVISION_CONFLICT',
  );
  assert.equal(updateSuccesses.length, 1);
  assert.equal(updateConflicts.length, 3);

  const final = expectReadSuccess(
    await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
  );
  assert.equal(final.snapshot.revision, 2);
  assert.match(
    final.snapshot.document?.scenes[0]?.title ?? '',
    /^Concurrent update \d$/,
  );
  assert.equal(final.snapshot.hash, sha256(readFileSync(targetPath, 'utf8')));
  assert.equal(
    listProjectEntries(projectDir).some((name) => name.includes('.tmp')),
    false,
  );
});

test('atomic write failures clean up temp files and preserve or restore destination content', async (t) => {
  const tempRoot = createTempRoot(t);
  const projectDir = writeValidScriptProject(tempRoot);
  const targetPath = path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME);
  const content = createStudioContent();

  const failedCreate = expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
      testHooks: {
        afterTempOpen: () => {
          throw new Error('simulated temp failure');
        },
      },
    }),
    'STUDIO_DOCUMENT_WRITE_FAILED',
  );
  assert.equal(failedCreate.errors.length > 0, true);
  assert.equal(existsSync(targetPath), false);
  assert.deepEqual(listProjectEntries(projectDir), ['project.json', 'script.json']);

  const created = expectWriteSuccess(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
    }),
  );
  const firstRaw = readFileSync(targetPath, 'utf8');
  const firstHash = sha256(firstRaw);

  const updateContent = createStudioContent();
  getScenes(updateContent)[0] = {
    ...(getScenes(updateContent)[0] ?? {}),
    title: 'Should not write',
  };
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: updateContent,
      expectedRevision: 1,
      testHooks: {
        afterTempOpen: () => {
          throw new Error('simulated update temp failure');
        },
      },
    }),
    'STUDIO_DOCUMENT_WRITE_FAILED',
  );
  assert.equal(readFileSync(targetPath, 'utf8'), firstRaw);
  assert.equal(
    listProjectEntries(projectDir).some((name) => name.includes('.tmp')),
    false,
  );

  const concurrentExternalDocument = {
    ...structuredClone(created.document),
    revision: 5,
    scenes: [
      {
        ...created.document.scenes[0],
        title: 'External writer',
      },
    ],
  };
  const preCommitConflict = expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: updateContent,
      expectedRevision: 1,
      testHooks: {
        afterTempOpen: () => {
          writeJson(targetPath, {
            ...concurrentExternalDocument,
            revision: 3,
          });
        },
      },
    }),
    'REVISION_CONFLICT',
  );
  assert.equal(preCommitConflict.conflict?.expectedRevision, 1);
  assert.equal(preCommitConflict.conflict?.currentRevision, 3);
  assert.equal(
    JSON.parse(readFileSync(targetPath, 'utf8')).revision,
    3,
  );
  assert.equal(
    listProjectEntries(projectDir).some((name) => name.includes('.tmp')),
    false,
  );

  // Reset to a clean revision 1 before testing post-rename restoration.
  writeText(targetPath, firstRaw);
  const restoredCreateFailure = expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: updateContent,
      expectedRevision: 1,
      testHooks: {
        afterRename: () => {
          throw new Error('simulated post-rename verification failure');
        },
      },
    }),
    'STUDIO_DOCUMENT_VERIFICATION_FAILED',
  );
  assert.equal(restoredCreateFailure.restoredPrevious, true);
  assert.equal(restoredCreateFailure.recoveryRequired, false);
  assert.equal(readFileSync(targetPath, 'utf8'), firstRaw);
  assert.equal(sha256(readFileSync(targetPath, 'utf8')), firstHash);

  const absentTargetRoot = createTempRoot(t);
  const absentProjectDir = writeValidScriptProject(absentTargetRoot);
  const absentTargetPath = path.join(
    absentProjectDir,
    STUDIO_DOCUMENT_FILE_NAME,
  );
  const restoredAbsence = expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: absentTargetRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
      testHooks: {
        afterRename: () => {
          throw new Error('simulated create post-rename failure');
        },
      },
    }),
    'STUDIO_DOCUMENT_VERIFICATION_FAILED',
  );
  assert.equal(restoredAbsence.restoredPrevious, true);
  assert.equal(restoredAbsence.recoveryRequired, false);
  assert.equal(existsSync(absentTargetPath), false);
  assert.deepEqual(listProjectEntries(absentProjectDir), [
    'project.json',
    'script.json',
  ]);

  const externalAfterRenameRaw = `${firstRaw}\n`;
  const foreignAfterRename = expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content: updateContent,
      expectedRevision: 1,
      testHooks: {
        afterRename: () => {
          writeText(targetPath, externalAfterRenameRaw);
          throw new Error('simulated foreign post-rename content');
        },
      },
    }),
    'STUDIO_DOCUMENT_RECOVERY_REQUIRED',
  );
  assert.equal(foreignAfterRename.restoredPrevious, false);
  assert.equal(foreignAfterRename.recoveryRequired, true);
  assert.equal(readFileSync(targetPath, 'utf8'), externalAfterRenameRaw);
  assert.equal(
    listProjectEntries(projectDir).some((name) => name.includes('.tmp')),
    false,
  );
});

test('store rejects traversal slugs and non-file studio targets', async (t) => {
  const tempRoot = createTempRoot(t);
  const projectDir = writeValidScriptProject(tempRoot);
  const content = createStudioContent();

  for (const invalidSlug of ['../other', 'a/b', 'a\\b', '..', '']) {
    expectWriteErrorCode(
      await writeStudioDocument({
        rootDir: tempRoot,
        slug: invalidSlug,
        content,
        expectedRevision: null,
      }),
      'INVALID_SLUG',
    );
    expectReadErrorCode(
      await readStudioDocument(tempRoot, invalidSlug),
      'INVALID_SLUG',
    );
  }

  const directoryTarget = path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME);
  mkdirSync(directoryTarget);
  expectReadErrorCode(
    await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
    'STUDIO_TARGET_UNSAFE',
  );
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
    }),
    'STUDIO_TARGET_UNSAFE',
  );
  assert.equal(lstatSync(directoryTarget).isDirectory(), true);
  rmSync(directoryTarget, {recursive: true, force: true});

  const fileTarget = path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME);
  writeText(fileTarget, 'not a directory target\n');
  expectReadErrorCode(
    await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
    'STUDIO_DOCUMENT_INVALID',
  );
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
    }),
    'STUDIO_DOCUMENT_INVALID',
  );
  assert.equal(readFileSync(fileTarget, 'utf8'), 'not a directory target\n');
});

test('store rejects symlinked studio document targets without touching the link target', async (t) => {
  const tempRoot = createTempRoot(t);
  const projectDir = writeValidScriptProject(tempRoot);
  const canonicalProjectJson = readFileSync(
    path.join(projectDir, 'project.json'),
    'utf8',
  );
  const studioPath = path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME);
  if (
    !tryCreateSymlink(
      t,
      path.join(projectDir, 'project.json'),
      studioPath,
      'file',
    )
  ) {
    return;
  }

  const content = createStudioContent();
  expectReadErrorCode(
    await readStudioDocument(tempRoot, SCRIPT_FIXTURE_SLUG),
    'STUDIO_TARGET_UNSAFE',
  );
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: SCRIPT_FIXTURE_SLUG,
      content,
      expectedRevision: null,
    }),
    'STUDIO_TARGET_UNSAFE',
  );
  assert.equal(
    readFileSync(path.join(projectDir, 'project.json'), 'utf8'),
    canonicalProjectJson,
  );
  rmSync(studioPath, {force: true});
});

test('store rejects symlinked project directories without writing to their target', async (t) => {
  const tempRoot = createTempRoot(t);
  const projectDir = writeValidScriptProject(tempRoot);
  const linkedSlug = 'linked-project';
  const linkedProjectPath = path.join(tempRoot, 'projects', linkedSlug);
  if (
    !tryCreateSymlink(
      t,
      projectDir,
      linkedProjectPath,
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  ) {
    return;
  }

  expectReadErrorCode(
    await readStudioDocument(tempRoot, linkedSlug),
    'STUDIO_TARGET_UNSAFE',
  );
  expectWriteErrorCode(
    await writeStudioDocument({
      rootDir: tempRoot,
      slug: linkedSlug,
      content: createStudioContent(linkedSlug),
      expectedRevision: null,
    }),
    'STUDIO_TARGET_UNSAFE',
  );
  assert.equal(
    existsSync(path.join(projectDir, STUDIO_DOCUMENT_FILE_NAME)),
    false,
  );
  rmSync(linkedProjectPath, {recursive: true, force: true});
});
