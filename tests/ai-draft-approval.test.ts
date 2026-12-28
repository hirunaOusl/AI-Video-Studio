import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {
  DRAFT_APPROVAL_ROOT_RELATIVE_PATH,
  approveDraft,
  getDraftApprovalRelativePath,
  readDraftApproval,
  removeDraftApproval,
} from '../scripts/lib/ai/draft-approval';
import {
  buildProjectDraft,
  serializeCanonicalDraftJson,
  type ValidatedScriptGeneration,
} from '../scripts/lib/ai/project-draft';
import {saveDraft} from '../scripts/lib/ai/draft-storage';
import {buildSceneCatalogContext} from '../scripts/lib/ai/scene-catalog-context';
import {validateGeneratedScript} from '../scripts/lib/ai/validate-script-output';
import {runApproveDraftCli} from '../scripts/approve-draft';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const SLUG = 'studio-intro';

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
    path.join(os.tmpdir(), 'ai-video-studio-approval-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  return tempRoot;
};

const createGeneration = (
  tempRoot: string,
  slug = SLUG,
  title = 'Reusable Scenes, Repeatable Videos',
): ValidatedScriptGeneration => {
  const context = buildSceneCatalogContext(tempRoot);
  const validation = validateGeneratedScript({
    script: createValidScript(slug, title),
    project: {
      slug,
      title,
      template: 'explainer',
      style: 'cinematic-dark',
    },
    context,
  });
  if (!validation.valid) {
    assert.fail(validation.errors.join('\n'));
  }
  return {
    valid: true,
    source: 'script',
    project: validation.project,
    script: validation.script,
    resolvedPlan: validation.resolvedPlan,
    totalDurationInFrames: validation.totalDurationInFrames,
    durationSeconds: validation.durationSeconds,
    attempts: 1,
    repairAttempts: 0,
  };
};

const saveSampleDraft = (tempRoot: string) => {
  const context = buildSceneCatalogContext(tempRoot);
  const draft = buildProjectDraft({
    metadata: {slug: SLUG},
    generation: createGeneration(tempRoot),
    context,
  });
  const saved = saveDraft(tempRoot, draft);
  assert.equal(saved.valid, true);
  return draft;
};

test('approve-draft requires fresh valid inspection and exact draft ID match', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);
  const approvalPath = path.join(
    tempRoot,
    getDraftApprovalRelativePath(SLUG),
  );

  const missingConfirmation = approveDraft(tempRoot, SLUG, '');
  assert.equal(missingConfirmation.valid, false);
  assert.equal(existsSync(approvalPath), false);

  const wrongConfirmation = approveDraft(
    tempRoot,
    SLUG,
    'a'.repeat(64),
  );
  assert.equal(wrongConfirmation.valid, false);
  if (!wrongConfirmation.valid) {
    assert.match(
      wrongConfirmation.errors.join('\n'),
      /Draft ID confirmation does not match/i,
    );
  }
  assert.equal(existsSync(approvalPath), false);

  const approved = approveDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(approved.valid, true);
  assert.equal(existsSync(approvalPath), true);
  assert.equal(
    approved.valid ? approved.approvalRelativePath : '',
    `${DRAFT_APPROVAL_ROOT_RELATIVE_PATH}/${SLUG}.json`,
  );

  const read = readDraftApproval(tempRoot, SLUG);
  assert.equal(read.valid, true);
  if (read.valid) {
    assert.equal(read.approval.approval.slug, SLUG);
    assert.equal(read.approval.approval.draftId, draft.draftId);
    assert.deepEqual(read.approval.approval.hashes, {
      projectJson: draft.hashes.projectJson,
      scriptJson: draft.hashes.scriptJson,
    });
    assert.equal(read.approval.rawContent, readFileSync(approvalPath, 'utf8'));
  }

  // Invalid draft cannot replace an existing approval.
  const draftPath = path.join(tempRoot, 'out', 'drafts', SLUG, 'draft.json');
  const approvalBeforeInvalid = readFileSync(approvalPath, 'utf8');
  writeFileSync(draftPath, '{ invalid', 'utf8');
  const invalidApproval = approveDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(invalidApproval.valid, false);
  assert.equal(readFileSync(approvalPath, 'utf8'), approvalBeforeInvalid);
  const afterInvalid = readDraftApproval(tempRoot, SLUG);
  assert.equal(afterInvalid.valid, true);
  if (afterInvalid.valid) {
    assert.equal(afterInvalid.approval.approval.draftId, draft.draftId);
  }
});

