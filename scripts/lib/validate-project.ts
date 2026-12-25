import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  validateProjectData,
  type ProjectValidationResult,
} from '../../src/lib/validate';
import {
  getProjectEntry,
  isProjectSlug,
  projectRegistry,
} from '../../src/registry/projects';

const readJson = (rootDir: string, relativePath: string): unknown => {
  const absolutePath = path.join(rootDir, relativePath);
  return JSON.parse(readFileSync(absolutePath, 'utf8')) as unknown;
};

/**
 * Loads project.json and scene-plan.json from disk, then validates them against
 * the JSON Schemas and the semantic rules in src/lib/validate.ts.
 */
export const validateRegisteredProject = (
  slug: string,
  rootDir = process.cwd(),
): ProjectValidationResult => {
  if (!isProjectSlug(slug)) {
    const available = Object.keys(projectRegistry).join(', ');
    return {
      valid: false,
      errors: [`Unknown project "${slug}". Registered projects: ${available}`],
    };
  }

  try {
    const project = readJson(rootDir, path.join('projects', slug, 'project.json'));
    const scenePlan = readJson(
      rootDir,
      path.join('projects', slug, 'scene-plan.json'),
    );
    const projectSchema = readJson(
      rootDir,
      'contracts/project.schema.json',
    ) as Record<string, unknown>;
    const scenePlanSchema = readJson(
      rootDir,
      'contracts/scene-plan.schema.json',
    ) as Record<string, unknown>;
    const sceneEntry = getProjectEntry(slug);

    return validateProjectData({
      folderSlug: slug,
      project,
      scenePlan,
      projectSchema,
      scenePlanSchema,
      sceneComponentIds: Object.keys(sceneEntry.scenes),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      valid: false,
      errors: [`Failed to load project data for "${slug}": ${message}`],
    };
  }
};

/** Prints a validation report in the CLI format used by all workflow scripts. */
export const printProjectValidation = (
  slug: string,
  result: ProjectValidationResult,
): void => {
  if (!result.valid) {
    console.error(`Validation failed for project "${slug}":`);
    for (const error of result.errors) {
      console.error(`  - ${error}`);
    }
    return;
  }

  console.log(`Validation passed for project "${slug}".`);
  console.log('  - project.json matches contracts/project.schema.json');
  console.log('  - scene-plan.json matches contracts/scene-plan.schema.json');
  console.log(
    `  - ${result.scenePlan.scenes.length} scenes, ${result.totalDurationInFrames} frames, ${result.durationSeconds.toFixed(1)}s at ${result.project.fps} fps`,
  );
  console.log(
    `  - project.durationInFrames (${result.project.durationInFrames}) equals the sum of scene durations`,
  );
  console.log(
    '  - scene ids map to registered components and required template slots are covered',
  );
};
