import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {resolveFfmpeg, resolveFfprobe} from './lib/ffmpeg';

type CheckStatus = 'PASS' | 'WARN' | 'FAIL';

type Check = {
  status: CheckStatus;
  name: string;
  detail: string;
};

const rootDir = process.cwd();
const checks: Check[] = [];

const addCheck = (status: CheckStatus, name: string, detail: string): void => {
  checks.push({status, name, detail});
  console.log(`[${status}] ${name}: ${detail}`);
};

const getNpmVersion = (): string | null => {
  const npmExecPath = process.env.npm_execpath;
  const result =
    npmExecPath && existsSync(npmExecPath)
      ? spawnSync(process.execPath, [npmExecPath, '--version'], {
          encoding: 'utf8',
          timeout: 15_000,
          windowsHide: true,
        })
      : spawnSync(
          process.platform === 'win32' ? 'npm.cmd' : 'npm',
          ['--version'],
          {
            encoding: 'utf8',
            timeout: 15_000,
            windowsHide: true,
            shell: process.platform === 'win32',
          },
        );

  if (result.error || result.status !== 0) {
    return null;
  }
  const version = (result.stdout ?? '').trim();
  return version.length > 0 ? version : null;
};

// 1. Node.js
const nodeVersion = process.versions.node;
const nodeMajor = Number.parseInt(nodeVersion.split('.')[0] ?? '0', 10);
addCheck(
  nodeMajor >= 20 ? 'PASS' : 'FAIL',
  'Node.js',
  `v${nodeVersion} (requires >= 20)`,
);

// 2. npm
const npmVersion = getNpmVersion();
addCheck(
  npmVersion ? 'PASS' : 'FAIL',
  'npm',
  npmVersion ?? 'could not determine npm version',
);

// 3. Project dependencies
type PackageJson = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

try {
  const packageJsonPath = path.join(rootDir, 'package.json');
  const packageJson = JSON.parse(
    readFileSync(packageJsonPath, 'utf8'),
  ) as PackageJson;
  const declared: Record<string, string> = {
    ...packageJson.dependencies,
    ...packageJson.devDependencies,
  };
  const declaredNames = Object.keys(declared);
  const missing: string[] = [];
  const mismatched: string[] = [];

  for (const packageName of declaredNames) {
    const declaredVersion = declared[packageName];
    const installedPackageJson = path.join(
      rootDir,
      'node_modules',
      ...packageName.split('/'),
      'package.json',
    );

    if (!existsSync(installedPackageJson)) {
      missing.push(`${packageName}@${declaredVersion ?? 'unknown'}`);
      continue;
    }

    try {
      const installed = JSON.parse(
        readFileSync(installedPackageJson, 'utf8'),
      ) as {version?: string};
      const installedVersion = installed.version ?? 'unknown';
      if (installedVersion !== declaredVersion) {
        mismatched.push(
          `${packageName} (expected ${declaredVersion ?? 'unknown'}, found ${installedVersion})`,
        );
      }
    } catch {
      mismatched.push(`${packageName} (unreadable package.json)`);
    }
  }

  if (missing.length > 0 || mismatched.length > 0) {
    const problems = [
      ...(missing.length > 0 ? [`missing: ${missing.join(', ')}`] : []),
      ...(mismatched.length > 0 ? [`mismatched: ${mismatched.join(', ')}`] : []),
    ];
    addCheck('FAIL', 'Dependencies', problems.join('; '));
  } else {
    addCheck(
      'PASS',
      'Dependencies',
      `${declaredNames.length} direct dependencies installed at pinned versions`,
    );
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  addCheck('FAIL', 'Dependencies', `could not read package.json: ${message}`);
}

// 4. OpenCode configuration + API key presence (never print key values)
type OpenCodeProvider = {
  env?: unknown;
};

type OpenCodeConfig = {
  model?: unknown;
  providers?: Record<string, OpenCodeProvider>;
};

let openCodeConfig: OpenCodeConfig | null = null;
try {
  const openCodePath = path.join(rootDir, 'opencode.json');
  if (!existsSync(openCodePath)) {
    addCheck('FAIL', 'OpenCode config', 'opencode.json not found');
  } else {
    openCodeConfig = JSON.parse(
      readFileSync(openCodePath, 'utf8'),
    ) as OpenCodeConfig;
    const model =
      typeof openCodeConfig.model === 'string' ? openCodeConfig.model : null;
    const providerId = model?.split('/')[0];
    const provider =
      providerId && openCodeConfig.providers
        ? openCodeConfig.providers[providerId]
        : undefined;

    if (!model || !provider) {
      addCheck(
        'FAIL',
        'OpenCode config',
        'opencode.json is missing a valid model or matching provider entry',
      );
    } else {
      addCheck(
        'PASS',
        'OpenCode config',
        `opencode.json loaded (model: ${model}, provider: ${providerId})`,
      );

      const envNames = Array.isArray(provider.env)
        ? provider.env.filter((value): value is string => typeof value === 'string')
        : [];

      if (envNames.length === 0) {
        addCheck(
          'WARN',
          'API key',
          'opencode.json does not reference an environment variable for the selected provider',
        );
      }

      for (const envName of envNames) {
        const present =
          typeof process.env[envName] === 'string' &&
          (process.env[envName] ?? '').trim().length > 0;
        addCheck(
          present ? 'PASS' : 'WARN',
          `API key (${envName})`,
          present
            ? 'present in environment (value not displayed)'
            : 'not set in this shell; required only for future AI stages, not Phase 2A',
        );
      }
    }
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  addCheck('FAIL', 'OpenCode config', `could not parse opencode.json: ${message}`);
}

// 5. FFmpeg and FFprobe
try {
  const ffmpeg = resolveFfmpeg();
  addCheck(
    'PASS',
    'FFmpeg',
    `${ffmpeg.version} via ${ffmpeg.source} (${ffmpeg.path})`,
  );
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  addCheck('FAIL', 'FFmpeg', message);
}

try {
  const ffprobe = resolveFfprobe();
  addCheck(
    'PASS',
    'FFprobe',
    `${ffprobe.version} via ${ffprobe.source} (${ffprobe.path})`,
  );
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  addCheck('FAIL', 'FFprobe', message);
}

const passed = checks.filter((check) => check.status === 'PASS').length;
const warned = checks.filter((check) => check.status === 'WARN').length;
const failed = checks.filter((check) => check.status === 'FAIL').length;

console.log(
  `\nDoctor summary: ${passed} passed, ${warned} warning(s), ${failed} failed.`,
);

if (failed > 0) {
  process.exitCode = 1;
}
