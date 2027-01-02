import {createHash, randomBytes} from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import type {
  StudioDocument,
  StudioDocumentContent,
} from '../shared/studio-document';
import {isValidStudioSlug} from '../shared/slug';
import {
  loadStudioDocumentProjectContext,
  validateStudioDocumentContentForProject,
  validateStudioDocumentForProject,
  type StudioDocumentProjectContext,
  type StudioDocumentValidationIssue,
} from './studio-document-validation';

export const STUDIO_DOCUMENT_FILE_NAME = 'studio.json';
export const MAX_STUDIO_DOCUMENT_REVISION = 2147483647;
export const STUDIO_DOCUMENT_HASH_PATTERN = /^[0-9a-f]{64}$/;

export type StudioStoreIssue = StudioDocumentValidationIssue;

export type StudioDocumentSnapshot = {
  readonly slug: string;
  readonly relativePath: string;
  readonly filePath: string;
  readonly exists: boolean;
  readonly content: string | null;
  readonly hash: string | null;
  readonly revision: number | null;
  readonly document: StudioDocument | null;
};

export type StudioDocumentConflict = {
  readonly expectedRevision: number | null;
  readonly currentRevision: number | null;
  readonly expectedHash: string | null;
  readonly currentHash: string | null;
};

export type StudioDocumentReadResult =
  | {
      readonly ok: true;
      readonly snapshot: StudioDocumentSnapshot;
      readonly errors: readonly [];
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly errors: readonly StudioStoreIssue[];
    };

export type StudioDocumentWriteTestHooks = {
  readonly afterTempOpen?: () => void;
  readonly afterRename?: () => void;
};

export type WriteStudioDocumentOptions = {
  readonly rootDir: string;
  readonly slug: string;
  readonly content: unknown;
  /** `null` is create-only. A numeric revision must match the current file. */
  readonly expectedRevision: number | null;
  /** Optional SHA-256 hex digest of the exact current file content. */
  readonly expectedHash?: string;
  readonly testHooks?: StudioDocumentWriteTestHooks;
};

export type StudioDocumentWriteResult =
  | {
      readonly ok: true;
      readonly created: boolean;
      readonly previous: StudioDocumentSnapshot;
      readonly document: StudioDocument;
      readonly snapshot: StudioDocumentSnapshot;
      readonly errors: readonly [];
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly errors: readonly StudioStoreIssue[];
      readonly conflict?: StudioDocumentConflict;
      readonly restoredPrevious?: boolean;
      readonly recoveryRequired?: boolean;
    };

type VerifiedDirectory = {
  readonly path: string;
  readonly realPath: string;
  readonly dev: number;
  readonly ino: number;
};

type DirectoryChain = {
  readonly slug: string;
  readonly relativePath: string;
  readonly targetPath: string;
  readonly root: VerifiedDirectory;
  readonly projects: VerifiedDirectory;
  readonly project: VerifiedDirectory;
};

type RawTargetSnapshot = {
  readonly slug: string;
  readonly relativePath: string;
  readonly filePath: string;
  readonly exists: boolean;
  readonly content: string | null;
  readonly hash: string | null;
  readonly dev: number | null;
  readonly ino: number | null;
  readonly parentDev: number | null;
  readonly parentIno: number | null;
  readonly parentRealPath: string | null;
};

type InternalDocumentSnapshot = RawTargetSnapshot & {
  readonly revision: number | null;
  readonly document: StudioDocument | null;
};

type CommitSerializedDocumentOptions = {
  readonly chain: DirectoryChain;
  readonly context: StudioDocumentProjectContext;
  readonly expectedCurrent: RawTargetSnapshot;
  readonly content: string;
  readonly expectedHash: string;
  readonly testHooks?: StudioDocumentWriteTestHooks;
  readonly allowRestore: boolean;
};

