import path from 'node:path';
import type {
  StudioImageGenerateResponse,
} from '../shared/api';
import type {StudioImageFormat} from '../shared/studio-document';
import {isValidStudioSlug} from '../shared/slug';
import {
  STUDIO_IMAGE_VALIDATION_MAX_BYTES,
  validateStudioImageBytes,
} from '../shared/image-validation';
import {
  isValidStudioImageDimensions,
  isValidStudioImageFormat,
  isValidStudioImagePrompt,
  isValidStudioImageProviderId,
} from '../shared/studio-image-plan';
import {loadStudioDocumentProjectContext} from './studio-document-validation';
import {collectSecretValues, sanitizeSafeErrorCode, sanitizeStudioText} from './sanitize';
import {
  DEFAULT_IMAGE_MAX_RESPONSE_BYTES,
  DEFAULT_IMAGE_TIMEOUT_MS,
  detectImageProviders,
  type DetectImageProvidersOptions,
  type DetectedImageProvider,
  type ImageGenerationRequest,
  type ImageGenerationResult,
} from './image-providers';
import {storeStudioGeneratedImageAsset} from './assets';

const ACTIVE_IMAGE_GENERATIONS = new Set<string>();
const SCENE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
const PROVIDER_STATUS_CODES: Readonly<Record<string, string>> = {
  unavailable: 'IMAGE_PROVIDER_UNAVAILABLE',
  'api-key-missing': 'IMAGE_PROVIDER_API_KEY_MISSING',
  'config-missing': 'IMAGE_PROVIDER_CONFIG_MISSING',
  'config-invalid': 'IMAGE_PROVIDER_CONFIG_INVALID',
};

export type GenerateStudioImageOptions = {
  readonly providers?: readonly DetectedImageProvider[];
  readonly detectOptions?: DetectImageProvidersOptions;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly signal?: AbortSignal;
};

export type StudioImageGenerationFailure = Extract<
  StudioImageGenerateResponse,
  {readonly ok: false}
>;

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const failure = (
  sceneId: string,
  code: string,
  message: string,
  secrets: readonly string[],
): StudioImageGenerationFailure => ({
  ok: false,
  sceneId,
  code:
    sanitizeSafeErrorCode(code) ??
    (code === code.toLowerCase() ? code.toUpperCase() : 'IMAGE_GENERATION_FAILED'),
  message: sanitizeStudioText(
    message,
    'Image generation failed safely.',
    secrets,
  ),
});

const CANCELLED_RESULT: ImageGenerationResult = {
  ok: false,
  code: 'IMAGE_CANCELLED',
  message: 'Image generation was cancelled.',
};

const runProviderWithGuards = async (
  generate: (request: ImageGenerationRequest) => Promise<ImageGenerationResult>,
  request: ImageGenerationRequest,
): Promise<ImageGenerationResult> => {
  if (request.signal?.aborted) {
    return CANCELLED_RESULT;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const racers: Array<Promise<ImageGenerationResult>> = [
      Promise.resolve().then(() => generate(request)),
      new Promise<ImageGenerationResult>((resolve) => {
        timer = setTimeout(() => {
          resolve({
            ok: false,
            code: 'IMAGE_PROVIDER_TIMEOUT',
            message: 'Image generation timed out.',
          });
        }, Math.max(1, request.timeoutMs));
      }),
    ];
    if (request.signal !== undefined) {
      racers.push(
        new Promise<ImageGenerationResult>((resolve) => {
          onAbort = () => resolve(CANCELLED_RESULT);
          request.signal?.addEventListener('abort', onAbort, {once: true});
        }),
      );
    }
    return await Promise.race(racers);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (request.signal !== undefined && onAbort !== undefined) {
      request.signal.removeEventListener('abort', onAbort);
    }
  }
};

