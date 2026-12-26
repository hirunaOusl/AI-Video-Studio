import {randomBytes} from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import type {CanonicalProjectManifest} from '../../../src/lib/project-manifest';
import type {ResolvedScenePlan, ScriptPlan} from '../../../src/lib/resolve-plan';
import {validateProjectDirectory} from '../validate-project';
import {
  computeProjectDraftIntegrity,
  PROJECT_DRAFT_SCHEMA_VERSION,
  serializeCanonicalDraftJson,
  validateProjectDraftSlug,
  type ProjectDraft,
  type ProjectDraftMetadata,
} from './project-draft';

export const DRAFT_ROOT_RELATIVE_PATH = 'out/drafts';
export const DRAFT_FILE_NAMES = [
  'draft.json',
  'project.json',
  'script.json',
] as const;
export const DRAFT_RESERVATION_FILE_NAME = '.draft-reservation';

export type DraftFileName = (typeof DRAFT_FILE_NAMES)[number];

export type DraftSaveResult =
  | {
      readonly valid: true;
      readonly slug: string;
      readonly draftId: string;
      readonly relativeDirectory: string;
      readonly files: readonly DraftFileName[];
    }
  | {
      readonly valid: false;
      readonly slug: string;
      readonly relativeDirectory: string;
      readonly errors: readonly string[];
    };

export type DraftInspectionValidation = {
  readonly totalDurationInFrames: number;
  readonly durationSeconds: number;
  readonly sceneCount: number;
};

export type DraftInspectionResult =
  | {
      readonly valid: true;
      readonly slug: string;
      readonly draftId: string;
      readonly relativeDirectory: string;
      readonly draft: ProjectDraft;
      readonly resolvedPlan: ResolvedScenePlan;
      readonly validation: DraftInspectionValidation;
    }
  | {
      readonly valid: false;
      readonly slug: string;
      readonly relativeDirectory: string;
      readonly errors: readonly string[];
    };

type DraftManifest = {
  readonly schemaVersion: number;
  readonly slug: string;
  readonly draftId: string;
  readonly files: {
    readonly 'project.json': string;
    readonly 'script.json': string;
  };
  readonly validation: {
    readonly valid: boolean;
    readonly sceneCount: number;
    readonly totalDurationInFrames: number;
    readonly durationSeconds: number;
  };
};

type VerifiedDirectory = {
  readonly path: string;
  readonly realPath: string;
  readonly dev: number;
  readonly ino: number;
};

type RootDirectories = {
  readonly resolvedRoot: string;
  readonly realRoot: string;
  readonly rootDev: number;
  readonly rootIno: number;
};

type FileIdentity = {
  readonly dev: number;
  readonly ino: number;
};

type InspectedDraftDirectory = {
  readonly directory: VerifiedDirectory;
  readonly fileIdentities: Record<DraftFileName, FileIdentity>;
};

type CleanupOutcome = {
  readonly complete: boolean;
  readonly errors: readonly string[];
};

class SafeDraftDiagnosticError extends Error {}

const METADATA_KEYS = [
  'schemaVersion',
  'slug',
  'title',
  'template',
  'style',
  'compositionId',
  'fps',
  'width',
  'height',
  'aspectRatio',
  'durationInFrames',
  'durationSeconds',
  'sceneCount',
] as const;

const DRAFT_FILES_KEYS = ['projectJson', 'scriptJson', 'draftJson'] as const;
const DRAFT_HASHES_KEYS = ['projectJson', 'scriptJson'] as const;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

const compareStrings = (a: string, b: string): number => {
  return a < b ? -1 : a > b ? 1 : 0;
};

const samePath = (left: string, right: string): boolean => {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
};

const hasSameIdentity = (
  expected: {readonly dev: number; readonly ino: number},
  stats: {readonly dev: number; readonly ino: number},
): boolean => {
  return expected.dev === stats.dev && expected.ino === stats.ino;
};

const toErrorDetail = (error: unknown): string => {
  return error instanceof Error ? error.message : String(error);
};

