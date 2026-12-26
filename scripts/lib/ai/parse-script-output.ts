export type ScriptJsonParseErrorCode =
  | 'EMPTY_RESPONSE'
  | 'MALFORMED_CODE_FENCE'
  | 'INVALID_JSON'
  | 'NON_OBJECT_RESPONSE';

export type ScriptJsonParseResult =
  | {
      readonly valid: true;
      readonly value: Record<string, unknown>;
    }
  | {
      readonly valid: false;
      readonly code: ScriptJsonParseErrorCode;
      readonly errors: readonly string[];
    };

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
};

const describeJsonType = (value: unknown): string => {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
};

const failure = (
  code: ScriptJsonParseErrorCode,
  error: string,
): ScriptJsonParseResult => ({
  valid: false,
  code,
  errors: [error],
});

const extractJsonText = (
  content: string,
): {ok: true; text: string} | {ok: false; result: ScriptJsonParseResult} => {
  const trimmed = content.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      result: failure(
        'EMPTY_RESPONSE',
        'AI response was empty. Return one canonical script JSON object.',
      ),
    };
  }

  if (!trimmed.startsWith('```')) {
    return {ok: true, text: trimmed};
  }

  const lines = trimmed.split(/\r?\n/);
  if (lines.length < 3) {
    return {
      ok: false,
      result: failure(
        'MALFORMED_CODE_FENCE',
        'AI response used an incomplete Markdown code fence. Use one ```json code fence containing only the JSON object.',
      ),
    };
  }

  const openingFence = lines[0] ?? '';
  const closingFence = lines[lines.length - 1] ?? '';
  if (
    !/^```(?:json)?[ \t]*$/i.test(openingFence) ||
    !/^```[ \t]*$/.test(closingFence) ||
    lines
      .slice(1, -1)
      .some((line) => /^```/.test(line.trim()))
  ) {
    return {
      ok: false,
      result: failure(
        'MALFORMED_CODE_FENCE',
        'AI response must contain exactly one Markdown code fence with an optional json language tag and no surrounding prose.',
      ),
    };
  }

  const text = lines.slice(1, -1).join('\n').trim();
  if (text.length === 0) {
    return {
      ok: false,
      result: failure(
        'EMPTY_RESPONSE',
        'AI response code fence was empty. Return one canonical script JSON object.',
      ),
    };
  }
  return {ok: true, text};
};

/**
 * Parses a plain JSON AI response or one JSON payload wrapped in a Markdown
 * code fence. It never evaluates returned content, never extracts JSON from
 * surrounding prose, and never includes raw response content in errors.
 */
export const parseScriptJsonResponse = (
  content: unknown,
): ScriptJsonParseResult => {
  if (typeof content !== 'string') {
    return failure(
      'EMPTY_RESPONSE',
      'AI response was empty or not text. Return one canonical script JSON object.',
    );
  }

  const extracted = extractJsonText(content);
  if (!extracted.ok) {
    return extracted.result;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(extracted.text) as unknown;
  } catch {
    return failure(
      'INVALID_JSON',
      'AI response is not valid JSON. Return one canonical script JSON object with no surrounding prose.',
    );
  }

  if (!isPlainObject(parsed)) {
    return failure(
      'NON_OBJECT_RESPONSE',
      `AI response must be a JSON object, received ${describeJsonType(parsed)}. Return one canonical script JSON object.`,
    );
  }

  return {valid: true, value: parsed};
};
