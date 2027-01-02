import {promises as dnsPromises} from 'node:dns';
import {isIP} from 'node:net';
import type {
  StudioImageCapabilities,
  StudioImageProviderSize,
  StudioImageProviderStatus,
  StudioImageStatusResponse,
} from '../shared/api';
import type {StudioImageFormat} from '../shared/studio-document';
import {
  STUDIO_IMAGE_PROMPT_MAX_LENGTH,
  isValidStudioImageDimensions,
  isValidStudioImageFormat,
  isValidStudioImageProviderId,
} from '../shared/studio-image-plan';
import {
  STUDIO_IMAGE_VALIDATION_MAX_BYTES,
  validateStudioImageBytes,
} from '../shared/image-validation';
import {isUnsafeTtsAddress} from './tts-providers';

export const STUDIO_IMAGE_BASE_URL_ENV = 'STUDIO_IMAGE_BASE_URL';
export const STUDIO_IMAGE_API_KEY_ENV = 'STUDIO_IMAGE_API_KEY';
export const STUDIO_IMAGE_MODEL_ENV = 'STUDIO_IMAGE_MODEL';
export const STUDIO_IMAGE_SIZES_ENV = 'STUDIO_IMAGE_SIZES';
export const STUDIO_IMAGE_FORMATS_ENV = 'STUDIO_IMAGE_FORMATS';

export const IMAGE_PROVIDER_OPENAI_COMPATIBLE = 'openai-compatible';
export const DEFAULT_IMAGE_TIMEOUT_MS = 60_000;
export const DEFAULT_IMAGE_MAX_RESPONSE_BYTES = 24 * 1024 * 1024;

export const DEFAULT_IMAGE_SIZES: readonly StudioImageProviderSize[] = [
  {width: 1024, height: 1024},
  {width: 1536, height: 1024},
  {width: 1024, height: 1536},
];

export const DEFAULT_IMAGE_FORMATS: readonly StudioImageFormat[] = [
  'png',
  'jpg',
  'webp',
];

export type ImageGenerationRequest = {
  readonly prompt: string;
  readonly width: number;
  readonly height: number;
  readonly format: StudioImageFormat;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly signal?: AbortSignal;
};

export type ImageGenerationResult =
  | {
      readonly ok: true;
      readonly bytes: Buffer;
      readonly format: StudioImageFormat;
    }
  | {readonly ok: false; readonly code: string; readonly message: string};

export type DetectedImageProvider = {
  readonly status: StudioImageProviderStatus;
  readonly generate:
    | ((request: ImageGenerationRequest) => Promise<ImageGenerationResult>)
    | null;
};

export type ImageLookupAddress = {
  readonly address: string;
  readonly family?: number;
};

export type ImageLookup = (
  hostname: string,
) => Promise<readonly ImageLookupAddress[]>;

export type ImageFetchLike = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export type DetectImageProvidersOptions = {
  readonly remoteFetch?: ImageFetchLike;
  readonly remoteLookup?: ImageLookup;
  readonly remoteTimeoutMs?: number;
  readonly remoteMaxResponseBytes?: number;
};

const normalizeEnv = (env: NodeJS.ProcessEnv, name: string): string => {
  const raw = env[name];
  return typeof raw === 'string' ? raw.trim() : '';
};

const validateRemoteBaseUrl = (
  raw: string,
): {readonly ok: true; readonly url: URL} | {readonly ok: false; readonly message: string} => {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return {ok: false, message: 'Remote image provider base URL is not a valid URL.'};
  }
  if (parsed.protocol !== 'https:') {
    return {ok: false, message: 'Remote image provider base URL must use HTTPS.'};
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      message: 'Remote image provider base URL must not include embedded credentials.',
    };
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return {
      ok: false,
      message: 'Remote image provider base URL must not include a query string or fragment.',
    };
  }
  if (parsed.port.length > 0 && parsed.port !== '443') {
    return {
      ok: false,
      message: 'Remote image provider base URL must use the standard HTTPS port.',
    };
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return {
      ok: false,
      message: 'Remote image provider base URL must not target local hostnames.',
    };
  }
  if (isIP(hostname) !== 0 && isUnsafeTtsAddress(hostname)) {
    return {
      ok: false,
      message:
        'Remote image provider base URL must not target private or local addresses.',
    };
  }
  return {ok: true, url: parsed};
};

const parseSizes = (
  raw: string,
): readonly StudioImageProviderSize[] | null => {
  if (raw.length === 0) {
    return DEFAULT_IMAGE_SIZES;
  }
  const values = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (values.length === 0 || values.length > 12) {
    return null;
  }
  const sizes: StudioImageProviderSize[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const match = /^(\d{2,4})x(\d{2,4})$/.exec(value);
    if (match === null) {
      return null;
    }
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (
      !isValidStudioImageDimensions(width, height) ||
      !Number.isInteger(width) ||
      !Number.isInteger(height)
    ) {
      return null;
    }
    const key = `${width}x${height}`;
    if (!seen.has(key)) {
      seen.add(key);
      sizes.push({width, height});
    }
  }
  return sizes;
};

