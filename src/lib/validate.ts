import Ajv, {type ErrorObject} from 'ajv';
import type {ExplainerSlotId} from '../../templates/explainer/manifest';
import {isStyleId} from '../registry/styles';
import {getTemplateEntry, isTemplateId} from '../registry/templates';

export type ProjectManifestBase = {
  slug: string;
  title: string;
  description?: string;
  template: string;
  style: string;
  compositionId: string;
  fps: number;
  width: number;
  height: number;
  aspectRatio: string;
  durationInFrames: number;
};

/** Legacy project manifest that points to scene-plan.json. */
export type LegacyProjectManifest = ProjectManifestBase & {
  scenePlan: string;
};

/** Canonical project manifest that points to script.json. */
export type CanonicalProjectManifest = ProjectManifestBase & {
  script: string;
};

/**
 * Schema-valid project manifests have exactly one plan pointer (enforced by
 * project.schema.json oneOf). Use the type guards below to narrow safely.
 */
export type ProjectManifest =
  | LegacyProjectManifest
  | CanonicalProjectManifest;

export const isLegacyProjectManifest = (
  project: ProjectManifest,
): project is LegacyProjectManifest => {
  return 'scenePlan' in project;
};

export const isCanonicalProjectManifest = (
  project: ProjectManifest,
): project is CanonicalProjectManifest => {
  return 'script' in project;
};

export type ScenePlanEntry = {
  id: string;
  slot: ExplainerSlotId;
  title: string;
  startFrame: number;
  durationInFrames: number;
  props: Record<string, unknown>;
  notes?: string;
};

export type ScenePlan = {
  projectSlug: string;
  template: string;
  style: string;
  scenes: ScenePlanEntry[];
};

export type ValidateProjectOptions = {
  /** Name of the folder under projects/ that contains the project files. */
  folderSlug: string;
  project: unknown;
  scenePlan: unknown;
  projectSchema: Record<string, unknown>;
  scenePlanSchema: Record<string, unknown>;
  /** Scene IDs that have a registered React component. */
  sceneComponentIds: readonly string[];
};

export type ProjectValidationResult =
  | {
      valid: true;
      project: LegacyProjectManifest;
      scenePlan: ScenePlan;
      totalDurationInFrames: number;
      durationSeconds: number;
    }
  | {
      valid: false;
      errors: string[];
    };

export const formatAjvError = (
  fileLabel: string,
  error: ErrorObject,
): string => {
  const location = error.instancePath.length > 0 ? error.instancePath : '/';
  const extra =
    error.keyword === 'additionalProperties' &&
    typeof error.params.additionalProperty === 'string'
      ? ` ("${error.params.additionalProperty}")`
      : '';
  return `${fileLabel} ${location} ${error.message ?? 'is invalid'}${extra}`;
};

export const formatAjvErrors = (
  fileLabel: string,
  errors: ErrorObject[] | null | undefined,
): string[] => {
  return (errors ?? []).map((error) => formatAjvError(fileLabel, error));
};

/**
 * Validates project.json and scene-plan.json against the JSON Schemas, then
 * checks cross-file consistency: registry membership, scene component mapping,
 * contiguous timeline, total duration, and required template slots.
 */
export const validateProjectData = (
  options: ValidateProjectOptions,
): ProjectValidationResult => {
  const errors: string[] = [];
  const ajv = new Ajv({allErrors: true, strict: true});

  let projectValid = false;
  let scenePlanValid = false;

  try {
    const validateProject = ajv.compile(options.projectSchema);
    projectValid = validateProject(options.project);
    if (!projectValid) {
      errors.push(
        ...formatAjvErrors('project.json', validateProject.errors),
      );
    }

    const validateScenePlan = ajv.compile(options.scenePlanSchema);
    scenePlanValid = validateScenePlan(options.scenePlan);
    if (!scenePlanValid) {
      errors.push(
        ...formatAjvErrors('scene-plan.json', validateScenePlan.errors),
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {valid: false, errors: [`Schema compilation failed: ${message}`]};
  }

  if (!projectValid || !scenePlanValid) {
    return {valid: false, errors};
  }

  const project = options.project as LegacyProjectManifest;
  const scenePlan = options.scenePlan as ScenePlan;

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

  if (isTemplateId(project.template)) {
    const template = getTemplateEntry(project.template);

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

  if (scenePlan.projectSlug !== project.slug) {
    errors.push(
      `scene-plan.json: projectSlug "${scenePlan.projectSlug}" must match project.json slug "${project.slug}".`,
    );
  }

  if (scenePlan.template !== project.template) {
    errors.push(
      `scene-plan.json: template "${scenePlan.template}" must match project.json template "${project.template}".`,
    );
  }

  if (scenePlan.style !== project.style) {
    errors.push(
      `scene-plan.json: style "${scenePlan.style}" must match project.json style "${project.style}".`,
    );
  }

  const componentIds = new Set(options.sceneComponentIds);
  const seenSceneIds = new Set<string>();
  const coveredSlots = new Set<ExplainerSlotId>();
  let expectedStartFrame = 0;
  let totalDurationInFrames = 0;

  scenePlan.scenes.forEach((scene, index) => {
    const label = `scene-plan.json scenes[${index}] ("${scene.id}")`;

    if (seenSceneIds.has(scene.id)) {
      errors.push(`${label}: duplicate scene id.`);
    }
    seenSceneIds.add(scene.id);

    if (!componentIds.has(scene.id)) {
      errors.push(
        `${label}: no scene component is registered for this id (registered: ${[...componentIds].join(', ')}).`,
      );
    }

    if (scene.startFrame !== expectedStartFrame) {
      errors.push(
        `${label}: startFrame is ${scene.startFrame} but must be ${expectedStartFrame} so scenes play without gaps or overlaps.`,
      );
    }

    expectedStartFrame = scene.startFrame + scene.durationInFrames;
    totalDurationInFrames += scene.durationInFrames;
    coveredSlots.add(scene.slot);
  });

  if (totalDurationInFrames !== project.durationInFrames) {
    errors.push(
      `project.json: durationInFrames (${project.durationInFrames}) must equal the sum of scene durations (${totalDurationInFrames}).`,
    );
  }

  if (expectedStartFrame !== project.durationInFrames) {
    errors.push(
      `scene-plan.json: the scene timeline ends at frame ${expectedStartFrame}, but project.json durationInFrames is ${project.durationInFrames}.`,
    );
  }

  if (isTemplateId(project.template)) {
    const template = getTemplateEntry(project.template);
    for (const slot of template.slots) {
      if (slot.required && !coveredSlots.has(slot.id)) {
        errors.push(
          `scene-plan.json: required template slot "${slot.id}" is not covered by any scene.`,
        );
      }
    }
  }

  if (errors.length > 0) {
    return {valid: false, errors};
  }

  return {
    valid: true,
    project,
    scenePlan,
    totalDurationInFrames,
    durationSeconds: totalDurationInFrames / project.fps,
  };
};
