import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  REUSABLE_SCENE_IDS,
  reusableSceneRegistry,
  type ReusableSceneId,
} from '../src/registry/scenes';
import {
  resolveScriptToScenePlan,
  validateScriptProjectData,
  type ScriptPlan,
  type ScriptValidationResult,
  type ValidateScriptProjectOptions,
} from '../src/lib/validate-script';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const readJson = <T = unknown>(relativePath: string): T => {
  return JSON.parse(
    readFileSync(path.join(repoRoot, relativePath), 'utf8'),
  ) as T;
};

const projectSchema = readJson<Record<string, unknown>>(
  'contracts/project.schema.json',
);
const scriptSchema = readJson<Record<string, unknown>>(
  'contracts/script.schema.json',
);
const reusableSceneIds: readonly string[] = [...REUSABLE_SCENE_IDS];
const reusableScenePropSchemas: Record<string, Record<string, unknown>> = {};
for (const id of REUSABLE_SCENE_IDS) {
  reusableScenePropSchemas[id] = readJson<Record<string, unknown>>(
    reusableSceneRegistry[id].propsSchemaPath,
  );
}

const validPropsByScene: Record<ReusableSceneId, Record<string, unknown>> = {
  hook: {
    eyebrow: 'AI Video Studio',
    headline: 'A clear hook for the video.',
    support: 'A short supporting line that frames the idea.',
  },
  title: {
    title: 'A clear title card',
  },
  text: {
    heading: 'A clear heading',
    body: 'A short paragraph of supporting body copy.',
  },
  image: {
    src: 'projects/studio-intro/hero.png',
    alt: 'Abstract studio backdrop',
  },
  'split-screen': {
    left: {title: 'Left panel'},
    right: {title: 'Right panel', body: 'Supporting detail.'},
  },
  comparison: {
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
  timeline: {
    heading: 'How it works',
    steps: [
      {label: '01', title: 'Write'},
      {label: '02', title: 'Validate', description: 'Check data before rendering.'},
    ],
  },
  quote: {
    quote: 'The best pipeline is the one you can repeat.',
    attribution: 'AI Video Studio',
  },
  statistics: {
    heading: 'By the numbers',
    stats: [
      {value: '3', label: 'Layers reused'},
      {value: '100%', label: 'Consistent style'},
    ],
  },
  cta: {
    eyebrow: 'The takeaway',
    headline: 'Build once. Re-render anytime.',
    support: 'Keep every scene structured and reusable.',
    action: 'Start with one reusable scene.',
  },
};

const createValidProject = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  slug: 'studio-intro',
  title: 'Reusable Scenes, Repeatable Videos',
  template: 'explainer',
  style: 'cinematic-dark',
  compositionId: 'StudioIntro',
  fps: 30,
  width: 1920,
  height: 1080,
  aspectRatio: '16:9',
  durationInFrames: 720,
  script: 'script.json',
  ...overrides,
});

const createValidScript = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  projectSlug: 'studio-intro',
  title: 'Reusable Scenes, Repeatable Videos',
  template: 'explainer',
  style: 'cinematic-dark',
  scenes: [
    {
      id: 'hook',
      component: 'hook',
      slot: 'hook',
      title: 'Hook',
      durationInFrames: 150,
      props: structuredClone(validPropsByScene.hook),
    },
    {
      id: 'problem-stats',
      component: 'statistics',
      slot: 'problem',
      title: 'Problem',
      durationInFrames: 180,
      props: structuredClone(validPropsByScene.statistics),
    },
    {
      id: 'solution-comparison',
      component: 'comparison',
      slot: 'solution',
      title: 'Solution',
      durationInFrames: 240,
      props: structuredClone(validPropsByScene.comparison),
      notes: 'Reusable comparison over a folded proof beat.',
    },
    {
      id: 'cta',
      component: 'cta',
      slot: 'cta',
      title: 'Call to Action',
      durationInFrames: 150,
      props: structuredClone(validPropsByScene.cta),
    },
  ],
  ...overrides,
});

const getScenes = (
  script: Record<string, unknown>,
): Array<Record<string, unknown>> => {
  return script.scenes as Array<Record<string, unknown>>;
};

type ValidationOverrides = {
  folderSlug?: string;
  localSceneComponentIds?: readonly string[];
  reusableSceneIds?: readonly string[];
  reusableScenePropSchemas?: Readonly<
    Record<string, Record<string, unknown>>
  >;
};

