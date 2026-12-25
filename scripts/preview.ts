import {runRemotionCli} from './lib/remotion-cli';
import {
  printProjectValidation,
  validateRegisteredProject,
} from './lib/validate-project';

const [slug = 'demo-explainer', ...studioArgs] = process.argv.slice(2);
const rootDir = process.cwd();

const validation = validateRegisteredProject(slug, rootDir);
if (!validation.valid) {
  printProjectValidation(slug, validation);
  console.error('Preview aborted: fix the validation errors first.');
  process.exit(1);
}

printProjectValidation(slug, validation);
console.log(`Launching Remotion Studio (project "${slug}")...`);

const result = runRemotionCli(['studio', 'src/index.ts', ...studioArgs], rootDir);

if (result.error) {
  console.error(`Failed to launch Remotion Studio: ${result.error.message}`);
  process.exit(1);
}

if (result.status !== 0) {
  process.exitCode = result.status ?? 1;
}
