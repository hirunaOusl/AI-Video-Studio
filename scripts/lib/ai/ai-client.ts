import {
  loadAiConfig,
  resolveAiApiKey,
  type AiConfig,
} from './ai-config';
import {AiIntegrationError, isAiIntegrationError} from './errors';

export type AiChatRole = 'system' | 'user' | 'assistant';

export type AiChatMessage = {
  readonly role: AiChatRole;
  readonly content: string;
};

export type AiChatCompletionRequest = {
  readonly messages: readonly AiChatMessage[];
  readonly temperature?: number;
  readonly maxTokens?: number;
};

export type AiChatCompletionResult = {
  readonly content: string;
};

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type AiClientOptions = {
  /** Pre-loaded configuration. When omitted, loadAiConfig(rootDir) is used. */
  readonly config?: AiConfig;
  /** Root directory used when config is omitted. Defaults to process.cwd(). */
  readonly rootDir?: string;
  /** Environment used to resolve the API key at request time. */
  readonly env?: NodeJS.ProcessEnv;
  /** Injectable fetch implementation for tests. Defaults to global fetch. */
  readonly fetchImpl?: FetchLike;
  /** Timeout per request attempt in milliseconds. Defaults to 60 seconds. */
  readonly timeoutMs?: number;
  /** Base delay for bounded exponential backoff between retries. */
  readonly retryBaseDelayMs?: number;
  /** Safe upper limit for any retry delay, including Retry-After. */
  readonly maxRetryDelayMs?: number;
  /** Injectable sleep implementation for tests. */
  readonly sleep?: (delayMs: number) => Promise<void>;
};

export type AiClient = {
  readonly config: AiConfig;
  createChatCompletion(
    request: AiChatCompletionRequest,
  ): Promise<AiChatCompletionResult>;
};

export const DEFAULT_AI_TIMEOUT_MS = 60_000;
export const MAX_AI_RETRIES = 2;
export const DEFAULT_AI_RETRY_BASE_DELAY_MS = 500;
export const MAX_AI_RETRY_DELAY_MS = 10_000;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

const isAbortError = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === 'AbortError' || error.name === 'TimeoutError';
};

const invalidProviderResponse = (message: string): AiIntegrationError => {
  return new AiIntegrationError('INVALID_PROVIDER_RESPONSE', message);
};

const parseProviderResponse = (
  payload: unknown,
): AiChatCompletionResult => {
  if (!isPlainObject(payload)) {
    throw invalidProviderResponse(
      'AI provider returned an invalid response: expected a JSON object.',
    );
  }

  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw invalidProviderResponse(
      'AI provider returned an invalid response: expected a non-empty "choices" array.',
    );
  }

  const firstChoice = choices[0];
  if (!isPlainObject(firstChoice)) {
    throw invalidProviderResponse(
      'AI provider returned an invalid response: the first choice must be an object.',
    );
  }

  const message = firstChoice.message;
  if (!isPlainObject(message)) {
    throw invalidProviderResponse(
      'AI provider returned an invalid response: the first choice must include a "message" object.',
    );
  }

  const content = message.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw invalidProviderResponse(
      'AI provider returned an invalid response: "choices[0].message.content" must be a non-empty string.',
    );
  }

  return {content};
};

const parseRetryAfterMs = (
  value: string | null,
  nowMs: number,
): number | null => {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.round(seconds * 1000);
    }
    return null;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isNaN(parsedDate)) {
    return null;
  }
  return Math.max(0, parsedDate - nowMs);
};

const createHttpError = (
  status: number,
  retryAfterHeader: string | null,
  config: AiConfig,
  nowMs: number,
): AiIntegrationError => {
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader, nowMs);
  const retryAfterSeconds =
    retryAfterMs === null
      ? undefined
      : Math.min(retryAfterMs / 1000, MAX_AI_RETRY_DELAY_MS / 1000);
  const options =
    retryAfterSeconds === undefined
      ? {status}
      : {status, retryAfterSeconds};

  if (status === 408) {
    return new AiIntegrationError(
      'REQUEST_TIMEOUT',
      'AI provider request timed out (HTTP 408).',
      options,
    );
  }
  if (status === 429) {
    return new AiIntegrationError(
      'RATE_LIMITED',
      'AI provider rate limit exceeded (HTTP 429). Retry later.',
      options,
    );
  }
  if (status === 401 || status === 403) {
    return new AiIntegrationError(
      'AUTHENTICATION_ERROR',
      `AI provider authentication failed (HTTP ${status}). Check the "${config.apiKeyEnvVar}" environment variable.`,
      options,
    );
  }
  if (status >= 500 && status <= 599) {
    return new AiIntegrationError(
      'PROVIDER_ERROR',
      `AI provider is temporarily unavailable (HTTP ${status}).`,
      options,
    );
  }
  return new AiIntegrationError(
    'PROVIDER_ERROR',
    `AI provider request failed with HTTP ${status}.`,
    options,
  );
};

const isRetryableError = (error: AiIntegrationError): boolean => {
  switch (error.code) {
    case 'NETWORK_ERROR':
    case 'REQUEST_TIMEOUT':
    case 'RATE_LIMITED':
      return true;
    case 'PROVIDER_ERROR':
      return (
        error.status !== undefined &&
        error.status >= 500 &&
        error.status <= 599
      );
    default:
      return false;
  }
};

