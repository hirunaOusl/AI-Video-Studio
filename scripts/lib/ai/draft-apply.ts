import {createHash, randomBytes} from 'node:crypto';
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
import {inspectDraft, type DraftInspectionResult} from './draft-storage';
import {
  readDraftApproval,
  removeDraftApproval,
  type VerifiedDraftApproval,
} from './draft-approval';
import {
  serializeCanonicalDraftJson,
  validateProjectDraftSlug,
} from './project-draft';
import {validateProjectDirectory} from '../validate-project';
import {
  discoverProjects,
  type ProjectDiscoveryResult,
  type ValidDiscoveredProject,
} from '../project-discovery';
import {
  GENERATED_PROJECTS_RELATIVE_PATH,
  generateProjectsRegistrySource,
} from '../project-registry-generator';
import {
  GeneratedRegistryWriteError,
  readGeneratedRegistrySnapshot,
  writeGeneratedRegistryAtomically,
  type GeneratedRegistrySnapshot,
} from '../../sync-projects';

export const DRAFT_APPLY_ROOT_RELATIVE_PATH = 'out/draft-apply';
export const DRAFT_APPLY_LOCK_RELATIVE_PATH = 'out/draft-apply.lock';
export const DRAFT_APPLY_JOURNAL_SCHEMA_VERSION = 1;
export const DRAFT_APPLY_STAGING_PREFIX = '.apply-';

type VerifiedDirectory = {
  readonly path: string;
  readonly realPath: string;
  readonly dev: number;
  readonly ino: number;
};

type FileIdentity = {
  readonly dev: number;
  readonly ino: number;
};

type ApplyPhase =
  | 'PREFLIGHT_VERIFIED'
  | 'STAGING'
  | 'STAGED'
  | 'TARGET_RESERVING'
  | 'TARGET_RESERVED'
  | 'TARGET_PUBLISHING'
  | 'TARGET_PUBLISHED'
  | 'REGISTRY_COMMITTING'
  | 'REGISTRY_COMMITTED'
  | 'CLEANING'
  | 'ROLLING_BACK'
  | 'ROLLBACK_COMPLETE'
  | 'ROLLBACK_FAILED';

type JournalData = {
  readonly schemaVersion: number;
  readonly token: string;
  readonly slug: string;
  readonly draftId: string;
  readonly hashes: {
    readonly projectJson: string;
    readonly scriptJson: string;
  };
  readonly phase: ApplyPhase;
  readonly stagingDirectory: string;
  readonly targetDirectory: string;
  readonly previousRegistryHash: string;
  readonly nextRegistryHash: string;
  readonly registryBackupFile: string;
  readonly approvalHash: string;
};

type ApplyState = {
  readonly root: VerifiedDirectory;
  readonly projectsDirectory: VerifiedDirectory;
  readonly targetPath: string;
  readonly registryPath: string;
  readonly inspection: Extract<DraftInspectionResult, {valid: true}>;
  readonly approval: VerifiedDraftApproval;
  readonly discovery: ProjectDiscoveryResult;
  readonly previousRegistry: GeneratedRegistrySnapshot;
  readonly nextRegistrySource: string;
  readonly nextRegistryHash: string;
};

export type ApplyCheckResult =
  | {
      readonly valid: true;
      readonly ready: true;
      readonly slug: string;
      readonly draftId: string;
      readonly targetRelativePath: string;
      readonly registryRelativePath: string;
    }
  | {
      readonly valid: false;
      readonly slug: string;
      readonly draftId: string | null;
      readonly errors: string[];
    };

export type ApplyDraftResult =
  | {
      readonly valid: true;
      readonly applied: true;
      readonly slug: string;
      readonly draftId: string;
      readonly targetRelativePath: string;
      readonly registryRelativePath: string;
      readonly approvalConsumed: true;
    }
  | {
      readonly valid: false;
      readonly slug: string;
      readonly draftId: string | null;
      readonly applied: boolean;
      readonly errors: string[];
      readonly recoveryRequired: boolean;
    };

export type ApplyDraftTestHooks = {
  readonly beforeRegistryCommit?: () => void;
  readonly afterRegistryCommit?: () => void;
  readonly afterRegistryRename?: () => void;
  readonly beforeApprovalConsume?: () => void;
};

type PreflightResult =
  | {readonly ok: true; readonly state: ApplyState}
  | {
      readonly ok: false;
      readonly slug: string;
      readonly draftId: string | null;
      readonly errors: string[];
      readonly recoveryRequired: boolean;
    };

const SAFE_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const RAW_OS_ERROR_PREFIX_PATTERN = /\b(E[A-Z0-9_]{2,63}):/;

