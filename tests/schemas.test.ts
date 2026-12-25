import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import Ajv from 'ajv';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const readJson = <T = unknown>(relativePath: string): T => {
  return JSON.parse(
    readFileSync(path.join(repoRoot, relativePath), 'utf8'),
  ) as T;
};

const compileSchema = (relativePath: string) => {
  const schema = readJson<Record<string, unknown>>(relativePath);
  return new Ajv({allErrors: true, strict: true}).compile(schema);
};

const SCENE_PROP_IDS = [
  'hook',
  'title',
  'text',
  'image',
  'split-screen',
  'comparison',
  'timeline',
  'quote',
  'statistics',
  'cta',
] as const;

type ScenePropId = (typeof SCENE_PROP_IDS)[number];

const scenePropSchemaPath = (id: ScenePropId): string => {
  return `contracts/scene-props/${id}.schema.json`;
};

const validPropsByScene: Record<ScenePropId, Record<string, unknown>> = {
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

const requiredTopLevelKeysByScene: Record<ScenePropId, readonly string[]> = {
  hook: ['eyebrow', 'headline', 'support'],
  title: ['title'],
  text: ['heading', 'body'],
  image: ['src', 'alt'],
  'split-screen': ['left', 'right'],
  comparison: ['heading', 'left', 'right'],
  timeline: ['heading', 'steps'],
  quote: ['quote', 'attribution'],
  statistics: ['heading', 'stats'],
  cta: ['eyebrow', 'headline', 'support', 'action'],
};

const createValidScript = (): Record<string, unknown> => ({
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
      props: validPropsByScene.hook,
    },
    {
      id: 'cta',
      component: 'cta',
      slot: 'cta',
      title: 'Call to Action',
      durationInFrames: 150,
      props: validPropsByScene.cta,
      notes: 'Optional scene note.',
    },
  ],
});

