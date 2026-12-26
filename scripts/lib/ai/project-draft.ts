import {createHash} from 'node:crypto';
import type {CanonicalProjectManifest} from '../../../src/lib/project-manifest';
import type {
  ResolvedScenePlan,
  ScriptPlan,
} from '../../../src/lib/resolve-plan';
import type {SceneCatalogContext} from './scene-catalog-context';
import type {GenerateValidatedScriptResult} from './script-generation';
import {validateGeneratedScript} from './validate-script-output';

export const DEFAULT_PROJECT_FPS = 30;
export const DEFAULT_PROJECT_WIDTH = 1920;
export const DEFAULT_PROJECT_HEIGHT = 1080;
export const DEFAULT_PROJECT_ASPECT_RATIO = '16:9';
export const PROJECT_DRAFT_SCHEMA_VERSION = 1;

const WINDOWS_RESERVED_NAMES: ReadonlySet<string> = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

export type ProjectMetadataInput = {
  /** Required project folder slug; must be a safe lower-kebab-case segment. */
  readonly slug: string;
  /** Defaults to the validated generated script title. */
  readonly title?: string;
  /** Defaults to the validated generated script template. */
  readonly template?: string;
  /** Defaults to the validated generated script style. */
  readonly style?: string;
  /** Defaults to deterministic PascalCase derived from slug. */
  readonly compositionId?: string;
  /** Defaults to DEFAULT_PROJECT_FPS (30). */
  readonly fps?: number;
  /** Defaults to DEFAULT_PROJECT_WIDTH (1920). */
  readonly width?: number;
  /** Defaults to DEFAULT_PROJECT_HEIGHT (1080). */
  readonly height?: number;
  /** Defaults to DEFAULT_PROJECT_ASPECT_RATIO ("16:9"). */
  readonly aspectRatio?: string;
};

export type ExistingProjectMetadata = {
  readonly slug: string;
  readonly compositionId: string;
};

export type ValidatedScriptGeneration = Extract<
  GenerateValidatedScriptResult,
  {valid: true}
>;

export type BuildProjectDraftOptions = {
  readonly metadata: ProjectMetadataInput;
  readonly generation: ValidatedScriptGeneration;
  readonly context: SceneCatalogContext;
  /** Supplied existing project metadata for collision checks; no discovery. */
  readonly existingProjects?: readonly ExistingProjectMetadata[];
};

export type ProjectDraftMetadata = {
  readonly schemaVersion: typeof PROJECT_DRAFT_SCHEMA_VERSION;
  readonly slug: string;
  readonly title: string;
  readonly template: string;
  readonly style: string;
  readonly compositionId: string;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: string;
  readonly durationInFrames: number;
  readonly durationSeconds: number;
  readonly sceneCount: number;
};

export type ProjectDraftFiles = {
  readonly projectJson: string;
  readonly scriptJson: string;
  readonly draftJson: string;
};

export type ProjectDraftHashes = {
  readonly projectJson: string;
  readonly scriptJson: string;
};

export type ProjectDraftIntegrity = {
  readonly hashes: ProjectDraftHashes;
  readonly draftId: string;
};

export type ProjectDraft = {
  readonly metadata: ProjectDraftMetadata;
  readonly project: CanonicalProjectManifest;
  readonly script: ScriptPlan;
  readonly files: ProjectDraftFiles;
  readonly hashes: ProjectDraftHashes;
  readonly draftId: string;
};

type Scalar = string | number | boolean | null;
type JsonValue = Scalar | JsonValue[] | {[key: string]: JsonValue};

