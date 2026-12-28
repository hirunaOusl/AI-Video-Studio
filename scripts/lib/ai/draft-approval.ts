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
  statSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import {inspectDraft, type DraftInspectionResult} from './draft-storage';
import {
  serializeCanonicalDraftJson,
  validateProjectDraftSlug,
} from './project-draft';

export const DRAFT_APPROVAL_ROOT_RELATIVE_PATH = 'out/draft-approvals';
export const DRAFT_APPROVAL_SCHEMA_VERSION = 1;

export type DraftApprovalRecord = {
  readonly schemaVersion: typeof DRAFT_APPROVAL_SCHEMA_VERSION;
  readonly slug: string;
  readonly draftId: string;
  readonly hashes: {
    readonly projectJson: string;
    readonly scriptJson: string;
  };
};

export type VerifiedDirectory = {
  readonly path: string;
  readonly realPath: string;
  readonly dev: number;
  readonly ino: number;
};

export type VerifiedDraftApproval = {
  readonly approval: DraftApprovalRecord;
  readonly filePath: string;
  readonly relativePath: string;
  readonly rawContent: string;
  readonly hash: string;
  readonly dev: number;
  readonly ino: number;
  readonly realPath: string;
  readonly parent: VerifiedDirectory;
};

export type DraftApprovalReadResult =
  | {readonly valid: true; readonly approval: VerifiedDraftApproval}
  | {readonly valid: false; readonly slug: string; readonly errors: string[]};

export type ApproveDraftResult =
  | {
      readonly valid: true;
      readonly slug: string;
      readonly draftId: string;
      readonly approvalFilePath: string;
      readonly approvalRelativePath: string;
      readonly approval: DraftApprovalRecord;
      readonly inspection: Extract<DraftInspectionResult, {valid: true}>;
    }
  | {
      readonly valid: false;
      readonly slug: string;
      readonly errors: string[];
    };

export type RemoveDraftApprovalResult =
  | {readonly removed: true}
  | {readonly removed: false; readonly errors: string[]};

export type ApproveDraftTestHooks = {
  readonly afterTempOpen?: () => void;
  readonly afterRename?: () => void;
};

type ApprovalFileSnapshot =
  | {readonly exists: false}
  | {
      readonly exists: true;
      readonly content: string;
      readonly hash: string;
      readonly dev: number;
      readonly ino: number;
    };

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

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

const hasExactKeys = (
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean => {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  );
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

const resolveRoot = (rootDir: string): VerifiedDirectory => {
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
  return {
    path: resolvedRoot,
    realPath,
    dev: stats.dev,
    ino: stats.ino,
  };
};

const validateSlug = (rootDir: string, slug: unknown): string => {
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
): VerifiedDirectory => {
  const childPath = path.join(parent.path, childName);
  try {
    lstatSync(childPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`Could not inspect ${label}.`);
    }
    try {
      mkdirSync(childPath);
    } catch (mkdirError) {
      if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw new Error(`Could not create ${label}.`);
      }
    }
  }
  return requireChildDirectory(parent, childName, label);
};

const openRegularFileNoFollow = (
  filePath: string,
  label: string,
): {readonly descriptor: number; readonly stats: Stats} => {
  let pathStats: Stats;
  try {
    pathStats = lstatSync(filePath);
  } catch {
    throw new Error(`${label} could not be inspected.`);
  }
  if (pathStats.isSymbolicLink()) {
    throw new Error(`${label} must not be a symbolic link.`);
  }
  if (!pathStats.isFile()) {
    throw new Error(`${label} must be a regular file.`);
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
    const openedStats = fstatSync(descriptor);
    if (!openedStats.isFile()) {
      throw new Error(`${label} must be a regular file.`);
    }
    if (openedStats.dev !== pathStats.dev || openedStats.ino !== pathStats.ino) {
      throw new Error(`${label} changed while opening.`);
    }
    return {descriptor, stats: openedStats};
  } catch (error) {
    try {
      closeSync(descriptor);
    } catch {
      // Preserve the original verification failure.
    }
    throw error;
  }
};

const readRegularFileVerified = (
  filePath: string,
  label: string,
): {
  readonly content: string;
  readonly stats: Stats;
} => {
  const opened = openRegularFileNoFollow(filePath, label);
  try {
    if (opened.stats.size > 4096) {
      throw new Error(`${label} has an unexpected size.`);
    }
    try {
      const content = readFileSync(opened.descriptor, 'utf8');
      return {content, stats: opened.stats};
    } catch (error) {
      throw new Error(
        describeSafeError(error, `${label} could not be read safely`),
      );
    }
  } finally {
    try {
      closeSync(opened.descriptor);
    } catch {
      // Preserve the read result or original error.
    }
  }
};

