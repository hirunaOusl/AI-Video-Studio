import {randomBytes} from 'node:crypto';
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type {
  StudioProjectDeleteResponse,
  StudioProjectMutationResponse,
  StudioProjectRegistrySyncResponse,
  StudioProjectSummary,
} from '../shared/api';
import {isValidStudioSlug} from '../shared/slug';
import {
  getStudioExportDimensions,
  STUDIO_EXPORT_MAX_FPS,
  STUDIO_EXPORT_MIN_FPS,
  STUDIO_EXPORT_RESOLUTIONS,
  type StudioExportAspectRatio,
  type StudioExportResolution,
} from '../shared/studio-render';
import {getTemplateEntry, isTemplateId} from '../../src/registry/templates';
import {
  discoverProjects,
  loadProjectLocalScenes,
} from '../../scripts/lib/project-discovery';
import {
  GENERATED_PROJECTS_RELATIVE_PATH,
  generateProjectsRegistrySource,
} from '../../scripts/lib/project-registry-generator';
import {
  readGeneratedRegistrySnapshot,
  writeGeneratedRegistryAtomically,
} from '../../scripts/sync-projects';
import {validateProjectDirectory} from '../../scripts/lib/validate-project';
import {
  loadStudioDocumentProjectContext,
  validateStudioDocumentForProject,
  type StudioDocumentProjectContext,
} from './studio-document-validation';
import {listStudioProjects} from './projects';
import {collectSecretValues, sanitizeStudioText} from './sanitize';

export type StudioProjectOperationResult<T> =
  | {readonly ok: true; readonly value: T}
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly status: number;
    };

class ProjectManagementError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ProjectManagementError';
    this.code = code;
    this.status = status;
  }
}

const PROJECT_BACKUP_SEGMENTS = ['out', 'studio-backups', 'projects'] as const;
const STAGING_PREFIX = '.studio-project-op-';

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const samePath = (left: string, right: string): boolean => {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
};

const isContainedPath = (
  parentDir: string,
  candidatePath: string,
): boolean => {
  const relative = path.relative(
    path.resolve(parentDir),
    path.resolve(candidatePath),
  );
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const operationFailure = <T>(
  code: string,
  message: string,
  status: number,
): StudioProjectOperationResult<T> => ({
  ok: false,
  code,
  message,
  status,
});

const operationSuccess = <T>(value: T): StudioProjectOperationResult<T> => ({
  ok: true,
  value,
});

function fail(code: string, message: string, status: number): never {
  throw new ProjectManagementError(code, message, status);
}

const ensureSafeDirectoryChain = (
  rootDir: string,
  segments: readonly string[],
  createIfMissing: boolean,
  missingCode = 'PROJECT_NOT_FOUND',
): string => {
  let current: string;
  try {
    current = realpathSync(path.resolve(rootDir));
  } catch {
    fail('PROJECT_ROOT_UNAVAILABLE', 'Project root is unavailable.', 500);
  }
  let rootStats;
  try {
    rootStats = statSync(current);
  } catch {
    fail('PROJECT_ROOT_UNAVAILABLE', 'Project root is unavailable.', 500);
  }
  if (!rootStats.isDirectory()) {
    fail('PROJECT_ROOT_UNAVAILABLE', 'Project root must be a directory.', 500);
  }
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === '.' ||
      segment === '..' ||
      segment.includes('/') ||
      segment.includes('\\') ||
      segment.includes('\0')
    ) {
      fail('UNSAFE_PROJECT_PATH', 'Project path segment is not safe.', 400);
    }
    const next = path.join(current, segment);
    let stats;
    try {
      stats = lstatSync(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        if (!createIfMissing) {
          fail(missingCode, 'Project resource was not found.', 404);
        }
        try {
          mkdirSync(next);
        } catch {
          fail('PROJECT_OPERATION_FAILED', 'Could not create project directory safely.', 500);
        }
        try {
          stats = lstatSync(next);
        } catch {
          fail('PROJECT_OPERATION_FAILED', 'Could not verify project directory safely.', 500);
        }
      } else {
        fail('PROJECT_OPERATION_FAILED', 'Could not inspect project directory safely.', 500);
      }
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      fail(
        'UNSAFE_PROJECT_PATH',
        'Project path contains a symbolic link or non-directory entry.',
        409,
      );
    }
    let realNext: string;
    try {
      realNext = realpathSync(next);
    } catch {
      fail('PROJECT_OPERATION_FAILED', 'Could not resolve project directory safely.', 500);
    }
    if (
      !isContainedPath(current, realNext) ||
      !samePath(path.dirname(realNext), current)
    ) {
      fail(
        'UNSAFE_PROJECT_PATH',
        'Project path resolves outside its approved parent directory.',
        409,
      );
    }
    current = realNext;
  }
  return current;
};

