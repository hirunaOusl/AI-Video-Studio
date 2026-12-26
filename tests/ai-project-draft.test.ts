import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  buildProjectDraft,
  DEFAULT_PROJECT_ASPECT_RATIO,
  DEFAULT_PROJECT_FPS,
  DEFAULT_PROJECT_HEIGHT,
  DEFAULT_PROJECT_WIDTH,
  PROJECT_DRAFT_SCHEMA_VERSION,
  serializeCanonicalDraftJson,
  type ProjectMetadataInput,
  type ValidatedScriptGeneration,
} from '../scripts/lib/ai/project-draft';
import {buildSceneCatalogContext} from '../scripts/lib/ai/scene-catalog-context';
import {
  validateGeneratedScript,
} from '../scripts/lib/ai/validate-script-output';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const context = buildSceneCatalogContext(repoRoot);

const projectIdentity = {
  slug: 'studio-intro',
  title: 'Reusable Scenes, Repeatable Videos',
  template: 'explainer',
  style: 'cinematic-dark',
};

const validPropsByScene = {
  hook: {
    eyebrow: 'AI Video Studio',
    headline: 'A clear hook for the video.',
    support: 'A short supporting line that frames the idea.',
  },
  statistics: {
    heading: 'By the numbers',
    stats: [
      {value: '3', label: 'Layers reused'},
      {value: '100%', label: 'Consistent style'},
    ],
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
  cta: {
    eyebrow: 'The takeaway',
    headline: 'Build once. Re-render anytime.',
    support: 'Keep every scene structured and reusable.',
    action: 'Start with one reusable scene.',
  },
};

const createValidScript = (
  slug: string,
  title: string,
): Record<string, unknown> => ({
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
});

const createGeneration = (
  slug = projectIdentity.slug,
  title = projectIdentity.title,
): ValidatedScriptGeneration => {
  const validation = validateGeneratedScript({
    script: createValidScript(slug, title),
    project: {
      slug,
      title,
      template: 'explainer',
      style: 'cinematic-dark',
    },
    context,
  });
  if (!validation.valid) {
    assert.fail(validation.errors.join('\n'));
  }
  return {
    valid: true,
    source: 'script',
    project: validation.project,
    script: validation.script,
    resolvedPlan: validation.resolvedPlan,
    totalDurationInFrames: validation.totalDurationInFrames,
    durationSeconds: validation.durationSeconds,
    attempts: 1,
    repairAttempts: 0,
  };
};

const sampleDraft = () =>
  buildProjectDraft({
    metadata: {slug: projectIdentity.slug},
    generation: createGeneration(),
    context,
  });

const getThrown = (callback: () => unknown): unknown => {
  try {
    callback();
  } catch (error) {
    return error;
  }
  assert.fail('expected function to throw');
};

const expectDraftError = (
  callback: () => unknown,
  pattern: RegExp,
): Error => {
  const error = getThrown(callback);
  assert.ok(error instanceof Error);
  assert.match(error.message, pattern);
  return error;
};

const reverseObjectKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(reverseObjectKeys);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).reverse();
    const result: Record<string, unknown> = {};
    for (const [key, item] of entries) {
      result[key] = reverseObjectKeys(item);
    }
    return result;
  }
  return value;
};

test('builds a complete draft with documented metadata defaults', () => {
  const draft = sampleDraft();

  assert.deepEqual(draft.metadata, {
    schemaVersion: PROJECT_DRAFT_SCHEMA_VERSION,
    slug: 'studio-intro',
    title: projectIdentity.title,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: 'StudioIntro',
    fps: DEFAULT_PROJECT_FPS,
    width: DEFAULT_PROJECT_WIDTH,
    height: DEFAULT_PROJECT_HEIGHT,
    aspectRatio: DEFAULT_PROJECT_ASPECT_RATIO,
    durationInFrames: 720,
    durationSeconds: 24,
    sceneCount: 4,
  });

  assert.deepEqual(draft.project, {
    slug: 'studio-intro',
    title: projectIdentity.title,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId: 'StudioIntro',
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: 720,
    script: 'script.json',
  });
  assert.deepEqual(Object.keys(draft.project).sort(), [
    'aspectRatio',
    'compositionId',
    'durationInFrames',
    'fps',
    'height',
    'script',
    'slug',
    'style',
    'template',
    'title',
    'width',
  ]);
  assert.equal(draft.script.projectSlug, 'studio-intro');
  assert.equal(draft.script.scenes.length, 4);
  assert.deepEqual(JSON.parse(draft.files.projectJson), draft.project);
  assert.deepEqual(JSON.parse(draft.files.scriptJson), draft.script);

  const draftFile = JSON.parse(draft.files.draftJson) as Record<
    string,
    unknown
  >;
  assert.equal(draftFile.draftId, draft.draftId);
  assert.equal(draftFile.schemaVersion, 1);
  assert.equal(draftFile.slug, 'studio-intro');
  assert.deepEqual(draftFile.files, {
    'project.json': draft.hashes.projectJson,
    'script.json': draft.hashes.scriptJson,
  });
  assert.deepEqual(draftFile.validation, {
    valid: true,
    sceneCount: 4,
    totalDurationInFrames: 720,
    durationSeconds: 24,
  });
});