const readApprovalSnapshot = (
  filePath: string,
  label: string,
): ApprovalFileSnapshot => {
  let stats: Stats;
  try {
    stats = lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {exists: false};
    }
    throw new Error(`${label} could not be inspected.`);
  }
  if (stats.isSymbolicLink()) {
    throw new Error(`${label} must not be a symbolic link.`);
  }
  if (!stats.isFile()) {
    throw new Error(`${label} must be a regular file.`);
  }
  const file = readRegularFileVerified(filePath, label);
  if (file.stats.dev !== stats.dev || file.stats.ino !== stats.ino) {
    throw new Error(`${label} changed while reading.`);
  }
  return {
    exists: true,
    content: file.content,
    hash: sha256Hex(file.content),
    dev: file.stats.dev,
    ino: file.stats.ino,
  };
};

const approvalSnapshotsMatch = (
  left: ApprovalFileSnapshot,
  right: ApprovalFileSnapshot,
): boolean => {
  if (left.exists !== right.exists) {
    return false;
  }
  if (!left.exists || !right.exists) {
    return true;
  }
  return (
    left.content === right.content &&
    left.hash === right.hash &&
    left.dev === right.dev &&
    left.ino === right.ino
  );
};

const parseApprovalRecord = (
  rawContent: string,
  slug: string,
): DraftApprovalRecord => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent) as unknown;
  } catch {
    throw new Error('Draft approval: invalid JSON.');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('Draft approval must be a JSON object.');
  }
  if (
    !hasExactKeys(parsed, ['schemaVersion', 'slug', 'draftId', 'hashes'])
  ) {
    throw new Error('Draft approval has missing or unexpected fields.');
  }
  if (parsed.schemaVersion !== DRAFT_APPROVAL_SCHEMA_VERSION) {
    throw new Error('Draft approval schemaVersion is invalid.');
  }
  if (parsed.slug !== slug) {
    throw new Error('Draft approval slug does not match the requested slug.');
  }
  if (
    typeof parsed.draftId !== 'string' ||
    !SHA256_HEX_PATTERN.test(parsed.draftId)
  ) {
    throw new Error('Draft approval draftId is invalid.');
  }
  const hashes = parsed.hashes;
  if (!isPlainObject(hashes)) {
    throw new Error('Draft approval hashes must be a JSON object.');
  }
  if (!hasExactKeys(hashes, ['projectJson', 'scriptJson'])) {
    throw new Error('Draft approval hashes have missing or unexpected fields.');
  }
  const projectJson = hashes.projectJson;
  const scriptJson = hashes.scriptJson;
  if (
    typeof projectJson !== 'string' ||
    !SHA256_HEX_PATTERN.test(projectJson) ||
    typeof scriptJson !== 'string' ||
    !SHA256_HEX_PATTERN.test(scriptJson)
  ) {
    throw new Error('Draft approval file hashes are invalid.');
  }
  if (serializeCanonicalDraftJson(parsed) !== rawContent) {
    throw new Error('Draft approval must use canonical JSON formatting.');
  }
  return {
    schemaVersion: DRAFT_APPROVAL_SCHEMA_VERSION,
    slug,
    draftId: parsed.draftId,
    hashes: {projectJson, scriptJson},
  };
};

export const getDraftApprovalRelativePath = (slug: string): string => {
  return `${DRAFT_APPROVAL_ROOT_RELATIVE_PATH}/${slug}.json`;
};

const resolveApprovalDirectory = (
  rootDir: string,
  slug: string,
): {
  readonly root: VerifiedDirectory;
  readonly approvalDirectory: VerifiedDirectory;
  readonly approvalPath: string;
} => {
  const root = resolveRoot(rootDir);
  const validatedSlug = validateSlug(root.path, slug);
  const outDirectory = requireChildDirectory(root, 'out', 'out directory');
  const approvalDirectory = requireChildDirectory(
    outDirectory,
    'draft-approvals',
    'draft approval directory',
  );
  return {
    root,
    approvalDirectory,
    approvalPath: path.join(approvalDirectory.path, `${validatedSlug}.json`),
  };
};

/**
 * Reads and verifies the explicit approval record for a slug. Read-only.
 */
