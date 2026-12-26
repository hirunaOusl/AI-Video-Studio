export type AiErrorCode =
  | 'CONFIG_MISSING'
  | 'API_KEY_MISSING'
  | 'CONFIG_INVALID'
  | 'NETWORK_ERROR'
  | 'REQUEST_TIMEOUT'
  | 'RATE_LIMITED'
  | 'PROVIDER_ERROR'
  | 'AUTHENTICATION_ERROR'
  | 'INVALID_PROVIDER_RESPONSE';

export type AiIntegrationErrorOptions = {
  /** Safe HTTP status code, when the error came from a provider response. */
  status?: number;
  /** Bounded Retry-After duration in seconds, when one was supplied. */
  retryAfterSeconds?: number;
};

/**
 * Safe, typed error for the Node-only AI integration layer.
 * Messages never contain API keys, authorization headers, or raw provider
 * response bodies.
 */
export class AiIntegrationError extends Error {
  readonly code: AiErrorCode;
  readonly status: number | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(
    code: AiErrorCode,
    message: string,
    options: AiIntegrationErrorOptions = {},
  ) {
    super(message);
    this.name = 'AiIntegrationError';
    this.code = code;
    this.status = options.status;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export const isAiIntegrationError = (
  error: unknown,
): error is AiIntegrationError => {
  return error instanceof AiIntegrationError;
};