const computeRetryDelayMs = (
  error: AiIntegrationError,
  retryIndex: number,
  baseDelayMs: number,
  maxDelayMs: number,
): number => {
  if (
    error.retryAfterSeconds !== undefined &&
    Number.isFinite(error.retryAfterSeconds)
  ) {
    return Math.min(
      Math.max(0, Math.round(error.retryAfterSeconds * 1000)),
      maxDelayMs,
    );
  }
  const exponentialDelay = baseDelayMs * 2 ** retryIndex;
  return Math.min(Math.max(0, exponentialDelay), maxDelayMs);
};

const buildChatCompletionsUrl = (baseUrl: string): string => {
  return `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
};

const buildRequestBody = (
  config: AiConfig,
  request: AiChatCompletionRequest,
): Record<string, unknown> => {
  const body: Record<string, unknown> = {
    model: config.modelId,
    messages: request.messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
    stream: false,
  };
  if (request.temperature !== undefined) {
    body.temperature = request.temperature;
  }
  if (request.maxTokens !== undefined) {
    body.max_tokens = request.maxTokens;
  }
  return body;
};

/**
 * Creates a Node-only OpenAI-compatible chat client. API keys are resolved
 * from the environment only when a request is made, and errors never expose
 * keys, authorization headers, or raw provider response bodies.
 */
export const createAiClient = (
  options: AiClientOptions = {},
): AiClient => {
  const config =
    options.config ??
    loadAiConfig({rootDir: options.rootDir ?? process.cwd()});
  const timeoutMs = options.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new AiIntegrationError(
      'CONFIG_INVALID',
      'AI client timeoutMs must be a positive finite number.',
    );
  }

  const retryBaseDelayMs =
    options.retryBaseDelayMs ?? DEFAULT_AI_RETRY_BASE_DELAY_MS;
  if (!Number.isFinite(retryBaseDelayMs) || retryBaseDelayMs < 0) {
    throw new AiIntegrationError(
      'CONFIG_INVALID',
      'AI client retryBaseDelayMs must be a non-negative finite number.',
    );
  }

  const maxRetryDelayMs =
    options.maxRetryDelayMs ?? MAX_AI_RETRY_DELAY_MS;
  if (!Number.isFinite(maxRetryDelayMs) || maxRetryDelayMs < 0) {
    throw new AiIntegrationError(
      'CONFIG_INVALID',
      'AI client maxRetryDelayMs must be a non-negative finite number.',
    );
  }

  const env = options.env ?? process.env;
  const fetchImpl: FetchLike = options.fetchImpl ?? fetch;
  const sleep =
    options.sleep ??
    ((delayMs: number): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, delayMs);
      }));
  const endpoint = buildChatCompletionsUrl(config.baseUrl);

  const executeAttempt = async (
    request: AiChatCompletionRequest,
    apiKey: string,
  ): Promise<AiChatCompletionResult> => {
    const controller = new AbortController();
    let timedOut = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(
          new AiIntegrationError(
            'REQUEST_TIMEOUT',
            `AI request timed out after ${timeoutMs} ms.`,
          ),
        );
      }, timeoutMs);
    });

    try {
      const fetchPromise = Promise.resolve().then(() =>
        fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(buildRequestBody(config, request)),
          signal: controller.signal,
        }),
      );

      const response = await Promise.race([fetchPromise, timeoutPromise]);

      if (
        response === null ||
        typeof response !== 'object' ||
        typeof response.status !== 'number' ||
        typeof response.ok !== 'boolean'
      ) {
        throw invalidProviderResponse(
          'AI provider returned an invalid HTTP response object.',
        );
      }

      if (!response.ok) {
        const retryAfterHeader =
          typeof response.headers?.get === 'function'
            ? response.headers.get('retry-after')
            : null;
        throw createHttpError(
          response.status,
          retryAfterHeader,
          config,
          Date.now(),
        );
      }

      let payload: unknown;
      try {
        payload = await Promise.race([
          Promise.resolve().then(() => response.json()),
          timeoutPromise,
        ]);
      } catch (error) {
        if (isAiIntegrationError(error)) {
          throw error;
        }
        throw invalidProviderResponse(
          'AI provider returned a response that was not valid JSON.',
        );
      }

      return parseProviderResponse(payload);
    } catch (error) {
      if (isAiIntegrationError(error)) {
        throw error;
      }
      if (timedOut || isAbortError(error)) {
        throw new AiIntegrationError(
          'REQUEST_TIMEOUT',
          `AI request timed out after ${timeoutMs} ms.`,
        );
      }
      throw new AiIntegrationError(
        'NETWORK_ERROR',
        'Could not reach the AI provider due to a network error. Check connectivity and try again.',
      );
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  };

  return {
    config,
    createChatCompletion: async (
      request: AiChatCompletionRequest,
    ): Promise<AiChatCompletionResult> => {
      const apiKey = resolveAiApiKey(config, env);

      for (let attempt = 0; attempt <= MAX_AI_RETRIES; attempt += 1) {
        try {
          return await executeAttempt(request, apiKey);
        } catch (error) {
          const aiError = isAiIntegrationError(error)
            ? error
            : new AiIntegrationError(
                'PROVIDER_ERROR',
                'AI request failed due to an unexpected provider error.',
              );

          if (attempt >= MAX_AI_RETRIES || !isRetryableError(aiError)) {
            throw aiError;
          }

          const delayMs = computeRetryDelayMs(
            aiError,
            attempt,
            retryBaseDelayMs,
            maxRetryDelayMs,
          );
          await sleep(delayMs);
        }
      }

      throw new AiIntegrationError(
        'PROVIDER_ERROR',
        'AI request failed after the maximum number of attempts.',
      );
    },
  };
};