test('approve-draft atomically replaces an older approval only after fresh inspection', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);
  const approvalPath = path.join(
    tempRoot,
    getDraftApprovalRelativePath(SLUG),
  );
  const oldRecord = serializeCanonicalDraftJson({
    schemaVersion: 1,
    slug: SLUG,
    draftId: 'b'.repeat(64),
    hashes: {
      projectJson: 'c'.repeat(64),
      scriptJson: 'd'.repeat(64),
    },
  });
  const parent = path.dirname(approvalPath);
  mkdirSync(parent, {recursive: true});
  writeFileSync(approvalPath, oldRecord, 'utf8');
  assert.equal(readDraftApproval(tempRoot, SLUG).valid, true);

  const approved = approveDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(approved.valid, true);
  const read = readDraftApproval(tempRoot, SLUG);
  assert.equal(read.valid, true);
  if (read.valid) {
    assert.equal(read.approval.approval.draftId, draft.draftId);
    assert.equal(read.approval.rawContent.includes(draft.draftId), true);
  }
  assert.deepEqual(readdirSync(parent), [`${SLUG}.json`]);
});

test('approval read/remove rejects symlinks, malformed records, and content changes', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);
  assert.equal(approveDraft(tempRoot, SLUG, draft.draftId).valid, true);
  const read = readDraftApproval(tempRoot, SLUG);
  assert.equal(read.valid, true);
  if (!read.valid) {
    return;
  }

  const approvalPath = read.approval.filePath;
  const replacement = serializeCanonicalDraftJson({
    schemaVersion: 1,
    slug: SLUG,
    draftId: 'e'.repeat(64),
    hashes: {
      projectJson: draft.hashes.projectJson,
      scriptJson: draft.hashes.scriptJson,
    },
  });
  writeFileSync(approvalPath, replacement, 'utf8');
  const removal = removeDraftApproval(tempRoot, read.approval);
  assert.equal(removal.removed, false);
  assert.equal(existsSync(approvalPath), true);

  // Malformed record is rejected safely.
  writeFileSync(approvalPath, '{broken', 'utf8');
  const malformed = readDraftApproval(tempRoot, SLUG);
  assert.equal(malformed.valid, false);
  assert.equal(existsSync(approvalPath), true);

  // Symlink approval path is rejected when supported.
  const parent = path.dirname(approvalPath);
  const outside = path.join(tempRoot, 'outside-approval.json');
  writeFileSync(outside, replacement, 'utf8');
  let linkCreated = false;
  try {
    rmSync(approvalPath, {force: true});
    symlinkSync(outside, approvalPath, 'file');
    linkCreated = true;
  } catch {
    linkCreated = false;
  }
  if (linkCreated) {
    const linked = readDraftApproval(tempRoot, SLUG);
    assert.equal(linked.valid, false);
    if (!linked.valid) {
      assert.match(linked.errors.join('\n'), /symbolic link/i);
    }
    assert.equal(lstatSync(approvalPath).isSymbolicLink(), true);
  }
  assert.equal(existsSync(parent), true);
});

test('failed approval replacement restores previous bytes or preserves concurrent state', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);
  const approvalPath = path.join(
    tempRoot,
    getDraftApprovalRelativePath(SLUG),
  );
  const parent = path.dirname(approvalPath);
  mkdirSync(parent, {recursive: true});
  const oldRecord = serializeCanonicalDraftJson({
    schemaVersion: 1,
    slug: SLUG,
    draftId: 'b'.repeat(64),
    hashes: {
      projectJson: 'c'.repeat(64),
      scriptJson: 'd'.repeat(64),
    },
  });
  writeFileSync(approvalPath, oldRecord, 'utf8');

  const simulatedFailure = approveDraft(tempRoot, SLUG, draft.draftId, {
    afterRename: () => {
      throw new Error('simulated post-rename verification failure');
    },
  });
  assert.equal(simulatedFailure.valid, false);
  if (!simulatedFailure.valid) {
    assert.match(
      simulatedFailure.errors.join('\n'),
      /previous approval bytes were restored/i,
    );
  }
  assert.equal(readFileSync(approvalPath, 'utf8'), oldRecord);
  const restored = readDraftApproval(tempRoot, SLUG);
  assert.equal(restored.valid, true);
  if (restored.valid) {
    assert.equal(restored.approval.approval.draftId, 'b'.repeat(64));
  }
  assert.deepEqual(readdirSync(parent), [`${SLUG}.json`]);

  const concurrentRecord = serializeCanonicalDraftJson({
    schemaVersion: 1,
    slug: SLUG,
    draftId: 'f'.repeat(64),
    hashes: {
      projectJson: '1'.repeat(64),
      scriptJson: '2'.repeat(64),
    },
  });
  const concurrentFailure = approveDraft(tempRoot, SLUG, draft.draftId, {
    afterRename: () => {
      writeFileSync(approvalPath, concurrentRecord, 'utf8');
      throw new Error('simulated concurrent replacement');
    },
  });
  assert.equal(concurrentFailure.valid, false);
  assert.equal(readFileSync(approvalPath, 'utf8'), concurrentRecord);
  assert.deepEqual(readdirSync(parent), [`${SLUG}.json`]);
});

