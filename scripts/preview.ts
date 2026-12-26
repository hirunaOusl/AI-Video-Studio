import {validateRegisteredProject} from './lib/project-discovery';
import {runRemotionCli} from './lib/remotion-cli';
import {printProjectValidation} from './lib/validate-project';

const main = async (): Promise<void> => {
  const [slug = 'demo-explainer', ...studioArgs] = process.argv.slice(2);
  const rootDir = process.cwd();

  const validation = await validateRegisteredProject(slug, rootDir);
  if (!validation.valid) {
    printProjectValidation(slug, validation);
    console.error('Preview aborted: fix the validation errors first.');
    process.exit(1);
  }

  printProjectValidation(slug, validation);
  console.log(`Launching Remotion Studio (project "${slug}")...`);

  const result = runRemotionCli(
    ['studio', 'src/index.ts', ...studioArgs],
    rootDir,
  );

  if (result.error) {
    console.error(`Failed to launch Remotion Studio: ${result.error.message}`);
    process.exit(1);
  }

  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
  }
};

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Preview failed: ${message}`);
  process.exitCode = 1;
});
