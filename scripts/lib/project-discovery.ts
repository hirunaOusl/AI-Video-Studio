import {readdirSync, realpathSync, statSync, type Dirent} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {
  CanonicalProjectManifest,
  LegacyProjectManifest,
  ScenePlan,
} from '../../src/lib/project-manifest';
import type {ResolvedScenePlan, ScriptPlan} from '../../src/lib/resolve-plan';
import {
  REUSABLE_SCENE_IDS,
  type SceneComponent,
} from '../../src/registry/scenes';
import {
  validateProjectDirectory,
  type ProjectValidationOutcome,
} from './validate-project';

export type LocalSceneRegistry = Record<string, SceneComponent>;

export type ValidDiscoveredProject =
  | {
      slug: string;
      valid: true;
      planKind: 'scenePlan';
      project: LegacyProjectManifest;
      scenePlan: ScenePlan;
      localSceneIds: string[];
      totalDurationInFrames: number;
      durationSeconds: number;
    }
  | {
      slug: string;
      valid: true;
      planKind: 'script';
      project: CanonicalProjectManifest;
      script: ScriptPlan;
      resolvedPlan: ResolvedScenePlan;
      localSceneIds: string[];
      totalDurationInFrames: number;
      durationSeconds: number;
    };

export type InvalidDiscoveredProject = {
  slug: string;
  valid: false;
  errors: string[];
};

export type ProjectDiscoveryResult = {
  valid: ValidDiscoveredProject[];
  invalid: InvalidDiscoveredProject[];
};

const compareStrings = (a: string, b: string): number => {
  return a < b ? -1 : a > b ? 1 : 0;
};

const toErrorDetail = (error: unknown): string => {
  return error instanceof Error ? error.message : String(error);
};

const isContainedPath = (
  parentDir: string,
  candidatePath: string,
  caseInsensitive = false,
): boolean => {
  const parent = path.resolve(parentDir);
  const candidate = path.resolve(candidatePath);
  const normalizedParent = caseInsensitive ? parent.toLowerCase() : parent;
  const normalizedCandidate = caseInsensitive
    ? candidate.toLowerCase()
    : candidate;
  const relative = path.relative(normalizedParent, normalizedCandidate);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

const reusableSceneIdSet: ReadonlySet<string> = new Set(REUSABLE_SCENE_IDS);

const formatCollisionError = (id: string): string => {
  return `Scene component ID collision: "${id}" is defined as both a reusable scene and a project-local component. Rename the project-local scene.`;
};

const findReusableSceneCollisions = (
  localSceneIds: readonly string[],
): string[] => {
  return [...new Set(localSceneIds)]
    .filter((id) => reusableSceneIdSet.has(id))
    .sort(compareStrings)
    .map(formatCollisionError);
};

const readProjectsDirectory = (projectsDir: string): Dirent[] => {
  try {
    return readdirSync(projectsDir, {withFileTypes: true});
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw new Error(
      `Failed to read projects directory "${projectsDir}": ${toErrorDetail(error)}`,
    );
  }
};

/**
 * Lists direct project folders containing project.json in deterministic sorted
 * order. Hidden and underscore-prefixed folders are ignored. No project scene
 * modules are imported by this operation.
 */
export const listProjectFolderSlugs = (rootDir = process.cwd()): string[] => {
  const projectsDir = path.join(path.resolve(rootDir), 'projects');
  return readProjectsDirectory(projectsDir)
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith('.') && !name.startsWith('_'))
    .filter((name) => {
      try {
        return statSync(path.join(projectsDir, name, 'project.json')).isFile();
      } catch {
        return false;
      }
    })
    .sort(compareStrings);
};

/**
 * Loads an optional project-local scenes/index.ts module and validates that it
 * exports sceneRegistry as a plain object whose values are functions. Missing
 * local scene modules return an empty registry.
 */
