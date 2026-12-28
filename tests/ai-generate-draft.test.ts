import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import type {AiChatCompletionRequest} from '../scripts/lib/ai/ai-client';
import {inspectDraft} from '../scripts/lib/ai/draft-storage';
import {AiIntegrationError} from '../scripts/lib/ai/errors';
import type {ScriptGenerationClient} from '../scripts/lib/ai/script-generation';
import {validateRegisteredProject} from '../scripts/lib/project-discovery';
import {runApplyDraftCli} from '../scripts/apply-draft';
import {runApproveDraftCli} from '../scripts/approve-draft';
import {runGenerateDraftCli} from '../scripts/generate-draft';
import {runInspectDraftCli} from '../scripts/inspect-draft';
import {syncProjectsRegistry} from '../scripts/sync-projects';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const SLUG = 'studio-intro';
const TITLE = 'Reusable Scenes, Repeatable Videos';
const BRIEF = 'Create a concise developer explainer about reusable video scenes.';

const validPropsByScene = {
  hook: {
    eyebrow: 'AI Video Studio',
    headline: 'A clear hook for the video.',
    support: 'A short supporting line that frames the idea.',
  },
  statistics: {
    heading: 'By the numbers',
    stats: [
      {value: '3', label: 'Layers reused'},
      {value: '100%', label: 'Consistent style'},
    ],
  },
  comparison: {
    heading: 'Manual vs reusable',
    left: {
      label: 'Manual',
      title: 'Start from zero',
      points: ['Rebuild the layout', 'Re-time every scene'],
    },
    right: {
      label: 'Reusable',
      title: 'Start from a library',
      points: ['Pick a validated scene', 'Let timing calculate itself'],
    },
  },
  cta: {
    eyebrow: 'The takeaway',
    headline: 'Build once. Re-render anytime.',
    support: 'Keep every scene structured and reusable.',
    action: 'Start with one reusable scene.',
  },
};

const createValidScript = (
  slug: string,
  title: string,
): Record<string, unknown> => ({
  projectSlug: slug,
  title,
  template: 'explainer',
  style: 'cinematic-dark',
  scenes: [
    {
      id: 'hook',
      component: 'hook',
      slot: 'hook',
      title: 'Hook',
      durationInFrames: 150,
      props: structuredClone(validPropsByScene.hook),
    },
    {
      id: 'problem-stats',
      component: 'statistics',
      slot: 'problem',
      title: 'Problem',
      durationInFrames: 180,
      props: structuredClone(validPropsByScene.statistics),
    },
    {
      id: 'solution-comparison',
      component: 'comparison',
      slot: 'solution',
      title: 'Solution',
      durationInFrames: 240,
      props: structuredClone(validPropsByScene.comparison),
      notes: 'Reusable comparison over a folded proof beat.',
    },
    {
      id: 'cta',
      component: 'cta',
      slot: 'cta',
      title: 'Call to Action',
      durationInFrames: 150,
      props: structuredClone(validPropsByScene.cta),
    },
  ],
});

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-generate-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  return tempRoot;
};

const writeBrief = (
  tempRoot: string,
  content = BRIEF,
  fileName = 'brief.md',
): string => {
  const briefPath = path.join(tempRoot, fileName);
  writeFileSync(briefPath, content, 'utf8');
  return briefPath;
};

const writeJson = (filePath: string, value: unknown): void => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

const writeExistingProject = (
  rootDir: string,
  slug: string,
  title: string,
  compositionId: string,
): void => {
  writeJson(path.join(rootDir, 'projects', slug, 'project.json'), {
    slug,
    title,
    template: 'explainer',
    style: 'cinematic-dark',
    compositionId,
    fps: 30,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    durationInFrames: 720,
    script: 'script.json',
  });
  writeJson(
    path.join(rootDir, 'projects', slug, 'script.json'),
    createValidScript(slug, title),
  );
};

