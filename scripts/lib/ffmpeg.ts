import {spawnSync} from 'node:child_process';
import {readdirSync, statSync} from 'node:fs';
import path from 'node:path';

export type FfmpegToolName = 'ffmpeg' | 'ffprobe';
export type FfmpegToolSource = 'env' | 'PATH' | 'winget';

export type ResolvedFfmpegTool = {
  name: FfmpegToolName;
  /** Absolute path to the verified executable. */
  path: string;
  source: FfmpegToolSource;
  /** Version token parsed from the first line of `-version` output. */
  version: string;
  /** Full first line of `-version` output. */
  versionLine: string;
};

type VerificationResult =
  | {ok: true; version: string; versionLine: string}
  | {ok: false; reason: string};

const ENV_VAR_NAMES: Record<FfmpegToolName, string> = {
  ffmpeg: 'FFMPEG_PATH',
  ffprobe: 'FFPROBE_PATH',
};

const verificationCache = new Map<string, VerificationResult>();
const resolutionCache = new Map<FfmpegToolName, ResolvedFfmpegTool>();

const isFile = (candidatePath: string): boolean => {
  try {
    return statSync(candidatePath).isFile();
  } catch {
    return false;
  }
};

const isDirectory = (candidatePath: string): boolean => {
  try {
    return statSync(candidatePath).isDirectory();
  } catch {
    return false;
  }
};

const executableName = (name: FfmpegToolName): string => {
  return process.platform === 'win32' ? `${name}.exe` : name;
};

const stripQuotes = (value: string): string => {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    trimmed.startsWith('"') &&
    trimmed.endsWith('"')
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
};

/**
 * Runs `<tool> -version` and checks that it exits successfully with version
 * output. This is the availability verification used for every candidate.
 */
const verifyExecutable = (toolPath: string): VerificationResult => {
  const cached = verificationCache.get(toolPath);
  if (cached) {
    return cached;
  }

  const result = spawnSync(toolPath, ['-version'], {
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });

  let verification: VerificationResult;
  if (result.error) {
    verification = {ok: false, reason: result.error.message};
  } else if (result.status !== 0) {
    const stderr = (result.stderr ?? '').trim().split(/\r?\n/)[0] ?? '';
    verification = {
      ok: false,
      reason: `exited with code ${String(result.status)}${stderr ? `: ${stderr}` : ''}`,
    };
  } else {
    const versionLine = (result.stdout ?? '').split(/\r?\n/)[0]?.trim() ?? '';
    if (!versionLine) {
      verification = {ok: false, reason: 'no version output returned'};
    } else {
      const match = /version\s+(\S+)/i.exec(versionLine);
      verification = {
        ok: true,
        version: match?.[1] ?? versionLine,
        versionLine,
      };
    }
  }

  verificationCache.set(toolPath, verification);
  return verification;
};

const getEnvCandidate = (name: FfmpegToolName): string | null => {
  const envVarName = ENV_VAR_NAMES[name];
  const rawValue = process.env[envVarName];
  if (!rawValue || rawValue.trim().length === 0) {
    return null;
  }

  const value = stripQuotes(rawValue);
  const candidate = isDirectory(value) ? path.join(value, executableName(name)) : value;

  if (!isFile(candidate)) {
    throw new Error(
      `${envVarName} is set, but no ${name} executable exists at "${candidate}". ` +
        `Set ${envVarName} to the full path of ${name}, or unset it to use PATH / WinGet discovery.`,
    );
  }

  const verification = verifyExecutable(candidate);
  if (!verification.ok) {
    throw new Error(
      `${envVarName} points to "${candidate}", but ${name} failed verification: ${verification.reason}`,
    );
  }

  return candidate;
};

const getPathCandidates = (name: FfmpegToolName): string[] => {
  const fileName = executableName(name);
  const pathValue = process.env.PATH ?? process.env.Path ?? '';
  const seen = new Set<string>();
  const candidates: string[] = [];

  for (const entry of pathValue.split(path.delimiter)) {
    const directory = stripQuotes(entry);
    if (!directory) {
      continue;
    }
    const candidate = path.join(directory, fileName);
    const key = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (isFile(candidate)) {
      candidates.push(candidate);
    }
  }

  return candidates;
};

const readDirectorySafe = (directory: string) => {
  try {
    return readdirSync(directory, {withFileTypes: true});
  } catch {
    return [];
  }
};

