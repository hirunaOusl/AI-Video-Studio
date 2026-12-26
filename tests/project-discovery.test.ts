import assert from 'node:assert/strict';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  discoverProjects,
  listProjectFolderSlugs,
  loadProjectLocalScenes,
  validateRegisteredProject,
} from '../scripts/lib/project-discovery';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-discovery-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  return tempRoot;
};

const writeText = (filePath: string, content: string): void => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, content, 'utf8');
};

const writeJson = (filePath: string, value: unknown): void => {
  writeText(filePath, `${JSON.stringify(value, null, 2)}\n`);
};

type MutableScript = {
  projectSlug: string;
  title: string;
  template: string;
  style: string;
  scenes: Array<Record<string, unknown>>;
};

const createCanonicalScript = (
  slug: string,
  title: string,
): MutableScript => ({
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
      props: {
        eyebrow: 'AI Video Studio',
        headline: 'A clear hook for the video.',
        support: 'A short supporting line that frames the idea.',
      },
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

const createCanonicalManifest = (
  slug: string,
  title: string,
  compositionId: string,
): Record<string, unknown> => ({
  slug,
  title,
  template: 'explainer',
  style: 'cinematic-dark',
  compositionId,
  fps: 30,
  width: 1920,
  height: 1080,
  aspectRatio: '16:9',
  durationInFrames: 720,
  script: 'script.json',
});

const createLocalSceneRegistrySource = (ids: readonly string[]): string => {
  return [
    'export const sceneRegistry = {',
    ...ids.map((id) => `  ${JSON.stringify(id)}: () => null,`),
    '};',
    '',
  ].join('\n');
};

const writeCanonicalFilesAt = (
  projectDir: string,
  slug: string,
  title: string,
  compositionId: string,
  localScenesSource?: string,
): void => {
  writeJson(
    path.join(projectDir, 'project.json'),
    createCanonicalManifest(slug, title, compositionId),
  );
  writeJson(
    path.join(projectDir, 'script.json'),
    createCanonicalScript(slug, title),
  );
  if (localScenesSource !== undefined) {
    writeText(
      path.join(projectDir, 'scenes', 'index.ts'),
      localScenesSource,
    );
  }
};

const writeCanonicalProject = (
  rootDir: string,
  slug: string,
  compositionId: string,
  options: {localScenesSource?: string} = {},
): {projectDir: string; projectPath: string; scriptPath: string} => {
  const projectDir = path.join(rootDir, 'projects', slug);
  writeCanonicalFilesAt(
    projectDir,
    slug,
    `Project ${slug}`,
    compositionId,
    options.localScenesSource,
  );
  return {
    projectDir,
    projectPath: path.join(projectDir, 'project.json'),
    scriptPath: path.join(projectDir, 'script.json'),
  };
};

const assertLocalSceneError = async (
  projectDir: string,
  pattern: RegExp,
): Promise<void> => {
  await assert.rejects(
    () => loadProjectLocalScenes(projectDir),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Local scene registry/);
      assert.ok(
        error.message.includes(
          path.join(projectDir, 'scenes', 'index.ts'),
        ),
        'error must include project-local scenes/index.ts context',
      );
      assert.match(error.message, pattern);
      return true;
    },
  );
};

test('discovers the existing DemoExplainer project with its local scenes', async () => {
  const result = await discoverProjects(repoRoot);
  const demo = result.valid.find(
    (project) => project.slug === 'demo-explainer',
  );

  assert.ok(demo, 'demo-explainer should be discovered as a valid project');
  if (!demo || demo.planKind !== 'scenePlan') {
    assert.fail('expected demo-explainer to resolve as a legacy scenePlan');
  }

  assert.equal(demo.valid, true);
  assert.equal(demo.project.slug, 'demo-explainer');
  assert.equal(demo.project.scenePlan, 'scene-plan.json');
  assert.equal(demo.scenePlan.scenes.length, 4);
  assert.equal(demo.totalDurationInFrames, 810);
  assert.equal(demo.durationSeconds, 27);
  assert.deepEqual(demo.localSceneIds, [
    'S01Hook',
    'S02Problem',
    'S03Solution',
    'S04Cta',
  ]);
  assert.equal(
    result.invalid.some((project) => project.slug === 'demo-explainer'),
    false,
  );
});