const runValidation = (
  project: unknown,
  script: unknown,
  overrides: ValidationOverrides = {},
): ScriptValidationResult => {
  const options: ValidateScriptProjectOptions = {
    folderSlug: overrides.folderSlug ?? 'studio-intro',
    project,
    script,
    projectSchema,
    scriptSchema,
    reusableSceneIds: overrides.reusableSceneIds ?? reusableSceneIds,
    reusableScenePropSchemas:
      overrides.reusableScenePropSchemas ?? reusableScenePropSchemas,
    localSceneComponentIds: overrides.localSceneComponentIds ?? [],
  };
  return validateScriptProjectData(options);
};

const expectErrors = (
  result: ScriptValidationResult,
  patterns: RegExp[],
): string => {
  assert.equal(result.valid, false);
  if (result.valid) {
    assert.fail('expected validation to fail');
  }
  const joined = result.errors.join('\n');
  for (const pattern of patterns) {
    assert.match(joined, pattern);
  }
  return joined;
};

test('valid canonical script validates and resolves deterministically', () => {
  const project = createValidProject();
  const script = createValidScript();
  const snapshot = structuredClone({project, script});

  const result = runValidation(project, script);

  assert.equal(result.valid, true);
  if (!result.valid) {
    return;
  }

  assert.equal(result.source, 'script');
  assert.equal(result.totalDurationInFrames, 720);
  assert.equal(result.durationSeconds, 24);
  assert.equal(result.project.slug, 'studio-intro');
  assert.equal(result.project.script, 'script.json');

  assert.equal(result.resolvedPlan.source, 'script');
  assert.equal(result.resolvedPlan.projectSlug, 'studio-intro');
  assert.equal(result.resolvedPlan.title, 'Reusable Scenes, Repeatable Videos');
  assert.equal(result.resolvedPlan.template, 'explainer');
  assert.equal(result.resolvedPlan.style, 'cinematic-dark');
  assert.equal(result.resolvedPlan.fps, 30);
  assert.equal(result.resolvedPlan.totalDurationInFrames, 720);
  assert.equal(result.resolvedPlan.durationSeconds, 24);
  assert.deepEqual(
    result.resolvedPlan.scenes.map((scene) => scene.startFrame),
    [0, 150, 330, 570],
  );
  assert.deepEqual(
    result.resolvedPlan.scenes.map((scene) => scene.id),
    ['hook', 'problem-stats', 'solution-comparison', 'cta'],
  );
  assert.deepEqual(
    result.resolvedPlan.scenes.map((scene) => scene.component),
    ['hook', 'statistics', 'comparison', 'cta'],
  );
  assert.equal(
    result.resolvedPlan.scenes[2]?.notes,
    'Reusable comparison over a folded proof beat.',
  );
  assert.deepEqual(
    result.resolvedPlan.scenes[1]?.props,
    validPropsByScene.statistics,
  );

  assert.deepEqual({project, script}, snapshot, 'inputs must not be mutated');

  const second = runValidation(project, script);
  assert.equal(second.valid, true);
  if (second.valid) {
    assert.deepEqual(second.resolvedPlan, result.resolvedPlan);
  }
});

test('resolveScriptToScenePlan handles fps, is pure, and surfaces timing errors', () => {
  const script = createValidScript() as unknown as ScriptPlan;
  const snapshot = structuredClone(script);

  const at60 = resolveScriptToScenePlan(script, 60);
  assert.equal(at60.durationSeconds, 12);
  assert.deepEqual(
    at60.scenes.map((scene) => scene.startFrame),
    [0, 150, 330, 570],
  );

  resolveScriptToScenePlan(script, 30);
  assert.deepEqual(script, snapshot);

  const firstScene = script.scenes[0]!;
  assert.throws(
    () =>
      resolveScriptToScenePlan(
        {...script, scenes: [{...firstScene, durationInFrames: 0}]},
        30,
      ),
    /durationInFrames/,
  );
  assert.throws(
    () =>
      resolveScriptToScenePlan(
        {...script, scenes: [{...firstScene, durationInFrames: 1.5}]},
        30,
      ),
    /durationInFrames/,
  );
  assert.throws(() => resolveScriptToScenePlan(script, 0), /fps/);
});