type StudioStoreFailureFields = {
  readonly code: string;
  readonly errors?: readonly StudioStoreIssue[];
  readonly message?: string;
  readonly conflict?: StudioDocumentConflict;
  readonly restoredPrevious?: boolean;
  readonly recoveryRequired?: boolean;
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

const hasSameIdentity = (
  expected: {readonly dev: number; readonly ino: number},
  stats: {readonly dev: number; readonly ino: number},
): boolean => {
  return expected.dev === stats.dev && expected.ino === stats.ino;
};

const describeFilesystemError = (
  error: unknown,
  fallback: string,
): string => {
  if (error !== null && typeof error === 'object') {
    const code = (error as {readonly code?: unknown}).code;
    if (
      typeof code === 'string' &&
      /^E[A-Z0-9_]{2,63}$/.test(code)
    ) {
      return `${fallback} (${code}).`;
    }
  }
  return `${fallback}.`;
};

const issue = (
  code: string,
  message: string,
  issuePath?: string,
): StudioStoreIssue => {
  return {
    code,
    message,
    ...(issuePath !== undefined ? {path: issuePath} : {}),
  };
};

class StudioStoreOperationError extends Error {
  readonly code: string;
  readonly errors: readonly StudioStoreIssue[];
  readonly conflict: StudioDocumentConflict | undefined;
  readonly restoredPrevious: boolean | undefined;
  readonly recoveryRequired: boolean | undefined;

  constructor(fields: StudioStoreFailureFields) {
    const errors =
      fields.errors && fields.errors.length > 0
        ? fields.errors
        : [
            issue(
              fields.code,
              fields.message ?? 'Studio document operation failed safely.',
            ),
          ];
    super(errors[0]?.message ?? 'Studio document operation failed safely.');
    this.name = 'StudioStoreOperationError';
    this.code = fields.code;
    this.errors = errors;
    this.conflict = fields.conflict;
    this.restoredPrevious = fields.restoredPrevious;
    this.recoveryRequired = fields.recoveryRequired;
  }
}

const validationFailure = (
  errors: readonly StudioStoreIssue[],
  fallbackCode = 'STUDIO_DOCUMENT_INVALID',
): StudioStoreOperationError => {
  return new StudioStoreOperationError({
    code: errors[0]?.code ?? fallbackCode,
    errors,
  });
};

const operationFailure = (
  code: string,
  message: string,
  details: Omit<StudioStoreFailureFields, 'code' | 'message' | 'errors'> = {},
): StudioStoreOperationError => {
  return new StudioStoreOperationError({
    code,
    message,
    errors: [issue(code, message)],
    ...details,
  });
};

const toPublicSnapshot = (
  snapshot: InternalDocumentSnapshot,
): StudioDocumentSnapshot => {
  return {
    slug: snapshot.slug,
    relativePath: snapshot.relativePath,
    filePath: snapshot.filePath,
    exists: snapshot.exists,
    content: snapshot.content,
    hash: snapshot.hash,
    revision: snapshot.revision,
    document: snapshot.document,
  };
};

const toAbsentDocumentSnapshot = (
  raw: RawTargetSnapshot,
): InternalDocumentSnapshot => {
  return {...raw, revision: null, document: null};
};

const resolveRootDirectory = (rootDir: string): VerifiedDirectory => {
  const resolvedRoot = path.resolve(rootDir);
  let realRoot: string;
  try {
    realRoot = realpathSync(resolvedRoot);
  } catch (error) {
    throw operationFailure(
      'STUDIO_ROOT_UNAVAILABLE',
      describeFilesystemError(error, 'Project root could not be resolved'),
    );
  }

  let stats: Stats;
  try {
    stats = statSync(realRoot);
  } catch (error) {
    throw operationFailure(
      'STUDIO_ROOT_UNAVAILABLE',
      describeFilesystemError(error, 'Project root could not be inspected'),
    );
  }
  if (!stats.isDirectory()) {
    throw operationFailure(
      'STUDIO_ROOT_UNAVAILABLE',
      'Project root must be a directory.',
    );
  }

  return {
    path: realRoot,
    realPath: realRoot,
    dev: stats.dev,
    ino: stats.ino,
  };
};

const readChildDirectory = (
  parent: VerifiedDirectory,
  childName: string,
  label: string,
  missingCode: string,
): VerifiedDirectory => {
  const childPath = path.join(parent.path, childName);
  let stats: Stats;
  try {
    stats = lstatSync(childPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw operationFailure(
        missingCode,
        missingCode === 'PROJECT_NOT_FOUND'
          ? 'Project was not found.'
          : `${label} does not exist.`,
      );
    }
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      describeFilesystemError(error, `${label} could not be inspected`),
    );
  }

  if (stats.isSymbolicLink()) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      `${label} must not be a symbolic link.`,
    );
  }
  if (!stats.isDirectory()) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      `${label} must be a directory.`,
    );
  }

  let realPath: string;
  try {
    realPath = realpathSync(childPath);
  } catch (error) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      describeFilesystemError(error, `${label} could not be resolved`),
    );
  }
  if (
    !isContainedPath(parent.realPath, realPath) ||
    !samePath(path.dirname(realPath), parent.realPath)
  ) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      `${label} resolves outside its parent directory.`,
    );
  }

  return {
    path: childPath,
    realPath,
    dev: stats.dev,
    ino: stats.ino,
  };
};

