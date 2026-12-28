const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/g;
const SAFE_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const RAW_OS_ERROR_PREFIX_PATTERN = /\b(E[A-Z0-9_]{2,63}):/;
const SECRET_ENV_NAME_PATTERN = /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i;

const containsSensitiveContent = (message: string): boolean => {
  return (
    /(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]/.test(message) ||
    /\\\\[^\s'"]+/.test(message) ||
    /(?:^|[\s'"(`])\/[^\s'")`]+/.test(message) ||
    /(?:^|[\s'"(`])~[\\/][^\s'")`]+/.test(message) ||
    /\bfile:\/\/\S+/i.test(message) ||
    /\.(?:[A-Za-z0-9_-]+\.)?[0-9a-f]{32}\.tmp\b/i.test(message) ||
    /\.apply-[A-Za-z0-9-]+-[0-9a-f]{16,}\b/i.test(message) ||
    /\.tmp-[^\s'"`]+\.[0-9a-f]{16,}\b/i.test(message) ||
    /\b[0-9a-f]{32}\b/i.test(message) ||
    /(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/i.test(message) ||
    /\bBearer\s+[A-Za-z0-9._-]+/i.test(message) ||
    /Local scene registry|failed to load local scenes module/i.test(message)
  );
};

const sanitizeControlCharacters = (value: string): string => {
  return value.replace(CONTROL_CHARACTER_PATTERN, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return `\\u${codePoint.toString(16).padStart(4, '0')}`;
  });
};

export const collectSecretValues = (
  env: NodeJS.ProcessEnv,
): readonly string[] => {
  const values: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (
      SECRET_ENV_NAME_PATTERN.test(key) &&
      typeof value === 'string' &&
      value.trim().length >= 4
    ) {
      values.push(value.trim());
    }
  }
  return values;
};

export const sanitizeStudioText = (
  message: string,
  fallback = 'Studio request failed safely.',
  secrets: readonly string[] = [],
): string => {
  const trimmed = message.trim();
  if (trimmed.length === 0) {
    return fallback;
  }
  for (const secret of secrets) {
    if (secret.length >= 4 && trimmed.includes(secret)) {
      return fallback;
    }
  }
  const rawErrorCode = RAW_OS_ERROR_PREFIX_PATTERN.exec(trimmed);
  if (rawErrorCode !== null) {
    return `${fallback.replace(/[.\s]+$/, '')} (${rawErrorCode[1]}).`;
  }
  if (containsSensitiveContent(trimmed)) {
    return fallback;
  }
  return sanitizeControlCharacters(message);
};

export const sanitizeStudioErrors = (
  errors: readonly string[],
  fallback = 'Project validation failed safely.',
  secrets: readonly string[] = [],
): string[] => {
  const result: string[] = [];
  for (const error of errors) {
    const safe = sanitizeStudioText(
      typeof error === 'string' ? error : 'Project validation failed safely.',
      fallback,
      secrets,
    );
    if (safe.length > 0 && !result.includes(safe)) {
      result.push(safe);
    }
    if (result.length >= 25) {
      break;
    }
  }
  return result;
};

export const sanitizeSafeErrorCode = (code: unknown): string | null => {
  return typeof code === 'string' && SAFE_ERROR_CODE_PATTERN.test(code)
    ? code
    : null;
};
