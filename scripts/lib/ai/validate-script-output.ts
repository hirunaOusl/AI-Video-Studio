import type {CanonicalProjectManifest} from '../../../src/lib/project-manifest';
import type {
  ResolvedScenePlan,
  ScriptPlan,
} from '../../../src/lib/resolve-plan';
import {validateScriptProjectData} from '../../../src/lib/validate-script';
import {
  buildSceneCatalogContext,
  type SceneCatalogContext,
} from './scene-catalog-context';

export type GeneratedScriptProjectContext = {
  readonly slug: string;
  readonly title: string;
  readonly template: string;
  readonly style: string;
  readonly compositionId?: string;
  readonly fps?: number;
  readonly width?: number;
  readonly height?: number;
  readonly aspectRatio?: string;
  readonly durationInFrames?: number;
};

export type ValidateGeneratedScriptOptions = {
  readonly script: unknown;
  readonly project?: Partial<GeneratedScriptProjectContext>;
  readonly context?: SceneCatalogContext;
  readonly rootDir?: string;
};

export type ValidateGeneratedScriptResult =
  | {
      readonly valid: true;
      readonly source: 'script';
      readonly project: CanonicalProjectManifest;
      readonly script: ScriptPlan;
      readonly resolvedPlan: ResolvedScenePlan;
      readonly totalDurationInFrames: number;
      readonly durationSeconds: number;
    }
  | {
      readonly valid: false;
      readonly errors: string[];
    };

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

const resolveMetadataString = (
  value: unknown,
  fallback: unknown,
): string => {
  if (value !== undefined) {
    return typeof value === 'string' ? value : '';
  }
  return typeof fallback === 'string' ? fallback : '';
};

const computeSceneDuration = (rawScenes: unknown): number => {
  if (!Array.isArray(rawScenes) || rawScenes.length === 0) {
    return 1;
  }
  let total = 0;
  for (const scene of rawScenes) {
    if (!isPlainObject(scene)) {
      return 1;
    }
    const duration = scene.durationInFrames;
    if (
      typeof duration !== 'number' ||
      !Number.isFinite(duration) ||
      !Number.isInteger(duration) ||
      duration <= 0
    ) {
      return 1;
    }
    total += duration;
  }
  return total > 0 ? total : 1;
};

const buildCandidateProject = (
  script: unknown,
  project: Partial<GeneratedScriptProjectContext> | undefined,
): CanonicalProjectManifest => {
  const rawScript = isPlainObject(script) ? script : {};
  const slug = resolveMetadataString(project?.slug, rawScript.projectSlug);
  const title = resolveMetadataString(project?.title, rawScript.title);
  const template = resolveMetadataString(project?.template, rawScript.template);
  const style = resolveMetadataString(project?.style, rawScript.style);
  const compositionId =
    project?.compositionId !== undefined
      ? project.compositionId
      : 'GeneratedProject';

  return {
    slug,
    title,
    template,
    style,
    compositionId,
    fps: project?.fps ?? 30,
    width: project?.width ?? 1920,
    height: project?.height ?? 1080,
    aspectRatio: project?.aspectRatio ?? '16:9',
    durationInFrames:
      project?.durationInFrames ?? computeSceneDuration(rawScript.scenes),
    script: 'script.json',
  };
};

/**
 * Validates a parsed canonical script using the existing Ajv schemas and
 * validateScriptProjectData pipeline, including template/style constraints,
 * registered components, props schemas, slot coverage, and timeline rules.
 * Local scene components are intentionally not allowed for AI-generated data.
 */
export const validateGeneratedScript = (
  options: ValidateGeneratedScriptOptions,
): ValidateGeneratedScriptResult => {
  const context =
    options.context ??
    buildSceneCatalogContext(options.rootDir ?? process.cwd());
  const candidateProject = buildCandidateProject(options.script, options.project);

  const reusableScenePropSchemas: Record<string, Record<string, unknown>> = {};
  for (const scene of context.scenes) {
    reusableScenePropSchemas[scene.id] = scene.propsSchema as Record<
      string,
      unknown
    >;
  }

  const result = validateScriptProjectData({
    folderSlug: candidateProject.slug,
    project: candidateProject,
    script: options.script,
    projectSchema: context.projectSchema as Record<string, unknown>,
    scriptSchema: context.scriptSchema as Record<string, unknown>,
    reusableSceneIds: context.scenes.map((scene) => scene.id),
    reusableScenePropSchemas,
    localSceneComponentIds: [],
  });

  if (!result.valid) {
    return {valid: false, errors: [...result.errors]};
  }

  return {
    valid: true,
    source: 'script',
    project: result.project,
    script: result.script,
    resolvedPlan: result.resolvedPlan,
    totalDurationInFrames: result.totalDurationInFrames,
    durationSeconds: result.durationSeconds,
  };
};
