import {validateRegisteredProject} from './lib/project-discovery';
import {printProjectValidation} from './lib/validate-project';

const main = async (): Promise<void> => {
  const slug = process.argv[2] ?? 'demo-explainer';
  const result = await validateRegisteredProject(slug);

  printProjectValidation(slug, result);

  if (!result.valid) {
    process.exitCode = 1;
  }
};

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Validation failed: ${message}`);
  process.exitCode = 1;
});