test('failed approval temp write preserves previous approval and cleans temp files', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);
  const approvalPath = path.join(
    tempRoot,
    getDraftApprovalRelativePath(SLUG),
  );
  const parent = path.dirname(approvalPath);
  mkdirSync(parent, {recursive: true});
  const oldRecord = serializeCanonicalDraftJson({
    schemaVersion: 1,
    slug: SLUG,
    draftId: '9'.repeat(64),
    hashes: {
      projectJson: draft.hashes.projectJson,
      scriptJson: draft.hashes.scriptJson,
    },
  });
  writeFileSync(approvalPath, oldRecord, 'utf8');

  const failed = approveDraft(tempRoot, SLUG, draft.draftId, {
    afterTempOpen: () => {
      throw new Error('simulated write failure after exclusive temp open');
    },
  });
  assert.equal(failed.valid, false);
  assert.equal(readFileSync(approvalPath, 'utf8'), oldRecord);
  assert.deepEqual(readdirSync(parent), [`${SLUG}.json`]);
  const verified = readDraftApproval(tempRoot, SLUG);
  assert.equal(verified.valid, true);
  if (verified.valid) {
    assert.equal(verified.approval.approval.draftId, '9'.repeat(64));
  }
});

test('simultaneous approval attempts do not corrupt approval state or leave temps', async (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);
  const preloadPath = path.join(tempRoot, 'approval-barrier-preload.mjs');
  writeFileSync(
    preloadPath,
    [
      "import fs from 'node:fs';",
      "import {syncBuiltinESMExports} from 'node:module';",
      'const originalOpenSync = fs.openSync;',
      'const sleeper = new Int32Array(new SharedArrayBuffer(4));',
      'fs.openSync = function patchedOpenSync(target, flags, ...rest) {',
      "  const normalized = String(target).replace(/\\\\/g, '/');",
      "  if (normalized.includes('/out/draft-approvals/.') && flags === 'wx') {",
      '    const ready = process.env.DRAFT_TEST_READY;',
      '    const release = process.env.DRAFT_TEST_RELEASE;',
      '    if (ready && release) {',
      "      fs.writeFileSync(ready, 'ready', 'utf8');",
      '      const deadline = Date.now() + 15000;',
      '      while (!fs.existsSync(release)) {',
      "        if (Date.now() > deadline) throw new Error('approval barrier timeout');",
      '        Atomics.wait(sleeper, 0, 0, 5);',
      '      }',
      '    }',
      '  }',
      '  return originalOpenSync.call(this, target, flags, ...rest);',
      '};',
      'syncBuiltinESMExports();',
      '',
    ].join('\n'),
    'utf8',
  );
  const preloadUrl = pathToFileURL(preloadPath).href;
  const moduleUrl = pathToFileURL(
    path.join(repoRoot, 'scripts', 'lib', 'ai', 'draft-approval.ts'),
  ).href;
  const childCode = [
    "const {approveDraft} = await import(process.env.DRAFT_TEST_MODULE);",
    "const result = approveDraft(process.env.DRAFT_TEST_ROOT, 'studio-intro', process.env.DRAFT_TEST_DRAFT_ID);",
    'process.stdout.write(JSON.stringify(result));',
    'process.exitCode = result.valid ? 0 : 2;',
  ].join(' ');
  const baseEnv: NodeJS.ProcessEnv = {};
  for (const key of [
    'PATH',
    'Path',
    'SystemRoot',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
  ]) {
    const value = process.env[key];
    if (value !== undefined) {
      baseEnv[key] = value;
    }
  }
  const runChild = (
    readyPath: string,
    releasePath: string,
  ): Promise<{status: number | null; stdout: string; stderr: string}> => {
    return new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          '--import',
          preloadUrl,
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          childCode,
        ],
        {
          cwd: repoRoot,
          env: {
            ...baseEnv,
            DRAFT_TEST_ROOT: tempRoot,
            DRAFT_TEST_DRAFT_ID: draft.draftId,
            DRAFT_TEST_MODULE: moduleUrl,
            DRAFT_TEST_READY: readyPath,
            DRAFT_TEST_RELEASE: releasePath,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', reject);
      child.on('close', (status) => resolve({status, stdout, stderr}));
    });
  };
  const waitForFile = async (filePath: string): Promise<void> => {
    const deadline = Date.now() + 15000;
    while (!existsSync(filePath)) {
      if (Date.now() > deadline) {
        throw new Error('Timed out waiting for approval child barrier.');
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const readyA = path.join(tempRoot, 'approval-ready-a');
  const readyB = path.join(tempRoot, 'approval-ready-b');
  const release = path.join(tempRoot, 'approval-release');
  const firstPromise = runChild(readyA, release);
  const secondPromise = runChild(readyB, release);
  await Promise.all([waitForFile(readyA), waitForFile(readyB)]);
  writeFileSync(release, 'release', 'utf8');
  const results = await Promise.all([firstPromise, secondPromise]);
  for (const result of results) {
    assert.equal(result.stderr, '');
    assert.ok(result.status === 0 || result.status === 2);
  }
  const parsed = results.map(
    (result) => JSON.parse(result.stdout) as {valid: boolean},
  );
  assert.equal(parsed.some((result) => result.valid), true);

  const approval = readDraftApproval(tempRoot, SLUG);
  assert.equal(approval.valid, true);
  if (approval.valid) {
    assert.equal(approval.approval.approval.draftId, draft.draftId);
    assert.equal(
      approval.approval.approval.hashes.projectJson,
      draft.hashes.projectJson,
    );
  }
  const parent = path.join(tempRoot, 'out', 'draft-approvals');
  assert.deepEqual(readdirSync(parent), [`${SLUG}.json`]);
});

test('approval errors and CLI output sanitize filesystem paths and temp tokens', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);
  const sentinelToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const approvalPath = path.join(
    tempRoot,
    getDraftApprovalRelativePath(SLUG),
  );
  const approvalDirectory = path.dirname(approvalPath);
  const sentinelTempPath = path.join(
    approvalDirectory,
    `.${SLUG}.${sentinelToken}.tmp`,
  );

  const failed = approveDraft(tempRoot, SLUG, draft.draftId, {
    afterTempOpen: () => {
      const error = new Error(
        `EACCES: permission denied, open '${sentinelTempPath}'`,
      ) as NodeJS.ErrnoException;
      error.code = 'EACCES';
      throw error;
    },
  });
  assert.equal(failed.valid, false);
  if (!failed.valid) {
    const output = failed.errors.join('\n');
    assert.match(
      output,
      /Could not write draft approval safely \(EACCES\)/,
    );
    assert.equal(output.includes(tempRoot), false);
    assert.equal(output.includes(sentinelToken), false);
    assert.equal(output.includes('.tmp'), false);
  }
  assert.equal(existsSync(approvalPath), false);
  assert.deepEqual(readdirSync(approvalDirectory), []);

  const sentinelRoot = path.join(
    tempRoot,
    `sentinel-approval-root-${sentinelToken}`,
  );
  mkdirSync(sentinelRoot);
  const sentinelDraftId = 'a'.repeat(64);
  const readResult = readDraftApproval(sentinelRoot, SLUG);
  assert.equal(readResult.valid, false);
  if (!readResult.valid) {
    const output = readResult.errors.join('\n');
    assert.match(output, /ENOENT/i);
    assert.equal(output.includes(tempRoot), false);
    assert.equal(output.includes(sentinelRoot), false);
    assert.equal(output.includes(sentinelToken), false);
  }
  const approvalResult = approveDraft(sentinelRoot, SLUG, sentinelDraftId);
  assert.equal(approvalResult.valid, false);
  if (!approvalResult.valid) {
    const output = approvalResult.errors.join('\n');
    assert.match(output, /ENOENT/i);
    assert.equal(output.includes(tempRoot), false);
    assert.equal(output.includes(sentinelRoot), false);
    assert.equal(output.includes(sentinelToken), false);
  }

  const cliOut: string[] = [];
  const cliErr: string[] = [];
  const cliExit = runApproveDraftCli(
    [SLUG, '--draft-id', sentinelDraftId],
    {
      rootDir: sentinelRoot,
      print: (message) => cliOut.push(message),
      printError: (message) => cliErr.push(message),
    },
  );
  assert.equal(cliExit, 1);
  assert.deepEqual(cliOut, []);
  const cliOutput = cliErr.join('\n');
  assert.match(cliOutput, /ENOENT/i);
  assert.equal(cliOutput.includes(tempRoot), false);
  assert.equal(cliOutput.includes(sentinelRoot), false);
  assert.equal(cliOutput.includes(sentinelToken), false);
});

