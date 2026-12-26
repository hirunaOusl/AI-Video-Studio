import Ajv from 'ajv';
import {readFileSync, realpathSync, statSync} from 'node:fs';
import path from 'node:path';
import {formatAjvError} from '../../src/lib/validate';
import {
  isCanonicalProjectManifest,
  isLegacyProjectManifest,
  type CanonicalProjectManifest,
  type LegacyProjectManifest,
  type ProjectManifest,
  type ProjectPlanKind,
} from '../../src/lib/project-manifest';
import {
  REUSABLE_SCENE_IDS,
  reusableSceneRegistry,
} from '../../src/registry/scenes';

export type {ProjectPlanKind};

export type LoadedProjectSource = {
  project: unknown;
  manifest: CanonicalProjectManifest | LegacyProjectManifest;
  planKind: ProjectPlanKind;
  plan: unknown;
  /** Real path of the loaded plan file, inside the project folder. */
  planFilePath: string;
  /** Manifest pointer value (relative to the project folder). */
  planFileName: string;
};

export type LoadProjectSourceResult =
  | {valid: true; source: LoadedProjectSource}
  | {valid: false; errors: string[]};

export type ReusableSceneCatalog = {
  ids: readonly string[];
  propsSchemasByComponent: Readonly<
    Record<string, Record<string, unknown>>
  >;
};

export type LoadReusableSceneCatalogResult =
  | {valid: true; catalog: ReusableSceneCatalog}
  | {valid: false; errors: string[]};

const isContainedRelativePath = (relativePath: string): boolean => {
  if (
    relativePath === '' ||
    relativePath === '..' ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    return false;
  }
  return true;
};

/**
 * Resolves a manifest pointer (script or scenePlan) relative to the project
 * folder. Rejects empty/whitespace, absolute, root-relative, UNC, drive-
 * absolute, drive-relative, colon-containing, and traversal paths, then uses
 * path.resolve/path.relative and realpath to reject lexical and symlink
 * escapes. Returns the real path of the verified regular file.
 */
