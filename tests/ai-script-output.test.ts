import assert from 'node:assert/strict';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {parseScriptJsonResponse} from '../scripts/lib/ai/parse-script-output';
import {buildSceneCatalogContext} from '../scripts/lib/ai/scene-catalog-context';
import {
  validateGeneratedScript,
  type ValidateGeneratedScriptResult,
} from '../scripts/lib/ai/validate-script-output';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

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

const createValidScript = (): Record<string, unknown> => ({
  projectSlug: projectIdentity.slug,
  title: projectIdentity.title,
  template: projectIdentity.template,
  style: projectIdentity.style,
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

const expectInvalidValidation = (
  result: ValidateGeneratedScriptResult,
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

test('parses plain JSON object responses', () => {
  const value = {projectSlug: 'studio-intro', scenes: []};
  const result = parseScriptJsonResponse(JSON.stringify(value));

  assert.equal(result.valid, true);
  if (result.valid) {
    assert.deepEqual(result.value, value);
  }
});

test('parses JSON wrapped in Markdown code fences with or without a language tag', () => {
  const value = {projectSlug: 'studio-intro', title: 'Title', scenes: [{id: 'a'}]};
  const json = JSON.stringify(value, null, 2);

  for (const response of [
    `\`\`\`json\n${json}\n\`\`\``,
    `\`\`\`\n${json}\n\`\`\``,
    `  \`\`\`JSON  \r\n${json.replace(/\n/g, '\r\n')}\r\n\`\`\`  \n`,
  ]) {
    const result = parseScriptJsonResponse(response);
    assert.equal(result.valid, true, response);
    if (result.valid) {
      assert.deepEqual(result.value, value);
    }
  }
});

test('rejects empty, non-text, malformed, and prose-wrapped responses without leaking content', () => {
  const secret = 'SECRET_RESPONSE_CONTENT_12345';

  for (const content of ['', '   ', '\n\t', null, undefined, 123, {}]) {
    const result = parseScriptJsonResponse(content);
    assert.equal(result.valid, false);
    if (!result.valid) {
      assert.equal(result.code, 'EMPTY_RESPONSE');
      assert.equal(result.errors.join('\n').includes(secret), false);
    }
  }

  const malformedJson = parseScriptJsonResponse(
    `{"projectSlug":"studio-intro","broken":"${secret}"`,
  );
  assert.equal(malformedJson.valid, false);
  if (!malformedJson.valid) {
    assert.equal(malformedJson.code, 'INVALID_JSON');
    assert.match(malformedJson.errors.join('\n'), /not valid JSON/);
    assert.equal(malformedJson.errors.join('\n').includes(secret), false);
  }

  const proseWrapped = parseScriptJsonResponse(
    `Here is the script:\n{"projectSlug":"studio-intro"}\n${secret}`,
  );
  assert.equal(proseWrapped.valid, false);
  if (!proseWrapped.valid) {
    assert.equal(proseWrapped.code, 'INVALID_JSON');
    assert.equal(proseWrapped.errors.join('\n').includes(secret), false);
  }

  const malformedFences = [
    '```json\n{"a":1}',
    `\`\`\`json\n{"a":1}\n\`\`\`\n${secret}`,
    `\`\`\`javascript\n{"a":"${secret}"}\n\`\`\``,
    `\`\`\`json\n{"a":1}\n\`\`\`\n\`\`\`json\n{"b":2}\n\`\`\``,
    `\`\`\`json\n{"a":"${secret}"}\n\`\`\`\n\`\`\``,
  ];
  for (const content of malformedFences) {
    const result = parseScriptJsonResponse(content);
    assert.equal(result.valid, false, content);
    if (!result.valid) {
      assert.equal(result.code, 'MALFORMED_CODE_FENCE', content);
      assert.equal(result.errors.join('\n').includes(secret), false);
    }
  }

  const emptyFence = parseScriptJsonResponse('```json\n\n```');
  assert.equal(emptyFence.valid, false);
  if (!emptyFence.valid) {
    assert.equal(emptyFence.code, 'EMPTY_RESPONSE');
  }
});

test('rejects valid JSON that is not an object without echoing the value', () => {
  const secret = 'SECRET_PRIMITIVE_CONTENT_98765';
  const cases: Array<{response: string; type: string}> = [
    {response: '[]', type: 'array'},
    {response: 'null', type: 'null'},
    {response: `"${secret}"`, type: 'string'},
    {response: '123', type: 'number'},
    {response: 'true', type: 'boolean'},
    {response: '```json\n[]\n```', type: 'array'},
  ];

  for (const testCase of cases) {
    const result = parseScriptJsonResponse(testCase.response);
    assert.equal(result.valid, false, testCase.response);
    if (!result.valid) {
      assert.equal(result.code, 'NON_OBJECT_RESPONSE');
      const message = result.errors.join('\n');
      assert.match(message, new RegExp(`received ${testCase.type}`));
      assert.equal(message.includes(secret), false);
    }
  }
});

test('valid canonical script is accepted and resolved by the existing pipeline', () => {
  const context = buildSceneCatalogContext(repoRoot);
  const script = createValidScript();

  const result = validateGeneratedScript({
    script,
    project: projectIdentity,
    context,
  });

  assert.equal(result.valid, true);
  if (!result.valid) {
    return;
  }

  assert.equal(result.source, 'script');
  assert.equal(result.project.slug, projectIdentity.slug);
  assert.equal(result.project.title, projectIdentity.title);
  assert.equal(result.project.template, 'explainer');
  assert.equal(result.project.style, 'cinematic-dark');
  assert.equal(result.script.projectSlug, projectIdentity.slug);
  assert.equal(result.resolvedPlan.source, 'script');
  assert.deepEqual(
    result.resolvedPlan.scenes.map((scene) => scene.startFrame),
    [0, 150, 330, 570],
  );
  assert.deepEqual(
    result.resolvedPlan.scenes.map((scene) => scene.component),
    ['hook', 'statistics', 'comparison', 'cta'],
  );
  assert.equal(result.totalDurationInFrames, 720);
  assert.equal(result.durationSeconds, 24);
});

test('validation derives project metadata from the script when project identity is omitted', () => {
  const context = buildSceneCatalogContext(repoRoot);
  const result = validateGeneratedScript({
    script: createValidScript(),
    context,
  });

  assert.equal(result.valid, true);
  if (result.valid) {
    assert.equal(result.project.slug, projectIdentity.slug);
    assert.equal(result.totalDurationInFrames, 720);
  }
});

test('script schema failures are reported through the existing validator', () => {
  const context = buildSceneCatalogContext(repoRoot);
  const script = {...createValidScript(), unexpectedField: 'not allowed'};

  const errors = expectInvalidValidation(
    validateGeneratedScript({script, project: projectIdentity, context}),
    [/script\.json/, /additional properties|unexpectedField/i],
  );
  assert.match(errors, /script\.json/);
});

test('template and style constraints are enforced', () => {
  const context = buildSceneCatalogContext(repoRoot);

  const styleScript = createValidScript();
  styleScript.style = 'missing-style';
  const styleErrors = expectInvalidValidation(
    validateGeneratedScript({
      script: styleScript,
      project: {...projectIdentity, style: 'missing-style'},
      context,
    }),
    [/project\.json \/style/, /allowed values/],
  );
  assert.match(styleErrors, /style/);

  const templateScript = createValidScript();
  templateScript.template = 'missing-template';
  const templateErrors = expectInvalidValidation(
    validateGeneratedScript({
      script: templateScript,
      project: {...projectIdentity, template: 'missing-template'},
      context,
    }),
    [/project\.json \/template/, /allowed values/],
  );
  assert.match(templateErrors, /template/);
});

test('explicitly supplied empty project metadata is reported instead of falling back', () => {
  const context = buildSceneCatalogContext(repoRoot);
  const script = createValidScript();

  const fieldExpectations: Array<{
    field: 'slug' | 'title' | 'template' | 'style' | 'compositionId';
    pattern: RegExp;
  }> = [
    {field: 'slug', pattern: /project\.json \/slug/},
    {field: 'title', pattern: /project\.json \/title/},
    {field: 'template', pattern: /project\.json \/template/},
    {field: 'style', pattern: /project\.json \/style/},
    {field: 'compositionId', pattern: /project\.json \/compositionId/},
  ];

  for (const {field, pattern} of fieldExpectations) {
    const result = validateGeneratedScript({
      script,
      project: {...projectIdentity, [field]: ''},
      context,
    });
    const errors = expectInvalidValidation(result, [pattern]);
    assert.match(errors, pattern);
  }
});

test('registered component and local component rules are enforced', () => {
  const context = buildSceneCatalogContext(repoRoot);

  const unknownScript = createValidScript();
  const unknownScenes = unknownScript.scenes as Array<Record<string, unknown>>;
  unknownScenes[2] = {
    ...unknownScenes[2],
    component: 'missing-component',
  };
  const unknownErrors = expectInvalidValidation(
    validateGeneratedScript({
      script: unknownScript,
      project: projectIdentity,
      context,
    }),
    [/unknown scene component "missing-component"/, /Local scenes: none/],
  );
  assert.match(unknownErrors, /Reusable scenes:/);

  const localScript = createValidScript();
  const localScenes = localScript.scenes as Array<Record<string, unknown>>;
  localScenes[2] = {
    ...localScenes[2],
    component: 'project-local-scene',
  };
  expectInvalidValidation(
    validateGeneratedScript({
      script: localScript,
      project: projectIdentity,
      context,
    }),
    [/unknown scene component "project-local-scene"/, /Local scenes: none/],
  );
});

test('scene props schema failures are reported with actionable paths', () => {
  const context = buildSceneCatalogContext(repoRoot);
  const script = createValidScript();
  const scenes = script.scenes as Array<Record<string, unknown>>;
  scenes[0] = {
    ...scenes[0],
    props: {eyebrow: 'Missing required support'},
  };

  expectInvalidValidation(
    validateGeneratedScript({
      script,
      project: projectIdentity,
      context,
    }),
    [/\/scenes\/0\/props/, /support/],
  );
});

test('required template slot coverage is enforced', () => {
  const context = buildSceneCatalogContext(repoRoot);
  const script = createValidScript();
  script.scenes = (script.scenes as Array<Record<string, unknown>>).slice(0, 3);

  expectInvalidValidation(
    validateGeneratedScript({
      script,
      project: projectIdentity,
      context,
    }),
    [/required template slot "cta" is not covered/],
  );
});

test('timeline and duration mismatch failures are reported', () => {
  const context = buildSceneCatalogContext(repoRoot);

  expectInvalidValidation(
    validateGeneratedScript({
      script: createValidScript(),
      project: {...projectIdentity, durationInFrames: 999},
      context,
    }),
    [/project\.json \/durationInFrames: 999 must equal the resolved script total of 720/],
  );

  const badDuration = createValidScript();
  const scenes = badDuration.scenes as Array<Record<string, unknown>>;
  scenes[0] = {...scenes[0], durationInFrames: 0};
  expectInvalidValidation(
    validateGeneratedScript({
      script: badDuration,
      project: projectIdentity,
      context,
    }),
    [/durationInFrames/, /scene\[0\]/],
  );
});
