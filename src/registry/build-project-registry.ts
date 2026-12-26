import type {
  CanonicalProjectManifest,
  LegacyProjectManifest,
  ProjectManifest,
  ScenePlan,
} from '../lib/project-manifest';
import {
  resolveLegacyScenePlan,
  resolveScriptToScenePlan,
  type ResolvedScenePlan,
  type ScriptPlan,
} from '../lib/resolve-plan';
import type {GeneratedProject} from './projects.generated';
import {
  REUSABLE_SCENE_IDS,
  reusableSceneRegistry,
  type SceneComponent,
} from './scenes';
import {getStyleEntry, type StyleEntry} from './styles';
import {getTemplateEntry, type TemplateEntry} from './templates';

export type RegisteredLegacyProject = {
  slug: string;
  planKind: 'scenePlan';
  manifest: LegacyProjectManifest;
  scenePlan: ScenePlan;
  resolvedPlan: ResolvedScenePlan;
  scenes: Record<string, SceneComponent>;
  components: Readonly<Record<string, SceneComponent>>;
  template: TemplateEntry;
  style: StyleEntry;
};

export type RegisteredCanonicalProject = {
  slug: string;
  planKind: 'script';
  manifest: CanonicalProjectManifest;
  script: ScriptPlan;
  resolvedPlan: ResolvedScenePlan;
  scenes: Record<string, SceneComponent>;
  components: Readonly<Record<string, SceneComponent>>;
  template: TemplateEntry;
  style: StyleEntry;
};

export type RegisteredProject =
  | RegisteredLegacyProject
  | RegisteredCanonicalProject;

const compareStrings = (a: string, b: string): number => {
  return a < b ? -1 : a > b ? 1 : 0;
};