const containsSensitiveErrorContent = (message: string): boolean => {
  return (
    /(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]/.test(message) ||
    /\\\\[^\s'"]+/.test(message) ||
    /(?:^|[\s'"(`])\/[^\s'")`]+/.test(message) ||
    /\.(?:[A-Za-z0-9_-]+\.)?[0-9a-f]{32}\.tmp\b/i.test(message) ||
    /\.apply-[A-Za-z0-9-]+-[0-9a-f]{16,}\b/i.test(message) ||
    /\.tmp-[^\s'"`]+\.[0-9a-f]{16,}\b/i.test(message) ||
    /\b[0-9a-f]{32}\b/i.test(message)
  );
};

const getSafeErrorCode = (error: unknown): string | null => {
  if (error === null || typeof error !== 'object') {
    return null;
  }
  const code = (error as {readonly code?: unknown}).code;
  return typeof code === 'string' && SAFE_ERROR_CODE_PATTERN.test(code)
    ? code
    : null;
};

const sanitizeErrorMessage = (
  message: string,
  fallback: string,
): string => {
  const trimmed = message.trim();
  if (trimmed.length === 0) {
    return `${fallback}.`;
  }
  const rawErrorCode = RAW_OS_ERROR_PREFIX_PATTERN.exec(trimmed);
  if (rawErrorCode !== null) {
    return `${fallback} (${rawErrorCode[1]}).`;
  }
  if (!containsSensitiveErrorContent(trimmed)) {
    return message;
  }
  return `${fallback}.`;
};

const describeSafeError = (error: unknown, fallback: string): string => {
  const code = getSafeErrorCode(error);
  if (code !== null) {
    return `${fallback} (${code}).`;
  }
  if (error instanceof Error) {
    return sanitizeErrorMessage(error.message, fallback);
  }
  return `${fallback}.`;
};

const sha256Hex = (content: string): string => {
  return createHash('sha256').update(content, 'utf8').digest('hex');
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
  const parent = path.resolve(parentDir);
  const candidate = path.resolve(candidatePath);
  const caseInsensitive = process.platform === 'win32';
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

const resolveRootDirectory = (rootDir: string): VerifiedDirectory => {
  const resolvedRoot = path.resolve(rootDir);
  let realPath: string;
  try {
    realPath = realpathSync(resolvedRoot);
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Project root could not be resolved'),
    );
  }
  let stats: Stats;
  try {
    stats = statSync(realPath);
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Project root could not be inspected'),
    );
  }
  if (!stats.isDirectory()) {
    throw new Error('Project root must be a directory.');
  }
  return {path: resolvedRoot, realPath, dev: stats.dev, ino: stats.ino};
};

const readProjectSchema = (rootDir: string): Record<string, unknown> => {
  const schemaPath = path.join(rootDir, 'contracts', 'project.schema.json');
  let content: string;
  try {
    content = readFileSync(schemaPath, 'utf8');
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Project schema could not be read safely'),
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

const validateSlug = (
  rootDir: string,
  slug: unknown,
): string => {
  const schema = readProjectSchema(rootDir);
  try {
    return validateProjectDraftSlug(slug, schema);
  } catch {
    throw new Error('Invalid project draft slug.');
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
  } catch {
    throw new Error(`${label} could not be verified.`);
  }
  if (stats.isSymbolicLink()) {
    throw new Error(`${label} must not be a symbolic link.`);
  }
  if (!stats.isDirectory()) {
    throw new Error(`${label} must be a directory.`);
  }
  if (stats.dev !== directory.dev || stats.ino !== directory.ino) {
    throw new Error(`${label} identity changed.`);
  }
  let currentReal: string;
  try {
    currentReal = realpathSync(directory.path);
  } catch (error) {
    throw new Error(
      describeSafeError(error, `${label} could not be verified safely`),
    );
  }
  if (!samePath(currentReal, directory.realPath)) {
    throw new Error(`${label} real path changed.`);
  }
  if (
    expectedParent &&
    (!isContainedPath(expectedParent.realPath, currentReal) ||
      !samePath(path.dirname(currentReal), expectedParent.realPath))
  ) {
    throw new Error(`${label} resolves outside its parent directory.`);
  }
};

const requireChildDirectory = (
  parent: VerifiedDirectory,
  childName: string,
  label: string,
): VerifiedDirectory => {
  const childPath = path.join(parent.path, childName);
  let stats: Stats;
  try {
    stats = lstatSync(childPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`${label} does not exist.`);
    }
    throw new Error(`Could not inspect ${label}.`);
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
    throw new Error(
      describeSafeError(error, `Could not resolve ${label}`),
    );
  }
  if (
    !isContainedPath(parent.realPath, realPath) ||
    !samePath(path.dirname(realPath), parent.realPath)
  ) {
    throw new Error(`${label} resolves outside its parent directory.`);
  }
  return {path: childPath, realPath, dev: stats.dev, ino: stats.ino};
};

const ensureChildDirectory = (
  parent: VerifiedDirectory,
  childName: string,
  label: string,
): {readonly directory: VerifiedDirectory; readonly created: boolean} => {
  const childPath = path.join(parent.path, childName);
  let created = false;
  try {
    lstatSync(childPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`Could not inspect ${label}.`);
    }
    try {
      mkdirSync(childPath);
      created = true;
    } catch (mkdirError) {
      if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw new Error(`Could not create ${label}.`);
      }
    }
  }
  return {
    directory: requireChildDirectory(parent, childName, label),
    created,
  };
};

const pathStatsNoFollow = (targetPath: string): Stats | null => {
  try {
    return lstatSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw new Error('Could not inspect path safely.');
  }
};

const cleanupOwnedFile = (
  filePath: string,
  identity: FileIdentity,
): boolean => {
  try {
    const stats = lstatSync(filePath);
    if (
      stats.isSymbolicLink() ||
      !stats.isFile() ||
      stats.dev !== identity.dev ||
      stats.ino !== identity.ino
    ) {
      return false;
    }
    unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
};

const readRegularFileNoFollow = (
  filePath: string,
  label: string,
  expectedIdentity?: FileIdentity,
): {readonly content: string; readonly identity: FileIdentity} => {
  let stats: Stats;
  try {
    stats = lstatSync(filePath);
  } catch {
    throw new Error(`${label} could not be inspected.`);
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`${label} must be a regular file.`);
  }
  if (
    expectedIdentity &&
    (stats.dev !== expectedIdentity.dev || stats.ino !== expectedIdentity.ino)
  ) {
    throw new Error(`${label} identity changed.`);
  }
  const noFollowFlag =
    typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  let descriptor: number;
  try {
    descriptor = openSync(filePath, constants.O_RDONLY | noFollowFlag);
  } catch {
    throw new Error(`${label} could not be opened safely.`);
  }
  try {
    let openedStats: Stats;
    try {
      openedStats = fstatSync(descriptor);
    } catch (error) {
      throw new Error(
        describeSafeError(error, `${label} could not be verified safely`),
      );
    }
    if (
      !openedStats.isFile() ||
      openedStats.dev !== stats.dev ||
      openedStats.ino !== stats.ino
    ) {
      throw new Error(`${label} changed while opening.`);
    }
    let content: string;
    try {
      content = readFileSync(descriptor, 'utf8');
    } catch (error) {
      throw new Error(
        describeSafeError(error, `${label} could not be read safely`),
      );
    }
    return {
      content,
      identity: {dev: openedStats.dev, ino: openedStats.ino},
    };
  } finally {
    try {
      closeSync(descriptor);
    } catch {
      // Preserve the read result or original error.
    }
  }
};

const writeExclusiveFile = (
  filePath: string,
  content: string,
  label: string,
): FileIdentity => {
  let descriptor: number | undefined;
  let identity: FileIdentity | null = null;
  try {
    descriptor = openSync(filePath, 'wx');
    const openedStats = fstatSync(descriptor);
    identity = {dev: openedStats.dev, ino: openedStats.ino};
    writeFileSync(descriptor, content, 'utf8');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    const finalStats = lstatSync(filePath);
    if (
      finalStats.isSymbolicLink() ||
      !finalStats.isFile() ||
      finalStats.dev !== identity.dev ||
      finalStats.ino !== identity.ino
    ) {
      throw new Error(`${label} verification failed after write.`);
    }
    return identity;
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the original failure.
      }
    }
    if (identity) {
      cleanupOwnedFile(filePath, identity);
    }
    throw new Error(
      describeSafeError(error, `${label} could not be created safely`),
    );
  }
};

const writeOwnedFileAtomically = (
  directory: VerifiedDirectory,
  fileName: string,
  content: string,
  token: string,
  createdFiles: Map<string, FileIdentity>,
  verifyDirectoryChain: () => void,
): void => {
  const destination = path.join(directory.path, fileName);
  const temporaryPath = path.join(
    directory.path,
    `.tmp-${fileName}.${token}`,
  );
  let descriptor: number | undefined;
  let tempIdentity: FileIdentity | null = null;
  try {
    verifyDirectoryChain();
    descriptor = openSync(temporaryPath, 'wx');
    const tempStats = fstatSync(descriptor);
    tempIdentity = {dev: tempStats.dev, ino: tempStats.ino};
    writeFileSync(descriptor, content, 'utf8');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;

    verifyDirectoryChain();
    if (pathStatsNoFollow(destination)) {
      throw new Error(`Refusing to overwrite existing file "${fileName}".`);
    }
    renameSync(temporaryPath, destination);
    tempIdentity = null;
    verifyDirectoryChain();
    const finalStats = lstatSync(destination);
    if (finalStats.isSymbolicLink() || !finalStats.isFile()) {
      throw new Error(`File "${fileName}" is not a regular file.`);
    }
    createdFiles.set(fileName, {
      dev: finalStats.dev,
      ino: finalStats.ino,
    });
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the original failure.
      }
    }
    if (tempIdentity) {
      cleanupOwnedFile(temporaryPath, tempIdentity);
    }
    throw new Error(
      describeSafeError(error, `Could not write file "${fileName}" safely`),
    );
  }
};

const directoryEntries = (directory: string): string[] => {
  try {
    return readdirSync(directory).sort();
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Directory entries could not be read safely'),
    );
  }
};