export const loadProjectLocalScenes = async (
  projectDir: string,
): Promise<LocalSceneRegistry> => {
  const resolvedProjectDir = path.resolve(projectDir);
  const scenesIndexPath = path.join(
    resolvedProjectDir,
    'scenes',
    'index.ts',
  );
  const context = `Local scene registry for project "${path.basename(resolvedProjectDir)}" at "${scenesIndexPath}"`;

  let stats;
  try {
    stats = statSync(scenesIndexPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return {};
    }
    throw new Error(
      `${context}: could not inspect local scenes module: ${toErrorDetail(error)}`,
    );
  }

  if (!stats.isFile()) {
    throw new Error(`${context}: scenes/index.ts must be a regular file.`);
  }

  let imported: unknown;
  try {
    imported = await import(pathToFileURL(scenesIndexPath).href);
  } catch (error) {
    throw new Error(
      `${context}: failed to load local scenes module: ${toErrorDetail(error)}`,
    );
  }

  if (!isPlainObject(imported) || !Object.hasOwn(imported, 'sceneRegistry')) {
    throw new Error(`${context}: module must export "sceneRegistry".`);
  }

  const registry = imported.sceneRegistry;
  if (!isPlainObject(registry)) {
    throw new Error(
      `${context}: "sceneRegistry" must be a plain object whose values are functions.`,
    );
  }

  const scenes: LocalSceneRegistry = {};
  for (const id of Object.keys(registry).sort(compareStrings)) {
    const component = registry[id];
    if (typeof component !== 'function') {
      throw new Error(
        `${context}: sceneRegistry["${id}"] must be a function.`,
      );
    }
    scenes[id] = component as SceneComponent;
  }

  return scenes;
};

type ProjectFolderValidation = {
  localSceneIds: string[];
  outcome: ProjectValidationOutcome;
};

const validateProjectFolder = async (
  resolvedRoot: string,
  slug: string,
  projectDir: string,
): Promise<ProjectFolderValidation> => {
  const localScenes = await loadProjectLocalScenes(projectDir);
  const localSceneIds = Object.keys(localScenes);
  const outcome = validateProjectDirectory({
    rootDir: resolvedRoot,
    folderSlug: slug,
    projectDir,
    localSceneComponentIds: localSceneIds,
  });

  const collisionErrors = findReusableSceneCollisions(localSceneIds);
  if (collisionErrors.length === 0) {
    return {localSceneIds, outcome};
  }

  if (!outcome.valid) {
    const errors = [...outcome.errors];
    for (const collisionError of collisionErrors) {
      if (!errors.includes(collisionError)) {
        errors.push(collisionError);
      }
    }
    return {localSceneIds, outcome: {valid: false, errors}};
  }

  return {localSceneIds, outcome: {valid: false, errors: collisionErrors}};
};

/**
 * Discovers and validates every project folder under <rootDir>/projects.
 * Project-specific load/validation failures are isolated into the invalid
 * list. Duplicate compositionIds among individually valid projects invalidate
 * every project involved in the conflict.
 */