const createMockClient = (
  responses: Array<string | Error>,
): {client: ScriptGenerationClient; requests: AiChatCompletionRequest[]} => {
  const requests: AiChatCompletionRequest[] = [];
  return {
    requests,
    client: {
      createChatCompletion: async (request) => {
        requests.push(request);
        const response = responses.shift();
        if (response === undefined) {
          throw new Error('No mocked response remaining');
        }
        if (response instanceof Error) {
          throw response;
        }
        return {content: response};
      },
    },
  };
};

const createArgs = (
  briefPath: string,
  overrides: {
    readonly slug?: string;
    readonly title?: string;
    readonly extras?: readonly string[];
  } = {},
): string[] => [
  overrides.slug ?? SLUG,
  '--brief-file',
  briefPath,
  '--title',
  overrides.title ?? TITLE,
  ...(overrides.extras ?? []),
];

const runCli = async (
  rootDir: string,
  args: readonly string[],
  client?: ScriptGenerationClient,
) => {
  const out: string[] = [];
  const err: string[] = [];
  const exit = await runGenerateDraftCli(args, {
    rootDir,
    ...(client ? {client} : {}),
    print: (message) => out.push(message),
    printError: (message) => err.push(message),
  });
  return {
    exit,
    output: out.join('\n'),
    errorOutput: err.join('\n'),
  };
};

test('generate-draft creates a validated draft without approving or applying it', async (t) => {
  const tempRoot = createTempRoot(t);
  const briefSentinel = 'BRIEF_CONTENT_SENTINEL_SHOULD_NOT_PRINT';
  const briefPath = writeBrief(tempRoot, `${BRIEF} ${briefSentinel}`);
  const {client, requests} = createMockClient([
    JSON.stringify(createValidScript(SLUG, TITLE)),
  ]);

  const result = await runCli(tempRoot, createArgs(briefPath), client);
  assert.equal(result.exit, 0);
  assert.equal(result.errorOutput, '');
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.messages[0]?.role, 'system');
  assert.equal(requests[0]?.messages[1]?.role, 'user');
  assert.equal(
    requests[0]?.messages[1]?.content.includes(briefSentinel),
    true,
  );

  const draftDirectory = path.join(tempRoot, 'out', 'drafts', SLUG);
  assert.deepEqual(readdirSync(draftDirectory).sort(), [
    'draft.json',
    'project.json',
    'script.json',
  ]);
  const inspection = inspectDraft(tempRoot, SLUG);
  assert.equal(inspection.valid, true);
  if (!inspection.valid) {
    return;
  }
  assert.equal(result.output.includes('Draft generated for "studio-intro"'), true);
  assert.equal(result.output.includes(inspection.draftId), true);
  assert.equal(result.output.includes('directory: out/drafts/studio-intro'), true);
  assert.equal(
    result.output.includes('explicit approval is required before apply'),
    true,
  );
  const outputLines = result.output.split('\n');
  assert.equal(
    outputLines.includes('  - npm run inspect-draft -- studio-intro'),
    true,
  );
  assert.equal(
    outputLines.includes(
      `  - npm run approve-draft -- studio-intro --draft-id ${inspection.draftId}`,
    ),
    true,
  );
  assert.equal(
    outputLines.includes(
      `  - npm run apply-draft -- studio-intro --draft-id ${inspection.draftId} --check`,
    ),
    true,
  );
  assert.equal(
    outputLines.includes(
      `  - npm run apply-draft -- studio-intro --draft-id ${inspection.draftId}`,
    ),
    true,
  );
  assert.equal(
    outputLines.includes('  - npm run validate -- studio-intro'),
    true,
  );
  assert.equal(
    outputLines.includes('  - npm run preview -- studio-intro'),
    true,
  );
  assert.equal(
    outputLines.includes('  - npm run render -- studio-intro'),
    true,
  );
  assert.equal(result.output.includes(briefSentinel), false);
  assert.equal(result.output.includes(tempRoot), false);

  // Generation must stop at the draft boundary: no approval, apply, project,
  // or transaction state is created automatically.
  assert.equal(
    existsSync(path.join(tempRoot, 'out', 'draft-approvals', `${SLUG}.json`)),
    false,
  );
  assert.equal(existsSync(path.join(tempRoot, 'projects', SLUG)), false);
  assert.equal(existsSync(path.join(tempRoot, 'out', 'draft-apply.lock')), false);
  assert.equal(existsSync(path.join(tempRoot, 'out', 'draft-apply')), false);
  assert.deepEqual(readdirSync(path.join(tempRoot, 'out')), ['drafts']);
});