test('supports explicit metadata overrides and computes duration from the resolved plan', () => {
  const generation = createGeneration();
  const draft = buildProjectDraft({
    metadata: {
      slug: 'studio-intro',
      title: projectIdentity.title,
      template: 'explainer',
      style: 'cinematic-dark',
      compositionId: 'CustomComposition',
      fps: 24,
      width: 1280,
      height: 720,
      aspectRatio: '16:9',
    },
    generation: {...generation, totalDurationInFrames: 999},
    context,
  });

  assert.equal(draft.project.compositionId, 'CustomComposition');
  assert.equal(draft.project.fps, 24);
  assert.equal(draft.project.width, 1280);
  assert.equal(draft.project.height, 720);
  assert.equal(draft.project.durationInFrames, 720);
  assert.equal(draft.metadata.durationInFrames, 720);
  assert.equal(draft.metadata.durationSeconds, 30);
  assert.equal(draft.script.scenes.length, 4);
});

test('rejects invalid slug patterns, unsafe characters, and traversal', () => {
  const generation = createGeneration();

  const unsafeSlugs = [
    '../escape',
    'a/b',
    'a\\b',
    'C:drive',
    '..',
    '.',
    'studio\0intro',
    ' studio-intro',
    'studio-intro ',
  ];
  for (const slug of unsafeSlugs) {
    expectDraftError(
      () =>
        buildProjectDraft({
          metadata: {slug},
          generation,
          context,
        }),
      /slug.*unsafe path|traversal|whitespace/i,
    );
  }

  const invalidPatterns = [
    '',
    'Studio-Intro',
    'studio_intro',
    'studio intro',
    'studio.intro',
    'studio--intro',
    '-studio',
    'studio-',
    'stüdiö',
  ];
  for (const slug of invalidPatterns) {
    expectDraftError(
      () =>
        buildProjectDraft({
          metadata: {slug},
          generation,
          context,
        }),
      /slug/i,
    );
  }
});

test('rejects Windows reserved device names in slugs', () => {
  const generation = createGeneration();
  const reservedNames = [
    'con',
    'prn',
    'aux',
    'nul',
    'com1',
    'com9',
    'lpt1',
    'lpt9',
    'CON',
    'NUL',
  ];

  for (const slug of reservedNames) {
    expectDraftError(
      () =>
        buildProjectDraft({
          metadata: {slug},
          generation,
          context,
        }),
      /reserved device name/i,
    );
  }
});

test('validates template, style, and metadata consistency against registries/contracts', () => {
  const generation = createGeneration();

  expectDraftError(
    () =>
      buildProjectDraft({
        metadata: {slug: 'studio-intro', template: 'missing-template'},
        generation,
        context,
      }),
    /template/,
  );

  expectDraftError(
    () =>
      buildProjectDraft({
        metadata: {slug: 'studio-intro', style: 'missing-style'},
        generation,
        context,
      }),
    /style/,
  );

  expectDraftError(
    () =>
      buildProjectDraft({
        metadata: {slug: 'studio-intro', title: 'Different title'},
        generation,
        context,
      }),
    /title/,
  );

  expectDraftError(
    () =>
      buildProjectDraft({
        metadata: {slug: 'other-slug'},
        generation,
        context,
      }),
    /projectSlug|slug/i,
  );
});

test('derives deterministic valid composition IDs from slugs and rejects invalid IDs', () => {
  const cases: Array<{slug: string; expected: string}> = [
    {slug: 'studio-intro', expected: 'StudioIntro'},
    {slug: 'a-1', expected: 'A1'},
    {slug: '1-demo', expected: 'Project1Demo'},
    {slug: 'my-2nd-video', expected: 'My2ndVideo'},
    {slug: 'x', expected: 'X'},
  ];

  for (const testCase of cases) {
    const title = `Project ${testCase.slug}`;
    const draft = buildProjectDraft({
      metadata: {slug: testCase.slug},
      generation: createGeneration(testCase.slug, title),
      context,
    });
    assert.equal(draft.project.compositionId, testCase.expected);
  }

  const generation = createGeneration();
  for (const compositionId of [
    '',
    'lowercase',
    '1StartsDigit',
    'Has space',
    'Has-Hyphen',
    'A_B',
    'Äbc',
  ]) {
    expectDraftError(
      () =>
        buildProjectDraft({
          metadata: {slug: 'studio-intro', compositionId},
          generation,
          context,
        }),
      /Composition ID/i,
    );
  }
});