const resolveSafeTarget = (
  rootDir: string,
  slug: string,
): DirectoryChain => {
  if (!isValidStudioSlug(slug)) {
    throw new StudioStoreOperationError({
      code: 'INVALID_SLUG',
      errors: [issue('INVALID_SLUG', 'The project slug is not valid.', 'slug')],
    });
  }

  const root = resolveRootDirectory(rootDir);
  const projects = readChildDirectory(
    root,
    'projects',
    'Projects directory',
    'PROJECT_NOT_FOUND',
  );
  const project = readChildDirectory(
    projects,
    slug,
    `Project directory "${slug}"`,
    'PROJECT_NOT_FOUND',
  );
  const targetPath = path.join(project.path, STUDIO_DOCUMENT_FILE_NAME);
  if (!samePath(path.dirname(targetPath), project.path)) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      'Studio document target resolves outside the project directory.',
    );
  }

  return {
    slug,
    relativePath: `projects/${slug}/${STUDIO_DOCUMENT_FILE_NAME}`,
    targetPath,
    root,
    projects,
    project,
  };
};

const verifyDirectory = (
  directory: VerifiedDirectory,
  label: string,
  expectedParent?: VerifiedDirectory,
): void => {
  let stats: Stats;
  try {
    stats = lstatSync(directory.path);
  } catch (error) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      describeFilesystemError(error, `${label} could not be verified`),
    );
  }
  if (stats.isSymbolicLink()) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      `${label} must not be a symbolic link.`,
    );
  }
  if (!stats.isDirectory()) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      `${label} must be a directory.`,
    );
  }
  if (!hasSameIdentity(directory, stats)) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      `${label} identity changed.`,
    );
  }

  let currentRealPath: string;
  try {
    currentRealPath = realpathSync(directory.path);
  } catch (error) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      describeFilesystemError(error, `${label} could not be resolved`),
    );
  }
  if (!samePath(currentRealPath, directory.realPath)) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      `${label} real path changed.`,
    );
  }
  if (expectedParent) {
    if (
      !isContainedPath(expectedParent.realPath, currentRealPath) ||
      !samePath(path.dirname(currentRealPath), expectedParent.realPath)
    ) {
      throw operationFailure(
        'STUDIO_TARGET_UNSAFE',
        `${label} resolves outside its parent directory.`,
      );
    }
  }
};

const verifyDirectoryChain = (chain: DirectoryChain): void => {
  verifyDirectory(chain.root, 'Project root');
  verifyDirectory(chain.projects, 'Projects directory', chain.root);
  verifyDirectory(chain.project, 'Project directory', chain.projects);
};