test('approval errors sanitize pathless raw OS messages and preserve safe codes', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);
  const approvalPath = path.join(
    tempRoot,
    getDraftApprovalRelativePath(SLUG),
  );
  const approvalDirectory = path.dirname(approvalPath);
  const cases = [
    {
      code: 'EIO',
      sentinel: 'PATHLESS_EIO_SENTINEL_A1B2C3D4',
      raw: 'EIO: i/o error, read PATHLESS_EIO_SENTINEL_A1B2C3D4',
    },
    {
      code: 'EBADF',
      sentinel: 'PATHLESS_EBADF_SENTINEL_E5F6A7B8',
      raw: 'EBADF: bad file descriptor, fstat PATHLESS_EBADF_SENTINEL_E5F6A7B8',
    },
  ];
  for (const item of cases) {
    const failed = approveDraft(tempRoot, SLUG, draft.draftId, {
      afterTempOpen: () => {
        throw new Error(item.raw);
      },
    });
    assert.equal(failed.valid, false);
    if (!failed.valid) {
      const output = failed.errors.join('\n');
      assert.match(
        output,
        new RegExp(`Could not write draft approval safely \\(${item.code}\\)`),
      );
      assert.equal(output.includes(item.raw), false);
      assert.equal(output.includes(item.sentinel), false);
      assert.equal(output.includes('i/o error'), false);
      assert.equal(output.includes('bad file descriptor'), false);
    }
  }
  assert.equal(existsSync(approvalPath), false);
  assert.deepEqual(readdirSync(approvalDirectory), []);
});