test('generate-draft repairs a validation failure and saves the corrected draft', async (t) => {
  const tempRoot = createTempRoot(t);
  const briefPath = writeBrief(tempRoot);
  const {client, requests} = createMockClient([
    JSON.stringify(createValidScript(SLUG, 'Wrong Title')),
    JSON.stringify(createValidScript(SLUG, TITLE)),
  ]);

  const result = await runCli(tempRoot, createArgs(briefPath), client);
  assert.equal(result.exit, 0);
  assert.equal(result.errorOutput, '');
  assert.equal(requests.length, 2);
  assert.equal(
    (requests[1]?.messages[1]?.content ?? '').includes('REPAIR ATTEMPT 1'),
    true,
  );
  const inspection = inspectDraft(tempRoot, SLUG);
  assert.equal(inspection.valid, true);
  if (inspection.valid) {
    assert.equal(result.output.includes(inspection.draftId), true);
  }
});

test('generate-draft stops after bounded repair attempts without saving raw output', async (t) => {
  const tempRoot = createTempRoot(t);
  const briefSentinel = 'BRIEF_SENTINEL_REPAIR_FAILURE';
  const responseSentinel = 'RAW_AI_RESPONSE_SENTINEL_REPAIR_FAILURE';
  const briefPath = writeBrief(tempRoot, `${BRIEF} ${briefSentinel}`);
  const rawInvalidResponse = `${responseSentinel} {not valid json`;
  const {client, requests} = createMockClient([
    rawInvalidResponse,
    rawInvalidResponse,
    rawInvalidResponse,
  ]);

  const result = await runCli(tempRoot, createArgs(briefPath), client);
  assert.equal(result.exit, 1);
  assert.equal(result.output, '');
  assert.equal(requests.length, 3);
  assert.match(result.errorOutput, /Draft generation failed/);
  assert.match(result.errorOutput, /not valid JSON|validation/i);
  assert.equal(result.errorOutput.includes(responseSentinel), false);
  assert.equal(result.errorOutput.includes(briefSentinel), false);
  assert.equal(result.errorOutput.includes(tempRoot), false);
  assert.equal(existsSync(path.join(tempRoot, 'out', 'drafts', SLUG)), false);
});

test('generate-draft rejects invalid CLI arguments without calling AI or writing', async (t) => {
  const tempRoot = createTempRoot(t);
  const briefPath = writeBrief(tempRoot);
  const {client, requests} = createMockClient([
    JSON.stringify(createValidScript(SLUG, TITLE)),
  ]);
  const invalidArgs: string[][] = [
    [],
    [SLUG, '--brief-file', briefPath],
    [SLUG, '--brief-file', briefPath, '--title', TITLE, '--title', 'Other'],
    [SLUG, '--brief-file', briefPath, '--title', TITLE, 'extra'],
    [SLUG, '--brief-file', briefPath, '--title', TITLE, '--unknown'],
    [SLUG, '--brief-file', '--title', TITLE],
    ['--title', TITLE, '--brief-file', briefPath],
  ];

  for (const args of invalidArgs) {
    const result = await runCli(tempRoot, args, client);
    assert.equal(result.exit, 1, args.join(' '));
    assert.equal(result.output, '');
    assert.match(result.errorOutput, /Usage: npm run generate-draft/);
  }
  assert.equal(requests.length, 0);
  assert.equal(existsSync(path.join(tempRoot, 'out', 'drafts', SLUG)), false);
});