const readTargetSnapshotRaw = (
  chain: DirectoryChain,
): RawTargetSnapshot => {
  verifyDirectoryChain(chain);

  const base = {
    slug: chain.slug,
    relativePath: chain.relativePath,
    filePath: chain.targetPath,
    parentDev: chain.project.dev,
    parentIno: chain.project.ino,
    parentRealPath: chain.project.realPath,
  };

  let pathStats: Stats;
  try {
    pathStats = lstatSync(chain.targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      verifyDirectoryChain(chain);
      return {
        ...base,
        exists: false,
        content: null,
        hash: null,
        dev: null,
        ino: null,
      };
    }
    throw operationFailure(
      'STUDIO_DOCUMENT_READ_FAILED',
      describeFilesystemError(error, 'Studio document could not be inspected'),
    );
  }

  if (pathStats.isSymbolicLink()) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      'Studio document target must not be a symbolic link.',
    );
  }
  if (!pathStats.isFile()) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      'Studio document target must be a regular file.',
    );
  }

  let realFilePath: string;
  try {
    realFilePath = realpathSync(chain.targetPath);
  } catch (error) {
    throw operationFailure(
      'STUDIO_DOCUMENT_READ_FAILED',
      describeFilesystemError(error, 'Studio document could not be resolved'),
    );
  }
  if (
    !isContainedPath(chain.project.realPath, realFilePath) ||
    !samePath(path.dirname(realFilePath), chain.project.realPath)
  ) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      'Studio document target resolves outside the project directory.',
    );
  }

  const noFollowFlag =
    typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  let descriptor: number;
  try {
    descriptor = openSync(
      chain.targetPath,
      constants.O_RDONLY | noFollowFlag,
    );
  } catch (error) {
    throw operationFailure(
      'STUDIO_DOCUMENT_READ_FAILED',
      describeFilesystemError(error, 'Studio document could not be opened safely'),
    );
  }

  let content: string;
  let openedStats: Stats;
  try {
    try {
      openedStats = fstatSync(descriptor);
    } catch (error) {
      throw operationFailure(
        'STUDIO_DOCUMENT_READ_FAILED',
        describeFilesystemError(error, 'Studio document could not be verified'),
      );
    }
    if (
      !openedStats.isFile() ||
      !hasSameIdentity(
        {dev: pathStats.dev, ino: pathStats.ino},
        openedStats,
      )
    ) {
      throw operationFailure(
        'STUDIO_TARGET_UNSAFE',
        'Studio document changed while opening.',
      );
    }
    try {
      content = readFileSync(descriptor, 'utf8');
    } catch (error) {
      throw operationFailure(
        'STUDIO_DOCUMENT_READ_FAILED',
        describeFilesystemError(error, 'Studio document could not be read safely'),
      );
    }
  } finally {
    try {
      closeSync(descriptor);
    } catch {
      // Preserve the read or verification result.
    }
  }

  let currentStats: Stats;
  try {
    currentStats = lstatSync(chain.targetPath);
  } catch (error) {
    throw operationFailure(
      'STUDIO_DOCUMENT_READ_FAILED',
      describeFilesystemError(error, 'Studio document could not be verified'),
    );
  }
  if (
    currentStats.isSymbolicLink() ||
    !currentStats.isFile() ||
    !hasSameIdentity(
      {dev: openedStats.dev, ino: openedStats.ino},
      currentStats,
    )
  ) {
    throw operationFailure(
      'STUDIO_DOCUMENT_READ_FAILED',
      'Studio document changed while reading.',
    );
  }

  let currentRealFilePath: string;
  try {
    currentRealFilePath = realpathSync(chain.targetPath);
  } catch (error) {
    throw operationFailure(
      'STUDIO_DOCUMENT_READ_FAILED',
      describeFilesystemError(error, 'Studio document could not be re-verified'),
    );
  }
  if (
    !samePath(currentRealFilePath, realFilePath) ||
    !isContainedPath(chain.project.realPath, currentRealFilePath) ||
    !samePath(path.dirname(currentRealFilePath), chain.project.realPath)
  ) {
    throw operationFailure(
      'STUDIO_TARGET_UNSAFE',
      'Studio document target changed while reading.',
    );
  }

  verifyDirectoryChain(chain);

  return {
    ...base,
    exists: true,
    content,
    hash: sha256Hex(content),
    dev: openedStats.dev,
    ino: openedStats.ino,
  };
};

const readTargetDocumentSnapshot = (
  chain: DirectoryChain,
  context: StudioDocumentProjectContext,
): InternalDocumentSnapshot => {
  const raw = readTargetSnapshotRaw(chain);
  if (!raw.exists) {
    return toAbsentDocumentSnapshot(raw);
  }
  if (raw.content === null) {
    throw operationFailure(
      'STUDIO_DOCUMENT_INVALID',
      'Studio document content is unavailable.',
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.content) as unknown;
  } catch {
    throw operationFailure(
      'STUDIO_DOCUMENT_INVALID',
      'studio.json does not contain valid JSON.',
    );
  }

  const validation = validateStudioDocumentForProject(parsed, context);
  if (!validation.valid) {
    throw validationFailure(validation.errors);
  }

  return {
    ...raw,
    revision: validation.document.revision,
    document: validation.document,
  };
};

const tryReadDocumentSnapshot = (
  chain: DirectoryChain,
  context: StudioDocumentProjectContext,
): InternalDocumentSnapshot | null => {
  try {
    return readTargetDocumentSnapshot(chain, context);
  } catch {
    return null;
  }
};