const readProjectDirectory = (
  rootDir: string,
  slug: string,
): {readonly projectDir: string; readonly publicDir: string | null} => {
  if (!isValidStudioSlug(slug)) {
    fail('INVALID_SLUG', 'The project slug is not valid.', 400);
  }
  const projectDir = ensureSafeDirectoryChain(
    rootDir,
    ['projects', slug],
    false,
    'PROJECT_NOT_FOUND',
  );
  const projectJson = path.join(projectDir, 'project.json');
  let projectStats;
  try {
    projectStats = lstatSync(projectJson);
  } catch {
    fail('PROJECT_NOT_FOUND', 'Project was not found.', 404);
  }
  if (projectStats.isSymbolicLink() || !projectStats.isFile()) {
    fail('UNSAFE_PROJECT_PATH', 'project.json must be a regular file.', 409);
  }
  const publicProjectsDir = (() => {
    try {
      return ensureSafeDirectoryChain(
        rootDir,
        ['public', 'projects'],
        false,
        'PROJECT_NOT_FOUND',
      );
    } catch (error) {
      if (
        error instanceof ProjectManagementError &&
        error.code === 'PROJECT_NOT_FOUND'
      ) {
        return null;
      }
      throw error;
    }
  })();
  let publicDir: string | null = null;
  if (publicProjectsDir !== null) {
    const candidate = path.join(publicProjectsDir, slug);
    try {
      const stats = lstatSync(candidate);
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        fail('UNSAFE_PROJECT_PATH', 'Project asset directory is not a safe directory.', 409);
      }
      const realCandidate = realpathSync(candidate);
      if (
        !isContainedPath(publicProjectsDir, realCandidate) ||
        !samePath(path.dirname(realCandidate), publicProjectsDir)
      ) {
        fail('UNSAFE_PROJECT_PATH', 'Project asset directory resolves outside the public projects directory.', 409);
      }
      publicDir = realCandidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        if (error instanceof ProjectManagementError) {
          throw error;
        }
        fail('PROJECT_OPERATION_FAILED', 'Could not inspect project assets safely.', 500);
      }
    }
  }
  return {projectDir, publicDir};
};

const lstatIfExists = (filePath: string) => {
  try {
    return lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
};

const assertSafeTreeForRemoval = (directory: string): void => {
  const stats = lstatSync(directory);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    fail('UNSAFE_PROJECT_PATH', 'Refusing to remove an unsafe project directory.', 409);
  }
  const entries = readdirSync(directory, {withFileTypes: true});
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    const entryStats = lstatSync(entryPath);
    if (entryStats.isSymbolicLink()) {
      fail(
        'UNSAFE_PROJECT_PATH',
        'Refusing to remove a directory containing symbolic links or junctions.',
        409,
      );
    }
    if (entryStats.isDirectory()) {
      assertSafeTreeForRemoval(entryPath);
    } else if (!entryStats.isFile()) {
      fail(
        'UNSAFE_PROJECT_PATH',
        'Refusing to remove a directory containing unsupported filesystem entries.',
        409,
      );
    }
  }
};

const removeVerifiedProjectDirectory = (directory: string): void => {
  assertSafeTreeForRemoval(directory);
  rmSync(directory, {recursive: true, force: true});
};

const cleanupStagingDirectory = (directory: string): void => {
  try {
    if (lstatIfExists(directory) !== null) {
      removeVerifiedProjectDirectory(directory);
    }
  } catch {
    // Best-effort staging cleanup.
  }
};

const copyDirectoryContents = (sourceDir: string, destinationDir: string): void => {
  const entries = readdirSync(sourceDir, {withFileTypes: true}).sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  for (const entry of entries) {
    const sourcePath = path.join(sourceDir, entry.name);
    const destinationPath = path.join(destinationDir, entry.name);
    const stats = lstatSync(sourcePath);
    if (stats.isSymbolicLink()) {
      fail(
        'UNSAFE_PROJECT_PATH',
        'Projects containing symbolic links or junctions cannot be managed safely.',
        409,
      );
    }
    if (stats.isDirectory()) {
      mkdirSync(destinationPath);
      copyDirectoryContents(sourcePath, destinationPath);
    } else if (stats.isFile()) {
      copyFileSync(sourcePath, destinationPath);
    } else {
      fail('UNSAFE_PROJECT_PATH', 'Project contains an unsupported filesystem entry.', 409);
    }
  }
};

const copyDirectorySafe = (sourceDir: string, destinationDir: string): void => {
  const sourceStats = lstatSync(sourceDir);
  if (sourceStats.isSymbolicLink() || !sourceStats.isDirectory()) {
    fail('UNSAFE_PROJECT_PATH', 'Project source contains an unsafe directory entry.', 409);
  }
  if (lstatIfExists(destinationDir) !== null) {
    fail('PROJECT_EXISTS', 'Destination directory already exists.', 409);
  }
  mkdirSync(destinationDir);
  try {
    copyDirectoryContents(sourceDir, destinationDir);
  } catch (error) {
    try {
      removeVerifiedProjectDirectory(destinationDir);
    } catch {
      // Preserve the original copy failure.
    }
    throw error;
  }
};

const ensureSafeProjectTargetAvailable = (
  rootDir: string,
  slug: string,
  projectsDir: string,
): void => {
  if (!isValidStudioSlug(slug)) {
    fail('INVALID_SLUG', 'The project slug is not valid.', 400);
  }
  const projectTarget = path.join(projectsDir, slug);
  const projectStats = (() => {
    try {
      return lstatIfExists(projectTarget);
    } catch {
      fail('PROJECT_OPERATION_FAILED', 'Could not inspect target project path.', 500);
    }
  })();
  if (projectStats !== null) {
    if (projectStats.isSymbolicLink()) {
      fail('UNSAFE_PROJECT_PATH', 'Target project path must not be a symbolic link.', 409);
    }
    fail('PROJECT_SLUG_CONFLICT', `A project or folder already exists at slug "${slug}".`, 409);
  }
  const publicProjectsDir = (() => {
    try {
      return ensureSafeDirectoryChain(
        rootDir,
        ['public', 'projects'],
        false,
        'PROJECT_NOT_FOUND',
      );
    } catch (error) {
      if (
        error instanceof ProjectManagementError &&
        error.code === 'PROJECT_NOT_FOUND'
      ) {
        return null;
      }
      throw error;
    }
  })();
  if (publicProjectsDir !== null) {
    const publicTarget = path.join(publicProjectsDir, slug);
    const publicStats = lstatIfExists(publicTarget);
    if (publicStats !== null) {
      fail(
        'PROJECT_ASSET_PATH_CONFLICT',
        `A public asset folder already exists for slug "${slug}".`,
        409,
      );
    }
  }
};