test('all draft-07 contract schemas compile in Ajv strict mode', () => {
  const schemaPaths = [
    'contracts/project.schema.json',
    'contracts/scene-plan.schema.json',
    'contracts/script.schema.json',
    ...SCENE_PROP_IDS.map(scenePropSchemaPath),
  ];

  for (const schemaPath of schemaPaths) {
    const schema = readJson<Record<string, unknown>>(schemaPath);
    assert.equal(
      schema.$schema,
      'http://json-schema.org/draft-07/schema#',
      `${schemaPath} must declare draft-07`,
    );

    try {
      compileSchema(schemaPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      assert.fail(`${schemaPath} failed to compile: ${message}`);
    }
  }

  for (const id of SCENE_PROP_IDS) {
    const schema = readJson<{
      type?: unknown;
      additionalProperties?: unknown;
      required?: unknown;
    }>(scenePropSchemaPath(id));

    assert.equal(schema.type, 'object', `${id} schema type`);
    assert.equal(
      schema.additionalProperties,
      false,
      `${id} schema additionalProperties`,
    );
    assert.ok(
      Array.isArray(schema.required) && schema.required.length > 0,
      `${id} schema must declare required properties`,
    );
  }
});

test('project schema preserves legacy scenePlan validation and allows exactly one plan pointer', () => {
  const validate = compileSchema('contracts/project.schema.json');
  const demoProject = readJson<Record<string, unknown>>(
    'projects/demo-explainer/project.json',
  );

  assert.equal(
    validate(demoProject),
    true,
    'existing demo-explainer project with scenePlan must remain valid',
  );

  const canonicalProject: Record<string, unknown> = {...demoProject};
  delete canonicalProject.scenePlan;
  canonicalProject.script = 'script.json';
  assert.equal(
    validate(canonicalProject),
    true,
    'project with only script pointer should be valid',
  );

  const bothPointers = {...canonicalProject, scenePlan: 'scene-plan.json'};
  assert.equal(
    validate(bothPointers),
    false,
    'project with both script and scenePlan must be invalid',
  );

  const noPointer: Record<string, unknown> = {...demoProject};
  delete noPointer.scenePlan;
  assert.equal(
    validate(noPointer),
    false,
    'project with neither pointer must be invalid',
  );

  const emptyScript = {...canonicalProject, script: ''};
  assert.equal(validate(emptyScript), false, 'empty script pointer');

  const emptyScenePlan = {...demoProject, scenePlan: ''};
  assert.equal(validate(emptyScenePlan), false, 'empty scenePlan pointer');

  const invalidDuration = {...demoProject, durationInFrames: 0};
  assert.equal(
    validate(invalidDuration),
    false,
    'existing project manifest rules must still apply',
  );

  const unknownTemplate = {...demoProject, template: 'unknown-template'};
  assert.equal(
    validate(unknownTemplate),
    false,
    'existing template enum validation must be preserved in Phase 2B-1',
  );
});

test('script schema accepts a valid canonical script and forbids derived or extra fields', () => {
  const validate = compileSchema('contracts/script.schema.json');
  const script = createValidScript();

  assert.equal(validate(script), true);

  const schema = readJson<{
    properties: {
      scenes: {
        items: {
          additionalProperties: boolean;
          required: string[];
          properties: Record<string, unknown>;
        };
      };
    };
  }>('contracts/script.schema.json');

  assert.equal(
    Object.hasOwn(schema.properties.scenes.items.properties, 'startFrame'),
    false,
    'script scene schema must not define startFrame',
  );
  assert.equal(
    schema.properties.scenes.items.additionalProperties,
    false,
    'script scene must reject extra fields',
  );
  assert.deepEqual(
    schema.properties.scenes.items.required,
    ['id', 'component', 'slot', 'title', 'durationInFrames', 'props'],
  );

  const scenes = script.scenes as Array<Record<string, unknown>>;
  const withStartFrame = structuredClone(script);
  (withStartFrame.scenes as Array<Record<string, unknown>>)[0] = {
    ...(scenes[0] ?? {}),
    startFrame: 0,
  };
  assert.equal(
    validate(withStartFrame),
    false,
    'stored startFrame must be rejected because it is derived',
  );

  const withTopLevelExtra = {...script, extra: true};
  assert.equal(validate(withTopLevelExtra), false, 'top-level extra field');

  const withSceneExtra = structuredClone(script);
  (withSceneExtra.scenes as Array<Record<string, unknown>>)[0] = {
    ...(scenes[0] ?? {}),
    extra: true,
  };
  assert.equal(validate(withSceneExtra), false, 'scene extra field');

  for (const requiredKey of [
    'id',
    'component',
    'slot',
    'title',
    'durationInFrames',
    'props',
  ]) {
    const missingField = structuredClone(script);
    const scene = {...(scenes[0] ?? {})};
    delete scene[requiredKey];
    (missingField.scenes as Array<Record<string, unknown>>)[0] = scene;
    assert.equal(
      validate(missingField),
      false,
      `missing scene field: ${requiredKey}`,
    );
  }

  const withEmptyScenes = {...script, scenes: []};
  assert.equal(validate(withEmptyScenes), false, 'empty scenes array');

  const withInvalidTitle = {...script, title: ''};
  assert.equal(validate(withInvalidTitle), false, 'empty title');

  const withInvalidSlug = {...script, projectSlug: 'Studio Intro'};
  assert.equal(validate(withInvalidSlug), false, 'invalid projectSlug');

  const withInvalidTemplate = {...script, template: 'Explainer'};
  assert.equal(validate(withInvalidTemplate), false, 'invalid template pattern');

  const withInvalidStyle = {...script, style: 'Cinematic Dark'};
  assert.equal(validate(withInvalidStyle), false, 'invalid style pattern');
});

test('script schema rejects invalid scene durations and props types', () => {
  const validate = compileSchema('contracts/script.schema.json');
  const script = createValidScript();
  const firstScene = (script.scenes as Array<Record<string, unknown>>)[0] ?? {};

  for (const invalidDuration of [0, -1, 1.5, '150', null]) {
    const candidate = structuredClone(script);
    (candidate.scenes as Array<Record<string, unknown>>)[0] = {
      ...firstScene,
      durationInFrames: invalidDuration,
    };
    assert.equal(
      validate(candidate),
      false,
      `durationInFrames=${String(invalidDuration)} must be rejected`,
    );
  }

  for (const invalidProps of [null, [], 'content', 42]) {
    const candidate = structuredClone(script);
    (candidate.scenes as Array<Record<string, unknown>>)[0] = {
      ...firstScene,
      props: invalidProps,
    };
    assert.equal(
      validate(candidate),
      false,
      `props=${String(invalidProps)} must be rejected`,
    );
  }

  const withBadNotes = structuredClone(script);
  (withBadNotes.scenes as Array<Record<string, unknown>>)[0] = {
    ...firstScene,
    notes: 123,
  };
  assert.equal(validate(withBadNotes), false, 'notes must be a string');
});

test('each scene props schema accepts valid props and rejects missing required or extra fields', () => {
  for (const id of SCENE_PROP_IDS) {
    const validate = compileSchema(scenePropSchemaPath(id));
    const validProps = validPropsByScene[id];

    assert.equal(validate(validProps), true, `${id}: valid props`);

    for (const requiredKey of requiredTopLevelKeysByScene[id]) {
      const missing = {...validProps};
      delete missing[requiredKey];
      assert.equal(
        validate(missing),
        false,
        `${id}: missing required property "${requiredKey}"`,
      );
    }

    assert.equal(
      validate({...validProps, unexpected: true}),
      false,
      `${id}: unexpected extra property`,
    );
  }
});

test('scene props schemas enforce nested required fields and array limits', () => {
  const validateComparison = compileSchema(
    scenePropSchemaPath('comparison'),
  );
  const comparison = structuredClone(validPropsByScene.comparison) as {
    left: {points: string[]};
    right: {points: string[]};
  };
  comparison.left.points = ['only one point'];
  assert.equal(
    validateComparison(comparison),
    false,
    'comparison points require 2-4 items',
  );

  const validateTimeline = compileSchema(scenePropSchemaPath('timeline'));
  const timeline = structuredClone(validPropsByScene.timeline) as {
    steps: Array<Record<string, unknown>>;
  };
  delete timeline.steps[0]?.title;
  assert.equal(validateTimeline(timeline), false, 'timeline step title required');

  const validateStatistics = compileSchema(scenePropSchemaPath('statistics'));
  const statistics = structuredClone(validPropsByScene.statistics) as {
    stats: Array<Record<string, unknown>>;
  };
  delete statistics.stats[0]?.value;
  assert.equal(validateStatistics(statistics), false, 'stat value required');
  statistics.stats = [];
  assert.equal(validateStatistics(statistics), false, 'stats requires 1-3 items');

  const validateSplitScreen = compileSchema(
    scenePropSchemaPath('split-screen'),
  );
  const splitScreen = structuredClone(validPropsByScene['split-screen']) as {
    left: Record<string, unknown>;
  };
  delete splitScreen.left.title;
  assert.equal(
    validateSplitScreen(splitScreen),
    false,
    'split-screen panel title required',
  );
});

test('image schema accepts only local project asset paths without traversal or remote URLs', () => {
  const validate = compileSchema(scenePropSchemaPath('image'));
  const baseProps = validPropsByScene.image;

  const validSources = [
    'projects/studio-intro/hero.png',
    'projects/studio-intro/hero.jpg',
    'projects/studio-intro/hero.jpeg',
    'projects/studio-intro/hero.webp',
    'projects/studio-intro/backgrounds/grid.png',
    'projects/studio-intro/hero.v2.png',
  ];

  for (const src of validSources) {
    assert.equal(
      validate({...baseProps, src}),
      true,
      `expected valid image src: ${src}`,
    );
  }

  const invalidSources = [
    'https://example.com/hero.png',
    'http://example.com/hero.png',
    '//example.com/hero.png',
    'data:image/png;base64,AAAA',
    'projects/studio-intro/../secret.png',
    'projects/studio-intro/sub/../../secret.png',
    '/projects/studio-intro/hero.png',
    'C:\\assets\\hero.png',
    'projects\\studio-intro\\hero.png',
    'projects/studio-intro/hero.svg',
    'projects/studio-intro/.hidden.png',
    'projects/STUDIO/hero.png',
    'projects/studio-intro/hero.png?version=1',
    'projects/studio-intro/hero.PNG',
    '../projects/studio-intro/hero.png',
  ];

  for (const src of invalidSources) {
    assert.equal(
      validate({...baseProps, src}),
      false,
      `expected invalid image src: ${src}`,
    );
  }
});