test('approve-draft CLI sanitizes pathless nested OS error messages', async (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);
  const sentinel = 'PATHLESS_EIO_CLI_SENTINEL_C9D0E1F2';
  const preloadPath = path.join(tempRoot, 'pathless-os-preload.mjs');
  writeFileSync(
    preloadPath,
    [
      "import fs from 'node:fs';",
      "import {syncBuiltinESMExports} from 'node:module';",
      'const originalOpenSync = fs.openSync;',
      'const originalReadFileSync = fs.readFileSync;',
      'let draftFd = null;',
      'fs.openSync = function patchedOpenSync(target, flags, ...rest) {',
      '  const fd = originalOpenSync.call(this, target, flags, ...rest);',
      "  const normalized = String(target).replace(/\\\\/g, '/');",
      "  if (normalized.endsWith('/out/drafts/studio-intro/draft.json')) {",
      '    draftFd = fd;',
      '  }',
      '  return fd;',
      '};',
      'fs.readFileSync = function patchedReadFileSync(source, ...rest) {',
      "  if (typeof source === 'number' && source === draftFd) {",
      '    draftFd = null;',
      `    throw new Error('EIO: i/o error, read ${sentinel}');`,
      '  }',
      '  return originalReadFileSync.call(this, source, ...rest);',
      '};',
      'syncBuiltinESMExports();',
      '',
    ].join('\n'),
    'utf8',
  );
  const preloadUrl = pathToFileURL(preloadPath).href;
  const moduleUrl = pathToFileURL(
    path.join(repoRoot, 'scripts', 'approve-draft.ts'),
  ).href;
  const childCode = [
    "const {runApproveDraftCli} = await import(process.env.DRAFT_TEST_MODULE);",
    'const out = [];',
    'const err = [];',
    "const exit = runApproveDraftCli(['studio-intro', '--draft-id', process.env.DRAFT_TEST_DRAFT_ID], {",
    '  rootDir: process.env.DRAFT_TEST_ROOT,',
    '  print: (message) => out.push(message),',
    '  printError: (message) => err.push(message),',
    '});',
    'process.stdout.write(JSON.stringify({exit, out, err}));',
    'process.exitCode = exit === 1 ? 0 : 2;',
  ].join(' ');
  const baseEnv: NodeJS.ProcessEnv = {};
  for (const key of [
    'PATH',
    'Path',
    'SystemRoot',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
  ]) {
    const value = process.env[key];
    if (value !== undefined) {
      baseEnv[key] = value;
    }
  }
  const result = await new Promise<{
    status: number | null;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        preloadUrl,
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        childCode,
      ],
      {
        cwd: repoRoot,
        env: {
          ...baseEnv,
          DRAFT_TEST_ROOT: tempRoot,
          DRAFT_TEST_DRAFT_ID: draft.draftId,
          DRAFT_TEST_MODULE: moduleUrl,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({status, stdout, stderr}));
  });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  const parsed = JSON.parse(result.stdout) as {
    exit: number;
    out: string[];
    err: string[];
  };
  assert.equal(parsed.exit, 1);
  assert.deepEqual(parsed.out, []);
  const output = parsed.err.join('\n');
  assert.match(output, /\(EIO\)/);
  assert.equal(output.includes('i/o error'), false);
  assert.equal(output.includes(sentinel), false);
  assert.equal(
    existsSync(path.join(tempRoot, getDraftApprovalRelativePath(SLUG))),
    false,
  );
});