const normalizeTitle = (title: unknown): string => {
  if (typeof title !== 'string') {
    fail('INVALID_PROJECT_INPUT', 'Project title is required.', 400);
  }
  const trimmed = title.trim();
  if (trimmed.length === 0 || trimmed.length > 160) {
    fail(
      'INVALID_PROJECT_INPUT',
      'Project title must be non-empty and 160 characters or fewer.',
      400,
    );
  }
  return trimmed;
};

const assertTitleAvailable = (
  title: string,
  existingTitles: readonly {readonly slug: string; readonly title: string}[],
  ignoreSlug?: string,
): void => {
  const normalized = title.trim().toLowerCase();
  const conflict = existingTitles.find(
    (entry) =>
      entry.slug !== ignoreSlug && entry.title.trim().toLowerCase() === normalized,
  );
  if (conflict !== undefined) {
    fail(
      'PROJECT_TITLE_CONFLICT',
      `Another project already uses the title "${title}".`,
      409,
    );
  }
};

const toCompositionIdBase = (slug: string): string => {
  const parts = slug.split('-').filter((part) => part.length > 0);
  const candidate = parts
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join('');
  return /^[A-Z][A-Za-z0-9]*$/.test(candidate) ? candidate : 'Project';
};

const makeUniqueCompositionId = (
  slug: string,
  existingCompositionIds: ReadonlySet<string>,
): string => {
  const base = toCompositionIdBase(slug);
  let candidate = base;
  let suffix = 2;
  while (existingCompositionIds.has(candidate)) {
    candidate = `${base}${suffix}`;
    suffix += 1;
  }
  return candidate;
};

const rewriteAssetPathStrings = (
  value: unknown,
  oldSlug: string,
  newSlug: string,
): unknown => {
  if (typeof value === 'string') {
    const oldPrefix = `projects/${oldSlug}/`;
    return value.startsWith(oldPrefix)
      ? `projects/${newSlug}/${value.slice(oldPrefix.length)}`
      : value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      rewriteAssetPathStrings(entry, oldSlug, newSlug),
    );
  }
  if (isPlainRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = rewriteAssetPathStrings(entry, oldSlug, newSlug);
    }
    return result;
  }
  return value;
};

const readJsonFile = (filePath: string, label: string): Record<string, unknown> => {
  const stats = lstatSync(filePath);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    fail('UNSAFE_PROJECT_PATH', `${label} must be a regular file.`, 409);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
  } catch {
    fail('PROJECT_INVALID', `${label} does not contain valid JSON.`, 422);
  }
  if (!isPlainRecord(parsed)) {
    fail('PROJECT_INVALID', `${label} must contain a JSON object.`, 422);
  }
  return parsed;
};