const parseFormats = (raw: string): readonly StudioImageFormat[] | null => {
  if (raw.length === 0) {
    return DEFAULT_IMAGE_FORMATS;
  }
  const values = raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  if (values.length === 0 || values.length > 6) {
    return null;
  }
  const formats: StudioImageFormat[] = [];
  for (const value of values) {
    const normalized = value === 'jpeg' ? 'jpg' : value;
    if (!isValidStudioImageFormat(normalized)) {
      return null;
    }
    if (!formats.includes(normalized)) {
      formats.push(normalized);
    }
  }
  return formats.length > 0 ? formats : null;
};

const readLimitedFetchBody = async (
  response: Response,
  maxBytes: number,
): Promise<Buffer | null> => {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null && /^\d+$/.test(contentLength.trim())) {
    if (Number(contentLength.trim()) > maxBytes) {
      return null;
    }
  }
  if (response.body !== null) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) {
          break;
        }
        if (value === undefined) {
          continue;
        }
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancellation errors while enforcing the size limit.
          }
          return null;
        }
        chunks.push(value);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore lock release errors.
      }
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  }
  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > maxBytes) {
    return null;
  }
  return Buffer.from(arrayBuffer);
};

const defaultRemoteLookup: ImageLookup = async (hostname) => {
  const results = await dnsPromises.lookup(hostname, {all: true, verbatim: true});
  return results.map((entry) => ({
    address: entry.address,
    family: entry.family,
  }));
};

