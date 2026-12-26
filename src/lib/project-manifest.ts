import type {ExplainerSlotId} from '../../templates/explainer/manifest';

/**
 * Browser-safe project manifest, legacy scene-plan, and runtime guard types.
 *
 * This module has NO runtime imports (the ExplainerSlotId import above is
 * type-only and erased at build time). Runtime/browser modules must import
 * manifest types and guards from here rather than from validation modules that
 * depend on Ajv.
 */

export type ProjectPlanKind = 'script' | 'scenePlan';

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
 * project.schema.json oneOf). Use the mutually exclusive guards below to narrow
 * safely.
 */
export type ProjectManifest =
  | LegacyProjectManifest
  | CanonicalProjectManifest;

const hasOwnString = (value: object, key: string): boolean => {
  return (
    Object.hasOwn(value, key) &&
    typeof (value as Record<string, unknown>)[key] === 'string'
  );
};

export const isLegacyProjectManifest = (
  project: ProjectManifest,
): project is LegacyProjectManifest => {
  return (
    hasOwnString(project, 'scenePlan') && !Object.hasOwn(project, 'script')
  );
};

export const isCanonicalProjectManifest = (
  project: ProjectManifest,
): project is CanonicalProjectManifest => {
  return hasOwnString(project, 'script') && !Object.hasOwn(project, 'scenePlan');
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