export const readDraftApproval = (
  rootDir: string,
  slug: string,
): DraftApprovalReadResult => {
  let validatedSlug = typeof slug === 'string' ? slug : '';
  try {
    const root = resolveRoot(rootDir);
    validatedSlug = validateSlug(root.path, slug);
    let outDirectory: VerifiedDirectory;
    let approvalDirectory: VerifiedDirectory;
    try {
      outDirectory = requireChildDirectory(root, 'out', 'out directory');
      approvalDirectory = requireChildDirectory(
        outDirectory,
        'draft-approvals',
        'draft approval directory',
      );
    } catch {
      return {
        valid: false,
        slug: validatedSlug,
        errors: ['Draft approval does not exist.'],
      };
    }
    const approvalPath = path.join(
      approvalDirectory.path,
      `${validatedSlug}.json`,
    );
    let pathStats: Stats;
    try {
      pathStats = lstatSync(approvalPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return {
          valid: false,
          slug: validatedSlug,
          errors: ['Draft approval does not exist.'],
        };
      }
      return {
        valid: false,
        slug: validatedSlug,
        errors: ['Could not inspect draft approval.'],
      };
    }
    if (pathStats.isSymbolicLink()) {
      return {
        valid: false,
        slug: validatedSlug,
        errors: ['Draft approval must not be a symbolic link.'],
      };
    }
    if (!pathStats.isFile()) {
      return {
        valid: false,
        slug: validatedSlug,
        errors: ['Draft approval must be a regular file.'],
      };
    }
    const realPath = realpathSync(approvalPath);
    if (
      !isContainedPath(approvalDirectory.realPath, realPath) ||
      !samePath(path.dirname(realPath), approvalDirectory.realPath)
    ) {
      return {
        valid: false,
        slug: validatedSlug,
        errors: ['Draft approval resolves outside its directory.'],
      };
    }
    try {
      verifyDirectoryIdentity(
        approvalDirectory,
        'Draft approval directory',
        outDirectory,
      );
    } catch (error) {
      return {
        valid: false,
        slug: validatedSlug,
        errors: [
          describeSafeError(
            error,
            'Draft approval directory could not be verified',
          ),
        ],
      };
    }
    const file = readRegularFileVerified(approvalPath, 'Draft approval');
    let currentRealPath: string;
    try {
      currentRealPath = realpathSync(approvalPath);
    } catch (error) {
      return {
        valid: false,
        slug: validatedSlug,
        errors: [
          describeSafeError(error, 'Draft approval could not be verified'),
        ],
      };
    }
    if (
      file.stats.dev !== pathStats.dev ||
      file.stats.ino !== pathStats.ino ||
      currentRealPath !== realPath
    ) {
      return {
        valid: false,
        slug: validatedSlug,
        errors: ['Draft approval changed while reading.'],
      };
    }
    let approval: DraftApprovalRecord;
    try {
      approval = parseApprovalRecord(file.content, validatedSlug);
    } catch (error) {
      return {
        valid: false,
        slug: validatedSlug,
        errors: [describeSafeError(error, 'Draft approval is invalid')],
      };
    }
    return {
      valid: true,
      approval: {
        approval,
        filePath: approvalPath,
        relativePath: path
          .relative(root.path, approvalPath)
          .split(path.sep)
          .join('/'),
        rawContent: file.content,
        hash: sha256Hex(file.content),
        dev: file.stats.dev,
        ino: file.stats.ino,
        realPath,
        parent: approvalDirectory,
      },
    };
  } catch (error) {
    return {
      valid: false,
      slug: validatedSlug,
      errors: [
        describeSafeError(error, 'Draft approval could not be read safely'),
      ],
    };
  }
};

const writeApprovalTempFile = (
  directory: VerifiedDirectory,
  slug: string,
  content: string,
  outDirectory: VerifiedDirectory,
  label: string,
): {readonly tempPath: string; readonly identity: {dev: number; ino: number}} => {
  const tempPath = path.join(
    directory.path,
    `.${slug}.${randomBytes(16).toString('hex')}.tmp`,
  );
  let descriptor: number | undefined;
  let identity: {dev: number; ino: number} | null = null;
  try {
    descriptor = openSync(tempPath, 'wx');
    const openedStats = fstatSync(descriptor);
    if (!openedStats.isFile()) {
      throw new Error(`${label} is not a regular file.`);
    }
    identity = {dev: openedStats.dev, ino: openedStats.ino};
    writeFileSync(descriptor, content, 'utf8');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    verifyDirectoryIdentity(directory, 'Draft approval directory', outDirectory);
    const tempStats = lstatSync(tempPath);
    if (
      tempStats.isSymbolicLink() ||
      !tempStats.isFile() ||
      tempStats.dev !== identity.dev ||
      tempStats.ino !== identity.ino
    ) {
      throw new Error(`${label} identity changed.`);
    }
    return {tempPath, identity};
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the original failure.
      }
    }
    if (identity) {
      try {
        const stats = lstatSync(tempPath);
        if (
          !stats.isSymbolicLink() &&
          stats.isFile() &&
          stats.dev === identity.dev &&
          stats.ino === identity.ino
        ) {
          unlinkSync(tempPath);
        }
      } catch {
        // Only remove the verified temp file.
      }
    }
    throw new Error(
      describeSafeError(error, `${label} could not be created safely`),
    );
  }
};

