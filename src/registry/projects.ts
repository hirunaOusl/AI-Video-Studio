import {
  buildProjectRegistry,
  type RegisteredProject,
} from './build-project-registry';
import {generatedProjects} from './projects.generated';

export type {
  RegisteredCanonicalProject,
  RegisteredLegacyProject,
  RegisteredProject,
} from './build-project-registry';

/**
 * Project registry built from the generated static project entries. Plan
 * resolution is pure and browser-safe; no filesystem discovery or Node APIs
 * are involved at runtime.
 */
export const projectRegistry = buildProjectRegistry(generatedProjects);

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

export const getProjectEntryByCompositionId = (
  compositionId: string,
): RegisteredProject => {
  const entries = Object.values(projectRegistry);
  const project = entries.find(
    (entry) => entry.manifest.compositionId === compositionId,
  );

  if (!project) {
    const available = entries
      .map((entry) => entry.manifest.compositionId)
      .join(', ');
    throw new Error(
      `Unknown composition ID "${compositionId}". Registered compositions: ${available}`,
    );
  }

  return project;
};

/**
 * Single source of truth for composition length: the resolved timeline total.
 * Throws if the manifest disagrees, so the timeline cannot silently drift.
 */
export const getProjectDurationInFrames = (slug: ProjectSlug): number => {
  const {manifest, resolvedPlan} = getProjectEntry(slug);

  if (resolvedPlan.totalDurationInFrames !== manifest.durationInFrames) {
    throw new Error(
      `Project "${slug}" duration mismatch: resolved scene durations total ${resolvedPlan.totalDurationInFrames} frames, but project.json declares ${manifest.durationInFrames}.`,
    );
  }

  return resolvedPlan.totalDurationInFrames;
};
