import Ajv, {type ErrorObject, type ValidateFunction} from 'ajv';
import {isStyleId} from '../registry/styles';
import {getTemplateEntry, isTemplateId} from '../registry/templates';
import {buildTimeline} from './timing';
import {
  formatAjvErrors,
  isCanonicalProjectManifest,
  type CanonicalProjectManifest,
  type ProjectManifest,
} from './validate';

export type ScriptScene = {
  id: string;
  component: string;
  slot: string;
  title: string;
  durationInFrames: number;
  props: Record<string, unknown>;
  notes?: string;
};

export type ScriptPlan = {
  projectSlug: string;
  title: string;
  template: string;
  style: string;
  scenes: ScriptScene[];
};

export type ResolvedScene = {
  id: string;
  component: string;
  slot: string;
  title: string;
  startFrame: number;
  durationInFrames: number;
  props: Record<string, unknown>;
  notes?: string;
};

/**
 * Validated, deterministic, render-ready data plan for a canonical script.
 * Phase 2B-3 produces this data only; canonical rendering integration is
 * intentionally deferred to a later phase.
 */
export type ResolvedScenePlan = {
  source: 'script';
  projectSlug: string;
  title: string;
  template: string;
  style: string;
  fps: number;
  scenes: readonly ResolvedScene[];
  totalDurationInFrames: number;
  durationSeconds: number;
};

export type ValidateScriptProjectOptions = {
  /** Name of the folder under projects/ that contains the project files. */
  folderSlug: string;
  project: unknown;
  script: unknown;
  projectSchema: Record<string, unknown>;
  scriptSchema: Record<string, unknown>;
  /** Authoritative reusable scene IDs, derived from src/registry/scenes.ts. */
  reusableSceneIds: readonly string[];
  /** Loaded props schemas keyed by reusable scene ID. */
  reusableScenePropSchemas: Readonly<
    Record<string, Record<string, unknown>>
  >;
  /** Explicit allowlist of project-local custom scene component IDs. */
  localSceneComponentIds?: readonly string[];
};

export type ScriptValidationResult =
  | {
      valid: true;
      source: 'script';
      project: CanonicalProjectManifest;
      script: ScriptPlan;
      resolvedPlan: ResolvedScenePlan;
      totalDurationInFrames: number;
      durationSeconds: number;
    }
  | {
      valid: false;
      errors: string[];
    };

const SCENE_PATH_PATTERN = /^\/scenes\/(\d+)(?:\/|$)/;

const additionalPropertyHint = (error: ErrorObject): string => {
  return error.keyword === 'additionalProperties' &&
    typeof error.params.additionalProperty === 'string'
    ? ` ("${error.params.additionalProperty}")`
    : '';
};

const getRawScene = (rawScript: unknown, index: number): unknown => {
  if (rawScript === null || typeof rawScript !== 'object') {
    return undefined;
  }
  const scenes = (rawScript as {scenes?: unknown}).scenes;
  if (!Array.isArray(scenes)) {
    return undefined;
  }
  return scenes[index];
};

/**
 * Formats scene context as: scene[1] "problem-stats", component "statistics"
 */
const formatSceneContext = (index: number, rawScene: unknown): string => {
  if (rawScene === null || typeof rawScene !== 'object') {
    return `scene[${index}]`;
  }
  const id = (rawScene as {id?: unknown}).id;
  const component = (rawScene as {component?: unknown}).component;
  const idPart =
    typeof id === 'string' && id.length > 0 ? ` "${id}"` : '';
  const componentPart =
    typeof component === 'string' && component.length > 0
      ? `, component "${component}"`
      : '';
  return `scene[${index}]${idPart}${componentPart}`;
};

const formatSceneSchemaError = (
  error: ErrorObject,
  rawScript: unknown,
): string => {
  const location = error.instancePath.length > 0 ? error.instancePath : '/';
  const base = `script.json ${location}: ${error.message ?? 'is invalid'}${additionalPropertyHint(error)}`;
  const match = SCENE_PATH_PATTERN.exec(error.instancePath);
  if (!match) {
    return base;
  }
  const index = Number.parseInt(match[1] ?? '', 10);
  if (!Number.isInteger(index)) {
    return base;
  }
  return `${base} (${formatSceneContext(index, getRawScene(rawScript, index))})`;
};

const formatPropsError = (
  sceneIndex: number,
  scene: ScriptScene,
  error: ErrorObject,
): string => {
  const location = `/scenes/${sceneIndex}/props${error.instancePath}`;
  return `script.json ${location}: ${error.message ?? 'is invalid'}${additionalPropertyHint(error)} (${formatSceneContext(sceneIndex, scene)})`;
};