test('generate-draft rejects missing, empty, and unreadable brief files without calling AI', async (t) => {
  const tempRoot = createTempRoot(t);
  const {client, requests} = createMockClient([
    JSON.stringify(createValidScript(SLUG, TITLE)),
  ]);

  const missingPath = path.join(tempRoot, 'missing-brief.md');
  const missing = await runCli(tempRoot, createArgs(missingPath), client);
  assert.equal(missing.exit, 1);
  assert.match(missing.errorOutput, /Brief file could not be read safely/);
  assert.equal(missing.errorOutput.includes(tempRoot), false);

  const emptyPath = writeBrief(tempRoot, '  \n\t', 'empty-brief.md');
  const empty = await runCli(tempRoot, createArgs(emptyPath), client);
  assert.equal(empty.exit, 1);
  assert.match(empty.errorOutput, /Brief file must contain non-empty text/);
  assert.equal(empty.errorOutput.includes(tempRoot), false);

  const unreadablePath = path.join(tempRoot, 'unreadable-brief');
  mkdirSync(unreadablePath);
  const unreadable = await runCli(
    tempRoot,
    createArgs(unreadablePath),
    client,
  );
  assert.equal(unreadable.exit, 1);
  assert.match(unreadable.errorOutput, /Brief file could not be read safely/);
  assert.equal(unreadable.errorOutput.includes(tempRoot), false);

  assert.equal(requests.length, 0);
  assert.equal(existsSync(path.join(tempRoot, 'out', 'drafts', SLUG)), false);
});

test('generate-draft rejects existing slug and composition ID collisions', async (t) => {
  const slugCollisionRoot = createTempRoot(t);
  writeExistingProject(slugCollisionRoot, SLUG, TITLE, 'ExistingProject');
  const slugBrief = writeBrief(slugCollisionRoot);
  const slugProjectBefore = readFileSync(
    path.join(slugCollisionRoot, 'projects', SLUG, 'project.json'),
    'utf8',
  );
  const slugClient = createMockClient([
    JSON.stringify(createValidScript(SLUG, TITLE)),
  ]);
  const slugResult = await runCli(
    slugCollisionRoot,
    createArgs(slugBrief),
    slugClient.client,
  );
  assert.equal(slugResult.exit, 1);
  assert.equal(slugResult.output, '');
  assert.match(slugResult.errorOutput, /already used|collision/i);
  assert.equal(
    readFileSync(
      path.join(slugCollisionRoot, 'projects', SLUG, 'project.json'),
      'utf8',
    ),
    slugProjectBefore,
  );
  assert.equal(
    existsSync(path.join(slugCollisionRoot, 'out', 'drafts', SLUG)),
    false,
  );

  const compositionCollisionRoot = createTempRoot(t);
  writeExistingProject(
    compositionCollisionRoot,
    'existing-project',
    'Existing Project',
    'StudioIntro',
  );
  const compositionBrief = writeBrief(compositionCollisionRoot);
  const compositionClient = createMockClient([
    JSON.stringify(createValidScript(SLUG, TITLE)),
  ]);
  const compositionResult = await runCli(
    compositionCollisionRoot,
    createArgs(compositionBrief),
    compositionClient.client,
  );
  assert.equal(compositionResult.exit, 1);
  assert.equal(compositionResult.output, '');
  assert.match(compositionResult.errorOutput, /compositionId|composition ID/i);
  assert.equal(
    existsSync(path.join(compositionCollisionRoot, 'out', 'drafts', SLUG)),
    false,
  );
});

test('generate-draft refuses to overwrite an existing draft', async (t) => {
  const tempRoot = createTempRoot(t);
  const briefPath = writeBrief(tempRoot);
  const firstClient = createMockClient([
    JSON.stringify(createValidScript(SLUG, TITLE)),
  ]);
  const first = await runCli(tempRoot, createArgs(briefPath), firstClient.client);
  assert.equal(first.exit, 0);

  const draftDirectory = path.join(tempRoot, 'out', 'drafts', SLUG);
  const before = Object.fromEntries(
    readdirSync(draftDirectory)
      .sort()
      .map((name) => [name, readFileSync(path.join(draftDirectory, name), 'utf8')]),
  );
  const secondClient = createMockClient([
    JSON.stringify(createValidScript(SLUG, TITLE)),
  ]);
  const second = await runCli(
    tempRoot,
    createArgs(briefPath),
    secondClient.client,
  );
  assert.equal(second.exit, 1);
  assert.equal(second.output, '');
  assert.match(second.errorOutput, /already exists|refusing to overwrite/i);
  assert.equal(second.errorOutput.includes(tempRoot), false);
  assert.deepEqual(
    Object.fromEntries(
      readdirSync(draftDirectory)
        .sort()
        .map((name) => [name, readFileSync(path.join(draftDirectory, name), 'utf8')]),
    ),
    before,
  );
});

