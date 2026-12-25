import demoExplainerScenePlan from '../../projects/demo-explainer/scene-plan.json';
import demoExplainerProject from '../../projects/demo-explainer/project.json';
import {
  sceneRegistry,
  type SceneComponent,
} from '../../projects/demo-explainer/scenes';
import type {ProjectManifest, ScenePlan} from '../lib/validate';
import {getStyleEntry, type StyleEntry} from './styles';
import {getTemplateEntry, type TemplateEntry} from './templates';

export type RegisteredProject = {
  manifest: ProjectManifest;
  scenePlan: ScenePlan;
  scenes: Record<string, SceneComponent>;
  template: TemplateEntry;
  style: StyleEntry;
};

const demoExplainerManifest = demoExplainerProject as unknown as ProjectManifest;
const demoExplainerPlan = demoExplainerScenePlan as unknown as ScenePlan;

/**
 * Project registry. Each entry binds a project manifest, its scene plan,
 * the scene components that render it, and the selected template and style.
 */
export const projectRegistry = {
  'demo-explainer': {
    manifest: demoExplainerManifest,
    scenePlan: demoExplainerPlan,
    scenes: sceneRegistry,
    template: getTemplateEntry(demoExplainerManifest.template),
    style: getStyleEntry(demoExplainerManifest.style),
  },
} as const satisfies Record<string, RegisteredProject>;

export type ProjectSlug = keyof typeof projectRegistry;

export const isProjectSlug = (slug: string): slug is ProjectSlug => {
  return Object.hasOwn(projectRegistry, slug);
};

export const getProjectEntry = (slug: string): RegisteredProject => {
  if (!isProjectSlug(slug)) {
    const available = Object.keys(projectRegistry).join(', ');
    throw new Error(`Unknown project "${slug}". Registered projects: ${available}`);
  }
  return projectRegistry[slug];
};

/**
 * Single source of truth for composition length: the sum of scene durations.
 * Throws if the manifest disagrees, so the timeline cannot silently drift.
 */
export const getProjectDurationInFrames = (slug: ProjectSlug): number => {
  const {manifest, scenePlan} = projectRegistry[slug];
  const total = scenePlan.scenes.reduce(
    (sum, scene) => sum + scene.durationInFrames,
    0,
  );

  if (total !== manifest.durationInFrames) {
    throw new Error(
      `Project "${slug}" duration mismatch: scene durations total ${total} frames, but project.json declares ${manifest.durationInFrames}.`,
    );
  }

  return total;
};
