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

type SchemaFile = {
  readonly $schema?: string;
  readonly definitions?: Record<string, unknown>;
};

const compileSchemaDefinition = (
  relativePath: string,
  definitionName: string,
) => {
  const schema = readJson<SchemaFile>(relativePath);
  const schemaUri = schema.$schema;
  const definitions = schema.definitions;
  if (
    schemaUri === undefined ||
    definitions === undefined ||
    !Object.hasOwn(definitions, definitionName)
  ) {
    throw new Error(
      `Schema ${relativePath} is missing definition "${definitionName}".`,
    );
  }
  return new Ajv({allErrors: true, strict: true}).compile({
    $schema: schemaUri,
    definitions,
    $ref: `#/definitions/${definitionName}`,
  });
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
    'contracts/studio.schema.json',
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

const STUDIO_SCHEMA_PATH = 'contracts/studio.schema.json';

const createValidStudioDocumentContent = (): Record<string, unknown> => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug: 'studio-intro',
  durationInFrames: 300,
  scenes: [
    {
      id: 'scene-hook',
      component: 'hook',
      slot: 'hook',
      title: 'Hook',
      durationInFrames: 150,
      props: {...validPropsByScene.hook},
      notes: 'Opening hook.',
      sourceSceneId: 'hook',
    },
    {
      id: 'scene-local',
      component: 'S01Local',
      title: 'Local Scene',
      durationInFrames: 150,
      props: {label: 'Local scene content'},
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
    {
      id: 'clip-local',
      trackId: 'track-video',
      kind: 'scene',
      refId: 'scene-local',
      startFrame: 150,
      durationInFrames: 150,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-overlay',
      trackId: 'track-overlay',
      kind: 'overlay',
      refId: 'overlay-title',
      startFrame: 0,
      durationInFrames: 60,
      sourceStartFrame: 0,
    },
    {
      id: 'clip-audio',
      trackId: 'track-audio',
      kind: 'audio',
      refId: 'audio-bed',
      startFrame: 0,
      durationInFrames: 300,
      sourceStartFrame: 0,
    },
  ],
  overlays: [
    {
      id: 'overlay-title',
      kind: 'text',
      durationInFrames: 60,
      text: 'Overlay title',
      position: {x: 0.1, y: 0.1, width: 0.5, height: 0.1},
      opacity: 0.8,
      style: {color: '#FFFFFF', fontSize: 48, align: 'left'},
    },
    {
      id: 'overlay-image',
      kind: 'image',
      durationInFrames: 90,
      src: 'projects/studio-intro/hero.png',
      alt: 'Hero image',
      position: {x: 0.2, y: 0.2, width: 0.4, height: 0.4},
      opacity: 1,
    },
    {
      id: 'overlay-shape',
      kind: 'shape',
      durationInFrames: 30,
      shape: 'rectangle',
      color: '#000000',
      position: {x: 0, y: 0, width: 1, height: 1},
    },
  ],
  transitions: [
    {
      id: 'transition-in',
      clipId: 'clip-hook',
      edge: 'in',
      kind: 'fade',
      durationInFrames: 12,
    },
    {
      id: 'transition-out',
      clipId: 'clip-local',
      edge: 'out',
      kind: 'fade',
      durationInFrames: 15,
    },
  ],
  audio: [
    {
      id: 'audio-bed',
      src: 'projects/studio-intro/audio/bed.mp3',
      durationInFrames: 300,
      title: 'Bed',
      volume: 0.5,
      fadeInFrames: 15,
      fadeOutFrames: 30,
      loop: false,
    },
  ],
});

const cloneStudioContent = (): Record<string, unknown> => {
  return structuredClone(createValidStudioDocumentContent());
};