const snapshotsMatch = (
  expected: RawTargetSnapshot,
  actual: RawTargetSnapshot,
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

const concurrentChangeFailure = (
  chain: DirectoryChain,
  context: StudioDocumentProjectContext,
  expected: RawTargetSnapshot,
  actual: RawTargetSnapshot,
): StudioStoreOperationError => {
  const actualDocumentSnapshot = actual.exists
    ? tryReadDocumentSnapshot(chain, context)
    : null;
  const expectedWithRevision = expected as RawTargetSnapshot & {
    readonly revision?: unknown;
  };
  const expectedRevision =
    typeof expectedWithRevision.revision === 'number'
      ? expectedWithRevision.revision
      : null;

  return operationFailure(
    'REVISION_CONFLICT',
    'Studio document changed concurrently; refusing to overwrite.',
    {
      conflict: {
        expectedRevision,
        currentRevision: actualDocumentSnapshot?.revision ?? null,
        expectedHash: expected.exists ? expected.hash : null,
        currentHash: actual.exists ? actual.hash : null,
      },
    },
  );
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

const commitSerializedDocument = (
  options: CommitSerializedDocumentOptions,
): RawTargetSnapshot => {
  const {chain, context, expectedCurrent, content, expectedHash} = options;

  verifyDirectoryChain(chain);
  const initial = readTargetSnapshotRaw(chain);
  if (!snapshotsMatch(expectedCurrent, initial)) {
    throw concurrentChangeFailure(chain, context, expectedCurrent, initial);
  }

  const temporaryPath = path.join(
    chain.project.path,
    `.${STUDIO_DOCUMENT_FILE_NAME}.${randomBytes(16).toString('hex')}.tmp`,
  );
  let descriptor: number | undefined;
  let tempIdentity: {dev: number; ino: number} | null = null;

  try {
    try {
      verifyDirectoryChain(chain);
      descriptor = openSync(temporaryPath, 'wx');
      const openedStats = fstatSync(descriptor);
      if (!openedStats.isFile()) {
        throw operationFailure(
          'STUDIO_DOCUMENT_WRITE_FAILED',
          'Temporary Studio document is not a regular file.',
        );
      }
      tempIdentity = {dev: openedStats.dev, ino: openedStats.ino};
      options.testHooks?.afterTempOpen?.();
      writeFileSync(descriptor, content, 'utf8');
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;

      const tempStats = lstatSync(temporaryPath);
      if (
        tempStats.isSymbolicLink() ||
        !tempStats.isFile() ||
        !hasSameIdentity(tempIdentity, tempStats)
      ) {
        throw operationFailure(
          'STUDIO_DOCUMENT_WRITE_FAILED',
          'Temporary Studio document identity changed.',
        );
      }
    } catch (error) {
      if (error instanceof StudioStoreOperationError) {
        throw error;
      }
      throw operationFailure(
        'STUDIO_DOCUMENT_WRITE_FAILED',
        describeFilesystemError(error, 'Could not write Studio document safely'),
      );
    }

    verifyDirectoryChain(chain);
    const beforeCommit = readTargetSnapshotRaw(chain);
    if (!snapshotsMatch(expectedCurrent, beforeCommit)) {
      throw concurrentChangeFailure(chain, context, expectedCurrent, beforeCommit);
    }
    verifyDirectoryChain(chain);

    try {
      renameSync(temporaryPath, chain.targetPath);
    } catch (error) {
      throw operationFailure(
        'STUDIO_DOCUMENT_WRITE_FAILED',
        describeFilesystemError(error, 'Could not commit Studio document safely'),
      );
    }

    const renamedIdentity = tempIdentity;
    tempIdentity = null;

    try {
      options.testHooks?.afterRename?.();
      verifyDirectoryChain(chain);
      const next = readTargetSnapshotRaw(chain);
      if (
        !next.exists ||
        next.dev !== renamedIdentity.dev ||
        next.ino !== renamedIdentity.ino ||
        next.content !== content ||
        next.hash !== expectedHash
      ) {
        throw operationFailure(
          'STUDIO_DOCUMENT_VERIFICATION_FAILED',
          'Studio document verification failed after write.',
        );
      }
      return next;
    } catch (verificationError) {
      if (!options.allowRestore) {
        throw operationFailure(
          'STUDIO_DOCUMENT_RECOVERY_REQUIRED',
          'Studio document verification failed after write; manual recovery may be required.',
          {restoredPrevious: false, recoveryRequired: true},
        );
      }

      const verificationMessage =
        verificationError instanceof Error
          ? verificationError.message
          : 'post-write verification failed';
      const rawAfterFailure = (() => {
        try {
          return readTargetSnapshotRaw(chain);
        } catch {
          return null;
        }
      })();
      const provenOwned =
        rawAfterFailure !== null &&
        rawAfterFailure.exists &&
        rawAfterFailure.dev === renamedIdentity.dev &&
        rawAfterFailure.ino === renamedIdentity.ino &&
        rawAfterFailure.content === content &&
        rawAfterFailure.hash === expectedHash;

      if (!provenOwned) {
        throw operationFailure(
          'STUDIO_DOCUMENT_RECOVERY_REQUIRED',
          `${verificationMessage} The destination is not verifiably this operation's file, so Studio document state is uncertain and manual recovery may be required.`,
          {restoredPrevious: false, recoveryRequired: true},
        );
      }

      if (!expectedCurrent.exists) {
        try {
          verifyDirectoryChain(chain);
          const confirmation = readTargetSnapshotRaw(chain);
          if (
            !confirmation.exists ||
            confirmation.dev !== renamedIdentity.dev ||
            confirmation.ino !== renamedIdentity.ino ||
            confirmation.content !== content ||
            confirmation.hash !== expectedHash
          ) {
            throw new Error('Studio document changed during cleanup.');
          }
          unlinkSync(chain.targetPath);
          const afterRemoval = readTargetSnapshotRaw(chain);
          if (afterRemoval.exists) {
            throw new Error('Studio document cleanup verification failed.');
          }
        } catch {
          throw operationFailure(
            'STUDIO_DOCUMENT_RECOVERY_REQUIRED',
            'Studio document verification failed after write and the newly created file could not be safely removed; manual recovery may be required.',
            {restoredPrevious: false, recoveryRequired: true},
          );
        }
        throw operationFailure(
          'STUDIO_DOCUMENT_VERIFICATION_FAILED',
          'Studio document verification failed after write; previous absence was restored.',
          {restoredPrevious: true, recoveryRequired: false},
        );
      }

      if (
        expectedCurrent.content === null ||
        expectedCurrent.hash === null
      ) {
        throw operationFailure(
          'STUDIO_DOCUMENT_RECOVERY_REQUIRED',
          'Studio document verification failed after write and previous content is unavailable; manual recovery may be required.',
          {restoredPrevious: false, recoveryRequired: true},
        );
      }

      try {
        const restored = commitSerializedDocument({
          chain,
          context,
          expectedCurrent: rawAfterFailure,
          content: expectedCurrent.content,
          expectedHash: expectedCurrent.hash,
          allowRestore: false,
        });
        if (
          !restored.exists ||
          restored.content !== expectedCurrent.content ||
          restored.hash !== expectedCurrent.hash
        ) {
          throw new Error('Restored Studio document did not verify.');
        }
      } catch {
        throw operationFailure(
          'STUDIO_DOCUMENT_RECOVERY_REQUIRED',
          'Studio document verification failed after write and previous content restoration failed; manual recovery may be required.',
          {restoredPrevious: false, recoveryRequired: true},
        );
      }

      throw operationFailure(
        'STUDIO_DOCUMENT_VERIFICATION_FAILED',
        'Studio document verification failed after write; previous content was restored.',
        {restoredPrevious: true, recoveryRequired: false},
      );
    }
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the original failure.
      }
    }
    if (tempIdentity !== null) {
      cleanupOwnedTempFile(temporaryPath, tempIdentity);
    }
    if (error instanceof StudioStoreOperationError) {
      throw error;
    }
    throw operationFailure(
      'STUDIO_DOCUMENT_WRITE_FAILED',
      describeFilesystemError(error, 'Could not write Studio document safely'),
    );
  }
};