const toErrorDetail = (error: unknown): string => {
  return error instanceof Error ? error.message : String(error);
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

const reusableComponents: Readonly<Record<string, SceneComponent>> =
  Object.fromEntries(
    REUSABLE_SCENE_IDS.map((id) => [
      id,
      reusableSceneRegistry[id].component,
    ]),
  );

const requireManifest = (
  slug: string,
  rawEntry: Record<string, unknown>,
): ProjectManifest => {
  const rawManifest = rawEntry.manifest;
  if (!isPlainObject(rawManifest)) {
    throw new Error('manifest must be an object.');
  }

  const manifest = rawManifest as unknown as ProjectManifest;

  if (typeof manifest.slug !== 'string' || manifest.slug.length === 0) {
    throw new Error('manifest.slug must be a non-empty string.');
  }
  if (manifest.slug !== slug) {
    throw new Error(
      `manifest.slug "${manifest.slug}" does not match registry key "${slug}".`,
    );
  }
  if (typeof manifest.title !== 'string' || manifest.title.length === 0) {
    throw new Error('manifest.title must be a non-empty string.');
  }
  if (typeof manifest.template !== 'string' || manifest.template.length === 0) {
    throw new Error('manifest.template must be a non-empty string.');
  }
  if (typeof manifest.style !== 'string' || manifest.style.length === 0) {
    throw new Error('manifest.style must be a non-empty string.');
  }
  if (
    typeof manifest.compositionId !== 'string' ||
    manifest.compositionId.length === 0
  ) {
    throw new Error('manifest.compositionId must be a non-empty string.');
  }
  if (typeof manifest.fps !== 'number') {
    throw new Error('manifest.fps must be a number.');
  }
  if (typeof manifest.durationInFrames !== 'number') {
    throw new Error('manifest.durationInFrames must be a number.');
  }

  return manifest;
};

const resolveLocalScenes = (
  rawEntry: Record<string, unknown>,
): Record<string, SceneComponent> => {
  const rawScenes = rawEntry.scenes;
  if (!isPlainObject(rawScenes)) {
    throw new Error('local scenes must be a plain object.');
  }

  const collisions = Object.keys(rawScenes)
    .filter((id) => Object.hasOwn(reusableComponents, id))
    .sort(compareStrings);
  if (collisions.length > 0) {
    throw new Error(
      `local scene ID collision with reusable scene(s): ${collisions.join(', ')}.`,
    );
  }

  for (const [id, component] of Object.entries(rawScenes)) {
    if (typeof component !== 'function') {
      throw new Error(`local scene "${id}" must be a component function.`);
    }
  }

  return rawScenes as unknown as Record<string, SceneComponent>;
};

const assertResolvedPlan = (
  manifest: ProjectManifest,
  resolvedPlan: ResolvedScenePlan,
  components: Readonly<Record<string, SceneComponent>>,
): void => {
  if (resolvedPlan.totalDurationInFrames !== manifest.durationInFrames) {
    throw new Error(
      `resolved timeline total ${resolvedPlan.totalDurationInFrames} frames does not match manifest.durationInFrames ${manifest.durationInFrames}.`,
    );
  }

  for (const scene of resolvedPlan.scenes) {
    if (
      typeof scene.component !== 'string' ||
      !Object.hasOwn(components, scene.component)
    ) {
      throw new Error(
        `scene "${String(scene.id)}" references unregistered component "${String(scene.component)}".`,
      );
    }
  }
};

const buildRegisteredProject = (
  slug: string,
  generatedEntry: unknown,
): RegisteredProject => {
  if (!isPlainObject(generatedEntry)) {
    throw new Error('generated entry must be a plain object.');
  }

  const manifest = requireManifest(slug, generatedEntry);
  const localScenes = resolveLocalScenes(generatedEntry);
  const components: Readonly<Record<string, SceneComponent>> = {
    ...reusableComponents,
    ...localScenes,
  };

  const template = getTemplateEntry(manifest.template);
  const style = getStyleEntry(manifest.style);
  const planKind = generatedEntry.planKind;

  if (planKind === 'scenePlan') {
    const rawScenePlan = generatedEntry.scenePlan;
    if (!isPlainObject(rawScenePlan)) {
      throw new Error('scenePlan data must be an object.');
    }

    const scenePlan = rawScenePlan as unknown as ScenePlan;
    const resolvedPlan = resolveLegacyScenePlan(
      scenePlan,
      manifest.fps,
      manifest.title,
    );
    assertResolvedPlan(manifest, resolvedPlan, components);

    return {
      slug,
      planKind: 'scenePlan',
      manifest: manifest as LegacyProjectManifest,
      scenePlan,
      resolvedPlan,
      scenes: localScenes,
      components,
      template,
      style,
    };
  }

  if (planKind === 'script') {
    const rawScript = generatedEntry.script;
    if (!isPlainObject(rawScript)) {
      throw new Error('script data must be an object.');
    }

    const script = rawScript as unknown as ScriptPlan;
    const resolvedPlan = resolveScriptToScenePlan(script, manifest.fps);
    assertResolvedPlan(manifest, resolvedPlan, components);

    return {
      slug,
      planKind: 'script',
      manifest: manifest as CanonicalProjectManifest,
      script,
      resolvedPlan,
      scenes: localScenes,
      components,
      template,
      style,
    };
  }

  throw new Error(`unsupported planKind "${String(planKind)}".`);
};

/**
 * Builds the browser runtime project registry from the generated static
 * entries. Plan resolution is pure, local scene registries are preserved, and
 * reusable scene components are merged for canonical component lookup.
 */
export const buildProjectRegistry = <
  TEntries extends Readonly<Record<string, GeneratedProject>>,
>(
  generatedEntries: TEntries,
): {[K in keyof TEntries]: RegisteredProject} => {
  if (!isPlainObject(generatedEntries)) {
    throw new Error('Generated project registry must be a plain object.');
  }

  const registry: Record<string, RegisteredProject> = {};
  const compositionSlugs = new Map<string, string>();
  const slugs = Object.keys(generatedEntries).sort(compareStrings);

  for (const slug of slugs) {
    try {
      const project = buildRegisteredProject(slug, generatedEntries[slug]);
      const existingSlug = compositionSlugs.get(
        project.manifest.compositionId,
      );
      if (existingSlug !== undefined) {
        throw new Error(
          `compositionId collision: "${project.manifest.compositionId}" is used by multiple projects: "${existingSlug}", "${slug}".`,
        );
      }
      compositionSlugs.set(project.manifest.compositionId, slug);
      registry[slug] = project;
    } catch (error) {
      throw new Error(
        `Invalid generated project registry entry "${slug}": ${toErrorDetail(error)}`,
      );
    }
  }

  return registry as {[K in keyof TEntries]: RegisteredProject};
};