test('studio schema compiles paired content and persisted roots from shared definitions', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );
  const validateDocument = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocument',
  );
  const content = createValidStudioDocumentContent();

  assert.equal(validateContent(content), true);
  assert.equal(validateContent({...content, revision: 1}), false);
  assert.equal(validateDocument(content), false);
  assert.equal(validateDocument({...content, revision: 1}), true);

  const schema = readJson<{
    definitions?: Record<
      string,
      {
        properties?: Record<string, unknown>;
        required?: string[];
        additionalProperties?: unknown;
      }
    >;
    oneOf?: unknown;
  }>(STUDIO_SCHEMA_PATH);
  const contentDefinition = schema.definitions?.studioDocumentContent;
  const persistedDefinition = schema.definitions?.studioDocument;
  assert.ok(contentDefinition);
  assert.ok(persistedDefinition);
  assert.ok(Array.isArray(schema.oneOf) && schema.oneOf.length === 2);

  assert.equal(contentDefinition.additionalProperties, false);
  assert.equal(persistedDefinition.additionalProperties, false);
  assert.equal(
    Object.hasOwn(contentDefinition.properties ?? {}, 'revision'),
    false,
  );
  assert.ok(
    persistedDefinition.required?.includes('revision'),
    'persisted document must require revision',
  );
  assert.deepEqual(
    Object.keys(persistedDefinition.properties ?? {}).sort(),
    [...Object.keys(contentDefinition.properties ?? {}), 'revision'].sort(),
  );
  assert.deepEqual(
    [...(persistedDefinition.required ?? [])].sort(),
    [...(contentDefinition.required ?? []), 'revision'].sort(),
  );
  for (const [key, value] of Object.entries(
    contentDefinition.properties ?? {},
  )) {
    assert.deepEqual(
      persistedDefinition.properties?.[key],
      value,
      `shared document property "${key}" must use the same definition`,
    );
  }
});

test('studio content rejects revision and persisted document requires revision >= 1', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );
  const validateDocument = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocument',
  );
  const content = createValidStudioDocumentContent();

  assert.equal(validateContent({...content, revision: 1}), false);

  const missingRevision = {...content};
  assert.equal(validateDocument(missingRevision), false);
  for (const revision of [
    0,
    -1,
    1.5,
    '1',
    null,
    2147483648,
  ]) {
    assert.equal(
      validateDocument({...content, revision}),
      false,
      `revision=${String(revision)} must be rejected`,
    );
  }
  for (const revision of [1, 2, 2147483647]) {
    assert.equal(
      validateDocument({...content, revision}),
      true,
      `revision=${revision} must be accepted`,
    );
  }
});

test('studio schema rejects invalid identity values and missing required fields', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );
  const validateDocument = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocument',
  );
  const schema = readJson<{
    definitions?: Record<string, {required?: string[]}>;
  }>(STUDIO_SCHEMA_PATH);
  const content = createValidStudioDocumentContent();

  for (const invalidSchemaVersion of [2, 0, '1', null]) {
    assert.equal(
      validateContent({...content, schemaVersion: invalidSchemaVersion}),
      false,
      `schemaVersion=${String(invalidSchemaVersion)}`,
    );
  }
  for (const invalidKind of ['project', '', null, 1]) {
    assert.equal(
      validateContent({...content, kind: invalidKind}),
      false,
      `kind=${String(invalidKind)}`,
    );
  }
  for (const invalidSlug of [
    'Studio-Intro',
    'studio intro',
    '../studio-intro',
    '',
    123,
  ]) {
    assert.equal(
      validateContent({...content, projectSlug: invalidSlug}),
      false,
      `projectSlug=${String(invalidSlug)}`,
    );
  }

  const contentRequired =
    schema.definitions?.studioDocumentContent?.required ?? [];
  for (const key of contentRequired) {
    const missing = {...content};
    delete missing[key];
    assert.equal(
      validateContent(missing),
      false,
      `content missing required field "${key}"`,
    );
  }

  const persistedRequired =
    schema.definitions?.studioDocument?.required ?? [];
  for (const key of persistedRequired) {
    const missing: Record<string, unknown> = {...content, revision: 1};
    delete missing[key];
    assert.equal(
      validateDocument(missing),
      false,
      `persisted document missing required field "${key}"`,
    );
  }
});