const writeJsonFile = (filePath: string, value: unknown): void => {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

const rewriteProjectFiles = (
  projectDir: string,
  options: {
    readonly oldSlug: string;
    readonly newSlug: string;
    readonly newTitle: string;
    readonly oldTitle: string;
    readonly updateTitle: boolean;
    readonly newCompositionId?: string;
  },
): {readonly hasStudioDocument: boolean} => {
  const projectPath = path.join(projectDir, 'project.json');
  const manifest = readJsonFile(projectPath, 'project.json');
  if (manifest.slug !== options.oldSlug) {
    fail(
      'PROJECT_INVALID',
      'project.json slug does not match the project folder.',
      422,
    );
  }
  const updatedManifest: Record<string, unknown> = {
    ...manifest,
    slug: options.newSlug,
    ...(options.updateTitle ? {title: options.newTitle} : {}),
    ...(options.newCompositionId !== undefined
      ? {compositionId: options.newCompositionId}
      : {}),
  };

  const planPointer =
    typeof manifest.script === 'string'
      ? manifest.script
      : typeof manifest.scenePlan === 'string'
        ? manifest.scenePlan
        : null;
  if (planPointer === null || planPointer.length === 0) {
    fail('PROJECT_INVALID', 'project.json has no plan pointer.', 422);
  }
  const planPath = path.resolve(projectDir, planPointer);
  if (!isContainedPath(projectDir, planPath)) {
    fail('UNSAFE_PROJECT_PATH', 'Project plan path resolves outside the project directory.', 409);
  }
  const plan = readJsonFile(planPath, planPointer);
  const rewrittenPlan = rewriteAssetPathStrings(
    {
      ...plan,
      projectSlug: options.newSlug,
      ...(typeof manifest.script === 'string' && options.updateTitle
        ? {title: options.newTitle}
        : {}),
    },
    options.oldSlug,
    options.newSlug,
  ) as Record<string, unknown>;
  writeJsonFile(planPath, rewrittenPlan);

  const studioPath = path.join(projectDir, 'studio.json');
  const studioStats = lstatIfExists(studioPath);
  let hasStudioDocument = false;
  let rewrittenStudio: Record<string, unknown> | null = null;
  if (studioStats !== null) {
    if (studioStats.isSymbolicLink() || !studioStats.isFile()) {
      fail('UNSAFE_PROJECT_PATH', 'studio.json must be a regular file.', 409);
    }
    const studio = readJsonFile(studioPath, 'studio.json');
    rewrittenStudio = rewriteAssetPathStrings(
      {...studio, projectSlug: options.newSlug},
      options.oldSlug,
      options.newSlug,
    ) as Record<string, unknown>;
    writeJsonFile(studioPath, rewrittenStudio);
    hasStudioDocument = true;
  }
  writeJsonFile(projectPath, updatedManifest);
  return {hasStudioDocument};
};

const validateStagedProject = async (
  rootDir: string,
  stagingDir: string,
  newSlug: string,
  oldSlugForStudio?: string,
): Promise<void> => {
  let localSceneIds: string[] = [];
  try {
    const localScenes = await loadProjectLocalScenes(stagingDir);
    localSceneIds = Object.keys(localScenes);
  } catch {
    fail('PROJECT_VALIDATION_FAILED', 'Project local scenes could not be loaded safely.', 422);
  }
  const validation = validateProjectDirectory({
    rootDir,
    projectDir: stagingDir,
    folderSlug: newSlug,
    localSceneComponentIds: localSceneIds,
  });
  if (!validation.valid) {
    fail(
      'PROJECT_VALIDATION_FAILED',
      validation.errors[0] ?? 'Project validation failed.',
      422,
    );
  }
  const studioPath = path.join(stagingDir, 'studio.json');
  if (lstatIfExists(studioPath) !== null) {
    if (oldSlugForStudio === undefined) {
      fail('UNSAFE_PROJECT_PATH', 'Studio document validation context is unavailable.', 409);
    }
    const contextResult = await loadStudioDocumentProjectContext(
      rootDir,
      oldSlugForStudio,
    );
    if (!contextResult.valid) {
      fail('PROJECT_VALIDATION_FAILED', 'Studio document project context is invalid.', 422);
    }
    const base = contextResult.context;
    const adjustedContext: StudioDocumentProjectContext = {
      ...base,
      slug: newSlug,
      projectDir: stagingDir,
      project:
        base.project.planKind === 'script'
          ? {
              ...base.project,
              slug: newSlug,
              project: {...base.project.project, slug: newSlug},
            }
          : {
              ...base.project,
              slug: newSlug,
              project: {...base.project.project, slug: newSlug},
            },
    };
    const studio = readJsonFile(studioPath, 'studio.json');
    const studioValidation = validateStudioDocumentForProject(
      studio,
      adjustedContext,
    );
    if (!studioValidation.valid) {
      fail(
        'STUDIO_DOCUMENT_VALIDATION_FAILED',
        studioValidation.errors[0]?.message ?? 'Studio document validation failed.',
        422,
      );
    }
  }
};

const clipStarterText = (value: string, maxLength: number): string => {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
};

const createStarterScript = (
  slug: string,
  title: string,
): Record<string, unknown> => {
  return {
    projectSlug: slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    scenes: [
      {
        id: 'hook',
        component: 'hook',
        slot: 'hook',
        title: 'Hook',
        durationInFrames: 150,
        props: {
          eyebrow: 'NEW PROJECT',
          headline: clipStarterText(title, 90),
          support: 'A concise opening that frames the central idea.',
        },
      },
      {
        id: 'problem',
        component: 'text',
        slot: 'problem',
        title: 'Problem',
        durationInFrames: 180,
        props: {
          eyebrow: 'THE PROBLEM',
          heading: 'What needs to change',
          body: 'Describe the tension, context, or opportunity in a few clear sentences.',
          bullets: [
            'Key point one',
            'Key point two',
            'Key point three',
          ],
        },
      },
      {
        id: 'solution',
        component: 'split-screen',
        slot: 'solution',
        title: 'Solution',
        durationInFrames: 240,
        props: {
          eyebrow: 'THE SOLUTION',
          heading: 'A clear path forward',
          left: {
            title: 'Before',
            body: 'The current workflow or default state.',
          },
          right: {
            title: 'After',
            body: 'The improved workflow or desired state.',
          },
        },
      },
      {
        id: 'cta',
        component: 'cta',
        slot: 'cta',
        title: 'Call to Action',
        durationInFrames: 150,
        props: {
          eyebrow: 'THE TAKEAWAY',
          headline: clipStarterText(
            'Start with one clear next step.',
            90,
          ),
          support: 'Close the video with a focused action.',
          action: 'Take action',
        },
      },
    ],
  };
};

const makeBackup = (
  rootDir: string,
  operation: string,
  slug: string,
  projectDir: string,
  publicDir: string | null,
): {readonly backupDir: string; readonly relativePath: string} => {
  const backupRoot = ensureSafeDirectoryChain(
    rootDir,
    [...PROJECT_BACKUP_SEGMENTS],
    true,
  );
  const backupName = `${operation}-${slug}-${Date.now()}-${randomBytes(4).toString('hex')}`;
  const backupDir = path.join(backupRoot, backupName);
  mkdirSync(backupDir);
  try {
    copyDirectorySafe(projectDir, path.join(backupDir, 'project'));
    if (publicDir !== null) {
      copyDirectorySafe(publicDir, path.join(backupDir, 'public'));
    }
  } catch (error) {
    try {
      removeVerifiedProjectDirectory(backupDir);
    } catch {
      // Preserve the original backup failure.
    }
    throw error;
  }
  const realRoot = realpathSync(path.resolve(rootDir));
  return {
    backupDir,
    relativePath: path
      .relative(realRoot, backupDir)
      .split(path.sep)
      .join('/'),
  };
};

export const synchronizeProjectRegistry = async (
  rootDir: string,
): Promise<StudioProjectRegistrySyncResponse> => {
  const discovery = await discoverProjects(rootDir);
  const generatedSource = generateProjectsRegistrySource(discovery);
  const generatedFilePath = path.resolve(
    rootDir,
    GENERATED_PROJECTS_RELATIVE_PATH,
  );
  const currentSnapshot = readGeneratedRegistrySnapshot(generatedFilePath);
  let wrote = false;
  if (!currentSnapshot.exists || currentSnapshot.content !== generatedSource) {
    writeGeneratedRegistryAtomically({
      filePath: generatedFilePath,
      expectedCurrent: currentSnapshot,
      content: generatedSource,
    });
    wrote = true;
  }
  return {
    synchronized: true,
    wrote,
    validProjectCount: discovery.valid.length,
    invalidProjectCount: discovery.invalid.length,
  };
};

const getMutationProjectSummary = async (
  rootDir: string,
  slug: string,
  env: NodeJS.ProcessEnv,
): Promise<StudioProjectSummary> => {
  const listing = await listStudioProjects(rootDir, env);
  const summary = listing.projects.find((project) => project.slug === slug);
  if (summary === undefined) {
    fail('PROJECT_OPERATION_FAILED', 'Project could not be summarized after the operation.', 500);
  }
  return summary;
};

const parseCreateInput = (
  input: unknown,
): {
  readonly slug: string;
  readonly title: string;
  readonly description?: string;
  readonly template: string;
  readonly style: string;
  readonly aspectRatio: StudioExportAspectRatio;
  readonly resolution: StudioExportResolution;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
} => {
  if (!isPlainRecord(input)) {
    fail('INVALID_PROJECT_INPUT', 'Project request must be a JSON object.', 400);
  }
  const allowedKeys = new Set([
    'slug',
    'title',
    'description',
    'template',
    'style',
    'aspectRatio',
    'resolution',
    'fps',
  ]);
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    fail('INVALID_PROJECT_INPUT', 'Project request contains an unexpected field.', 400);
  }
  if (typeof input.slug !== 'string' || !isValidStudioSlug(input.slug)) {
    fail('INVALID_SLUG', 'The project slug is not valid.', 400);
  }
  const title = normalizeTitle(input.title);
  const description =
    input.description === undefined
      ? undefined
      : typeof input.description === 'string' &&
          input.description.length <= 1000
        ? input.description
        : fail('INVALID_PROJECT_INPUT', 'Description must be a string of 1000 characters or fewer.', 400);
  const template = input.template ?? 'explainer';
  const style = input.style ?? 'cinematic-dark';
  if (
    typeof template !== 'string' ||
    !isTemplateId(template) ||
    template !== 'explainer'
  ) {
    fail(
      'INVALID_PROJECT_INPUT',
      'Only template "explainer" is currently supported.',
      400,
    );
  }
  const templateEntry = getTemplateEntry(template);
  if (
    typeof style !== 'string' ||
    style !== 'cinematic-dark' ||
    !templateEntry.supportedStyles.includes(style)
  ) {
    fail(
      'INVALID_PROJECT_INPUT',
      'Only style "cinematic-dark" is currently supported.',
      400,
    );
  }
  const aspectRatio = input.aspectRatio ?? templateEntry.defaultAspectRatio;
  if (
    typeof aspectRatio !== 'string' ||
    !templateEntry.supportedAspectRatios.includes(aspectRatio)
  ) {
    fail(
      'INVALID_PROJECT_INPUT',
      `Aspect ratio must be one of: ${templateEntry.supportedAspectRatios.join(', ')} for template "${template}".`,
      400,
    );
  }
  const resolution = input.resolution ?? '1080p';
  if (
    typeof resolution !== 'string' ||
    !(STUDIO_EXPORT_RESOLUTIONS as readonly string[]).includes(resolution)
  ) {
    fail('INVALID_PROJECT_INPUT', 'Resolution must be 1080p or 720p.', 400);
  }
  const fps = input.fps ?? 30;
  if (
    typeof fps !== 'number' ||
    !Number.isInteger(fps) ||
    fps < STUDIO_EXPORT_MIN_FPS ||
    fps > STUDIO_EXPORT_MAX_FPS
  ) {
    fail(
      'INVALID_PROJECT_INPUT',
      `FPS must be an integer between ${STUDIO_EXPORT_MIN_FPS} and ${STUDIO_EXPORT_MAX_FPS}.`,
      400,
    );
  }
  const dims = getStudioExportDimensions(
    resolution as StudioExportResolution,
    aspectRatio as StudioExportAspectRatio,
  );
  return {
    slug: input.slug,
    title,
    ...(description !== undefined && description.trim().length > 0
      ? {description}
      : {}),
    template,
    style,
    aspectRatio: aspectRatio as StudioExportAspectRatio,
    resolution: resolution as StudioExportResolution,
    fps,
    width: dims.width,
    height: dims.height,
  };
};