/**
 * Residual path-based TOCTOU limitation (same model as draft-storage.ts):
 * snapshot, identity, content/hash, and compare-and-swap checks fail closed for
 * detected concurrent changes, but Node's filesystem APIs are path-based and do
 * not provide portable directory-relative conditional rename/unlink
 * primitives. A hostile or concurrently mutating process with write access to
 * the approval directory can still swap the approval path after a final check
 * and before rename/unlink or during restoration. Approval replacement and
 * removal therefore do not claim race-free or fully atomic filesystem safety;
 * unproven destination content is retained and reported instead of overwritten
 * or deleted.
 */
const writeApprovalRecord = (
  rootDir: string,
  record: DraftApprovalRecord,
  testHooks?: ApproveDraftTestHooks,
): {readonly filePath: string; readonly relativePath: string} => {
  const root = resolveRoot(rootDir);
  const validatedSlug = validateSlug(root.path, record.slug);
  if (validatedSlug !== record.slug) {
    throw new Error('Draft approval slug is invalid.');
  }
  const outDirectory = ensureChildDirectory(root, 'out', 'out directory');
  const approvalDirectory = ensureChildDirectory(
    outDirectory,
    'draft-approvals',
    'draft approval directory',
  );
  verifyDirectoryIdentity(
    approvalDirectory,
    'Draft approval directory',
    outDirectory,
  );
  const approvalPath = path.join(
    approvalDirectory.path,
    `${record.slug}.json`,
  );
  const content = serializeCanonicalDraftJson(record);
  const previous = readApprovalSnapshot(approvalPath, 'Draft approval');

  const tempPath = path.join(
    approvalDirectory.path,
    `.${record.slug}.${randomBytes(16).toString('hex')}.tmp`,
  );
  let descriptor: number | undefined;
  let tempIdentity: {dev: number; ino: number} | null = null;
  let renamedIdentity: {dev: number; ino: number} | null = null;
  try {
    descriptor = openSync(tempPath, 'wx');
    const openedStats = fstatSync(descriptor);
    if (!openedStats.isFile()) {
      throw new Error('Temporary approval file is not regular.');
    }
    tempIdentity = {dev: openedStats.dev, ino: openedStats.ino};
    testHooks?.afterTempOpen?.();
    writeFileSync(descriptor, content, 'utf8');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    const tempStats = lstatSync(tempPath);
    if (
      tempStats.isSymbolicLink() ||
      !tempStats.isFile() ||
      tempStats.dev !== tempIdentity.dev ||
      tempStats.ino !== tempIdentity.ino
    ) {
      throw new Error('Temporary approval file identity changed.');
    }

    verifyDirectoryIdentity(
      approvalDirectory,
      'Draft approval directory',
      outDirectory,
    );
    const currentBefore = readApprovalSnapshot(approvalPath, 'Draft approval');
    if (!approvalSnapshotsMatch(previous, currentBefore)) {
      throw new Error(
        'Draft approval changed concurrently; refusing to overwrite.',
      );
    }
    renameSync(tempPath, approvalPath);
    renamedIdentity = tempIdentity;
    tempIdentity = null;

    try {
      testHooks?.afterRename?.();
      const written = readDraftApproval(rootDir, record.slug);
      if (
        !written.valid ||
        written.approval.rawContent !== content ||
        written.approval.hash !== sha256Hex(content)
      ) {
        throw new Error('Draft approval verification failed after write.');
      }
      return {
        filePath: written.approval.filePath,
        relativePath: written.approval.relativePath,
      };
    } catch (verificationError) {
      let currentAfterFailure: ApprovalFileSnapshot | null = null;
      try {
        currentAfterFailure = readApprovalSnapshot(
          approvalPath,
          'Draft approval',
        );
      } catch {
        currentAfterFailure = null;
      }
      const provenOwned =
        currentAfterFailure !== null &&
        currentAfterFailure.exists &&
        currentAfterFailure.dev === renamedIdentity.dev &&
        currentAfterFailure.ino === renamedIdentity.ino &&
        currentAfterFailure.content === content &&
        currentAfterFailure.hash === sha256Hex(content);
      if (!provenOwned) {
        throw new Error(
          'Draft approval verification failed after replacement and the current destination is not verifiably this write; current state retained.',
        );
      }

      if (!previous.exists) {
        try {
          const confirmation = readApprovalSnapshot(
            approvalPath,
            'Draft approval',
          );
          if (
            !confirmation.exists ||
            confirmation.dev !== renamedIdentity.dev ||
            confirmation.ino !== renamedIdentity.ino ||
            confirmation.content !== content ||
            confirmation.hash !== sha256Hex(content)
          ) {
            throw new Error('Draft approval changed during cleanup.');
          }
          unlinkSync(approvalPath);
          const afterRemoval = readApprovalSnapshot(
            approvalPath,
            'Draft approval',
          );
          if (afterRemoval.exists) {
            throw new Error('Draft approval cleanup verification failed.');
          }
        } catch {
          throw new Error(
            'Draft approval verification failed after creation and the newly created approval could not be safely removed; current state retained.',
          );
        }
        throw new Error(
          'Draft approval verification failed after creation; newly created approval removed.',
        );
      }

      let restoredContent = false;
      try {
        const restoreTemp = writeApprovalTempFile(
          approvalDirectory,
          record.slug,
          previous.content,
          outDirectory,
          'Restored draft approval temporary file',
        );
        try {
          const confirmation = readApprovalSnapshot(
            approvalPath,
            'Draft approval',
          );
          if (
            !confirmation.exists ||
            confirmation.dev !== renamedIdentity.dev ||
            confirmation.ino !== renamedIdentity.ino ||
            confirmation.content !== content ||
            confirmation.hash !== sha256Hex(content)
          ) {
            throw new Error('Draft approval changed before restoration.');
          }
          renameSync(restoreTemp.tempPath, approvalPath);
          const restored = readDraftApproval(rootDir, record.slug);
          if (
            !restored.valid ||
            restored.approval.rawContent !== previous.content ||
            restored.approval.hash !== previous.hash
          ) {
            throw new Error('Restored draft approval verification failed.');
          }
          restoredContent = true;
        } catch (restoreError) {
          try {
            const stats = lstatSync(restoreTemp.tempPath);
            if (
              !stats.isSymbolicLink() &&
              stats.isFile() &&
              stats.dev === restoreTemp.identity.dev &&
              stats.ino === restoreTemp.identity.ino
            ) {
              unlinkSync(restoreTemp.tempPath);
            }
          } catch {
            // Only remove the verified restore temp file.
          }
          if (
            restoreError instanceof Error &&
            restoreError.message ===
              'Draft approval changed before restoration.'
          ) {
            throw restoreError;
          }
          throw new Error('Previous draft approval restoration failed.');
        }
      } catch {
        if (!restoredContent) {
          throw new Error(
            'Draft approval verification failed after replacement and previous approval restoration failed; current state retained.',
          );
        }
      }
      if (restoredContent) {
        throw new Error(
          'Draft approval verification failed after replacement; previous approval bytes were restored.',
        );
      }
      throw new Error(
        'Draft approval verification failed after replacement and previous approval restoration failed; current state retained.',
      );
      // verificationError is intentionally not echoed to keep diagnostics sanitized.
    }
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the original failure.
      }
    }
    if (tempIdentity) {
      try {
        const stats = lstatSync(tempPath);
        if (
          !stats.isSymbolicLink() &&
          stats.isFile() &&
          stats.dev === tempIdentity.dev &&
          stats.ino === tempIdentity.ino
        ) {
          unlinkSync(tempPath);
        }
      } catch {
        // Only remove the verified temp file.
      }
    }
    throw new Error(
      describeSafeError(error, 'Could not write draft approval safely'),
    );
  }
};

