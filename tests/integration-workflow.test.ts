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
import {fileURLToPath, pathToFileURL} from 'node:url';
import {discoverProjects} from '../scripts/lib/project-discovery';
import {syncProjectsRegistry} from '../scripts/sync-projects';
import {buildProjectRegistry} from '../src/registry/build-project-registry';
import type {GeneratedProject} from '../src/registry/projects.generated';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-integration-'),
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

const createLocalSceneRegistrySource = (ids: readonly string[]): string => {
  return [
    'export const sceneRegistry = {',
    ...ids.map((id) => `  ${JSON.stringify(id)}: () => null,`),
    '};',
    '',
  ].join('\n');
};

type FixtureScript = {
  projectSlug: string;
  title: string;
  template: string;
  style: string;
  scenes: Array<Record<string, unknown>>;
};

const createCanonicalScript = (
  slug: string,
  title: string,
  options: {localComponentId?: string} = {},
): FixtureScript => ({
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
    options.localComponentId
      ? {
          id: 'solution-local',
          component: options.localComponentId,
          slot: 'solution',
          title: 'Solution',
          durationInFrames: 240,
          props: {heading: 'Project-local solution'},
          notes: 'Resolved through the project local scene registry.',
        }
      : {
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

const writeCanonicalProject = (
  rootDir: string,
  slug: string,
  compositionId: string,
  options: {
    localSceneIds?: string[];
    localComponentId?: string;
  } = {},
): {projectDir: string; projectPath: string; scriptPath: string} => {
  const title = `Project ${slug}`;
  const projectDir = path.join(rootDir, 'projects', slug);
  const manifest = {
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
  };
  writeJson(path.join(projectDir, 'project.json'), manifest);
  writeJson(
    path.join(projectDir, 'script.json'),
    createCanonicalScript(slug, title, {
      localComponentId: options.localComponentId,
    }),
  );
  if (options.localSceneIds !== undefined) {
    writeText(
      path.join(projectDir, 'scenes', 'index.ts'),
      createLocalSceneRegistrySource(options.localSceneIds),
    );
  }
  return {
    projectDir,
    projectPath: path.join(projectDir, 'project.json'),
    scriptPath: path.join(projectDir, 'script.json'),
  };
};

const writeLegacyProject = (
  rootDir: string,
  slug: string,
  compositionId: string,
  options: {
    sceneIds: string[];
    localSceneIds?: string[];
    sceneDuration?: number;
  },
): string => {
  const title = `Project ${slug}`;
  const projectDir = path.join(rootDir, 'projects', slug);
  const slots = ['hook', 'problem', 'solution', 'cta'];
  const sceneDuration = options.sceneDuration ?? 30;
  const scenes = options.sceneIds.map((id, index) => ({
    id,
    slot: slots[index] ?? 'cta',
    title: `Scene ${index + 1}`,
    startFrame: index * sceneDuration,
    durationInFrames: sceneDuration,
    props: {label: id},
    ...(index === 0 ? {notes: 'Legacy fixture note.'} : {}),
  }));
  const totalDuration = scenes.reduce(
    (total, scene) => total + scene.durationInFrames,
    0,
  );

  writeJson(path.join(projectDir, 'project.json'), {
    slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId,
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
    createLocalSceneRegistrySource(
      options.localSceneIds ?? options.sceneIds,
    ),
  );
  return projectDir;
};

test('multi-project discovery, sync, and runtime resolution work end to end', async (t) => {
  const tempRoot = createTempRoot(t);

  // Write fixtures deliberately out of sorted order.
  writeLegacyProject(tempRoot, 'gamma-legacy', 'GammaLegacy', {
    sceneIds: ['GammaHook', 'GammaProblem', 'GammaSolution', 'GammaCta'],
  });
  writeJson(
    path.join(tempRoot, 'projects', 'bad-manifest', 'project.json'),
    {slug: 'bad-manifest', title: 'Broken manifest'},
  );
  writeCanonicalProject(tempRoot, 'beta-canonical', 'BetaCanonical');
  writeCanonicalProject(
    tempRoot,
    'dup-two',
    'DuplicateComposition',
  );
  writeCanonicalProject(
    tempRoot,
    'alpha-canonical',
    'AlphaCanonical',
    {
      localSceneIds: ['custom-panel'],
      localComponentId: 'custom-panel',
    },
  );
  writeLegacyProject(tempRoot, 'delta-legacy', 'DeltaLegacy', {
    sceneIds: ['DeltaHook', 'DeltaProblem', 'DeltaSolution', 'DeltaCta'],
    sceneDuration: 45,
  });
  writeCanonicalProject(tempRoot, 'dup-one', 'DuplicateComposition');

  const badComponent = writeCanonicalProject(
    tempRoot,
    'bad-component',
    'BadComponent',
  );
  const badComponentScript = createCanonicalScript(
    'bad-component',
    'Project bad-component',
  );
  badComponentScript.scenes[2] = {
    ...badComponentScript.scenes[2],
    component: 'missing-component',
  };
  writeJson(badComponent.scriptPath, badComponentScript);

  const badLocalScenes = writeCanonicalProject(
    tempRoot,
    'bad-local-scenes',
    'BadLocalScenes',
  );
  writeText(
    path.join(badLocalScenes.projectDir, 'scenes', 'index.ts'),
    'export const sceneRegistry = {broken: 123};\n',
  );

  writeLegacyProject(tempRoot, 'bad-legacy-component', 'BadLegacyComponent', {
    sceneIds: ['BadHook', 'BadProblem', 'BadSolution', 'BadCta'],
    localSceneIds: ['BadHook', 'BadProblem', 'BadSolution'],
  });

  const discovery = await discoverProjects(tempRoot);
  const expectedValidSlugs = [
    'alpha-canonical',
    'beta-canonical',
    'delta-legacy',
    'gamma-legacy',
  ];
  const expectedInvalidSlugs = [
    'bad-component',
    'bad-legacy-component',
    'bad-local-scenes',
    'bad-manifest',
    'dup-one',
    'dup-two',
  ];

  assert.deepEqual(
    discovery.valid.map((project) => project.slug),
    expectedValidSlugs,
  );
  assert.deepEqual(
    discovery.invalid.map((project) => project.slug),
    expectedInvalidSlugs,
  );

  const errorsFor = (slug: string): string => {
    const invalid = discovery.invalid.find(
      (project) => project.slug === slug,
    );
    assert.ok(invalid, `expected invalid project ${slug}`);
    return invalid.errors.join('\n');
  };
  assert.match(errorsFor('bad-manifest'), /project\.json/);
  assert.match(errorsFor('dup-one'), /DuplicateComposition/);
  assert.match(errorsFor('dup-two'), /DuplicateComposition/);
  assert.match(errorsFor('bad-component'), /unknown scene component/);
  assert.match(errorsFor('bad-component'), /missing-component/);
  assert.match(
    errorsFor('bad-local-scenes'),
    /sceneRegistry\["broken"\] must be a function/,
  );
  assert.match(
    errorsFor('bad-legacy-component'),
    /no scene component is registered/,
  );
  assert.match(errorsFor('bad-legacy-component'), /BadCta/);

  const generatedPath = path.join(
    tempRoot,
    'src',
    'registry',
    'projects.generated.ts',
  );
  const firstSync = await syncProjectsRegistry({
    rootDir: tempRoot,
    quiet: true,
  });
  assert.equal(firstSync.exitCode, 0);
  assert.equal(firstSync.generatedFilePath, generatedPath);
  assert.equal(firstSync.stale, true);
  assert.equal(firstSync.wrote, true);
  assert.deepEqual(firstSync.validSlugs, expectedValidSlugs);
  assert.deepEqual(
    firstSync.invalidProjects.map((project) => project.slug),
    expectedInvalidSlugs,
  );

  const generatedSource = readFileSync(generatedPath, 'utf8');
  assert.equal(generatedSource, firstSync.generatedSource);

  const importedSlugs = [
    ...generatedSource.matchAll(/from '\.\.\/\.\.\/projects\/([^/]+)\//g),
  ]
    .map((match) => match[1])
    .filter((slug): slug is string => slug !== undefined);
  assert.deepEqual([...new Set(importedSlugs)], expectedValidSlugs);

  const importIndex = (slug: string): number =>
    generatedSource.indexOf(
      `from '../../projects/${slug}/project.json'`,
    );
  assert.ok(importIndex('alpha-canonical') >= 0);
  assert.ok(importIndex('beta-canonical') > importIndex('alpha-canonical'));
  assert.ok(importIndex('delta-legacy') > importIndex('beta-canonical'));
  assert.ok(importIndex('gamma-legacy') > importIndex('delta-legacy'));

  for (const invalidSlug of expectedInvalidSlugs) {
    assert.equal(
      generatedSource.includes(invalidSlug),
      false,
      `invalid project ${invalidSlug} must be excluded from generated output`,
    );
  }

  assert.ok(
    generatedSource.includes(
      "import alphaCanonicalProject from '../../projects/alpha-canonical/project.json';",
    ),
  );
  assert.ok(
    generatedSource.includes(
      "import alphaCanonicalScript from '../../projects/alpha-canonical/script.json';",
    ),
  );
  assert.ok(
    generatedSource.includes(
      "import {sceneRegistry as alphaCanonicalScenes} from '../../projects/alpha-canonical/scenes';",
    ),
  );
  assert.ok(
    generatedSource.includes(
      "import betaCanonicalScript from '../../projects/beta-canonical/script.json';",
    ),
  );
  assert.equal(
    generatedSource.includes('projects/beta-canonical/scenes'),
    false,
  );
  assert.ok(
    generatedSource.includes(`  'beta-canonical': {
    planKind: 'script',
    manifest: betaCanonicalProject as unknown as CanonicalProjectManifest,
    script: betaCanonicalScript as unknown as ScriptPlan,
    scenes: {},
  },`),
  );
  assert.ok(
    generatedSource.includes(
      "import gammaLegacyScenePlan from '../../projects/gamma-legacy/scene-plan.json';",
    ),
  );
  assert.ok(
    generatedSource.includes(
      "import {sceneRegistry as gammaLegacyScenes} from '../../projects/gamma-legacy/scenes';",
    ),
  );
  assert.ok(
    generatedSource.includes(
      "import deltaLegacyScenePlan from '../../projects/delta-legacy/scene-plan.json';",
    ),
  );
  assert.ok(
    generatedSource.includes(
      "import {sceneRegistry as deltaLegacyScenes} from '../../projects/delta-legacy/scenes';",
    ),
  );

  const secondSync = await syncProjectsRegistry({
    rootDir: tempRoot,
    quiet: true,
  });
  assert.equal(secondSync.exitCode, 0);
  assert.equal(secondSync.stale, false);
  assert.equal(secondSync.wrote, false);
  assert.equal(secondSync.generatedSource, generatedSource);
  assert.equal(readFileSync(generatedPath, 'utf8'), generatedSource);

  const generatedModule = (await import(
    pathToFileURL(generatedPath).href
  )) as {generatedProjects: Record<string, GeneratedProject>};
  const runtimeRegistry = buildProjectRegistry(
    generatedModule.generatedProjects,
  );
  assert.deepEqual(Object.keys(runtimeRegistry), expectedValidSlugs);

  assert.deepEqual(
    Object.fromEntries(
      Object.entries(runtimeRegistry).map(([slug, entry]) => [
        slug,
        entry.manifest.compositionId,
      ]),
    ),
    {
      'alpha-canonical': 'AlphaCanonical',
      'beta-canonical': 'BetaCanonical',
      'delta-legacy': 'DeltaLegacy',
      'gamma-legacy': 'GammaLegacy',
    },
  );

  const alpha = runtimeRegistry['alpha-canonical'];
  assert.ok(alpha);
  assert.equal(alpha.planKind, 'script');
  if (alpha.planKind !== 'script') {
    return;
  }
  assert.deepEqual(
    alpha.resolvedPlan.scenes.map((scene) => scene.component),
    ['hook', 'statistics', 'custom-panel', 'cta'],
  );
  assert.deepEqual(
    alpha.resolvedPlan.scenes.map((scene) => scene.startFrame),
    [0, 150, 330, 570],
  );
  assert.deepEqual(
    alpha.resolvedPlan.scenes.map((scene) => scene.durationInFrames),
    [150, 180, 240, 150],
  );
  assert.equal(alpha.resolvedPlan.scenes[2]?.notes, 'Resolved through the project local scene registry.');
  assert.equal(alpha.scenes['custom-panel'], alpha.components['custom-panel']);
  assert.equal(typeof alpha.components['custom-panel'], 'function');
  assert.equal(typeof alpha.components['hook'], 'function');
  assert.equal(alpha.resolvedPlan.totalDurationInFrames, 720);
  assert.equal(alpha.resolvedPlan.durationSeconds, 24);

  const beta = runtimeRegistry['beta-canonical'];
  assert.ok(beta);
  assert.equal(beta.planKind, 'script');
  if (beta.planKind !== 'script') {
    return;
  }
  assert.deepEqual(beta.scenes, {});
  assert.deepEqual(
    beta.resolvedPlan.scenes.map((scene) => scene.component),
    ['hook', 'statistics', 'comparison', 'cta'],
  );
  assert.equal(beta.resolvedPlan.totalDurationInFrames, 720);
  assert.equal(typeof beta.components['comparison'], 'function');

  const gamma = runtimeRegistry['gamma-legacy'];
  assert.ok(gamma);
  assert.equal(gamma.planKind, 'scenePlan');
  if (gamma.planKind !== 'scenePlan') {
    return;
  }
  assert.equal(
    gamma.scenes,
    generatedModule.generatedProjects['gamma-legacy']?.scenes,
  );
  assert.deepEqual(
    gamma.resolvedPlan.scenes.map((scene) => scene.component),
    ['GammaHook', 'GammaProblem', 'GammaSolution', 'GammaCta'],
  );
  assert.deepEqual(
    gamma.resolvedPlan.scenes.map((scene) => scene.startFrame),
    [0, 30, 60, 90],
  );
  assert.equal(gamma.resolvedPlan.totalDurationInFrames, 120);
  assert.equal(gamma.resolvedPlan.durationSeconds, 4);
  assert.equal(
    gamma.scenes['GammaHook'],
    gamma.components['GammaHook'],
  );

  const delta = runtimeRegistry['delta-legacy'];
  assert.ok(delta);
  assert.equal(delta.planKind, 'scenePlan');
  if (delta.planKind !== 'scenePlan') {
    return;
  }
  assert.deepEqual(
    delta.resolvedPlan.scenes.map((scene) => scene.startFrame),
    [0, 45, 90, 135],
  );
  assert.deepEqual(
    delta.resolvedPlan.scenes.map((scene) => scene.durationInFrames),
    [45, 45, 45, 45],
  );
  assert.equal(delta.resolvedPlan.totalDurationInFrames, 180);
  assert.equal(delta.resolvedPlan.durationSeconds, 6);
  assert.equal(
    delta.resolvedPlan.scenes[0]?.notes,
    'Legacy fixture note.',
  );

  for (const invalidSlug of expectedInvalidSlugs) {
    assert.equal(
      Object.hasOwn(runtimeRegistry, invalidSlug),
      false,
      `invalid project ${invalidSlug} must not be in the runtime registry`,
    );
  }
});

test('multi-project check mode detects stale output without writing', async (t) => {
  const tempRoot = createTempRoot(t);

  writeCanonicalProject(tempRoot, 'check-canonical', 'CheckCanonical');
  writeLegacyProject(tempRoot, 'check-legacy', 'CheckLegacy', {
    sceneIds: ['CheckHook', 'CheckProblem', 'CheckSolution', 'CheckCta'],
  });

  const firstSync = await syncProjectsRegistry({
    rootDir: tempRoot,
    quiet: true,
  });
  assert.equal(firstSync.exitCode, 0);
  assert.equal(firstSync.wrote, true);
  assert.deepEqual(firstSync.validSlugs, [
    'check-canonical',
    'check-legacy',
  ]);
  const generatedPath = firstSync.generatedFilePath;
  const expectedSource = firstSync.generatedSource;
  assert.equal(readFileSync(generatedPath, 'utf8'), expectedSource);

  const upToDateCheck = await syncProjectsRegistry({
    rootDir: tempRoot,
    check: true,
    quiet: true,
  });
  assert.equal(upToDateCheck.exitCode, 0);
  assert.equal(upToDateCheck.stale, false);
  assert.equal(upToDateCheck.wrote, false);

  const staleContent = '// stale generated registry\n';
  writeFileSync(generatedPath, staleContent, 'utf8');

  const staleCheck = await syncProjectsRegistry({
    rootDir: tempRoot,
    check: true,
    quiet: true,
  });
  assert.equal(staleCheck.exitCode, 1);
  assert.equal(staleCheck.stale, true);
  assert.equal(staleCheck.wrote, false);
  assert.equal(readFileSync(generatedPath, 'utf8'), staleContent);

  const repairSync = await syncProjectsRegistry({
    rootDir: tempRoot,
    quiet: true,
  });
  assert.equal(repairSync.exitCode, 0);
  assert.equal(repairSync.stale, true);
  assert.equal(repairSync.wrote, true);
  assert.equal(readFileSync(generatedPath, 'utf8'), expectedSource);

  const repairedCheck = await syncProjectsRegistry({
    rootDir: tempRoot,
    check: true,
    quiet: true,
  });
  assert.equal(repairedCheck.exitCode, 0);
  assert.equal(repairedCheck.stale, false);
});