test('every registry-derived reusable scene validates its own props schema', () => {
  const slotCycle = [
    'hook',
    'problem',
    'solution',
    'cta',
    'proof',
    'problem',
    'solution',
    'proof',
    'proof',
    'cta',
  ] as const;

  const allScenes = REUSABLE_SCENE_IDS.map((id, index) => ({
    id: `scene-${index}-${id}`,
    component: id,
    slot: slotCycle[index] ?? 'proof',
    title: `Scene ${id}`,
    durationInFrames: 30,
    props: structuredClone(validPropsByScene[id]),
  }));

  const project = createValidProject({durationInFrames: 300});
  const script = createValidScript({scenes: allScenes});
  const result = runValidation(project, script);

  assert.equal(result.valid, true);
  if (result.valid) {
    assert.deepEqual(
      result.resolvedPlan.scenes.map((scene) => scene.startFrame),
      [0, 30, 60, 90, 120, 150, 180, 210, 240, 270],
    );
    assert.deepEqual(
      result.resolvedPlan.scenes.map((scene) => scene.component),
      [...REUSABLE_SCENE_IDS],
    );
  }

  for (const id of REUSABLE_SCENE_IDS) {
    const sceneIndex = REUSABLE_SCENE_IDS.indexOf(id);
    const mutatedScenes = allScenes.map((scene) =>
      scene.component === id ? {...scene, props: {unexpected: true}} : scene,
    );
    const invalid = runValidation(
      project,
      createValidScript({scenes: mutatedScenes}),
    );
    const joined = expectErrors(invalid, [
      /\/props/,
      new RegExp(`component "${id}"`),
    ]);
    assert.match(joined, new RegExp(`scene\\[${sceneIndex}\\]`));
  }
});

test('script schema errors include JSON paths and scene context', () => {
  const missingTitle = createValidScript();
  delete missingTitle.title;
  expectErrors(runValidation(createValidProject(), missingTitle), [
    /script\.json \//,
    /title/,
  ]);

  const missingSceneTitle = createValidScript();
  delete getScenes(missingSceneTitle)[1]!.title;
  expectErrors(runValidation(createValidProject(), missingSceneTitle), [
    /\/scenes\/1\b/,
    /required property 'title'/,
    /scene\[1\] "problem-stats"/,
  ]);

  const missingProps = createValidScript();
  delete getScenes(missingProps)[2]!.props;
  expectErrors(runValidation(createValidProject(), missingProps), [
    /\/scenes\/2/,
    /props/,
    /scene\[2\] "solution-comparison"/,
  ]);

  const withStartFrame = createValidScript();
  getScenes(withStartFrame)[0]!.startFrame = 0;
  expectErrors(runValidation(createValidProject(), withStartFrame), [
    /\/scenes\/0/,
    /startFrame/,
    /scene\[0\] "hook"/,
  ]);

  expectErrors(
    runValidation(createValidProject(), createValidScript({scenes: []})),
    [/\/scenes/, /fewer than 1 items|must NOT have fewer than 1 items/],
  );

  const badProps = createValidScript();
  getScenes(badProps)[0]!.props = [];
  expectErrors(runValidation(createValidProject(), badProps), [
    /\/scenes\/0\/props/,
    /object/,
    /scene\[0\] "hook"/,
  ]);

  for (const duration of [0, -1, 1.5, '150']) {
    const badDuration = createValidScript();
    getScenes(badDuration)[0]!.durationInFrames = duration;
    expectErrors(runValidation(createValidProject(), badDuration), [
      /\/scenes\/0\/durationInFrames/,
      /scene\[0\] "hook"/,
    ]);
  }

  const extraTopLevel = createValidScript({unexpected: true});
  expectErrors(runValidation(createValidProject(), extraTopLevel), [
    /script\.json \//,
    /unexpected/,
  ]);
});

