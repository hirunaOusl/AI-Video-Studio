import Ajv, {type ErrorObject} from 'ajv';
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  validateProjectData,
  type LegacyProjectManifest,
  type ScenePlan,
} from '../src/lib/validate';
import {
  getProjectEntry,
  isProjectSlug,
  projectRegistry,
} from '../src/registry/projects';

const formatSchemaErrors = (
  label: string,
  errors: ErrorObject[] | null | undefined,
): string[] => {
  return (errors ?? []).map((error) => {
    const location = error.instancePath.length > 0 ? error.instancePath : '/';
    return `${label} ${location} ${error.message ?? 'is invalid'}`;
  });
};

const writeJsonAtomically = (filePath: string, data: unknown): void => {
  const content = `${JSON.stringify(data, null, 2)}\n`;
  const temporaryPath = path.join(
    path.dirname(filePath),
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

const usage = (): void => {
  console.error('Usage: npm run timing -- <project-slug> [--check]');
  console.error(
    '  Recalculates scene startFrame values from durations and syncs project.durationInFrames.',
  );
  console.error(
    '  --check reports whether timing is consistent without writing any files.',
  );
};

const main = (): number => {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const unknownFlags = args.filter(
    (arg) => arg.startsWith('--') && arg !== '--check',
  );
  const positional = args.filter((arg) => !arg.startsWith('--'));

  if (unknownFlags.length > 0 || positional.length > 1) {
    usage();
    return 1;
  }

  const slug = positional[0] ?? 'demo-explainer';
  if (!isProjectSlug(slug)) {
    const available = Object.keys(projectRegistry).join(', ');
    console.error(`Unknown project "${slug}". Registered projects: ${available}`);
    return 1;
  }

  const rootDir = process.cwd();
  const projectDir = path.join(rootDir, 'projects', slug);
  const projectPath = path.join(projectDir, 'project.json');
  const scenePlanPath = path.join(projectDir, 'scene-plan.json');
  const projectSchemaPath = path.join(
    rootDir,
    'contracts',
    'project.schema.json',
  );
  const scenePlanSchemaPath = path.join(
    rootDir,
    'contracts',
    'scene-plan.schema.json',
  );

  const readJson = (filePath: string): unknown => {
    return JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
  };

  const rawProject = readJson(projectPath);
  const rawScenePlan = readJson(scenePlanPath);
  const projectSchema = readJson(projectSchemaPath) as Record<string, unknown>;
  const scenePlanSchema = readJson(scenePlanSchemaPath) as Record<
    string,
    unknown
  >;

  // Step 1: schema-only validation, so malformed data is rejected before any
  // timing values are computed or written.
  const ajv = new Ajv({allErrors: true, strict: true});
  const validateProjectSchema = ajv.compile(projectSchema);
  const validateScenePlanSchema = ajv.compile(scenePlanSchema);
  const schemaErrors: string[] = [];

  if (!validateProjectSchema(rawProject)) {
    schemaErrors.push(
      ...formatSchemaErrors('project.json', validateProjectSchema.errors),
    );
  }
  if (!validateScenePlanSchema(rawScenePlan)) {
    schemaErrors.push(
      ...formatSchemaErrors('scene-plan.json', validateScenePlanSchema.errors),
    );
  }

  if (schemaErrors.length > 0) {
    console.error(`Cannot recalculate timing for "${slug}": schema errors found.`);
    for (const error of schemaErrors) {
      console.error(`  - ${error}`);
    }
    console.error('No files were written.');
    return 1;
  }

  const project = rawProject as LegacyProjectManifest;
  const scenePlan = rawScenePlan as ScenePlan;

  // Step 2: deterministic timeline calculation.
  let nextStartFrame = 0;
  const nextScenes = scenePlan.scenes.map((scene) => {
    const updatedScene = {...scene, startFrame: nextStartFrame};
    nextStartFrame += scene.durationInFrames;
    return updatedScene;
  });
  const totalDurationInFrames = nextStartFrame;

  const nextScenePlan: ScenePlan = {...scenePlan, scenes: nextScenes};
  const nextProject: LegacyProjectManifest = {
    ...project,
    durationInFrames: totalDurationInFrames,
  };

  // Step 3: full semantic validation of the recalculated data before writing.
  const sceneEntry = getProjectEntry(slug);
  const validation = validateProjectData({
    folderSlug: slug,
    project: nextProject,
    scenePlan: nextScenePlan,
    projectSchema,
    scenePlanSchema,
    sceneComponentIds: Object.keys(sceneEntry.scenes),
  });

  if (!validation.valid) {
    console.error(
      `Cannot recalculate timing for "${slug}": the recalculated project would still be invalid.`,
    );
    for (const error of validation.errors) {
      console.error(`  - ${error}`);
    }
    console.error('No files were written.');
    return 1;
  }

  const planChanged =
    JSON.stringify(scenePlan) !== JSON.stringify(nextScenePlan);
  const projectChanged =
    JSON.stringify(project) !== JSON.stringify(nextProject);

  console.log(`Project "${slug}" — timing ${checkOnly ? 'check' : 'recalculation'}`);
  console.log(`Scene timeline (${nextScenes.length} scenes):`);

  nextScenes.forEach((scene, index) => {
    const previousScene = scenePlan.scenes[index];
    const previousStart = previousScene
      ? previousScene.startFrame
      : scene.startFrame;
    const startDescription =
      previousStart === scene.startFrame
        ? `${scene.startFrame} (unchanged)`
        : `${previousStart} -> ${scene.startFrame}`;
    console.log(
      `  ${String(index + 1).padStart(2, '0')} ${scene.id}: startFrame ${startDescription}, duration ${scene.durationInFrames} frames`,
    );
  });

  console.log(
    `Total scene duration: ${totalDurationInFrames} frames (${(totalDurationInFrames / project.fps).toFixed(1)}s at ${project.fps} fps)`,
  );
  console.log(
    `project.json durationInFrames: ${
      project.durationInFrames === nextProject.durationInFrames
        ? `${nextProject.durationInFrames} (unchanged)`
        : `${project.durationInFrames} -> ${nextProject.durationInFrames}`
    }`,
  );

  if (!planChanged && !projectChanged) {
    console.log('Timing is already consistent. No files changed.');
    return 0;
  }

  if (checkOnly) {
    console.error('Timing is out of sync. No files were written.');
    console.error(`Run "npm run timing -- ${slug}" to apply the changes.`);
    return 1;
  }

  if (projectChanged) {
    writeJsonAtomically(projectPath, nextProject);
    console.log(`Updated: ${path.join('projects', slug, 'project.json')}`);
  }
  if (planChanged) {
    writeJsonAtomically(scenePlanPath, nextScenePlan);
    console.log(`Updated: ${path.join('projects', slug, 'scene-plan.json')}`);
  }

  console.log('Timing recalculated successfully.');
  return 0;
};

try {
  process.exitCode = main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Timing recalculation failed: ${message}`);
  process.exitCode = 1;
}