const formatSafeValidationFailure = (
  prefix: string,
  errorCount: number,
): string => {
  const noun = errorCount === 1 ? 'error' : 'errors';
  return `${prefix} with ${errorCount} validation ${noun}.`;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

const getOwn = (value: Record<string, unknown>, key: string): unknown => {
  return Object.hasOwn(value, key) ? value[key] : undefined;
};

const hasExactKeys = (
  value: Record<string, unknown>,
  expectedKeys: readonly string[],
): boolean => {
  const actualKeys = Object.keys(value).sort(compareStrings);
  const expected = [...expectedKeys].sort(compareStrings);
  return (
    actualKeys.length === expected.length &&
    actualKeys.every((key, index) => key === expected[index])
  );
};

const isContainedPath = (
  parentDir: string,
  candidatePath: string,
  allowEqual = false,
): boolean => {
  const parent = path.resolve(parentDir);
  const candidate = path.resolve(candidatePath);
  const caseInsensitive = process.platform === 'win32';
  const normalizedParent = caseInsensitive ? parent.toLowerCase() : parent;
  const normalizedCandidate = caseInsensitive
    ? candidate.toLowerCase()
    : candidate;
  const relative = path.relative(normalizedParent, normalizedCandidate);
  if (relative === '') {
    return allowEqual;
  }
  return (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const pathExistsNoFollow = (targetPath: string): boolean => {
  try {
    lstatSync(targetPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
};

const verifyDirectoryIdentity = (
  directory: VerifiedDirectory,
  label: string,
  expectedParent?: VerifiedDirectory,
): void => {
  let stats: Stats;
  try {
    stats = lstatSync(directory.path);
  } catch (error) {
    throw new Error(`${label} could not be verified: ${toErrorDetail(error)}`);
  }
  if (stats.isSymbolicLink()) {
    throw new Error(`${label} must not be a symbolic link.`);
  }
  if (!stats.isDirectory()) {
    throw new Error(`${label} must be a directory.`);
  }
  if (!hasSameIdentity(directory, stats)) {
    throw new Error(`${label} identity changed.`);
  }

  let currentRealPath: string;
  try {
    currentRealPath = realpathSync(directory.path);
  } catch (error) {
    throw new Error(`${label} could not be resolved: ${toErrorDetail(error)}`);
  }
  if (!samePath(currentRealPath, directory.realPath)) {
    throw new Error(`${label} real path changed.`);
  }
  if (expectedParent) {
    if (
      !isContainedPath(expectedParent.realPath, currentRealPath) ||
      !samePath(path.dirname(currentRealPath), expectedParent.realPath)
    ) {
      throw new Error(`${label} resolves outside its parent directory.`);
    }
  }
};

const openRegularFileNoFollow = (
  filePath: string,
  label: string,
  expectedIdentity?: FileIdentity,
): {readonly fileDescriptor: number; readonly stats: Stats} => {
  let pathStats: Stats;
  try {
    pathStats = lstatSync(filePath);
  } catch (error) {
    throw new Error(`${label} could not be inspected: ${toErrorDetail(error)}`);
  }
  if (pathStats.isSymbolicLink()) {
    throw new Error(`${label} must not be a symbolic link.`);
  }
  if (!pathStats.isFile()) {
    throw new Error(`${label} must be a regular file.`);
  }
  if (expectedIdentity && !hasSameIdentity(expectedIdentity, pathStats)) {
    throw new Error(`${label} identity changed.`);
  }

  const noFollowFlag =
    typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  let fileDescriptor: number;
  try {
    fileDescriptor = openSync(filePath, constants.O_RDONLY | noFollowFlag);
  } catch (error) {
    throw new Error(`${label} could not be opened safely: ${toErrorDetail(error)}`);
  }

  try {
    const openedStats = fstatSync(fileDescriptor);
    if (!openedStats.isFile()) {
      throw new Error(`${label} must be a regular file.`);
    }
    if (
      !hasSameIdentity(
        {dev: pathStats.dev, ino: pathStats.ino},
        openedStats,
      )
    ) {
      throw new Error(`${label} changed while opening.`);
    }
    return {fileDescriptor, stats: openedStats};
  } catch (error) {
    try {
      closeSync(fileDescriptor);
    } catch {
      // Preserve the original open/verify failure.
    }
    throw error;
  }
};

const readOwnedMarker = (
  markerPath: string,
  expectedIdentity?: FileIdentity,
): {readonly content: string; readonly identity: FileIdentity} => {
  const opened = openRegularFileNoFollow(
    markerPath,
    'Draft reservation marker',
    expectedIdentity,
  );
  try {
    if (opened.stats.size > 256) {
      throw new Error('Draft reservation marker has an unexpected size.');
    }
    const content = readFileSync(opened.fileDescriptor, 'utf8');
    return {
      content,
      identity: {dev: opened.stats.dev, ino: opened.stats.ino},
    };
  } finally {
    try {
      closeSync(opened.fileDescriptor);
    } catch {
      // The read result or original error remains primary.
    }
  }
};

const readProjectSchema = (rootDir: string): Record<string, unknown> => {
  const schemaPath = path.join(rootDir, 'contracts', 'project.schema.json');
  let content: string;
  try {
    content = readFileSync(schemaPath, 'utf8');
  } catch (error) {
    throw new Error(
      `Failed to read project schema contracts/project.schema.json: ${toErrorDetail(error)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    throw new Error(
      'Failed to parse project schema contracts/project.schema.json.',
    );
  }
  if (!isPlainObject(parsed)) {
    throw new Error(
      'Project schema contracts/project.schema.json must be a JSON object.',
    );
  }
  return parsed;
};

const resolveRootDirectories = (rootDir: string): RootDirectories => {
  const resolvedRoot = path.resolve(rootDir);
  let realRoot: string;
  try {
    realRoot = realpathSync(resolvedRoot);
  } catch (error) {
    throw new Error(
      `Project root "${resolvedRoot}" could not be resolved: ${toErrorDetail(error)}`,
    );
  }

  let stats: Stats;
  try {
    stats = statSync(realRoot);
  } catch (error) {
    throw new Error(
      `Project root "${resolvedRoot}" could not be inspected: ${toErrorDetail(error)}`,
    );
  }
  if (!stats.isDirectory()) {
    throw new Error(`Project root "${resolvedRoot}" must be a directory.`);
  }
  return {
    resolvedRoot,
    realRoot,
    rootDev: stats.dev,
    rootIno: stats.ino,
  };
};

const requireChildDirectory = (
  parent: VerifiedDirectory,
  childName: string,
  label: string,
  missingMessage?: string,
): VerifiedDirectory => {
  const childPath = path.join(parent.path, childName);
  let stats: Stats;
  try {
    stats = lstatSync(childPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(missingMessage ?? `${label} does not exist.`);
    }
    throw new Error(`Could not inspect ${label}: ${toErrorDetail(error)}`);
  }

  if (stats.isSymbolicLink()) {
    throw new Error(`${label} must not be a symbolic link.`);
  }
  if (!stats.isDirectory()) {
    throw new Error(`${label} must be a directory.`);
  }

  let realPath: string;
  try {
    realPath = realpathSync(childPath);
  } catch (error) {
    throw new Error(`Could not resolve ${label}: ${toErrorDetail(error)}`);
  }
  if (
    !isContainedPath(parent.realPath, realPath) ||
    !samePath(path.dirname(realPath), parent.realPath)
  ) {
    throw new Error(`${label} resolves outside its parent directory.`);
  }
  return {
    path: childPath,
    realPath,
    dev: stats.dev,
    ino: stats.ino,
  };
};

const ensureChildDirectory = (
  parent: VerifiedDirectory,
  childName: string,
  label: string,
): VerifiedDirectory => {
  const childPath = path.join(parent.path, childName);
  if (!pathExistsNoFollow(childPath)) {
    try {
      mkdirSync(childPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw new Error(`Could not create ${label}: ${toErrorDetail(error)}`);
      }
    }
  }
  return requireChildDirectory(parent, childName, label);
};

const buildDraftMetadata = (
  project: CanonicalProjectManifest,
  script: ScriptPlan,
  totalDurationInFrames: number,
  durationSeconds: number,
): ProjectDraftMetadata => {
  return {
    schemaVersion: PROJECT_DRAFT_SCHEMA_VERSION,
    slug: project.slug,
    title: project.title,
    template: project.template,
    style: project.style,
    compositionId: project.compositionId,
    fps: project.fps,
    width: project.width,
    height: project.height,
    aspectRatio: project.aspectRatio,
    durationInFrames: totalDurationInFrames,
    durationSeconds,
    sceneCount: script.scenes.length,
  };
};

const parseDraftManifest = (
  value: unknown,
  errors: string[],
): DraftManifest | null => {
  const prefix = 'draft.json';
  if (!isPlainObject(value)) {
    errors.push(`${prefix}: must be a JSON object.`);
    return null;
  }

  const errorCount = errors.length;
  if (
    !hasExactKeys(value, [
      'schemaVersion',
      'slug',
      'draftId',
      'files',
      'validation',
    ])
  ) {
    errors.push(
      `${prefix}: must contain exactly schemaVersion, slug, draftId, files, and validation.`,
    );
  }

  const schemaVersion = getOwn(value, 'schemaVersion');
  if (schemaVersion !== PROJECT_DRAFT_SCHEMA_VERSION) {
    errors.push(
      `${prefix}: schemaVersion must be ${PROJECT_DRAFT_SCHEMA_VERSION}.`,
    );
  }

  const slug = getOwn(value, 'slug');
  if (typeof slug !== 'string' || slug.length === 0) {
    errors.push(`${prefix}: slug must be a non-empty string.`);
  }

  const draftId = getOwn(value, 'draftId');
  if (typeof draftId !== 'string' || !SHA256_HEX_PATTERN.test(draftId)) {
    errors.push(
      `${prefix}: draftId must be a lowercase SHA-256 hex string.`,
    );
  }

  const filesValue = getOwn(value, 'files');
  let projectHash: unknown;
  let scriptHash: unknown;
  if (!isPlainObject(filesValue)) {
    errors.push(`${prefix}: files must be a JSON object.`);
  } else {
    if (!hasExactKeys(filesValue, ['project.json', 'script.json'])) {
      errors.push(
        `${prefix}: files must contain exactly "project.json" and "script.json".`,
      );
    }
    projectHash = getOwn(filesValue, 'project.json');
    scriptHash = getOwn(filesValue, 'script.json');
    if (
      typeof projectHash !== 'string' ||
      !SHA256_HEX_PATTERN.test(projectHash)
    ) {
      errors.push(
        `${prefix}: files["project.json"] must be a lowercase SHA-256 hex string.`,
      );
    }
    if (
      typeof scriptHash !== 'string' ||
      !SHA256_HEX_PATTERN.test(scriptHash)
    ) {
      errors.push(
        `${prefix}: files["script.json"] must be a lowercase SHA-256 hex string.`,
      );
    }
  }

  const validationValue = getOwn(value, 'validation');
  let validValue: unknown;
  let sceneCount: unknown;
  let totalDurationInFrames: unknown;
  let durationSeconds: unknown;
  if (!isPlainObject(validationValue)) {
    errors.push(`${prefix}: validation must be a JSON object.`);
  } else {
    if (
      !hasExactKeys(validationValue, [
        'valid',
        'sceneCount',
        'totalDurationInFrames',
        'durationSeconds',
      ])
    ) {
      errors.push(
        `${prefix}: validation must contain exactly valid, sceneCount, totalDurationInFrames, and durationSeconds.`,
      );
    }
    validValue = getOwn(validationValue, 'valid');
    sceneCount = getOwn(validationValue, 'sceneCount');
    totalDurationInFrames = getOwn(validationValue, 'totalDurationInFrames');
    durationSeconds = getOwn(validationValue, 'durationSeconds');
    if (typeof validValue !== 'boolean') {
      errors.push(`${prefix}: validation.valid must be a boolean.`);
    }
    if (
      typeof sceneCount !== 'number' ||
      !Number.isInteger(sceneCount) ||
      sceneCount < 0
    ) {
      errors.push(
        `${prefix}: validation.sceneCount must be a non-negative integer.`,
      );
    }
    if (
      typeof totalDurationInFrames !== 'number' ||
      !Number.isInteger(totalDurationInFrames) ||
      totalDurationInFrames <= 0
    ) {
      errors.push(
        `${prefix}: validation.totalDurationInFrames must be a positive integer.`,
      );
    }
    if (
      typeof durationSeconds !== 'number' ||
      !Number.isFinite(durationSeconds) ||
      durationSeconds < 0
    ) {
      errors.push(
        `${prefix}: validation.durationSeconds must be a non-negative finite number.`,
      );
    }
  }

  if (errors.length > errorCount) {
    return null;
  }

  return {
    schemaVersion: schemaVersion as number,
    slug: slug as string,
    draftId: draftId as string,
    files: {
      'project.json': projectHash as string,
      'script.json': scriptHash as string,
    },
    validation: {
      valid: validValue as boolean,
      sceneCount: sceneCount as number,
      totalDurationInFrames: totalDurationInFrames as number,
      durationSeconds: durationSeconds as number,
    },
  };
};

const verifyDraftInput = (
  draft: ProjectDraft,
  slug: string,
): {ok: true; manifest: DraftManifest} | {ok: false; errors: string[]} => {
  const errors: string[] = [];
  if (
    draft === null ||
    typeof draft !== 'object' ||
    Array.isArray(draft)
  ) {
    return {ok: false, errors: ['Project draft must be an object.']};
  }

  const rawDraft = draft as unknown as Record<string, unknown>;
  const metadata = getOwn(rawDraft, 'metadata');
  const metadataRecord = isPlainObject(metadata) ? metadata : null;
  if (!metadataRecord) {
    errors.push('Project draft metadata must be an object.');
  } else {
    if (!hasExactKeys(metadataRecord, METADATA_KEYS)) {
      errors.push(
        'Project draft metadata must contain only the documented metadata fields.',
      );
    }
    if (metadataRecord.schemaVersion !== PROJECT_DRAFT_SCHEMA_VERSION) {
      errors.push(
        `Project draft metadata schemaVersion must be ${PROJECT_DRAFT_SCHEMA_VERSION}.`,
      );
    }
    if (metadataRecord.slug !== slug) {
      errors.push('Project draft metadata slug must match the validated slug.');
    }
  }

  const files = getOwn(rawDraft, 'files');
  const filesRecord = isPlainObject(files) ? files : null;
  let projectJson: unknown;
  let scriptJson: unknown;
  let draftJson: unknown;
  if (!filesRecord) {
    errors.push('Project draft files must be an object.');
  } else {
    if (!hasExactKeys(filesRecord, DRAFT_FILES_KEYS)) {
      errors.push(
        'Project draft files must contain exactly projectJson, scriptJson, and draftJson.',
      );
    }
    projectJson = getOwn(filesRecord, 'projectJson');
    scriptJson = getOwn(filesRecord, 'scriptJson');
    draftJson = getOwn(filesRecord, 'draftJson');
    if (
      typeof projectJson !== 'string' ||
      typeof scriptJson !== 'string' ||
      typeof draftJson !== 'string'
    ) {
      errors.push(
        'Project draft files projectJson, scriptJson, and draftJson must be strings.',
      );
    }
  }

  const hashes = getOwn(rawDraft, 'hashes');
  const hashesRecord = isPlainObject(hashes) ? hashes : null;
  let storedProjectHash: unknown;
  let storedScriptHash: unknown;
  if (!hashesRecord) {
    errors.push('Project draft hashes must be an object.');
  } else {
    if (!hasExactKeys(hashesRecord, DRAFT_HASHES_KEYS)) {
      errors.push(
        'Project draft hashes must contain exactly projectJson and scriptJson.',
      );
    }
    storedProjectHash = getOwn(hashesRecord, 'projectJson');
    storedScriptHash = getOwn(hashesRecord, 'scriptJson');
    if (
      typeof storedProjectHash !== 'string' ||
      typeof storedScriptHash !== 'string'
    ) {
      errors.push(
        'Project draft hashes projectJson and scriptJson must be strings.',
      );
    }
  }

  const draftId = getOwn(rawDraft, 'draftId');
  if (typeof draftId !== 'string') {
    errors.push('Project draft draftId must be a string.');
  }

  if (
    typeof projectJson !== 'string' ||
    typeof scriptJson !== 'string' ||
    typeof draftJson !== 'string'
  ) {
    return {ok: false, errors};
  }

  const projectValue = getOwn(rawDraft, 'project');
  const scriptValue = getOwn(rawDraft, 'script');
  let canonicalProject: string | null = null;
  let canonicalScript: string | null = null;
  try {
    canonicalProject = serializeCanonicalDraftJson(projectValue);
  } catch {
    errors.push('Project draft project data is not JSON-compatible.');
  }
  try {
    canonicalScript = serializeCanonicalDraftJson(scriptValue);
  } catch {
    errors.push('Project draft script data is not JSON-compatible.');
  }
  if (canonicalProject !== null && canonicalProject !== projectJson) {
    errors.push('Project draft project data must match files.projectJson.');
  }
  if (canonicalScript !== null && canonicalScript !== scriptJson) {
    errors.push('Project draft script data must match files.scriptJson.');
  }

  let parsedDraftJson: unknown;
  let draftJsonParsed = false;
  try {
    parsedDraftJson = JSON.parse(draftJson) as unknown;
    draftJsonParsed = true;
  } catch {
    errors.push('draft.json: invalid JSON.');
  }

  let manifest: DraftManifest | null = null;
  if (draftJsonParsed) {
    try {
      if (serializeCanonicalDraftJson(parsedDraftJson) !== draftJson) {
        errors.push('draft.json must use canonical JSON formatting.');
      }
    } catch {
      errors.push('draft.json could not be canonicalized.');
    }
    manifest = parseDraftManifest(parsedDraftJson, errors);
  }

  if (manifest) {
    if (manifest.slug !== slug) {
      errors.push('draft.json slug must match the requested draft slug.');
    }

    const integrity = computeProjectDraftIntegrity(
      slug,
      projectJson,
      scriptJson,
    );
    if (manifest.files['project.json'] !== integrity.hashes.projectJson) {
      errors.push(
        'draft.json files["project.json"] hash does not match project.json.',
      );
    }
    if (manifest.files['script.json'] !== integrity.hashes.scriptJson) {
      errors.push(
        'draft.json files["script.json"] hash does not match script.json.',
      );
    }
    if (manifest.draftId !== integrity.draftId) {
      errors.push(
        'draft.json draftId does not match the stored files and slug.',
      );
    }
    if (storedProjectHash !== integrity.hashes.projectJson) {
      errors.push('Project draft projectJson hash is inconsistent.');
    }
    if (storedScriptHash !== integrity.hashes.scriptJson) {
      errors.push('Project draft scriptJson hash is inconsistent.');
    }
    if (draftId !== integrity.draftId) {
      errors.push('Project draft draftId is inconsistent.');
    }

    if (manifest.validation.valid !== true) {
      errors.push('draft.json validation.valid must be true.');
    }
    if (metadataRecord) {
      if (manifest.validation.sceneCount !== metadataRecord.sceneCount) {
        errors.push(
          'draft.json validation.sceneCount does not match draft metadata.',
        );
      }
      if (
        manifest.validation.totalDurationInFrames !==
        metadataRecord.durationInFrames
      ) {
        errors.push(
          'draft.json validation.totalDurationInFrames does not match draft metadata.',
        );
      }
      if (
        manifest.validation.durationSeconds !==
        metadataRecord.durationSeconds
      ) {
        errors.push(
          'draft.json validation.durationSeconds does not match draft metadata.',
        );
      }
    }
  }

  if (errors.length > 0 || manifest === null) {
    const resultErrors =
      errors.length > 0
        ? errors
        : ['Project draft could not be validated before saving.'];
    return {ok: false, errors: resultErrors};
  }
  return {ok: true, manifest};
};

const writeFileAtomically = (
  directory: VerifiedDirectory,
  fileName: DraftFileName,
  content: string,
  token: string,
  verifyDirectory: () => void,
  createdFiles: Map<DraftFileName, FileIdentity>,
): void => {
  const destination = path.join(directory.path, fileName);
  const tempPath = path.join(directory.path, `.tmp-${fileName}.${token}`);
  let tempCreated = false;
  let fileDescriptor: number | undefined;

  try {
    verifyDirectory();
    try {
      fileDescriptor = openSync(tempPath, 'wx');
      tempCreated = true;
      writeFileSync(fileDescriptor, content, 'utf8');
      fsyncSync(fileDescriptor);
      closeSync(fileDescriptor);
      fileDescriptor = undefined;
    } catch {
      throw new SafeDraftDiagnosticError(
        `Could not write draft file "${fileName}" safely.`,
      );
    }

    verifyDirectory();
    try {
      if (pathExistsNoFollow(destination)) {
        throw new SafeDraftDiagnosticError(
          `Refusing to overwrite existing draft file "${fileName}".`,
        );
      }
      renameSync(tempPath, destination);
    } catch (error) {
      if (error instanceof SafeDraftDiagnosticError) {
        throw error;
      }
      throw new SafeDraftDiagnosticError(
        `Could not finalize draft file "${fileName}" safely.`,
      );
    }
    tempCreated = false;
    verifyDirectory();

    let stats: Stats;
    try {
      stats = lstatSync(destination);
    } catch {
      throw new SafeDraftDiagnosticError(
        `Could not verify draft file "${fileName}" safely.`,
      );
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new SafeDraftDiagnosticError(
        `Draft file "${fileName}" is not a regular file after writing.`,
      );
    }
    createdFiles.set(fileName, {dev: stats.dev, ino: stats.ino});
  } catch (error) {
    if (fileDescriptor !== undefined) {
      try {
        closeSync(fileDescriptor);
      } catch {
        // Ignore close failures while preserving the original error.
      }
    }
    if (tempCreated) {
      try {
        unlinkSync(tempPath);
      } catch {
        // Cleanup is best-effort and only targets this operation's temp file.
      }
    }
    if (error instanceof SafeDraftDiagnosticError) {
      throw error;
    }
    throw new SafeDraftDiagnosticError(
      `Could not write draft file "${fileName}" safely.`,
    );
  }
};

/**
 * Draft storage concurrency and recovery protocol:
 * - out/drafts/<slug> is reserved with a single non-recursive mkdirSync. mkdir
 *   is an exclusive, atomic creation operation on both Windows and POSIX: it
 *   succeeds for at most one concurrent saver and fails if a file, directory,
 *   symlink, or broken symlink already exists at that path. Existing entries
 *   are therefore never replaced.
 * - After reservation, the directory identity (dev/ino), realpath, and parent
 *   chain are captured and re-checked before filesystem operations. The creator
 *   then creates .draft-reservation exclusively (wx) with a random token,
 *   captures the marker identity, and populates project.json and script.json
 *   via same-directory temp files and rename.
 * - draft.json is written last, then the reservation marker is removed. Removing
 *   the marker is the final commit step: inspection rejects the marker and any
 *   temp/extra entry, so an interrupted or partial save can never pass.
 * - On handled failure, cleanup verifies the directory chain, marker identity,
 *   marker token, and each owned file's identity before deleting only file
 *   names this operation created. The marker is retained until every owned file
 *   has been removed and the directory contains only that marker. Unknown
 *   entries are never removed and rmdirSync is always non-recursive. If
 *   ownership or identity cannot be established safely, cleanup stops, leaves
 *   the incomplete directory untouched, and returns a cleanup error.
 * - Crash windows:
 *   * Between mkdirSync reservation and marker creation, an empty
 *     out/drafts/<slug> directory can remain without a marker. Inspection
 *     rejects it as missing required files, duplicate saves refuse to overwrite
 *     it, and it is never deleted automatically.
 *   * A crash after marker/files are written can leave a marker and/or .tmp-*
 *     files; again inspection rejects the directory as incomplete.
 *   Stale directories are never deleted automatically because a live save may
 *   still own them; remove them manually only after confirming no save is
 *   running.
 * - This protocol deliberately does not claim atomic directory publication.
 *   Node's filesystem APIs are path-based and do not provide portable
 *   directory-relative unlink/rename primitives (openat-style operations), so
 *   lstat/realpath/dev-ino re-checks cannot make checks and mutations atomic.
 *   These checks fail closed for detected replacements, but they are not a
 *   complete defense against a hostile process with concurrent write access to
 *   the same parent directories. A malicious or concurrently mutating process
 *   can still swap a path after a final check and before open/rename/unlink.
 */
export const saveDraft = (
  rootDir: string,
  draft: ProjectDraft,
): DraftSaveResult => {
  const rawDraft =
    draft !== null && typeof draft === 'object' && !Array.isArray(draft)
      ? (draft as unknown as Record<string, unknown>)
      : null;
  const rawMetadata =
    rawDraft !== null && isPlainObject(rawDraft.metadata)
      ? rawDraft.metadata
      : null;
  const rawSlug =
    rawMetadata !== null ? getOwn(rawMetadata, 'slug') : undefined;
  const slug = typeof rawSlug === 'string' ? rawSlug : '';
  const relativeDirectory =
    slug.length > 0
      ? `${DRAFT_ROOT_RELATIVE_PATH}/${slug}`
      : DRAFT_ROOT_RELATIVE_PATH;

  const invalid = (errors: readonly string[]): DraftSaveResult => ({
    valid: false,
    slug,
    relativeDirectory,
    errors,
  });

  if (rawDraft === null || rawMetadata === null) {
    return invalid(['Project draft and metadata are required.']);
  }

  let rootDirectories: RootDirectories;
  let projectSchema: Record<string, unknown>;
  let validatedSlug: string;
  try {
    rootDirectories = resolveRootDirectories(rootDir);
    projectSchema = readProjectSchema(rootDirectories.resolvedRoot);
  } catch (error) {
    return invalid([toErrorDetail(error)]);
  }
  try {
    validatedSlug = validateProjectDraftSlug(rawSlug, projectSchema);
  } catch {
    return invalid(['Invalid project draft slug.']);
  }

  const verification = verifyDraftInput(draft, validatedSlug);
  if (!verification.ok) {
    return invalid(verification.errors);
  }
  const {manifest} = verification;
  const {resolvedRoot, realRoot, rootDev, rootIno} = rootDirectories;
  const relativeDirectoryForSlug = `${DRAFT_ROOT_RELATIVE_PATH}/${validatedSlug}`;
  const rootDirectory: VerifiedDirectory = {
    path: resolvedRoot,
    realPath: realRoot,
    dev: rootDev,
    ino: rootIno,
  };

  let outDirectory: VerifiedDirectory;
  let draftsDirectory: VerifiedDirectory;
  try {
    outDirectory = ensureChildDirectory(
      rootDirectory,
      'out',
      'out directory',
    );
    draftsDirectory = ensureChildDirectory(
      outDirectory,
      'drafts',
      'out/drafts directory',
    );
  } catch (error) {
    return {
      valid: false,
      slug: validatedSlug,
      relativeDirectory: relativeDirectoryForSlug,
      errors: [toErrorDetail(error)],
    };
  }

  const finalDirectory = path.join(draftsDirectory.path, validatedSlug);
  try {
    mkdirSync(finalDirectory);
  } catch (error) {
    let exists = false;
    try {
      exists = pathExistsNoFollow(finalDirectory);
    } catch {
      exists = false;
    }
    if (exists || (error as NodeJS.ErrnoException).code === 'EEXIST') {
      return {
        valid: false,
        slug: validatedSlug,
        relativeDirectory: relativeDirectoryForSlug,
        errors: [
          `Draft "${validatedSlug}" already exists at ${relativeDirectoryForSlug}; refusing to overwrite.`,
        ],
      };
    }
    return {
      valid: false,
      slug: validatedSlug,
      relativeDirectory: relativeDirectoryForSlug,
      errors: [
        `Could not reserve draft directory ${relativeDirectoryForSlug}: ${toErrorDetail(error)}`,
      ],
    };
  }

  let reservedDirectory: VerifiedDirectory;
  try {
    const reservedStats = lstatSync(finalDirectory);
    if (reservedStats.isSymbolicLink()) {
      throw new Error('Reserved draft directory must not be a symbolic link.');
    }
    if (!reservedStats.isDirectory()) {
      throw new Error('Reserved draft directory must be a directory.');
    }
    const reservedRealPath = realpathSync(finalDirectory);
    if (
      !isContainedPath(draftsDirectory.realPath, reservedRealPath) ||
      !samePath(path.dirname(reservedRealPath), draftsDirectory.realPath)
    ) {
      throw new Error('Reserved draft directory resolves outside out/drafts.');
    }
    reservedDirectory = {
      path: finalDirectory,
      realPath: reservedRealPath,
      dev: reservedStats.dev,
      ino: reservedStats.ino,
    };
  } catch (error) {
    return {
      valid: false,
      slug: validatedSlug,
      relativeDirectory: relativeDirectoryForSlug,
      errors: [
        `Could not verify reserved draft directory ${relativeDirectoryForSlug}: ${toErrorDetail(error)}`,
      ],
    };
  }

  const verifyReservationChain = (): void => {
    verifyDirectoryIdentity(outDirectory, 'out directory', rootDirectory);
    verifyDirectoryIdentity(
      draftsDirectory,
      'out/drafts directory',
      outDirectory,
    );
    verifyDirectoryIdentity(
      reservedDirectory,
      'Reserved draft directory',
      draftsDirectory,
    );
  };
  try {
    verifyReservationChain();
  } catch (error) {
    return {
      valid: false,
      slug: validatedSlug,
      relativeDirectory: relativeDirectoryForSlug,
      errors: [
        `Could not verify reservation directory chain ${relativeDirectoryForSlug}: ${toErrorDetail(error)}`,
      ],
    };
  }

  const token = randomBytes(16).toString('hex');
  const markerPath = path.join(
    reservedDirectory.path,
    DRAFT_RESERVATION_FILE_NAME,
  );
  let markerIdentity: FileIdentity;
  try {
    verifyReservationChain();
    const markerDescriptor = openSync(markerPath, 'wx');
    try {
      writeFileSync(markerDescriptor, token, 'utf8');
      fsyncSync(markerDescriptor);
    } finally {
      closeSync(markerDescriptor);
    }
    const marker = readOwnedMarker(markerPath);
    if (marker.content !== token) {
      throw new Error('Draft reservation marker content mismatch.');
    }
    markerIdentity = marker.identity;
    verifyReservationChain();
  } catch (error) {
    const errors = [
      `Could not create draft reservation marker: ${toErrorDetail(error)}`,
    ];
    try {
      verifyReservationChain();
      const entries = readdirSync(reservedDirectory.path);
      if (entries.length === 0) {
        rmdirSync(reservedDirectory.path);
      } else {
        errors.push(
          'Cleanup skipped: reservation directory is not empty; leaving incomplete reservation intact.',
        );
      }
    } catch (cleanupError) {
      errors.push(
        `Cleanup skipped: ${toErrorDetail(cleanupError)}; leaving incomplete reservation intact.`,
      );
    }
    return {
      valid: false,
      slug: validatedSlug,
      relativeDirectory: relativeDirectoryForSlug,
      errors,
    };
  }

  const createdFiles = new Map<DraftFileName, FileIdentity>();
  const verifyReservedFileIdentity = (
    fileName: DraftFileName,
    identity: FileIdentity,
  ): void => {
    const opened = openRegularFileNoFollow(
      path.join(reservedDirectory.path, fileName),
      `Draft file "${fileName}"`,
      identity,
    );
    closeSync(opened.fileDescriptor);
  };

  const cleanupReservation = (): CleanupOutcome => {
    try {
      verifyReservationChain();
      const marker = readOwnedMarker(markerPath, markerIdentity);
      if (
        marker.content !== token ||
        !hasSameIdentity(markerIdentity, marker.identity)
      ) {
        throw new Error('Draft reservation ownership marker changed.');
      }
    } catch (error) {
      return {
        complete: false,
        errors: [`Cleanup skipped: ${toErrorDetail(error)}`],
      };
    }

    for (const fileName of [...createdFiles.keys()].sort(compareStrings)) {
      const identity = createdFiles.get(fileName);
      if (!identity) {
        continue;
      }
      try {
        verifyReservationChain();
        verifyReservedFileIdentity(fileName, identity);
        verifyReservationChain();
        unlinkSync(path.join(reservedDirectory.path, fileName));
      } catch (error) {
        return {
          complete: false,
          errors: [
            `Cleanup stopped before removing "${fileName}": ${toErrorDetail(error)}`,
          ],
        };
      }
    }

    try {
      verifyReservationChain();
      const marker = readOwnedMarker(markerPath, markerIdentity);
      if (
        marker.content !== token ||
        !hasSameIdentity(markerIdentity, marker.identity)
      ) {
        throw new Error('Draft reservation ownership marker changed.');
      }
      const entries = readdirSync(reservedDirectory.path).sort(
        compareStrings,
      );
      if (
        entries.length !== 1 ||
        entries[0] !== DRAFT_RESERVATION_FILE_NAME
      ) {
        throw new Error(
          'Draft reservation directory contains unexpected or missing entries.',
        );
      }
      // The marker is removed only after all owned files are gone and no
      // unknown entries remain. Verification-to-unlink TOCTOU is documented
      // above as a residual limitation of path-based Node filesystem APIs.
      unlinkSync(markerPath);
      rmdirSync(reservedDirectory.path);
      return {complete: true, errors: []};
    } catch (error) {
      return {
        complete: false,
        errors: [
          `Cleanup could not finalize reservation: ${toErrorDetail(error)}`,
        ],
      };
    }
  };

  try {
    writeFileAtomically(
      reservedDirectory,
      'project.json',
      draft.files.projectJson,
      token,
      verifyReservationChain,
      createdFiles,
    );
    writeFileAtomically(
      reservedDirectory,
      'script.json',
      draft.files.scriptJson,
      token,
      verifyReservationChain,
      createdFiles,
    );

    const projectIdentity = createdFiles.get('project.json');
    const scriptIdentity = createdFiles.get('script.json');
    if (!projectIdentity || !scriptIdentity) {
      throw new Error(
        'Draft reservation is missing expected files before validation.',
      );
    }
    verifyReservationChain();
    verifyReservedFileIdentity('project.json', projectIdentity);
    verifyReservedFileIdentity('script.json', scriptIdentity);

    const validation = validateProjectDirectory({
      rootDir: resolvedRoot,
      projectDir: reservedDirectory.path,
      folderSlug: validatedSlug,
      localSceneComponentIds: [],
    });
    verifyReservationChain();
    verifyReservedFileIdentity('project.json', projectIdentity);
    verifyReservedFileIdentity('script.json', scriptIdentity);
    if (!validation.valid) {
      throw new Error(
        formatSafeValidationFailure(
          'Draft validation failed',
          validation.errors.length,
        ),
      );
    }
    if (validation.planKind !== 'script') {
      throw new Error(
        'Draft validation did not produce a canonical script project.',
      );
    }
    if (validation.project.script !== 'script.json') {
      throw new Error('project.json must reference "script.json".');
    }
    if (
      serializeCanonicalDraftJson(validation.project) !==
      draft.files.projectJson
    ) {
      throw new Error(
        'project.json does not match the validated project manifest.',
      );
    }
    if (
      serializeCanonicalDraftJson(validation.script) !== draft.files.scriptJson
    ) {
      throw new Error('script.json does not match the validated script.');
    }

    const expectedMetadata = buildDraftMetadata(
      validation.project,
      validation.script,
      validation.totalDurationInFrames,
      validation.durationSeconds,
    );
    let metadataMatches = false;
    try {
      metadataMatches =
        serializeCanonicalDraftJson(expectedMetadata) ===
        serializeCanonicalDraftJson(draft.metadata);
    } catch {
      throw new Error('Project draft metadata is not JSON-compatible.');
    }
    if (!metadataMatches) {
      throw new Error(
        'Project draft metadata does not match the validated project and script.',
      );
    }
    if (
      manifest.validation.valid !== true ||
      manifest.validation.sceneCount !== validation.script.scenes.length ||
      manifest.validation.totalDurationInFrames !==
        validation.totalDurationInFrames ||
      manifest.validation.durationSeconds !== validation.durationSeconds
    ) {
      throw new Error(
        'draft.json validation summary does not match the validated project and script.',
      );
    }

    writeFileAtomically(
      reservedDirectory,
      'draft.json',
      draft.files.draftJson,
      token,
      verifyReservationChain,
      createdFiles,
    );

    verifyReservationChain();
    for (const fileName of DRAFT_FILE_NAMES) {
      const identity = createdFiles.get(fileName);
      if (!identity) {
        throw new Error(
          `Draft file "${fileName}" was not written by this reservation.`,
        );
      }
      verifyReservedFileIdentity(fileName, identity);
    }
    const marker = readOwnedMarker(markerPath, markerIdentity);
    if (
      marker.content !== token ||
      !hasSameIdentity(markerIdentity, marker.identity)
    ) {
      throw new Error(
        'Draft reservation ownership changed before finalization.',
      );
    }
    const finalEntries = readdirSync(reservedDirectory.path).sort(
      compareStrings,
    );
    const expectedEntries = [
      DRAFT_RESERVATION_FILE_NAME,
      ...DRAFT_FILE_NAMES,
    ].sort(compareStrings);
    if (
      finalEntries.length !== expectedEntries.length ||
      finalEntries.some((entry, index) => entry !== expectedEntries[index])
    ) {
      throw new Error(
        'Draft directory contains unexpected entries before finalization.',
      );
    }

    // Removing the reservation marker commits the draft as valid.
    unlinkSync(markerPath);
  } catch (error) {
    const cleanup = cleanupReservation();
    const errors = [toErrorDetail(error)];
    if (!cleanup.complete) {
      errors.push(...cleanup.errors);
      errors.push(
        'Incomplete reservation was left in place and will be rejected by inspection until resolved manually.',
      );
    }
    return {
      valid: false,
      slug: validatedSlug,
      relativeDirectory: relativeDirectoryForSlug,
      errors,
    };
  }

  return {
    valid: true,
    slug: validatedSlug,
    draftId: manifest.draftId,
    relativeDirectory: relativeDirectoryForSlug,
    files: DRAFT_FILE_NAMES,
  };
};

const inspectDraftDirectoryEntries = (
  draftsDirectory: VerifiedDirectory,
  slug: string,
  errors: string[],
): InspectedDraftDirectory | null => {
  const relativeDirectoryForSlug = `${DRAFT_ROOT_RELATIVE_PATH}/${slug}`;
  const draftDirectory = path.join(draftsDirectory.path, slug);
  let stats: Stats;
  try {
    stats = lstatSync(draftDirectory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      errors.push(
        `Draft "${slug}" does not exist at ${relativeDirectoryForSlug}.`,
      );
      return null;
    }
    errors.push(
      `Could not inspect draft directory ${relativeDirectoryForSlug}: ${toErrorDetail(error)}`,
    );
    return null;
  }

  if (stats.isSymbolicLink()) {
    errors.push(
      `Draft directory ${relativeDirectoryForSlug} must not be a symbolic link.`,
    );
    return null;
  }
  if (!stats.isDirectory()) {
    errors.push(
      `Draft path ${relativeDirectoryForSlug} must be a directory.`,
    );
    return null;
  }

  let realDraftDirectory: string;
  try {
    realDraftDirectory = realpathSync(draftDirectory);
  } catch (error) {
    errors.push(
      `Could not resolve draft directory ${relativeDirectoryForSlug}: ${toErrorDetail(error)}`,
    );
    return null;
  }
  if (
    !isContainedPath(draftsDirectory.realPath, realDraftDirectory) ||
    !samePath(path.dirname(realDraftDirectory), draftsDirectory.realPath)
  ) {
    errors.push(
      `Draft directory ${relativeDirectoryForSlug} resolves outside the drafts directory.`,
    );
    return null;
  }

  let entries;
  try {
    entries = readdirSync(draftDirectory, {withFileTypes: true});
  } catch (error) {
    errors.push(
      `Could not read draft directory ${relativeDirectoryForSlug}: ${toErrorDetail(error)}`,
    );
    return null;
  }
  entries.sort((a, b) => compareStrings(a.name, b.name));

  const entryNames = new Set(entries.map((entry) => entry.name));
  const allowedNames: ReadonlySet<string> = new Set(DRAFT_FILE_NAMES);
  for (const entry of entries) {
    if (entry.name === DRAFT_RESERVATION_FILE_NAME) {
      errors.push(
        `Draft "${slug}" is incomplete: reservation marker "${DRAFT_RESERVATION_FILE_NAME}" is present. A save may have been interrupted; confirm no save is running before removing it manually.`,
      );
      continue;
    }
    if (!allowedNames.has(entry.name)) {
      if (entry.isSymbolicLink()) {
        errors.push('Unexpected symbolic link in draft directory.');
      } else if (entry.isDirectory()) {
        errors.push('Unexpected directory in draft directory.');
      } else {
        errors.push('Unexpected file in draft directory.');
      }
    }
  }

  const fileIdentities: Partial<
    Record<DraftFileName, FileIdentity>
  > = {};
  for (const fileName of DRAFT_FILE_NAMES) {
    if (!entryNames.has(fileName)) {
      errors.push(`Missing required draft file "${fileName}".`);
      continue;
    }
    const filePath = path.join(draftDirectory, fileName);
    let fileStats: Stats;
    try {
      fileStats = lstatSync(filePath);
    } catch (error) {
      errors.push(
        `Could not inspect draft file "${fileName}": ${toErrorDetail(error)}`,
      );
      continue;
    }
    if (fileStats.isSymbolicLink()) {
      errors.push(`Draft file "${fileName}" must not be a symbolic link.`);
      continue;
    }
    if (!fileStats.isFile()) {
      errors.push(`Draft file "${fileName}" must be a regular file.`);
      continue;
    }
    let realFilePath: string;
    try {
      realFilePath = realpathSync(filePath);
    } catch (error) {
      errors.push(
        `Could not resolve draft file "${fileName}": ${toErrorDetail(error)}`,
      );
      continue;
    }
    const realParent = path.dirname(realFilePath);
    const sameParent = samePath(realParent, realDraftDirectory);
    if (
      !isContainedPath(realDraftDirectory, realFilePath) ||
      !sameParent
    ) {
      errors.push(
        `Draft file "${fileName}" resolves outside the draft directory.`,
      );
      continue;
    }
    fileIdentities[fileName] = {
      dev: fileStats.dev,
      ino: fileStats.ino,
    };
  }

  if (errors.length > 0) {
    return null;
  }
  return {
    directory: {
      path: draftDirectory,
      realPath: realDraftDirectory,
      dev: stats.dev,
      ino: stats.ino,
    },
    fileIdentities: fileIdentities as Record<DraftFileName, FileIdentity>,
  };
};

const readVerifiedDraftFiles = (
  draftDirectory: VerifiedDirectory,
  fileIdentities: Record<DraftFileName, FileIdentity>,
  verifyDirectoryChain: () => void,
  errors: string[],
): Record<DraftFileName, string> | null => {
  const contents = {} as Record<DraftFileName, string>;
  for (const fileName of DRAFT_FILE_NAMES) {
    try {
      verifyDirectoryChain();
      const opened = openRegularFileNoFollow(
        path.join(draftDirectory.path, fileName),
        `Draft file "${fileName}"`,
        fileIdentities[fileName],
      );
      try {
        contents[fileName] = readFileSync(opened.fileDescriptor, 'utf8');
      } finally {
        closeSync(opened.fileDescriptor);
      }
    } catch (error) {
      errors.push(
        `Could not read draft file "${fileName}": ${toErrorDetail(error)}`,
      );
    }
  }
  if (errors.length > 0) {
    return null;
  }
  return contents;
};

/**
 * Read-only draft inspection. Verifies the exact file allowlist, symlink/path
 * containment, canonical JSON bytes, SHA-256 hashes, draftId, manifest summary,
 * and full project/script validation through existing validators. It never
 * creates directories or modifies draft/project/registry state.
 */
export const inspectDraft = (
  rootDir: string,
  slug: string,
): DraftInspectionResult => {
  const relativeDirectory =
    typeof slug === 'string' && slug.length > 0
      ? `${DRAFT_ROOT_RELATIVE_PATH}/${slug}`
      : DRAFT_ROOT_RELATIVE_PATH;
  const invalid = (errors: readonly string[]): DraftInspectionResult => ({
    valid: false,
    slug,
    relativeDirectory,
    errors,
  });

  let rootDirectories: RootDirectories;
  let projectSchema: Record<string, unknown>;
  let validatedSlug: string;
  try {
    rootDirectories = resolveRootDirectories(rootDir);
    projectSchema = readProjectSchema(rootDirectories.resolvedRoot);
  } catch (error) {
    return invalid([toErrorDetail(error)]);
  }
  try {
    validatedSlug = validateProjectDraftSlug(slug, projectSchema);
  } catch {
    return invalid(['Invalid project draft slug.']);
  }
  const {resolvedRoot, realRoot, rootDev, rootIno} = rootDirectories;
  const relativeDirectoryForSlug = `${DRAFT_ROOT_RELATIVE_PATH}/${validatedSlug}`;
  const invalidForSlug = (
    errors: readonly string[],
  ): DraftInspectionResult => ({
    valid: false,
    slug: validatedSlug,
    relativeDirectory: relativeDirectoryForSlug,
    errors,
  });

  const rootDirectory: VerifiedDirectory = {
    path: resolvedRoot,
    realPath: realRoot,
    dev: rootDev,
    ino: rootIno,
  };
  let outDirectory: VerifiedDirectory;
  let draftsDirectory: VerifiedDirectory;
  const missingDraftMessage = `Draft "${validatedSlug}" does not exist at ${relativeDirectoryForSlug}.`;
  try {
    outDirectory = requireChildDirectory(
      rootDirectory,
      'out',
      'out directory',
      missingDraftMessage,
    );
    draftsDirectory = requireChildDirectory(
      outDirectory,
      'drafts',
      'out/drafts directory',
      missingDraftMessage,
    );
  } catch (error) {
    return invalidForSlug([toErrorDetail(error)]);
  }

  const errors: string[] = [];
  const inspectedDirectory = inspectDraftDirectoryEntries(
    draftsDirectory,
    validatedSlug,
    errors,
  );
  if (!inspectedDirectory) {
    return invalidForSlug(errors);
  }
  const draftDirectory = inspectedDirectory.directory;
  const verifyInspectionChain = (): void => {
    verifyDirectoryIdentity(outDirectory, 'out directory', rootDirectory);
    verifyDirectoryIdentity(
      draftsDirectory,
      'out/drafts directory',
      outDirectory,
    );
    verifyDirectoryIdentity(
      draftDirectory,
      `Draft directory ${relativeDirectoryForSlug}`,
      draftsDirectory,
    );
  };
  const verifyInspectionFiles = (): void => {
    for (const fileName of DRAFT_FILE_NAMES) {
      const opened = openRegularFileNoFollow(
        path.join(draftDirectory.path, fileName),
        `Draft file "${fileName}"`,
        inspectedDirectory.fileIdentities[fileName],
      );
      closeSync(opened.fileDescriptor);
    }
  };
  try {
    verifyInspectionChain();
  } catch (error) {
    return invalidForSlug([
      `Draft inspection safety check failed: ${toErrorDetail(error)}`,
    ]);
  }

  const rawFiles = readVerifiedDraftFiles(
    draftDirectory,
    inspectedDirectory.fileIdentities,
    verifyInspectionChain,
    errors,
  );
  if (!rawFiles) {
    return invalidForSlug(errors);
  }

  const parsedFiles: Partial<Record<DraftFileName, unknown>> = {};
  for (const fileName of DRAFT_FILE_NAMES) {
    try {
      parsedFiles[fileName] = JSON.parse(rawFiles[fileName]) as unknown;
    } catch {
      errors.push(`${fileName}: invalid JSON.`);
    }
  }
  if (errors.length > 0) {
    return invalidForSlug(errors);
  }

  for (const fileName of DRAFT_FILE_NAMES) {
    if (!isPlainObject(parsedFiles[fileName])) {
      errors.push(`${fileName}: must be a JSON object.`);
    }
  }
  if (errors.length > 0) {
    return invalidForSlug(errors);
  }

  for (const fileName of DRAFT_FILE_NAMES) {
    try {
      if (
        serializeCanonicalDraftJson(parsedFiles[fileName]) !==
        rawFiles[fileName]
      ) {
        errors.push(`${fileName}: must use canonical JSON formatting.`);
      }
    } catch {
      errors.push(`${fileName}: could not be canonicalized.`);
    }
  }
  if (errors.length > 0) {
    return invalidForSlug(errors);
  }

  const manifest = parseDraftManifest(parsedFiles['draft.json'], errors);
  if (!manifest) {
    return invalidForSlug(errors);
  }

  if (manifest.slug !== validatedSlug) {
    errors.push('draft.json slug must match the requested draft slug.');
  }
  const integrity = computeProjectDraftIntegrity(
    validatedSlug,
    rawFiles['project.json'],
    rawFiles['script.json'],
  );
  if (manifest.files['project.json'] !== integrity.hashes.projectJson) {
    errors.push(
      'Hash mismatch: draft.json files["project.json"] does not match project.json.',
    );
  }
  if (manifest.files['script.json'] !== integrity.hashes.scriptJson) {
    errors.push(
      'Hash mismatch: draft.json files["script.json"] does not match script.json.',
    );
  }
  if (manifest.draftId !== integrity.draftId) {
    errors.push(
      'Draft ID mismatch: draft.json draftId does not match the slug, project hash, and script hash.',
    );
  }
  if (manifest.validation.valid !== true) {
    errors.push('draft.json validation.valid must be true.');
  }
  if (errors.length > 0) {
    return invalidForSlug(errors);
  }

  try {
    verifyInspectionChain();
    verifyInspectionFiles();
  } catch (error) {
    return invalidForSlug([
      `Draft inspection safety check failed: ${toErrorDetail(error)}`,
    ]);
  }

  const validation = validateProjectDirectory({
    rootDir: resolvedRoot,
    projectDir: draftDirectory.path,
    folderSlug: validatedSlug,
    localSceneComponentIds: [],
  });
  try {
    verifyInspectionChain();
    verifyInspectionFiles();
  } catch (error) {
    return invalidForSlug([
      `Draft inspection safety check failed: ${toErrorDetail(error)}`,
    ]);
  }
  if (!validation.valid) {
    return invalidForSlug([
      formatSafeValidationFailure(
        'Draft project validation failed',
        validation.errors.length,
      ),
    ]);
  }
  if (validation.planKind !== 'script') {
    return invalidForSlug([
      'Draft project validation must produce a canonical script project.',
    ]);
  }
  if (validation.project.script !== 'script.json') {
    return invalidForSlug([
      'project.json must reference "script.json".',
    ]);
  }
  if (
    serializeCanonicalDraftJson(validation.project) !==
    rawFiles['project.json']
  ) {
    return invalidForSlug([
      'project.json does not match the validated project manifest.',
    ]);
  }
  if (
    serializeCanonicalDraftJson(validation.script) !==
    rawFiles['script.json']
  ) {
    return invalidForSlug([
      'script.json does not match the validated script.',
    ]);
  }

  const validationErrors: string[] = [];
  if (
    manifest.validation.sceneCount !== validation.script.scenes.length
  ) {
    validationErrors.push(
      'draft.json validation.sceneCount does not match the validated script.',
    );
  }
  if (
    manifest.validation.totalDurationInFrames !==
    validation.totalDurationInFrames
  ) {
    validationErrors.push(
      'draft.json validation.totalDurationInFrames does not match the validated project.',
    );
  }
  if (
    manifest.validation.durationSeconds !== validation.durationSeconds
  ) {
    validationErrors.push(
      'draft.json validation.durationSeconds does not match the validated project.',
    );
  }
  if (validationErrors.length > 0) {
    return invalidForSlug(validationErrors);
  }

  const draft: ProjectDraft = {
    metadata: buildDraftMetadata(
      validation.project,
      validation.script,
      validation.totalDurationInFrames,
      validation.durationSeconds,
    ),
    project: validation.project,
    script: validation.script,
    files: {
      projectJson: rawFiles['project.json'],
      scriptJson: rawFiles['script.json'],
      draftJson: rawFiles['draft.json'],
    },
    hashes: {
      projectJson: integrity.hashes.projectJson,
      scriptJson: integrity.hashes.scriptJson,
    },
    draftId: integrity.draftId,
  };

  return {
    valid: true,
    slug: validatedSlug,
    draftId: integrity.draftId,
    relativeDirectory: relativeDirectoryForSlug,
    draft,
    resolvedPlan: validation.resolvedPlan,
    validation: {
      totalDurationInFrames: validation.totalDurationInFrames,
      durationSeconds: validation.durationSeconds,
      sceneCount: validation.script.scenes.length,
    },
  };
};
