import {randomBytes} from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import type {
  StudioAssetImportResponse,
  StudioAudioAsset,
  StudioImageAsset,
  StudioProjectAssetsResponse,
  StudioProjectAudioAssetsResponse,
} from '../shared/api';
import {
  isStudioAudioAssetFileName,
  isStudioImageAssetDirectoryName,
  isStudioImageAssetFileName,
  isValidStudioAudioAssetPath,
  isValidStudioImageAssetPath,
} from '../shared/assets';
import {isValidStudioSlug} from '../shared/slug';
import {validateStudioImageBytes} from '../shared/image-validation';

export type StudioProjectAssetsFailureCode =
  | 'INVALID_SLUG'
  | 'PROJECT_NOT_FOUND'
  | 'ASSET_NOT_FOUND'
  | 'ASSET_DIRECTORY_UNSAFE'
  | 'ASSET_TOO_LARGE'
  | 'ASSET_IMPORT_INVALID'
  | 'ASSET_IMPORT_UNSUPPORTED'
  | 'ASSET_IMPORT_TOO_LARGE'
  | 'ASSET_LISTING_FAILED';

export type StudioProjectAssetsResult =
  | {
      readonly ok: true;
      readonly response: StudioProjectAssetsResponse;
    }
  | {
      readonly ok: false;
      readonly code: StudioProjectAssetsFailureCode;
      readonly message: string;
    };

export type StudioMediaAssetContentType =
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'audio/mpeg'
  | 'audio/wav'
  | 'audio/mp4'
  | 'audio/aac'
  | 'audio/ogg';

export type StudioImageAssetFileResult =
  | {
      readonly ok: true;
      readonly bytes: Buffer;
      readonly contentType: StudioMediaAssetContentType;
    }
  | {
      readonly ok: false;
      readonly code: StudioProjectAssetsFailureCode;
      readonly message: string;
    };

export type StudioAssetImportResult =
  | {
      readonly ok: true;
      readonly response: StudioAssetImportResponse;
    }
  | {
      readonly ok: false;
      readonly code: StudioProjectAssetsFailureCode;
      readonly message: string;
    };

type VerifiedDirectory = {
  readonly path: string;
  readonly realPath: string;
  readonly dev: number;
  readonly ino: number;
};

type DirectoryCheck = {
  readonly directory: VerifiedDirectory;
  readonly label: string;
  readonly parent?: VerifiedDirectory;
};

type DirectoryScanFrame = {
  readonly directory: VerifiedDirectory;
  readonly segments: readonly string[];
};

const MAX_ASSET_DIRECTORY_DEPTH = 64;
const MAX_STUDIO_IMAGE_ASSET_BYTES = 25 * 1024 * 1024;
const MAX_STUDIO_IMAGE_IMPORT_BYTES = 16 * 1024 * 1024;
const MAX_STUDIO_AUDIO_IMPORT_BYTES = 32 * 1024 * 1024;
const INVALID_SLUG_MESSAGE = 'The project slug is not valid.';
const PROJECT_NOT_FOUND_MESSAGE = 'Project was not found.';
const ASSET_NOT_FOUND_MESSAGE = 'Project asset was not found.';
const UNSAFE_DIRECTORY_MESSAGE =
  'Project asset directory is not safe to read.';
const ASSET_TOO_LARGE_MESSAGE =
  'Project asset exceeds the safe preview size limit.';
const LISTING_FAILED_MESSAGE = 'Project assets could not be listed safely.';

class StudioAssetsOperationError extends Error {
  readonly code: StudioProjectAssetsFailureCode;

  constructor(code: StudioProjectAssetsFailureCode, message: string) {
    super(message);
    this.name = 'StudioAssetsOperationError';
    this.code = code;
  }
}

const failure = (
  code: StudioProjectAssetsFailureCode,
  message: string,
): StudioProjectAssetsResult => {
  return {ok: false, code, message};
};

const assetFileFailure = (
  code: StudioProjectAssetsFailureCode,
  message: string,
): StudioImageAssetFileResult => {
  return {ok: false, code, message};
};

const fail = (
  code: StudioProjectAssetsFailureCode,
  message: string,
): never => {
  throw new StudioAssetsOperationError(code, message);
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

const isMissingFilesystemError = (error: unknown): boolean => {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as {readonly code?: unknown}).code === 'ENOENT'
  );
};

