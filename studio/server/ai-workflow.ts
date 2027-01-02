import type {
  StudioAiDraftApplyResponse,
  StudioAiDraftGenerateResponse,
  StudioAiDraftInspectResponse,
  StudioAiDraftSummary,
  StudioAiDraftApproveResponse,
} from '../shared/api';
import {isValidStudioSlug} from '../shared/slug';
import {createAiClient} from '../../scripts/lib/ai/ai-client';
import {approveDraft} from '../../scripts/lib/ai/draft-approval';
import {applyDraft, checkApplyDraft} from '../../scripts/lib/ai/draft-apply';
import {
  inspectDraft,
  saveDraft,
} from '../../scripts/lib/ai/draft-storage';
import {
  buildProjectDraft,
  validateProjectDraftSlug,
} from '../../scripts/lib/ai/project-draft';
import {buildSceneCatalogContext} from '../../scripts/lib/ai/scene-catalog-context';
import {
  generateValidatedScript,
  type ScriptGenerationClient,
} from '../../scripts/lib/ai/script-generation';
import {discoverProjects} from '../../scripts/lib/project-discovery';
import {collectSecretValues, sanitizeStudioText} from './sanitize';

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const MAX_BRIEF_CHARS = 20_000;
const MAX_TITLE_CHARS = 160;

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const summarizeInspection = (
  inspection: Extract<ReturnType<typeof inspectDraft>, {readonly valid: true}>,
): StudioAiDraftSummary => {
  return {
    slug: inspection.slug,
    draftId: inspection.draftId,
    relativeDirectory: inspection.relativeDirectory,
    title: inspection.draft.metadata.title,
    template: inspection.draft.metadata.template,
    style: inspection.draft.metadata.style,
    compositionId: inspection.draft.metadata.compositionId,
    fps: inspection.draft.metadata.fps,
    width: inspection.draft.metadata.width,
    height: inspection.draft.metadata.height,
    aspectRatio: inspection.draft.metadata.aspectRatio,
    durationInFrames: inspection.validation.totalDurationInFrames,
    durationSeconds: inspection.validation.durationSeconds,
    sceneCount: inspection.validation.sceneCount,
    scenes: inspection.draft.script.scenes.map((scene) => ({
      id: scene.id,
      component: scene.component,
      slot: scene.slot,
      title: scene.title,
      durationInFrames: scene.durationInFrames,
    })),
  };
};

export const generateStudioAiDraft = async (
  rootDir: string,
  env: NodeJS.ProcessEnv,
  input: unknown,
  options: {readonly client?: ScriptGenerationClient} = {},
): Promise<StudioAiDraftGenerateResponse> => {
  const secrets = collectSecretValues(env);
  const fallback = 'AI draft generation failed safely.';
  const errorResponse = (
    slug: string,
    errors: readonly string[],
  ): StudioAiDraftGenerateResponse => ({
    valid: false,
    slug,
    errors: errors.map((error) =>
      sanitizeStudioText(error, fallback, secrets),
    ),
  });
  if (!isPlainRecord(input)) {
    return errorResponse('', ['Request body must be a JSON object.']);
  }
  const allowedKeys = new Set([
    'slug',
    'title',
    'brief',
    'template',
    'style',
  ]);
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    return errorResponse('', ['Request body contains an unexpected field.']);
  }
  const slug = input.slug;
  const title = input.title;
  const brief = input.brief;
  const template = input.template ?? 'explainer';
  const style = input.style ?? 'cinematic-dark';
  if (typeof slug !== 'string' || !isValidStudioSlug(slug)) {
    return errorResponse('', ['Project slug is not valid.']);
  }
  if (
    typeof title !== 'string' ||
    title.trim().length === 0 ||
    title.length > MAX_TITLE_CHARS
  ) {
    return errorResponse(slug, ['Title must be a non-empty string.']);
  }
  if (
    typeof brief !== 'string' ||
    brief.trim().length === 0 ||
    brief.length > MAX_BRIEF_CHARS
  ) {
    return errorResponse(slug, [
      `Brief must be non-empty text up to ${MAX_BRIEF_CHARS} characters.`,
    ]);
  }
  if (
    typeof template !== 'string' ||
    template.trim().length === 0 ||
    typeof style !== 'string' ||
    style.trim().length === 0
  ) {
    return errorResponse(slug, ['Template and style must be non-empty strings.']);
  }

  try {
    const context = buildSceneCatalogContext(rootDir);
    validateProjectDraftSlug(slug, context.projectSchema);
    const discovery = await discoverProjects(rootDir);
    const client =
      options.client ?? createAiClient({rootDir, env});
    const generation = await generateValidatedScript({
      brief,
      context,
      project: {slug, title: title.trim(), template, style},
      client,
    });
    if (!generation.valid) {
      return errorResponse(
        slug,
        generation.errors.length > 0
          ? generation.errors
          : ['AI script generation returned no valid result.'],
      );
    }
    const draft = buildProjectDraft({
      metadata: {slug, title: title.trim(), template, style},
      generation,
      context,
      existingProjects: discovery.valid.map((project) => ({
        slug: project.slug,
        compositionId: project.project.compositionId,
      })),
    });
    const saved = saveDraft(rootDir, draft);
    if (!saved.valid) {
      return errorResponse(slug, saved.errors);
    }
    const inspection = inspectDraft(rootDir, slug);
    if (!inspection.valid) {
      return errorResponse(slug, inspection.errors);
    }
    return {
      valid: true,
      slug: saved.slug,
      draftId: saved.draftId,
      relativeDirectory: saved.relativeDirectory,
      summary: summarizeInspection(inspection),
    };
  } catch (error) {
    return errorResponse(slug, [
      error instanceof Error ? error.message : fallback,
    ]);
  }
};