test('discovers a valid canonical temporary project and accepts missing local scenes', async (t) => {
  const tempRoot = createTempRoot(t);
  const {projectDir} = writeCanonicalProject(
    tempRoot,
    'studio-intro',
    'StudioIntro',
  );

  const localScenes = await loadProjectLocalScenes(projectDir);
  assert.deepEqual(localScenes, {});

  const result = await discoverProjects(tempRoot);
  assert.deepEqual(result.invalid, []);
  assert.equal(result.valid.length, 1);

  const discovered = result.valid[0];
  assert.ok(discovered);
  if (!discovered || discovered.planKind !== 'script') {
    assert.fail('expected the canonical project to resolve as a script');
  }

  assert.equal(discovered.slug, 'studio-intro');
  assert.equal(discovered.valid, true);
  assert.equal(discovered.project.slug, 'studio-intro');
  assert.equal(discovered.project.title, 'Project studio-intro');
  assert.equal(discovered.project.compositionId, 'StudioIntro');
  assert.deepEqual(discovered.localSceneIds, []);
  assert.equal(discovered.resolvedPlan.source, 'script');
  assert.equal(discovered.resolvedPlan.scenes.length, 4);
  assert.equal(discovered.totalDurationInFrames, 720);
  assert.equal(discovered.durationSeconds, 24);

  const validation = await validateRegisteredProject(
    'studio-intro',
    tempRoot,
  );
  assert.equal(validation.valid, true);
  if (validation.valid) {
    assert.equal(validation.planKind, 'script');
  }
});

test('loads valid local scene modules and validates registry shape with project context', async (t) => {
  const tempRoot = createTempRoot(t);

  const validDir = path.join(tempRoot, 'projects', 'valid-local-scenes');
  writeText(
    path.join(validDir, 'scenes', 'index.ts'),
    createLocalSceneRegistrySource(['custom-a', 'custom-b']),
  );
  const validScenes = await loadProjectLocalScenes(validDir);
  assert.deepEqual(Object.keys(validScenes), ['custom-a', 'custom-b']);
  assert.equal(typeof validScenes['custom-a'], 'function');
  assert.equal(typeof validScenes['custom-b'], 'function');

  const missingDir = path.join(tempRoot, 'projects', 'missing-local-scenes');
  mkdirSync(missingDir, {recursive: true});
  assert.deepEqual(await loadProjectLocalScenes(missingDir), {});

  const noIndexDir = path.join(tempRoot, 'projects', 'no-index');
  mkdirSync(path.join(noIndexDir, 'scenes'), {recursive: true});
  assert.deepEqual(await loadProjectLocalScenes(noIndexDir), {});

  const cases: Array<{name: string; source: string; pattern: RegExp}> = [
    {
      name: 'array-registry',
      source: 'export const sceneRegistry = [];\n',
      pattern: /plain object/,
    },
    {
      name: 'non-function-value',
      source: 'export const sceneRegistry = {broken: 123};\n',
      pattern: /sceneRegistry\["broken"\] must be a function/,
    },
    {
      name: 'missing-export',
      source: 'export const somethingElse = {};\n',
      pattern: /must export "sceneRegistry"/,
    },
    {
      name: 'load-error',
      source: 'throw new Error("Cannot load local module");\n',
      pattern: /Cannot load local module/,
    },
  ];

  for (const {name, source, pattern} of cases) {
    const projectDir = path.join(tempRoot, 'projects', name);
    writeText(path.join(projectDir, 'scenes', 'index.ts'), source);
    await assertLocalSceneError(projectDir, pattern);
  }
});