export const createStudioProject = async (
  rootDir: string,
  env: NodeJS.ProcessEnv,
  input: unknown,
): Promise<StudioProjectOperationResult<StudioProjectMutationResponse>> => {
  try {
    const config = parseCreateInput(input);
    const projectsDir = ensureSafeDirectoryChain(rootDir, ['projects'], true);
    const discovery = await discoverProjects(rootDir);
    ensureSafeProjectTargetAvailable(rootDir, config.slug, projectsDir);
    const titles = discovery.valid.map((project) => ({
      slug: project.slug,
      title: project.project.title,
    }));
    assertTitleAvailable(config.title, titles);
    const compositionId = makeUniqueCompositionId(
      config.slug,
      new Set(discovery.valid.map((project) => project.project.compositionId)),
    );
    const stagingName = `${STAGING_PREFIX}create-${config.slug}-${randomBytes(4).toString('hex')}`;
    const stagingDir = path.join(projectsDir, stagingName);
    let committed = false;
    const targetDir = path.join(projectsDir, config.slug);
    try {
      mkdirSync(stagingDir);
      const stagingStats = lstatSync(stagingDir);
      if (stagingStats.isSymbolicLink() || !stagingStats.isDirectory()) {
        fail(
          'UNSAFE_PROJECT_PATH',
          'Staging directory is not a safe directory.',
          409,
        );
      }
      writeJsonFile(path.join(stagingDir, 'project.json'), {
        slug: config.slug,
        title: config.title,
        ...(config.description !== undefined
          ? {description: config.description}
          : {}),
        template: config.template,
        style: config.style,
        compositionId,
        fps: config.fps,
        width: config.width,
        height: config.height,
        aspectRatio: config.aspectRatio,
        durationInFrames: 720,
        script: 'script.json',
      });
      writeJsonFile(
        path.join(stagingDir, 'script.json'),
        createStarterScript(config.slug, config.title),
      );
      await validateStagedProject(rootDir, stagingDir, config.slug);
      ensureSafeProjectTargetAvailable(rootDir, config.slug, projectsDir);
      renameSync(stagingDir, targetDir);
      committed = true;
      try {
        await synchronizeProjectRegistry(rootDir);
      } catch {
        try {
          removeVerifiedProjectDirectory(targetDir);
        } catch {
          // Preserve failure report below.
        }
        committed = false;
        throw new ProjectManagementError(
          'REGISTRY_SYNC_FAILED',
          'Project registry synchronization failed; the new project was rolled back.',
          500,
        );
      }
      const project = await getMutationProjectSummary(rootDir, config.slug, env);
      return operationSuccess({
        project,
        registrySynced: true,
      });
    } finally {
      if (!committed) {
        cleanupStagingDirectory(stagingDir);
      }
    }
  } catch (error) {
    if (error instanceof ProjectManagementError) {
      return operationFailure(error.code, error.message, error.status);
    }
    return operationFailure(
      'PROJECT_OPERATION_FAILED',
      sanitizeStudioText(
        error instanceof Error ? error.message : '',
        'Project operation failed safely.',
        collectSecretValues(env),
      ),
      500,
    );
  }
};

