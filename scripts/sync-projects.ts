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
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  discoverProjects,
  type InvalidDiscoveredProject,
  type ProjectDiscoveryResult,
} from './lib/project-discovery';
import {
  decideSyncExitCode,
  GENERATED_PROJECTS_RELATIVE_PATH,
  generateProjectsRegistrySource,
} from './lib/project-registry-generator';

export type SyncProjectsOptions = {
  rootDir?: string;
  generatedFilePath?: string;
  check?: boolean;
  strict?: boolean;
  quiet?: boolean;
};

export type SyncProjectsResult = {
  exitCode: number;
  generatedFilePath: string;
  generatedSource: string;
  stale: boolean;
  wrote: boolean;
  validSlugs: string[];
  invalidProjects: InvalidDiscoveredProject[];
};

export type GeneratedRegistrySnapshot = {
  readonly filePath: string;
  readonly exists: boolean;
  readonly content: string | null;
  readonly hash: string | null;
  readonly dev: number | null;
  readonly ino: number | null;
  readonly realPath: string | null;
  readonly parentDev: number | null;
  readonly parentIno: number | null;
  readonly parentRealPath: string | null;
};

export type RegistryWriteResult = {
  readonly wrote: boolean;
  readonly previous: GeneratedRegistrySnapshot;
  readonly snapshot: GeneratedRegistrySnapshot;
};

export type GeneratedRegistryWriteTestHooks = {
  readonly afterTempOpen?: () => void;
  readonly afterRename?: () => void;
};

export class GeneratedRegistryWriteError extends Error {
  readonly restoredPrevious: boolean;
  readonly recoveryRequired: boolean;

  constructor(
    message: string,
    options: {
      readonly restoredPrevious: boolean;
      readonly recoveryRequired: boolean;
    },
  ) {
    super(message);
    this.name = 'GeneratedRegistryWriteError';
    this.restoredPrevious = options.restoredPrevious;
    this.recoveryRequired = options.recoveryRequired;
  }
}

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

const readParentIdentity = (
  directory: string,
): {
  readonly dev: number;
  readonly ino: number;
  readonly realPath: string;
} | null => {
  let stats: Stats;
  try {
    stats = lstatSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw new Error(
      `Could not inspect generated registry directory: ${describeSafeError(
        error,
        'filesystem error',
      )}`,
    );
  }
  if (stats.isSymbolicLink()) {
    throw new Error(
      'Generated registry directory must not be a symbolic link.',
    );
  }
  if (!stats.isDirectory()) {
    throw new Error('Generated registry parent must be a directory.');
  }
  let realPath: string;
  try {
    realPath = realpathSync(directory);
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Could not resolve generated registry directory'),
    );
  }
  return {dev: stats.dev, ino: stats.ino, realPath};
};

const readFileSnapshot = (filePath: string) => {
  let stats: Stats;
  try {
    stats = lstatSync(filePath);
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Generated registry could not be inspected'),
    );
  }
  if (stats.isSymbolicLink()) {
    throw new Error('Generated registry must not be a symbolic link.');
  }
  if (!stats.isFile()) {
    throw new Error('Generated registry must be a regular file.');
  }
  const noFollowFlag =
    typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  let descriptor: number;
  try {
    descriptor = openSync(
      filePath,
      constants.O_RDONLY | noFollowFlag,
    );
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Generated registry could not be opened safely'),
    );
  }
  try {
    let openedStats: Stats;
    try {
      openedStats = fstatSync(descriptor);
    } catch (error) {
      throw new Error(
        describeSafeError(error, 'Generated registry could not be verified'),
      );
    }
    if (!openedStats.isFile()) {
      throw new Error('Generated registry must be a regular file.');
    }
    if (openedStats.dev !== stats.dev || openedStats.ino !== stats.ino) {
      throw new Error('Generated registry changed while reading.');
    }
    let content: string;
    try {
      content = readFileSync(descriptor, 'utf8');
    } catch (error) {
      throw new Error(
        describeSafeError(error, 'Generated registry could not be read safely'),
      );
    }
    return {
      content,
      hash: sha256Hex(content),
      dev: openedStats.dev,
      ino: openedStats.ino,
    };
  } finally {
    try {
      closeSync(descriptor);
    } catch {
      // Preserve the read/verification result or original error.
    }
  }
};