const compareStrings = (a: string, b: string): number => {
  return a < b ? -1 : a > b ? 1 : 0;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

const getContractPattern = (
  projectSchema: Readonly<Record<string, unknown>>,
  propertyName: string,
): RegExp => {
  const properties = projectSchema.properties;
  if (!isPlainObject(properties)) {
    throw new Error(
      'Scene catalog context project schema is missing properties.',
    );
  }
  const property = properties[propertyName];
  if (!isPlainObject(property) || typeof property.pattern !== 'string') {
    throw new Error(
      `Scene catalog context project schema is missing the "${propertyName}" pattern.`,
    );
  }
  try {
    return new RegExp(property.pattern);
  } catch {
    throw new Error(
      `Scene catalog context project schema has an invalid "${propertyName}" pattern.`,
    );
  }
};

const validateSlug = (
  slug: unknown,
  slugPattern: RegExp,
): string => {
  if (typeof slug !== 'string' || slug.length === 0) {
    throw new Error('Project slug must be a non-empty string.');
  }
  if (slug.trim() !== slug) {
    throw new Error('Project slug must not start or end with whitespace.');
  }
  if (
    slug === '.' ||
    slug === '..' ||
    slug.includes('/') ||
    slug.includes('\\') ||
    slug.includes('\0') ||
    slug.includes(':') ||
    /[\u0000-\u001f\u007f]/.test(slug)
  ) {
    throw new Error(
      `Project slug "${slug}" contains unsafe path characters or traversal segments.`,
    );
  }
  if (WINDOWS_RESERVED_NAMES.has(slug.toLowerCase())) {
    throw new Error(
      `Project slug "${slug}" is a Windows reserved device name and cannot be used as a project folder.`,
    );
  }
  if (!slugPattern.test(slug)) {
    throw new Error(
      `Project slug "${slug}" must use lowercase letters, digits, and single hyphens between segments.`,
    );
  }
  return slug;
};

/**
 * Validates a project draft slug with the same contract-derived pattern,
 * reserved-name, and unsafe-path rules used by buildProjectDraft.
 */
export const validateProjectDraftSlug = (
  slug: unknown,
  projectSchema: Readonly<Record<string, unknown>>,
): string => {
  if (!isPlainObject(projectSchema)) {
    throw new Error('Project schema must be a plain object.');
  }
  return validateSlug(slug, getContractPattern(projectSchema, 'slug'));
};

const deriveCompositionId = (
  slug: string,
  compositionIdPattern: RegExp,
): string => {
  const segments = slug.split('-').filter((segment) => segment.length > 0);
  const pascal = segments
    .map(
      (segment) =>
        segment.charAt(0).toUpperCase() + segment.slice(1),
    )
    .join('');
  const candidate = /^[0-9]/.test(pascal) ? `Project${pascal}` : pascal;
  if (!compositionIdPattern.test(candidate)) {
    throw new Error(
      `Could not derive a valid compositionId from project slug "${slug}".`,
    );
  }
  return candidate;
};

const validateCompositionId = (
  compositionId: unknown,
  compositionIdPattern: RegExp,
): string => {
  if (typeof compositionId !== 'string' || compositionId.length === 0) {
    throw new Error('Composition ID must be a non-empty string.');
  }
  if (!compositionIdPattern.test(compositionId)) {
    throw new Error(
      `Composition ID "${compositionId}" must start with an uppercase letter and contain only letters and digits.`,
    );
  }
  return compositionId;
};

const canonicalizeJsonValue = (
  value: unknown,
  path: string,
  stack: Set<object>,
): JsonValue => {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(
        `Draft data at ${path} must contain finite JSON numbers only.`,
      );
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (stack.has(value)) {
      throw new Error(`Draft data at ${path} must not contain circular references.`);
    }
    stack.add(value);
    const result = value.map((item, index) =>
      canonicalizeJsonValue(item, `${path}[${index}]`, stack),
    );
    stack.delete(value);
    return result;
  }
  if (isPlainObject(value)) {
    if (stack.has(value)) {
      throw new Error(`Draft data at ${path} must not contain circular references.`);
    }
    stack.add(value);
    const result: Record<string, JsonValue> = {};
    for (const key of Object.keys(value).sort(compareStrings)) {
      const item = value[key];
      if (item === undefined) {
        throw new Error(`Draft data at ${path}.${key} must be JSON-compatible.`);
      }
      // Define own properties explicitly so keys such as "__proto__" cannot
      // invoke the inherited prototype setter or disappear from JSON output.
      Object.defineProperty(result, key, {
        value: canonicalizeJsonValue(item, `${path}.${key}`, stack),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    stack.delete(value);
    return result;
  }
  throw new Error(
    `Draft data at ${path} must contain JSON-compatible data only; executable or non-JSON values are not allowed.`,
  );
};

/**
 * Serializes draft data deterministically with recursively sorted object keys
 * and a trailing newline.
 */
export const serializeCanonicalDraftJson = (value: unknown): string => {
  return `${JSON.stringify(canonicalizeJsonValue(value, '$', new Set()), null, 2)}\n`;
};

const sha256Hex = (content: string): string => {
  return createHash('sha256').update(content, 'utf8').digest('hex');
};

const buildDraftId = (
  slug: string,
  projectJsonHash: string,
  scriptJsonHash: string,
): string => {
  return sha256Hex(
    [
      `ai-video-studio-project-draft-v${PROJECT_DRAFT_SCHEMA_VERSION}`,
      slug,
      projectJsonHash,
      scriptJsonHash,
    ].join('\n'),
  );
};

/**
 * Computes the deterministic SHA-256 file hashes and draftId for canonical
 * project/script JSON strings.
 */
export const computeProjectDraftIntegrity = (
  slug: string,
  projectJson: string,
  scriptJson: string,
): ProjectDraftIntegrity => {
  const projectJsonHash = sha256Hex(projectJson);
  const scriptJsonHash = sha256Hex(scriptJson);
  return {
    hashes: {
      projectJson: projectJsonHash,
      scriptJson: scriptJsonHash,
    },
    draftId: buildDraftId(slug, projectJsonHash, scriptJsonHash),
  };
};

/**
 * Pure deterministic draft builder. It validates metadata and the canonical
 * script through the existing validation pipeline using the supplied scene
 * catalog context, and never performs filesystem discovery or writes.
 */
export const buildProjectDraft = (
  options: BuildProjectDraftOptions,
): ProjectDraft => {
  if (!options || !isPlainObject(options.metadata)) {
    throw new Error('Project draft metadata is required.');
  }
  if (!options.context) {
    throw new Error(
      'Scene catalog context is required to build a project draft.',
    );
  }
  const generation = options.generation;
  if (
    !generation ||
    generation.valid !== true ||
    !generation.script ||
    !generation.resolvedPlan
  ) {
    throw new Error(
      'A valid canonical script generation result is required to build a project draft.',
    );
  }
  if (generation.resolvedPlan.source !== 'script') {
    throw new Error(
      'Project drafts require a canonical script generation result.',
    );
  }

  const projectSchema = options.context.projectSchema;
  const compositionIdPattern = getContractPattern(
    projectSchema,
    'compositionId',
  );

  const metadata = options.metadata;
  const slug = validateProjectDraftSlug(metadata.slug, projectSchema);

  const scriptData = canonicalizeJsonValue(
    generation.script,
    'script',
    new Set(),
  ) as unknown as ScriptPlan;
  const durationInFrames = generation.resolvedPlan.totalDurationInFrames;

  const title =
    metadata.title !== undefined ? metadata.title : scriptData.title;
  const template =
    metadata.template !== undefined
      ? metadata.template
      : scriptData.template;
  const style =
    metadata.style !== undefined ? metadata.style : scriptData.style;
  const fps = metadata.fps ?? DEFAULT_PROJECT_FPS;
  const width = metadata.width ?? DEFAULT_PROJECT_WIDTH;
  const height = metadata.height ?? DEFAULT_PROJECT_HEIGHT;
  const aspectRatio = metadata.aspectRatio ?? DEFAULT_PROJECT_ASPECT_RATIO;

  const compositionId =
    metadata.compositionId !== undefined
      ? validateCompositionId(
          metadata.compositionId,
          compositionIdPattern,
        )
      : deriveCompositionId(slug, compositionIdPattern);

  const existingProjects = options.existingProjects ?? [];
  if (!Array.isArray(existingProjects)) {
    throw new Error('Existing project metadata must be an array.');
  }
  const slugCollision = existingProjects.find(
    (project) => project.slug === slug,
  );
  if (slugCollision) {
    throw new Error(
      `Project slug "${slug}" is already used by an existing project.`,
    );
  }
  const compositionIdCollision = existingProjects.find(
    (project) => project.compositionId === compositionId,
  );
  if (compositionIdCollision) {
    throw new Error(
      `Composition ID "${compositionId}" is already used by existing project "${compositionIdCollision.slug}".`,
    );
  }

  const candidateProject: CanonicalProjectManifest = {
    slug,
    title,
    template,
    style,
    compositionId,
    fps,
    width,
    height,
    aspectRatio,
    durationInFrames,
    script: 'script.json',
  };

  const validation = validateGeneratedScript({
    script: scriptData,
    project: candidateProject,
    context: options.context,
  });
  if (!validation.valid) {
    throw new Error(
      `Invalid project draft metadata or script: ${validation.errors.join('; ')}`,
    );
  }

  const project = validation.project;
  const script = validation.script;
  const resolvedPlan: ResolvedScenePlan = validation.resolvedPlan;

  if (resolvedPlan.totalDurationInFrames !== durationInFrames) {
    throw new Error(
      `Resolved script duration ${resolvedPlan.totalDurationInFrames} frames does not match draft durationInFrames ${durationInFrames}.`,
    );
  }

  const projectJson = serializeCanonicalDraftJson(project);
  const scriptJson = serializeCanonicalDraftJson(script);
  const integrity = computeProjectDraftIntegrity(slug, projectJson, scriptJson);
  const projectJsonHash = integrity.hashes.projectJson;
  const scriptJsonHash = integrity.hashes.scriptJson;
  const draftId = integrity.draftId;

  const draftMetadata: ProjectDraftMetadata = {
    schemaVersion: PROJECT_DRAFT_SCHEMA_VERSION,
    slug: project.slug,
    title: project.title,
    template: project.template,
    style: project.style,
    compositionId: project.compositionId,
    fps: project.fps,
    width: project.width,
    height: project.height,
    aspectRatio: project.aspectRatio,
    durationInFrames: validation.totalDurationInFrames,
    durationSeconds: validation.durationSeconds,
    sceneCount: script.scenes.length,
  };

  const draftJsonValue = {
    schemaVersion: PROJECT_DRAFT_SCHEMA_VERSION,
    slug: project.slug,
    draftId,
    files: {
      'project.json': projectJsonHash,
      'script.json': scriptJsonHash,
    },
    validation: {
      valid: true,
      sceneCount: script.scenes.length,
      totalDurationInFrames: validation.totalDurationInFrames,
      durationSeconds: validation.durationSeconds,
    },
  };
  const draftJson = serializeCanonicalDraftJson(draftJsonValue);

  return {
    metadata: draftMetadata,
    project: JSON.parse(projectJson) as CanonicalProjectManifest,
    script: JSON.parse(scriptJson) as ScriptPlan,
    files: {
      projectJson,
      scriptJson,
      draftJson,
    },
    hashes: {
      projectJson: projectJsonHash,
      scriptJson: scriptJsonHash,
    },
    draftId,
  };
};