test('semantic checks enforce metadata, slots, and required coverage', () => {
  expectErrors(
    runValidation(
      createValidProject({slug: 'other-project'}),
      createValidScript(),
    ),
    [/project\.json: slug "other-project" must match the project folder "studio-intro"/],
  );

  expectErrors(
    runValidation(
      createValidProject(),
      createValidScript({projectSlug: 'other-project'}),
    ),
    [/script\.json: projectSlug "other-project" must match project\.json slug "studio-intro"/],
  );

  expectErrors(
    runValidation(
      createValidProject(),
      createValidScript({title: 'A different title'}),
    ),
    [/script\.json: title "A different title" must match project\.json title/],
  );

  expectErrors(
    runValidation(
      createValidProject(),
      createValidScript({template: 'other-template'}),
    ),
    [/script\.json: template "other-template" must match project\.json template/],
  );

  expectErrors(
    runValidation(
      createValidProject(),
      createValidScript({style: 'other-style'}),
    ),
    [/script\.json: style "other-style" must match project\.json style/],
  );

  const unknownSlot = createValidScript();
  getScenes(unknownSlot)[1]!.slot = 'benefits';
  expectErrors(runValidation(createValidProject(), unknownSlot), [
    /\/scenes\/1\/slot/,
    /scene\[1\] "problem-stats"/,
    /unknown template slot "benefits"/,
    /Allowed slots for template "explainer": hook, problem, solution, proof, cta/,
  ]);

  const duplicateId = createValidScript();
  getScenes(duplicateId)[1]!.id = 'hook';
  expectErrors(runValidation(createValidProject(), duplicateId), [
    /\/scenes\/1\/id/,
    /duplicate scene id "hook"/,
  ]);

  const missingRequiredSlot = createValidScript();
  const scenes = getScenes(missingRequiredSlot);
  missingRequiredSlot.scenes = scenes.filter((scene) => scene.slot !== 'cta');
  expectErrors(
    runValidation(
      createValidProject({durationInFrames: 570}),
      missingRequiredSlot,
    ),
    [/required template slot "cta" is not covered by any scene/],
  );
});

test('component validation uses reusable registry IDs plus explicit local allowlist and rejects collisions', () => {
  const unknownComponent = createValidScript();
  getScenes(unknownComponent)[1]!.component = 'carousel';
  const unknownJoined = expectErrors(
    runValidation(createValidProject(), unknownComponent),
    [
      /\/scenes\/1\/component/,
      /scene\[1\] "problem-stats"/,
      /unknown scene component "carousel"/,
      new RegExp(`Reusable scenes: ${REUSABLE_SCENE_IDS.join(', ')}`),
      /Local scenes: none/,
    ],
  );
  assert.match(unknownJoined, /hook, title, text, image/);

  const customScript = createValidScript();
  const customScene = getScenes(customScript)[1]!;
  customScene.component = 'custom-testimonial';
  customScene.props = {anything: 'goes'};

  expectErrors(runValidation(createValidProject(), customScript), [
    /unknown scene component "custom-testimonial"/,
    /Local scenes: none/,
  ]);

  const allowed = runValidation(
    createValidProject(),
    structuredClone(customScript),
    {localSceneComponentIds: ['custom-testimonial']},
  );
  assert.equal(allowed.valid, true);
  if (allowed.valid) {
    assert.equal(
      allowed.resolvedPlan.scenes[1]?.component,
      'custom-testimonial',
    );
    assert.deepEqual(allowed.resolvedPlan.scenes[1]?.props, {
      anything: 'goes',
    });
  }

  const collisionScript = createValidScript();
  const collisionScene = getScenes(collisionScript)[1]!;
  collisionScene.component = 'custom-testimonial';
  collisionScene.props = {};
  const collision = runValidation(
    createValidProject(),
    collisionScript,
    {localSceneComponentIds: ['custom-testimonial', 'hook']},
  );
  expectErrors(collision, [
    /Scene component ID collision: "hook" is defined as both a reusable scene and a project-local component/,
  ]);
});