const cleanupOwnedDirectory = (
  directoryPath: string,
  directoryIdentity: FileIdentity,
  files: ReadonlyMap<string, FileIdentity>,
  parent: VerifiedDirectory,
  expectedContents?: ReadonlyMap<string, string>,
): string[] => {
  try {
    let currentRealPath: string;
    try {
      currentRealPath = realpathSync(directoryPath);
    } catch (error) {
      return [
        describeSafeError(
          error,
          'Transaction directory could not be verified safely',
        ),
      ];
    }
    verifyDirectoryIdentity(
      {
        path: directoryPath,
        realPath: currentRealPath,
        dev: directoryIdentity.dev,
        ino: directoryIdentity.ino,
      },
      'Transaction directory',
      parent,
    );
  } catch (error) {
    return [
      describeSafeError(
        error,
        'Transaction directory could not be verified safely',
      ),
    ];
  }
  let entries: string[];
  try {
    entries = directoryEntries(directoryPath);
  } catch {
    return ['Transaction directory could not be read.'];
  }
  const expected = [...files.keys()].sort();
  if (
    entries.length !== expected.length ||
    entries.some((entry, index) => entry !== expected[index])
  ) {
    return ['Transaction directory contains unexpected or missing entries.'];
  }
  for (const name of expected) {
    const identity = files.get(name);
    if (!identity) {
      return [`Transaction file "${name}" identity is missing.`];
    }
    try {
      const stats = lstatSync(path.join(directoryPath, name));
      if (
        stats.isSymbolicLink() ||
        !stats.isFile() ||
        stats.dev !== identity.dev ||
        stats.ino !== identity.ino
      ) {
        return [`Transaction file "${name}" identity changed.`];
      }
      if (expectedContents) {
        const expectedContent = expectedContents.get(name);
        if (expectedContent === undefined) {
          return [`Transaction file "${name}" content is not expected.`];
        }
        const file = readRegularFileNoFollow(
          path.join(directoryPath, name),
          `Transaction file "${name}"`,
          identity,
        );
        if (file.content !== expectedContent) {
          return [`Transaction file "${name}" content changed.`];
        }
      }
    } catch {
      return [`Transaction file "${name}" could not be verified.`];
    }
  }
  for (const name of expected) {
    try {
      unlinkSync(path.join(directoryPath, name));
    } catch {
      return [`Transaction file "${name}" could not be removed safely.`];
    }
  }
  try {
    rmdirSync(directoryPath);
  } catch {
    return ['Transaction directory could not be removed safely.'];
  }
  return [];
};

const registrySnapshotsMatchContent = (
  left: GeneratedRegistrySnapshot,
  right: GeneratedRegistrySnapshot,
): boolean => {
  if (left.exists !== right.exists) {
    return false;
  }
  if (!left.exists) {
    return true;
  }
  return (
    left.content === right.content &&
    left.hash === right.hash &&
    left.parentDev === right.parentDev &&
    left.parentIno === right.parentIno &&
    left.parentRealPath !== null &&
    right.parentRealPath !== null &&
    samePath(left.parentRealPath, right.parentRealPath)
  );
};

const registrySnapshotsMatch = (
  left: GeneratedRegistrySnapshot,
  right: GeneratedRegistrySnapshot,
): boolean => {
  if (left.exists !== right.exists) {
    return false;
  }
  if (!left.exists) {
    return true;
  }
  return (
    left.content === right.content &&
    left.hash === right.hash &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.parentDev === right.parentDev &&
    left.parentIno === right.parentIno &&
    left.parentRealPath !== null &&
    right.parentRealPath !== null &&
    samePath(left.parentRealPath, right.parentRealPath)
  );
};

const buildJournal = (
  base: Omit<JournalData, 'schemaVersion' | 'phase'>,
  phase: ApplyPhase,
): JournalData => ({
  schemaVersion: DRAFT_APPLY_JOURNAL_SCHEMA_VERSION,
  ...base,
  phase,
});

const readJournalContent = (
  journalPath: string,
  identity: FileIdentity,
): string => {
  return readRegularFileNoFollow(
    journalPath,
    'Apply journal',
    identity,
  ).content;
};

const writeJournal = (
  journalPath: string,
  journalIdentity: FileIdentity,
  expectedCurrentJournal: JournalData,
  nextJournalData: JournalData,
  token: string,
  applyStateDirectory: VerifiedDirectory,
  outDirectory: VerifiedDirectory,
): FileIdentity => {
  const expectedContent = serializeCanonicalDraftJson(expectedCurrentJournal);
  const nextContent = serializeCanonicalDraftJson(nextJournalData);
  try {
    verifyDirectoryIdentity(
      applyStateDirectory,
      'Apply state directory',
      outDirectory,
    );
    if (readJournalContent(journalPath, journalIdentity) !== expectedContent) {
      throw new Error('Apply journal content changed.');
    }
    const tempPath = path.join(
      applyStateDirectory.path,
      `.journal-${randomBytes(16).toString('hex')}.tmp`,
    );
    let descriptor: number | undefined;
    let tempIdentity: FileIdentity | null = null;
    try {
      descriptor = openSync(tempPath, 'wx');
      const openedStats = fstatSync(descriptor);
      tempIdentity = {dev: openedStats.dev, ino: openedStats.ino};
      writeFileSync(descriptor, nextContent, 'utf8');
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      verifyDirectoryIdentity(
        applyStateDirectory,
        'Apply state directory',
        outDirectory,
      );
      if (readJournalContent(journalPath, journalIdentity) !== expectedContent) {
        throw new Error('Apply journal content changed during update.');
      }
      renameSync(tempPath, journalPath);
      tempIdentity = null;
      const written = readRegularFileNoFollow(journalPath, 'Apply journal');
      if (written.content !== nextContent) {
        throw new Error('Apply journal content verification failed.');
      }
      return written.identity;
    } catch (error) {
      if (descriptor !== undefined) {
        try {
          closeSync(descriptor);
        } catch {
          // Preserve the original failure.
        }
      }
      if (tempIdentity) {
        cleanupOwnedFile(tempPath, tempIdentity);
      }
      throw new Error(
        describeSafeError(error, 'Apply journal could not be updated safely'),
      );
    }
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Apply journal could not be updated safely'),
    );
  }
};

const removeVerifiedFile = (
  filePath: string,
  identity: FileIdentity,
  label: string,
  expectedContent?: string,
): string[] => {
  try {
    const stats = lstatSync(filePath);
    if (
      stats.isSymbolicLink() ||
      !stats.isFile() ||
      stats.dev !== identity.dev ||
      stats.ino !== identity.ino
    ) {
      return [`${label} identity changed.`];
    }
    if (expectedContent !== undefined) {
      const file = readRegularFileNoFollow(filePath, label, identity);
      if (file.content !== expectedContent) {
        return [`${label} content changed.`];
      }
    }
    const confirm = lstatSync(filePath);
    if (
      confirm.isSymbolicLink() ||
      !confirm.isFile() ||
      confirm.dev !== identity.dev ||
      confirm.ino !== identity.ino
    ) {
      return [`${label} identity changed.`];
    }
    unlinkSync(filePath);
    return [];
  } catch (error) {
    return [
      describeSafeError(error, `${label} could not be removed safely`),
    ];
  }
};

const readRegistrySnapshotSafe = (
  registryPath: string,
): GeneratedRegistrySnapshot | null => {
  try {
    return readGeneratedRegistrySnapshot(registryPath);
  } catch {
    return null;
  }
};

const verifyPublishedRegistrySnapshot = (
  registryPath: string,
  expected: GeneratedRegistrySnapshot,
): boolean => {
  const snapshot = readRegistrySnapshotSafe(registryPath);
  return snapshot !== null && registrySnapshotsMatch(snapshot, expected);
};