/**
 * Pure deterministic resolution of a schema-valid canonical script into a
 * render-ready data plan. Throws if durations or fps are invalid.
 */
export const resolveScriptToScenePlan = (
  script: ScriptPlan,
  fps: number,
): ResolvedScenePlan => {
  const timeline = buildTimeline(script.scenes, fps);

  const scenes: ResolvedScene[] = timeline.scenes.map((scene) => {
    const resolved: ResolvedScene = {
      id: scene.id,
      component: scene.component,
      slot: scene.slot,
      title: scene.title,
      startFrame: scene.startFrame,
      durationInFrames: scene.durationInFrames,
      props: scene.props,
      ...(scene.notes !== undefined ? {notes: scene.notes} : {}),
    };
    return resolved;
  });

  return {
    source: 'script',
    projectSlug: script.projectSlug,
    title: script.title,
    template: script.template,
    style: script.style,
    fps,
    scenes,
    totalDurationInFrames: timeline.totalDurationInFrames,
    durationSeconds: timeline.durationSeconds,
  };
};

/**
 * Validates a canonical project manifest + script.json:
 * 1. project/script JSON Schemas
 * 2. project/template/style and script metadata consistency
 * 3. registry-derived reusable component IDs + explicit local allowlist,
 *    including per-component props schema validation and collision detection
 * 4. template slot membership/coverage
 * 5. deterministic timeline derivation and project duration equality
 *
 * Errors are collected in deterministic order. Missing, malformed, or
 * uncompilable reusable props schemas fail closed with configuration errors.
 */
