import {randomBytes} from 'node:crypto';
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type {StudioPublishResponse} from '../shared/api';
import type {
  StudioDocumentContent,
  StudioScene,
} from '../shared/studio-document';
import {isValidStudioSlug} from '../shared/slug';
import {resolveLegacyScenePlan, type ScriptPlan} from '../../src/lib/resolve-plan';
import {validateProjectDirectory} from '../../scripts/lib/validate-project';
import {
  loadStudioDocumentProjectContext,
  type StudioDocumentProjectContext,
  type StudioDocumentValidationIssue,
} from './studio-document-validation';
import {
  readStudioDocument,
  writeStudioDocument,
  type StudioDocumentWriteResult,
} from './studio-store';

export type StudioPublishResult =
  | {readonly ok: true; readonly response: StudioPublishResponse}
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly errors: readonly StudioDocumentValidationIssue[];
    };

const failure = (
  code: string,
  message: string,
  errors?: readonly StudioDocumentValidationIssue[],
): StudioPublishResult => {
  return {
    ok: false,
    code,
    message,
    errors:
      errors && errors.length > 0
        ? errors
        : [{code, message}],
  };
};

const issueFailure = (
  code: string,
  errors: readonly StudioDocumentValidationIssue[],
): StudioPublishResult => {
  const first = errors[0];
  return failure(
    code,
    first?.message ?? 'Studio document operation failed safely.',
    errors,
  );
};

const samePath = (left: string, right: string): boolean => {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
};

const isContainedPath = (
  parentDir: string,
  candidatePath: string,
): boolean => {
  const relative = path.relative(
    path.resolve(parentDir),
    path.resolve(candidatePath),
  );
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const readTextFileSafely = (filePath: string): string | null => {
  let stats;
  try {
    stats = lstatSync(filePath);
  } catch {
    return null;
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    return null;
  }
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
};

const writeTextFileSafely = (filePath: string, content: string): void => {
  const noFollowFlag =
    typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  let descriptor: number | undefined;
  try {
    descriptor = openSync(
      filePath,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_TRUNC |
        noFollowFlag,
      0o600,
    );
    writeFileSync(descriptor, content, 'utf8');
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor);
    }
  }
};

const resolveCanonicalFilePath = (
  context: StudioDocumentProjectContext,
  pointer: string,
  label: string,
): string | null => {
  if (typeof pointer !== 'string' || pointer.length === 0) {
    return null;
  }
  const projectDirReal = (() => {
    try {
      return realpathSync(context.projectDir);
    } catch {
      return null;
    }
  })();
  if (projectDirReal === null) {
    return null;
  }
  const candidate = path.resolve(context.projectDir, pointer);
  if (!isContainedPath(projectDirReal, candidate)) {
    return null;
  }
  const parentReal = (() => {
    try {
      return realpathSync(path.dirname(candidate));
    } catch {
      return null;
    }
  })();
  if (parentReal === null || !samePath(parentReal, projectDirReal)) {
    throw new Error(`${label} must be a direct file in the project directory.`);
  }
  const stats = (() => {
    try {
      return lstatSync(candidate);
    } catch {
      return null;
    }
  })();
  if (stats !== null && (stats.isSymbolicLink() || !stats.isFile())) {
    throw new Error(`${label} must be a regular file.`);
  }
  return candidate;
};

const resolvedProjectPlan = (context: StudioDocumentProjectContext) => {
  const project = context.project;
  if (project.planKind === 'script') {
    return project.resolvedPlan;
  }
  return resolveLegacyScenePlan(
    project.scenePlan,
    project.project.fps,
    project.project.title,
  );
};

export const createStudioDocumentContentFromProject = (
  context: StudioDocumentProjectContext,
): StudioDocumentContent => {
  const resolved = resolvedProjectPlan(context);
  const scenes: StudioScene[] = resolved.scenes.map((scene) => ({
    id: scene.id,
    component: scene.component,
    ...(scene.slot ? {slot: scene.slot} : {}),
    title: scene.title,
    durationInFrames: scene.durationInFrames,
    props: scene.props,
    ...(scene.notes !== undefined ? {notes: scene.notes} : {}),
  }));
  const tracks = [
    {
      id: 'track_video',
      kind: 'video' as const,
      name: 'Main video',
      order: 0,
      locked: false,
      hidden: false,
      muted: false,
    },
  ];
  const clips = resolved.scenes.map((scene) => ({
    id: `clip_${scene.id}`,
    trackId: 'track_video',
    kind: 'scene' as const,
    refId: scene.id,
    startFrame: scene.startFrame,
    durationInFrames: scene.durationInFrames,
    sourceStartFrame: 0,
  }));
  return {
    schemaVersion: 1,
    kind: 'studio-document',
    projectSlug: context.slug,
    durationInFrames: Math.max(
      1,
      resolved.totalDurationInFrames,
      ...resolved.scenes.map(
        (scene) => scene.startFrame + scene.durationInFrames,
      ),
    ),
    scenes,
    tracks,
    clips,
    overlays: [],
    transitions: [],
    audio: [],
  };
};

