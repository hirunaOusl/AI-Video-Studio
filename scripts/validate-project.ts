import {
  printProjectValidation,
  validateRegisteredProject,
} from './lib/validate-project';

const slug = process.argv[2] ?? 'demo-explainer';
const result = validateRegisteredProject(slug);

printProjectValidation(slug, result);

if (!result.valid) {
  process.exitCode = 1;
}
