import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';

/** Absolute path to the installed Remotion CLI script (no shell shim needed). */
export const getRemotionCliPath = (rootDir: string): string => {
  const cliPath = path.join(
    rootDir,
    'node_modules',
    '@remotion',
    'cli',
    'remotion-cli.js',
  );
  if (!existsSync(cliPath)) {
    throw new Error(
      `Remotion CLI not found at "${cliPath}". Run "npm install" first.`,
    );
  }
  return cliPath;
};

/**
 * Runs the Remotion CLI with Node directly, which behaves the same on Windows
 * and POSIX without relying on .cmd shims or a shell.
 */
export const runRemotionCli = (args: readonly string[], rootDir: string) => {
  return spawnSync(process.execPath, [getRemotionCliPath(rootDir), ...args], {
    cwd: rootDir,
    stdio: 'inherit',
    windowsHide: true,
  });
};