test('props validation reports precise scene-aware paths for missing, invalid, and extra props', () => {
  const hook = createValidScript();
  delete (getScenes(hook)[0]!.props as Record<string, unknown>).headline;
  expectErrors(runValidation(createValidProject(), hook), [
    /\/scenes\/0\/props/,
    /headline/,
    /scene\[0\] "hook", component "hook"/,
  ]);

  const stats = createValidScript();
  const statsProps = getScenes(stats)[1]!.props as {
    stats: Array<{value: unknown; label: string}>;
  };
  statsProps.stats[0]!.value = 42;
  const statsJoined = expectErrors(runValidation(createValidProject(), stats), [
    /\/scenes\/1\/props\/stats\/0\/value/,
    /must be string/,
    /scene\[1\] "problem-stats", component "statistics"/,
  ]);

  const statsAgain = runValidation(createValidProject(), stats);
  if (!statsAgain.valid) {
    assert.deepEqual(
      statsJoined.split('\n'),
      statsAgain.errors.join('\n').split('\n'),
      'error ordering must be deterministic',
    );
  }

  const extraProp = createValidScript();
  (getScenes(extraProp)[1]!.props as Record<string, unknown>).extra = true;
  expectErrors(runValidation(createValidProject(), extraProp), [
    /\/scenes\/1\/props/,
    /must NOT have additional properties/,
    /"extra"/,
    /component "statistics"/,
  ]);

  const comparison = createValidScript();
  const comparisonProps = getScenes(comparison)[2]!.props as {
    left: {points: string[]};
  };
  comparisonProps.left.points = ['Only one point'];
  expectErrors(runValidation(createValidProject(), comparison), [
    /\/scenes\/2\/props\/left\/points/,
    /fewer than 2 items|must NOT have fewer than 2 items/,
    /scene\[2\] "solution-comparison", component "comparison"/,
  ]);

  for (const src of [
    'https://example.com/hero.png',
    'projects/studio-intro/../secret.png',
  ]) {
    const imageScript = createValidScript();
    const imageScene = getScenes(imageScript)[2]!;
    imageScene.component = 'image';
    imageScene.props = {src, alt: 'Hero image'};
    expectErrors(runValidation(createValidProject(), imageScript), [
      /\/scenes\/2\/props\/src/,
      /must match pattern/,
      /scene\[2\] "solution-comparison", component "image"/,
    ]);
  }
});

test('missing, non-object, and uncompilable reusable props schemas fail closed', () => {
  const missingSchemas = {...reusableScenePropSchemas};
  delete missingSchemas.statistics;
  expectErrors(
    runValidation(createValidProject(), createValidScript(), {
      reusableScenePropSchemas: missingSchemas,
    }),
    [
      /Scene catalog configuration error: props schema for reusable scene "statistics" is missing\./,
    ],
  );

  const nonObjectSchemas = {
    ...reusableScenePropSchemas,
    quote: [] as unknown as Record<string, unknown>,
  };
  expectErrors(
    runValidation(createValidProject(), createValidScript(), {
      reusableScenePropSchemas: nonObjectSchemas,
    }),
    [
      /Scene catalog configuration error: props schema for reusable scene "quote" must be a JSON object\./,
    ],
  );

  const uncompilableSchemas = {
    ...reusableScenePropSchemas,
    quote: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'not-a-valid-json-schema-type',
    },
  };
  expectErrors(
    runValidation(createValidProject(), createValidScript(), {
      reusableScenePropSchemas: uncompilableSchemas,
    }),
    [
      /Scene catalog configuration error: props schema for reusable scene "quote" failed to compile:/,
    ],
  );
});

test('timing validation enforces duration equality and boundary values', () => {
  expectErrors(
    runValidation(
      createValidProject({durationInFrames: 800}),
      createValidScript(),
    ),
    [
      /project\.json \/durationInFrames: 800 must equal the resolved script total of 720 frames \(150 \+ 180 \+ 240 \+ 150\)\./,
    ],
  );

  const singleFrameScript = createValidScript();
  for (const scene of getScenes(singleFrameScript)) {
    scene.durationInFrames = 1;
  }
  const singleFrame = runValidation(
    createValidProject({durationInFrames: 4}),
    singleFrameScript,
  );
  assert.equal(singleFrame.valid, true);
  if (singleFrame.valid) {
    assert.deepEqual(
      singleFrame.resolvedPlan.scenes.map((scene) => scene.startFrame),
      [0, 1, 2, 3],
    );
    assert.equal(singleFrame.totalDurationInFrames, 4);
    assert.equal(singleFrame.durationSeconds, 4 / 30);
  }

  const at60 = runValidation(
    createValidProject({fps: 60}),
    createValidScript(),
  );
  assert.equal(at60.valid, true);
  if (at60.valid) {
    assert.equal(at60.durationSeconds, 12);
  }

  const at24 = runValidation(
    createValidProject({fps: 24}),
    createValidScript(),
  );
  assert.equal(at24.valid, true);
  if (at24.valid) {
    assert.equal(at24.durationSeconds, 30);
  }

  const legacyProject = createValidProject();
  delete legacyProject.script;
  legacyProject.scenePlan = 'scene-plan.json';
  expectErrors(runValidation(legacyProject, createValidScript()), [
    /expected a canonical manifest with a "script" pointer, found a legacy "scenePlan" pointer/,
  ]);

  const bothPointers = createValidProject({scenePlan: 'scene-plan.json'});
  expectErrors(runValidation(bothPointers, createValidScript()), [
    /project\.json/,
    /oneOf|exactly one/,
  ]);
});