export const renameStudioProject = async (
  rootDir: string,
  env: NodeJS.ProcessEnv,
  slug: string,
  input: unknown,
): Promise<StudioProjectOperationResult<StudioProjectMutationResponse>> => {
  try {
    if (!isValidStudioSlug(slug)) {
      fail('INVALID_SLUG', 'The project slug is not valid.', 400);
    }
    if (!isPlainRecord(input)) {
      fail('INVALID_PROJECT_INPUT', 'Rename request must be a JSON object.', 400);
    }
    const allowedKeys = new Set(['newSlug', 'title']);
    if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
      fail('INVALID_PROJECT_INPUT', 'Rename request contains an unexpected field.', 400);
    }
    if (input.newSlug === undefined && input.title === undefined) {
      fail('INVALID_PROJECT_INPUT', 'Provide a new title or new slug.', 400);
    }
    const newSlug =
      input.newSlug === undefined || input.newSlug === slug
        ? slug
        : typeof input.newSlug === 'string' && isValidStudioSlug(input.newSlug)
          ? input.newSlug
          : fail('INVALID_SLUG', 'The new project slug is not valid.', 400);
    const existing = readProjectDirectory(rootDir, slug);
    const discoveryBefore = await discoverProjects(rootDir);
    const sourceProject = discoveryBefore.valid.find(
      (project) => project.slug === slug,
    );
    if (sourceProject === undefined) {
      const invalid = discoveryBefore.invalid.find((project) => project.slug === slug);
      if (invalid !== undefined) {
        fail('PROJECT_INVALID', 'The project must validate before it can be renamed.', 422);
      }
      fail('PROJECT_NOT_FOUND', 'Project was not found.', 404);
    }
    const oldTitle = sourceProject.project.title;
    const newTitle =
      input.title === undefined ? oldTitle : normalizeTitle(input.title);
    if (newTitle === oldTitle && newSlug === slug) {
      fail('INVALID_PROJECT_INPUT', 'Rename request does not change the project.', 400);
    }
    const projectsDir = ensureSafeDirectoryChain(rootDir, ['projects'], false);
    const existingTitles = discoveryBefore.valid.map((project) => ({
      slug: project.slug,
      title: project.project.title,
    }));
    if (newSlug !== slug) {
      ensureSafeProjectTargetAvailable(rootDir, newSlug, projectsDir);
    }
    assertTitleAvailable(newTitle, existingTitles, slug);
    const backup = makeBackup(
      rootDir,
      'rename',
      slug,
      existing.projectDir,
      existing.publicDir,
    );
    const stagingDir = path.join(
      projectsDir,
      `${STAGING_PREFIX}rename-${slug}-${randomBytes(4).toString('hex')}`,
    );
    let stagingPrepared = false;
    try {
      copyDirectorySafe(existing.projectDir, stagingDir);
      stagingPrepared = true;
      const rewriteOptions = {
        oldSlug: slug,
        newSlug,
        oldTitle,
        newTitle,
        updateTitle: newTitle !== oldTitle,
      };
      rewriteProjectFiles(stagingDir, rewriteOptions);
      await validateStagedProject(rootDir, stagingDir, newSlug, slug);
      const targetProjectDir = path.join(projectsDir, newSlug);
      let movedPublic: {readonly from: string; readonly to: string} | null = null;
      let projectMutationStarted = false;
      let projectRenamed = false;
      try {
        if (newSlug !== slug && existing.publicDir !== null) {
          const publicProjectsDir = ensureSafeDirectoryChain(
            rootDir,
            ['public', 'projects'],
            true,
          );
          const newPublicDir = path.join(publicProjectsDir, newSlug);
          if (lstatIfExists(newPublicDir) !== null) {
            fail(
              'PROJECT_ASSET_PATH_CONFLICT',
              `A public asset folder already exists for slug "${newSlug}".`,
              409,
            );
          }
          renameSync(existing.publicDir, newPublicDir);
          movedPublic = {from: existing.publicDir, to: newPublicDir};
        }
        // Apply the validated rewrites to the existing project directory in
        // place, then rename the directory when the slug changes. This keeps
        // the original project.json birthtime intact; restore its original
        // mtime as well so filesystems without birthtime still report the
        // original createdAt while updatedAt reflects the rewritten files.
        projectMutationStarted = true;
        const projectManifestPath = path.join(existing.projectDir, 'project.json');
        const originalManifestStats = lstatSync(projectManifestPath);
        rewriteProjectFiles(existing.projectDir, rewriteOptions);
        utimesSync(
          projectManifestPath,
          originalManifestStats.atime,
          originalManifestStats.mtime,
        );
        if (newSlug !== slug) {
          renameSync(existing.projectDir, targetProjectDir);
          projectRenamed = true;
        }
        try {
          await synchronizeProjectRegistry(rootDir);
        } catch {
          throw new ProjectManagementError(
            'REGISTRY_SYNC_FAILED',
            'Project registry synchronization failed.',
            500,
          );
        }
        const project = await getMutationProjectSummary(rootDir, newSlug, env);
        return operationSuccess({
          project,
          registrySynced: true,
          backupPath: backup.relativePath,
        });
      } catch (error) {
        try {
          if (projectRenamed && lstatIfExists(targetProjectDir) !== null) {
            removeVerifiedProjectDirectory(targetProjectDir);
          }
        } catch {
          // Restore the original project below if possible.
        }
        try {
          if (
            projectMutationStarted &&
            lstatIfExists(existing.projectDir) !== null
          ) {
            removeVerifiedProjectDirectory(existing.projectDir);
          }
        } catch {
          // Backup remains available for manual recovery.
        }
        try {
          if (
            projectMutationStarted &&
            lstatIfExists(existing.projectDir) === null
          ) {
            const backupProjectDir = path.join(backup.backupDir, 'project');
            copyDirectorySafe(backupProjectDir, existing.projectDir);
          }
        } catch {
          // Backup remains available for manual recovery.
        }
        try {
          if (
            movedPublic !== null &&
            lstatIfExists(movedPublic.to) !== null &&
            lstatIfExists(movedPublic.from) === null
          ) {
            renameSync(movedPublic.to, movedPublic.from);
          }
        } catch {
          // Backup remains available for manual recovery.
        }
        try {
          await synchronizeProjectRegistry(rootDir);
        } catch {
          // Report original error while backup remains available.
        }
        throw error;
      }
    } finally {
      if (stagingPrepared) {
        cleanupStagingDirectory(stagingDir);
      }
    }
  } catch (error) {
    if (error instanceof ProjectManagementError) {
      return operationFailure(error.code, error.message, error.status);
    }
    return operationFailure(
      'PROJECT_OPERATION_FAILED',
      sanitizeStudioText(
        error instanceof Error ? error.message : '',
        'Project rename failed safely.',
        collectSecretValues(env),
      ),
      500,
    );
  }
};