const collectExecutables = (
  directory: string,
  fileName: string,
  depth: number,
  results: string[],
): void => {
  for (const entry of readDirectorySafe(directory)) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase()) {
      results.push(fullPath);
    } else if (entry.isDirectory() && depth > 0) {
      collectExecutables(fullPath, fileName, depth - 1, results);
    }
  }
};

/**
 * Finds ffmpeg/ffprobe binaries inside WinGet package directories, e.g.
 * %LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg_...\ffmpeg-9.1-full_build\bin\ffmpeg.exe
 */
const getWingetCandidates = (name: FfmpegToolName): string[] => {
  if (process.platform !== 'win32') {
    return [];
  }

  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) {
    return [];
  }

  const fileName = executableName(name);
  const wingetRoot = path.join(localAppData, 'Microsoft', 'WinGet');
  const candidates: string[] = [];

  const linksCandidate = path.join(wingetRoot, 'Links', fileName);
  if (isFile(linksCandidate)) {
    candidates.push(linksCandidate);
  }

  const packagesRoot = path.join(wingetRoot, 'Packages');
  const packageDirs = readDirectorySafe(packagesRoot)
    .filter((entry) => entry.isDirectory() && /ffmpeg/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) =>
      b.localeCompare(a, undefined, {numeric: true, sensitivity: 'base'}),
    );

  for (const packageDir of packageDirs) {
    collectExecutables(
      path.join(packagesRoot, packageDir),
      fileName,
      4,
      candidates,
    );
  }

  // Prefer newer-looking paths (e.g. ffmpeg-9.1 over ffmpeg-7.x) and bin/ folders.
  return [...new Set(candidates)].sort((a, b) => {
    const binPreference =
      Number(b.toLowerCase().includes(`${path.sep}bin${path.sep}`)) -
      Number(a.toLowerCase().includes(`${path.sep}bin${path.sep}`));
    if (binPreference !== 0) {
      return binPreference;
    }
    return b.localeCompare(a, undefined, {numeric: true, sensitivity: 'base'});
  });
};

const resolveTool = (name: FfmpegToolName): ResolvedFfmpegTool => {
  const cached = resolutionCache.get(name);
  if (cached) {
    return cached;
  }

  const envCandidate = getEnvCandidate(name);
  if (envCandidate) {
    const verification = verifyExecutable(envCandidate);
    if (verification.ok) {
      const resolved: ResolvedFfmpegTool = {
        name,
        path: envCandidate,
        source: 'env',
        version: verification.version,
        versionLine: verification.versionLine,
      };
      resolutionCache.set(name, resolved);
      return resolved;
    }
  }

  const failures: string[] = [];

  for (const candidate of getPathCandidates(name)) {
    const verification = verifyExecutable(candidate);
    if (verification.ok) {
      const resolved: ResolvedFfmpegTool = {
        name,
        path: candidate,
        source: 'PATH',
        version: verification.version,
        versionLine: verification.versionLine,
      };
      resolutionCache.set(name, resolved);
      return resolved;
    }
    failures.push(`${candidate} (${verification.reason})`);
  }

  for (const candidate of getWingetCandidates(name)) {
    const verification = verifyExecutable(candidate);
    if (verification.ok) {
      const resolved: ResolvedFfmpegTool = {
        name,
        path: candidate,
        source: 'winget',
        version: verification.version,
        versionLine: verification.versionLine,
      };
      resolutionCache.set(name, resolved);
      return resolved;
    }
    failures.push(`${candidate} (${verification.reason})`);
  }

  const envVarName = ENV_VAR_NAMES[name];
  const failureSuffix =
    failures.length > 0 ? ` Unusable candidates: ${failures.join('; ')}` : '';

  throw new Error(
    `Could not find a working ${name} executable. Set ${envVarName}, add ${name} to PATH, or install FFmpeg with WinGet.${failureSuffix}`,
  );
};

/** Resolves and verifies ffmpeg from FFMPEG_PATH, PATH, or the WinGet package folder. */
export const resolveFfmpeg = (): ResolvedFfmpegTool => {
  return resolveTool('ffmpeg');
};

/** Resolves and verifies ffprobe from FFPROBE_PATH, PATH, or the WinGet package folder. */
export const resolveFfprobe = (): ResolvedFfmpegTool => {
  return resolveTool('ffprobe');
};