test('rejects duplicate composition IDs and existing project slug collisions', () => {
  const generation = createGeneration();

  expectDraftError(
    () =>
      buildProjectDraft({
        metadata: {slug: 'studio-intro'},
        generation,
        context,
        existingProjects: [
          {slug: 'other-project', compositionId: 'StudioIntro'},
        ],
      }),
    /Composition ID "StudioIntro".*other-project/,
  );

  expectDraftError(
    () =>
      buildProjectDraft({
        metadata: {slug: 'studio-intro', compositionId: 'CustomComposition'},
        generation,
        context,
        existingProjects: [
          {slug: 'other-project', compositionId: 'CustomComposition'},
        ],
      }),
    /Composition ID "CustomComposition".*other-project/,
  );

  expectDraftError(
    () =>
      buildProjectDraft({
        metadata: {slug: 'studio-intro'},
        generation,
        context,
        existingProjects: [
          {slug: 'studio-intro', compositionId: 'OtherComposition'},
        ],
      }),
    /slug "studio-intro".*already used/i,
  );

  const draft = buildProjectDraft({
    metadata: {slug: 'studio-intro'},
    generation,
    context,
    existingProjects: [
      {slug: 'other-project', compositionId: 'OtherComposition'},
    ],
  });
  assert.equal(draft.project.compositionId, 'StudioIntro');
});

test('rejects invalid dimensions, frame rates, and aspect ratios', () => {
  const generation = createGeneration();

  const cases: Array<{
    label: string;
    metadata: Partial<ProjectMetadataInput>;
    pattern: RegExp;
  }> = [
    {label: 'fps zero', metadata: {fps: 0}, pattern: /fps/},
    {label: 'fps too high', metadata: {fps: 61}, pattern: /fps/},
    {label: 'fps fractional', metadata: {fps: 30.5}, pattern: /fps/},
    {label: 'width too small', metadata: {width: 319}, pattern: /width/},
    {label: 'width too large', metadata: {width: 3841}, pattern: /width/},
    {label: 'width fractional', metadata: {width: 1280.5}, pattern: /width/},
    {label: 'height too small', metadata: {height: 319}, pattern: /height/},
    {label: 'height too large', metadata: {height: 3841}, pattern: /height/},
    {
      label: 'aspect ratio enum',
      metadata: {aspectRatio: '4:3'},
      pattern: /aspectRatio/,
    },
    {
      label: 'template unsupported aspect ratio',
      metadata: {aspectRatio: '9:16'},
      pattern: /aspect ratio/,
    },
  ];

  for (const testCase of cases) {
    expectDraftError(
      () =>
        buildProjectDraft({
          metadata: {slug: 'studio-intro', ...testCase.metadata},
          generation,
          context,
        }),
      testCase.pattern,
    );
  }
});

test('rejects resolved-plan duration inconsistencies', () => {
  const generation = createGeneration();
  const inconsistentGeneration: ValidatedScriptGeneration = {
    ...generation,
    resolvedPlan: {
      ...generation.resolvedPlan,
      totalDurationInFrames: 999,
    },
  };

  expectDraftError(
    () =>
      buildProjectDraft({
        metadata: {slug: 'studio-intro'},
        generation: inconsistentGeneration,
        context,
      }),
    /durationInFrames|resolved script total/i,
  );
});