/**
 * Reads a verified snapshot of the generated registry without modifying or
 * creating any filesystem entries.
 */
export const readGeneratedRegistrySnapshot = (
  generatedFilePath: string,
): GeneratedRegistrySnapshot => {
  const filePath = path.resolve(generatedFilePath);
  const directory = path.dirname(filePath);
  const parent = readParentIdentity(directory);
  const base = {
    filePath,
    parentDev: parent?.dev ?? null,
    parentIno: parent?.ino ?? null,
    parentRealPath: parent?.realPath ?? null,
  };

  let stats: Stats;
  try {
    stats = lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        ...base,
        exists: false,
        content: null,
        hash: null,
        dev: null,
        ino: null,
        realPath: null,
      };
    }
    throw new Error(
      `Could not inspect generated registry: ${describeSafeError(
        error,
        'filesystem error',
      )}`,
    );
  }

  if (stats.isSymbolicLink()) {
    throw new Error('Generated registry must not be a symbolic link.');
  }
  if (!stats.isFile()) {
    throw new Error('Generated registry must be a regular file.');
  }
  if (!parent) {
    throw new Error('Generated registry parent directory is missing.');
  }
  let realPath: string;
  try {
    realPath = realpathSync(filePath);
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Generated registry could not be resolved'),
    );
  }
  if (
    !isContainedPath(parent.realPath, realPath) ||
    !samePath(path.dirname(realPath), parent.realPath)
  ) {
    throw new Error(
      'Generated registry resolves outside its parent directory.',
    );
  }
  const fileSnapshot = readFileSnapshot(filePath);
  let currentStats: Stats;
  try {
    currentStats = lstatSync(filePath);
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Generated registry could not be verified'),
    );
  }
  if (
    currentStats.dev !== fileSnapshot.dev ||
    currentStats.ino !== fileSnapshot.ino
  ) {
    throw new Error('Generated registry changed while reading.');
  }
  return {
    ...base,
    exists: true,
    content: fileSnapshot.content,
    hash: fileSnapshot.hash,
    dev: fileSnapshot.dev,
    ino: fileSnapshot.ino,
    realPath,
  };
};

const snapshotsMatch = (
  expected: GeneratedRegistrySnapshot,
  actual: GeneratedRegistrySnapshot,
): boolean => {
  if (expected.exists !== actual.exists) {
    return false;
  }
  if (!expected.exists) {
    return true;
  }
  return (
    expected.content === actual.content &&
    expected.hash === actual.hash &&
    expected.dev === actual.dev &&
    expected.ino === actual.ino &&
    expected.parentDev === actual.parentDev &&
    expected.parentIno === actual.parentIno &&
    expected.parentRealPath !== null &&
    actual.parentRealPath !== null &&
    samePath(expected.parentRealPath, actual.parentRealPath)
  );
};

const snapshotsContentMatch = (
  expected: GeneratedRegistrySnapshot,
  actual: GeneratedRegistrySnapshot,
): boolean => {
  if (expected.exists !== actual.exists) {
    return false;
  }
  if (!expected.exists) {
    return true;
  }
  return (
    expected.content === actual.content &&
    expected.hash === actual.hash &&
    expected.parentDev === actual.parentDev &&
    expected.parentIno === actual.parentIno &&
    expected.parentRealPath !== null &&
    actual.parentRealPath !== null &&
    samePath(expected.parentRealPath, actual.parentRealPath)
  );
};

const readRegistrySnapshotSafe = (
  filePath: string,
): GeneratedRegistrySnapshot | null => {
  try {
    return readGeneratedRegistrySnapshot(filePath);
  } catch {
    return null;
  }
};

const cleanupOwnedTempFile = (
  temporaryPath: string,
  identity: {readonly dev: number; readonly ino: number},
): void => {
  try {
    const stats = lstatSync(temporaryPath);
    if (
      !stats.isSymbolicLink() &&
      stats.isFile() &&
      stats.dev === identity.dev &&
      stats.ino === identity.ino
    ) {
      unlinkSync(temporaryPath);
    }
  } catch {
    // Only remove this operation's verified temp file.
  }
};

