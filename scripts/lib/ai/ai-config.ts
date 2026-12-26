import {readFileSync} from 'node:fs';
import path from 'node:path';
import {AiIntegrationError} from './errors';

export type AiConfig = {
  /** Selected provider key from opencode.json (for example "tokenrouter"). */
  readonly provider: string;
  /** Full selected model string from opencode.json. */
  readonly model: string;
  /** Model key under the selected provider's models map. */
  readonly modelKey: string;
  /** Provider-facing model identifier sent in API requests. */
  readonly modelId: string;
  /** OpenAI-compatible provider base URL, normalized without a trailing slash. */
  readonly baseUrl: string;
  /** Environment variable name that holds the API key (never its value). */
  readonly apiKeyEnvVar: string;
  /** Absolute path to the read-only opencode.json configuration file. */
  readonly configPath: string;
};

export type LoadAiConfigOptions = {
  /** Directory containing opencode.json. Defaults to process.cwd(). */
  rootDir?: string;
  /** Explicit opencode.json path. Overrides rootDir when provided. */
  configPath?: string;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === 'string' && value.trim().length > 0;
};

const configMissing = (message: string): AiIntegrationError => {
  return new AiIntegrationError('CONFIG_MISSING', message);
};

const configInvalid = (message: string): AiIntegrationError => {
  return new AiIntegrationError('CONFIG_INVALID', message);
};

const isLocalhostHostname = (hostname: string): boolean => {
  const normalized = hostname.toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
};

const validateAndNormalizeBaseUrl = (
  rawBaseUrl: string,
  providerKey: string,
  configPath: string,
): string => {
  const trimmed = rawBaseUrl.trim();
  const prefix = `AI provider "${providerKey}" in opencode.json at "${configPath}" has a "settings.baseURL"`;

  let parsedBaseUrl: URL;
  try {
    parsedBaseUrl = new URL(trimmed);
  } catch {
    throw configInvalid(`${prefix} that is not a valid URL.`);
  }

  if (
    parsedBaseUrl.protocol !== 'https:' &&
    parsedBaseUrl.protocol !== 'http:'
  ) {
    throw configInvalid(`${prefix} that must use http or https.`);
  }

  if (
    parsedBaseUrl.username.length > 0 ||
    parsedBaseUrl.password.length > 0
  ) {
    throw configInvalid(
      `${prefix} that must not include embedded username or password credentials.`,
    );
  }

  if (
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    parsedBaseUrl.search.length > 0 ||
    parsedBaseUrl.hash.length > 0
  ) {
    throw configInvalid(
      `${prefix} that must not include a query string or URL fragment.`,
    );
  }

  if (
    parsedBaseUrl.protocol === 'http:' &&
    !isLocalhostHostname(parsedBaseUrl.hostname)
  ) {
    throw configInvalid(
      `${prefix} that uses plain HTTP for a remote host; HTTPS is required for remote API URLs. Plain HTTP is only allowed for localhost development addresses (localhost, 127.0.0.1, ::1).`,
    );
  }

  return trimmed.replace(/\/+$/, '');
};