export const validateScriptProjectData = (
  options: ValidateScriptProjectOptions,
): ScriptValidationResult => {
  const errors: string[] = [];
  const ajv = new Ajv({allErrors: true, strict: true});

  let validateProject: ValidateFunction;
  let validateScript: ValidateFunction;
  try {
    validateProject = ajv.compile(options.projectSchema);
    validateScript = ajv.compile(options.scriptSchema);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {valid: false, errors: [`Schema compilation failed: ${message}`]};
  }

  const projectSchemaValid = validateProject(options.project);
  const scriptSchemaValid = validateScript(options.script);

  if (!projectSchemaValid) {
    errors.push(
      ...formatAjvErrors('project.json', validateProject.errors),
    );
  }
  if (!scriptSchemaValid) {
    const scriptErrors = validateScript.errors ?? [];
    errors.push(
      ...scriptErrors.map((error) =>
        formatSceneSchemaError(error, options.script),
      ),
    );
  }

  if (!projectSchemaValid || !scriptSchemaValid) {
    return {valid: false, errors};
  }

  const projectCandidate = options.project as ProjectManifest;
  if (!isCanonicalProjectManifest(projectCandidate)) {
    return {
      valid: false,
      errors: [
        'project.json: expected a canonical manifest with a "script" pointer, found a legacy "scenePlan" pointer.',
      ],
    };
  }
  const project = projectCandidate;
  const script = options.script as ScriptPlan;

  // Project/template/style checks.
  if (project.slug !== options.folderSlug) {
    errors.push(
      `project.json: slug "${project.slug}" must match the project folder "${options.folderSlug}".`,
    );
  }

  if (!isTemplateId(project.template)) {
    errors.push(`project.json: unknown template "${project.template}".`);
  }

  if (!isStyleId(project.style)) {
    errors.push(`project.json: unknown style "${project.style}".`);
  }

  const template = isTemplateId(project.template)
    ? getTemplateEntry(project.template)
    : null;

  if (template) {
    if (!template.supportedStyles.includes(project.style)) {
      errors.push(
        `project.json: template "${template.id}" does not support style "${project.style}".`,
      );
    }
    if (!template.supportedAspectRatios.includes(project.aspectRatio)) {
      errors.push(
        `project.json: template "${template.id}" does not support aspect ratio "${project.aspectRatio}".`,
      );
    }
  }

  // Script metadata must agree with the canonical project manifest.
  if (script.projectSlug !== project.slug) {
    errors.push(
      `script.json: projectSlug "${script.projectSlug}" must match project.json slug "${project.slug}".`,
    );
  }
  if (script.template !== project.template) {
    errors.push(
      `script.json: template "${script.template}" must match project.json template "${project.template}".`,
    );
  }
  if (script.style !== project.style) {
    errors.push(
      `script.json: style "${script.style}" must match project.json style "${project.style}".`,
    );
  }
  if (script.title !== project.title) {
    errors.push(
      `script.json: title "${script.title}" must match project.json title "${project.title}".`,
    );
  }

  // Registry-derived scene catalog and explicit local allowlist.
  const reusableIds = [...options.reusableSceneIds];
  const reusableIdSet = new Set(reusableIds);
  const localIds = [...(options.localSceneComponentIds ?? [])];
  const localIdSet = new Set(localIds);

  const compiledPropsValidators = new Map<string, ValidateFunction>();

  for (const reusableId of reusableIds) {
    if (localIdSet.has(reusableId)) {
      errors.push(
        `Scene component ID collision: "${reusableId}" is defined as both a reusable scene and a project-local component. Rename the project-local scene.`,
      );
    }

    const propsSchema =
      options.reusableScenePropSchemas[reusableId];

    if (
      !Object.hasOwn(options.reusableScenePropSchemas, reusableId) ||
      propsSchema === undefined
    ) {
      errors.push(
        `Scene catalog configuration error: props schema for reusable scene "${reusableId}" is missing.`,
      );
      continue;
    }

    if (
      propsSchema === null ||
      typeof propsSchema !== 'object' ||
      Array.isArray(propsSchema)
    ) {
      errors.push(
        `Scene catalog configuration error: props schema for reusable scene "${reusableId}" must be a JSON object.`,
      );
      continue;
    }

    try {
      compiledPropsValidators.set(
        reusableId,
        ajv.compile(propsSchema as Record<string, unknown>),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(
        `Scene catalog configuration error: props schema for reusable scene "${reusableId}" failed to compile: ${message}`,
      );
    }
  }

  const slotIds: ReadonlySet<string> | null = template
    ? new Set<string>(template.slots.map((slot) => slot.id))
    : null;
  const coveredSlots = new Set<string>();
  const seenSceneIds = new Set<string>();

  script.scenes.forEach((scene, index) => {
    const context = formatSceneContext(index, scene);

    if (seenSceneIds.has(scene.id)) {
      errors.push(
        `script.json /scenes/${index}/id (${context}): duplicate scene id "${scene.id}".`,
      );
    }
    seenSceneIds.add(scene.id);

    if (template && slotIds) {
      if (!slotIds.has(scene.slot)) {
        errors.push(
          `script.json /scenes/${index}/slot (${context}): unknown template slot "${scene.slot}". Allowed slots for template "${project.template}": ${template.slots.map((slot) => slot.id).join(', ')}.`,
        );
      } else {
        coveredSlots.add(scene.slot);
      }
    }

    const componentId = scene.component;
    const isReusable = reusableIdSet.has(componentId);
    const isLocal = localIdSet.has(componentId);

    if (!isReusable && !isLocal) {
      errors.push(
        `script.json /scenes/${index}/component (${context}): unknown scene component "${componentId}". Reusable scenes: ${reusableIds.join(', ')}. Local scenes: ${localIds.length > 0 ? localIds.join(', ') : 'none'}.`,
      );
      return;
    }

    if (isReusable) {
      const validateProps = compiledPropsValidators.get(componentId);
      if (validateProps && !validateProps(scene.props)) {
        for (const error of validateProps.errors ?? []) {
          errors.push(formatPropsError(index, scene, error));
        }
      }
    }
    // Local custom scenes are accepted via the explicit allowlist without a
    // reusable props schema; script.schema.json still requires props: object.
  });

  if (template) {
    for (const slot of template.slots) {
      if (slot.required && !coveredSlots.has(slot.id)) {
        errors.push(
          `script.json: required template slot "${slot.id}" is not covered by any scene.`,
        );
      }
    }
  }

  let timelineTotalDurationInFrames: number | null = null;
  try {
    const timeline = buildTimeline(script.scenes, project.fps);
    timelineTotalDurationInFrames = timeline.totalDurationInFrames;

    if (timeline.totalDurationInFrames !== project.durationInFrames) {
      const breakdown = script.scenes
        .map((scene) => scene.durationInFrames)
        .join(' + ');
      errors.push(
        `project.json /durationInFrames: ${project.durationInFrames} must equal the resolved script total of ${timeline.totalDurationInFrames} frames (${breakdown}).`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`script.json: timeline error: ${message}`);
  }

  if (errors.length > 0 || timelineTotalDurationInFrames === null) {
    return {valid: false, errors};
  }

  const resolvedPlan = resolveScriptToScenePlan(script, project.fps);

  return {
    valid: true,
    source: 'script',
    project,
    script,
    resolvedPlan,
    totalDurationInFrames: resolvedPlan.totalDurationInFrames,
    durationSeconds: resolvedPlan.durationSeconds,
  };
};