test('isolates invalid manifest, plan, and local scene projects during discovery', async (t) => {
  const tempRoot = createTempRoot(t);

  writeCanonicalProject(tempRoot, 'valid-one', 'ValidOneComposition');

  const badManifest = writeCanonicalProject(
    tempRoot,
    'bad-manifest',
    'BadManifestComposition',
  );
  writeJson(badManifest.projectPath, {slug: 'bad-manifest'});

  const badPlan = writeCanonicalProject(
    tempRoot,
    'bad-plan',
    'BadPlanComposition',
  );
  const badScript = createCanonicalScript(
    'bad-plan',
    'Project bad-plan',
  );
  badScript.scenes[0]!.component = 'missing-local-component';
  writeJson(badPlan.scriptPath, badScript);

  writeCanonicalProject(tempRoot, 'bad-scenes-shape', 'BadScenesShape', {
    localScenesSource: 'export const sceneRegistry = {broken: 123};\n',
  });

  writeCanonicalProject(tempRoot, 'bad-scenes-load', 'BadScenesLoad', {
    localScenesSource: 'throw new Error("boom from local scenes");\n',
  });

  const result = await discoverProjects(tempRoot);

  assert.deepEqual(
    result.valid.map((project) => project.slug),
    ['valid-one'],
  );
  assert.deepEqual(
    result.invalid.map((project) => project.slug),
    [
      'bad-manifest',
      'bad-plan',
      'bad-scenes-load',
      'bad-scenes-shape',
    ],
  );

  const errorsFor = (slug: string): string => {
    const entry = result.invalid.find((project) => project.slug === slug);
    assert.ok(entry, `expected invalid project ${slug}`);
    return entry.errors.join('\n');
  };

  const manifestErrors = errorsFor('bad-manifest');
  assert.match(manifestErrors, /project\.json/);
  assert.match(manifestErrors, /compositionId/);

  const planErrors = errorsFor('bad-plan');
  assert.match(planErrors, /script\.json/);
  assert.match(planErrors, /unknown scene component/);
  assert.match(planErrors, /missing-local-component/);

  const shapeErrors = errorsFor('bad-scenes-shape');
  assert.match(shapeErrors, /Failed to discover project "bad-scenes-shape"/);
  assert.match(shapeErrors, /Local scene registry/);
  assert.match(shapeErrors, /sceneRegistry\["broken"\] must be a function/);

  const loadErrors = errorsFor('bad-scenes-load');
  assert.match(loadErrors, /Failed to discover project "bad-scenes-load"/);
  assert.match(loadErrors, /boom from local scenes/);

  const registeredLoadFailure = await validateRegisteredProject(
    'bad-scenes-load',
    tempRoot,
  );
  assert.equal(registeredLoadFailure.valid, false);
  if (!registeredLoadFailure.valid) {
    const joined = registeredLoadFailure.errors.join('\n');
    assert.match(
      joined,
      /^Failed to load project data for "bad-scenes-load":/,
    );
    assert.match(joined, /boom from local scenes/);
  }
});

test('ignores hidden, underscore-prefixed, non-project, and nested directories', async (t) => {
  const tempRoot = createTempRoot(t);
  writeCanonicalProject(tempRoot, 'alpha', 'AlphaComposition');

  const projectsDir = path.join(tempRoot, 'projects');

  writeJson(path.join(projectsDir, '.hidden', 'project.json'), {});
  writeText(
    path.join(projectsDir, '.hidden', 'scenes', 'index.ts'),
    'throw new Error("hidden project must not load");\n',
  );
  writeJson(path.join(projectsDir, '_draft', 'project.json'), {});
  mkdirSync(path.join(projectsDir, 'empty'), {recursive: true});
  writeText(
    path.join(projectsDir, 'not-a-directory.txt'),
    'not a project directory\n',
  );
  writeJson(
    path.join(projectsDir, 'nested', 'deep', 'project.json'),
    createCanonicalManifest('deep', 'Project deep', 'DeepComposition'),
  );

  assert.deepEqual(listProjectFolderSlugs(tempRoot), ['alpha']);

  const result = await discoverProjects(tempRoot);
  assert.deepEqual(
    result.valid.map((project) => project.slug),
    ['alpha'],
  );
  assert.deepEqual(result.invalid, []);

  const rootWithoutProjects = path.join(tempRoot, 'no-projects-here');
  mkdirSync(rootWithoutProjects, {recursive: true});
  assert.deepEqual(listProjectFolderSlugs(rootWithoutProjects), []);
});