test('generate-draft sanitizes configuration and client diagnostics', async (t) => {
  const tempRoot = createTempRoot(t);
  const briefSentinel = 'BRIEF_SECRET_SENTINEL';
  const briefPath = writeBrief(tempRoot, `${BRIEF} ${briefSentinel}`);

  // No opencode.json in this temp root, so client initialization fails with a
  // path-bearing configuration error that must be reduced to a safe code.
  const configurationFailure = await runCli(
    tempRoot,
    createArgs(briefPath),
  );
  assert.equal(configurationFailure.exit, 1);
  assert.equal(configurationFailure.output, '');
  assert.match(configurationFailure.errorOutput, /CONFIG_MISSING/);
  assert.equal(configurationFailure.errorOutput.includes(tempRoot), false);
  assert.equal(
    existsSync(path.join(tempRoot, 'out', 'drafts', SLUG)),
    false,
  );

  const responseSentinel = 'RAW_PROVIDER_MESSAGE_SENTINEL';
  const credentialSentinel = 'sk-SENTINEL_SECRET_1234567890';
  const providerPathSentinel = path.join(tempRoot, 'sentinel-dir', 'secret.txt');
  const client: ScriptGenerationClient = {
    createChatCompletion: async () => {
      throw new AiIntegrationError(
        'PROVIDER_ERROR',
        `Provider failed at ${providerPathSentinel} with ${responseSentinel} using ${credentialSentinel}`,
      );
    },
  };
  const providerFailure = await runCli(
    tempRoot,
    createArgs(briefPath),
    client,
  );
  assert.equal(providerFailure.exit, 1);
  assert.equal(providerFailure.output, '');
  assert.match(providerFailure.errorOutput, /AI error code: PROVIDER_ERROR/);
  assert.equal(providerFailure.errorOutput.includes(tempRoot), false);
  assert.equal(providerFailure.errorOutput.includes('sentinel-dir'), false);
  assert.equal(providerFailure.errorOutput.includes('secret.txt'), false);
  assert.equal(
    providerFailure.errorOutput.includes(responseSentinel),
    false,
  );
  assert.equal(
    providerFailure.errorOutput.includes(credentialSentinel),
    false,
  );
  assert.equal(providerFailure.errorOutput.includes(briefSentinel), false);
  assert.equal(
    existsSync(path.join(tempRoot, 'out', 'drafts', SLUG)),
    false,
  );
});

