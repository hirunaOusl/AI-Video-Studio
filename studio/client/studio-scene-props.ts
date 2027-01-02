import type {StudioScene} from '../shared/studio-document';

export type StudioScenePropKind =
  | 'string'
  | 'number'
  | 'boolean'
  | 'array'
  | 'object';

export type StudioScenePropPattern = 'local-image-path' | 'hex-color';

export type StudioScenePropValueMetadata = {
  readonly kind: StudioScenePropKind;
  readonly required?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: StudioScenePropPattern;
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
  readonly enum?: readonly string[];
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly items?: StudioScenePropValueMetadata;
  readonly fields?: readonly StudioScenePropFieldMetadata[];
};

export type StudioScenePropFieldMetadata = StudioScenePropValueMetadata & {
  readonly name: string;
};

export type StudioScenePropMetadata = {
  readonly component: string;
  readonly fields: readonly StudioScenePropFieldMetadata[];
};

export type StudioScenePropValidationIssue = {
  readonly path: string;
  readonly message: string;
};

const LOCAL_IMAGE_PATH_PATTERN =
  /^projects\/[a-z0-9]+(?:-[a-z0-9]+)*\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|webp)$/;
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

const requiredString = (
  name: string,
  maxLength?: number,
  options: {
    readonly minLength?: number;
    readonly pattern?: StudioScenePropPattern;
  } = {},
): StudioScenePropFieldMetadata => ({
  name,
  kind: 'string',
  required: true,
  minLength: options.minLength ?? 1,
  ...(maxLength !== undefined ? {maxLength} : {}),
  ...(options.pattern !== undefined ? {pattern: options.pattern} : {}),
});

const optionalString = (
  name: string,
  maxLength: number,
): StudioScenePropFieldMetadata => ({
  name,
  kind: 'string',
  required: false,
  minLength: 1,
  maxLength,
});

const optionalEnum = (
  name: string,
  values: readonly string[],
): StudioScenePropFieldMetadata => ({
  name,
  kind: 'string',
  required: false,
  enum: values,
});

const optionalColor = (
  name: string,
): StudioScenePropFieldMetadata => ({
  name,
  kind: 'string',
  required: false,
  pattern: 'hex-color',
});

const optionalNumber = (
  name: string,
  min: number,
  max: number,
): StudioScenePropFieldMetadata => ({
  name,
  kind: 'number',
  required: false,
  min,
  max,
});

const requiredStringArray = (
  name: string,
  minItems: number,
  maxItems: number,
  itemMaxLength: number,
): StudioScenePropFieldMetadata => ({
  name,
  kind: 'array',
  required: true,
  minItems,
  maxItems,
  items: {
    kind: 'string',
    minLength: 1,
    maxLength: itemMaxLength,
  },
});

const optionalStringArray = (
  name: string,
  minItems: number,
  maxItems: number,
  itemMaxLength: number,
): StudioScenePropFieldMetadata => ({
  name,
  kind: 'array',
  required: false,
  minItems,
  maxItems,
  items: {
    kind: 'string',
    minLength: 1,
    maxLength: itemMaxLength,
  },
});

const requiredObject = (
  name: string,
  fields: readonly StudioScenePropFieldMetadata[],
): StudioScenePropFieldMetadata => ({
  name,
  kind: 'object',
  required: true,
  fields,
});

const requiredObjectArray = (
  name: string,
  minItems: number,
  maxItems: number,
  fields: readonly StudioScenePropFieldMetadata[],
): StudioScenePropFieldMetadata => ({
  name,
  kind: 'array',
  required: true,
  minItems,
  maxItems,
  items: {
    kind: 'object',
    fields,
  },
});

const sceneMetadata = (
  component: string,
  fields: readonly StudioScenePropFieldMetadata[],
): StudioScenePropMetadata => ({
  component,
  fields,
});

export const STUDIO_SCENE_PROP_METADATA: Readonly<
  Record<string, StudioScenePropMetadata>