const verifyPublishedTarget = (
  state: ApplyState,
  targetIdentity: VerifiedDirectory | null,
  targetFiles: ReadonlyMap<string, FileIdentity>,
  expectedContents: ReadonlyMap<string, string>,
): void => {
  if (!targetIdentity) {
    throw new Error('Published project directory is unavailable.');
  }
  verifyDirectoryIdentity(
    targetIdentity,
    'Target project directory',
    state.projectsDirectory,
  );
  const targetEntries = directoryEntries(targetIdentity.path);
  const expectedEntries = ['project.json', 'script.json'];
  if (
    targetEntries.length !== expectedEntries.length ||
    targetEntries.some((entry, index) => entry !== expectedEntries[index])
  ) {
    throw new Error(
      'Published project directory changed unexpectedly.',
    );
  }
  for (const fileName of expectedEntries) {
    const identity = targetFiles.get(fileName);
    const expectedContent = expectedContents.get(fileName);
    if (!identity || expectedContent === undefined) {
      throw new Error(`Published project file "${fileName}" is unavailable.`);
    }
    const file = readRegularFileNoFollow(
      path.join(targetIdentity.path, fileName),
      `Published project file "${fileName}"`,
      identity,
    );
    if (
      file.content !== expectedContent ||
      sha256Hex(file.content) !== sha256Hex(expectedContent)
    ) {
      throw new Error(`Published project file "${fileName}" content changed.`);
    }
  }
  const validation = validateProjectDirectory({
    rootDir: state.root.path,
    projectDir: targetIdentity.path,
    folderSlug: state.inspection.slug,
    localSceneComponentIds: [],
  });
  if (!validation.valid || validation.planKind !== 'script') {
    throw new Error('Published project validation failed.');
  }
  if (
    serializeCanonicalDraftJson(validation.project) !==
      state.inspection.draft.files.projectJson ||
    serializeCanonicalDraftJson(validation.script) !==
      state.inspection.draft.files.scriptJson
  ) {
    throw new Error('Published project does not match the inspected draft.');
  }
};

const gatherPreflight = async (
  rootDir: string,
  slug: string,
  confirmationDraftId: string,
  options: {readonly checkLock: boolean},
): Promise<PreflightResult> => {
  let root: VerifiedDirectory;
  let validatedSlug: string;
  try {
    root = resolveRootDirectory(rootDir);
    validatedSlug = validateSlug(root.path, slug);
  } catch (error) {
    return {
      ok: false,
      slug: typeof slug === 'string' ? slug : '',
      draftId: null,
      errors: [
        describeSafeError(
          error,
          'Project root or schema validation failed safely',
        ),
      ],
      recoveryRequired: false,
    };
  }

  const errors: string[] = [];
  let recoveryRequired = false;
  const inspection = inspectDraft(rootDir, validatedSlug);
  let draftId: string | null = null;
  if (!inspection.valid) {
    errors.push(
      'Draft inspection failed.',
      ...inspection.errors.map((error) =>
        sanitizeErrorMessage(
          error,
          'Draft inspection failed with a sanitized filesystem error',
        ),
      ),
    );
  } else {
    draftId = inspection.draftId;
    if (
      typeof confirmationDraftId !== 'string' ||
      confirmationDraftId.length === 0 ||
      confirmationDraftId !== inspection.draftId
    ) {
      errors.push('Draft ID confirmation does not match the inspected draft.');
    }
  }

  const approvalResult = readDraftApproval(rootDir, validatedSlug);
  let approval: VerifiedDraftApproval | null = null;
  if (!approvalResult.valid) {
    errors.push(
      'Draft approval is missing or invalid.',
      ...approvalResult.errors.map((error) =>
        sanitizeErrorMessage(
          error,
          'Draft approval verification failed with a sanitized filesystem error',
        ),
      ),
    );
  } else {
    approval = approvalResult.approval;
    if (approval.approval.slug !== validatedSlug) {
      errors.push('Draft approval slug mismatch.');
    }
    if (inspection.valid) {
      if (approval.approval.draftId !== inspection.draftId) {
        errors.push('Draft approval does not match the inspected draft ID.');
      }
      if (
        approval.approval.hashes.projectJson !==
          inspection.draft.hashes.projectJson ||
        approval.approval.hashes.scriptJson !==
          inspection.draft.hashes.scriptJson
      ) {
        errors.push('Draft approval does not match the inspected draft hashes.');
      }
    }
  }

  let projectsDirectory: VerifiedDirectory | null = null;
  try {
    projectsDirectory = requireChildDirectory(
      root,
      'projects',
      'projects directory',
    );
  } catch (error) {
    errors.push(
      describeSafeError(error, 'projects directory could not be verified safely'),
    );
  }

  let targetPath: string | null = null;
  if (projectsDirectory) {
    targetPath = path.join(projectsDirectory.path, validatedSlug);
    try {
      const targetStats = pathStatsNoFollow(targetPath);
      if (targetStats) {
        errors.push(
          'Target project path already exists and will not be overwritten.',
        );
      }
      const entries = readdirSync(projectsDirectory.path, {
        withFileTypes: true,
      });
      if (entries.some((entry) => entry.name.startsWith(DRAFT_APPLY_STAGING_PREFIX))) {
        recoveryRequired = true;
        errors.push(
          'Incomplete staging directory state exists in projects; manual recovery may be required.',
        );
      }
    } catch (error) {
      errors.push(
        describeSafeError(error, 'projects directory could not be read safely'),
      );
    }
  }

  const lockPath = path.join(root.path, DRAFT_APPLY_LOCK_RELATIVE_PATH);
  if (options.checkLock) {
    try {
      if (pathStatsNoFollow(lockPath)) {
        recoveryRequired = true;
        errors.push(
          'Apply lock exists; another apply may be running or an incomplete transaction requires manual recovery.',
        );
      }
    } catch (error) {
      errors.push(
        describeSafeError(error, 'Apply lock could not be inspected safely'),
      );
    }
  }

  const applyStateDirPath = path.join(
    root.path,
    DRAFT_APPLY_ROOT_RELATIVE_PATH,
  );
  try {
    const stateDirStats = pathStatsNoFollow(applyStateDirPath);
    if (stateDirStats) {
      if (stateDirStats.isSymbolicLink() || !stateDirStats.isDirectory()) {
        recoveryRequired = true;
        errors.push('Apply state path must be a real directory.');
      } else {
        const stateEntries = readdirSync(applyStateDirPath);
        if (stateEntries.length > 0) {
          recoveryRequired = true;
          errors.push(
            'Incomplete apply transaction state exists; manual recovery may be required.',
          );
        }
      }
    }
  } catch (error) {
    errors.push(
      describeSafeError(
        error,
        'Apply state directory could not be inspected safely',
      ),
    );
  }

  let discovery: ProjectDiscoveryResult | null = null;
  if (projectsDirectory) {
    try {
      discovery = await discoverProjects(root.path);
      if (discovery.invalid.length > 0) {
        errors.push(
          'Existing projects contain invalid entries; resolve validation issues before applying.',
        );
      }
      if (discovery.valid.some((project) => project.slug === validatedSlug)) {
        errors.push('Project slug collision with an existing project.');
      }
      if (inspection.valid) {
        const compositionCollision = discovery.valid.find(
          (project) =>
            project.project.compositionId ===
            inspection.draft.project.compositionId,
        );
        if (compositionCollision) {
          errors.push('Composition ID collision with an existing project.');
        }
      }
    } catch {
      errors.push('Project discovery failed safely.');
    }
  }

  const registryPath = path.join(root.path, GENERATED_PROJECTS_RELATIVE_PATH);
  let previousRegistry: GeneratedRegistrySnapshot | null = null;
  let nextRegistrySource: string | null = null;
  let nextRegistryHash: string | null = null;
  try {
    previousRegistry = readGeneratedRegistrySnapshot(registryPath);
    if (!previousRegistry.exists || !previousRegistry.content) {
      errors.push(
        'Generated project registry is missing; run npm run sync before applying.',
      );
    } else if (discovery) {
      const currentSource = generateProjectsRegistrySource(discovery);
      if (previousRegistry.content !== currentSource) {
        errors.push(
          'Generated project registry is out of date; run npm run sync -- --check before applying.',
        );
      } else if (inspection.valid && approvalResult.valid) {
        const newProject: ValidDiscoveredProject = {
          slug: inspection.slug,
          valid: true,
          planKind: 'script',
          project: inspection.draft.project,
          script: inspection.draft.script,
          resolvedPlan: inspection.resolvedPlan,
          localSceneIds: [],
          totalDurationInFrames: inspection.validation.totalDurationInFrames,
          durationSeconds: inspection.validation.durationSeconds,
        };
        const nextSource = generateProjectsRegistrySource([
          ...discovery.valid,
          newProject,
        ]);
        nextRegistrySource = nextSource;
        nextRegistryHash = sha256Hex(nextSource);
      }
    }
  } catch (error) {
    errors.push(
      describeSafeError(error, 'Generated registry could not be inspected safely'),
    );
  }

  if (
    errors.length > 0 ||
    !inspection.valid ||
    !approval ||
    !projectsDirectory ||
    !targetPath ||
    !discovery ||
    !previousRegistry ||
    !previousRegistry.content ||
    !nextRegistrySource ||
    !nextRegistryHash
  ) {
    return {
      ok: false,
      slug: validatedSlug,
      draftId,
      errors,
      recoveryRequired,
    };
  }

  return {
    ok: true,
    state: {
      root,
      projectsDirectory,
      targetPath,
      registryPath,
      inspection,
      approval,
      discovery,
      previousRegistry,
      nextRegistrySource,
      nextRegistryHash,
    },
  };
};