test('studio schema rejects additional properties in root and nested objects', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );

  assert.equal(
    validateContent({...createValidStudioDocumentContent(), extra: true}),
    false,
  );

  const candidates: Array<{
    readonly label: string;
    readonly mutate: (content: Record<string, unknown>) => void;
  }> = [
    {
      label: 'scene',
      mutate: (content) => {
        const scenes = content.scenes as Array<Record<string, unknown>>;
        scenes[0] = {...(scenes[0] ?? {}), extra: true};
      },
    },
    {
      label: 'track',
      mutate: (content) => {
        const tracks = content.tracks as Array<Record<string, unknown>>;
        tracks[0] = {...(tracks[0] ?? {}), extra: true};
      },
    },
    {
      label: 'clip',
      mutate: (content) => {
        const clips = content.clips as Array<Record<string, unknown>>;
        clips[0] = {...(clips[0] ?? {}), extra: true};
      },
    },
    {
      label: 'overlay',
      mutate: (content) => {
        const overlays = content.overlays as Array<Record<string, unknown>>;
        overlays[0] = {...(overlays[0] ?? {}), extra: true};
      },
    },
    {
      label: 'overlay position',
      mutate: (content) => {
        const overlays = content.overlays as Array<Record<string, unknown>>;
        const overlay = overlays[0] ?? {};
        const position = overlay.position as Record<string, unknown>;
        overlays[0] = {
          ...overlay,
          position: {...position, extra: true},
        };
      },
    },
    {
      label: 'text style',
      mutate: (content) => {
        const overlays = content.overlays as Array<Record<string, unknown>>;
        const overlay = overlays[0] ?? {};
        const style = overlay.style as Record<string, unknown>;
        overlays[0] = {...overlay, style: {...style, extra: true}};
      },
    },
    {
      label: 'transition',
      mutate: (content) => {
        const transitions = content.transitions as Array<
          Record<string, unknown>
        >;
        transitions[0] = {...(transitions[0] ?? {}), extra: true};
      },
    },
    {
      label: 'audio',
      mutate: (content) => {
        const audio = content.audio as Array<Record<string, unknown>>;
        audio[0] = {...(audio[0] ?? {}), extra: true};
      },
    },
  ];

  for (const candidate of candidates) {
    const content = cloneStudioContent();
    candidate.mutate(content);
    assert.equal(
      validateContent(content),
      false,
      `additional property in ${candidate.label} must be rejected`,
    );
  }
});

test('studio schema accepts optional scene slots and rejects invalid slot formats', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );
  const withoutSlot = cloneStudioContent();
  const scenes = withoutSlot.scenes as Array<Record<string, unknown>>;
  const firstScene = scenes[0] ?? {};
  const {slot: _removedSlot, ...sceneWithoutSlot} = firstScene;
  scenes[0] = sceneWithoutSlot;
  assert.equal(validateContent(withoutSlot), true);

  const withValidSlot = cloneStudioContent();
  const validScenes = withValidSlot.scenes as Array<Record<string, unknown>>;
  validScenes[0] = {...(validScenes[0] ?? {}), slot: 'cta'};
  assert.equal(validateContent(withValidSlot), true);

  for (const invalidSlot of ['Hook', 'bad slot', '-hook', '', 123]) {
    const content = cloneStudioContent();
    const invalidScenes = content.scenes as Array<Record<string, unknown>>;
    invalidScenes[0] = {...(invalidScenes[0] ?? {}), slot: invalidSlot};
    assert.equal(
      validateContent(content),
      false,
      `invalid slot "${String(invalidSlot)}" must be rejected`,
    );
  }
});