test('produces deterministic canonical JSON, SHA-256 hashes, and draft IDs', () => {
  const generation = createGeneration();
  const draftA = buildProjectDraft({
    metadata: {slug: 'studio-intro'},
    generation,
    context,
  });
  const draftB = buildProjectDraft({
    metadata: {slug: 'studio-intro'},
    generation,
    context,
  });

  assert.deepEqual(draftA, draftB);
  assert.equal(draftA.files.projectJson, draftB.files.projectJson);
  assert.equal(draftA.files.scriptJson, draftB.files.scriptJson);
  assert.equal(draftA.files.draftJson, draftB.files.draftJson);
  assert.equal(draftA.draftId, draftB.draftId);

  assert.match(draftA.hashes.projectJson, /^[0-9a-f]{64}$/);
  assert.match(draftA.hashes.scriptJson, /^[0-9a-f]{64}$/);
  assert.match(draftA.draftId, /^[0-9a-f]{64}$/);
  assert.equal(
    draftA.hashes.projectJson,
    createHash('sha256').update(draftA.files.projectJson, 'utf8').digest('hex'),
  );
  assert.equal(
    draftA.hashes.scriptJson,
    createHash('sha256').update(draftA.files.scriptJson, 'utf8').digest('hex'),
  );
  assert.equal(draftA.files.projectJson.endsWith('\n'), true);
  assert.equal(draftA.files.scriptJson.endsWith('\n'), true);
  assert.equal(draftA.files.draftJson.endsWith('\n'), true);

  const reversedScript = reverseObjectKeys(
    createValidScript(projectIdentity.slug, projectIdentity.title),
  );
  const reversedValidation = validateGeneratedScript({
    script: reversedScript,
    project: projectIdentity,
    context,
  });
  assert.equal(reversedValidation.valid, true);
  if (!reversedValidation.valid) {
    return;
  }
  const reorderedGeneration: ValidatedScriptGeneration = {
    ...generation,
    script: reversedValidation.script,
  };
  const draftC = buildProjectDraft({
    metadata: {slug: 'studio-intro'},
    generation: reorderedGeneration,
    context,
  });
  assert.equal(draftC.files.projectJson, draftA.files.projectJson);
  assert.equal(draftC.files.scriptJson, draftA.files.scriptJson);
  assert.equal(draftC.draftId, draftA.draftId);

  const changedMetadataDraft = buildProjectDraft({
    metadata: {slug: 'studio-intro', fps: 24},
    generation,
    context,
  });
  assert.notEqual(changedMetadataDraft.draftId, draftA.draftId);
  assert.notEqual(
    changedMetadataDraft.hashes.projectJson,
    draftA.hashes.projectJson,
  );
  assert.equal(
    changedMetadataDraft.hashes.scriptJson,
    draftA.hashes.scriptJson,
  );
});

test('canonical serialization preserves own __proto__ keys safely and deterministically', () => {
  const topLevelInput = JSON.parse(
    '{"__proto__":{"polluted":true},"slug":"studio-intro","alpha":[3,2,1]}',
  ) as Record<string, unknown>;
  assert.equal(Object.hasOwn(topLevelInput, '__proto__'), true);

  const serializedTop = serializeCanonicalDraftJson(topLevelInput);
  const serializedTopAgain = serializeCanonicalDraftJson(topLevelInput);
  assert.equal(serializedTop, serializedTopAgain);
  assert.equal(
    serializedTop,
    [
      '{',
      '  "__proto__": {',
      '    "polluted": true',
      '  },',
      '  "alpha": [',
      '    3,',
      '    2,',
      '    1',
      '  ],',
      '  "slug": "studio-intro"',
      '}',
      '',
    ].join('\n'),
  );

  const parsedTop = JSON.parse(serializedTop) as Record<string, unknown>;
  assert.equal(Object.hasOwn(parsedTop, '__proto__'), true);
  assert.deepEqual(parsedTop.__proto__, {polluted: true});
  assert.equal(Object.getPrototypeOf(parsedTop), Object.prototype);
  assert.equal(({} as {polluted?: unknown}).polluted, undefined);

  const nestedInput = JSON.parse(
    '{"outer":{"__proto__":{"nested":true},"ok":"value"},"list":[{"__proto__":[1,2]}]}',
  ) as Record<string, unknown>;
  const serializedNested = serializeCanonicalDraftJson(nestedInput);
  const parsedNested = JSON.parse(serializedNested) as {
    outer: Record<string, unknown>;
    list: Array<Record<string, unknown>>;
  };
  assert.equal(Object.hasOwn(parsedNested.outer, '__proto__'), true);
  assert.deepEqual(parsedNested.outer.__proto__, {nested: true});
  assert.equal(Object.hasOwn(parsedNested.list[0] ?? {}, '__proto__'), true);
  assert.deepEqual(parsedNested.list[0]?.__proto__, [1, 2]);
  assert.equal(Object.getPrototypeOf(parsedNested.outer), Object.prototype);
  assert.equal(({} as {nested?: unknown}).nested, undefined);

  const normalInput = {z: 1, a: {d: 4, b: 2}, m: [3, 1]};
  const normalFirst = serializeCanonicalDraftJson(normalInput);
  const normalSecond = serializeCanonicalDraftJson({
    m: [3, 1],
    a: {b: 2, d: 4},
    z: 1,
  });
  assert.equal(normalFirst, normalSecond);
  assert.equal(
    normalFirst,
    '{\n  "a": {\n    "b": 2,\n    "d": 4\n  },\n  "m": [\n    3,\n    1\n  ],\n  "z": 1\n}\n',
  );
  assert.equal(Object.getPrototypeOf(JSON.parse(normalFirst)), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty('polluted'), false);
});