export const discoverProjects = async (
  rootDir = process.cwd(),
): Promise<ProjectDiscoveryResult> => {
  const resolvedRoot = path.resolve(rootDir);
  const projectsDir = path.join(resolvedRoot, 'projects');
  const slugs = listProjectFolderSlugs(resolvedRoot);
  const validCandidates: ValidDiscoveredProject[] = [];
  const invalid: InvalidDiscoveredProject[] = [];

  for (const slug of slugs) {
    const projectDir = path.join(projectsDir, slug);
    try {
      const {localSceneIds, outcome} = await validateProjectFolder(
        resolvedRoot,
        slug,
        projectDir,
      );

      if (!outcome.valid) {
        invalid.push({slug, valid: false, errors: [...outcome.errors]});
        continue;
      }

      if (outcome.planKind === 'scenePlan') {
        validCandidates.push({
          slug,
          valid: true,
          planKind: 'scenePlan',
          project: outcome.project,
          scenePlan: outcome.scenePlan,
          localSceneIds,
          totalDurationInFrames: outcome.totalDurationInFrames,
          durationSeconds: outcome.durationSeconds,
        });
      } else {
        validCandidates.push({
          slug,
          valid: true,
          planKind: 'script',
          project: outcome.project,
          script: outcome.script,
          resolvedPlan: outcome.resolvedPlan,
          localSceneIds,
          totalDurationInFrames: outcome.totalDurationInFrames,
          durationSeconds: outcome.durationSeconds,
        });
      }
    } catch (error) {
      invalid.push({
        slug,
        valid: false,
        errors: [`Failed to discover project "${slug}": ${toErrorDetail(error)}`],
      });
    }
  }

  const byCompositionId = new Map<string, ValidDiscoveredProject[]>();
  for (const candidate of validCandidates) {
    const group = byCompositionId.get(candidate.project.compositionId);
    if (group) {
      group.push(candidate);
    } else {
      byCompositionId.set(candidate.project.compositionId, [candidate]);
    }
  }

  const duplicateCompositionMessages = new Map<string, string>();
  const compositionGroups = [...byCompositionId.entries()].sort(([a], [b]) =>
    compareStrings(a, b),
  );
  for (const [compositionId, group] of compositionGroups) {
    if (group.length < 2) {
      continue;
    }
    const conflictSlugs = group
      .map((project) => project.slug)
      .sort(compareStrings);
    const message = `compositionId "${compositionId}" is used by multiple projects: ${conflictSlugs.join(', ')}. Composition IDs must be unique across projects.`;
    for (const project of group) {
      duplicateCompositionMessages.set(project.slug, message);
    }
  }

  const valid: ValidDiscoveredProject[] = [];
  for (const candidate of validCandidates) {
    const duplicateMessage = duplicateCompositionMessages.get(candidate.slug);
    if (duplicateMessage === undefined) {
      valid.push(candidate);
    } else {
      invalid.push({
        slug: candidate.slug,
        valid: false,
        errors: [duplicateMessage],
      });
    }
  }

  valid.sort((a, b) => compareStrings(a.slug, b.slug));
  invalid.sort((a, b) => compareStrings(a.slug, b.slug));

  return {valid, invalid};
};

/**
 * Filesystem-backed equivalent of the former registry-backed validation
 * entrypoint. Preserves the existing unknown-project and load-failure error
 * prefixes while rejecting unknown, traversal, and out-of-directory slugs.
 */
export const validateRegisteredProject = async (
  slug: string,
  rootDir = process.cwd(),
): Promise<ProjectValidationOutcome> => {
  const resolvedRoot = path.resolve(rootDir);
  const projectsDir = path.join(resolvedRoot, 'projects');

  let available: string[];
  try {
    available = listProjectFolderSlugs(resolvedRoot);
  } catch (error) {
    return {
      valid: false,
      errors: [
        `Failed to load project data for "${slug}": ${toErrorDetail(error)}`,
      ],
    };
  }

  const unknownProject = (): ProjectValidationOutcome => ({
    valid: false,
    errors: [
      `Unknown project "${slug}". Registered projects: ${available.join(', ')}`,
    ],
  });

  const isSinglePathSegment =
    slug.length > 0 &&
    slug !== '.' &&
    slug !== '..' &&
    !slug.includes('/') &&
    !slug.includes('\\') &&
    !slug.includes('\0') &&
    path.basename(slug) === slug;

  if (!isSinglePathSegment) {
    return unknownProject();
  }

  const projectDir = path.resolve(projectsDir, slug);
  if (!isContainedPath(projectsDir, projectDir) || !available.includes(slug)) {
    return unknownProject();
  }

  try {
    const realProjectsDir = realpathSync(projectsDir);
    const realProjectDir = realpathSync(projectDir);
    if (
      !isContainedPath(
        realProjectsDir,
        realProjectDir,
        process.platform === 'win32',
      )
    ) {
      return {
        valid: false,
        errors: [
          `Failed to load project data for "${slug}": project directory resolves outside the projects directory.`,
        ],
      };
    }

    const {outcome} = await validateProjectFolder(
      resolvedRoot,
      slug,
      projectDir,
    );
    return outcome;
  } catch (error) {
    return {
      valid: false,
      errors: [
        `Failed to load project data for "${slug}": ${toErrorDetail(error)}`,
      ],
    };
  }
};