/**
 * Performs a fresh inspection, requires exact draftId confirmation, and
 * writes/replaces the approval record with fail-closed verification only for a
 * valid draft. Residual path-based TOCTOU limits are documented above
 * writeApprovalRecord.
 */
export const approveDraft = (
  rootDir: string,
  slug: string,
  confirmationDraftId: string,
  testHooks?: ApproveDraftTestHooks,
): ApproveDraftResult => {
  const inspection = inspectDraft(rootDir, slug);
  if (!inspection.valid) {
    return {
      valid: false,
      slug: inspection.slug,
      errors: [
        'Draft inspection failed.',
        ...inspection.errors.map((error) =>
          sanitizeErrorMessage(
            error,
            'Draft inspection failed with a sanitized filesystem error',
          ),
        ),
      ],
    };
  }
  if (
    typeof confirmationDraftId !== 'string' ||
    confirmationDraftId.length === 0 ||
    confirmationDraftId !== inspection.draftId
  ) {
    return {
      valid: false,
      slug: inspection.slug,
      errors: [
        'Draft ID confirmation does not match the inspected draft.',
      ],
    };
  }
  const record: DraftApprovalRecord = {
    schemaVersion: DRAFT_APPROVAL_SCHEMA_VERSION,
    slug: inspection.slug,
    draftId: inspection.draftId,
    hashes: {
      projectJson: inspection.draft.hashes.projectJson,
      scriptJson: inspection.draft.hashes.scriptJson,
    },
  };
  try {
    const written = writeApprovalRecord(rootDir, record, testHooks);
    return {
      valid: true,
      slug: inspection.slug,
      draftId: inspection.draftId,
      approvalFilePath: written.filePath,
      approvalRelativePath: written.relativePath,
      approval: record,
      inspection,
    };
  } catch (error) {
    return {
      valid: false,
      slug: inspection.slug,
      errors: [
        describeSafeError(error, 'Draft approval could not be written safely'),
      ],
    };
  }
};