test('studio schema rejects invalid ID and reference formats', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );

  const mutations: Array<{
    readonly label: string;
    readonly mutate: (content: Record<string, unknown>) => void;
  }> = [
    {
      label: 'scene id',
      mutate: (content) => {
        const scenes = content.scenes as Array<Record<string, unknown>>;
        scenes[0] = {...(scenes[0] ?? {}), id: '1scene'};
      },
    },
    {
      label: 'scene component',
      mutate: (content) => {
        const scenes = content.scenes as Array<Record<string, unknown>>;
        scenes[0] = {...(scenes[0] ?? {}), component: 'bad component'};
      },
    },
    {
      label: 'scene sourceSceneId',
      mutate: (content) => {
        const scenes = content.scenes as Array<Record<string, unknown>>;
        scenes[0] = {...(scenes[0] ?? {}), sourceSceneId: 'bad id'};
      },
    },
    {
      label: 'track id',
      mutate: (content) => {
        const tracks = content.tracks as Array<Record<string, unknown>>;
        tracks[0] = {...(tracks[0] ?? {}), id: 'track video'};
      },
    },
    {
      label: 'clip trackId',
      mutate: (content) => {
        const clips = content.clips as Array<Record<string, unknown>>;
        clips[0] = {...(clips[0] ?? {}), trackId: 'bad track'};
      },
    },
    {
      label: 'clip refId',
      mutate: (content) => {
        const clips = content.clips as Array<Record<string, unknown>>;
        clips[0] = {...(clips[0] ?? {}), refId: ''};
      },
    },
    {
      label: 'overlay id',
      mutate: (content) => {
        const overlays = content.overlays as Array<Record<string, unknown>>;
        overlays[0] = {...(overlays[0] ?? {}), id: '1overlay'};
      },
    },
    {
      label: 'transition clipId',
      mutate: (content) => {
        const transitions = content.transitions as Array<
          Record<string, unknown>
        >;
        transitions[0] = {...(transitions[0] ?? {}), clipId: 'bad clip'};
      },
    },
    {
      label: 'audio id',
      mutate: (content) => {
        const audio = content.audio as Array<Record<string, unknown>>;
        audio[0] = {...(audio[0] ?? {}), id: 'audio bed'};
      },
    },
  ];

  for (const mutation of mutations) {
    const content = cloneStudioContent();
    mutation.mutate(content);
    assert.equal(
      validateContent(content),
      false,
      `invalid ${mutation.label} must be rejected`,
    );
  }
});

test('studio schema rejects invalid frame values and durations', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );

  for (const invalidDuration of [0, -1, 1.5, '300', null, 2147483648]) {
    const rootMutation = cloneStudioContent();
    rootMutation.durationInFrames = invalidDuration;
    assert.equal(
      validateContent(rootMutation),
      false,
      `root durationInFrames=${String(invalidDuration)}`,
    );

    const sceneMutation = cloneStudioContent();
    const scenes = sceneMutation.scenes as Array<Record<string, unknown>>;
    scenes[0] = {
      ...(scenes[0] ?? {}),
      durationInFrames: invalidDuration,
    };
    assert.equal(
      validateContent(sceneMutation),
      false,
      `scene durationInFrames=${String(invalidDuration)}`,
    );

    const clipDurationMutation = cloneStudioContent();
    const clipDurations = clipDurationMutation.clips as Array<
      Record<string, unknown>
    >;
    clipDurations[0] = {
      ...(clipDurations[0] ?? {}),
      durationInFrames: invalidDuration,
    };
    assert.equal(
      validateContent(clipDurationMutation),
      false,
      `clip durationInFrames=${String(invalidDuration)}`,
    );
  }

  for (const invalidFrame of [-1, 1.5, '0', null, 2147483648]) {
    const startMutation = cloneStudioContent();
    const startClips = startMutation.clips as Array<Record<string, unknown>>;
    startClips[0] = {...(startClips[0] ?? {}), startFrame: invalidFrame};
    assert.equal(
      validateContent(startMutation),
      false,
      `clip startFrame=${String(invalidFrame)}`,
    );

    const sourceMutation = cloneStudioContent();
    const sourceClips = sourceMutation.clips as Array<Record<string, unknown>>;
    sourceClips[0] = {
      ...(sourceClips[0] ?? {}),
      sourceStartFrame: invalidFrame,
    };
    assert.equal(
      validateContent(sourceMutation),
      false,
      `clip sourceStartFrame=${String(invalidFrame)}`,
    );
  }

  for (const invalidOrder of [-1, 1.5, '0', null, 2147483648]) {
    const content = cloneStudioContent();
    const tracks = content.tracks as Array<Record<string, unknown>>;
    tracks[0] = {...(tracks[0] ?? {}), order: invalidOrder};
    assert.equal(
      validateContent(content),
      false,
      `track order=${String(invalidOrder)}`,
    );
  }
});