const parseConfigDocument = (
  parsed: Record<string, unknown>,
  configPath: string,
): Omit<AiConfig, 'configPath'> => {
  if (parsed.model === undefined) {
    throw configMissing(
      `opencode.json at "${configPath}" is missing the selected "model".`,
    );
  }
  if (!isNonEmptyString(parsed.model)) {
    throw configInvalid(
      `opencode.json at "${configPath}" has a "model" that must be a non-empty "provider/model" string.`,
    );
  }

  const model = parsed.model.trim();
  const slashIndex = model.indexOf('/');
  if (slashIndex <= 0 || slashIndex === model.length - 1) {
    throw configInvalid(
      `opencode.json at "${configPath}" has a "model" that must use the "provider/model" format.`,
    );
  }
  const providerKey = model.slice(0, slashIndex);
  const modelKey = model.slice(slashIndex + 1);

  if (parsed.providers === undefined) {
    throw configMissing(
      `opencode.json at "${configPath}" is missing the "providers" configuration.`,
    );
  }
  if (!isPlainObject(parsed.providers)) {
    throw configInvalid(
      `opencode.json at "${configPath}" has a "providers" value that must be an object.`,
    );
  }
  if (!Object.hasOwn(parsed.providers, providerKey)) {
    throw configMissing(
      `AI provider "${providerKey}" is not configured in opencode.json at "${configPath}".`,
    );
  }

  const provider = parsed.providers[providerKey];
  if (!isPlainObject(provider)) {
    throw configInvalid(
      `AI provider "${providerKey}" in opencode.json at "${configPath}" must be an object.`,
    );
  }

  if (provider.models === undefined) {
    throw configMissing(
      `AI provider "${providerKey}" in opencode.json at "${configPath}" is missing its "models" configuration.`,
    );
  }
  if (!isPlainObject(provider.models)) {
    throw configInvalid(
      `AI provider "${providerKey}" in opencode.json at "${configPath}" has a "models" value that must be an object.`,
    );
  }
  if (!Object.hasOwn(provider.models, modelKey)) {
    throw configMissing(
      `AI model "${modelKey}" is not configured for provider "${providerKey}" in opencode.json at "${configPath}".`,
    );
  }

  const modelEntry = provider.models[modelKey];
  if (!isPlainObject(modelEntry)) {
    throw configInvalid(
      `AI model "${modelKey}" for provider "${providerKey}" must be an object in opencode.json at "${configPath}".`,
    );
  }
  if (modelEntry.modelID === undefined) {
    throw configMissing(
      `AI model "${modelKey}" for provider "${providerKey}" is missing "modelID" in opencode.json at "${configPath}".`,
    );
  }
  if (!isNonEmptyString(modelEntry.modelID)) {
    throw configInvalid(
      `AI model "${modelKey}" for provider "${providerKey}" must have a non-empty "modelID" in opencode.json at "${configPath}".`,
    );
  }

  if (provider.settings === undefined) {
    throw configMissing(
      `AI provider "${providerKey}" in opencode.json at "${configPath}" is missing "settings" (including settings.baseURL).`,
    );
  }
  if (!isPlainObject(provider.settings)) {
    throw configInvalid(
      `AI provider "${providerKey}" in opencode.json at "${configPath}" has a "settings" value that must be an object.`,
    );
  }
  const rawBaseUrl = provider.settings.baseURL;
  if (rawBaseUrl === undefined) {
    throw configMissing(
      `AI provider "${providerKey}" in opencode.json at "${configPath}" is missing "settings.baseURL".`,
    );
  }
  if (!isNonEmptyString(rawBaseUrl)) {
    throw configInvalid(
      `AI provider "${providerKey}" in opencode.json at "${configPath}" has a "settings.baseURL" that must be a non-empty URL string.`,
    );
  }

  const baseUrl = validateAndNormalizeBaseUrl(
    rawBaseUrl,
    providerKey,
    configPath,
  );

  const rawEnv = provider.env;
  if (rawEnv === undefined) {
    throw configMissing(
      `AI provider "${providerKey}" in opencode.json at "${configPath}" is missing its "env" environment variable reference.`,
    );
  }

  let envNames: string[];
  if (Array.isArray(rawEnv)) {
    if (rawEnv.length === 0) {
      throw configInvalid(
        `AI provider "${providerKey}" in opencode.json at "${configPath}" must reference at least one environment variable in "env".`,
      );
    }
    envNames = [];
    for (const envName of rawEnv) {
      if (!isNonEmptyString(envName)) {
        throw configInvalid(
          `AI provider "${providerKey}" in opencode.json at "${configPath}" has a non-string or empty entry in "env".`,
        );
      }
      envNames.push(envName.trim());
    }
  } else if (isNonEmptyString(rawEnv)) {
    envNames = [rawEnv.trim()];
  } else {
    throw configInvalid(
      `AI provider "${providerKey}" in opencode.json at "${configPath}" has an "env" value that must be an array of environment variable names.`,
    );
  }

  const apiKeyEnvVar = envNames[0];
  if (apiKeyEnvVar === undefined) {
    throw configInvalid(
      `AI provider "${providerKey}" in opencode.json at "${configPath}" must reference an environment variable in "env".`,
    );
  }

  return {
    provider: providerKey,
    model,
    modelKey,
    modelId: modelEntry.modelID.trim(),
    baseUrl,
    apiKeyEnvVar,
  };
};

/**
 * Loads and validates the selected provider/model configuration from the
 * existing read-only opencode.json file. The API key value is never read,
 * returned, or included in diagnostics.
 */
export const loadAiConfig = (
  rootDirOrOptions: string | LoadAiConfigOptions = process.cwd(),
): AiConfig => {
  const options =
    typeof rootDirOrOptions === 'string'
      ? {rootDir: rootDirOrOptions}
      : rootDirOrOptions;
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const configPath = path.resolve(
    options.configPath ?? path.join(rootDir, 'opencode.json'),
  );

  let content: string;
  try {
    content = readFileSync(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw configMissing(
        `AI configuration file not found at "${configPath}". Expected an opencode.json file in the project root.`,
      );
    }
    throw configMissing(
      `Could not read AI configuration file at "${configPath}".`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    throw configInvalid(
      `AI configuration at "${configPath}" is not valid JSON.`,
    );
  }

  if (!isPlainObject(parsed)) {
    throw configInvalid(
      `AI configuration at "${configPath}" must be a JSON object.`,
    );
  }

  return {
    ...parseConfigDocument(parsed, configPath),
    configPath,
  };
};

/**
 * Reads the configured API key from the supplied environment only when a
 * request is being prepared. Errors name the variable but never include values.
 */
export const resolveAiApiKey = (
  config: Pick<AiConfig, 'apiKeyEnvVar'>,
  env: NodeJS.ProcessEnv = process.env,
): string => {
  const value = env[config.apiKeyEnvVar];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AiIntegrationError(
      'API_KEY_MISSING',
      `Missing API key: environment variable "${config.apiKeyEnvVar}" is not set. Set it before making AI requests.`,
    );
  }
  return value.trim();
};
