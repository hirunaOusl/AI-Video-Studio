import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export type StudioClientBundle = {
  readonly js: string;
  readonly css: string;
};

let cachedBundle: Promise<StudioClientBundle> | null = null;

export const invalidateStudioClientBundle = (): void => {
  cachedBundle = null;
};

export const buildStudioClient = (): Promise<StudioClientBundle> => {
  if (cachedBundle) {
    return cachedBundle;
  }
  cachedBundle = (async () => {
    const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
    const entryPoint = path.join(repoRoot, 'studio', 'client', 'main.tsx');
    const outdir = path.join(repoRoot, 'out', 'studio-client-build');
    const result = await build({
      absWorkingDir: repoRoot,
      entryPoints: [entryPoint],
      outdir,
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'esm',
      jsx: 'automatic',
      target: ['es2022'],
      define: {
        'process.env.NODE_ENV': '"production"',
      },
      loader: {
        '.css': 'css',
      },
      logLevel: 'silent',
    });
    const js = result.outputFiles.find((file) => file.path.endsWith('.js'))?.text;
    const css =
      result.outputFiles.find((file) => file.path.endsWith('.css'))?.text ?? '';
    if (!js) {
      throw new Error('Studio client bundle did not produce JavaScript.');
    }
    return {js, css};
  })().catch((error: unknown) => {
    cachedBundle = null;
    throw error;
  });
  return cachedBundle;
};