export const initializeStudioDocument = async (
  rootDir: string,
  slug: string,
): Promise<StudioDocumentWriteResult> => {
  if (!isValidStudioSlug(slug)) {
    return {
      ok: false,
      code: 'INVALID_SLUG',
      errors: [{code: 'INVALID_SLUG', message: 'The project slug is not valid.'}],
    };
  }
  const contextResult = await loadStudioDocumentProjectContext(rootDir, slug);
  if (!contextResult.valid) {
    return {
      ok: false,
      code: contextResult.errors[0]?.code ?? 'PROJECT_INVALID',
      errors: contextResult.errors,
    };
  }
  const content = createStudioDocumentContentFromProject(contextResult.context);
  return writeStudioDocument({
    rootDir,
    slug,
    content,
    expectedRevision: null,
  });
};

const assertPublishableSceneTimeline = (
  document: StudioDocumentContent,
): string | null => {
  const sceneClips = document.clips
    .filter((clip) => clip.kind === 'scene')
    .sort((left, right) => {
      const startDiff = left.startFrame - right.startFrame;
      return startDiff !== 0
        ? startDiff
        : left.id < right.id
          ? -1
          : left.id > right.id
            ? 1
            : 0;
    });
  if (sceneClips.length === 0) {
    return null;
  }
  if (sceneClips.length !== document.scenes.length) {
    return 'Studio timeline scene clips must match the scene list one-to-one before publishing.';
  }
  let cursor = 0;
  for (let index = 0; index < sceneClips.length; index += 1) {
    const clip = sceneClips[index];
    const scene = document.scenes[index];
    if (clip === undefined || scene === undefined) {
      return 'Studio timeline scene clips are incomplete.';
    }
    if (
      clip.refId !== scene.id ||
      clip.startFrame !== cursor ||
      clip.sourceStartFrame !== 0 ||
      clip.durationInFrames !== scene.durationInFrames
    ) {
      return 'Publishing to canonical project files requires contiguous scene clips that match scene order and durations. Timeline-only edits stay in studio.json.';
    }
    cursor += clip.durationInFrames;
  }
  return null;
};

const buildScriptPublish = (
  context: StudioDocumentProjectContext,
  document: StudioDocumentContent,
):
  | {readonly ok: true; readonly script: ScriptPlan}
  | {readonly ok: false; readonly message: string} => {
  if (context.project.planKind !== 'script') {
    return {ok: false, message: 'Project is not a canonical script project.'};
  }
  const existing = context.project.script;
  const existingById = new Map(
    existing.scenes.map((scene) => [scene.id, scene] as const),
  );
  const scenes = [];
  for (const scene of document.scenes) {
    const previous =
      existingById.get(scene.id) ??
      (scene.sourceSceneId !== undefined
        ? existingById.get(scene.sourceSceneId)
        : undefined);
    const slot = scene.slot ?? previous?.slot;
    if (typeof slot !== 'string' || slot.length === 0) {
      return {
        ok: false,
        message: `Scene "${scene.id}" has no slot available for script.json.`,
      };
    }
    scenes.push({
      id: scene.id,
      component: scene.component,
      slot,
      title: scene.title,
      durationInFrames: scene.durationInFrames,
      props: {...scene.props},
      ...(scene.notes !== undefined ? {notes: scene.notes} : {}),
    });
  }
  return {
    ok: true,
    script: {
      projectSlug: document.projectSlug,
      title: existing.title,
      template: existing.template,
      style: existing.style,
      scenes,
    },
  };
};

