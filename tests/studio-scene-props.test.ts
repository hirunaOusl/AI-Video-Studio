import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  getStudioScenePropFieldMetadata,
  getStudioScenePropMetadata,
  STUDIO_SCENE_PROP_METADATA,
  validateStudioScenePropValue,
  validateStudioSceneProps,
  validateStudioScenePropsAgainstMetadata,
  type StudioScenePropValueMetadata,
} from '../studio/client/studio-scene-props';

const REUSABLE_SCENE_IDS = [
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

type SchemaField = {
  readonly type?: string;
  readonly pattern?: string;
  readonly enum?: readonly string[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minimumLength?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly integer?: boolean;
  readonly additionalProperties?: boolean;
  readonly properties?: Record<string, SchemaField>;
  readonly required?: readonly string[];
  readonly items?: SchemaField;
};

const METADATA_PATTERN_SOURCES: Readonly<Record<string, string>> = {
  'local-image-path':
    '^projects/[a-z0-9]+(?:-[a-z0-9]+)*/(?:[A-Za-z0-9][A-Za-z0-9._-]*/)*[A-Za-z0-9][A-Za-z0-9._-]*\\.(?:png|jpe?g|webp)$',
  'hex-color': '^#[0-9A-Fa-f]{6}$',
};

type SchemaObject = SchemaField & {
  readonly properties?: Record<string, SchemaField>;
  readonly required?: readonly string[];
};

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const assertMetadataMatchesSchemaField = (
  metadata: StudioScenePropValueMetadata,
  schema: SchemaField,
  location: string,
): void => {
  assert.equal(metadata.kind, schema.type, `${location} type`);
  if (schema.minLength !== undefined) {
    assert.equal(metadata.minLength, schema.minLength, `${location} minLength`);
  }
  if (schema.maxLength !== undefined) {
    assert.equal(metadata.maxLength, schema.maxLength, `${location} maxLength`);
  }
  if (schema.minItems !== undefined) {
    assert.equal(metadata.minItems, schema.minItems, `${location} minItems`);
  }
  if (schema.maxItems !== undefined) {
    assert.equal(metadata.maxItems, schema.maxItems, `${location} maxItems`);
  }
  if (schema.pattern !== undefined) {
    assert.ok(metadata.pattern, `${location} pattern metadata`);
    assert.equal(
      schema.pattern,
      METADATA_PATTERN_SOURCES[metadata.pattern],
      `${location} pattern source`,
    );
  }
  if (metadata.pattern !== undefined) {
    assert.ok(schema.pattern, `${location} schema pattern`);
  }
  assert.equal(
    metadata.integer === true,
    schema.integer === true,
    `${location} integer`,
  );
  if (schema.additionalProperties !== undefined) {
    assert.equal(
      metadata.kind === 'object' && schema.additionalProperties === false,
      schema.additionalProperties === false,
      `${location} additionalProperties`,
    );
  }
  if (schema.enum !== undefined) {
    assert.deepEqual(metadata.enum, schema.enum, `${location} enum`);
  }
  if (schema.minimum !== undefined) {
    assert.equal(metadata.min, schema.minimum, `${location} minimum`);
  }
  if (schema.maximum !== undefined) {
    assert.equal(metadata.max, schema.maximum, `${location} maximum`);
  }
  if (schema.items !== undefined) {
    assert.ok(metadata.items, `${location} items metadata`);
    assertMetadataMatchesSchemaField(
      metadata.items,
      schema.items,
      `${location}[]`,
    );
  }
  if (schema.type === 'object') {
    const fieldsByName = new Map(
      (metadata.fields ?? []).map((field) => [field.name, field]),
    );
    const schemaProperties = schema.properties ?? {};
    const schemaRequired = new Set(schema.required ?? []);
    assert.deepEqual(
      [...fieldsByName.keys()].sort(),
      Object.keys(schemaProperties).sort(),
      `${location} fields`,
    );
    for (const [name, field] of fieldsByName) {
      const fieldSchema = schemaProperties[name];
      assert.ok(fieldSchema, `${location}.${name} schema`);
      assert.equal(
        field.required === true,
        schemaRequired.has(name),
        `${location}.${name} required`,
      );
      assertMetadataMatchesSchemaField(
        field,
        fieldSchema,
        `${location}.${name}`,
      );
    }
  }
};

const validPropsByScene: Readonly<Record<string, Record<string, unknown>>> = {
  hook: {eyebrow: 'EYEBROW', headline: 'Headline', support: 'Support'},
  title: {title: 'Title', eyebrow: 'EYEBROW', subtitle: 'Subtitle'},
  text: {
    eyebrow: 'EYEBROW',
    heading: 'Heading',
    body: 'Body copy',
    bullets: ['One', 'Two'],
  },
  image: {
    src: 'projects/studio-intro/hero.png',
    alt: 'Hero image',
    eyebrow: 'EYEBROW',
    title: 'Title',
    caption: 'Caption',
  },
  'split-screen': {
    eyebrow: 'EYEBROW',
    heading: 'Heading',
    left: {title: 'Left', body: 'Left body'},
    right: {title: 'Right'},
  },
  comparison: {
    eyebrow: 'EYEBROW',
    heading: 'Heading',
    left: {label: 'LEFT', title: 'Left title', points: ['One', 'Two']},
    right: {label: 'RIGHT', title: 'Right title', points: ['One', 'Two']},
  },
  timeline: {
    eyebrow: 'EYEBROW',
    heading: 'Heading',
    steps: [
      {label: 'ONE', title: 'First', description: 'First description'},
      {label: 'TWO', title: 'Second'},
    ],
  },
  quote: {
    eyebrow: 'EYEBROW',
    quote: 'Quote',
    attribution: 'Name',
    role: 'Role',
  },
  statistics: {
    eyebrow: 'EYEBROW',
    heading: 'Heading',
    stats: [
      {value: '100%', label: 'First'},
      {value: '2x', label: 'Second'},
    ],
  },
  cta: {
    eyebrow: 'EYEBROW',
    headline: 'Headline',
    support: 'Support',
    action: 'Action',
  },
};

test('metadata covers all existing reusable scene types with unique fields', () => {
  assert.deepEqual(
    Object.keys(STUDIO_SCENE_PROP_METADATA).sort(),
    [...REUSABLE_SCENE_IDS].sort(),
  );
  for (const component of REUSABLE_SCENE_IDS) {
    const metadata = getStudioScenePropMetadata(component);
    assert.ok(metadata, component);
    assert.equal(metadata.component, component);
    const names = metadata.fields.map((field) => field.name);
    assert.equal(new Set(names).size, names.length, `${component} fields unique`);
    for (const field of metadata.fields) {
      assert.ok(field.kind);
      assert.equal(
        getStudioScenePropFieldMetadata(component, field.name)?.name,
        field.name,
      );
    }
  }
  assert.equal(getStudioScenePropMetadata('S01Local'), null);
  assert.equal(getStudioScenePropFieldMetadata('S01Local', 'background'), null);
  assert.equal(getStudioScenePropFieldMetadata('image', 'src')?.pattern, 'local-image-path');
  assert.equal(getStudioScenePropFieldMetadata('image', 'missing'), null);
});

test('metadata matches the reusable scene props schemas', () => {
  for (const component of REUSABLE_SCENE_IDS) {
    const metadata = getStudioScenePropMetadata(component);
    assert.ok(metadata, component);
    const schemaPath = path.join(
      repoRoot,
      'contracts',
      'scene-props',
      `${component}.schema.json`,
    );
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as SchemaObject;
    assert.equal(schema.type, 'object', `${component} root type`);
    assert.equal(
      schema.additionalProperties,
      false,
      `${component} additionalProperties`,
    );
    assertMetadataMatchesSchemaField(
      {kind: 'object', fields: metadata.fields},
      schema,
      component,
    );
    assert.deepEqual(
      [...(schema.required ?? [])].sort(),
      metadata.fields
        .filter((field) => field.required === true)
        .map((field) => field.name)
        .sort(),
      `${component} required fields`,
    );
    for (const field of metadata.fields) {
      if (field.kind === 'string' && field.minLength !== undefined) {
        assert.ok(
          field.minLength >= 0,
          `${component}.${field.name} minLength sanity`,
        );
      }
    }
  }
});

test('metadata validates all existing reusable scene fixtures without issues', () => {
  for (const component of REUSABLE_SCENE_IDS) {
    const props = validPropsByScene[component];
    assert.ok(props, component);
    assert.deepEqual(
      validateStudioSceneProps(component, props, 'studio-intro'),
      [],
      component,
    );
  }
});

test('validation reports clear string, array, object, and unknown-field issues', () => {
  const issues = validateStudioScenePropsAgainstMetadata(
    getStudioScenePropMetadata('comparison')!,
    {
      eyebrow: '',
      heading: 'x'.repeat(91),
      left: {
        label: '',
        title: 'x'.repeat(61),
        points: ['only one', 'x'.repeat(81), 'extra'],
        extra: true,
      },
      right: {label: 'RIGHT', title: 'Right', points: ['One', 'Two']},
      unknown: 'value',
    },
    'studio-intro',
  );
  const byPath = new Map(issues.map((issue) => [issue.path, issue.message]));
  assert.match(byPath.get('eyebrow') ?? '', /must not be empty/);
  assert.match(byPath.get('heading') ?? '', /91 characters|90 characters/);
  assert.match(byPath.get('left.label') ?? '', /must not be empty/);
  assert.match(byPath.get('left.title') ?? '', /60 characters or fewer/);
  assert.match(byPath.get('left.points[1]') ?? '', /80 characters or fewer/);
  assert.match(byPath.get('left.extra') ?? '', /not a supported field/);
  assert.match(byPath.get('unknown') ?? '', /not a supported property/);

  const nestedArray = validateStudioSceneProps('statistics', {
    heading: 'Stats',
    stats: [
      {value: '123456789', label: ''},
      {value: '1', label: 'Ok', extra: true},
    ],
  });
  assert.ok(
    nestedArray.some((issue) => issue.path === 'stats[0].value'),
  );
  assert.ok(
    nestedArray.some((issue) => issue.path === 'stats[0].label'),
  );
  assert.ok(nestedArray.some((issue) => issue.path === 'stats[1].extra'));

  const missingRequired = validateStudioSceneProps('timeline', {
    heading: 'Heading',
    steps: [{label: 'ONE', title: 'First'}],
  });
  assert.ok(missingRequired.some((issue) => issue.path === 'steps'));

  const wrongTypes = validateStudioSceneProps('split-screen', {
    left: 'not-an-object',
    right: {title: 'Right'},
  });
  assert.ok(wrongTypes.some((issue) => issue.path === 'left'));
});

test('image source validation enforces local project image paths', () => {
  assert.deepEqual(
    validateStudioSceneProps(
      'image',
      {src: 'projects/studio-intro/hero.png', alt: 'Hero'},
      'studio-intro',
    ),
    [],
  );

  assert.deepEqual(
    validateStudioSceneProps(
      'image',
      {
        src: 'projects/studio-intro/hero.png',
        alt: 'Hero',
        fit: 'contain',
        positionX: 25,
        positionY: 75,
        scale: 1.5,
        cropTop: 5,
        cropRight: 10,
        cropBottom: 5,
        cropLeft: 10,
      },
      'studio-intro',
    ),
    [],
  );

  const visualIssues = validateStudioSceneProps(
    'image',
    {
      src: 'projects/studio-intro/hero.png',
      alt: 'Hero',
      fit: 'stretch',
      positionX: 101,
      positionY: -1,
      scale: 0.1,
      cropTop: 50,
      cropLeft: 50,
    },
    'studio-intro',
  );
  const visualPaths = new Set(visualIssues.map((issue) => issue.path));
  for (const field of [
    'fit',
    'positionX',
    'positionY',
    'scale',
    'cropTop',
    'cropLeft',
  ]) {
    assert.ok(visualPaths.has(field), field);
  }

  for (const invalidSrc of [
    'https://example.com/hero.png',
    '/projects/studio-intro/hero.png',
    'projects/studio-intro/../secret.png',
    'projects/studio-intro/hero.svg',
    'projects/studio-intro/hero.PNG',
    'data:image/png;base64,AAAA',
  ]) {
    const issues = validateStudioSceneProps(
      'image',
      {src: invalidSrc, alt: 'Hero'},
      'studio-intro',
    );
    assert.ok(
      issues.some((issue) => issue.path === 'src'),
      invalidSrc,
    );
  }

  const crossProject = validateStudioSceneProps(
    'image',
    {src: 'projects/other-project/hero.webp', alt: 'Hero'},
    'studio-intro',
  );
  assert.equal(crossProject.length, 1);
  assert.equal(crossProject[0]?.path, 'src');
  assert.match(crossProject[0]?.message ?? '', /projects\/studio-intro\//);
});

test('generic value validation supports number, boolean, array, and object constraints', () => {
  const numberIssues = validateStudioScenePropValue(
    {kind: 'number', required: true, integer: true, min: 1, max: 5},
    3.5,
    'count',
  );
  assert.ok(numberIssues.some((issue) => /integer/.test(issue.message)));

  const booleanIssues = validateStudioScenePropValue(
    {kind: 'boolean', required: true},
    'yes',
    'enabled',
  );
  assert.ok(booleanIssues.some((issue) => /true or false/.test(issue.message)));

  const arrayIssues = validateStudioScenePropValue(
    {
      kind: 'array',
      required: true,
      minItems: 2,
      maxItems: 2,
      items: {kind: 'string', minLength: 1, maxLength: 3},
    },
    ['ok', 'toolong', 'extra'],
    'items',
  );
  assert.ok(arrayIssues.some((issue) => issue.path === 'items'));
  assert.ok(arrayIssues.some((issue) => issue.path === 'items[1]'));

  const objectIssues = validateStudioScenePropValue(
    {
      kind: 'object',
      required: true,
      fields: [
        {name: 'name', kind: 'string', required: true, minLength: 1},
      ],
    },
    {extra: true},
    'profile',
  );
  assert.ok(
    objectIssues.some((issue) => issue.path === 'profile.name'),
  );
  assert.ok(
    objectIssues.some((issue) => issue.path === 'profile.extra'),
  );
});
