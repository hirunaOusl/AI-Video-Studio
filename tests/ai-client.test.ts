import assert from 'node:assert/strict';
import path from 'node:path';
import {test} from 'node:test';
import {inspect} from 'node:util';
import {fileURLToPath} from 'node:url';
import type {AiConfig} from '../scripts/lib/ai/ai-config';
import {
  createAiClient,
  MAX_AI_RETRY_DELAY_MS,
  type AiClientOptions,
  type AiChatCompletionRequest,
  type FetchLike,
} from '../scripts/lib/ai/ai-client';
import {
  AiIntegrationError,
  isAiIntegrationError,
} from '../scripts/lib/ai/errors';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const API_KEY_ENV = 'AI_CLIENT_TEST_KEY';
const SECRET_API_KEY = 'sk-test-secret-key-must-never-leak-1234567890';
const RAW_PROVIDER_SECRET = 'RAW_PROVIDER_RESPONSE_SECRET';

const createTestConfig = (): AiConfig => ({
  provider: 'tokenrouter',
  model: 'tokenrouter/test-model',
  modelKey: 'test-model',
  modelId: 'deepseek/test-model',
  baseUrl: 'https://api.tokenrouter.example/v1',
  apiKeyEnvVar: API_KEY_ENV,
  configPath: path.join(repoRoot, 'opencode.json'),
});

type FetchCall = {
  input: string | URL | Request;
  init?: RequestInit;
};

const defaultRequest = (): AiChatCompletionRequest => ({
  messages: [
    {role: 'system', content: 'System instructions'},
    {role: 'user', content: 'Write a short video script.'},
  ],
  temperature: 0.3,
  maxTokens: 800,
});

const jsonResponse = (
  body: unknown,
  options: {status?: number; headers?: Record<string, string>} = {},
): Response => {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      'content-type': 'application/json',
      ...options.headers,
    },
  });
};

const successResponse = (content = 'Generated response'): Response => {
  return jsonResponse({
    choices: [{message: {role: 'assistant', content}}],
  });
};

const createMockFetch = (
  handler: (call: FetchCall, index: number) => Promise<Response> | Response,
): {calls: FetchCall[]; fetchImpl: FetchLike} => {
  const calls: FetchCall[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const call = {input, init};
    const index = calls.length;
    calls.push(call);
    return handler(call, index);
  };
  return {calls, fetchImpl};
};

const createTestClient = (
  fetchImpl: FetchLike,
  options: Partial<AiClientOptions> = {},
): {client: ReturnType<typeof createAiClient>; delays: number[]} => {
  const delays: number[] = [];
  const client = createAiClient({
    config: createTestConfig(),
    env: {[API_KEY_ENV]: SECRET_API_KEY},
    fetchImpl,
    timeoutMs: 1000,
    retryBaseDelayMs: 10,
    maxRetryDelayMs: MAX_AI_RETRY_DELAY_MS,
    sleep: async (delayMs) => {
      delays.push(delayMs);
    },
    ...options,
  });
  return {client, delays};
};

const getThrown = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail('expected promise to reject');
};

const assertErrorSafe = (
  error: unknown,
  forbiddenValues: readonly string[],
  expectedCode?: string,
): AiIntegrationError => {
  assert.ok(error instanceof AiIntegrationError);
  assert.equal(isAiIntegrationError(error), true);
  if (expectedCode) {
    assert.equal(error.code, expectedCode);
  }
  const serialized = JSON.stringify({
    name: error.name,
    code: error.code,
    message: error.message,
    status: error.status,
    retryAfterSeconds: error.retryAfterSeconds,
  });
  const diagnostics = [
    error.message,
    String(error),
    inspect(error),
    serialized,
  ].join('\n');
  for (const forbidden of forbiddenValues) {
    assert.equal(
      diagnostics.includes(forbidden),
      false,
      `error diagnostics must not include "${forbidden}"`,
    );
  }
  return error;
};