export const duplicateStudioProject = async (
  rootDir: string,
  env: NodeJS.ProcessEnv,
  slug: string,
  input: unknown,
): Promise<StudioProjectOperationResult<StudioProjectMutationResponse>> => {
  try {
    if (!isValidStudioSlug(slug)) {
      fail('INVALID_SLUG', 'The project slug is not valid.', 400);
    }
    if (!isPlainRecord(input)) {
      fail('INVALID_PROJECT_INPUT', 'Duplicate request must be a JSON object.', 400);
    }
    const allowedKeys = new Set(['newSlug', 'newTitle']);
    if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
      fail('INVALID_PROJECT_INPUT', 'Duplicate request contains an unexpected field.', 400);
    }
    if (typeof input.newSlug !== 'string' || !isValidStudioSlug(input.newSlug)) {
      fail('INVALID_SLUG', 'The new project slug is not valid.', 400);
    }
    const newSlug = input.newSlug;
    const newTitle = normalizeTitle(input.newTitle);
    const sourceProject = readProjectDirectory(rootDir, slug);
    const discovery = await discoverProjects(rootDir);
    const source = discovery.valid.find((project) => project.slug === slug);
    if (source === undefined) {
      const invalid = discovery.invalid.find((project) => project.slug === slug);
      if (invalid !== undefined) {
        fail('PROJECT_INVALID', 'Only valid projects can be duplicated.', 422);
      }
      fail('PROJECT_NOT_FOUND', 'Project was not found.', 404);
    }
    const projectsDir = ensureSafeDirectoryChain(rootDir, ['projects'], false);
    ensureSafeProjectTargetAvailable(rootDir, newSlug, projectsDir);
    assertTitleAvailable(
      newTitle,
      discovery.valid.map((project) => ({
        slug: project.slug,
        title: project.project.title,
      })),
    );
    const newCompositionId = makeUniqueCompositionId(
      newSlug,
      new Set(discovery.valid.map((project) => project.project.compositionId)),
    );
    const stagingDir = path.join(
      projectsDir,
      `${STAGING_PREFIX}duplicate-${slug}-${randomBytes(4).toString('hex')}`,
    );
    const targetDir = path.join(projectsDir, newSlug);
    let stagingPrepared = false;
    let newProjectCreated = false;
    let newPublicDir: string | null = null;
    let publicCopied = false;
    try {
      copyDirectorySafe(sourceProject.projectDir, stagingDir);
      stagingPrepared = true;
      rewriteProjectFiles(stagingDir, {
        oldSlug: slug,
        newSlug,
        oldTitle: source.project.title,
        newTitle,
        updateTitle: true,
        newCompositionId,
      });
      await validateStagedProject(rootDir, stagingDir, newSlug, slug);
      ensureSafeProjectTargetAvailable(rootDir, newSlug, projectsDir);
      renameSync(stagingDir, targetDir);
      stagingPrepared = false;
      newProjectCreated = true;
      if (sourceProject.publicDir !== null) {
        const publicProjectsDir = ensureSafeDirectoryChain(
          rootDir,
          ['public', 'projects'],
          true,
        );
        const candidatePublicDir = path.join(publicProjectsDir, newSlug);
        if (lstatIfExists(candidatePublicDir) !== null) {
          fail('PROJECT_ASSET_PATH_CONFLICT', `A public asset folder already exists for slug "${newSlug}".`, 409);
        }
        copyDirectorySafe(sourceProject.publicDir, candidatePublicDir);
        newPublicDir = candidatePublicDir;
        publicCopied = true;
      }
      try {
        await synchronizeProjectRegistry(rootDir);
      } catch {
        throw new ProjectManagementError(
          'REGISTRY_SYNC_FAILED',
          'Project registry synchronization failed.',
          500,
        );
      }
      const project = await getMutationProjectSummary(rootDir, newSlug, env);
      return operationSuccess({
        project,
        registrySynced: true,
      });
    } catch (error) {
      try {
        if (newProjectCreated && lstatIfExists(targetDir) !== null) {
          removeVerifiedProjectDirectory(targetDir);
        }
      } catch {
        // Preserve the original failure; continue best-effort cleanup.
      }
      try {
        if (
          publicCopied &&
          newPublicDir !== null &&
          lstatIfExists(newPublicDir) !== null
        ) {
          removeVerifiedProjectDirectory(newPublicDir);
        }
      } catch {
        // Preserve the original failure; continue best-effort cleanup.
      }
      try {
        await synchronizeProjectRegistry(rootDir);
      } catch {
        // Best-effort rollback.
      }
      throw error;
    } finally {
      if (stagingPrepared) {
        cleanupStagingDirectory(stagingDir);
      }
    }
  } catch (error) {
    if (error instanceof ProjectManagementError) {
      return operationFailure(error.code, error.message, error.status);
    }
    return operationFailure(
      'PROJECT_OPERATION_FAILED',
      sanitizeStudioText(
        error instanceof Error ? error.message : '',
        'Project duplicate failed safely.',
        collectSecretValues(env),
      ),
      500,
    );
  }
};