const ensureParentDirectory = (directory: string): void => {
  const existing = readParentIdentity(directory);
  if (existing) {
    return;
  }
  try {
    mkdirSync(directory, {recursive: true});
  } catch (error) {
    throw new Error(
      `Could not create generated registry directory: ${describeSafeError(
        error,
        'filesystem error',
      )}`,
    );
  }
  const created = readParentIdentity(directory);
  if (!created) {
    throw new Error('Generated registry parent directory is missing.');
  }
};

/**
 * Replaces the generated registry only through a verified compare-and-swap
 * operation. The previous registry is never deleted as a fallback; a failed
 * write preserves it and removes only this operation's verified temp file.
 */
/**
 * Residual path-based TOCTOU limitation (same model as draft-storage.ts):
 * snapshot, identity, content, and compare-and-swap checks fail closed for
 * detected concurrent changes, but Node's filesystem APIs are path-based and
 * do not provide portable directory-relative conditional rename/unlink
 * primitives. A hostile or concurrently mutating process with write access to
 * the same parent directories can still swap a path after a final check and
 * before rename/unlink or during post-rename restoration. This writer does not
 * claim race-free or fully atomic filesystem safety; uncertain restoration
 * retains evidence and reports recovery-required state instead of overwriting
 * unverified content.
 */