const resolveRootDirectory = (rootDir: string): VerifiedDirectory => {
  let resolvedRoot: string;
  try {
    resolvedRoot = path.resolve(rootDir);
  } catch {
    return fail('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }

  let realRoot: string;
  try {
    realRoot = realpathSync(resolvedRoot);
  } catch {
    return fail('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }

  let stats: Stats;
  try {
    stats = statSync(realRoot);
  } catch {
    return fail('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }
  if (!stats.isDirectory()) {
    return fail('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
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
  missingBehavior: 'empty' | 'project-not-found',
): VerifiedDirectory | null => {
  const childPath = path.join(parent.path, childName);
  if (!samePath(path.dirname(childPath), parent.path)) {
    return fail('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
  }

  let stats: Stats;
  try {
    stats = lstatSync(childPath);
  } catch (error) {
    if (isMissingFilesystemError(error)) {
      if (missingBehavior === 'empty') {
        return null;
      }
      return fail('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    return fail('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }

  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    return fail(
      'ASSET_DIRECTORY_UNSAFE',
      `${label} must not be a symbolic link and must be a directory.`,
    );
  }

  let realPath: string;
  try {
    realPath = realpathSync(childPath);
  } catch {
    return fail('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }
  if (
    !isContainedPath(parent.realPath, realPath) ||
    !samePath(path.dirname(realPath), parent.realPath)
  ) {
    return fail(
      'ASSET_DIRECTORY_UNSAFE',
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

const verifyDirectory = (
  directory: VerifiedDirectory,
  label: string,
  expectedParent?: VerifiedDirectory,
): void => {
  let stats: Stats;
  try {
    stats = lstatSync(directory.path);
  } catch {
    return fail('ASSET_DIRECTORY_UNSAFE', `${label} could not be verified.`);
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    return fail(
      'ASSET_DIRECTORY_UNSAFE',
      `${label} must not be a symbolic link and must be a directory.`,
    );
  }
  if (!hasSameIdentity(directory, stats)) {
    return fail('ASSET_DIRECTORY_UNSAFE', `${label} identity changed.`);
  }

  let currentRealPath: string;
  try {
    currentRealPath = realpathSync(directory.path);
  } catch {
    return fail('ASSET_DIRECTORY_UNSAFE', `${label} could not be resolved.`);
  }
  if (!samePath(currentRealPath, directory.realPath)) {
    return fail('ASSET_DIRECTORY_UNSAFE', `${label} real path changed.`);
  }
  if (
    expectedParent !== undefined &&
    (!isContainedPath(expectedParent.realPath, currentRealPath) ||
      !samePath(path.dirname(currentRealPath), expectedParent.realPath))
  ) {
    return fail(
      'ASSET_DIRECTORY_UNSAFE',
      `${label} resolves outside its parent directory.`,
    );
  }
};

const verifyDirectories = (checks: readonly DirectoryCheck[]): void => {
  for (const check of checks) {
    verifyDirectory(check.directory, check.label, check.parent);
  }
};

const verifyEntryRealPath = (
  rootDirectory: VerifiedDirectory,
  parentDirectory: VerifiedDirectory,
  entryPath: string,
  entryStats: Stats,
  kind: 'file' | 'directory',
): string | null => {
  let realPath: string;
  try {
    realPath = realpathSync(entryPath);
  } catch {
    return null;
  }
  if (
    !isContainedPath(rootDirectory.realPath, realPath) ||
    !samePath(path.dirname(realPath), parentDirectory.realPath)
  ) {
    return null;
  }

  try {
    const realStats = lstatSync(realPath);
    if (
      realStats.isSymbolicLink() ||
      !hasSameIdentity(entryStats, realStats) ||
      (kind === 'directory'
        ? !realStats.isDirectory()
        : !realStats.isFile())
    ) {
      return null;
    }
  } catch {
    return null;
  }
  return realPath;
};

type ProjectAssetEntry = StudioImageAsset | StudioAudioAsset;

const scanProjectAssets = (
  assetRoot: VerifiedDirectory,
  slug: string,
  kind: 'image' | 'audio',
): readonly ProjectAssetEntry[] => {
  const assets: ProjectAssetEntry[] = [];
  const stack: DirectoryScanFrame[] = [
    {directory: assetRoot, segments: []},
  ];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) {
      break;
    }
    if (frame.segments.length > MAX_ASSET_DIRECTORY_DEPTH) {
      continue;
    }

    let names: string[];
    try {
      names = readdirSync(frame.directory.path);
    } catch {
      if (frame.segments.length === 0) {
        return fail('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
      }
      continue;
    }

    for (const name of names) {
      if (
        typeof name !== 'string' ||
        name.length === 0 ||
        name === '.' ||
        name === '..' ||
        name.includes('/') ||
        name.includes('\\') ||
        name.includes('\0') ||
        /[\u0000-\u001f\u007f]/.test(name)
      ) {
        continue;
      }

      const entryPath = path.join(frame.directory.path, name);
      if (!samePath(path.dirname(entryPath), frame.directory.path)) {
        continue;
      }

      let stats: Stats;
      try {
        stats = lstatSync(entryPath);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink()) {
        continue;
      }

      if (stats.isDirectory()) {
        if (!isStudioImageAssetDirectoryName(name)) {
          continue;
        }
        const realPath = verifyEntryRealPath(
          assetRoot,
          frame.directory,
          entryPath,
          stats,
          'directory',
        );
        if (realPath === null) {
          continue;
        }
        stack.push({
          directory: {
            path: entryPath,
            realPath,
            dev: stats.dev,
            ino: stats.ino,
          },
          segments: [...frame.segments, name],
        });
        continue;
      }

      const validFileName =
        kind === 'image'
          ? isStudioImageAssetFileName(name)
          : isStudioAudioAssetFileName(name);
      if (!stats.isFile() || !validFileName) {
        continue;
      }
      const realPath = verifyEntryRealPath(
        assetRoot,
        frame.directory,
        entryPath,
        stats,
        'file',
      );
      if (realPath === null) {
        continue;
      }

      const relativePath = [...frame.segments, name].join('/');
      const assetPath = `projects/${slug}/${relativePath}`;
      const validPath =
        kind === 'image'
          ? isValidStudioImageAssetPath(assetPath, slug)
          : isValidStudioAudioAssetPath(assetPath, slug);
      if (!validPath) {
        continue;
      }
      assets.push({
        path: assetPath,
        relativePath,
        name,
      });
    }
  }

  assets.sort((left, right) => {
    return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
  });
  return assets;
};

/**
 * Lists approved local image files under public/projects/<slug>/ without
 * following symbolic links or leaving the selected project's asset directory.
 * Missing public asset folders are treated as an empty list.
 */
export const listStudioProjectAssets = (
  rootDir: string,
  slug: string,
): StudioProjectAssetsResult => {
  if (!isValidStudioSlug(slug)) {
    return failure('INVALID_SLUG', INVALID_SLUG_MESSAGE);
  }

  try {
    const root = resolveRootDirectory(rootDir);
    const projects = readChildDirectory(
      root,
      'projects',
      'Projects directory',
      'project-not-found',
    );
    if (projects === null) {
      return failure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const project = readChildDirectory(
      projects,
      slug,
      `Project directory "${slug}"`,
      'project-not-found',
    );
    if (project === null) {
      return failure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }

    const checks: DirectoryCheck[] = [
      {directory: root, label: 'Project root'},
      {directory: projects, label: 'Projects directory', parent: root},
      {directory: project, label: 'Project directory', parent: projects},
    ];

    const publicDirectory = readChildDirectory(
      root,
      'public',
      'Public directory',
      'empty',
    );
    let assetRoot: VerifiedDirectory | null = null;
    if (publicDirectory !== null) {
      checks.push({
        directory: publicDirectory,
        label: 'Public directory',
        parent: root,
      });
      const publicProjects = readChildDirectory(
        publicDirectory,
        'projects',
        'Public projects directory',
        'empty',
      );
      if (publicProjects !== null) {
        checks.push({
          directory: publicProjects,
          label: 'Public projects directory',
          parent: publicDirectory,
        });
        assetRoot = readChildDirectory(
          publicProjects,
          slug,
          `Public project asset directory "${slug}"`,
          'empty',
        );
        if (assetRoot !== null) {
          checks.push({
            directory: assetRoot,
            label: `Public project asset directory "${slug}"`,
            parent: publicProjects,
          });
        }
      }
    }

    verifyDirectories(checks);
    const assets =
      assetRoot === null ? [] : scanProjectAssets(assetRoot, slug, 'image');
    verifyDirectories(checks);

    const response: StudioProjectAssetsResponse = {
      slug,
      assets,
    };
    return {ok: true, response};
  } catch (error) {
    if (error instanceof StudioAssetsOperationError) {
      return failure(error.code, error.message);
    }
    return failure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }
};

export const listStudioProjectAudioAssets = (
  rootDir: string,
  slug: string,
): StudioProjectAudioAssetsResponse | null => {
  if (!isValidStudioSlug(slug)) {
    return null;
  }
  try {
    const root = resolveRootDirectory(rootDir);
    const projects = readChildDirectory(
      root,
      'projects',
      'Projects directory',
      'project-not-found',
    );
    if (projects === null) {
      return null;
    }
    const project = readChildDirectory(
      projects,
      slug,
      `Project directory "${slug}"`,
      'project-not-found',
    );
    if (project === null) {
      return null;
    }
    const checks: DirectoryCheck[] = [
      {directory: root, label: 'Project root'},
      {directory: projects, label: 'Projects directory', parent: root},
      {directory: project, label: 'Project directory', parent: projects},
    ];
    const publicDirectory = readChildDirectory(
      root,
      'public',
      'Public directory',
      'empty',
    );
    let assetRoot: VerifiedDirectory | null = null;
    if (publicDirectory !== null) {
      checks.push({
        directory: publicDirectory,
        label: 'Public directory',
        parent: root,
      });
      const publicProjects = readChildDirectory(
        publicDirectory,
        'projects',
        'Public projects directory',
        'empty',
      );
      if (publicProjects !== null) {
        checks.push({
          directory: publicProjects,
          label: 'Public projects directory',
          parent: publicDirectory,
        });
        assetRoot = readChildDirectory(
          publicProjects,
          slug,
          `Public project asset directory "${slug}"`,
          'empty',
        );
        if (assetRoot !== null) {
          checks.push({
            directory: assetRoot,
            label: `Public project asset directory "${slug}"`,
            parent: publicProjects,
          });
        }
      }
    }
    verifyDirectories(checks);
    const assets =
      assetRoot === null ? [] : scanProjectAssets(assetRoot, slug, 'audio');
    verifyDirectories(checks);
    return {slug, assets};
  } catch {
    return null;
  }
};

const getMediaAssetContentType = (
  fileName: string,
): StudioMediaAssetContentType | null => {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) {
    return 'image/png';
  }
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return 'image/jpeg';
  }
  if (lower.endsWith('.webp')) {
    return 'image/webp';
  }
  if (lower.endsWith('.mp3')) {
    return 'audio/mpeg';
  }
  if (lower.endsWith('.wav')) {
    return 'audio/wav';
  }
  if (lower.endsWith('.m4a')) {
    return 'audio/mp4';
  }
  if (lower.endsWith('.aac')) {
    return 'audio/aac';
  }
  if (lower.endsWith('.ogg')) {
    return 'audio/ogg';
  }
  return null;
};

const ensureVerifiedChildDirectory = (
  parent: VerifiedDirectory,
  name: string,
  label: string,
): VerifiedDirectory => {
  const existing = readChildDirectory(parent, name, label, 'empty');
  if (existing !== null) {
    return existing;
  }
  const childPath = path.join(parent.path, name);
  try {
    mkdirSync(childPath);
  } catch {
    return fail('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }
  const created = readChildDirectory(parent, name, label, 'empty');
  if (created === null) {
    return fail('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }
  return created;
};

const hasExpectedMediaSignature = (
  kind: 'image' | 'audio',
  fileName: string,
  bytes: Buffer,
): boolean => {
  const lower = fileName.toLowerCase();
  if (kind === 'image') {
    if (lower.endsWith('.png')) {
      return (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    }
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
      return (
        bytes.length >= 3 &&
        bytes[0] === 0xff &&
        bytes[1] === 0xd8 &&
        bytes[2] === 0xff
      );
    }
    return (
      bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (lower.endsWith('.mp3')) {
    return (
      bytes.length >= 3 &&
      (bytes.subarray(0, 3).toString('ascii') === 'ID3' ||
        (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0))
    );
  }
  if (lower.endsWith('.wav')) {
    return (
      bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WAVE'
    );
  }
  if (lower.endsWith('.ogg')) {
    return (
      bytes.length >= 4 &&
      bytes.subarray(0, 4).toString('ascii') === 'OggS'
    );
  }
  if (lower.endsWith('.m4a')) {
    return (
      bytes.length >= 8 &&
      bytes.subarray(4, 8).toString('ascii') === 'ftyp'
    );
  }
  return (
    bytes.length >= 2 &&
    ((bytes[0] === 0xff && (bytes[1]! & 0xf6) === 0xf0) ||
      (bytes.length >= 8 &&
        bytes.subarray(4, 8).toString('ascii') === 'ftyp'))
  );
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

/**
 * Imports one local image or audio asset into public/projects/<slug>/assets/.
 * Existing target paths are replaced only when explicitly supplied.
 */
export const importStudioProjectAsset = (
  rootDir: string,
  slug: string,
  input: unknown,
): StudioAssetImportResult => {
  const importFailure = (
    code: StudioProjectAssetsFailureCode,
    message: string,
  ): StudioAssetImportResult => ({ok: false, code, message});
  if (!isValidStudioSlug(slug)) {
    return importFailure('INVALID_SLUG', INVALID_SLUG_MESSAGE);
  }
  if (!isPlainRecord(input)) {
    return importFailure(
      'ASSET_IMPORT_INVALID',
      'Asset import request must be an object.',
    );
  }
  const allowedKeys = new Set([
    'kind',
    'fileName',
    'dataBase64',
    'targetPath',
  ]);
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    return importFailure(
      'ASSET_IMPORT_INVALID',
      'Asset import request contains an unexpected field.',
    );
  }
  const kind = input.kind;
  if (kind !== 'image' && kind !== 'audio') {
    return importFailure(
      'ASSET_IMPORT_INVALID',
      'Asset kind must be image or audio.',
    );
  }
  const fileName = input.fileName;
  const dataBase64 = input.dataBase64;
  const targetPath = input.targetPath;
  if (typeof fileName !== 'string' || typeof dataBase64 !== 'string') {
    return importFailure(
      'ASSET_IMPORT_INVALID',
      'Asset import requires fileName and dataBase64 strings.',
    );
  }
  if (targetPath !== undefined && typeof targetPath !== 'string') {
    return importFailure(
      'ASSET_IMPORT_INVALID',
      'targetPath must be a local asset path when provided.',
    );
  }
  const validFileName =
    kind === 'image'
      ? isStudioImageAssetFileName(fileName)
      : isStudioAudioAssetFileName(fileName);
  if (!validFileName) {
    return importFailure(
      'ASSET_IMPORT_UNSUPPORTED',
      kind === 'image'
        ? 'Only lowercase .png, .jpg, .jpeg, and .webp images are supported.'
        : 'Only lowercase .mp3, .wav, .m4a, .aac, and .ogg audio files are supported.',
    );
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64) || dataBase64.length % 4 !== 0) {
    return importFailure(
      'ASSET_IMPORT_INVALID',
      'dataBase64 must contain valid base64 data.',
    );
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from(dataBase64, 'base64');
  } catch {
    return importFailure(
      'ASSET_IMPORT_INVALID',
      'Asset data could not be decoded safely.',
    );
  }
  const maxBytes =
    kind === 'image'
      ? MAX_STUDIO_IMAGE_IMPORT_BYTES
      : MAX_STUDIO_AUDIO_IMPORT_BYTES;
  if (bytes.length === 0) {
    return importFailure('ASSET_IMPORT_INVALID', 'Asset file is empty.');
  }
  if (bytes.length > maxBytes) {
    return importFailure(
      'ASSET_IMPORT_TOO_LARGE',
      `Asset exceeds the ${Math.floor(maxBytes / (1024 * 1024))} MB import limit.`,
    );
  }
  if (!hasExpectedMediaSignature(kind, fileName, bytes)) {
    return importFailure(
      'ASSET_IMPORT_UNSUPPORTED',
      'File content does not match the declared supported media type.',
    );
  }

  let relativeSegments: readonly string[];
  let replaceRequested = false;
  if (targetPath !== undefined) {
    const validTarget =
      kind === 'image'
        ? isValidStudioImageAssetPath(targetPath, slug)
        : isValidStudioAudioAssetPath(targetPath, slug);
    if (!validTarget) {
      return importFailure(
        'ASSET_IMPORT_INVALID',
        'targetPath must be an approved local asset path for this project.',
      );
    }
    relativeSegments = targetPath
      .slice(`projects/${slug}/`.length)
      .split('/');
    replaceRequested = true;
  } else {
    relativeSegments = ['assets', fileName];
  }

  try {
    const root = resolveRootDirectory(rootDir);
    const projects = readChildDirectory(
      root,
      'projects',
      'Projects directory',
      'project-not-found',
    );
    if (projects === null) {
      return importFailure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const project = readChildDirectory(
      projects,
      slug,
      `Project directory "${slug}"`,
      'project-not-found',
    );
    if (project === null) {
      return importFailure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const checks: DirectoryCheck[] = [
      {directory: root, label: 'Project root'},
      {directory: projects, label: 'Projects directory', parent: root},
      {directory: project, label: 'Project directory', parent: projects},
    ];
    const publicDirectory = ensureVerifiedChildDirectory(
      root,
      'public',
      'Public directory',
    );
    checks.push({
      directory: publicDirectory,
      label: 'Public directory',
      parent: root,
    });
    const publicProjects = ensureVerifiedChildDirectory(
      publicDirectory,
      'projects',
      'Public projects directory',
    );
    checks.push({
      directory: publicProjects,
      label: 'Public projects directory',
      parent: publicDirectory,
    });
    let currentDirectory = ensureVerifiedChildDirectory(
      publicProjects,
      slug,
      `Public project asset directory "${slug}"`,
    );
    checks.push({
      directory: currentDirectory,
      label: `Public project asset directory "${slug}"`,
      parent: publicProjects,
    });
    const directorySegments = relativeSegments.slice(0, -1);
    if (targetPath === undefined) {
      const assetsDirectory = ensureVerifiedChildDirectory(
        currentDirectory,
        'assets',
        'Project assets directory',
      );
      checks.push({
        directory: assetsDirectory,
        label: 'Project assets directory',
        parent: currentDirectory,
      });
      currentDirectory = assetsDirectory;
    } else {
      for (const segment of directorySegments) {
        if (!isStudioImageAssetDirectoryName(segment)) {
          return importFailure(
            'ASSET_IMPORT_INVALID',
            'Target asset directory segment is not valid.',
          );
        }
        const nextDirectory = readChildDirectory(
          currentDirectory,
          segment,
          `Asset directory "${segment}"`,
          'empty',
        );
        if (nextDirectory === null) {
          return importFailure(
            'ASSET_IMPORT_INVALID',
            'Target asset directory does not exist.',
          );
        }
        checks.push({
          directory: nextDirectory,
          label: `Asset directory "${segment}"`,
          parent: currentDirectory,
        });
        currentDirectory = nextDirectory;
      }
    }

    if (targetPath === undefined) {
      relativeSegments = ['assets', fileName];
    }
    const lastSegment = relativeSegments[relativeSegments.length - 1];
    if (lastSegment === undefined) {
      return importFailure(
        'ASSET_IMPORT_INVALID',
        'Asset file name is missing.',
      );
    }
    let finalSegments = [...relativeSegments];
    let targetFilePath = path.join(currentDirectory.path, lastSegment);
    let existingStats: Stats | null = null;
    try {
      existingStats = lstatSync(targetFilePath);
    } catch (error) {
      if (!isMissingFilesystemError(error)) {
        return importFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
      }
    }
    if (targetPath === undefined && existingStats !== null) {
      const dotIndex = fileName.lastIndexOf('.');
      const baseName = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
      const extension = dotIndex > 0 ? fileName.slice(dotIndex) : '';
      let index = 1;
      while (true) {
        finalSegments = ['assets', `${baseName}_${index}${extension}`];
        const candidateName = finalSegments[1] ?? fileName;
        targetFilePath = path.join(currentDirectory.path, candidateName);
        try {
          lstatSync(targetFilePath);
          index += 1;
          if (index > 10000) {
            return importFailure(
              'ASSET_IMPORT_INVALID',
              'Could not allocate a unique asset file name.',
            );
          }
          continue;
        } catch (error) {
          if (isMissingFilesystemError(error)) {
            break;
          }
          return importFailure(
            'ASSET_LISTING_FAILED',
            LISTING_FAILED_MESSAGE,
          );
        }
      }
      existingStats = null;
    }
    if (
      existingStats !== null &&
      (existingStats.isSymbolicLink() || !existingStats.isFile())
    ) {
      return importFailure(
        'ASSET_DIRECTORY_UNSAFE',
        UNSAFE_DIRECTORY_MESSAGE,
      );
    }
    const replaced = existingStats !== null && replaceRequested;
    const noFollowFlag =
      typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
    let descriptor: number | undefined;
    try {
      descriptor = openSync(
        targetFilePath,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_TRUNC |
          noFollowFlag,
        0o600,
      );
      writeFileSync(descriptor, bytes);
    } catch {
      return importFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
    } finally {
      if (descriptor !== undefined) {
        try {
          closeSync(descriptor);
        } catch {
          // Preserve the write result.
        }
      }
    }
    verifyDirectories(checks);
    const relativePath = finalSegments.join('/');
    const assetPath = `projects/${slug}/${relativePath}`;
    const validAssetPath =
      kind === 'image'
        ? isValidStudioImageAssetPath(assetPath, slug)
        : isValidStudioAudioAssetPath(assetPath, slug);
    if (!validAssetPath) {
      return importFailure(
        'ASSET_IMPORT_INVALID',
        'Imported asset path is not valid.',
      );
    }
    const response: StudioAssetImportResponse = {
      slug,
      kind,
      asset: {
        path: assetPath,
        relativePath,
        name: finalSegments[finalSegments.length - 1] ?? fileName,
        sizeBytes: bytes.length,
      },
      replaced,
    };
    return {ok: true, response};
  } catch (error) {
    if (error instanceof StudioAssetsOperationError) {
      return importFailure(error.code, error.message);
    }
    return importFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }
};

export type StudioGeneratedAudioStoreResult =
  | {
      readonly ok: true;
      readonly response: {
        readonly slug: string;
        readonly kind: 'audio';
        readonly asset: {
          readonly path: string;
          readonly relativePath: string;
          readonly name: string;
          readonly sizeBytes: number;
        };
      };
    }
  | {
      readonly ok: false;
      readonly code: StudioProjectAssetsFailureCode;
      readonly message: string;
    };

const GENERATED_AUDIO_BASE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,60}$/;

/**
 * Stores generated TTS audio bytes under public/projects/<slug>/assets/voiceover/
 * with a unique, never-overwritten filename. Directory, symlink, and path
 * containment checks mirror importStudioProjectAsset.
 */
export const storeStudioGeneratedAudioAsset = (
  rootDir: string,
  slug: string,
  input: {
    readonly baseName: string;
    readonly extension: string;
    readonly bytes: Buffer;
  },
): StudioGeneratedAudioStoreResult => {
  const storeFailure = (
    code: StudioProjectAssetsFailureCode,
    message: string,
  ): StudioGeneratedAudioStoreResult => ({ok: false, code, message});
  if (!isValidStudioSlug(slug)) {
    return storeFailure('INVALID_SLUG', INVALID_SLUG_MESSAGE);
  }
  const extension = input.extension;
  if (
    extension !== 'wav' &&
    extension !== 'mp3' &&
    extension !== 'm4a' &&
    extension !== 'aac' &&
    extension !== 'ogg'
  ) {
    return storeFailure(
      'ASSET_IMPORT_UNSUPPORTED',
      'Generated audio format is not supported.',
    );
  }
  const baseName = GENERATED_AUDIO_BASE_PATTERN.test(input.baseName)
    ? input.baseName
    : 'voiceover';
  const bytes = input.bytes;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    return storeFailure('ASSET_IMPORT_INVALID', 'Generated audio is empty.');
  }
  if (bytes.length > MAX_STUDIO_AUDIO_IMPORT_BYTES) {
    return storeFailure(
      'ASSET_IMPORT_TOO_LARGE',
      'Generated audio exceeds the safe size limit.',
    );
  }
  if (!hasExpectedMediaSignature('audio', `generated.${extension}`, bytes)) {
    return storeFailure(
      'ASSET_IMPORT_UNSUPPORTED',
      'Generated audio content does not match its declared format.',
    );
  }
  try {
    const root = resolveRootDirectory(rootDir);
    const projects = readChildDirectory(
      root,
      'projects',
      'Projects directory',
      'project-not-found',
    );
    if (projects === null) {
      return storeFailure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const project = readChildDirectory(
      projects,
      slug,
      `Project directory "${slug}"`,
      'project-not-found',
    );
    if (project === null) {
      return storeFailure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const checks: DirectoryCheck[] = [
      {directory: root, label: 'Project root'},
      {directory: projects, label: 'Projects directory', parent: root},
      {directory: project, label: 'Project directory', parent: projects},
    ];
    const publicDirectory = ensureVerifiedChildDirectory(
      root,
      'public',
      'Public directory',
    );
    checks.push({
      directory: publicDirectory,
      label: 'Public directory',
      parent: root,
    });
    const publicProjects = ensureVerifiedChildDirectory(
      publicDirectory,
      'projects',
      'Public projects directory',
    );
    checks.push({
      directory: publicProjects,
      label: 'Public projects directory',
      parent: publicDirectory,
    });
    const projectAssetRoot = ensureVerifiedChildDirectory(
      publicProjects,
      slug,
      `Public project asset directory "${slug}"`,
    );
    checks.push({
      directory: projectAssetRoot,
      label: `Public project asset directory "${slug}"`,
      parent: publicProjects,
    });
    const assetsDirectory = ensureVerifiedChildDirectory(
      projectAssetRoot,
      'assets',
      'Project assets directory',
    );
    checks.push({
      directory: assetsDirectory,
      label: 'Project assets directory',
      parent: projectAssetRoot,
    });
    const voiceoverDirectory = ensureVerifiedChildDirectory(
      assetsDirectory,
      'voiceover',
      'Voiceover assets directory',
    );
    checks.push({
      directory: voiceoverDirectory,
      label: 'Voiceover assets directory',
      parent: assetsDirectory,
    });

    const noFollowFlag =
      typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
    let fileName: string | null = null;
    let targetFilePath: string | null = null;
    let descriptor: number | undefined;
    try {
      for (let attempt = 0; attempt < 32; attempt += 1) {
        const candidate = `${baseName}_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}.${extension}`;
        const candidatePath = path.join(voiceoverDirectory.path, candidate);
        if (!samePath(path.dirname(candidatePath), voiceoverDirectory.path)) {
          return storeFailure(
            'ASSET_DIRECTORY_UNSAFE',
            UNSAFE_DIRECTORY_MESSAGE,
          );
        }
        try {
          descriptor = openSync(
            candidatePath,
            constants.O_WRONLY |
              constants.O_CREAT |
              constants.O_EXCL |
              noFollowFlag,
            0o600,
          );
          fileName = candidate;
          targetFilePath = candidatePath;
          break;
        } catch (error) {
          const code =
            error !== null && typeof error === 'object'
              ? (error as {readonly code?: unknown}).code
              : undefined;
          if (code === 'EEXIST') {
            continue;
          }
          return storeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
        }
      }
      if (
        descriptor === undefined ||
        fileName === null ||
        targetFilePath === null
      ) {
        return storeFailure(
          'ASSET_IMPORT_INVALID',
          'Could not allocate a unique generated audio file name.',
        );
      }
      try {
        writeFileSync(descriptor, bytes);
      } catch {
        return storeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
      }
    } finally {
      if (descriptor !== undefined) {
        try {
          closeSync(descriptor);
        } catch {
          // Preserve the write result.
        }
      }
    }
    verifyDirectories(checks);
    if (fileName === null || targetFilePath === null) {
      return storeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
    }
    const relativePath = `assets/voiceover/${fileName}`;
    const assetPath = `projects/${slug}/${relativePath}`;
    if (!isValidStudioAudioAssetPath(assetPath, slug)) {
      return storeFailure(
        'ASSET_IMPORT_INVALID',
        'Generated audio asset path is not valid.',
      );
    }
    return {
      ok: true,
      response: {
        slug,
        kind: 'audio',
        asset: {
          path: assetPath,
          relativePath,
          name: fileName,
          sizeBytes: bytes.length,
        },
      },
    };
  } catch (error) {
    if (error instanceof StudioAssetsOperationError) {
      return storeFailure(error.code, error.message);
    }
    return storeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }
};

export type StudioGeneratedImageStoreResult =
  | {
      readonly ok: true;
      readonly response: {
        readonly slug: string;
        readonly kind: 'image';
        readonly asset: {
          readonly path: string;
          readonly relativePath: string;
          readonly name: string;
          readonly sizeBytes: number;
        };
        readonly width: number;
        readonly height: number;
        readonly format: 'png' | 'jpg' | 'webp';
        readonly mimeType: string;
      };
    }
  | {
      readonly ok: false;
      readonly code: StudioProjectAssetsFailureCode;
      readonly message: string;
    };

/**
 * Stores provider-generated image bytes under
 * public/projects/<slug>/assets/images/ with structural content/dimension
 * validation and a unique, never-overwritten filename.
 */
export const storeStudioGeneratedImageAsset = (
  rootDir: string,
  slug: string,
  input: {
    readonly baseName: string;
    readonly extension: string;
    readonly bytes: Buffer;
  },
): StudioGeneratedImageStoreResult => {
  const storeFailure = (
    code: StudioProjectAssetsFailureCode,
    message: string,
  ): StudioGeneratedImageStoreResult => ({ok: false, code, message});
  if (!isValidStudioSlug(slug)) {
    return storeFailure('INVALID_SLUG', INVALID_SLUG_MESSAGE);
  }
  const extension = input.extension;
  if (extension !== 'png' && extension !== 'jpg' && extension !== 'webp') {
    return storeFailure(
      'ASSET_IMPORT_UNSUPPORTED',
      'Generated image format is not supported.',
    );
  }
  const baseName = GENERATED_AUDIO_BASE_PATTERN.test(input.baseName)
    ? input.baseName
    : 'image';
  const bytes = input.bytes;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    return storeFailure('ASSET_IMPORT_INVALID', 'Generated image is empty.');
  }
  if (bytes.length > MAX_STUDIO_IMAGE_IMPORT_BYTES) {
    return storeFailure(
      'ASSET_IMPORT_TOO_LARGE',
      'Generated image exceeds the safe size limit.',
    );
  }
  const validation = validateStudioImageBytes(bytes, {
    maxBytes: MAX_STUDIO_IMAGE_IMPORT_BYTES,
  });
  if (!validation.ok) {
    return storeFailure(
      validation.code === 'IMAGE_TOO_LARGE'
        ? 'ASSET_IMPORT_TOO_LARGE'
        : validation.code === 'IMAGE_DIMENSIONS_INVALID'
          ? 'ASSET_IMPORT_INVALID'
          : 'ASSET_IMPORT_UNSUPPORTED',
      validation.message,
    );
  }
  if (
    validation.format !== extension ||
    !hasExpectedMediaSignature('image', `generated.${extension}`, bytes)
  ) {
    return storeFailure(
      'ASSET_IMPORT_UNSUPPORTED',
      'Generated image content does not match its declared format.',
    );
  }
  try {
    const root = resolveRootDirectory(rootDir);
    const projects = readChildDirectory(
      root,
      'projects',
      'Projects directory',
      'project-not-found',
    );
    if (projects === null) {
      return storeFailure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const project = readChildDirectory(
      projects,
      slug,
      `Project directory "${slug}"`,
      'project-not-found',
    );
    if (project === null) {
      return storeFailure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const checks: DirectoryCheck[] = [
      {directory: root, label: 'Project root'},
      {directory: projects, label: 'Projects directory', parent: root},
      {directory: project, label: 'Project directory', parent: projects},
    ];
    const publicDirectory = ensureVerifiedChildDirectory(
      root,
      'public',
      'Public directory',
    );
    checks.push({
      directory: publicDirectory,
      label: 'Public directory',
      parent: root,
    });
    const publicProjects = ensureVerifiedChildDirectory(
      publicDirectory,
      'projects',
      'Public projects directory',
    );
    checks.push({
      directory: publicProjects,
      label: 'Public projects directory',
      parent: publicDirectory,
    });
    const projectAssetRoot = ensureVerifiedChildDirectory(
      publicProjects,
      slug,
      `Public project asset directory "${slug}"`,
    );
    checks.push({
      directory: projectAssetRoot,
      label: `Public project asset directory "${slug}"`,
      parent: publicProjects,
    });
    const assetsDirectory = ensureVerifiedChildDirectory(
      projectAssetRoot,
      'assets',
      'Project assets directory',
    );
    checks.push({
      directory: assetsDirectory,
      label: 'Project assets directory',
      parent: projectAssetRoot,
    });
    const imagesDirectory = ensureVerifiedChildDirectory(
      assetsDirectory,
      'images',
      'Generated images directory',
    );
    checks.push({
      directory: imagesDirectory,
      label: 'Generated images directory',
      parent: assetsDirectory,
    });

    const noFollowFlag =
      typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
    let fileName: string | null = null;
    let targetFilePath: string | null = null;
    let descriptor: number | undefined;
    try {
      for (let attempt = 0; attempt < 32; attempt += 1) {
        const candidate = `${baseName}_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}.${extension}`;
        const candidatePath = path.join(imagesDirectory.path, candidate);
        if (!samePath(path.dirname(candidatePath), imagesDirectory.path)) {
          return storeFailure(
            'ASSET_DIRECTORY_UNSAFE',
            UNSAFE_DIRECTORY_MESSAGE,
          );
        }
        try {
          descriptor = openSync(
            candidatePath,
            constants.O_WRONLY |
              constants.O_CREAT |
              constants.O_EXCL |
              noFollowFlag,
            0o600,
          );
          fileName = candidate;
          targetFilePath = candidatePath;
          break;
        } catch (error) {
          const code =
            error !== null && typeof error === 'object'
              ? (error as {readonly code?: unknown}).code
              : undefined;
          if (code === 'EEXIST') {
            continue;
          }
          return storeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
        }
      }
      if (
        descriptor === undefined ||
        fileName === null ||
        targetFilePath === null
      ) {
        return storeFailure(
          'ASSET_IMPORT_INVALID',
          'Could not allocate a unique generated image file name.',
        );
      }
      try {
        writeFileSync(descriptor, bytes);
      } catch {
        return storeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
      }
    } finally {
      if (descriptor !== undefined) {
        try {
          closeSync(descriptor);
        } catch {
          // Preserve the write result.
        }
      }
    }
    verifyDirectories(checks);
    if (fileName === null || targetFilePath === null) {
      return storeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
    }
    const relativePath = `assets/images/${fileName}`;
    const assetPath = `projects/${slug}/${relativePath}`;
    if (!isValidStudioImageAssetPath(assetPath, slug)) {
      return storeFailure(
        'ASSET_IMPORT_INVALID',
        'Generated image asset path is not valid.',
      );
    }
    return {
      ok: true,
      response: {
        slug,
        kind: 'image',
        asset: {
          path: assetPath,
          relativePath,
          name: fileName,
          sizeBytes: bytes.length,
        },
        width: validation.width,
        height: validation.height,
        format: validation.format,
        mimeType: validation.mimeType,
      },
    };
  } catch (error) {
    if (error instanceof StudioAssetsOperationError) {
      return storeFailure(error.code, error.message);
    }
    return storeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }
};

export type StudioAssetRemovalResult =
  | {
      readonly ok: true;
      readonly response: {
        readonly slug: string;
        readonly kind: 'image' | 'audio';
        readonly removedPath: string;
      };
    }
  | {
      readonly ok: false;
      readonly code: StudioProjectAssetsFailureCode;
      readonly message: string;
    };

/**
 * Removes one explicit local project image/audio asset after the same strict
 * project-scoped path, directory identity, and symlink/junction checks used for
 * imports and reads. Existing files outside the project asset root are never
 * touched. Callers remain responsible for checking document references.
 */
export const removeStudioProjectAsset = (
  rootDir: string,
  slug: string,
  input: unknown,
): StudioAssetRemovalResult => {
  const removeFailure = (
    code: StudioProjectAssetsFailureCode,
    message: string,
  ): StudioAssetRemovalResult => ({ok: false, code, message});
  if (!isValidStudioSlug(slug)) {
    return removeFailure('INVALID_SLUG', INVALID_SLUG_MESSAGE);
  }
  if (!isPlainRecord(input)) {
    return removeFailure(
      'ASSET_IMPORT_INVALID',
      'Asset removal request must be an object.',
    );
  }
  const allowedKeys = new Set(['kind', 'path']);
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    return removeFailure(
      'ASSET_IMPORT_INVALID',
      'Asset removal request contains an unexpected field.',
    );
  }
  const kind = input.kind;
  const assetPath = input.path;
  if (kind !== 'image' && kind !== 'audio') {
    return removeFailure(
      'ASSET_IMPORT_INVALID',
      'Asset kind must be image or audio.',
    );
  }
  if (typeof assetPath !== 'string') {
    return removeFailure(
      'ASSET_IMPORT_INVALID',
      'Asset removal requires a local asset path.',
    );
  }
  const validPath =
    kind === 'image'
      ? isValidStudioImageAssetPath(assetPath, slug)
      : isValidStudioAudioAssetPath(assetPath, slug);
  if (!validPath) {
    return removeFailure(
      'ASSET_IMPORT_INVALID',
      'Asset path must be an approved local asset path for this project.',
    );
  }
  const relativeSegments = assetPath
    .slice(`projects/${slug}/`.length)
    .split('/');
  if (
    relativeSegments.length === 0 ||
    relativeSegments.length > MAX_ASSET_DIRECTORY_DEPTH + 1
  ) {
    return removeFailure('ASSET_IMPORT_INVALID', 'Asset path is not valid.');
  }
  const fileName = relativeSegments[relativeSegments.length - 1];
  if (fileName === undefined) {
    return removeFailure('ASSET_IMPORT_INVALID', 'Asset file name is missing.');
  }
  const validFileName =
    kind === 'image'
      ? isStudioImageAssetFileName(fileName)
      : isStudioAudioAssetFileName(fileName);
  if (!validFileName) {
    return removeFailure('ASSET_IMPORT_UNSUPPORTED', 'Asset file name is not valid.');
  }
  for (const segment of relativeSegments.slice(0, -1)) {
    if (!isStudioImageAssetDirectoryName(segment)) {
      return removeFailure('ASSET_IMPORT_INVALID', 'Asset directory is not valid.');
    }
  }
  try {
    const root = resolveRootDirectory(rootDir);
    const projects = readChildDirectory(
      root,
      'projects',
      'Projects directory',
      'project-not-found',
    );
    if (projects === null) {
      return removeFailure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const project = readChildDirectory(
      projects,
      slug,
      `Project directory "${slug}"`,
      'project-not-found',
    );
    if (project === null) {
      return removeFailure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const checks: DirectoryCheck[] = [
      {directory: root, label: 'Project root'},
      {directory: projects, label: 'Projects directory', parent: root},
      {directory: project, label: 'Project directory', parent: projects},
    ];
    const publicDirectory = readChildDirectory(
      root,
      'public',
      'Public directory',
      'empty',
    );
    if (publicDirectory === null) {
      return removeFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
    }
    checks.push({
      directory: publicDirectory,
      label: 'Public directory',
      parent: root,
    });
    const publicProjects = readChildDirectory(
      publicDirectory,
      'projects',
      'Public projects directory',
      'empty',
    );
    if (publicProjects === null) {
      return removeFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
    }
    checks.push({
      directory: publicProjects,
      label: 'Public projects directory',
      parent: publicDirectory,
    });
    const assetRoot = readChildDirectory(
      publicProjects,
      slug,
      `Public project asset directory "${slug}"`,
      'empty',
    );
    if (assetRoot === null) {
      return removeFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
    }
    checks.push({
      directory: assetRoot,
      label: `Public project asset directory "${slug}"`,
      parent: publicProjects,
    });
    let currentDirectory = assetRoot;
    for (const segment of relativeSegments.slice(0, -1)) {
      const child = readChildDirectory(
        currentDirectory,
        segment,
        `Asset directory "${segment}"`,
        'empty',
      );
      if (child === null) {
        return removeFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
      }
      checks.push({
        directory: child,
        label: `Asset directory "${segment}"`,
        parent: currentDirectory,
      });
      currentDirectory = child;
    }
    const filePath = path.join(currentDirectory.path, fileName);
    if (!samePath(path.dirname(filePath), currentDirectory.path)) {
      return removeFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
    }
    let fileStats: Stats;
    try {
      fileStats = lstatSync(filePath);
    } catch (error) {
      if (isMissingFilesystemError(error)) {
        return removeFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
      }
      return removeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
    }
    if (fileStats.isSymbolicLink() || !fileStats.isFile()) {
      return removeFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
    }
    const realFilePath = verifyEntryRealPath(
      assetRoot,
      currentDirectory,
      filePath,
      fileStats,
      'file',
    );
    if (realFilePath === null) {
      return removeFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
    }
    verifyDirectories(checks);
    try {
      unlinkSync(filePath);
    } catch {
      return removeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
    }
    verifyDirectories(checks);
    return {
      ok: true,
      response: {slug, kind, removedPath: assetPath},
    };
  } catch (error) {
    if (error instanceof StudioAssetsOperationError) {
      return removeFailure(error.code, error.message);
    }
    return removeFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }
};

/**
 * Reads one approved local image asset for the Studio preview server. Relative
 * segments must already be decoded path segments from the HTTP router; they are
 * validated again here and resolved strictly inside public/projects/<slug>/.
 */
export const readStudioProjectMediaAsset = (
  rootDir: string,
  slug: string,
  relativeSegments: readonly string[],
): StudioImageAssetFileResult => {
  if (!isValidStudioSlug(slug)) {
    return assetFileFailure('INVALID_SLUG', INVALID_SLUG_MESSAGE);
  }
  if (!Array.isArray(relativeSegments) || relativeSegments.length === 0) {
    return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
  }
  const lastSegment = relativeSegments[relativeSegments.length - 1];
  if (lastSegment === undefined) {
    return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
  }
  const isImageFile = isStudioImageAssetFileName(lastSegment);
  const isAudioFile = isStudioAudioAssetFileName(lastSegment);
  if (!isImageFile && !isAudioFile) {
    return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
  }
  for (const segment of relativeSegments.slice(0, -1)) {
    if (!isStudioImageAssetDirectoryName(segment)) {
      return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
    }
  }
  const relativePath = relativeSegments.join('/');
  const assetPath = `projects/${slug}/${relativePath}`;
  const validPath = isImageFile
    ? isValidStudioImageAssetPath(assetPath, slug)
    : isValidStudioAudioAssetPath(assetPath, slug);
  if (!validPath) {
    return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
  }
  const contentType = getMediaAssetContentType(lastSegment);
  if (contentType === null) {
    return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
  }

  try {
    const root = resolveRootDirectory(rootDir);
    const projects = readChildDirectory(
      root,
      'projects',
      'Projects directory',
      'project-not-found',
    );
    if (projects === null) {
      return assetFileFailure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const project = readChildDirectory(
      projects,
      slug,
      `Project directory "${slug}"`,
      'project-not-found',
    );
    if (project === null) {
      return assetFileFailure('PROJECT_NOT_FOUND', PROJECT_NOT_FOUND_MESSAGE);
    }
    const checks: DirectoryCheck[] = [
      {directory: root, label: 'Project root'},
      {directory: projects, label: 'Projects directory', parent: root},
      {directory: project, label: 'Project directory', parent: projects},
    ];

    const publicDirectory = readChildDirectory(
      root,
      'public',
      'Public directory',
      'empty',
    );
    if (publicDirectory === null) {
      return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
    }
    checks.push({
      directory: publicDirectory,
      label: 'Public directory',
      parent: root,
    });
    const publicProjects = readChildDirectory(
      publicDirectory,
      'projects',
      'Public projects directory',
      'empty',
    );
    if (publicProjects === null) {
      return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
    }
    checks.push({
      directory: publicProjects,
      label: 'Public projects directory',
      parent: publicDirectory,
    });
    const assetRoot = readChildDirectory(
      publicProjects,
      slug,
      `Public project asset directory "${slug}"`,
      'empty',
    );
    if (assetRoot === null) {
      return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
    }
    checks.push({
      directory: assetRoot,
      label: `Public project asset directory "${slug}"`,
      parent: publicProjects,
    });

    let currentDirectory = assetRoot;
    for (const segment of relativeSegments.slice(0, -1)) {
      const child = readChildDirectory(
        currentDirectory,
        segment,
        `Asset directory "${segment}"`,
        'empty',
      );
      if (child === null) {
        return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
      }
      checks.push({
        directory: child,
        label: `Asset directory "${segment}"`,
        parent: currentDirectory,
      });
      currentDirectory = child;
    }

    const filePath = path.join(currentDirectory.path, lastSegment);
    if (!samePath(path.dirname(filePath), currentDirectory.path)) {
      return assetFileFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
    }
    let fileStats: Stats;
    try {
      fileStats = lstatSync(filePath);
    } catch (error) {
      if (isMissingFilesystemError(error)) {
        return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
      }
      return assetFileFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
    }
    if (fileStats.isSymbolicLink() || !fileStats.isFile()) {
      return assetFileFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
    }
    const realFilePath = verifyEntryRealPath(
      assetRoot,
      currentDirectory,
      filePath,
      fileStats,
      'file',
    );
    if (realFilePath === null) {
      return assetFileFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
    }

    verifyDirectories(checks);
    const noFollowFlag =
      typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
    let descriptor: number | undefined;
    let bytes: Buffer;
    try {
      try {
        descriptor = openSync(
          filePath,
          constants.O_RDONLY | noFollowFlag,
        );
      } catch (error) {
        if (isMissingFilesystemError(error)) {
          return assetFileFailure('ASSET_NOT_FOUND', ASSET_NOT_FOUND_MESSAGE);
        }
        return assetFileFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
      }
      let openedStats: Stats;
      try {
        openedStats = fstatSync(descriptor);
      } catch {
        return assetFileFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
      }
      if (
        !openedStats.isFile() ||
        !hasSameIdentity(fileStats, openedStats)
      ) {
        return assetFileFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
      }
      if (openedStats.size > MAX_STUDIO_IMAGE_ASSET_BYTES) {
        return assetFileFailure('ASSET_TOO_LARGE', ASSET_TOO_LARGE_MESSAGE);
      }
      try {
        bytes = readFileSync(descriptor);
      } catch {
        return assetFileFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
      }
    } finally {
      if (descriptor !== undefined) {
        try {
          closeSync(descriptor);
        } catch {
          // Preserve the read or verification result.
        }
      }
    }

    let currentStats: Stats;
    try {
      currentStats = lstatSync(filePath);
    } catch {
      return assetFileFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
    }
    if (
      currentStats.isSymbolicLink() ||
      !currentStats.isFile() ||
      !hasSameIdentity(currentStats, fileStats)
    ) {
      return assetFileFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
    }
    let currentRealFilePath: string;
    try {
      currentRealFilePath = realpathSync(filePath);
    } catch {
      return assetFileFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
    }
    if (
      !samePath(currentRealFilePath, realFilePath) ||
      !isContainedPath(assetRoot.realPath, currentRealFilePath) ||
      !samePath(path.dirname(currentRealFilePath), currentDirectory.realPath)
    ) {
      return assetFileFailure('ASSET_DIRECTORY_UNSAFE', UNSAFE_DIRECTORY_MESSAGE);
    }
    verifyDirectories(checks);

    return {ok: true, bytes, contentType};
  } catch (error) {
    if (error instanceof StudioAssetsOperationError) {
      return assetFileFailure(error.code, error.message);
    }
    return assetFileFailure('ASSET_LISTING_FAILED', LISTING_FAILED_MESSAGE);
  }
};
