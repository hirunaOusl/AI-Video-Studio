import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  validateProjectData,
  type CanonicalProjectManifest,
  type LegacyProjectManifest,
  type ScenePlan,
} from '../../src/lib/validate';
import {
  validateScriptProjectData,
  type ResolvedScenePlan,
  type ScriptPlan,
} from '../../src/lib/validate-script';
import {
  getProjectEntry,
  isProjectSlug,
  projectRegistry,
} from '../../src/registry/projects';
import {
  loadProjectPlanSource,
  loadReusableSceneCatalog,
} from './project-files';

export type ProjectValidationOutcome =
  | {
      valid: true;
      planKind: 'scenePlan';
      project: LegacyProjectManifest;
      scenePlan: ScenePlan;
      totalDurationInFrames: number;
      durationSeconds: number;
    }
  | {
      valid: true;
      planKind: 'script';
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

const readSchemaFile = (
  rootDir: string,
  relativePath: string,
): Record<string, unknown> => {
  const absolutePath = path.join(rootDir, relativePath);
  let content: string;
  try {
    content = readFileSync(absolutePath, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to read schema ${relativePath}: ${message}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse schema ${relativePath}: ${message}`);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Schema ${relativePath} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
};

export type ValidateProjectDirectoryOptions = {
  rootDir: string;
  /** Defaults to <rootDir>/projects/<folderSlug>. */
  projectDir?: string;
  folderSlug: string;
  /** Explicit allowlist of project-local custom scene component IDs. */
  localSceneComponentIds?: readonly string[];
};

/**
 * Loads and validates a project directory using the manifest's single plan
 * pointer. Canonical script projects return a resolved data-only plan; legacy
 * scenePlan projects keep the existing validation behavior and result fields.
 */
export const validateProjectDirectory = (
  options: ValidateProjectDirectoryOptions,
): ProjectValidationOutcome => {
  const rootDir = path.resolve(options.rootDir);
  const projectDir = path.resolve(
    options.projectDir ?? path.join(rootDir, 'projects', options.folderSlug),
  );
  const localSceneComponentIds = [...(options.localSceneComponentIds ?? [])];

  let projectSchema: Record<string, unknown>;
  try {
    projectSchema = readSchemaFile(rootDir, 'contracts/project.schema.json');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {valid: false, errors: [message]};
  }

  const sourceResult = loadProjectPlanSource({
    projectDir,
    folderSlug: options.folderSlug,
    projectSchema,
  });

  if (!sourceResult.valid) {
    return {valid: false, errors: sourceResult.errors};
  }

  const {source} = sourceResult;

  if (source.planKind === 'script') {
    let scriptSchema: Record<string, unknown>;
    try {
      scriptSchema = readSchemaFile(rootDir, 'contracts/script.schema.json');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {valid: false, errors: [message]};
    }

    const catalogResult = loadReusableSceneCatalog(rootDir);
    if (!catalogResult.valid) {
      return {valid: false, errors: catalogResult.errors};
    }

    const result = validateScriptProjectData({
      folderSlug: options.folderSlug,
      project: source.project,
      script: source.plan,
      projectSchema,
      scriptSchema,
      reusableSceneIds: catalogResult.catalog.ids,
      reusableScenePropSchemas: catalogResult.catalog.propsSchemasByComponent,
      localSceneComponentIds,
    });

    if (!result.valid) {
      return result;
    }

    return {
      valid: true,
      planKind: 'script',
      project: result.project,
      script: result.script,
      resolvedPlan: result.resolvedPlan,
      totalDurationInFrames: result.totalDurationInFrames,
      durationSeconds: result.durationSeconds,
    };
  }

  let scenePlanSchema: Record<string, unknown>;
  try {
    scenePlanSchema = readSchemaFile(
      rootDir,
      'contracts/scene-plan.schema.json',
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {valid: false, errors: [message]};
  }

  const result = validateProjectData({
    folderSlug: options.folderSlug,
    project: source.project,
    scenePlan: source.plan,
    projectSchema,
    scenePlanSchema,
    sceneComponentIds: localSceneComponentIds,
  });

  if (!result.valid) {
    return result;
  }

  return {
    valid: true,
    planKind: 'scenePlan',
    project: result.project,
    scenePlan: result.scenePlan,
    totalDurationInFrames: result.totalDurationInFrames,
    durationSeconds: result.durationSeconds,
  };
};

/**
 * Loads project.json and its referenced plan for a registered project, then
 * validates it. Registry membership and local scene component IDs are supplied
 * explicitly from the project registry.
 */
export const validateRegisteredProject = (
  slug: string,
  rootDir = process.cwd(),
): ProjectValidationOutcome => {
  if (!isProjectSlug(slug)) {
    const available = Object.keys(projectRegistry).join(', ');
    return {
      valid: false,
      errors: [`Unknown project "${slug}". Registered projects: ${available}`],
    };
  }

  try {
    const sceneEntry = getProjectEntry(slug);
    return validateProjectDirectory({
      rootDir,
      folderSlug: slug,
      localSceneComponentIds: Object.keys(sceneEntry.scenes),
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
  result: ProjectValidationOutcome,
): void => {
  if (!result.valid) {
    console.error(`Validation failed for project "${slug}":`);
    for (const error of result.errors) {
      console.error(`  - ${error}`);
    }
    return;
  }

  if (result.planKind === 'scenePlan') {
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
    return;
  }

  console.log(`Validation passed for project "${slug}".`);
  console.log('  - project.json matches contracts/project.schema.json');
  console.log('  - script.json matches contracts/script.schema.json');
  console.log(
    `  - ${result.resolvedPlan.scenes.length} scenes, ${result.totalDurationInFrames} frames, ${result.durationSeconds.toFixed(1)}s at ${result.project.fps} fps (resolved from script durations)`,
  );
  console.log(
    `  - project.durationInFrames (${result.project.durationInFrames}) equals the resolved script total`,
  );
  console.log(
    '  - scene components and props validated against the reusable scene registry',
  );
};