export const deleteStudioProject = async (
  rootDir: string,
  env: NodeJS.ProcessEnv,
  slug: string,
  input: unknown,
): Promise<StudioProjectOperationResult<StudioProjectDeleteResponse>> => {
  try {
    if (!isValidStudioSlug(slug)) {
      fail('INVALID_SLUG', 'The project slug is not valid.', 400);
    }
    if (!isPlainRecord(input) || input.confirmSlug !== slug) {
      fail(
        'PROJECT_DELETE_CONFIRMATION_REQUIRED',
        `Deletion requires explicit confirmation by typing the slug "${slug}".`,
        400,
      );
    }
    if (Object.keys(input).some((key) => key !== 'confirmSlug')) {
      fail('INVALID_PROJECT_INPUT', 'Delete request contains an unexpected field.', 400);
    }
    const source = readProjectDirectory(rootDir, slug);
    const backup = makeBackup(
      rootDir,
      'delete',
      slug,
      source.projectDir,
      source.publicDir,
    );
    let projectRemoved = false;
    let publicRemoved = false;
    try {
      removeVerifiedProjectDirectory(source.projectDir);
      projectRemoved = true;
      if (source.publicDir !== null) {
        removeVerifiedProjectDirectory(source.publicDir);
        publicRemoved = true;
      }
      try {
        await synchronizeProjectRegistry(rootDir);
      } catch {
        throw new ProjectManagementError(
          'REGISTRY_SYNC_FAILED',
          'Project registry synchronization failed.',
          500,
        );
      }
      const deleted: StudioProjectDeleteResponse = {
        deletedSlug: slug,
        registrySynced: true,
        backupPath: backup.relativePath,
      };
      return operationSuccess(deleted);
    } catch (error) {
      try {
        if (projectRemoved && lstatIfExists(source.projectDir) === null) {
          copyDirectorySafe(
            path.join(backup.backupDir, 'project'),
            source.projectDir,
          );
        }
      } catch {
        // Backup remains available for manual recovery.
      }
      try {
        if (
          publicRemoved &&
          source.publicDir !== null &&
          lstatIfExists(source.publicDir) === null
        ) {
          copyDirectorySafe(
            path.join(backup.backupDir, 'public'),
            source.publicDir,
          );
        }
      } catch {
        // Backup remains available for manual recovery.
      }
      try {
        await synchronizeProjectRegistry(rootDir);
      } catch {
        // Backup remains available for manual recovery.
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof ProjectManagementError) {
      return operationFailure(error.code, error.message, error.status);
    }
    return operationFailure(
      'PROJECT_OPERATION_FAILED',
      sanitizeStudioText(
        error instanceof Error ? error.message : '',
        'Project delete failed safely.',
        collectSecretValues(env),
      ),
      500,
    );
  }
};