test('studio schema rejects invalid overlay and audio asset paths', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );
  const content = createValidStudioDocumentContent();
  const overlays = content.overlays as Array<Record<string, unknown>>;
  const audio = content.audio as Array<Record<string, unknown>>;
  const imageOverlay = overlays[1] ?? {};
  const audioEntry = audio[0] ?? {};

  const validImageSources = [
    'projects/studio-intro/hero.png',
    'projects/studio-intro/hero.jpeg',
    'projects/studio-intro/backgrounds/grid.webp',
  ];
  for (const src of validImageSources) {
    const candidate = cloneStudioContent();
    const candidateOverlays = candidate.overlays as Array<
      Record<string, unknown>
    >;
    candidateOverlays[1] = {...imageOverlay, src};
    assert.equal(validateContent(candidate), true, `valid image src ${src}`);
  }

  const invalidImageSources = [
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
    '../projects/studio-intro/hero.png',
  ];
  for (const src of invalidImageSources) {
    const candidate = cloneStudioContent();
    const candidateOverlays = candidate.overlays as Array<
      Record<string, unknown>
    >;
    candidateOverlays[1] = {...imageOverlay, src};
    assert.equal(
      validateContent(candidate),
      false,
      `invalid image overlay path ${src}`,
    );
  }

  const validAudioSources = [
    'projects/studio-intro/audio/bed.mp3',
    'projects/studio-intro/audio/bed.wav',
    'projects/studio-intro/music/intro.m4a',
    'projects/studio-intro/audio/voice.aac',
    'projects/studio-intro/audio/ambience.ogg',
  ];
  for (const src of validAudioSources) {
    const candidate = cloneStudioContent();
    const candidateAudio = candidate.audio as Array<Record<string, unknown>>;
    candidateAudio[0] = {...audioEntry, src};
    assert.equal(validateContent(candidate), true, `valid audio src ${src}`);
  }

  const invalidAudioSources = [
    'https://example.com/bed.mp3',
    'http://example.com/bed.mp3',
    '//example.com/bed.mp3',
    'projects/studio-intro/../bed.mp3',
    'projects/studio-intro/audio/../../bed.mp3',
    '/projects/studio-intro/audio/bed.mp3',
    'C:\\audio\\bed.mp3',
    'projects\\studio-intro\\audio\\bed.mp3',
    'projects/studio-intro/audio/bed.flac',
    'projects/studio-intro/audio/bed.MP3',
    'projects/studio-intro/audio/.hidden.mp3',
    'projects/STUDIO/audio/bed.mp3',
    'projects/studio-intro/audio/bed.mp3?version=1',
    '../projects/studio-intro/audio/bed.mp3',
  ];
  for (const src of invalidAudioSources) {
    const candidate = cloneStudioContent();
    const candidateAudio = candidate.audio as Array<Record<string, unknown>>;
    candidateAudio[0] = {...audioEntry, src};
    assert.equal(
      validateContent(candidate),
      false,
      `invalid audio path ${src}`,
    );
  }
});

test('studio schema rejects invalid normalized positions, opacity, and style values', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );

  const positionMutations: Array<{
    readonly label: string;
    readonly change: Record<string, unknown>;
  }> = [
    {label: 'x below zero', change: {x: -0.1}},
    {label: 'x above one', change: {x: 1.1}},
    {label: 'y below zero', change: {y: -0.1}},
    {label: 'y above one', change: {y: 1.1}},
    {label: 'zero width', change: {width: 0}},
    {label: 'negative width', change: {width: -0.2}},
    {label: 'width above one', change: {width: 1.1}},
    {label: 'zero height', change: {height: 0}},
    {label: 'height above one', change: {height: 1.1}},
    {label: 'missing height', change: {height: undefined}},
    {label: 'non-numeric x', change: {x: '0.5'}},
  ];
  for (const mutation of positionMutations) {
    const content = cloneStudioContent();
    const overlays = content.overlays as Array<Record<string, unknown>>;
    const overlay = overlays[0] ?? {};
    const position = overlay.position as Record<string, unknown>;
    const nextPosition = {...position, ...mutation.change};
    if (mutation.change.height === undefined) {
      delete nextPosition.height;
    }
    overlays[0] = {...overlay, position: nextPosition};
    assert.equal(
      validateContent(content),
      false,
      `invalid overlay position: ${mutation.label}`,
    );
  }

  for (const invalidOpacity of [-0.1, 1.1, '0.5', null]) {
    const content = cloneStudioContent();
    const overlays = content.overlays as Array<Record<string, unknown>>;
    overlays[0] = {...(overlays[0] ?? {}), opacity: invalidOpacity};
    assert.equal(
      validateContent(content),
      false,
      `invalid opacity ${String(invalidOpacity)}`,
    );
  }

  const styleMutations: Array<{
    readonly label: string;
    readonly change: Record<string, unknown>;
  }> = [
    {label: 'non-hex color', change: {color: 'white'}},
    {label: 'short hex color', change: {color: '#FFF'}},
    {label: 'zero font size', change: {fontSize: 0}},
    {label: 'oversized font size', change: {fontSize: 1001}},
    {label: 'invalid alignment', change: {align: 'justify'}},
  ];
  for (const mutation of styleMutations) {
    const content = cloneStudioContent();
    const overlays = content.overlays as Array<Record<string, unknown>>;
    const overlay = overlays[0] ?? {};
    const style = overlay.style as Record<string, unknown>;
    overlays[0] = {
      ...overlay,
      style: {...style, ...mutation.change},
    };
    assert.equal(
      validateContent(content),
      false,
      `invalid overlay style: ${mutation.label}`,
    );
  }
});