test('returns deterministic sorted slug order for folders, valid results, and invalid results', async (t) => {
  const tempRoot = createTempRoot(t);

  writeCanonicalProject(tempRoot, 'zeta', 'ZetaComposition');
  const zBad = writeCanonicalProject(
    tempRoot,
    'z-bad',
    'ZBadComposition',
  );
  writeJson(zBad.projectPath, {slug: 'z-bad'});
  writeCanonicalProject(tempRoot, 'mid', 'MidComposition');
  const aBad = writeCanonicalProject(
    tempRoot,
    'a-bad',
    'ABadComposition',
  );
  writeJson(aBad.projectPath, {slug: 'a-bad'});
  writeCanonicalProject(tempRoot, 'alpha', 'AlphaComposition');

  const expectedSlugs = ['a-bad', 'alpha', 'mid', 'z-bad', 'zeta'];
  assert.deepEqual(listProjectFolderSlugs(tempRoot), expectedSlugs);

  const first = await discoverProjects(tempRoot);
  assert.deepEqual(
    first.valid.map((project) => project.slug),
    ['alpha', 'mid', 'zeta'],
  );
  assert.deepEqual(
    first.invalid.map((project) => project.slug),
    ['a-bad', 'z-bad'],
  );

  const second = await discoverProjects(tempRoot);
  assert.deepEqual(second, first);
});

test('rejects reusable/local scene ID collisions for both canonical and legacy projects', async (t) => {
  const tempRoot = createTempRoot(t);

  writeCanonicalProject(
    tempRoot,
    'canonical-collision',
    'CanonicalCollision',
    {
      localScenesSource: createLocalSceneRegistrySource(['hook']),
    },
  );

  const legacyDir = path.join(
    tempRoot,
    'projects',
    'legacy-collision',
  );
  const legacySceneIds = ['hook', 'S02Problem', 'S03Solution', 'S04Cta'];
  const legacySlots = ['hook', 'problem', 'solution', 'cta'];
  writeJson(path.join(legacyDir, 'project.json'), {
    slug: 'legacy-collision',
    title: 'Project legacy-collision',
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: 'LegacyCollision',
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: 120,
    scenePlan: 'scene-plan.json',
  });
  writeJson(path.join(legacyDir, 'scene-plan.json'), {
    projectSlug: 'legacy-collision',
    template: 'explainer',
    style: 'cinematic-dark',
    scenes: legacySceneIds.map((id, index) => ({
      id,
      slot: legacySlots[index],
      title: `Scene ${index + 1}`,
      startFrame: index * 30,
      durationInFrames: 30,
      props: {label: id},
    })),
  });
  writeText(
    path.join(legacyDir, 'scenes', 'index.ts'),
    createLocalSceneRegistrySource(legacySceneIds),
  );

  const result = await discoverProjects(tempRoot);
  assert.deepEqual(result.valid, []);
  assert.deepEqual(
    result.invalid.map((project) => project.slug),
    ['canonical-collision', 'legacy-collision'],
  );

  for (const slug of ['canonical-collision', 'legacy-collision']) {
    const entry = result.invalid.find((project) => project.slug === slug);
    assert.ok(entry, `expected invalid project ${slug}`);
    const collisionErrors = entry.errors.filter((error) =>
      error.includes('Scene component ID collision'),
    );
    assert.equal(
      collisionErrors.length,
      1,
      `expected one collision diagnostic for ${slug}`,
    );
    assert.match(collisionErrors[0] ?? '', /"hook"/);
    assert.match(
      collisionErrors[0] ?? '',
      /both a reusable scene and a project-local component/,
    );
  }
});