/**
 * Removes an approval only when its file identity, path, and hash still match
 * the verified approval snapshot read by the applying transaction.
 */
export const removeDraftApproval = (
  rootDir: string,
  verified: VerifiedDraftApproval,
): RemoveDraftApprovalResult => {
  try {
    const root = resolveRoot(rootDir);
    const validatedSlug = validateSlug(root.path, verified.approval.slug);
    if (validatedSlug !== verified.approval.slug) {
      return {removed: false, errors: ['Draft approval slug is invalid.']};
    }
    const outDirectory = requireChildDirectory(root, 'out', 'out directory');
    const approvalDirectory = requireChildDirectory(
      outDirectory,
      'draft-approvals',
      'draft approval directory',
    );
    verifyDirectoryIdentity(
      approvalDirectory,
      'Draft approval directory',
      outDirectory,
    );
    if (
      !samePath(approvalDirectory.path, verified.parent.path) ||
      approvalDirectory.dev !== verified.parent.dev ||
      approvalDirectory.ino !== verified.parent.ino ||
      !samePath(approvalDirectory.realPath, verified.parent.realPath)
    ) {
      return {
        removed: false,
        errors: ['Draft approval directory identity changed.'],
      };
    }
    const approvalPath = path.join(
      approvalDirectory.path,
      `${validatedSlug}.json`,
    );
    let stats: Stats;
    try {
      stats = lstatSync(approvalPath);
    } catch {
      return {removed: false, errors: ['Draft approval is missing.']};
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      return {
        removed: false,
        errors: ['Draft approval must be a regular file.'],
      };
    }
    if (stats.dev !== verified.dev || stats.ino !== verified.ino) {
      return {removed: false, errors: ['Draft approval identity changed.']};
    }
    let realPath: string;
    try {
      realPath = realpathSync(approvalPath);
    } catch (error) {
      return {
        removed: false,
        errors: [
          describeSafeError(error, 'Draft approval could not be removed safely'),
        ],
      };
    }
    if (!samePath(realPath, verified.realPath)) {
      return {
        removed: false,
        errors: ['Draft approval real path changed.'],
      };
    }
    const file = readRegularFileVerified(approvalPath, 'Draft approval');
    if (
      file.stats.dev !== verified.dev ||
      file.stats.ino !== verified.ino ||
      file.content !== verified.rawContent ||
      sha256Hex(file.content) !== verified.hash
    ) {
      return {
        removed: false,
        errors: ['Draft approval content changed before cleanup.'],
      };
    }
    verifyDirectoryIdentity(
      approvalDirectory,
      'Draft approval directory',
      outDirectory,
    );
    unlinkSync(approvalPath);
    return {removed: true};
  } catch (error) {
    return {
      removed: false,
      errors: [
        describeSafeError(error, 'Draft approval could not be removed safely'),
      ],
    };
  }
};