test('generate-draft end-to-end workflow reaches validated applied project', async (t) => {
  const tempRoot = createTempRoot(t);
  writeExistingProject(
    tempRoot,
    'existing-project',
    'Existing Project',
    'ExistingProject',
  );
  const initialSync = await syncProjectsRegistry({
    rootDir: tempRoot,
    quiet: true,
  });
  assert.equal(initialSync.exitCode, 0);

  const registryPath = path.join(
    tempRoot,
    'src',
    'registry',
    'projects.generated.ts',
  );
  const existingProjectPath = path.join(
    tempRoot,
    'projects',
    'existing-project',
    'project.json',
  );
  const registryBefore = readFileSync(registryPath, 'utf8');
  const existingProjectBefore = readFileSync(existingProjectPath, 'utf8');
  const briefPath = writeBrief(tempRoot);
  const {client, requests} = createMockClient([
    JSON.stringify(createValidScript(SLUG, TITLE)),
  ]);

  const generated = await runCli(tempRoot, createArgs(briefPath), client);
  assert.equal(generated.exit, 0);
  assert.equal(requests.length, 1);
  const draftDirectory = path.join(tempRoot, 'out', 'drafts', SLUG);
  assert.deepEqual(readdirSync(draftDirectory).sort(), [
    'draft.json',
    'project.json',
    'script.json',
  ]);
  assert.equal(existsSync(path.join(tempRoot, 'projects', SLUG)), false);
  assert.equal(
    existsSync(path.join(tempRoot, 'out', 'draft-approvals', `${SLUG}.json`)),
    false,
  );
  assert.equal(existsSync(path.join(tempRoot, 'out', 'draft-apply.lock')), false);
  assert.equal(existsSync(path.join(tempRoot, 'out', 'draft-apply')), false);
  assert.equal(readFileSync(registryPath, 'utf8'), registryBefore);

  const inspection = inspectDraft(tempRoot, SLUG);
  assert.equal(inspection.valid, true);
  if (!inspection.valid) {
    return;
  }
  const draftId = inspection.draftId;
  assert.equal(generated.output.includes(draftId), true);

  const inspectOut: string[] = [];
  const inspectErr: string[] = [];
  assert.equal(
    runInspectDraftCli([SLUG], {
      rootDir: tempRoot,
      print: (message) => inspectOut.push(message),
      printError: (message) => inspectErr.push(message),
    }),
    0,
  );
  assert.deepEqual(inspectErr, []);
  const inspectOutput = inspectOut.join('\n');
  assert.equal(inspectOutput.includes(draftId), true);
  assert.match(inspectOutput, /title: Reusable Scenes, Repeatable Videos/);
  assert.match(inspectOutput, /component=hook/);

  const approveOut: string[] = [];
  const approveErr: string[] = [];
  assert.equal(
    runApproveDraftCli([SLUG, '--draft-id', draftId], {
      rootDir: tempRoot,
      print: (message) => approveOut.push(message),
      printError: (message) => approveErr.push(message),
    }),
    0,
  );
  assert.deepEqual(approveErr, []);
  assert.match(approveOut.join('\n'), /Draft approval recorded/);

  const checkOut: string[] = [];
  const checkErr: string[] = [];
  assert.equal(
    await runApplyDraftCli([SLUG, '--draft-id', draftId, '--check'], {
      rootDir: tempRoot,
      print: (message) => checkOut.push(message),
      printError: (message) => checkErr.push(message),
    }),
    0,
  );
  assert.deepEqual(checkErr, []);
  assert.match(checkOut.join('\n'), /Apply check passed/);

  const applyOut: string[] = [];
  const applyErr: string[] = [];
  assert.equal(
    await runApplyDraftCli([SLUG, '--draft-id', draftId], {
      rootDir: tempRoot,
      print: (message) => applyOut.push(message),
      printError: (message) => applyErr.push(message),
    }),
    0,
  );
  assert.deepEqual(applyErr, []);
  assert.match(applyOut.join('\n'), /Draft applied/);

  assert.deepEqual(
    readdirSync(path.join(tempRoot, 'projects', SLUG)).sort(),
    ['project.json', 'script.json'],
  );
  assert.equal(
    existsSync(path.join(tempRoot, 'out', 'draft-approvals', `${SLUG}.json`)),
    false,
  );
  assert.equal(existsSync(path.join(tempRoot, 'out', 'draft-apply.lock')), false);
  const applyStateDirectory = path.join(tempRoot, 'out', 'draft-apply');
  if (existsSync(applyStateDirectory)) {
    assert.deepEqual(readdirSync(applyStateDirectory), []);
  }
  assert.deepEqual(
    readdirSync(path.join(tempRoot, 'projects')).filter((name) =>
      name.startsWith('.apply-'),
    ),
    [],
  );

  const validation = await validateRegisteredProject(SLUG, tempRoot);
  assert.equal(validation.valid, true);
  if (validation.valid) {
    assert.equal(validation.planKind, 'script');
  }
  const registryAfter = readFileSync(registryPath, 'utf8');
  assert.notEqual(registryAfter, registryBefore);
  assert.match(registryAfter, /'existing-project'/);
  assert.match(registryAfter, new RegExp(`'${SLUG}'`));
  assert.equal(readFileSync(existingProjectPath, 'utf8'), existingProjectBefore);

  const syncCheck = await syncProjectsRegistry({
    rootDir: tempRoot,
    quiet: true,
    check: true,
  });
  assert.equal(syncCheck.exitCode, 0);
  assert.equal(syncCheck.stale, false);
});
