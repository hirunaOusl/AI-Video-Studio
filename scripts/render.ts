import {existsSync, mkdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {validateRegisteredProject} from './lib/project-discovery';
import {runRemotionCli} from './lib/remotion-cli';
import {printProjectValidation} from './lib/validate-project';
import {getProjectEntry} from '../src/registry/projects';

const main = async (): Promise<void> => {
  const slug = process.argv[2];
  if (!slug) {
    console.error('Usage: npm run render -- <project-slug>');
    process.exit(1);
  }

  const rootDir = process.cwd();
  const validation = await validateRegisteredProject(slug, rootDir);
  if (!validation.valid) {
    printProjectValidation(slug, validation);
    console.error('Render aborted: fix the validation errors first.');
    process.exit(1);
  }

  printProjectValidation(slug, validation);

  const {manifest} = getProjectEntry(slug);
  const outputDir = path.join(rootDir, 'out', 'renders');
  const outputAbsolutePath = path.join(outputDir, `${slug}.mp4`);
  const outputRelativePath = path.join('out', 'renders', `${slug}.mp4`);

  mkdirSync(outputDir, {recursive: true});

  console.log(
    `Rendering "${manifest.compositionId}" (${manifest.width}x${manifest.height} @ ${manifest.fps} fps, concurrency 2) -> ${outputRelativePath}`,
  );

  const result = runRemotionCli(
    [
      'render',
      'src/index.ts',
      manifest.compositionId,
      outputRelativePath,
      '--concurrency=2',
    ],
    rootDir,
  );

  if (result.error) {
    console.error(`Failed to start Remotion render: ${result.error.message}`);
    process.exit(1);
  }

  if (result.status !== 0) {
    console.error(
      `Remotion render failed with exit code ${String(result.status)}.`,
    );
    process.exit(result.status ?? 1);
  }

  if (!existsSync(outputAbsolutePath)) {
    console.error(
      `Render finished but the expected output was not found: ${outputRelativePath}`,
    );
    process.exit(1);
  }

  const sizeBytes = statSync(outputAbsolutePath).size;
  if (sizeBytes <= 0) {
    console.error(`Render output is empty: ${outputRelativePath}`);
    process.exit(1);
  }

  console.log(
    `Render complete: ${outputRelativePath} (${(sizeBytes / (1024 * 1024)).toFixed(2)} MB)`,
  );
  console.log(`Next: npm run export -- ${slug}`);
};

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Render failed: ${message}`);
  process.exitCode = 1;
});