test('studio schema rejects invalid audio volume, fade values, and loop flags', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );

  const mutations: Array<{
    readonly label: string;
    readonly change: Record<string, unknown>;
  }> = [
    {label: 'volume below zero', change: {volume: -0.1}},
    {label: 'volume above one', change: {volume: 1.1}},
    {label: 'non-numeric volume', change: {volume: 'loud'}},
    {label: 'fadeIn negative', change: {fadeInFrames: -1}},
    {label: 'fadeIn fractional', change: {fadeInFrames: 1.5}},
    {label: 'fadeIn string', change: {fadeInFrames: '15'}},
    {label: 'fadeOut negative', change: {fadeOutFrames: -1}},
    {label: 'fadeOut fractional', change: {fadeOutFrames: 1.5}},
    {label: 'fadeOut string', change: {fadeOutFrames: '30'}},
    {label: 'non-boolean loop', change: {loop: 'yes'}},
  ];

  for (const mutation of mutations) {
    const content = cloneStudioContent();
    const audio = content.audio as Array<Record<string, unknown>>;
    audio[0] = {...(audio[0] ?? {}), ...mutation.change};
    assert.equal(
      validateContent(content),
      false,
      `invalid audio value: ${mutation.label}`,
    );
  }
});

test('studio schema rejects invalid transition edges and kinds', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );

  const mutations: Array<{
    readonly label: string;
    readonly change: Record<string, unknown>;
  }> = [
    {label: 'edge both', change: {edge: 'both'}},
    {label: 'edge empty', change: {edge: ''}},
    {label: 'edge null', change: {edge: null}},
    {label: 'kind dissolve', change: {kind: 'dissolve'}},
    {label: 'kind empty', change: {kind: ''}},
    {label: 'kind null', change: {kind: null}},
    {label: 'duration zero', change: {durationInFrames: 0}},
    {label: 'duration negative', change: {durationInFrames: -1}},
    {label: 'direction diagonal', change: {direction: 'diagonal'}},
    {label: 'easing bounce', change: {easing: 'bounce'}},
  ];

  for (const mutation of mutations) {
    const content = cloneStudioContent();
    const transitions = content.transitions as Array<
      Record<string, unknown>
    >;
    transitions[0] = {...(transitions[0] ?? {}), ...mutation.change};
    assert.equal(
      validateContent(content),
      false,
      `invalid transition: ${mutation.label}`,
    );
  }
});