const readFailureResult = (
  error: unknown,
): StudioDocumentReadResult => {
  if (error instanceof StudioStoreOperationError) {
    return {ok: false, code: error.code, errors: error.errors};
  }
  const fallback = issue(
    'STUDIO_DOCUMENT_READ_FAILED',
    'Studio document could not be read safely.',
  );
  return {ok: false, code: fallback.code, errors: [fallback]};
};

const writeFailureResult = (
  error: unknown,
): StudioDocumentWriteResult => {
  if (error instanceof StudioStoreOperationError) {
    return {
      ok: false,
      code: error.code,
      errors: error.errors,
      ...(error.conflict !== undefined ? {conflict: error.conflict} : {}),
      ...(error.restoredPrevious !== undefined
        ? {restoredPrevious: error.restoredPrevious}
        : {}),
      ...(error.recoveryRequired !== undefined
        ? {recoveryRequired: error.recoveryRequired}
        : {}),
    };
  }
  const fallback = issue(
    'STUDIO_DOCUMENT_WRITE_FAILED',
    'Studio document could not be written safely.',
  );
  return {ok: false, code: fallback.code, errors: [fallback]};
};

let writeQueue: Promise<void> = Promise.resolve();

const withWriteLock = async <T>(operation: () => Promise<T>): Promise<T> => {
  let release: (() => void) | undefined;
  const previous = writeQueue;
  writeQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await operation();
  } finally {
    release?.();
  }
};