test('successful mocked response sends the correct OpenAI-compatible request', async () => {
  const {calls, fetchImpl} = createMockFetch(() =>
    successResponse('Generated response text'),
  );
  const {client, delays} = createTestClient(fetchImpl);
  const request = defaultRequest();

  const result = await client.createChatCompletion(request);

  assert.deepEqual(result, {content: 'Generated response text'});
  assert.equal(calls.length, 1);
  assert.deepEqual(delays, []);

  const call = calls[0];
  assert.ok(call);
  assert.equal(typeof call.input, 'string');
  assert.equal(
    call.input,
    'https://api.tokenrouter.example/v1/chat/completions',
  );
  assert.equal(call.init?.method, 'POST');

  const headers = call.init?.headers as Record<string, string>;
  assert.equal(headers.Authorization, `Bearer ${SECRET_API_KEY}`);
  assert.equal(headers['Content-Type'], 'application/json');
  assert.equal(headers.Accept, 'application/json');

  const body = JSON.parse(String(call.init?.body)) as Record<string, unknown>;
  assert.equal(body.model, 'deepseek/test-model');
  assert.deepEqual(body.messages, request.messages);
  assert.equal(body.stream, false);
  assert.equal(body.temperature, 0.3);
  assert.equal(body.max_tokens, 800);
});

test('optional temperature and maxTokens are omitted when not provided', async () => {
  const {calls, fetchImpl} = createMockFetch(() => successResponse());
  const {client} = createTestClient(fetchImpl);

  await client.createChatCompletion({
    messages: [{role: 'user', content: 'Hello'}],
  });

  const body = JSON.parse(String(calls[0]?.init?.body)) as Record<
    string,
    unknown
  >;
  assert.equal(Object.hasOwn(body, 'temperature'), false);
  assert.equal(Object.hasOwn(body, 'max_tokens'), false);
  assert.equal(body.stream, false);
});