const buildLegacyPublish = (
  context: StudioDocumentProjectContext,
  document: StudioDocumentContent,
):
  | {
      readonly ok: true;
      readonly scenePlan: Record<string, unknown>;
    }
  | {readonly ok: false; readonly message: string} => {
  if (context.project.planKind !== 'scenePlan') {
    return {ok: false, message: 'Project is not a legacy scene-plan project.'};
  }
  const existing = context.project.scenePlan;
  const existingById = new Map(
    existing.scenes.map((scene) => [scene.id, scene] as const),
  );
  let cursor = 0;
  const scenes = [];
  for (const scene of document.scenes) {
    if (scene.component !== scene.id) {
      return {
        ok: false,
        message: `Scene "${scene.id}" uses component "${scene.component}", which cannot be represented in legacy scene-plan.json.`,
      };
    }
    const previous =
      existingById.get(scene.id) ??
      (scene.sourceSceneId !== undefined
        ? existingById.get(scene.sourceSceneId)
        : undefined);
    const slot = scene.slot ?? previous?.slot;
    if (typeof slot !== 'string' || slot.length === 0) {
      return {
        ok: false,
        message: `Scene "${scene.id}" has no slot available for scene-plan.json.`,
      };
    }
    scenes.push({
      id: scene.id,
      slot,
      title: scene.title,
      startFrame: cursor,
      durationInFrames: scene.durationInFrames,
      props: {...scene.props},
      ...(scene.notes !== undefined ? {notes: scene.notes} : {}),
    });
    cursor += scene.durationInFrames;
  }
  return {
    ok: true,
    scenePlan: {
      projectSlug: existing.projectSlug,
      template: existing.template,
      style: existing.style,
      scenes,
    },
  };
};

/**
 * Explicitly publishes the saved Studio document's scenes into canonical
 * project plan files. Existing files are backed up first, validated after
 * writing, and restored if validation fails. This function never runs
 * automatically.
 */