export const inspectStudioAiDraft = (
  rootDir: string,
  slug: string,
): StudioAiDraftInspectResponse => {
  if (!isValidStudioSlug(slug)) {
    return {valid: false, slug, errors: ['Project slug is not valid.']};
  }
  try {
    const inspection = inspectDraft(rootDir, slug);
    if (!inspection.valid) {
      return {valid: false, slug: inspection.slug, errors: inspection.errors};
    }
    return {valid: true, summary: summarizeInspection(inspection)};
  } catch {
    return {
      valid: false,
      slug,
      errors: ['Draft could not be inspected safely.'],
    };
  }
};

export const approveStudioAiDraft = (
  rootDir: string,
  slug: string,
  input: unknown,
): StudioAiDraftApproveResponse => {
  if (!isValidStudioSlug(slug) || !isPlainRecord(input)) {
    return {
      valid: false,
      slug,
      errors: ['Valid project slug and draftId are required.'],
    };
  }
  const draftId = input.draftId;
  if (typeof draftId !== 'string' || !SHA256_HEX_PATTERN.test(draftId)) {
    return {valid: false, slug, errors: ['Invalid draft ID.']};
  }
  try {
    const result = approveDraft(rootDir, slug, draftId);
    if (!result.valid) {
      return {valid: false, slug: result.slug, errors: result.errors};
    }
    return {
      valid: true,
      slug: result.slug,
      draftId: result.draftId,
      approvalRelativePath: result.approvalRelativePath,
    };
  } catch {
    return {valid: false, slug, errors: ['Draft approval failed safely.']};
  }
};

export const applyStudioAiDraft = async (
  rootDir: string,
  slug: string,
  input: unknown,
): Promise<StudioAiDraftApplyResponse> => {
  if (!isValidStudioSlug(slug) || !isPlainRecord(input)) {
    return {
      valid: false,
      slug,
      draftId: null,
      applied: false,
      errors: ['Valid project slug and draftId are required.'],
    };
  }
  const allowedKeys = new Set(['draftId', 'check']);
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    return {
      valid: false,
      slug,
      draftId: null,
      applied: false,
      errors: ['Request body contains an unexpected field.'],
    };
  }
  const draftId = input.draftId;
  if (typeof draftId !== 'string' || !SHA256_HEX_PATTERN.test(draftId)) {
    return {
      valid: false,
      slug,
      draftId: null,
      applied: false,
      errors: ['Invalid draft ID.'],
    };
  }
  if (input.check !== undefined && typeof input.check !== 'boolean') {
    return {
      valid: false,
      slug,
      draftId,
      applied: false,
      errors: ['check must be a boolean when provided.'],
    };
  }
  try {
    if (input.check === true) {
      const check = await checkApplyDraft(rootDir, slug, draftId);
      if (!check.valid) {
        return {
          valid: false,
          slug: check.slug,
          draftId: check.draftId,
          applied: false,
          errors: check.errors,
        };
      }
      return {
        valid: true,
        slug: check.slug,
        draftId: check.draftId,
        applied: false,
        targetRelativePath: check.targetRelativePath,
        registryRelativePath: check.registryRelativePath,
      };
    }
    const applied = await applyDraft(rootDir, slug, {draftId});
    if (!applied.valid) {
      return {
        valid: false,
        slug: applied.slug,
        draftId: applied.draftId,
        applied: applied.applied,
        errors: applied.errors,
        recoveryRequired: applied.recoveryRequired,
      };
    }
    return {
      valid: true,
      slug: applied.slug,
      draftId: applied.draftId,
      applied: true,
      targetRelativePath: applied.targetRelativePath,
      registryRelativePath: applied.registryRelativePath,
      approvalConsumed: true,
    };
  } catch {
    return {
      valid: false,
      slug,
      draftId,
      applied: false,
      errors: ['Draft apply failed safely.'],
    };
  }
};