test('rejects malformed provider responses without retrying or leaking raw bodies', async () => {
  const malformedPayloads: unknown[] = [
    null,
    [],
    'text',
    {},
    {choices: []},
    {choices: [null]},
    {choices: [{}]},
    {choices: [{message: {}}]},
    {choices: [{message: {content: 123}}]},
    {choices: [{message: {content: null}}]},
    {choices: [{message: {content: ''}}]},
    {choices: [{message: {content: '   '}}]},
  ];

  for (const payload of malformedPayloads) {
    const {calls, fetchImpl} = createMockFetch(() =>
      jsonResponse(payload, {
        headers: {'x-secret': RAW_PROVIDER_SECRET},
      }),
    );
    const {client, delays} = createTestClient(fetchImpl);
    const error = await getThrown(client.createChatCompletion(defaultRequest()));

    assertErrorSafe(
      error,
      [SECRET_API_KEY, RAW_PROVIDER_SECRET],
      'INVALID_PROVIDER_RESPONSE',
    );
    assert.equal(calls.length, 1);
    assert.deepEqual(delays, []);
  }

  const {calls, fetchImpl} = createMockFetch(
    () =>
      new Response(`not-json ${RAW_PROVIDER_SECRET}`, {
        status: 200,
        headers: {'content-type': 'application/json'},
      }),
  );
  const {client, delays} = createTestClient(fetchImpl);
  const error = await getThrown(client.createChatCompletion(defaultRequest()));

  assertErrorSafe(
    error,
    [SECRET_API_KEY, RAW_PROVIDER_SECRET],
    'INVALID_PROVIDER_RESPONSE',
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(delays, []);
});

test('timeouts fail with REQUEST_TIMEOUT and retry at most twice', async () => {
  const signals: Array<AbortSignal | undefined> = [];
  const {calls, fetchImpl} = createMockFetch((_call, _index) => {
    return new Promise<Response>(() => {});
  });
  const wrappedFetch: FetchLike = async (input, init) => {
    signals.push(init?.signal ?? undefined);
    return fetchImpl(input, init);
  };
  const {client, delays} = createTestClient(wrappedFetch, {
    timeoutMs: 15,
    retryBaseDelayMs: 5,
    maxRetryDelayMs: 20,
  });

  const error = await getThrown(client.createChatCompletion(defaultRequest()));

  assertErrorSafe(error, [SECRET_API_KEY], 'REQUEST_TIMEOUT');
  assert.equal(calls.length, 3);
  assert.deepEqual(delays, [5, 10]);
  assert.equal(signals.length, 3);
  assert.equal(signals.every((signal) => signal?.aborted === true), true);
});

test('network failures retry and recover, and never leak the original error', async () => {
  {
    const {calls, fetchImpl} = createMockFetch((_call, index) => {
      if (index === 0) {
        throw new Error(`network failure ${SECRET_API_KEY}`);
      }
      return successResponse('Recovered response');
    });
    const {client, delays} = createTestClient(fetchImpl);
    const result = await client.createChatCompletion(defaultRequest());

    assert.deepEqual(result, {content: 'Recovered response'});
    assert.equal(calls.length, 2);
    assert.deepEqual(delays, [10]);
  }

  {
    const {calls, fetchImpl} = createMockFetch(() => {
      throw new Error(`network failure ${SECRET_API_KEY}`);
    });
    const {client, delays} = createTestClient(fetchImpl);
    const error = await getThrown(client.createChatCompletion(defaultRequest()));

    assertErrorSafe(
      error,
      [SECRET_API_KEY, 'network failure'],
      'NETWORK_ERROR',
    );
    assert.equal(calls.length, 3);
    assert.deepEqual(delays, [10, 20]);
  }
});

test('HTTP 429 retries, respects Retry-After, and caps the delay', async () => {
  {
    const {calls, fetchImpl} = createMockFetch((_call, index) => {
      if (index === 0) {
        return jsonResponse(
          {error: RAW_PROVIDER_SECRET},
          {status: 429, headers: {'retry-after': '2'}},
        );
      }
      return successResponse('Rate limit recovered');
    });
    const {client, delays} = createTestClient(fetchImpl);
    const result = await client.createChatCompletion(defaultRequest());

    assert.deepEqual(result, {content: 'Rate limit recovered'});
    assert.equal(calls.length, 2);
    assert.deepEqual(delays, [2000]);
  }

  {
    const {calls, fetchImpl} = createMockFetch((_call, index) => {
      if (index === 0) {
        return jsonResponse(
          {error: RAW_PROVIDER_SECRET},
          {status: 429, headers: {'retry-after': '99999'}},
        );
      }
      return successResponse('Capped retry recovered');
    });
    const {client, delays} = createTestClient(fetchImpl);
    const result = await client.createChatCompletion(defaultRequest());

    assert.deepEqual(result, {content: 'Capped retry recovered'});
    assert.equal(calls.length, 2);
    assert.deepEqual(delays, [MAX_AI_RETRY_DELAY_MS]);
  }

  {
    const {calls, fetchImpl} = createMockFetch(() =>
      jsonResponse(
        {error: RAW_PROVIDER_SECRET},
        {status: 429, headers: {'retry-after': '2'}},
      ),
    );
    const {client, delays} = createTestClient(fetchImpl);
    const error = await getThrown(client.createChatCompletion(defaultRequest()));

    const safeError = assertErrorSafe(
      error,
      [SECRET_API_KEY, RAW_PROVIDER_SECRET],
      'RATE_LIMITED',
    );
    assert.equal(safeError.status, 429);
    assert.equal(safeError.retryAfterSeconds, 2);
    assert.equal(calls.length, 3);
    assert.deepEqual(delays, [2000, 2000]);
  }
});

test('HTTP 429 falls back to exponential backoff for an invalid Retry-After value', async () => {
  const {calls, fetchImpl} = createMockFetch((_call, index) => {
    if (index === 0) {
      return jsonResponse(
        {error: RAW_PROVIDER_SECRET},
        {status: 429, headers: {'retry-after': 'not-a-valid-value'}},
      );
    }
    return successResponse('Backoff recovered');
  });
  const {client, delays} = createTestClient(fetchImpl);

  const result = await client.createChatCompletion(defaultRequest());

  assert.deepEqual(result, {content: 'Backoff recovered'});
  assert.equal(calls.length, 2);
  assert.deepEqual(delays, [10]);
});

test('HTTP 503 retries up to the maximum retry count', async () => {
  {
    const {calls, fetchImpl} = createMockFetch((_call, index) => {
      if (index < 2) {
        return jsonResponse(
          {error: RAW_PROVIDER_SECRET},
          {status: 503},
        );
      }
      return successResponse('Service recovered');
    });
    const {client, delays} = createTestClient(fetchImpl);
    const result = await client.createChatCompletion(defaultRequest());

    assert.deepEqual(result, {content: 'Service recovered'});
    assert.equal(calls.length, 3);
    assert.deepEqual(delays, [10, 20]);
  }

  {
    const {calls, fetchImpl} = createMockFetch(() =>
      jsonResponse({error: RAW_PROVIDER_SECRET}, {status: 503}),
    );
    const {client, delays} = createTestClient(fetchImpl);
    const error = await getThrown(client.createChatCompletion(defaultRequest()));

    const safeError = assertErrorSafe(
      error,
      [SECRET_API_KEY, RAW_PROVIDER_SECRET],
      'PROVIDER_ERROR',
    );
    assert.equal(safeError.status, 503);
    assert.equal(calls.length, 3);
    assert.deepEqual(delays, [10, 20]);
  }
});

test('HTTP 408 request timeout retries and maps to REQUEST_TIMEOUT', async () => {
  const {calls, fetchImpl} = createMockFetch((_call, index) => {
    if (index === 0) {
      return jsonResponse({error: RAW_PROVIDER_SECRET}, {status: 408});
    }
    return successResponse('Timeout recovered');
  });
  const {client, delays} = createTestClient(fetchImpl);

  const result = await client.createChatCompletion(defaultRequest());

  assert.deepEqual(result, {content: 'Timeout recovered'});
  assert.equal(calls.length, 2);
  assert.deepEqual(delays, [10]);

  const failingFetch = createMockFetch(() =>
    jsonResponse({error: RAW_PROVIDER_SECRET}, {status: 408}),
  );
  const failing = createTestClient(failingFetch.fetchImpl);
  const error = await getThrown(
    failing.client.createChatCompletion(defaultRequest()),
  );
  const safeError = assertErrorSafe(
    error,
    [SECRET_API_KEY, RAW_PROVIDER_SECRET],
    'REQUEST_TIMEOUT',
  );
  assert.equal(safeError.status, 408);
  assert.equal(failingFetch.calls.length, 3);
  assert.deepEqual(failing.delays, [10, 20]);
});

test('HTTP 400 and authentication failures are not retried and redact bodies', async () => {
  for (const status of [400, 401, 403]) {
    const {calls, fetchImpl} = createMockFetch(
      () =>
        new Response(
          `provider error ${RAW_PROVIDER_SECRET} ${SECRET_API_KEY}`,
          {status, headers: {'content-type': 'text/plain'}},
        ),
    );
    const {client, delays} = createTestClient(fetchImpl);
    const error = await getThrown(client.createChatCompletion(defaultRequest()));

    const expectedCode =
      status === 401 || status === 403
        ? 'AUTHENTICATION_ERROR'
        : 'PROVIDER_ERROR';
    const safeError = assertErrorSafe(
      error,
      [SECRET_API_KEY, RAW_PROVIDER_SECRET],
      expectedCode,
    );
    assert.equal(safeError.status, status);
    assert.equal(calls.length, 1);
    assert.deepEqual(delays, []);
    if (status === 401 || status === 403) {
      assert.match(safeError.message, new RegExp(API_KEY_ENV));
    }
  }
});

test('missing API key fails before fetch and keeps diagnostics secret-free', async () => {
  const {calls, fetchImpl} = createMockFetch(() => successResponse());
  const {client, delays} = createTestClient(fetchImpl, {
    env: {OTHER_SECRET_VARIABLE: SECRET_API_KEY},
  });

  const error = await getThrown(client.createChatCompletion(defaultRequest()));

  const safeError = assertErrorSafe(
    error,
    [SECRET_API_KEY],
    'API_KEY_MISSING',
  );
  assert.match(safeError.message, new RegExp(API_KEY_ENV));
  assert.equal(calls.length, 0);
  assert.deepEqual(delays, []);
});
