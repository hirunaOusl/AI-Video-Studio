import {readFileSync} from 'node:fs';
import path from 'node:path';
import {validateProjectData} from '../src/lib/validate';
import {
  getProjectEntry,
  isProjectSlug,
  projectRegistry,
} from '../src/registry/projects';

const rootDir = process.cwd();
const slug = process.argv[2] ?? 'demo-explainer';

if (!isProjectSlug(slug)) {
  const available = Object.keys(projectRegistry).join(', ');
  console.error(`Unknown project "${slug}". Registered projects: ${available}`);
  process.exit(1);
}

const readJson = (relativePath: string): unknown => {
  const absolutePath = path.join(rootDir, relativePath);
  return JSON.parse(readFileSync(absolutePath, 'utf8')) as unknown;
};

const project = readJson(path.join('projects', slug, 'project.json'));
const scenePlan = readJson(path.join('projects', slug, 'scene-plan.json'));
const projectSchema = readJson('contracts/project.schema.json') as Record<
  string,
  unknown
>;
const scenePlanSchema = readJson('contracts/scene-plan.schema.json') as Record<
  string,
  unknown
>;

const sceneEntry = getProjectEntry(slug);
const result = validateProjectData({
  folderSlug: slug,
  project,
  scenePlan,
  projectSchema,
  scenePlanSchema,
  sceneComponentIds: Object.keys(sceneEntry.scenes),
});

if (!result.valid) {
  console.error(`Validation failed for project "${slug}":`);
  for (const error of result.errors) {
    console.error(`  - ${error}`);
  }
  process.exitCode = 1;
} else {
  console.log(`Validation passed for project "${slug}".`);
  console.log('  - project.json matches contracts/project.schema.json');
  console.log('  - scene-plan.json matches contracts/scene-plan.schema.json');
  console.log(
    `  - ${result.scenePlan.scenes.length} scenes, ${result.totalDurationInFrames} frames, ${result.durationSeconds.toFixed(1)}s at ${result.project.fps} fps`,
  );
  console.log(
    `  - project.durationInFrames (${result.project.durationInFrames}) equals the sum of scene durations`,
  );
  console.log(
    '  - scene ids map to registered components and required template slots are covered',
  );
}
