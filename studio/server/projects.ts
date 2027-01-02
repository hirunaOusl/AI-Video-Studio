import {lstatSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {loadAiConfig} from '../../scripts/lib/ai/ai-config';
import {isAiIntegrationError} from '../../scripts/lib/ai/errors';
import {
  discoverProjects,
  type InvalidDiscoveredProject,
  type ValidDiscoveredProject,
} from '../../scripts/lib/project-discovery';
import {
  GENERATED_PROJECTS_RELATIVE_PATH,
  generateProjectsRegistrySource,
} from '../../scripts/lib/project-registry-generator';
import {readGeneratedRegistrySnapshot} from '../../scripts/sync-projects';
import {resolveLegacyScenePlan} from '../../src/lib/resolve-plan';
import type {
  StudioAiStatus,
  StudioProjectDetailResponse,
  StudioProjectSummary,
  StudioProjectsResponse,
  StudioScenesResponse,
  StudioValidationStatus,
} from '../shared/api';
import {collectSecretValues, sanitizeStudioErrors} from './sanitize';

const getRegistryStatus = async (
  rootDir: string,
  discovery: Awaited<ReturnType<typeof discoverProjects>>,
): Promise<boolean> => {
  try {
    const expectedSource = generateProjectsRegistrySource(discovery);
    const snapshot = readGeneratedRegistrySnapshot(
      path.join(rootDir, GENERATED_PROJECTS_RELATIVE_PATH),
    );
    return snapshot.exists && snapshot.content === expectedSource;
  } catch {
    return false;
  }
};

const findLatestModifiedMs = (entryPath: string, current: number): number => {
  let stats;
  try {
    stats = lstatSync(entryPath);
  } catch {
    return current;
  }
  if (stats.isSymbolicLink()) {
    return current;
  }
  if (stats.isFile()) {
    return Math.max(current, stats.mtimeMs);
  }
  if (!stats.isDirectory()) {
    return current;
  }
  let latest = current;
  let entries;
  try {
    entries = readdirSync(entryPath, {withFileTypes: true});
  } catch {
    return latest;
  }
  for (const entry of entries) {
    latest = findLatestModifiedMs(path.join(entryPath, entry.name), latest);
  }
  return latest;
};

const summarizeValidProject = (
  rootDir: string,
  project: ValidDiscoveredProject,
  registryUpToDate: boolean,
): StudioProjectSummary => {
  const manifest = project.project;
  const sceneCount =
    project.planKind === 'script'
      ? project.resolvedPlan.scenes.length
      : project.scenePlan.scenes.length;
  const resolvedRoot = path.resolve(rootDir);
  const projectDir = path.join(resolvedRoot, 'projects', project.slug);
  let createdAt = new Date(0).toISOString();
  let updatedAt = createdAt;
  try {
    const stats = lstatSync(path.join(projectDir, 'project.json'));
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error('project.json must be a regular file');
    }
    const createdMs =
      stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs;
    createdAt = new Date(createdMs).toISOString();
    let latestMs = stats.mtimeMs;
    latestMs = findLatestModifiedMs(projectDir, latestMs);
    latestMs = findLatestModifiedMs(
      path.join(resolvedRoot, 'public', 'projects', project.slug),
      latestMs,
    );
    updatedAt = new Date(latestMs).toISOString();
  } catch {
    // Keep deterministic fallback if metadata cannot be inspected.
  }
  let hasStudioDocument = false;
  try {
    const studioStats = lstatSync(path.join(projectDir, 'studio.json'));
    hasStudioDocument = !studioStats.isSymbolicLink() && studioStats.isFile();
  } catch {
    hasStudioDocument = false;
  }
  return {
    slug: project.slug,
    title: manifest.title,
    ...(typeof manifest.description === 'string'
      ? {description: manifest.description}
      : {}),
    template: manifest.template,
    style: manifest.style,
    compositionId: manifest.compositionId,
    planKind: project.planKind,
    fps: manifest.fps,
    width: manifest.width,
    height: manifest.height,
    aspectRatio: manifest.aspectRatio,
    durationInFrames: manifest.durationInFrames,
    durationSeconds: project.durationSeconds,
    sceneCount,
    valid: true,
    errors: [],
    previewAvailable: registryUpToDate,
    hasStudioDocument,
    createdAt,
    updatedAt,
  };
};

const describeInvalidProject = (
  project: InvalidDiscoveredProject,
  secrets: readonly string[],
) => ({
  slug: project.slug,
  valid: false as const,
  errors: sanitizeStudioErrors(
    project.errors,
    'Project validation failed safely.',
    secrets,
  ),
  previewAvailable: false as const,
});

const findProject = (
  discovery: Awaited<ReturnType<typeof discoverProjects>>,
  slug: string,
):
  | {readonly kind: 'valid'; readonly project: ValidDiscoveredProject}
  | {readonly kind: 'invalid'; readonly project: InvalidDiscoveredProject}
  | {readonly kind: 'missing'} => {
  const valid = discovery.valid.find((project) => project.slug === slug);
  if (valid) {
    return {kind: 'valid', project: valid};
  }
  const invalid = discovery.invalid.find((project) => project.slug === slug);
  if (invalid) {
    return {kind: 'invalid', project: invalid};
  }
  return {kind: 'missing'};
};