const validateExpectedWriteControls = (
  options: WriteStudioDocumentOptions,
): void => {
  if (
    options.expectedRevision !== null &&
    (typeof options.expectedRevision !== 'number' ||
      !Number.isInteger(options.expectedRevision) ||
      options.expectedRevision < 1 ||
      options.expectedRevision > MAX_STUDIO_DOCUMENT_REVISION)
  ) {
    throw operationFailure(
      'INVALID_EXPECTED_REVISION',
      `expectedRevision must be null or an integer between 1 and ${MAX_STUDIO_DOCUMENT_REVISION}.`,
    );
  }
  if (
    options.expectedHash !== undefined &&
    (typeof options.expectedHash !== 'string' ||
      !STUDIO_DOCUMENT_HASH_PATTERN.test(options.expectedHash))
  ) {
    throw operationFailure(
      'INVALID_EXPECTED_HASH',
      'expectedHash must be a lowercase SHA-256 hex digest.',
    );
  }
  if (options.expectedRevision === null && options.expectedHash !== undefined) {
    throw operationFailure(
      'INVALID_EXPECTED_HASH',
      'expectedHash cannot be used with create-only expectedRevision null.',
    );
  }
};

const makeConflict = (
  expectedRevision: number | null,
  expectedHash: string | null,
  current: InternalDocumentSnapshot,
): StudioDocumentConflict => {
  return {
    expectedRevision,
    currentRevision: current.revision,
    expectedHash,
    currentHash: current.hash,
  };
};

const makePersistedDocument = (
  content: StudioDocumentContent,
  revision: number,
): StudioDocument => {
  return {
    schemaVersion: content.schemaVersion,
    kind: content.kind,
    projectSlug: content.projectSlug,
    revision,
    durationInFrames: content.durationInFrames,
    scenes: content.scenes,
    tracks: content.tracks,
    clips: content.clips,
    overlays: content.overlays,
    transitions: content.transitions,
    audio: content.audio,
    ...(content.voiceovers !== undefined
      ? {voiceovers: content.voiceovers}
      : {}),
    ...(content.imagePlans !== undefined
      ? {imagePlans: content.imagePlans}
      : {}),
  };
};

