import {buildTimeline} from './timing';
import type {ProjectPlanKind, ScenePlan} from './project-manifest';

/**
 * Pure, browser-safe plan resolution.
 * Runtime dependency: buildTimeline from ./timing (pure).
 * Type-only dependency: project-manifest types (erased at build time).
 */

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
 * Validated, deterministic, render-ready data plan shared by canonical scripts
 * and legacy scene plans. Producing this data does not couple it to rendering.
 */
export type ResolvedScenePlan = {
  source: ProjectPlanKind;
  projectSlug: string;
  title: string;
  template: string;
  style: string;
  fps: number;
  scenes: readonly ResolvedScene[];
  totalDurationInFrames: number;
  durationSeconds: number;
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
 * Pure deterministic resolution of a schema-valid legacy scene plan into the
 * shared render-ready shape. Legacy scenes use their scene id as the component
 * key; starts/totals are derived from durations via buildTimeline.
 */
export const resolveLegacyScenePlan = (
  scenePlan: ScenePlan,
  fps: number,
  title: string,
): ResolvedScenePlan => {
  const timeline = buildTimeline(scenePlan.scenes, fps);

  const scenes: ResolvedScene[] = timeline.scenes.map((scene) => {
    const resolved: ResolvedScene = {
      id: scene.id,
      component: scene.id,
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
    source: 'scenePlan',
    projectSlug: scenePlan.projectSlug,
    title,
    template: scenePlan.template,
    style: scenePlan.style,
    fps,
    scenes,
    totalDurationInFrames: timeline.totalDurationInFrames,
    durationSeconds: timeline.durationSeconds,
  };
};