export const listStudioProjects = async (
  rootDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<StudioProjectsResponse> => {
  const discovery = await discoverProjects(rootDir);
  const registryUpToDate = await getRegistryStatus(rootDir, discovery);
  const secrets = collectSecretValues(env);
  return {
    projects: discovery.valid.map((project) =>
      summarizeValidProject(rootDir, project, registryUpToDate),
    ),
    invalidProjects: discovery.invalid.map((project) =>
      describeInvalidProject(project, secrets),
    ),
    registry: {upToDate: registryUpToDate},
  };
};

export const getStudioProjectDetail = async (
  rootDir: string,
  slug: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<StudioProjectDetailResponse | null> => {
  const discovery = await discoverProjects(rootDir);
  const secrets = collectSecretValues(env);
  const match = findProject(discovery, slug);
  if (match.kind === 'missing') {
    return null;
  }
  if (match.kind === 'invalid') {
    const errors = sanitizeStudioErrors(
      match.project.errors,
      'Project validation failed safely.',
      secrets,
    );
    const validation: StudioValidationStatus = {
      slug,
      valid: false,
      errors,
    };
    return {valid: false, slug, errors, validation};
  }
  const registryUpToDate = await getRegistryStatus(rootDir, discovery);
  const project = summarizeValidProject(rootDir, match.project, registryUpToDate);
  const validation: StudioValidationStatus = {
    slug,
    valid: true,
    errors: [],
  };
  return {valid: true, project, validation};
};

export const getStudioProjectScenes = async (
  rootDir: string,
  slug: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<StudioScenesResponse | null> => {
  const discovery = await discoverProjects(rootDir);
  const secrets = collectSecretValues(env);
  const match = findProject(discovery, slug);
  if (match.kind === 'missing') {
    return null;
  }
  if (match.kind === 'invalid') {
    return {
      valid: false,
      slug,
      errors: sanitizeStudioErrors(
        match.project.errors,
        'Project validation failed safely.',
        secrets,
      ),
    };
  }
  const project = match.project;
  const manifest = project.project;
  const resolvedPlan =
    project.planKind === 'script'
      ? project.resolvedPlan
      : resolveLegacyScenePlan(
          project.scenePlan,
          manifest.fps,
          manifest.title,
        );
  return {
    valid: true,
    slug: project.slug,
    title: manifest.title,
    template: manifest.template,
    style: manifest.style,
    compositionId: manifest.compositionId,
    planKind: project.planKind,
    fps: manifest.fps,
    width: manifest.width,
    height: manifest.height,
    durationInFrames: manifest.durationInFrames,
    durationSeconds: project.durationSeconds,
    scenes: resolvedPlan.scenes.map((scene) => ({
      id: scene.id,
      component: scene.component,
      slot: scene.slot,
      title: scene.title,
      startFrame: scene.startFrame,
      durationInFrames: scene.durationInFrames,
      ...(scene.notes !== undefined ? {notes: scene.notes} : {}),
    })),
  };
};

export const getStudioProjectValidation = async (
  rootDir: string,
  slug: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<StudioValidationStatus | null> => {
  const discovery = await discoverProjects(rootDir);
  const secrets = collectSecretValues(env);
  const match = findProject(discovery, slug);
  if (match.kind === 'missing') {
    return null;
  }
  if (match.kind === 'invalid') {
    return {
      slug,
      valid: false,
      errors: sanitizeStudioErrors(
        match.project.errors,
        'Project validation failed safely.',
        secrets,
      ),
    };
  }
  return {slug, valid: true, errors: []};
};

const getStudioSafeAiStatusMessage = (
  provider: string,
  model: string,
  apiKeyEnvVar: string,
  apiKeyPresent: boolean,
): string => {
  return apiKeyPresent
    ? `AI provider "${provider}" is configured with model "${model}" and the API key environment variable "${apiKeyEnvVar}" is set.`
    : `AI provider "${provider}" is configured with model "${model}", but the API key environment variable "${apiKeyEnvVar}" is not set.`;
};

export const getStudioAiStatus = (
  rootDir: string,
  env: NodeJS.ProcessEnv = process.env,
): StudioAiStatus => {
  let config;
  try {
    config = loadAiConfig({rootDir});
  } catch (error) {
    if (isAiIntegrationError(error) && error.code === 'CONFIG_MISSING') {
      return {
        configured: false,
        available: false,
        status: 'config-missing',
        provider: null,
        model: null,
        modelId: null,
        apiKeyEnvVar: null,
        apiKeyPresent: false,
        message: 'AI provider configuration is missing.',
      };
    }
    if (isAiIntegrationError(error) && error.code === 'CONFIG_INVALID') {
      return {
        configured: false,
        available: false,
        status: 'config-invalid',
        provider: null,
        model: null,
        modelId: null,
        apiKeyEnvVar: null,
        apiKeyPresent: false,
        message: 'AI provider configuration is invalid.',
      };
    }
    return {
      configured: false,
      available: false,
      status: 'unavailable',
      provider: null,
      model: null,
      modelId: null,
      apiKeyEnvVar: null,
      apiKeyPresent: false,
      message: 'AI provider status is unavailable.',
    };
  }

  const rawKey = env[config.apiKeyEnvVar];
  const apiKeyPresent =
    typeof rawKey === 'string' && rawKey.trim().length > 0;
  return {
    configured: true,
    available: apiKeyPresent,
    status: apiKeyPresent ? 'ready' : 'api-key-missing',
    provider: config.provider,
    model: config.model,
    modelId: config.modelId,
    apiKeyEnvVar: config.apiKeyEnvVar,
    apiKeyPresent,
    message: getStudioSafeAiStatusMessage(
      config.provider,
      config.model,
      config.apiKeyEnvVar,
      apiKeyPresent,
    ),
  };
};