test('excludes every project involved in a duplicate compositionId conflict', async (t) => {
  const tempRoot = createTempRoot(t);

  writeCanonicalProject(tempRoot, 'alpha', 'SharedComposition');
  writeCanonicalProject(tempRoot, 'beta', 'SharedComposition');
  writeCanonicalProject(tempRoot, 'gamma', 'GammaComposition');

  const brokenSharingGamma = writeCanonicalProject(
    tempRoot,
    'broken-sharing-gamma',
    'GammaComposition',
  );
  const brokenScript = createCanonicalScript(
    'broken-sharing-gamma',
    'Project broken-sharing-gamma',
  );
  brokenScript.scenes[0]!.component = 'missing-local-component';
  writeJson(brokenSharingGamma.scriptPath, brokenScript);

  const result = await discoverProjects(tempRoot);

  assert.deepEqual(
    result.valid.map((project) => project.slug),
    ['gamma'],
  );
  assert.deepEqual(
    result.invalid.map((project) => project.slug),
    ['alpha', 'beta', 'broken-sharing-gamma'],
  );

  const expectedMessage =
    'compositionId "SharedComposition" is used by multiple projects: alpha, beta. Composition IDs must be unique across projects.';
  for (const slug of ['alpha', 'beta']) {
    const entry = result.invalid.find((project) => project.slug === slug);
    assert.ok(entry, `expected invalid project ${slug}`);
    assert.deepEqual(entry.errors, [expectedMessage]);
  }

  const gamma = result.valid[0];
  assert.equal(gamma?.project.compositionId, 'GammaComposition');
});

test('validateRegisteredProject lists filesystem project names and rejects path traversal', async (t) => {
  const tempRoot = createTempRoot(t);

  writeCanonicalProject(tempRoot, 'alpha', 'AlphaComposition');
  const beta = writeCanonicalProject(tempRoot, 'beta', 'BetaComposition');
  writeJson(beta.projectPath, {slug: 'beta'});

  writeJson(
    path.join(tempRoot, 'projects', '_draft', 'project.json'),
    {},
  );
  writeJson(
    path.join(tempRoot, 'projects', '.hidden', 'project.json'),
    {},
  );

  const outsideDir = path.join(tempRoot, 'outside');
  writeCanonicalFilesAt(
    outsideDir,
    'outside',
    'Project outside',
    'OutsideComposition',
  );
  writeText(
    path.join(outsideDir, 'scenes', 'index.ts'),
    'throw new Error("OUTSIDE_SENTINEL");\n',
  );

  const unknown = await validateRegisteredProject(
    'no-such-project',
    tempRoot,
  );
  assert.equal(unknown.valid, false);
  if (!unknown.valid) {
    assert.equal(unknown.errors.length, 1);
    assert.equal(
      unknown.errors[0],
      `Unknown project "no-such-project". Registered projects: ${listProjectFolderSlugs(tempRoot).join(', ')}`,
    );
    assert.match(unknown.errors[0] ?? '', /alpha, beta/);
    assert.doesNotMatch(unknown.errors[0] ?? '', /_draft|\.hidden/);
  }

  const traversalCandidates = [
    '../outside',
    '..\\outside',
    '..',
    '.',
    '../projects/alpha',
    'alpha/../alpha',
    'alpha/../../outside',
    path.join(tempRoot, 'outside'),
  ];

  for (const candidate of traversalCandidates) {
    const result = await validateRegisteredProject(candidate, tempRoot);
    assert.equal(result.valid, false, `expected rejection for ${candidate}`);
    if (!result.valid) {
      const joined = result.errors.join('\n');
      assert.match(joined, /^Unknown project "/, candidate);
      assert.match(joined, /Registered projects: /, candidate);
      assert.doesNotMatch(joined, /OUTSIDE_SENTINEL/, candidate);
    }
  }
});