test('studio schema accepts extended transitions and scene animation settings', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );
  for (const kind of [
    'fade',
    'crossfade',
    'fade-black',
    'fade-through-black',
    'slide',
    'wipe',
    'cut',
    'none',
  ]) {
    const content = cloneStudioContent();
    const transitions = content.transitions as Array<Record<string, unknown>>;
    transitions[0] = {
      ...(transitions[0] ?? {}),
      kind,
      durationInFrames: 12,
      direction: 'left',
      easing: 'ease-in-out',
    };
    assert.equal(validateContent(content), true, `valid transition kind ${kind}`);
  }

  const validAnimation = {
    entrance: 'slide',
    exit: 'fade',
    durationInFrames: 12,
    easing: 'ease-out',
    direction: 'up',
    delayInFrames: 3,
  };
  const animated = cloneStudioContent();
  const animatedScenes = animated.scenes as Array<Record<string, unknown>>;
  animatedScenes[0] = {...(animatedScenes[0] ?? {}), animation: validAnimation};
  assert.equal(validateContent(animated), true);

  const invalidAnimations: Array<{
    readonly label: string;
    readonly animation: unknown;
  }> = [
    {label: 'not object', animation: 'fade'},
    {label: 'unknown field', animation: {...validAnimation, extra: true}},
    {label: 'bad entrance', animation: {...validAnimation, entrance: 'spin'}},
    {label: 'bad exit', animation: {...validAnimation, exit: 'spin'}},
    {label: 'bad easing', animation: {...validAnimation, easing: 'bounce'}},
    {label: 'bad direction', animation: {...validAnimation, direction: 'diagonal'}},
    {label: 'zero duration', animation: {...validAnimation, durationInFrames: 0}},
    {label: 'fractional duration', animation: {...validAnimation, durationInFrames: 1.5}},
    {label: 'negative delay', animation: {...validAnimation, delayInFrames: -1}},
    {label: 'fractional delay', animation: {...validAnimation, delayInFrames: 0.5}},
  ];
  for (const candidate of invalidAnimations) {
    const content = cloneStudioContent();
    const scenes = content.scenes as Array<Record<string, unknown>>;
    scenes[0] = {...(scenes[0] ?? {}), animation: candidate.animation};
    assert.equal(
      validateContent(content),
      false,
      `invalid animation: ${candidate.label}`,
    );
  }
});

test('studio schema rejects invalid track, clip, and overlay discriminator values', () => {
  const validateContent = compileSchemaDefinition(
    STUDIO_SCHEMA_PATH,
    'studioDocumentContent',
  );

  for (const invalidKind of ['scene', 'text', '', 1]) {
    const content = cloneStudioContent();
    const tracks = content.tracks as Array<Record<string, unknown>>;
    tracks[0] = {...(tracks[0] ?? {}), kind: invalidKind};
    assert.equal(
      validateContent(content),
      false,
      `track kind ${String(invalidKind)}`,
    );
  }

  for (const invalidKind of ['video', 'text', '', 1]) {
    const content = cloneStudioContent();
    const clips = content.clips as Array<Record<string, unknown>>;
    clips[0] = {...(clips[0] ?? {}), kind: invalidKind};
    assert.equal(
      validateContent(content),
      false,
      `clip kind ${String(invalidKind)}`,
    );
  }

  for (const invalidOverlayKind of ['video', '', 1]) {
    const content = cloneStudioContent();
    const overlays = content.overlays as Array<Record<string, unknown>>;
    overlays[0] = {...(overlays[0] ?? {}), kind: invalidOverlayKind};
    assert.equal(
      validateContent(content),
      false,
      `overlay kind ${String(invalidOverlayKind)}`,
    );
  }

  const imageOverlayMissingAlt = cloneStudioContent();
  const imageOverlays = imageOverlayMissingAlt.overlays as Array<
    Record<string, unknown>
  >;
  const imageOverlay = {...(imageOverlays[1] ?? {})};
  delete imageOverlay.alt;
  imageOverlays[1] = imageOverlay;
  assert.equal(validateContent(imageOverlayMissingAlt), false);

  const shapeMissingShape = cloneStudioContent();
  const shapeOverlays = shapeMissingShape.overlays as Array<
    Record<string, unknown>
  >;
  const shapeOverlay = {...(shapeOverlays[2] ?? {})};
  delete shapeOverlay.shape;
  shapeOverlays[2] = shapeOverlay;
  assert.equal(validateContent(shapeMissingShape), false);

  const invalidShape = cloneStudioContent();
  const shapeVariants = invalidShape.overlays as Array<
    Record<string, unknown>
  >;
  shapeVariants[2] = {...(shapeVariants[2] ?? {}), shape: 'triangle'};
  assert.equal(validateContent(invalidShape), false);
});