> = {
  hook: sceneMetadata('hook', [
    requiredString('eyebrow', 40),
    requiredString('headline', 90),
    requiredString('support', 160),
    optionalColor('backgroundColor'),
  ]),
  title: sceneMetadata('title', [
    requiredString('title', 80),
    optionalString('eyebrow', 40),
    optionalString('subtitle', 140),
    optionalColor('backgroundColor'),
  ]),
  text: sceneMetadata('text', [
    optionalString('eyebrow', 40),
    requiredString('heading', 90),
    requiredString('body', 280),
    optionalStringArray('bullets', 1, 4, 90),
    optionalColor('backgroundColor'),
  ]),
  image: sceneMetadata('image', [
    requiredString('src', undefined, {pattern: 'local-image-path'}),
    requiredString('alt', 120),
    optionalString('eyebrow', 40),
    optionalString('title', 80),
    optionalString('caption', 140),
    optionalEnum('fit', ['cover', 'contain', 'fill']),
    optionalNumber('positionX', 0, 100),
    optionalNumber('positionY', 0, 100),
    optionalNumber('scale', 0.25, 3),
    optionalNumber('cropTop', 0, 45),
    optionalNumber('cropRight', 0, 45),
    optionalNumber('cropBottom', 0, 45),
    optionalNumber('cropLeft', 0, 45),
    optionalColor('backgroundColor'),
  ]),
  'split-screen': sceneMetadata('split-screen', [
    optionalString('eyebrow', 40),
    optionalString('heading', 80),
    requiredObject('left', [
      requiredString('title', 60),
      optionalString('body', 160),
    ]),
    requiredObject('right', [
      requiredString('title', 60),
      optionalString('body', 160),
    ]),
    optionalColor('backgroundColor'),
  ]),
  comparison: sceneMetadata('comparison', [
    optionalString('eyebrow', 40),
    requiredString('heading', 90),
    requiredObject('left', [
      requiredString('label', 30),
      requiredString('title', 60),
      requiredStringArray('points', 2, 4, 80),
    ]),
    requiredObject('right', [
      requiredString('label', 30),
      requiredString('title', 60),
      requiredStringArray('points', 2, 4, 80),
    ]),
    optionalColor('backgroundColor'),
  ]),
  timeline: sceneMetadata('timeline', [
    optionalString('eyebrow', 40),
    requiredString('heading', 80),
    requiredObjectArray('steps', 2, 5, [
      requiredString('label', 24),
      requiredString('title', 60),
      optionalString('description', 140),
    ]),
    optionalColor('backgroundColor'),
  ]),
  quote: sceneMetadata('quote', [
    optionalString('eyebrow', 40),
    requiredString('quote', 220),
    requiredString('attribution', 60),
    optionalString('role', 60),
    optionalColor('backgroundColor'),
  ]),
  statistics: sceneMetadata('statistics', [
    optionalString('eyebrow', 40),
    requiredString('heading', 90),
    requiredObjectArray('stats', 1, 3, [
      requiredString('value', 8),
      requiredString('label', 60),
    ]),
    optionalColor('backgroundColor'),
  ]),
  cta: sceneMetadata('cta', [
    requiredString('eyebrow', 40),
    requiredString('headline', 90),
    requiredString('support', 160),
    requiredString('action', 60),
    optionalColor('backgroundColor'),
  ]),
};

export const getStudioScenePropMetadata = (
  component: string,
): StudioScenePropMetadata | null => {
  if (!Object.hasOwn(STUDIO_SCENE_PROP_METADATA, component)) {
    return null;
  }
  return STUDIO_SCENE_PROP_METADATA[component] ?? null;
};