export const resolveProjectRelativePath = (
  projectDir: string,
  pointer: unknown,
  pointerName: ProjectPlanKind,
): string => {
  const prefix = `project.json: ${pointerName} pointer`;

  if (typeof pointer !== 'string' || pointer.trim().length === 0) {
    throw new Error(`${prefix} must be a non-empty project-relative path.`);
  }
  if (pointer !== pointer.trim()) {
    throw new Error(
      `${prefix} "${pointer}" must not start or end with whitespace.`,
    );
  }
  if (pointer.includes('\0')) {
    throw new Error(`${prefix} contains a NUL character.`);
  }

  const normalized = pointer.replace(/\\/g, '/');
  const isRootRelativeOrUnc =
    normalized.startsWith('/') ||
    pointer.startsWith('\\') ||
    /^[A-Za-z]:/.test(pointer) ||
    pointer.includes(':') ||
    path.isAbsolute(pointer) ||
    path.win32.isAbsolute(pointer) ||
    path.posix.isAbsolute(pointer);

  if (isRootRelativeOrUnc) {
    throw new Error(
      `${prefix} "${pointer}" must be project-relative (absolute, UNC, drive-relative, and colon-containing paths are not allowed).`,
    );
  }

  if (normalized.split('/').includes('..')) {
    throw new Error(
      `${prefix} "${pointer}" must not contain traversal segments ("..").`,
    );
  }

  const resolvedProjectDir = path.resolve(projectDir);
  const candidate = path.resolve(resolvedProjectDir, normalized);
  const lexicalRelative = path.relative(resolvedProjectDir, candidate);

  if (!isContainedRelativePath(lexicalRelative)) {
    throw new Error(
      `${prefix} "${pointer}" resolves outside the project folder.`,
    );
  }

  let realProjectDir: string;
  try {
    realProjectDir = realpathSync(resolvedProjectDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${prefix} "${pointer}" could not resolve the project folder: ${message}`,
    );
  }

  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new Error(
        `${prefix} "${pointer}" points to a file that does not exist.`,
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${prefix} "${pointer}" could not be resolved: ${message}`,
    );
  }

  let stats;
  try {
    stats = statSync(realCandidate);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${prefix} "${pointer}" could not be inspected: ${message}`,
    );
  }
  if (!stats.isFile()) {
    throw new Error(
      `${prefix} "${pointer}" must point to a regular file.`,
    );
  }

  const baseForCompare =
    process.platform === 'win32'
      ? realProjectDir.toLowerCase()
      : realProjectDir;
  const targetForCompare =
    process.platform === 'win32'
      ? realCandidate.toLowerCase()
      : realCandidate;
  const realRelative = path.relative(baseForCompare, targetForCompare);

  if (!isContainedRelativePath(realRelative)) {
    throw new Error(
      `${prefix} "${pointer}" escapes the project folder through a symlink.`,
    );
  }

  return realCandidate;
};

const readJsonFile = (absolutePath: string, displayPath: string): unknown => {
  let content: string;
  try {
    content = readFileSync(absolutePath, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${displayPath}: could not read file: ${message}`);
  }

  try {
    return JSON.parse(content) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${displayPath}: invalid JSON: ${message}`);
  }
};

/**
 * Loads project.json, validates it against the project schema FIRST, then
 * reads only the single plan file referenced by the validated manifest.
 * No plan file is resolved or read when the manifest is invalid.
 */
export const loadProjectPlanSource = (options: {
  projectDir: string;
  folderSlug: string;
  projectSchema: Record<string, unknown>;
}): LoadProjectSourceResult => {
  const projectDir = path.resolve(options.projectDir);
  const projectDisplayPath = `projects/${options.folderSlug}/project.json`;

  let rawProject: unknown;
  try {
    rawProject = readJsonFile(
      path.join(projectDir, 'project.json'),
      projectDisplayPath,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {valid: false, errors: [message]};
  }

  let validateProject;
  try {
    validateProject = new Ajv({allErrors: true, strict: true}).compile(
      options.projectSchema,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      valid: false,
      errors: [`project schema compilation failed: ${message}`],
    };
  }

  if (!validateProject(rawProject)) {
    const ajvErrors = validateProject.errors ?? [];
    const hasOneOfError = ajvErrors.some(
      (error) => error.keyword === 'oneOf' && error.instancePath === '',
    );
    const errors: string[] = [];

    if (hasOneOfError) {
      errors.push(
        'project.json: must define exactly one of "script" or "scenePlan".',
      );
    }
    for (const error of ajvErrors) {
      if (
        hasOneOfError &&
        error.keyword === 'oneOf' &&
        error.instancePath === ''
      ) {
        continue;
      }
      errors.push(formatAjvError('project.json', error));
    }

    return {valid: false, errors};
  }

  const project = rawProject as ProjectManifest;
  let planKind: ProjectPlanKind;
  let pointer: string;

  if (isCanonicalProjectManifest(project)) {
    planKind = 'script';
    pointer = project.script;
  } else if (isLegacyProjectManifest(project)) {
    planKind = 'scenePlan';
    pointer = project.scenePlan;
  } else {
    return {
      valid: false,
      errors: [
        'project.json: must define exactly one of "script" or "scenePlan".',
      ],
    };
  }

  let planFilePath: string;
  try {
    planFilePath = resolveProjectRelativePath(projectDir, pointer, planKind);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {valid: false, errors: [message]};
  }

  const displayPointer = pointer.replace(/\\/g, '/');
  const planDisplayPath = `projects/${options.folderSlug}/${displayPointer}`;

  let plan: unknown;
  try {
    plan = readJsonFile(planFilePath, planDisplayPath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {valid: false, errors: [message]};
  }

  return {
    valid: true,
    source: {
      project: rawProject,
      manifest: project,
      planKind,
      plan,
      planFilePath,
      planFileName: pointer,
    },
  };
};

/**
 * Loads reusable scene IDs and props schema paths directly from
 * src/registry/scenes.ts. Missing, unreadable, invalid-JSON, or non-object
 * schemas fail closed with configuration errors (no duplicated mapping).
 */
export const loadReusableSceneCatalog = (
  rootDir: string,
): LoadReusableSceneCatalogResult => {
  const resolvedRoot = path.resolve(rootDir);
  const errors: string[] = [];
  const ids = [...REUSABLE_SCENE_IDS];
  const propsSchemasByComponent: Record<
    string,
    Record<string, unknown>
  > = {};

  for (const id of ids) {
    const descriptor = reusableSceneRegistry[id];
    const schemaPath = path.resolve(resolvedRoot, descriptor.propsSchemaPath);
    const relativePath = path.relative(resolvedRoot, schemaPath);

    if (!isContainedRelativePath(relativePath)) {
      errors.push(
        `Scene catalog configuration error: props schema for reusable scene "${id}" resolves outside the project root at ${descriptor.propsSchemaPath}.`,
      );
      continue;
    }

    let schema: unknown;
    try {
      schema = readJsonFile(schemaPath, descriptor.propsSchemaPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(
        `Scene catalog configuration error: props schema for reusable scene "${id}" is missing or invalid at ${descriptor.propsSchemaPath}: ${message}`,
      );
      continue;
    }

    if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
      errors.push(
        `Scene catalog configuration error: props schema for reusable scene "${id}" must be a JSON object at ${descriptor.propsSchemaPath}.`,
      );
      continue;
    }

    propsSchemasByComponent[id] = schema as Record<string, unknown>;
  }

  if (errors.length > 0) {
    return {valid: false, errors};
  }

  return {
    valid: true,
    catalog: {
      ids,
      propsSchemasByComponent,
    },
  };
};