test('rejects AI scripts with unexpected own __proto__ properties through schema validation', () => {
  const generation = createGeneration();
  const baseScript = createValidScript(
    projectIdentity.slug,
    projectIdentity.title,
  );

  const topLevelScript = JSON.parse(
    JSON.stringify(baseScript),
  ) as Record<string, unknown>;
  Object.defineProperty(topLevelScript, '__proto__', {
    value: {unexpected: true},
    enumerable: true,
    configurable: true,
    writable: true,
  });
  assert.equal(Object.hasOwn(topLevelScript, '__proto__'), true);

  const topLevelError = expectDraftError(
    () =>
      buildProjectDraft({
        metadata: {slug: projectIdentity.slug},
        generation: {...generation, script: topLevelScript as ValidatedScriptGeneration['script']},
        context,
      }),
    /Invalid project draft metadata or script/,
  );
  assert.match(topLevelError.message, /__proto__|additional properties/i);

  const nestedScript = JSON.parse(
    JSON.stringify(baseScript),
  ) as {scenes: Array<Record<string, unknown>>};
  const hookProps = nestedScript.scenes[0]?.props as Record<string, unknown>;
  Object.defineProperty(hookProps, '__proto__', {
    value: {unexpected: true},
    enumerable: true,
    configurable: true,
    writable: true,
  });
  assert.equal(Object.hasOwn(hookProps, '__proto__'), true);

  const nestedError = expectDraftError(
    () =>
      buildProjectDraft({
        metadata: {slug: projectIdentity.slug},
        generation: {...generation, script: nestedScript as unknown as ValidatedScriptGeneration['script']},
        context,
      }),
    /Invalid project draft metadata or script/,
  );
  assert.match(nestedError.message, /__proto__|additional properties/i);
  assert.equal(({} as {polluted?: unknown}).polluted, undefined);
});

test('never includes sensitive, request, response, or executable source data', () => {
  const generation = createGeneration();
  const secretSentinels = [
    'sk-test-secret-sentinel-12345',
    'Bearer authorization-sentinel',
    'raw-ai-response-sentinel',
    'raw-prompt-sentinel',
    'TOKENROUTER_API_KEY',
  ];

  const generationWithExtras = {
    ...generation,
    apiKey: secretSentinels[0],
    authorization: secretSentinels[1],
    rawResponse: secretSentinels[2],
    prompt: secretSentinels[3],
    envVar: secretSentinels[4],
  } as ValidatedScriptGeneration;
  const metadataWithExtras = {
    slug: 'studio-intro',
    apiKey: secretSentinels[0],
    brief: secretSentinels[3],
    headers: {Authorization: secretSentinels[1]},
  } as ProjectMetadataInput;

  const draft = buildProjectDraft({
    metadata: metadataWithExtras,
    generation: generationWithExtras,
    context,
  });

  const serializedDraft = [
    draft.files.projectJson,
    draft.files.scriptJson,
    draft.files.draftJson,
    JSON.stringify(draft.metadata),
  ].join('\n');
  for (const sentinel of secretSentinels) {
    assert.equal(
      serializedDraft.includes(sentinel),
      false,
      `draft must not include ${sentinel}`,
    );
  }

  assert.deepEqual(
    Object.keys(draft.files).sort(),
    ['draftJson', 'projectJson', 'scriptJson'],
  );
  const draftFile = JSON.parse(draft.files.draftJson) as {
    files?: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(draftFile.files ?? {}).sort(), [
    'project.json',
    'script.json',
  ]);
  assert.equal(
    draft.files.scriptJson.includes('scenes/index.ts'),
    false,
  );

  const allJson = [
    draft.files.projectJson,
    draft.files.scriptJson,
    draft.files.draftJson,
  ];
  for (const content of allJson) {
    assert.equal(
      /\.(?:ts|tsx|js|jsx|mjs|cjs)(?:["'\s]|$)/.test(content),
      false,
    );
  }

  expectDraftError(
    () =>
      serializeCanonicalDraftJson({
        slug: 'studio-intro',
        executable: () => 'not data',
      }),
    /JSON-compatible|executable/i,
  );
});