const writeStudioDocumentLocked = async (
  options: WriteStudioDocumentOptions,
): Promise<StudioDocumentWriteResult> => {
  validateExpectedWriteControls(options);

  const chain = resolveSafeTarget(options.rootDir, options.slug);
  const contextResult = await loadStudioDocumentProjectContext(
    chain.root.path,
    chain.slug,
  );
  if (!contextResult.valid) {
    throw validationFailure(contextResult.errors);
  }
  const context = contextResult.context;

  const contentResult = validateStudioDocumentContentForProject(
    options.content,
    context,
  );
  if (!contentResult.valid) {
    throw validationFailure(contentResult.errors);
  }

  verifyDirectoryChain(chain);
  const current = readTargetDocumentSnapshot(chain, context);
  const expectedRevision = options.expectedRevision;
  const requestedHash = options.expectedHash ?? null;

  if (expectedRevision === null) {
    if (current.exists) {
      throw operationFailure(
        'REVISION_CONFLICT',
        'Studio document already exists; expectedRevision null is create-only.',
        {conflict: makeConflict(expectedRevision, requestedHash, current)},
      );
    }
  } else {
    if (!current.exists) {
      throw operationFailure(
        'REVISION_CONFLICT',
        `Studio document does not exist; expected revision ${expectedRevision} cannot be matched.`,
        {conflict: makeConflict(expectedRevision, requestedHash, current)},
      );
    }
    if (current.revision !== expectedRevision) {
      throw operationFailure(
        'REVISION_CONFLICT',
        `Studio document revision ${String(current.revision)} does not match expected revision ${expectedRevision}.`,
        {conflict: makeConflict(expectedRevision, requestedHash, current)},
      );
    }
    if (expectedRevision >= MAX_STUDIO_DOCUMENT_REVISION) {
      throw operationFailure(
        'REVISION_LIMIT_REACHED',
        'Studio document revision cannot be incremented further.',
      );
    }
  }

  if (
    options.expectedHash !== undefined &&
    current.hash !== options.expectedHash
  ) {
    throw operationFailure(
      'HASH_CONFLICT',
      'Studio document hash does not match expectedHash.',
      {conflict: makeConflict(expectedRevision, requestedHash, current)},
    );
  }

  const nextRevision =
    expectedRevision === null ? 1 : expectedRevision + 1;
  const candidateDocument = makePersistedDocument(
    contentResult.document,
    nextRevision,
  );

  let serialized: string;
  try {
    const json = JSON.stringify(candidateDocument, null, 2);
    if (typeof json !== 'string') {
      throw new Error('Studio document is not JSON-serializable.');
    }
    serialized = `${json}\n`;
  } catch {
    throw operationFailure(
      'STUDIO_DOCUMENT_INVALID',
      'Studio document content must be JSON-serializable.',
    );
  }

  let parsedSerialized: unknown;
  try {
    parsedSerialized = JSON.parse(serialized) as unknown;
  } catch {
    throw operationFailure(
      'STUDIO_DOCUMENT_INVALID',
      'Serialized Studio document could not be parsed safely.',
    );
  }
  const persistedValidation = validateStudioDocumentForProject(
    parsedSerialized,
    context,
  );
  if (!persistedValidation.valid) {
    throw validationFailure(persistedValidation.errors);
  }
  const persistedDocument = persistedValidation.document;
  const serializedHash = sha256Hex(serialized);

  const committed = commitSerializedDocument({
    chain,
    context,
    expectedCurrent: current,
    content: serialized,
    expectedHash: serializedHash,
    ...(options.testHooks !== undefined
      ? {testHooks: options.testHooks}
      : {}),
    allowRestore: true,
  });

  const committedSnapshot: InternalDocumentSnapshot = {
    ...committed,
    revision: persistedDocument.revision,
    document: persistedDocument,
  };

  return {
    ok: true,
    created: expectedRevision === null,
    previous: toPublicSnapshot(current),
    document: persistedDocument,
    snapshot: toPublicSnapshot(committedSnapshot),
    errors: [],
  };
};

/**
 * Reads and validates an optional projects/<slug>/studio.json sidecar.
 * Missing files are not errors; the returned snapshot has exists=false.
 */
export const readStudioDocument = async (
  rootDir: string,
  slug: string,
): Promise<StudioDocumentReadResult> => {
  try {
    const chain = resolveSafeTarget(rootDir, slug);
    const contextResult = await loadStudioDocumentProjectContext(
      chain.root.path,
      chain.slug,
    );
    if (!contextResult.valid) {
      throw validationFailure(contextResult.errors);
    }
    verifyDirectoryChain(chain);
    const snapshot = readTargetDocumentSnapshot(chain, contextResult.context);
    return {ok: true, snapshot: toPublicSnapshot(snapshot), errors: []};
  } catch (error) {
    return readFailureResult(error);
  }
};

/**
 * Creates or updates projects/<slug>/studio.json after validating the incoming
 * content and project context. Writes are serialized within this server
 * process only; there is no cross-process lock or journal. Revision and hash
 * conflicts are rejected without overwriting existing content.
 *
 * Residual path-based TOCTOU limitation (same model as draft-storage.ts and
 * sync-projects.ts): Node's filesystem APIs are path-based and do not expose
 * portable directory-relative conditional rename/unlink primitives. Checks
 * fail closed for detected concurrent changes, but a hostile or concurrently
 * mutating process with write access to the same directories can still swap a
 * path after a final check and before rename/unlink or during post-rename
 * restoration. This store does not claim race-free or fully atomic
 * filesystem safety.
 */
export const writeStudioDocument = async (
  options: WriteStudioDocumentOptions,
): Promise<StudioDocumentWriteResult> => {
  if (options === null || typeof options !== 'object') {
    const fallback = issue(
      'STUDIO_DOCUMENT_WRITE_FAILED',
      'Studio document write options are invalid.',
    );
    return {ok: false, code: fallback.code, errors: [fallback]};
  }

  return withWriteLock(async () => {
    try {
      return await writeStudioDocumentLocked(options);
    } catch (error) {
      return writeFailureResult(error);
    }
  });
};