export const writeGeneratedRegistryAtomically = (options: {
  readonly filePath: string;
  readonly expectedCurrent: GeneratedRegistrySnapshot;
  readonly content: string;
  readonly testHooks?: GeneratedRegistryWriteTestHooks;
}): RegistryWriteResult => {
  const filePath = path.resolve(options.filePath);
  if (!samePath(path.resolve(options.expectedCurrent.filePath), filePath)) {
    throw new Error('Expected registry snapshot path does not match target.');
  }

  const directory = path.dirname(filePath);
  if (!options.expectedCurrent.exists) {
    ensureParentDirectory(directory);
  }
  const parent = readParentIdentity(directory);
  if (!parent) {
    throw new Error('Generated registry parent directory is missing.');
  }

  const current = readGeneratedRegistrySnapshot(filePath);
  if (!snapshotsMatch(options.expectedCurrent, current)) {
    throw new Error(
      'Generated registry changed concurrently; refusing to overwrite.',
    );
  }
  if (current.exists && current.content === options.content) {
    return {wrote: false, previous: options.expectedCurrent, snapshot: current};
  }

  const expectedHash = sha256Hex(options.content);
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${randomBytes(16).toString('hex')}.tmp`,
  );
  let tempDescriptor: number | undefined;
  let tempIdentity: {dev: number; ino: number} | null = null;
  try {
    tempDescriptor = openSync(temporaryPath, 'wx');
    const openedStats = fstatSync(tempDescriptor);
    if (!openedStats.isFile()) {
      throw new Error('Temporary registry file is not a regular file.');
    }
    tempIdentity = {dev: openedStats.dev, ino: openedStats.ino};
    options.testHooks?.afterTempOpen?.();

    writeFileSync(tempDescriptor, options.content, 'utf8');
    fsyncSync(tempDescriptor);
    closeSync(tempDescriptor);
    tempDescriptor = undefined;
    const tempStats = lstatSync(temporaryPath);
    if (
      tempStats.isSymbolicLink() ||
      !tempStats.isFile() ||
      tempStats.dev !== tempIdentity.dev ||
      tempStats.ino !== tempIdentity.ino
    ) {
      throw new Error('Temporary registry file identity changed.');
    }

    const beforeCommit = readGeneratedRegistrySnapshot(filePath);
    if (!snapshotsMatch(options.expectedCurrent, beforeCommit)) {
      throw new Error(
        'Generated registry changed concurrently; refusing to overwrite.',
      );
    }
    const beforeParent = readParentIdentity(directory);
    if (
      !beforeParent ||
      beforeParent.dev !== parent.dev ||
      beforeParent.ino !== parent.ino ||
      !samePath(beforeParent.realPath, parent.realPath)
    ) {
      throw new Error('Generated registry directory identity changed.');
    }

    try {
      renameSync(temporaryPath, filePath);
    } catch {
      throw new Error('Could not commit generated registry safely.');
    }
    const renamedIdentity = tempIdentity;
    tempIdentity = null;

    try {
      options.testHooks?.afterRename?.();
      const next = readGeneratedRegistrySnapshot(filePath);
      if (
        !next.exists ||
        next.dev !== renamedIdentity.dev ||
        next.ino !== renamedIdentity.ino ||
        next.content !== options.content ||
        next.hash !== expectedHash
      ) {
        throw new Error('Generated registry verification failed after write.');
      }
      return {wrote: true, previous: options.expectedCurrent, snapshot: next};
    } catch (verificationError) {
      const detail = describeSafeError(
        verificationError,
        'post-write verification failed',
      );
      const afterFailure = readRegistrySnapshotSafe(filePath);
      const provenOwned =
        afterFailure !== null &&
        afterFailure.exists &&
        afterFailure.dev === renamedIdentity.dev &&
        afterFailure.ino === renamedIdentity.ino &&
        afterFailure.content === options.content &&
        afterFailure.hash === expectedHash;
      if (!provenOwned) {
        throw new GeneratedRegistryWriteError(
          `Generated registry verification failed after write (${detail}); destination is not verifiably this operation's file, so registry state is uncertain and manual recovery may be required.`,
          {restoredPrevious: false, recoveryRequired: true},
        );
      }

      if (!options.expectedCurrent.exists) {
        try {
          const confirmation = readGeneratedRegistrySnapshot(filePath);
          if (
            !confirmation.exists ||
            confirmation.dev !== renamedIdentity.dev ||
            confirmation.ino !== renamedIdentity.ino ||
            confirmation.content !== options.content ||
            confirmation.hash !== expectedHash
          ) {
            throw new Error('Registry changed during cleanup.');
          }
          unlinkSync(filePath);
          const afterRemoval = readGeneratedRegistrySnapshot(filePath);
          if (afterRemoval.exists) {
            throw new Error('Registry cleanup verification failed.');
          }
        } catch {
          throw new GeneratedRegistryWriteError(
            'Generated registry verification failed after write and the newly created registry could not be safely removed; manual recovery may be required.',
            {restoredPrevious: false, recoveryRequired: true},
          );
        }
        throw new GeneratedRegistryWriteError(
          'Generated registry verification failed after write; previous absence was restored.',
          {restoredPrevious: true, recoveryRequired: false},
        );
      }

      if (options.expectedCurrent.content === null) {
        throw new GeneratedRegistryWriteError(
          'Generated registry verification failed after write and the previous content is unavailable; manual recovery may be required.',
          {restoredPrevious: false, recoveryRequired: true},
        );
      }

      let restored: RegistryWriteResult;
      try {
        restored = writeGeneratedRegistryAtomically({
          filePath,
          expectedCurrent: afterFailure as GeneratedRegistrySnapshot,
          content: options.expectedCurrent.content,
        });
      } catch {
        throw new GeneratedRegistryWriteError(
          'Generated registry verification failed after write and previous registry restoration failed; manual recovery may be required.',
          {restoredPrevious: false, recoveryRequired: true},
        );
      }
      if (!snapshotsContentMatch(options.expectedCurrent, restored.snapshot)) {
        throw new GeneratedRegistryWriteError(
          'Generated registry verification failed after write and restored content did not verify; manual recovery may be required.',
          {restoredPrevious: false, recoveryRequired: true},
        );
      }
      throw new GeneratedRegistryWriteError(
        'Generated registry verification failed after write; previous registry content was restored.',
        {restoredPrevious: true, recoveryRequired: false},
      );
    }
  } catch (error) {
    if (tempDescriptor !== undefined) {
      try {
        closeSync(tempDescriptor);
      } catch {
        // Preserve the original failure.
      }
    }
    if (tempIdentity) {
      cleanupOwnedTempFile(temporaryPath, tempIdentity);
    }
    if (error instanceof GeneratedRegistryWriteError) {
      throw error;
    }
    throw new Error(
      describeSafeError(error, 'Could not write generated registry safely'),
    );
  }
};

/**
 * Filesystem-driven project registry sync. Never imports the generated or
 * runtime registry, so a stale or broken generated file can always be repaired.
 * In --check mode no filesystem writes are performed.
 */
