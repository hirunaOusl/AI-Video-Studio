import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {inspect} from 'node:util';
import {fileURLToPath} from 'node:url';
import {
  loadAiConfig,
  resolveAiApiKey,
} from '../scripts/lib/ai/ai-config';
import {
  AiIntegrationError,
  isAiIntegrationError,
} from '../scripts/lib/ai/errors';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

type ConfigDocument = {
  model?: unknown;
  providers?: Record<
    string,
    {
      name?: unknown;
      env?: unknown;
      settings?: Record<string, unknown>;
      models?: Record<string, Record<string, unknown>>;
    }
  >;
};

const createConfigDocument = (): ConfigDocument => ({
  model: 'tokenrouter/test-model',
  providers: {
    tokenrouter: {
      name: 'TokenRouter',
      env: ['TEST_AI_API_KEY'],
      settings: {baseURL: 'https://api.tokenrouter.example/v1'},
      models: {
        'test-model': {
          name: 'Test Model',
          modelID: 'deepseek/test-model',
        },
      },
    },
  },
});

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'ai-config-test-'));
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  return tempRoot;
};

const writeConfig = (rootDir: string, value: unknown): void => {
  writeFileSync(
    path.join(rootDir, 'opencode.json'),
    typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`,
    'utf8',
  );
};

const getThrown = (callback: () => unknown): unknown => {
  try {
    callback();
  } catch (error) {
    return error;
  }
  assert.fail('expected function to throw');
};

const assertConfigError = (
  callback: () => unknown,
  code: string,
  pattern?: RegExp,
): AiIntegrationError => {
  const error = getThrown(callback);
  assert.ok(error instanceof AiIntegrationError);
  assert.equal(isAiIntegrationError(error), true);
  assert.equal(error.code, code);
  if (pattern) {
    assert.match(error.message, pattern);
  }
  return error;
};

const assertErrorIsSafe = (
  error: unknown,
  forbiddenValues: readonly string[],
): void => {
  assert.ok(error instanceof AiIntegrationError);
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
};

test('loads the current repository opencode.json TokenRouter configuration', () => {
  const config = loadAiConfig(repoRoot);

  assert.equal(config.provider, 'tokenrouter');
  assert.equal(config.model, 'tokenrouter/deepseek-v4.1-flash-1214-free');
  assert.equal(config.modelKey, 'deepseek-v4.1-flash-1214-free');
  assert.equal(config.modelId, 'deepseek/deepseek-v4.1-flash-1214-free');
  assert.equal(config.baseUrl, 'https://api.tokenrouter.com/v1');
  assert.equal(config.apiKeyEnvVar, 'TOKENROUTER_API_KEY');
  assert.equal(config.configPath, path.join(repoRoot, 'opencode.json'));

  const serialized = JSON.stringify(config);
  const envKeyValue = process.env[config.apiKeyEnvVar];
  if (typeof envKeyValue === 'string' && envKeyValue.trim().length > 0) {
    assert.equal(serialized.includes(envKeyValue), false);
  }
});

test('loadAiConfig accepts a root directory or explicit config path and strips a trailing base URL slash', (t) => {
  const tempRoot = createTempRoot(t);
  const doc = createConfigDocument();
  doc.providers!.tokenrouter!.settings = {
    baseURL: 'https://api.tokenrouter.example/v1///',
  };
  writeConfig(tempRoot, doc);

  const fromRoot = loadAiConfig(tempRoot);
  const fromOptions = loadAiConfig({rootDir: tempRoot});
  const fromPath = loadAiConfig({
    configPath: path.join(tempRoot, 'opencode.json'),
  });

  for (const config of [fromRoot, fromOptions, fromPath]) {
    assert.equal(config.baseUrl, 'https://api.tokenrouter.example/v1');
    assert.equal(config.provider, 'tokenrouter');
    assert.equal(config.modelId, 'deepseek/test-model');
    assert.equal(config.apiKeyEnvVar, 'TEST_AI_API_KEY');
  }
});

test('baseURL validation enforces HTTPS, localhost-only HTTP, and clean URLs', (t) => {
  const tempRoot = createTempRoot(t);

  const accepted: Array<{url: string; expected: string}> = [
    {
      url: 'https://api.tokenrouter.com/v1',
      expected: 'https://api.tokenrouter.com/v1',
    },
    {
      url: 'https://api.example.com/v1/',
      expected: 'https://api.example.com/v1',
    },
    {
      url: 'https://localhost:3000/v1',
      expected: 'https://localhost:3000/v1',
    },
    {
      url: 'http://localhost:11434/v1',
      expected: 'http://localhost:11434/v1',
    },
    {
      url: 'http://localhost/v1/',
      expected: 'http://localhost/v1',
    },
    {
      url: 'http://127.0.0.1:8080/v1',
      expected: 'http://127.0.0.1:8080/v1',
    },
    {
      url: 'http://[::1]:8080/v1',
      expected: 'http://[::1]:8080/v1',
    },
  ];

  for (const testCase of accepted) {
    const doc = createConfigDocument();
    doc.providers!.tokenrouter!.settings = {baseURL: testCase.url};
    writeConfig(tempRoot, doc);
    const config = loadAiConfig(tempRoot);
    assert.equal(config.baseUrl, testCase.expected, testCase.url);
  }

  const rejected: Array<{label: string; url: string; pattern: RegExp}> = [
    {
      label: 'remote HTTP',
      url: 'http://api.example.com/v1',
      pattern: /HTTPS is required for remote API URLs/,
    },
    {
      label: 'remote HTTP with port',
      url: 'http://api.example.com:8080/v1',
      pattern: /HTTPS is required for remote API URLs/,
    },
    {
      label: 'non-localhost IPv4 HTTP',
      url: 'http://127.0.0.2:8080/v1',
      pattern: /HTTPS is required for remote API URLs/,
    },
    {
      label: 'unspecified IPv4 HTTP',
      url: 'http://0.0.0.0:8080/v1',
      pattern: /HTTPS is required for remote API URLs/,
    },
    {
      label: 'localhost subdomain HTTP',
      url: 'http://localhost.example.com/v1',
      pattern: /HTTPS is required for remote API URLs/,
    },
    {
      label: 'non-localhost IPv6 HTTP',
      url: 'http://[::2]:8080/v1',
      pattern: /HTTPS is required for remote API URLs/,
    },
    {
      label: 'username and password',
      url: 'https://user:password@api.example.com/v1',
      pattern: /username or password credentials/,
    },
    {
      label: 'username only',
      url: 'https://user@api.example.com/v1',
      pattern: /username or password credentials/,
    },
    {
      label: 'password only',
      url: 'https://:password@api.example.com/v1',
      pattern: /username or password credentials/,
    },
    {
      label: 'credentials on localhost',
      url: 'http://user:password@localhost:8080/v1',
      pattern: /username or password credentials/,
    },
    {
      label: 'query string',
      url: 'https://api.example.com/v1?token=secret',
      pattern: /query string or URL fragment/,
    },
    {
      label: 'empty query marker',
      url: 'https://api.example.com/v1?',
      pattern: /query string or URL fragment/,
    },
    {
      label: 'fragment',
      url: 'https://api.example.com/v1#section',
      pattern: /query string or URL fragment/,
    },
    {
      label: 'empty fragment marker',
      url: 'https://api.example.com/v1#',
      pattern: /query string or URL fragment/,
    },
    {
      label: 'query string on localhost',
      url: 'http://localhost:8080/v1?x=1',
      pattern: /query string or URL fragment/,
    },
    {
      label: 'fragment on localhost',
      url: 'http://127.0.0.1:8080/v1#frag',
      pattern: /query string or URL fragment/,
    },
    {
      label: 'unsupported scheme',
      url: 'ftp://api.example.com/v1',
      pattern: /http or https/,
    },
    {
      label: 'file URL',
      url: 'file:///tmp/v1',
      pattern: /http or https/,
    },
    {
      label: 'malformed URL',
      url: 'not a url',
      pattern: /not a valid URL/,
    },
  ];

  for (const testCase of rejected) {
    const doc = createConfigDocument();
    doc.providers!.tokenrouter!.settings = {baseURL: testCase.url};
    writeConfig(tempRoot, doc);
    const error = assertConfigError(
      () => loadAiConfig(tempRoot),
      'CONFIG_INVALID',
      testCase.pattern,
    );
    assert.equal(
      error.message.includes(testCase.url),
      false,
      `error must not echo rejected baseURL (${testCase.label})`,
    );
  }
});

test('handles missing configuration values clearly', (t) => {
  const tempRoot = createTempRoot(t);

  assertConfigError(
    () => loadAiConfig(tempRoot),
    'CONFIG_MISSING',
    /opencode\.json|configuration file not found/i,
  );

  {
    const doc = createConfigDocument();
    delete doc.model;
    writeConfig(tempRoot, doc);
    assertConfigError(() => loadAiConfig(tempRoot), 'CONFIG_MISSING', /model/);
  }

  {
    const doc = createConfigDocument();
    doc.model = 'missing-provider/test-model';
    writeConfig(tempRoot, doc);
    assertConfigError(
      () => loadAiConfig(tempRoot),
      'CONFIG_MISSING',
      /missing-provider/,
    );
  }

  {
    const doc = createConfigDocument();
    doc.model = 'tokenrouter/missing-model';
    writeConfig(tempRoot, doc);
    assertConfigError(
      () => loadAiConfig(tempRoot),
      'CONFIG_MISSING',
      /missing-model/,
    );
  }

  {
    const doc = createConfigDocument();
    doc.providers!.tokenrouter!.settings = {};
    writeConfig(tempRoot, doc);
    assertConfigError(
      () => loadAiConfig(tempRoot),
      'CONFIG_MISSING',
      /baseURL/,
    );
  }

  {
    const doc = createConfigDocument();
    delete doc.providers!.tokenrouter!.env;
    writeConfig(tempRoot, doc);
    assertConfigError(() => loadAiConfig(tempRoot), 'CONFIG_MISSING', /env/);
  }

  {
    const doc = createConfigDocument();
    delete doc.providers!.tokenrouter!.models!['test-model']!.modelID;
    writeConfig(tempRoot, doc);
    assertConfigError(
      () => loadAiConfig(tempRoot),
      'CONFIG_MISSING',
      /modelID/,
    );
  }
});

test('rejects invalid configuration shapes clearly', (t) => {
  const tempRoot = createTempRoot(t);

  const cases: Array<{
    label: string;
    value: unknown;
    pattern: RegExp;
  }> = [];

  cases.push({
    label: 'invalid json',
    value: '{"model": ',
    pattern: /not valid JSON/,
  });
  cases.push({
    label: 'root array',
    value: [],
    pattern: /JSON object/,
  });
  cases.push({
    label: 'root null',
    value: null,
    pattern: /JSON object/,
  });

  {
    const doc = createConfigDocument();
    doc.model = 123;
    cases.push({label: 'numeric model', value: doc, pattern: /"model"/});
  }
  {
    const doc = createConfigDocument();
    doc.model = 'missing-slash';
    cases.push({
      label: 'malformed model',
      value: doc,
      pattern: /provider\/model/,
    });
  }
  {
    const doc = createConfigDocument();
    (doc as {providers?: unknown}).providers = [];
    cases.push({label: 'providers array', value: doc, pattern: /"providers"/});
  }
  {
    const doc = createConfigDocument();
    (doc.providers as Record<string, unknown>).tokenrouter = 'bad';
    cases.push({
      label: 'provider string',
      value: doc,
      pattern: /must be an object/,
    });
  }
  {
    const doc = createConfigDocument();
    (doc.providers!.tokenrouter as {models?: unknown}).models = [];
    cases.push({label: 'models array', value: doc, pattern: /"models"/});
  }
  {
    const doc = createConfigDocument();
    (
      doc.providers!.tokenrouter!.models as Record<string, unknown>
    )['test-model'] = 'bad';
    cases.push({
      label: 'model entry string',
      value: doc,
      pattern: /must be an object/,
    });
  }
  {
    const doc = createConfigDocument();
    doc.providers!.tokenrouter!.models!['test-model']!.modelID = '';
    cases.push({label: 'empty modelID', value: doc, pattern: /modelID/});
  }
  {
    const doc = createConfigDocument();
    (doc.providers!.tokenrouter as {settings?: unknown}).settings = [];
    cases.push({label: 'settings array', value: doc, pattern: /"settings"/});
  }
  {
    const doc = createConfigDocument();
    doc.providers!.tokenrouter!.settings = {baseURL: 'not a url'};
    cases.push({label: 'invalid URL', value: doc, pattern: /baseURL/});
  }
  {
    const doc = createConfigDocument();
    doc.providers!.tokenrouter!.settings = {baseURL: 'ftp://example.com'};
    cases.push({label: 'non-http URL', value: doc, pattern: /http or https/});
  }
  {
    const doc = createConfigDocument();
    doc.providers!.tokenrouter!.env = [];
    cases.push({label: 'empty env array', value: doc, pattern: /"env"/});
  }
  {
    const doc = createConfigDocument();
    doc.providers!.tokenrouter!.env = ['', 'TEST_AI_API_KEY'];
    cases.push({label: 'empty env entry', value: doc, pattern: /"env"/});
  }
  {
    const doc = createConfigDocument();
    doc.providers!.tokenrouter!.env = 123;
    cases.push({label: 'numeric env', value: doc, pattern: /"env"/});
  }

  for (const testCase of cases) {
    writeConfig(tempRoot, testCase.value);
    assertConfigError(
      () => loadAiConfig(tempRoot),
      'CONFIG_INVALID',
      testCase.pattern,
    );
  }
});

test('resolveAiApiKey reads only the configured env var and never leaks key values', (t) => {
  const tempRoot = createTempRoot(t);
  writeConfig(tempRoot, createConfigDocument());
  const config = loadAiConfig(tempRoot);
  const secret = 'test-secret-key-value-9f8e7d6c5b4a';

  const resolved = resolveAiApiKey(config, {
    TEST_AI_API_KEY: `  ${secret}  `,
  });
  assert.equal(resolved, secret);

  const missing = getThrown(() =>
    resolveAiApiKey(config, {OTHER_VARIABLE: secret}),
  );
  assertErrorIsSafe(missing, [secret]);
  assert.ok(isAiIntegrationError(missing));
  assert.equal(missing.code, 'API_KEY_MISSING');
  assert.match(missing.message, /TEST_AI_API_KEY/);
  assert.doesNotMatch(missing.message, new RegExp(secret));

  const blank = getThrown(() =>
    resolveAiApiKey(config, {TEST_AI_API_KEY: '   '}),
  );
  assertErrorIsSafe(blank, [secret]);
  assert.ok(isAiIntegrationError(blank));
  assert.equal(blank.code, 'API_KEY_MISSING');

  const serializedConfig = JSON.stringify(config);
  assert.equal(serializedConfig.includes(secret), false);
  assert.equal(Object.hasOwn(config, 'apiKey'), false);

  const serializedError = JSON.stringify({
    code: isAiIntegrationError(missing) ? missing.code : null,
    message: missing instanceof Error ? missing.message : null,
  });
  assert.equal(serializedError.includes(secret), false);
});