export const getStudioScenePropFieldMetadata = (
  component: string,
  propertyName: string,
): StudioScenePropFieldMetadata | null => {
  const metadata = getStudioScenePropMetadata(component);
  if (metadata === null) {
    return null;
  }
  return metadata.fields.find((field) => field.name === propertyName) ?? null;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const pushIssue = (
  issues: StudioScenePropValidationIssue[],
  path: string,
  message: string,
): void => {
  issues.push({path, message});
};

const validateStringValue = (
  metadata: StudioScenePropValueMetadata,
  value: string,
  path: string,
  projectSlug: string | undefined,
  issues: StudioScenePropValidationIssue[],
): void => {
  if (metadata.minLength !== undefined && value.length < metadata.minLength) {
    pushIssue(
      issues,
      path,
      metadata.minLength === 1
        ? `${path} must not be empty.`
        : `${path} must be at least ${metadata.minLength} characters.`,
    );
  }
  if (metadata.maxLength !== undefined && value.length > metadata.maxLength) {
    pushIssue(
      issues,
      path,
      `${path} must be ${metadata.maxLength} characters or fewer.`,
    );
  }
  if (
    metadata.enum !== undefined &&
    !metadata.enum.includes(value)
  ) {
    pushIssue(
      issues,
      path,
      `${path} must be one of: ${metadata.enum.join(', ')}.`,
    );
  }
  if (
    metadata.pattern === 'hex-color' &&
    !HEX_COLOR_PATTERN.test(value)
  ) {
    pushIssue(
      issues,
      path,
      `${path} must be a 6-digit hex color (for example #07090D).`,
    );
  }
  if (metadata.pattern === 'local-image-path') {
    if (!LOCAL_IMAGE_PATH_PATTERN.test(value)) {
      pushIssue(
        issues,
        path,
        `${path} must be a local project image path (projects/<slug>/… ending in .png, .jpg, .jpeg, or .webp).`,
      );
    } else if (
      projectSlug !== undefined &&
      !value.startsWith(`projects/${projectSlug}/`)
    ) {
      pushIssue(
        issues,
        path,
        `${path} must reference files under projects/${projectSlug}/.`,
      );
    }
  }
};

export const validateStudioScenePropValue = (
  metadata: StudioScenePropValueMetadata,
  value: unknown,
  path: string,
  projectSlug?: string,
  issues: StudioScenePropValidationIssue[] = [],
): readonly StudioScenePropValidationIssue[] => {
  if (value === undefined) {
    if (metadata.required === true) {
      pushIssue(issues, path, `${path} is required.`);
    }
    return issues;
  }

  if (metadata.kind === 'string') {
    if (typeof value !== 'string') {
      pushIssue(issues, path, `${path} must be a string.`);
      return issues;
    }
    validateStringValue(metadata, value, path, projectSlug, issues);
    return issues;
  }

  if (metadata.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      pushIssue(issues, path, `${path} must be a number.`);
      return issues;
    }
    if (metadata.integer === true && !Number.isInteger(value)) {
      pushIssue(issues, path, `${path} must be an integer.`);
    }
    if (metadata.min !== undefined && value < metadata.min) {
      pushIssue(
        issues,
        path,
        `${path} must be at least ${metadata.min}.`,
      );
    }
    if (metadata.max !== undefined && value > metadata.max) {
      pushIssue(issues, path, `${path} must be at most ${metadata.max}.`);
    }
    return issues;
  }

  if (metadata.kind === 'boolean') {
    if (typeof value !== 'boolean') {
      pushIssue(issues, path, `${path} must be true or false.`);
    }
    return issues;
  }

  if (metadata.kind === 'array') {
    if (!Array.isArray(value)) {
      pushIssue(issues, path, `${path} must be an array.`);
      return issues;
    }
    if (metadata.minItems !== undefined && value.length < metadata.minItems) {
      pushIssue(
        issues,
        path,
        `${path} must contain at least ${metadata.minItems} item(s).`,
      );
    }
    if (metadata.maxItems !== undefined && value.length > metadata.maxItems) {
      pushIssue(
        issues,
        path,
        `${path} must contain at most ${metadata.maxItems} item(s).`,
      );
    }
    if (metadata.items !== undefined) {
      value.forEach((item, index) => {
        validateStudioScenePropValue(
          metadata.items as StudioScenePropValueMetadata,
          item,
          `${path}[${index}]`,
          projectSlug,
          issues,
        );
      });
    }
    return issues;
  }

  if (!isRecord(value)) {
    pushIssue(issues, path, `${path} must be an object.`);
    return issues;
  }
  const fields = metadata.fields ?? [];
  const knownFields = new Set(fields.map((field) => field.name));
  for (const field of fields) {
    validateStudioScenePropValue(
      field,
      value[field.name],
      `${path}.${field.name}`,
      projectSlug,
      issues,
    );
  }
  for (const key of Object.keys(value)) {
    if (!knownFields.has(key)) {
      pushIssue(
        issues,
        `${path}.${key}`,
        `${path}.${key} is not a supported field.`,
      );
    }
  }
  return issues;
};

export const validateStudioScenePropsAgainstMetadata = (
  metadata: StudioScenePropMetadata,
  props: unknown,
  projectSlug?: string,
): readonly StudioScenePropValidationIssue[] => {
  const issues: StudioScenePropValidationIssue[] = [];
  if (!isRecord(props)) {
    pushIssue(issues, 'props', 'Scene props must be an object.');
    return issues;
  }
  const knownFields = new Set(metadata.fields.map((field) => field.name));
  for (const field of metadata.fields) {
    validateStudioScenePropValue(
      field,
      props[field.name],
      field.name,
      projectSlug,
      issues,
    );
  }
  for (const key of Object.keys(props)) {
    if (!knownFields.has(key)) {
      pushIssue(
        issues,
        key,
        `${key} is not a supported property for component "${metadata.component}".`,
      );
    }
  }
  return issues;
};

export const validateStudioSceneProps = (
  component: string,
  props: unknown,
  projectSlug?: string,
): readonly StudioScenePropValidationIssue[] => {
  const metadata = getStudioScenePropMetadata(component);
  if (metadata === null) {
    return [];
  }
  return validateStudioScenePropsAgainstMetadata(metadata, props, projectSlug);
};

export const getStudioScenePropValidationIssues = (
  scene: Pick<StudioScene, 'component' | 'props'>,
  projectSlug?: string,
): readonly StudioScenePropValidationIssue[] => {
  return validateStudioSceneProps(scene.component, scene.props, projectSlug);
};
