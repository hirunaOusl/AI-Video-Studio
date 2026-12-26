import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  discoverProjects,
  type InvalidDiscoveredProject,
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

const toErrorDetail = (error: unknown): string => {
  return error instanceof Error ? error.message : String(error);
};

const readExistingSource = (filePath: string): string | null => {
  try {
    return readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw new Error(
      `Failed to read generated registry "${filePath}": ${toErrorDetail(error)}`,
    );
  }
};

const writeFileAtomically = (filePath: string, content: string): void => {
  const directory = path.dirname(filePath);
  mkdirSync(directory, {recursive: true});

  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.tmp`,
  );

  writeFileSync(temporaryPath, content, 'utf8');

  try {
    try {
      renameSync(temporaryPath, filePath);
    } catch (error) {
      if (!existsSync(filePath)) {
        throw error;
      }
      rmSync(filePath, {force: true});
      renameSync(temporaryPath, filePath);
    }
  } catch (error) {
    rmSync(temporaryPath, {force: true});
    throw error;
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

  const discovery = await discoverProjects(rootDir);
  const generatedSource = generateProjectsRegistrySource(discovery);

  for (const invalid of discovery.invalid) {
    console.error(`Invalid project "${invalid.slug}":`);
    for (const error of invalid.errors) {
      console.error(`  - ${error}`);
    }
  }

  const existingSource = readExistingSource(generatedFilePath);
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
      writeFileAtomically(generatedFilePath, generatedSource);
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
    invalidProjects: discovery.invalid,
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
    console.error(toErrorDetail(error));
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
      console.error(`Project registry sync failed: ${toErrorDetail(error)}`);
      process.exitCode = 1;
    },
  );
}