export const checkApplyDraft = async (
  rootDir: string,
  slug: string,
  draftId: string,
): Promise<ApplyCheckResult> => {
  const result = await gatherPreflight(rootDir, slug, draftId, {
    checkLock: true,
  });
  if (!result.ok) {
    return {
      valid: false,
      slug: result.slug,
      draftId: result.draftId,
      errors: result.errors,
    };
  }
  return {
    valid: true,
    ready: true,
    slug: result.state.inspection.slug,
    draftId: result.state.inspection.draftId,
    targetRelativePath: `projects/${result.state.inspection.slug}`,
    registryRelativePath: GENERATED_PROJECTS_RELATIVE_PATH,
  };
};

/**
 * Residual path-based TOCTOU limitation (same model as draft-storage.ts):
 * The exclusive lock file, journal, staging/target reservations, content and
 * identity checks, and fresh rollback verification fail closed for detected
 * concurrent changes. However, Node's filesystem APIs are path-based and do
 * not expose portable directory-relative conditional rename/unlink or
 * openat-style primitives. A hostile or concurrently mutating process with
 * write access to the same directories can still swap a path after a final
 * check and before open/rename/unlink, including during staging or target
 * cleanup, journal updates, approval consumption, and registry rollback or
 * lock release. Apply therefore does not claim race-free or fully atomic
 * filesystem safety. Detected ownership or state ambiguity preserves unknown
 * or concurrently modified resources and requires manual recovery instead of
 * overwriting or recursively deleting them.
 */