const createRemoteImageProvider = (
  env: NodeJS.ProcessEnv,
  options: DetectImageProvidersOptions,
): DetectedImageProvider => {
  const baseUrlRaw = normalizeEnv(env, STUDIO_IMAGE_BASE_URL_ENV);
  const apiKey = normalizeEnv(env, STUDIO_IMAGE_API_KEY_ENV);
  const model = normalizeEnv(env, STUDIO_IMAGE_MODEL_ENV);
  const sizesRaw = normalizeEnv(env, STUDIO_IMAGE_SIZES_ENV);
  const formatsRaw = normalizeEnv(env, STUDIO_IMAGE_FORMATS_ENV);
  const apiKeyPresent = apiKey.length > 0;
  const sizes = parseSizes(sizesRaw) ?? DEFAULT_IMAGE_SIZES;
  const formats = parseFormats(formatsRaw) ?? DEFAULT_IMAGE_FORMATS;
  const base = {
    id: IMAGE_PROVIDER_OPENAI_COMPATIBLE,
    label: 'OpenAI-compatible image endpoint',
    kind: 'remote' as const,
    apiKeyEnvVar: STUDIO_IMAGE_API_KEY_ENV,
    apiKeyPresent,
    model: model.length > 0 ? model : null,
    capabilities: {
      sizes,
      formats,
      maxPromptLength: STUDIO_IMAGE_PROMPT_MAX_LENGTH,
    } satisfies StudioImageCapabilities,
  };
  const makeUnavailable = (
    status: StudioImageProviderStatus['status'],
    message: string,
  ): DetectedImageProvider => ({
    status: {
      ...base,
      status,
      available: false,
      message,
    },
    generate: null,
  });

  if (
    baseUrlRaw.length === 0 &&
    !apiKeyPresent &&
    model.length === 0
  ) {
    return makeUnavailable(
      'config-missing',
      `No image-generation provider is configured. Set ${STUDIO_IMAGE_BASE_URL_ENV}, ${STUDIO_IMAGE_MODEL_ENV}, and ${STUDIO_IMAGE_API_KEY_ENV} on the server. Manual image import and prompt editing remain available.`,
    );
  }
  if (baseUrlRaw.length === 0) {
    return makeUnavailable(
      'config-invalid',
      `Remote image provider requires ${STUDIO_IMAGE_BASE_URL_ENV}.`,
    );
  }
  const urlCheck = validateRemoteBaseUrl(baseUrlRaw);
  if (!urlCheck.ok) {
    return makeUnavailable('config-invalid', urlCheck.message);
  }
  if (!apiKeyPresent) {
    return makeUnavailable(
      'api-key-missing',
      `Image provider API key is missing. Set ${STUDIO_IMAGE_API_KEY_ENV} on the server.`,
    );
  }
  if (model.length === 0) {
    return makeUnavailable(
      'config-invalid',
      `Remote image provider requires ${STUDIO_IMAGE_MODEL_ENV}.`,
    );
  }
  if (parseSizes(sizesRaw) === null) {
    return makeUnavailable(
      'config-invalid',
      `${STUDIO_IMAGE_SIZES_ENV} must contain up to 12 valid WIDTHxHEIGHT sizes.`,
    );
  }
  if (parseFormats(formatsRaw) === null) {
    return makeUnavailable(
      'config-invalid',
      `${STUDIO_IMAGE_FORMATS_ENV} must contain supported png, jpg, or webp formats.`,
    );
  }

  const fetchImpl = options.remoteFetch ?? fetch;
  const lookup = options.remoteLookup ?? defaultRemoteLookup;
  const maxTimeout = options.remoteTimeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
  const maxResponse = options.remoteMaxResponseBytes ?? DEFAULT_IMAGE_MAX_RESPONSE_BYTES;
  const capabilities = base.capabilities;

  const generate = async (
    request: ImageGenerationRequest,
  ): Promise<ImageGenerationResult> => {
    const requestedSizeSupported = capabilities.sizes.some(
      (size) => size.width === request.width && size.height === request.height,
    );
    if (!requestedSizeSupported) {
      return {
        ok: false,
        code: 'IMAGE_UNSUPPORTED_SIZE',
        message: 'The requested image dimensions are not supported by this provider.',
      };
    }
    if (!capabilities.formats.includes(request.format)) {
      return {
        ok: false,
        code: 'IMAGE_UNSUPPORTED_FORMAT',
        message: 'The requested image format is not supported by this provider.',
      };
    }
    if (request.prompt.length > capabilities.maxPromptLength) {
      return {
        ok: false,
        code: 'IMAGE_PROMPT_TOO_LONG',
        message: 'The image prompt exceeds the provider supported length.',
      };
    }
    const recheckedUrl = validateRemoteBaseUrl(baseUrlRaw);
    if (!recheckedUrl.ok) {
      return {
        ok: false,
        code: 'IMAGE_PROVIDER_CONFIG_INVALID',
        message: recheckedUrl.message,
      };
    }
    const hostname = recheckedUrl.url.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '');
    if (isIP(hostname) === 0) {
      let addresses: readonly ImageLookupAddress[];
      try {
        addresses = await lookup(hostname);
      } catch {
        return {
          ok: false,
          code: 'IMAGE_NETWORK_ERROR',
          message: 'Image provider host could not be resolved.',
        };
      }
      if (
        addresses.length === 0 ||
        addresses.some((entry) => isUnsafeTtsAddress(entry.address))
      ) {
        return {
          ok: false,
          code: 'IMAGE_URL_BLOCKED',
          message: 'Image provider host resolved to a blocked address.',
        };
      }
    }
    if (request.signal?.aborted) {
      return {
        ok: false,
        code: 'IMAGE_CANCELLED',
        message: 'Image generation was cancelled.',
      };
    }
    const controller = new AbortController();
    let timedOut = false;
    const effectiveTimeout = Math.max(1, Math.min(request.timeoutMs, maxTimeout));
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeout);
    const onExternalAbort = (): void => controller.abort();
    request.signal?.addEventListener('abort', onExternalAbort, {once: true});
    try {
      const endpoint = `${baseUrlRaw.replace(/\/+$/, '')}/images/generations`;
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          prompt: request.prompt,
          n: 1,
          size: `${request.width}x${request.height}`,
          response_format: request.format === 'jpg' ? 'jpeg' : request.format,
        }),
        redirect: 'manual',
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        return {
          ok: false,
          code: 'IMAGE_URL_BLOCKED',
          message: 'Image provider redirects are not allowed.',
        };
      }
      if (response.status === 429) {
        return {
          ok: false,
          code: 'IMAGE_RATE_LIMITED',
          message: 'Image provider rate limit was reached. Try again later.',
        };
      }
      if (!response.ok) {
        return {
          ok: false,
          code: 'IMAGE_PROVIDER_ERROR',
          message: `Image provider returned HTTP ${response.status}.`,
        };
      }
      const contentType = (
        response.headers.get('content-type') ?? ''
      ).toLowerCase();
      if (
        contentType.length > 0 &&
        !contentType.includes('application/json')
      ) {
        return {
          ok: false,
          code: 'IMAGE_INVALID_RESPONSE',
          message: 'Image provider returned an unexpected response type.',
        };
      }
      const limit = Math.min(request.maxResponseBytes, maxResponse);
      const bodyBytes = await readLimitedFetchBody(response, limit);
      if (bodyBytes === null) {
        return {
          ok: false,
          code: 'IMAGE_TOO_LARGE',
          message: 'Image provider response exceeds the safe size limit.',
        };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyBytes.toString('utf8')) as unknown;
      } catch {
        return {
          ok: false,
          code: 'IMAGE_INVALID_RESPONSE',
          message: 'Image provider returned invalid JSON.',
        };
      }
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      ) {
        return {
          ok: false,
          code: 'IMAGE_INVALID_RESPONSE',
          message: 'Image provider response shape is invalid.',
        };
      }
      const data = (parsed as Record<string, unknown>).data;
      if (!Array.isArray(data) || data.length === 0) {
        return {
          ok: false,
          code: 'IMAGE_INVALID_RESPONSE',
          message: 'Image provider response did not include an image.',
        };
      }
      const first = data[0];
      if (first === null || typeof first !== 'object' || Array.isArray(first)) {
        return {
          ok: false,
          code: 'IMAGE_INVALID_RESPONSE',
          message: 'Image provider response item is invalid.',
        };
      }
      const record = first as Record<string, unknown>;
      const b64 = record.b64_json;
      if (typeof b64 !== 'string' || b64.length === 0) {
        return {
          ok: false,
          code: 'IMAGE_INVALID_RESPONSE',
          message:
            typeof record.url === 'string'
              ? 'Remote image URLs are not accepted; the provider must return base64 image data.'
              : 'Image provider response did not include base64 image data.',
        };
      }
      if (
        b64.length > Math.ceil(limit * 1.4) + 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) ||
        b64.length % 4 !== 0
      ) {
        return {
          ok: false,
          code: 'IMAGE_INVALID_RESPONSE',
          message: 'Image provider returned invalid base64 image data.',
        };
      }
      let bytes: Buffer;
      try {
        bytes = Buffer.from(b64, 'base64');
      } catch {
        return {
          ok: false,
          code: 'IMAGE_INVALID_RESPONSE',
          message: 'Image provider returned invalid base64 image data.',
        };
      }
      if (
        bytes.length === 0 ||
        bytes.length > STUDIO_IMAGE_VALIDATION_MAX_BYTES ||
        bytes.length > request.maxResponseBytes
      ) {
        return {
          ok: false,
          code: 'IMAGE_TOO_LARGE',
          message: 'Image provider returned oversized image data.',
        };
      }
      const validation = validateStudioImageBytes(bytes);
      if (!validation.ok) {
        return {
          ok: false,
          code: 'IMAGE_INVALID_RESPONSE',
          message: 'Image provider returned invalid image content.',
        };
      }
      if (validation.format !== request.format) {
        return {
          ok: false,
          code: 'IMAGE_INVALID_RESPONSE',
          message: 'Image provider returned a different image format than requested.',
        };
      }
      return {ok: true, bytes, format: validation.format};
    } catch (error) {
      const externallyAborted =
        request.signal?.aborted === true ||
        (error instanceof Error && error.name === 'AbortError' && !timedOut);
      if (externallyAborted) {
        return {
          ok: false,
          code: 'IMAGE_CANCELLED',
          message: 'Image generation was cancelled.',
        };
      }
      if (
        timedOut ||
        (error instanceof Error &&
          (error.name === 'AbortError' || error.name === 'TimeoutError'))
      ) {
        return {
          ok: false,
          code: 'IMAGE_PROVIDER_TIMEOUT',
          message: 'Image provider request timed out.',
        };
      }
      return {
        ok: false,
        code: 'IMAGE_NETWORK_ERROR',
        message: 'Image provider request failed safely.',
      };
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onExternalAbort);
    }
  };

  return {
    status: {
      ...base,
      status: 'ready',
      available: true,
      message: `Image generation provider configured with model "${model}".`,
    },
    generate,
  };
};