test('failed approval creation after rename removes only the new approval', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);
  const approvalPath = path.join(
    tempRoot,
    getDraftApprovalRelativePath(SLUG),
  );
  const failed = approveDraft(tempRoot, SLUG, draft.draftId, {
    afterRename: () => {
      throw new Error('simulated post-rename failure');
    },
  });
  assert.equal(failed.valid, false);
  if (!failed.valid) {
    assert.match(
      failed.errors.join('\n'),
      /newly created approval removed/i,
    );
  }
  assert.equal(existsSync(approvalPath), false);
  const parent = path.dirname(approvalPath);
  assert.equal(existsSync(parent), true);
  assert.deepEqual(readdirSync(parent), []);
});

test('approve-draft CLI emits summary and rejects wrong confirmation safely', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = saveSampleDraft(tempRoot);

  const badOut: string[] = [];
  const badErr: string[] = [];
  const badExit = runApproveDraftCli(
    [SLUG, '--draft-id', '0'.repeat(64)],
    {
      rootDir: tempRoot,
      print: (message) => badOut.push(message),
      printError: (message) => badErr.push(message),
    },
  );
  assert.equal(badExit, 1);
  assert.deepEqual(badOut, []);
  assert.match(badErr.join('\n'), /Draft approval failed/);
  assert.equal(badErr.join('\n').includes('0'.repeat(64)), false);

  const malformedOut: string[] = [];
  const malformedErr: string[] = [];
  const malformedExit = runApproveDraftCli(
    [SLUG, '--draft-id', 'not-a-hash'],
    {
      rootDir: tempRoot,
      print: (message) => malformedOut.push(message),
      printError: (message) => malformedErr.push(message),
    },
  );
  assert.equal(malformedExit, 1);
  assert.deepEqual(malformedOut, []);
  assert.match(malformedErr.join('\n'), /Invalid draft ID/);

  const out: string[] = [];
  const err: string[] = [];
  const exit = runApproveDraftCli(
    [SLUG, '--draft-id', draft.draftId],
    {
      rootDir: tempRoot,
      print: (message) => out.push(message),
      printError: (message) => err.push(message),
    },
  );
  assert.equal(exit, 0);
  assert.deepEqual(err, []);
  const output = out.join('\n');
  assert.match(output, /Draft approval recorded for "studio-intro"/);
  assert.match(output, new RegExp(draft.draftId));
  assert.match(output, /4 scenes, 720 frames, 24\.0s/);
  assert.match(output, new RegExp(draft.hashes.projectJson));
  assert.equal(output.includes('"projectSlug"'), false);
});