export const publishStudioDocument = async (
  rootDir: string,
  slug: string,
): Promise<StudioPublishResult> => {
  if (!isValidStudioSlug(slug)) {
    return failure('INVALID_SLUG', 'The project slug is not valid.');
  }

  const readResult = await readStudioDocument(rootDir, slug);
  if (!readResult.ok) {
    return failure(
      readResult.code,
      readResult.errors[0]?.message ?? 'Studio document could not be read safely.',
      readResult.errors,
    );
  }
  if (!readResult.snapshot.exists) {
    return failure(
      'STUDIO_DOCUMENT_NOT_FOUND',
      'Studio document was not found. Create and save one before publishing.',
    );
  }
  const {document} = readResult.snapshot;
  if (document === null) {
    return failure(
      'STUDIO_DOCUMENT_INVALID',
      'Studio document content is unavailable.',
    );
  }

  const contextResult = await loadStudioDocumentProjectContext(rootDir, slug);
  if (!contextResult.valid) {
    return issueFailure(
      contextResult.errors[0]?.code ?? 'PROJECT_INVALID',
      contextResult.errors,
    );
  }
  const context = contextResult.context;
  const timelineError = assertPublishableSceneTimeline(document);
  if (timelineError !== null) {
    return failure('STUDIO_PUBLISH_TIMELINE_UNSUPPORTED', timelineError);
  }

  const planPointer =
    context.project.planKind === 'script'
      ? context.project.project.script
      : context.project.project.scenePlan;
  let planPath: string | null;
  let projectJsonPath: string | null;
  try {
    planPath = resolveCanonicalFilePath(
      context,
      planPointer,
      'Canonical plan file',
    );
    projectJsonPath = resolveCanonicalFilePath(
      context,
      'project.json',
      'Project manifest',
    );
  } catch (error) {
    return failure(
      'STUDIO_PUBLISH_UNSAFE',
      error instanceof Error ? error.message : 'Canonical files are not safe to write.',
    );
  }
  if (planPath === null || projectJsonPath === null) {
    return failure(
      'STUDIO_PUBLISH_UNSAFE',
      'Canonical project file paths are not safe to write.',
    );
  }

  let planContent: string;
  let planKind: 'script' | 'scenePlan';
  let totalDurationInFrames = 0;
  const warnings: string[] = [];
  if (context.project.planKind === 'script') {
    const result = buildScriptPublish(context, document);
    if (!result.ok) {
      return failure('STUDIO_PUBLISH_UNSUPPORTED', result.message);
    }
    planKind = 'script';
    planContent = `${JSON.stringify(result.script, null, 2)}\n`;
    totalDurationInFrames = result.script.scenes.reduce(
      (sum, scene) => sum + scene.durationInFrames,
      0,
    );
  } else {
    const result = buildLegacyPublish(context, document);
    if (!result.ok) {
      return failure('STUDIO_PUBLISH_UNSUPPORTED', result.message);
    }
    planKind = 'scenePlan';
    planContent = `${JSON.stringify(result.scenePlan, null, 2)}\n`;
    const sceneEntries = result.scenePlan.scenes;
    totalDurationInFrames = Array.isArray(sceneEntries)
      ? sceneEntries.reduce(
          (sum, entry) =>
            sum +
            (entry !== null &&
            typeof entry === 'object' &&
            typeof (entry as {readonly durationInFrames?: unknown})
              .durationInFrames === 'number'
              ? ((entry as {readonly durationInFrames: number})
                  .durationInFrames)
              : 0),
          0,
        )
      : 0;
  }
  totalDurationInFrames = Math.max(1, totalDurationInFrames);
  if (document.overlays.length > 0) {
    warnings.push(
      'Studio overlays are not represented in canonical project files yet and remain in studio.json.',
    );
  }
  if (document.audio.length > 0) {
    warnings.push(
      'Studio audio is not represented in canonical project files yet and remains in studio.json.',
    );
  }

  const nextProjectManifest = {
    ...context.project.project,
    durationInFrames: totalDurationInFrames,
  };
  const projectContent = `${JSON.stringify(nextProjectManifest, null, 2)}\n`;
  const previousPlanContent = readTextFileSafely(planPath);
  const previousProjectContent = readTextFileSafely(projectJsonPath);
  if (previousProjectContent === null) {
    return failure(
      'STUDIO_PUBLISH_UNSAFE',
      'project.json could not be read safely before publishing.',
    );
  }

  const backupDir = path.join(
    path.resolve(rootDir),
    'out',
    'studio-backups',
    slug,
    `${Date.now()}-${randomBytes(4).toString('hex')}`,
  );
  try {
    mkdirSync(backupDir, {recursive: true});
    if (previousPlanContent !== null) {
      writeTextFileSafely(
        path.join(backupDir, path.basename(planPath)),
        previousPlanContent,
      );
    }
    writeTextFileSafely(
      path.join(backupDir, 'project.json'),
      previousProjectContent,
    );
  } catch {
    return failure(
      'STUDIO_PUBLISH_FAILED',
      'Could not create a safe backup before publishing.',
    );
  }

  try {
    writeTextFileSafely(planPath, planContent);
    writeTextFileSafely(projectJsonPath, projectContent);
  } catch {
    if (previousPlanContent !== null) {
      try {
        writeTextFileSafely(planPath, previousPlanContent);
      } catch {
        // Best-effort restore below is validated and reported.
      }
    }
    try {
      writeTextFileSafely(projectJsonPath, previousProjectContent);
    } catch {
      // Reported as failure below.
    }
    return failure(
      'STUDIO_PUBLISH_FAILED',
      'Canonical project files could not be written safely.',
    );
  }

  const validation = validateProjectDirectory({
    rootDir: path.resolve(rootDir),
    folderSlug: slug,
    localSceneComponentIds: context.project.localSceneIds,
  });
  if (!validation.valid) {
    if (previousPlanContent !== null) {
      try {
        writeTextFileSafely(planPath, previousPlanContent);
      } catch {
        // Report original validation failure and backup location.
      }
    }
    try {
      writeTextFileSafely(projectJsonPath, previousProjectContent);
    } catch {
      // Report original validation failure and backup location.
    }
    return failure(
      'STUDIO_PUBLISH_VALIDATION_FAILED',
      `Publish validation failed; canonical files were restored. ${validation.errors[0] ?? ''}`.trim(),
    );
  }

  const response: StudioPublishResponse = {
    slug,
    planKind,
    durationInFrames: totalDurationInFrames,
    updatedFiles: [
      path
        .relative(path.resolve(rootDir), planPath)
        .split(path.sep)
        .join('/'),
      path
        .relative(path.resolve(rootDir), projectJsonPath)
        .split(path.sep)
        .join('/'),
    ],
    backupPath: path
      .relative(path.resolve(rootDir), backupDir)
      .split(path.sep)
      .join('/'),
    warnings,
  };
  return {ok: true, response};
};