/**
 * Detects configured image-generation providers without making live network
 * requests. Text-only models/providers (including DeepSeek/OpenCode config) are
 * never assumed to support image generation.
 */
export const detectImageProviders = async (
  env: NodeJS.ProcessEnv,
  options: DetectImageProvidersOptions = {},
): Promise<readonly DetectedImageProvider[]> => {
  return [createRemoteImageProvider(env, options)];
};

export const buildStudioImageStatusResponse = (
  providers: readonly DetectedImageProvider[],
): StudioImageStatusResponse => {
  const statuses = providers.map((provider) => provider.status);
  const availableProviderIds = statuses
    .filter((status) => status.available)
    .map((status) => status.id);
  const defaultProviderId = availableProviderIds[0] ?? null;
  return {
    providers: statuses,
    availableProviderIds,
    defaultProviderId,
    message:
      defaultProviderId === null
        ? 'No image-generation provider is currently configured. You can still edit prompts, generate prompt ideas locally, and import images manually.'
        : `Available image providers: ${availableProviderIds.join(', ')}.`,
  };
};

export const getStudioImageStatus = async (
  env: NodeJS.ProcessEnv,
  options: DetectImageProvidersOptions = {},
): Promise<StudioImageStatusResponse> => {
  const providers = await detectImageProviders(env, options);
  return buildStudioImageStatusResponse(providers);
};

export const isImageProviderIdSafe = isValidStudioImageProviderId;