export const syncProjectsRegistry = async (
  options: SyncProjectsOptions = {},
): Promise<SyncProjectsResult> => {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const generatedFilePath = options.generatedFilePath
    ? path.resolve(options.generatedFilePath)
    : path.join(rootDir, GENERATED_PROJECTS_RELATIVE_PATH);
  const check = options.check === true;
  const strict = options.strict === true;
  const quiet = options.quiet === true;

  let discovery: ProjectDiscoveryResult;
  try {
    discovery = await discoverProjects(rootDir);
  } catch (error) {
    throw new Error(
      describeSafeError(error, 'Project discovery failed safely'),
    );
  }
  const generatedSource = generateProjectsRegistrySource(discovery);
  const invalidProjects = discovery.invalid.map((invalid) => ({
    ...invalid,
    errors: invalid.errors.map((error) =>
      sanitizeErrorMessage(
        error,
        'Project validation failed with a sanitized filesystem error',
      ),
    ),
  }));

  for (const invalid of invalidProjects) {
    console.error(`Invalid project "${invalid.slug}":`);
    for (const error of invalid.errors) {
      console.error(`  - ${error}`);
    }
  }

  const existingSnapshot = readGeneratedRegistrySnapshot(generatedFilePath);
  const existingSource = existingSnapshot.exists
    ? existingSnapshot.content
    : null;
  const stale = existingSource !== generatedSource;
  const relativeGeneratedPath =
    path.relative(rootDir, generatedFilePath).split(path.sep).join('/') ||
    generatedFilePath;

  const exitCode = decideSyncExitCode({
    validProjectCount: discovery.valid.length,
    invalidProjectCount: discovery.invalid.length,
    registryStale: stale,
    strict,
    check,
  });

  let wrote = false;

  if (check) {
    if (stale) {
      console.error(
        `Project registry is out of date: ${relativeGeneratedPath}. Run "npm run sync" to update it.`,
      );
    } else if (discovery.invalid.length > 0) {
      console.error(
        `Project registry check failed: ${discovery.invalid.length} invalid project(s).`,
      );
    } else if (discovery.valid.length === 0) {
      console.error('Project registry check failed: no valid projects found.');
    } else if (!quiet) {
      console.log(`Project registry is up to date: ${relativeGeneratedPath}`);
    }
  } else {
    if (stale) {
      writeGeneratedRegistryAtomically({
        filePath: generatedFilePath,
        expectedCurrent: existingSnapshot,
        content: generatedSource,
      });
      wrote = true;
      if (!quiet) {
        console.log(
          `Updated ${relativeGeneratedPath} with ${discovery.valid.length} project(s).`,
        );
      }
    } else if (!quiet) {
      console.log(
        `Project registry is already up to date: ${relativeGeneratedPath}`,
      );
    }

    if (strict && discovery.invalid.length > 0) {
      console.error(
        `Strict mode failed: ${discovery.invalid.length} invalid project(s).`,
      );
    } else if (discovery.valid.length === 0) {
      console.error('Sync failed: no valid projects found.');
    }
  }

  return {
    exitCode,
    generatedFilePath,
    generatedSource,
    stale,
    wrote,
    validSlugs: discovery.valid.map((project) => project.slug),
    invalidProjects,
  };
};

const parseCliOptions = (args: readonly string[]): SyncProjectsOptions => {
  const options: SyncProjectsOptions = {};
  for (const arg of args) {
    if (arg === '--check') {
      options.check = true;
    } else if (arg === '--strict') {
      options.strict = true;
    } else if (arg === '--quiet') {
      options.quiet = true;
    } else {
      throw new Error(`Unknown option "${arg}".`);
    }
  }
  return options;
};

const runCli = async (): Promise<number> => {
  let options: SyncProjectsOptions;
  try {
    options = parseCliOptions(process.argv.slice(2));
  } catch (error) {
    console.error(describeSafeError(error, 'Invalid sync option'));
    console.error('Usage: npm run sync -- [--check] [--strict] [--quiet]');
    return 1;
  }

  const result = await syncProjectsRegistry(options);
  return result.exitCode;
};

const isDirectExecution = (): boolean => {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  const entryUrl = pathToFileURL(path.resolve(entry)).href;
  return process.platform === 'win32'
    ? entryUrl.toLowerCase() === import.meta.url.toLowerCase()
    : entryUrl === import.meta.url;
};

if (isDirectExecution()) {
  runCli().then(
    (exitCode) => {
      process.exitCode = exitCode;
    },
    (error: unknown) => {
      console.error(
        `Project registry sync failed: ${describeSafeError(
          error,
          'filesystem error',
        )}`,
      );
      process.exitCode = 1;
    },
  );
}