export const generateStudioImage = async (
  rootDir: string,
  env: NodeJS.ProcessEnv,
  slug: string,
  input: unknown,
  options: GenerateStudioImageOptions = {},
): Promise<StudioImageGenerateResponse> => {
  const secrets = collectSecretValues(env);
  const rawSceneId =
    isPlainRecord(input) && typeof input.sceneId === 'string'
      ? input.sceneId
      : '';
  if (!isValidStudioSlug(slug)) {
    return failure(rawSceneId, 'INVALID_SLUG', 'The project slug is not valid.', secrets);
  }
  if (!isPlainRecord(input)) {
    return failure(rawSceneId, 'IMAGE_INVALID_REQUEST', 'Image request must be a JSON object.', secrets);
  }
  const allowedKeys = new Set([
    'sceneId',
    'prompt',
    'provider',
    'width',
    'height',
    'format',
  ]);
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    return failure(rawSceneId, 'IMAGE_INVALID_REQUEST', 'Image request contains an unexpected field.', secrets);
  }
  const {sceneId, prompt, provider: providerId, width, height, format} = input;
  if (
    typeof sceneId !== 'string' ||
    !SCENE_ID_PATTERN.test(sceneId) ||
    sceneId.length > 100
  ) {
    return failure(rawSceneId, 'IMAGE_INVALID_REQUEST', 'Scene id is not valid.', secrets);
  }
  if (!isValidStudioImagePrompt(prompt)) {
    return failure(
      sceneId,
      'IMAGE_INVALID_REQUEST',
      'Image prompt must be non-empty and within the supported length.',
      secrets,
    );
  }
  if (
    !isValidStudioImageProviderId(providerId) ||
    !isValidStudioImageFormat(format) ||
    !isValidStudioImageDimensions(width, height)
  ) {
    return failure(
      sceneId,
      'IMAGE_INVALID_REQUEST',
      'Image provider, dimensions, or format is not valid.',
      secrets,
    );
  }
  if (options.signal?.aborted) {
    return failure(sceneId, 'IMAGE_CANCELLED', 'Image generation was cancelled.', secrets);
  }
  const requestWidth = width as number;
  const requestHeight = height as number;
  const generationKey = `${path.resolve(rootDir)}|${slug}|${sceneId}`;
  if (ACTIVE_IMAGE_GENERATIONS.has(generationKey)) {
    return failure(
      sceneId,
      'IMAGE_GENERATION_IN_PROGRESS',
      'Image generation is already in progress for this scene.',
      secrets,
    );
  }
  ACTIVE_IMAGE_GENERATIONS.add(generationKey);

  try {
    const context = await loadStudioDocumentProjectContext(rootDir, slug);
    if (!context.valid) {
      const first = context.errors[0];
      const code =
        first?.code === 'PROJECT_NOT_FOUND'
          ? 'PROJECT_NOT_FOUND'
          : first?.code === 'INVALID_SLUG'
            ? 'INVALID_SLUG'
            : 'PROJECT_INVALID';
      return failure(
        sceneId,
        code,
        code === 'PROJECT_NOT_FOUND'
          ? 'Project was not found.'
          : 'Project is not valid for image generation.',
        secrets,
      );
    }
    if (options.signal?.aborted) {
      return failure(sceneId, 'IMAGE_CANCELLED', 'Image generation was cancelled.', secrets);
    }
    const providers =
      options.providers ??
      (await detectImageProviders(env, options.detectOptions ?? {}));
    const provider = providers.find(
      (candidate) => candidate.status.id === providerId,
    );
    if (provider === undefined) {
      return failure(
        sceneId,
        'IMAGE_PROVIDER_UNKNOWN',
        'The selected image provider is not available on this server.',
        secrets,
      );
    }
    if (!provider.status.available || provider.generate === null) {
      return failure(
        sceneId,
        PROVIDER_STATUS_CODES[provider.status.status] ??
          'IMAGE_PROVIDER_UNAVAILABLE',
        provider.status.message,
        secrets,
      );
    }
    const capabilities = provider.status.capabilities;
    if (
      !capabilities.sizes.some(
        (size) =>
          size.width === requestWidth && size.height === requestHeight,
      )
    ) {
      return failure(
        sceneId,
        'IMAGE_UNSUPPORTED_SIZE',
        'The requested image dimensions are not supported by the selected provider.',
        secrets,
      );
    }
    if (!capabilities.formats.includes(format)) {
      return failure(
        sceneId,
        'IMAGE_UNSUPPORTED_FORMAT',
        'The requested image format is not supported by the selected provider.',
        secrets,
      );
    }
    if (prompt.length > capabilities.maxPromptLength) {
      return failure(
        sceneId,
        'IMAGE_PROMPT_TOO_LONG',
        'The image prompt exceeds the provider supported length.',
        secrets,
      );
    }
    const timeoutMs = Math.max(
      1,
      options.timeoutMs ??
        options.detectOptions?.remoteTimeoutMs ??
        DEFAULT_IMAGE_TIMEOUT_MS,
    );
    const maxResponseBytes = Math.max(
      1,
      Math.min(
        options.maxResponseBytes ??
          options.detectOptions?.remoteMaxResponseBytes ??
          DEFAULT_IMAGE_MAX_RESPONSE_BYTES,
        DEFAULT_IMAGE_MAX_RESPONSE_BYTES,
      ),
    );
    const result = await runProviderWithGuards(provider.generate, {
      prompt,
      width: requestWidth,
      height: requestHeight,
      format,
      timeoutMs,
      maxResponseBytes,
      ...(options.signal !== undefined ? {signal: options.signal} : {}),
    });
    if (options.signal?.aborted) {
      return failure(sceneId, 'IMAGE_CANCELLED', 'Image generation was cancelled.', secrets);
    }
    if (!result.ok) {
      return failure(sceneId, result.code, result.message, secrets);
    }
    if (
      result.bytes.length === 0 ||
      result.bytes.length > STUDIO_IMAGE_VALIDATION_MAX_BYTES ||
      result.bytes.length > maxResponseBytes
    ) {
      return failure(
        sceneId,
        'IMAGE_TOO_LARGE',
        'Generated image is empty or exceeds the safe size limit.',
        secrets,
      );
    }
    const validation = validateStudioImageBytes(result.bytes, {
      maxBytes: STUDIO_IMAGE_VALIDATION_MAX_BYTES,
    });
    if (!validation.ok) {
      return failure(
        sceneId,
        validation.code === 'IMAGE_TOO_LARGE'
          ? 'IMAGE_TOO_LARGE'
          : validation.code === 'IMAGE_DIMENSIONS_INVALID'
            ? 'IMAGE_DIMENSIONS_INVALID'
            : 'IMAGE_INVALID_RESPONSE',
        validation.message,
        secrets,
      );
    }
    if (validation.format !== format) {
      return failure(
        sceneId,
        'IMAGE_INVALID_RESPONSE',
        'Generated image format does not match the requested format.',
        secrets,
      );
    }
    if (
      validation.width !== requestWidth ||
      validation.height !== requestHeight
    ) {
      return failure(
        sceneId,
        'IMAGE_DIMENSIONS_MISMATCH',
        'Generated image dimensions do not match the requested dimensions.',
        secrets,
      );
    }
    const baseName =
      `image_${sceneId.toLowerCase()}`.replace(/[^a-z0-9_-]/g, '_').slice(0, 60) ||
      'image';
    const stored = storeStudioGeneratedImageAsset(rootDir, slug, {
      baseName,
      extension: validation.format,
      bytes: result.bytes,
    });
    if (!stored.ok) {
      const code =
        stored.code === 'ASSET_IMPORT_TOO_LARGE'
          ? 'IMAGE_TOO_LARGE'
          : stored.code === 'ASSET_IMPORT_UNSUPPORTED' ||
              stored.code === 'ASSET_IMPORT_INVALID'
            ? 'IMAGE_INVALID_RESPONSE'
            : stored.code;
      return failure(sceneId, code, stored.message, secrets);
    }
    return {
      ok: true,
      sceneId,
      provider: provider.status.id,
      width: stored.response.width,
      height: stored.response.height,
      format: stored.response.format as StudioImageFormat,
      mimeType: stored.response.mimeType,
      asset: stored.response.asset,
    };
  } catch {
    return failure(
      sceneId,
      'IMAGE_GENERATION_FAILED',
      'Image generation failed safely.',
      secrets,
    );
  } finally {
    ACTIVE_IMAGE_GENERATIONS.delete(generationKey);
  }
};