export const applyDraft = async (
  rootDir: string,
  slug: string,
  options: {
    readonly draftId: string;
    readonly testHooks?: ApplyDraftTestHooks;
  },
): Promise<ApplyDraftResult> => {
  const preflight = await gatherPreflight(rootDir, slug, options.draftId, {
    checkLock: true,
  });
  if (!preflight.ok) {
    return {
      valid: false,
      slug: preflight.slug,
      draftId: preflight.draftId,
      applied: false,
      errors: preflight.errors,
      recoveryRequired: preflight.recoveryRequired,
    };
  }

  let state = preflight.state;
  const token = randomBytes(16).toString('hex');
  const lockPath = path.join(
    state.root.path,
    DRAFT_APPLY_LOCK_RELATIVE_PATH,
  );
  const lockContent = serializeCanonicalDraftJson({
    schemaVersion: DRAFT_APPLY_JOURNAL_SCHEMA_VERSION,
    token,
  });
  const journalRelativePath = `${DRAFT_APPLY_ROOT_RELATIVE_PATH}/${state.inspection.slug}.json`;
  const backupFileName = `${state.inspection.slug}.registry.bak`;

  let lockIdentity: FileIdentity | null = null;
  let outDirectory: VerifiedDirectory | null = null;
  let applyStateDirectory: VerifiedDirectory | null = null;
  let applyStateDirectoryCreated = false;
  let journalPath: string | null = null;
  let journalIdentity: FileIdentity | null = null;
  let journalBase: Omit<JournalData, 'schemaVersion' | 'phase'> | null = null;
  let journalData: JournalData | null = null;
  let backupPath: string | null = null;
  let backupIdentity: FileIdentity | null = null;
  let stagingPath: string | null = null;
  let stagingIdentity: VerifiedDirectory | null = null;
  const stagingFiles = new Map<string, FileIdentity>();
  let targetIdentity: VerifiedDirectory | null = null;
  const targetFiles = new Map<string, FileIdentity>();
  let expectedContents: Map<string, string> | null = null;
  let committedRegistrySnapshot: GeneratedRegistrySnapshot | null = null;
  const registryFailureState: {error: GeneratedRegistryWriteError | null} = {
    error: null,
  };
  let committed = false;

  const safeFail = (
    errors: string[],
    recoveryRequired: boolean,
    applied = false,
  ): ApplyDraftResult => ({
    valid: false,
    slug: state.inspection.slug,
    draftId: state.inspection.draftId,
    applied,
    errors,
    recoveryRequired,
  });

  try {
    try {
      outDirectory = requireChildDirectory(state.root, 'out', 'out directory');
    } catch (error) {
      return safeFail(
        [
          describeSafeError(error, 'out directory could not be verified safely'),
        ],
        false,
      );
    }

    try {
      lockIdentity = writeExclusiveFile(
        lockPath,
        lockContent,
        'Apply lock',
      );
    } catch {
      return safeFail(
        [
          'Could not acquire exclusive apply lock; another apply may be running or an incomplete transaction exists.',
        ],
        false,
      );
    }

    const stateDirResult = ensureChildDirectory(
      outDirectory,
      'draft-apply',
      'apply state directory',
    );
    applyStateDirectory = stateDirResult.directory;
    applyStateDirectoryCreated = stateDirResult.created;

    const lockedPreflight = await gatherPreflight(
      rootDir,
      slug,
      options.draftId,
      {checkLock: false},
    );
    if (!lockedPreflight.ok) {
      const cleanupErrors = removeVerifiedFile(
        lockPath,
        lockIdentity,
        'Apply lock',
        lockContent,
      );
      if (
        applyStateDirectoryCreated &&
        applyStateDirectory &&
        cleanupErrors.length === 0
      ) {
        try {
          rmdirSync(applyStateDirectory.path);
        } catch {
          cleanupErrors.push(
            'Apply state directory could not be removed safely.',
          );
        }
      }
      lockIdentity = null;
      return safeFail(
        [...lockedPreflight.errors, ...cleanupErrors],
        lockedPreflight.recoveryRequired || cleanupErrors.length > 0,
      );
    }
    state = lockedPreflight.state;
    expectedContents = new Map<string, string>([
      ['script.json', state.inspection.draft.files.scriptJson],
      ['project.json', state.inspection.draft.files.projectJson],
    ]);
    if (!outDirectory || !applyStateDirectory) {
      return safeFail(['Apply state directory is unavailable.'], true);
    }

    verifyDirectoryIdentity(outDirectory, 'out directory', state.root);
    verifyDirectoryIdentity(
      applyStateDirectory,
      'Apply state directory',
      outDirectory,
    );

    const stagingDirectoryName = `${DRAFT_APPLY_STAGING_PREFIX}${state.inspection.slug}-${token}`;
    const stagingRelativePath = `projects/${stagingDirectoryName}`;
    journalBase = {
      token,
      slug: state.inspection.slug,
      draftId: state.inspection.draftId,
      hashes: {
        projectJson: state.inspection.draft.hashes.projectJson,
        scriptJson: state.inspection.draft.hashes.scriptJson,
      },
      stagingDirectory: stagingRelativePath,
      targetDirectory: `projects/${state.inspection.slug}`,
      previousRegistryHash: state.previousRegistry.hash ?? '',
      nextRegistryHash: state.nextRegistryHash,
      registryBackupFile: backupFileName,
      approvalHash: state.approval.hash,
    };

    journalPath = path.join(
      applyStateDirectory.path,
      `${state.inspection.slug}.json`,
    );
    journalData = buildJournal(journalBase, 'PREFLIGHT_VERIFIED');
    journalIdentity = writeExclusiveFile(
      journalPath,
      serializeCanonicalDraftJson(journalData),
      'Apply journal',
    );

    backupPath = path.join(applyStateDirectory.path, backupFileName);
    if (state.previousRegistry.content === null) {
      throw new Error('Previous registry content is unavailable.');
    }
    backupIdentity = writeExclusiveFile(
      backupPath,
      state.previousRegistry.content,
      'Registry backup',
    );
    const backupFile = readRegularFileNoFollow(
      backupPath,
      'Registry backup',
      backupIdentity,
    );
    if (
      sha256Hex(backupFile.content) !== journalBase.previousRegistryHash ||
      backupFile.content !== state.previousRegistry.content
    ) {
      throw new Error('Registry backup verification failed.');
    }

    const nextJournal = (phase: ApplyPhase): void => {
      if (
        !journalPath ||
        !journalIdentity ||
        !journalBase ||
        !journalData ||
        !applyStateDirectory ||
        !outDirectory
      ) {
        throw new Error('Journal state is unavailable.');
      }
      const nextData = buildJournal(journalBase, phase);
      journalIdentity = writeJournal(
        journalPath,
        journalIdentity,
        journalData,
        nextData,
        token,
        applyStateDirectory,
        outDirectory,
      );
      journalData = nextData;
    };

    const verifyProjectsParent = (): void => {
      verifyDirectoryIdentity(
        state.projectsDirectory,
        'projects directory',
        state.root,
      );
    };

    nextJournal('STAGING');
    stagingPath = path.join(
      state.projectsDirectory.path,
      stagingDirectoryName,
    );
    try {
      verifyProjectsParent();
      mkdirSync(stagingPath);
      stagingIdentity = requireChildDirectory(
        state.projectsDirectory,
        stagingDirectoryName,
        'Staging directory',
      );
    } catch (error) {
      throw new Error(
        `Could not reserve staging directory safely: ${describeSafeError(
          error,
          'filesystem error',
        )}`,
      );
    }
    try {
      writeOwnedFileAtomically(
        stagingIdentity,
        'script.json',
        state.inspection.draft.files.scriptJson,
        token,
        stagingFiles,
        () =>
          verifyDirectoryIdentity(
            stagingIdentity as VerifiedDirectory,
            'Staging directory',
            state.projectsDirectory,
          ),
      );
      writeOwnedFileAtomically(
        stagingIdentity,
        'project.json',
        state.inspection.draft.files.projectJson,
        token,
        stagingFiles,
        () =>
          verifyDirectoryIdentity(
            stagingIdentity as VerifiedDirectory,
            'Staging directory',
            state.projectsDirectory,
          ),
      );
      const stagedProject = readRegularFileNoFollow(
        path.join(stagingIdentity.path, 'project.json'),
        'Staged project.json',
        stagingFiles.get('project.json'),
      );
      const stagedScript = readRegularFileNoFollow(
        path.join(stagingIdentity.path, 'script.json'),
        'Staged script.json',
        stagingFiles.get('script.json'),
      );
      if (
        stagedProject.content !== state.inspection.draft.files.projectJson ||
        stagedScript.content !== state.inspection.draft.files.scriptJson ||
        sha256Hex(stagedProject.content) !==
          state.inspection.draft.hashes.projectJson ||
        sha256Hex(stagedScript.content) !==
          state.inspection.draft.hashes.scriptJson
      ) {
        throw new Error('Staged draft content verification failed.');
      }
      const stagingValidation = validateProjectDirectory({
        rootDir: state.root.path,
        projectDir: stagingIdentity.path,
        folderSlug: state.inspection.slug,
        localSceneComponentIds: [],
      });
      if (
        !stagingValidation.valid ||
        stagingValidation.planKind !== 'script'
      ) {
        throw new Error('Staged project validation failed.');
      }
      if (
        serializeCanonicalDraftJson(stagingValidation.project) !==
          state.inspection.draft.files.projectJson ||
        serializeCanonicalDraftJson(stagingValidation.script) !==
          state.inspection.draft.files.scriptJson
      ) {
        throw new Error('Staged project does not match the inspected draft.');
      }
    } catch (error) {
      throw new Error(
        describeSafeError(
          error,
          'Staged project could not be verified safely',
        ),
      );
    }
    nextJournal('STAGED');

    nextJournal('TARGET_RESERVING');
    verifyProjectsParent();
    if (pathStatsNoFollow(state.targetPath)) {
      throw new Error(
        'Target project path already exists and will not be overwritten.',
      );
    }
    try {
      mkdirSync(state.targetPath);
      targetIdentity = requireChildDirectory(
        state.projectsDirectory,
        state.inspection.slug,
        'Target project directory',
      );
    } catch (error) {
      throw new Error(
        `Could not reserve target project directory safely: ${describeSafeError(
          error,
          'filesystem error',
        )}`,
      );
    }
    nextJournal('TARGET_RESERVED');

    nextJournal('TARGET_PUBLISHING');
    const verifyTarget = (): void => {
      verifyDirectoryIdentity(
        targetIdentity as VerifiedDirectory,
        'Target project directory',
        state.projectsDirectory,
      );
    };
    writeOwnedFileAtomically(
      targetIdentity,
      'script.json',
      state.inspection.draft.files.scriptJson,
      token,
      targetFiles,
      verifyTarget,
    );
    writeOwnedFileAtomically(
      targetIdentity,
      'project.json',
      state.inspection.draft.files.projectJson,
      token,
      targetFiles,
      verifyTarget,
    );
    const targetProjectFile = readRegularFileNoFollow(
      path.join(targetIdentity.path, 'project.json'),
      'Target project.json',
      targetFiles.get('project.json'),
    );
    const targetScriptFile = readRegularFileNoFollow(
      path.join(targetIdentity.path, 'script.json'),
      'Target script.json',
      targetFiles.get('script.json'),
    );
    if (
      targetProjectFile.content !== state.inspection.draft.files.projectJson ||
      targetScriptFile.content !== state.inspection.draft.files.scriptJson ||
      sha256Hex(targetProjectFile.content) !==
        state.inspection.draft.hashes.projectJson ||
      sha256Hex(targetScriptFile.content) !==
        state.inspection.draft.hashes.scriptJson
    ) {
      throw new Error('Published project content verification failed.');
    }
    const targetValidation = validateProjectDirectory({
      rootDir: state.root.path,
      projectDir: targetIdentity.path,
      folderSlug: state.inspection.slug,
      localSceneComponentIds: [],
    });
    if (!targetValidation.valid || targetValidation.planKind !== 'script') {
      throw new Error('Published project validation failed.');
    }
    if (
      serializeCanonicalDraftJson(targetValidation.project) !==
        state.inspection.draft.files.projectJson ||
      serializeCanonicalDraftJson(targetValidation.script) !==
        state.inspection.draft.files.scriptJson
    ) {
      throw new Error('Published project does not match the inspected draft.');
    }
    nextJournal('TARGET_PUBLISHED');

    nextJournal('REGISTRY_COMMITTING');
    const currentRegistry = readRegistrySnapshotSafe(state.registryPath);
    if (
      !currentRegistry ||
      !registrySnapshotsMatch(currentRegistry, state.previousRegistry)
    ) {
      throw new Error(
        'Generated registry changed concurrently before commit; refusing to overwrite.',
      );
    }
    const nextDiscovery = await discoverProjects(state.root.path);
    if (nextDiscovery.invalid.length > 0) {
      throw new Error(
        'Existing projects contain invalid entries during registry commit.',
      );
    }
    const preflightSlugs = state.discovery.valid
      .map((project) => project.slug)
      .sort();
    const expectedSlugs = [...preflightSlugs, state.inspection.slug].sort();
    const nextSlugs = nextDiscovery.valid
      .map((project) => project.slug)
      .sort();
    if (
      nextSlugs.length !== expectedSlugs.length ||
      nextSlugs.some((slugValue, index) => slugValue !== expectedSlugs[index])
    ) {
      throw new Error('Project state changed during apply.');
    }
    const nextSource = generateProjectsRegistrySource(nextDiscovery);
    if (nextSource !== state.nextRegistrySource) {
      throw new Error('Generated registry source changed during apply.');
    }
    options.testHooks?.beforeRegistryCommit?.();
    verifyPublishedTarget(
      state,
      targetIdentity,
      targetFiles,
      expectedContents as Map<string, string>,
    );
    let registryWrite;
    try {
      registryWrite = writeGeneratedRegistryAtomically({
        filePath: state.registryPath,
        expectedCurrent: state.previousRegistry,
        content: state.nextRegistrySource,
        testHooks: options.testHooks?.afterRegistryRename
          ? {afterRename: options.testHooks.afterRegistryRename}
          : undefined,
      });
    } catch (error) {
      if (error instanceof GeneratedRegistryWriteError) {
        registryFailureState.error = error;
      }
      throw error;
    }
    committedRegistrySnapshot = registryWrite.snapshot;
    if (
      registryWrite.snapshot.hash !== state.nextRegistryHash ||
      registryWrite.snapshot.content !== state.nextRegistrySource
    ) {
      throw new Error('Generated registry verification failed.');
    }
    nextJournal('REGISTRY_COMMITTED');
    committed = true;
    options.testHooks?.afterRegistryCommit?.();

    nextJournal('CLEANING');
    if (!stagingIdentity || !stagingPath || !targetIdentity) {
      throw new Error('Finalization state is unavailable.');
    }
    verifyPublishedTarget(
      state,
      targetIdentity,
      targetFiles,
      expectedContents as Map<string, string>,
    );
    if (
      !committedRegistrySnapshot ||
      !verifyPublishedRegistrySnapshot(
        state.registryPath,
        committedRegistrySnapshot,
      )
    ) {
      throw new Error(
        'Generated registry changed unexpectedly after commit.',
      );
    }
    const stagingCleanupErrors = cleanupOwnedDirectory(
      stagingPath,
      stagingIdentity,
      stagingFiles,
      state.projectsDirectory,
      expectedContents as Map<string, string>,
    );
    if (stagingCleanupErrors.length > 0) {
      throw new Error(stagingCleanupErrors.join('; '));
    }
    stagingIdentity = null;
    options.testHooks?.beforeApprovalConsume?.();
    const approvalRemoval = removeDraftApproval(
      rootDir,
      state.approval,
    );
    if (!approvalRemoval.removed) {
      throw new Error(
        approvalRemoval.errors.join('; ') ||
          'Draft approval could not be consumed safely.',
      );
    }
    if (!backupPath || !backupIdentity) {
      throw new Error('Registry backup state is unavailable.');
    }
    const verifiedBackup = readRegularFileNoFollow(
      backupPath,
      'Registry backup',
      backupIdentity,
    );
    if (
      sha256Hex(verifiedBackup.content) !==
        journalBase.previousRegistryHash ||
      verifiedBackup.content !== state.previousRegistry.content
    ) {
      throw new Error('Registry backup verification failed before cleanup.');
    }
    const backupCleanup = removeVerifiedFile(
      backupPath,
      backupIdentity,
      'Registry backup',
      state.previousRegistry.content,
    );
    if (backupCleanup.length > 0) {
      throw new Error(backupCleanup.join('; '));
    }
    backupIdentity = null;
    if (!journalPath || !journalIdentity || !journalData) {
      throw new Error('Apply journal cleanup state is unavailable.');
    }
    const journalCleanup = removeVerifiedFile(
      journalPath,
      journalIdentity,
      'Apply journal',
      serializeCanonicalDraftJson(journalData),
    );
    if (journalCleanup.length > 0) {
      throw new Error(journalCleanup.join('; '));
    }
    journalIdentity = null;
    // Releasing the lock is the final cleanup step.
    if (!lockIdentity) {
      throw new Error('Apply lock cleanup state is unavailable.');
    }
    const lockCleanup = removeVerifiedFile(
      lockPath,
      lockIdentity,
      'Apply lock',
      lockContent,
    );
    if (lockCleanup.length > 0) {
      throw new Error(lockCleanup.join('; '));
    }
    lockIdentity = null;
    return {
      valid: true,
      applied: true,
      slug: state.inspection.slug,
      draftId: state.inspection.draftId,
      targetRelativePath: `projects/${state.inspection.slug}`,
      registryRelativePath: GENERATED_PROJECTS_RELATIVE_PATH,
      approvalConsumed: true,
    };
  } catch (error) {
    const primaryError = describeSafeError(error, 'Apply failed safely');
    if (committed) {
      return safeFail(
        [
          primaryError,
          'Apply committed project and registry, but final cleanup is incomplete; manual recovery may be required.',
        ],
        true,
        true,
      );
    }

    const rollbackErrors: string[] = [];
    if (
      journalPath &&
      journalIdentity &&
      journalBase &&
      journalData &&
      applyStateDirectory &&
      outDirectory
    ) {
      try {
        const rollbackJournalData = buildJournal(journalBase, 'ROLLING_BACK');
        journalIdentity = writeJournal(
          journalPath,
          journalIdentity,
          journalData,
          rollbackJournalData,
          token,
          applyStateDirectory,
          outDirectory,
        );
        journalData = rollbackJournalData;
      } catch {
        rollbackErrors.push('Apply journal could not record rollback state.');
      }
    }

    let registryRolledBack = true;
    if (registryFailureState.error?.recoveryRequired) {
      registryRolledBack = false;
      rollbackErrors.push(
        'Registry writer reported an uncertain registry state; rollback retained evidence for manual recovery.',
      );
    } else {
      const currentRegistry = readRegistrySnapshotSafe(state.registryPath);
      if (
        currentRegistry &&
        registrySnapshotsMatchContent(currentRegistry, state.previousRegistry)
      ) {
        registryRolledBack = true;
      } else if (
        currentRegistry &&
        committedRegistrySnapshot &&
        registrySnapshotsMatch(currentRegistry, committedRegistrySnapshot) &&
        backupPath
      ) {
        try {
          if (!backupIdentity || state.previousRegistry.content === null) {
            throw new Error('Registry backup is unavailable.');
          }
          const backup = readRegularFileNoFollow(
            backupPath,
            'Registry backup',
            backupIdentity,
          );
          if (
            sha256Hex(backup.content) !==
              journalBase?.previousRegistryHash ||
            backup.content !== state.previousRegistry.content
          ) {
            throw new Error('Registry backup verification failed.');
          }
          writeGeneratedRegistryAtomically({
            filePath: state.registryPath,
            expectedCurrent: committedRegistrySnapshot,
            content: state.previousRegistry.content,
          });
          const restored = readRegistrySnapshotSafe(state.registryPath);
          if (
            !restored ||
            !registrySnapshotsMatchContent(restored, state.previousRegistry)
          ) {
            throw new Error('Registry rollback verification failed.');
          }
        } catch (rollbackError) {
          registryRolledBack = false;
          rollbackErrors.push(
            `Registry rollback failed safely: ${describeSafeError(
              rollbackError,
              'filesystem error',
            )}`,
          );
        }
      } else {
        registryRolledBack = false;
        rollbackErrors.push(
          'Generated registry state is uncertain or modified concurrently; rollback cannot safely overwrite it.',
        );
      }
    }

    if (registryRolledBack) {
      if (targetIdentity) {
        const targetCleanup = cleanupOwnedDirectory(
          state.targetPath,
          targetIdentity,
          targetFiles,
          state.projectsDirectory,
          expectedContents ?? undefined,
        );
        if (targetCleanup.length > 0) {
          rollbackErrors.push(...targetCleanup);
        } else {
          targetIdentity = null;
        }
      }
      if (stagingIdentity && stagingPath) {
        const stagingCleanup = cleanupOwnedDirectory(
          stagingPath,
          stagingIdentity,
          stagingFiles,
          state.projectsDirectory,
          expectedContents ?? undefined,
        );
        if (stagingCleanup.length > 0) {
          rollbackErrors.push(...stagingCleanup);
        } else {
          stagingIdentity = null;
        }
      }
    }

    if (rollbackErrors.length === 0 && registryRolledBack) {
      const freshInspection = inspectDraft(rootDir, state.inspection.slug);
      const freshApproval = readDraftApproval(rootDir, state.inspection.slug);
      const freshRegistry = readRegistrySnapshotSafe(state.registryPath);
      const verificationErrors: string[] = [];
      if (
        !freshInspection.valid ||
        freshInspection.draftId !== state.inspection.draftId ||
        freshInspection.draft.hashes.projectJson !==
          state.approval.approval.hashes.projectJson ||
        freshInspection.draft.hashes.scriptJson !==
          state.approval.approval.hashes.scriptJson
      ) {
        verificationErrors.push(
          'Original draft verification failed after rollback.',
        );
      }
      if (
        !freshApproval.valid ||
        freshApproval.approval.hash !== state.approval.hash ||
        freshApproval.approval.dev !== state.approval.dev ||
        freshApproval.approval.ino !== state.approval.ino ||
        freshApproval.approval.rawContent !== state.approval.rawContent
      ) {
        verificationErrors.push(
          'Original approval verification failed after rollback.',
        );
      }
      if (pathStatsNoFollow(state.targetPath)) {
        verificationErrors.push('Target project path exists after rollback.');
      }
      if (stagingPath && pathStatsNoFollow(stagingPath)) {
        verificationErrors.push('Staging path exists after rollback.');
      }
      if (
        !freshRegistry ||
        !registrySnapshotsMatchContent(freshRegistry, state.previousRegistry)
      ) {
        verificationErrors.push(
          'Previous registry state was not restored exactly.',
        );
      }
      if (verificationErrors.length > 0) {
        rollbackErrors.push(...verificationErrors);
      } else {
        if (backupPath && backupIdentity) {
          const backup = readRegularFileNoFollow(
            backupPath,
            'Registry backup',
            backupIdentity,
          );
          if (
            sha256Hex(backup.content) !==
              journalBase?.previousRegistryHash ||
            backup.content !== state.previousRegistry.content
          ) {
            rollbackErrors.push('Registry backup verification failed.');
          } else {
            const backupCleanup = removeVerifiedFile(
              backupPath,
              backupIdentity,
              'Registry backup',
              state.previousRegistry.content,
            );
            if (backupCleanup.length > 0) {
              rollbackErrors.push(...backupCleanup);
            } else {
              backupIdentity = null;
            }
          }
        }
      }
    }

    if (rollbackErrors.length === 0) {
      if (journalPath && journalIdentity) {
        if (!journalData) {
          rollbackErrors.push('Apply journal content state is unavailable.');
        } else {
          const journalCleanup = removeVerifiedFile(
            journalPath,
            journalIdentity,
            'Apply journal',
            serializeCanonicalDraftJson(journalData),
          );
          if (journalCleanup.length > 0) {
            rollbackErrors.push(...journalCleanup);
          } else {
            journalIdentity = null;
          }
        }
      }
      if (rollbackErrors.length === 0 && lockIdentity) {
        const lockCleanup = removeVerifiedFile(
          lockPath,
          lockIdentity,
          'Apply lock',
          lockContent,
        );
        if (lockCleanup.length > 0) {
          rollbackErrors.push(...lockCleanup);
        } else {
          lockIdentity = null;
        }
      }
      if (rollbackErrors.length === 0 && applyStateDirectoryCreated && applyStateDirectory) {
        try {
          rmdirSync(applyStateDirectory.path);
        } catch {
          rollbackErrors.push(
            'Apply state directory could not be removed safely.',
          );
        }
      }
    }

    if (rollbackErrors.length === 0) {
      return safeFail(
        [primaryError, 'Apply failed and the transaction rolled back completely.'],
        false,
      );
    }
    if (
      journalPath &&
      journalIdentity &&
      journalBase &&
      journalData &&
      applyStateDirectory &&
      outDirectory
    ) {
      try {
        const failedJournalData = buildJournal(journalBase, 'ROLLBACK_FAILED');
        journalIdentity = writeJournal(
          journalPath,
          journalIdentity,
          journalData,
          failedJournalData,
          token,
          applyStateDirectory,
          outDirectory,
        );
        journalData = failedJournalData;
      } catch {
        // Journal remains as final evidence.
      }
    }
    return safeFail(
      [
        primaryError,
        ...rollbackErrors,
        'Incomplete apply state was retained for manual recovery.',
      ],
      true,
    );
  }
};
