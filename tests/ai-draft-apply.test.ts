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
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {
  DRAFT_APPLY_LOCK_RELATIVE_PATH,
  DRAFT_APPLY_ROOT_RELATIVE_PATH,
  applyDraft,
  checkApplyDraft,
} from '../scripts/lib/ai/draft-apply';
import {
  approveDraft,
  getDraftApprovalRelativePath,
  readDraftApproval,
} from '../scripts/lib/ai/draft-approval';
import {
  buildProjectDraft,
  serializeCanonicalDraftJson,
  type ProjectDraft,
  type ValidatedScriptGeneration,
} from '../scripts/lib/ai/project-draft';
import {saveDraft} from '../scripts/lib/ai/draft-storage';
import {buildSceneCatalogContext} from '../scripts/lib/ai/scene-catalog-context';
import {validateGeneratedScript} from '../scripts/lib/ai/validate-script-output';
import {validateProjectDirectory} from '../scripts/lib/validate-project';
import {discoverProjects} from '../scripts/lib/project-discovery';
import {
  GENERATED_PROJECTS_RELATIVE_PATH,
  generateProjectsRegistrySource,
} from '../scripts/lib/project-registry-generator';
import {
  GeneratedRegistryWriteError,
  readGeneratedRegistrySnapshot,
  syncProjectsRegistry,
  writeGeneratedRegistryAtomically,
} from '../scripts/sync-projects';
import {
  APPLY_EXIT_RECOVERY_REQUIRED,
  runApplyDraftCli,
} from '../scripts/apply-draft';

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
    path.join(os.tmpdir(), 'ai-video-studio-apply-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  return tempRoot;
};

const writeJson = (filePath: string, value: unknown): void => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

const writeExistingProject = (
  rootDir: string,
  slug: string,
  compositionId: string,
): void => {
  const title = `Existing ${slug}`;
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

const createApplyRoot = async (
  t: {after: (callback: () => void) => void},
  existingCompositionId = 'ExistingProject',
): Promise<string> => {
  const tempRoot = createTempRoot(t);
  writeExistingProject(tempRoot, 'existing-project', existingCompositionId);
  const sync = await syncProjectsRegistry({rootDir: tempRoot, quiet: true});
  assert.equal(sync.exitCode, 0);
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

const saveDraftFor = (
  tempRoot: string,
  slug = SLUG,
  title = 'Reusable Scenes, Repeatable Videos',
): ProjectDraft => {
  const context = buildSceneCatalogContext(tempRoot);
  const draft = buildProjectDraft({
    metadata: {slug},
    generation: createGeneration(tempRoot, slug, title),
    context,
  });
  const saved = saveDraft(tempRoot, draft);
  assert.equal(saved.valid, true);
  return draft;
};

const approveDraftFor = (
  tempRoot: string,
  draft: ProjectDraft,
): void => {
  const approved = approveDraft(tempRoot, draft.metadata.slug, draft.draftId);
  assert.equal(approved.valid, true);
};

const targetDir = (rootDir: string, slug = SLUG): string =>
  path.join(rootDir, 'projects', slug);

const approvalPath = (rootDir: string, slug = SLUG): string =>
  path.join(rootDir, getDraftApprovalRelativePath(slug));

const registryPath = (rootDir: string): string =>
  path.join(rootDir, GENERATED_PROJECTS_RELATIVE_PATH);

const lockPathForRoot = (rootDir: string): string =>
  path.join(rootDir, DRAFT_APPLY_LOCK_RELATIVE_PATH);

const entries = (directory: string): string[] =>
  readdirSync(directory).sort();

const allFilesUnder = (directory: string): string[] => {
  if (!existsSync(directory)) {
    return [];
  }
  const files: string[] = [];
  const walk = (current: string): void => {
    for (const name of entries(current)) {
      const full = path.join(current, name);
      if (lstatSync(full).isDirectory()) {
        walk(full);
      } else {
        files.push(full);
      }
    }
  };
  walk(directory);
  return files;
};

const tryCreateDirectoryLink = (target: string, linkPath: string): boolean => {
  try {
    symlinkSync(
      target,
      linkPath,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return (
      code !== undefined &&
      ['EPERM', 'EACCES', 'ENOTSUP', 'UNKNOWN', 'EINVAL'].includes(code)
    );
  }
};

test('applies an approved draft, commits registry, and leaves existing projects untouched', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const existingBefore = allFilesUnder(
    path.join(tempRoot, 'projects', 'existing-project'),
  ).map((file) => [file, readFileSync(file, 'utf8')]);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);

  const check = await checkApplyDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(check.valid, true);
  if (check.valid) {
    assert.equal(check.ready, true);
  }
  const checkOut: string[] = [];
  const checkErr: string[] = [];
  const checkExit = await runApplyDraftCli(
    [SLUG, '--draft-id', draft.draftId, '--check'],
    {
      rootDir: tempRoot,
      print: (message) => checkOut.push(message),
      printError: (message) => checkErr.push(message),
    },
  );
  assert.equal(checkExit, 0);
  assert.deepEqual(checkErr, []);
  assert.match(checkOut.join('\n'), /Apply check passed/);

  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
  });
  assert.equal(result.valid, true);
  if (result.valid) {
    assert.equal(result.applied, true);
    assert.equal(result.approvalConsumed, true);
    assert.equal(result.targetRelativePath, `projects/${SLUG}`);
  }

  const target = targetDir(tempRoot);
  assert.deepEqual(entries(target), ['project.json', 'script.json']);
  assert.equal(
    readFileSync(path.join(target, 'project.json'), 'utf8'),
    draft.files.projectJson,
  );
  assert.equal(
    readFileSync(path.join(target, 'script.json'), 'utf8'),
    draft.files.scriptJson,
  );
  const validation = validateProjectDirectory({
    rootDir: tempRoot,
    projectDir: target,
    folderSlug: SLUG,
    localSceneComponentIds: [],
  });
  assert.equal(validation.valid, true);
  if (validation.valid) {
    assert.equal(validation.planKind, 'script');
  }

  const registry = readFileSync(registryPath(tempRoot), 'utf8');
  const discovery = await discoverProjects(tempRoot);
  assert.equal(discovery.invalid.length, 0);
  assert.equal(
    registry,
    generateProjectsRegistrySource(discovery),
  );
  assert.match(registry, /'existing-project'/);
  assert.match(registry, /'studio-intro'/);

  for (const [file, content] of existingBefore) {
    assert.equal(readFileSync(file as string, 'utf8'), content);
  }
  assert.deepEqual(entries(path.join(tempRoot, 'out', 'drafts', SLUG)), [
    'draft.json',
    'project.json',
    'script.json',
  ]);
  assert.equal(existsSync(approvalPath(tempRoot)), false);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_LOCK_RELATIVE_PATH)), false);
  assert.equal(
    existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.json`)),
    false,
  );
  assert.equal(
    existsSync(
      path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.registry.bak`),
    ),
    false,
  );
  if (existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH))) {
    assert.deepEqual(entries(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH)), []);
  }
  if (existsSync(path.join(tempRoot, 'projects'))) {
    assert.equal(
      entries(path.join(tempRoot, 'projects')).some((entry) =>
        entry.startsWith('.apply-'),
      ),
      false,
    );
  }
});

test('apply preflight rejects missing approval, mismatched draft ID, and modified drafts without mutation', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  const registryBefore = readFileSync(registryPath(tempRoot), 'utf8');

  const missingApproval = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
  });
  assert.equal(missingApproval.valid, false);
  if (!missingApproval.valid) {
    assert.match(missingApproval.errors.join('\n'), /approval/i);
  }
  assert.equal(existsSync(targetDir(tempRoot)), false);

  approveDraftFor(tempRoot, draft);
  const wrongId = await applyDraft(tempRoot, SLUG, {
    draftId: '0'.repeat(64),
  });
  assert.equal(wrongId.valid, false);
  assert.equal(existsSync(targetDir(tempRoot)), false);
  assert.equal(existsSync(approvalPath(tempRoot)), true);

  const projectPath = path.join(
    tempRoot,
    'out',
    'drafts',
    SLUG,
    'project.json',
  );
  const project = JSON.parse(
    readFileSync(projectPath, 'utf8'),
  ) as Record<string, unknown>;
  project.title = 'Modified After Approval';
  writeFileSync(projectPath, serializeCanonicalDraftJson(project), 'utf8');
  const modified = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
  });
  assert.equal(modified.valid, false);
  assert.equal(existsSync(targetDir(tempRoot)), false);
  assert.equal(readFileSync(registryPath(tempRoot), 'utf8'), registryBefore);
  assert.equal(existsSync(approvalPath(tempRoot)), true);
});

test('apply rejects existing targets, collisions, stale/missing registries, and invalid projects without overwriting', async (t) => {
  const targetRoot = await createApplyRoot(t);
  const draft = saveDraftFor(targetRoot);
  approveDraftFor(targetRoot, draft);
  const existingTarget = targetDir(targetRoot);
  mkdirSync(existingTarget, {recursive: true});
  writeFileSync(path.join(existingTarget, 'keep.txt'), 'keep', 'utf8');
  const targetResult = await applyDraft(targetRoot, SLUG, {
    draftId: draft.draftId,
  });
  assert.equal(targetResult.valid, false);
  assert.equal(readFileSync(path.join(existingTarget, 'keep.txt'), 'utf8'), 'keep');
  assert.equal(existsSync(path.join(existingTarget, 'project.json')), false);

  const fileTargetRoot = await createApplyRoot(t);
  const fileDraft = saveDraftFor(fileTargetRoot);
  approveDraftFor(fileTargetRoot, fileDraft);
  mkdirSync(path.dirname(targetDir(fileTargetRoot)), {recursive: true});
  writeFileSync(targetDir(fileTargetRoot), 'existing-file-target', 'utf8');
  const fileTargetResult = await applyDraft(fileTargetRoot, SLUG, {
    draftId: fileDraft.draftId,
  });
  assert.equal(fileTargetResult.valid, false);
  assert.equal(
    readFileSync(targetDir(fileTargetRoot), 'utf8'),
    'existing-file-target',
  );

  const brokenLinkRoot = await createApplyRoot(t);
  const brokenLinkDraft = saveDraftFor(brokenLinkRoot);
  approveDraftFor(brokenLinkRoot, brokenLinkDraft);
  const missingTarget = path.join(brokenLinkRoot, 'missing-target');
  let brokenLinkCreated = false;
  for (const type of ['file', 'junction'] as const) {
    try {
      symlinkSync(missingTarget, targetDir(brokenLinkRoot), type);
      brokenLinkCreated = true;
      break;
    } catch {
      brokenLinkCreated = false;
    }
  }
  if (brokenLinkCreated) {
    const brokenResult = await applyDraft(brokenLinkRoot, SLUG, {
      draftId: brokenLinkDraft.draftId,
    });
    assert.equal(brokenResult.valid, false);
    assert.equal(lstatSync(targetDir(brokenLinkRoot)).isSymbolicLink(), true);
  } else {
    t.diagnostic('broken symlink creation unavailable for target test');
  }

  const linkRoot = await createApplyRoot(t);
  const linkDraft = saveDraftFor(linkRoot);
  approveDraftFor(linkRoot, linkDraft);
  const outside = path.join(linkRoot, 'outside-target-dir');
  mkdirSync(outside, {recursive: true});
  writeFileSync(path.join(outside, 'sentinel.txt'), 'outside', 'utf8');
  if (tryCreateDirectoryLink(outside, targetDir(linkRoot))) {
    const linkResult = await applyDraft(linkRoot, SLUG, {
      draftId: linkDraft.draftId,
    });
    assert.equal(linkResult.valid, false);
    assert.equal(lstatSync(targetDir(linkRoot)).isSymbolicLink(), true);
    assert.equal(readFileSync(path.join(outside, 'sentinel.txt'), 'utf8'), 'outside');
  }

  const collisionRoot = await createApplyRoot(t, 'StudioIntro');
  const collisionDraft = saveDraftFor(collisionRoot);
  approveDraftFor(collisionRoot, collisionDraft);
  const collisionResult = await applyDraft(collisionRoot, SLUG, {
    draftId: collisionDraft.draftId,
  });
  assert.equal(collisionResult.valid, false);
  if (!collisionResult.valid) {
    assert.match(collisionResult.errors.join('\n'), /Composition ID collision/i);
  }
  assert.equal(existsSync(targetDir(collisionRoot)), false);

  const staleRoot = await createApplyRoot(t);
  const staleDraft = saveDraftFor(staleRoot);
  approveDraftFor(staleRoot, staleDraft);
  const staleContent = `${readFileSync(registryPath(staleRoot), 'utf8')}\n// stale\n`;
  writeFileSync(registryPath(staleRoot), staleContent, 'utf8');
  const staleResult = await applyDraft(staleRoot, SLUG, {
    draftId: staleDraft.draftId,
  });
  assert.equal(staleResult.valid, false);
  if (!staleResult.valid) {
    assert.match(staleResult.errors.join('\n'), /out of date|sync/i);
  }
  assert.equal(readFileSync(registryPath(staleRoot), 'utf8'), staleContent);
  assert.equal(existsSync(targetDir(staleRoot)), false);

  const missingRegistryRoot = await createApplyRoot(t);
  const missingDraft = saveDraftFor(missingRegistryRoot);
  approveDraftFor(missingRegistryRoot, missingDraft);
  unlinkSync(registryPath(missingRegistryRoot));
  const missingResult = await applyDraft(missingRegistryRoot, SLUG, {
    draftId: missingDraft.draftId,
  });
  assert.equal(missingResult.valid, false);
  assert.equal(existsSync(registryPath(missingRegistryRoot)), false);
  assert.equal(existsSync(targetDir(missingRegistryRoot)), false);

  const invalidRoot = await createApplyRoot(t);
  const invalidDraft = saveDraftFor(invalidRoot);
  approveDraftFor(invalidRoot, invalidDraft);
  writeJson(path.join(invalidRoot, 'projects', 'bad-project', 'project.json'), {
    slug: 'bad-project',
  });
  const invalidResult = await applyDraft(invalidRoot, SLUG, {
    draftId: invalidDraft.draftId,
  });
  assert.equal(invalidResult.valid, false);
  if (!invalidResult.valid) {
    assert.match(invalidResult.errors.join('\n'), /invalid entries/i);
  }
  assert.equal(existsSync(targetDir(invalidRoot)), false);
});

test('apply --check reports stale locks, journals, staging, and partial targets without cleanup', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);

  const lockPath = path.join(tempRoot, DRAFT_APPLY_LOCK_RELATIVE_PATH);
  writeFileSync(lockPath, 'stale-lock-sentinel', 'utf8');
  const lockCheck = await checkApplyDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(lockCheck.valid, false);
  if (!lockCheck.valid) {
    assert.match(lockCheck.errors.join('\n'), /Apply lock exists/i);
  }
  assert.equal(readFileSync(lockPath, 'utf8'), 'stale-lock-sentinel');
  unlinkSync(lockPath);

  const stateDir = path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH);
  mkdirSync(stateDir, {recursive: true});
  const journalPath = path.join(stateDir, `${SLUG}.json`);
  writeFileSync(journalPath, 'stale-journal-sentinel', 'utf8');
  const journalCheck = await checkApplyDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(journalCheck.valid, false);
  if (!journalCheck.valid) {
    assert.match(journalCheck.errors.join('\n'), /transaction state/i);
  }
  assert.equal(readFileSync(journalPath, 'utf8'), 'stale-journal-sentinel');
  unlinkSync(journalPath);

  const staging = path.join(tempRoot, 'projects', '.apply-stale-token');
  mkdirSync(staging, {recursive: true});
  writeFileSync(path.join(staging, 'project.json'), 'stale', 'utf8');
  const stagingCheck = await checkApplyDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(stagingCheck.valid, false);
  if (!stagingCheck.valid) {
    assert.match(stagingCheck.errors.join('\n'), /staging directory/i);
  }
  assert.equal(existsSync(path.join(staging, 'project.json')), true);
  rmSync(staging, {recursive: true, force: true});

  const partialTarget = targetDir(tempRoot);
  mkdirSync(partialTarget, {recursive: true});
  writeFileSync(path.join(partialTarget, 'project.json'), 'partial', 'utf8');
  const partialCheck = await checkApplyDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(partialCheck.valid, false);
  if (!partialCheck.valid) {
    assert.match(partialCheck.errors.join('\n'), /Target project path already exists/i);
  }
  assert.equal(readFileSync(path.join(partialTarget, 'project.json'), 'utf8'), 'partial');
});

test('failed registry commit rolls back completely and preserves approval', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const registryBefore = readFileSync(registryPath(tempRoot), 'utf8');

  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      beforeRegistryCommit: () => {
        throw new Error('injected registry failure');
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, false);
    assert.equal(result.recoveryRequired, false);
    assert.match(result.errors.join('\n'), /injected registry failure|rolled back completely/i);
  }
  assert.equal(existsSync(targetDir(tempRoot)), false);
  assert.equal(readFileSync(registryPath(tempRoot), 'utf8'), registryBefore);
  const approval = readDraftApproval(tempRoot, SLUG);
  assert.equal(approval.valid, true);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_LOCK_RELATIVE_PATH)), false);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.json`)), false);
  const check = await checkApplyDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(check.valid, true);
});

test('concurrent registry modification fails closed and retains evidence', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const concurrentlyModified = `${readFileSync(registryPath(tempRoot), 'utf8')}\n// concurrent\n`;

  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      beforeRegistryCommit: () => {
        writeFileSync(registryPath(tempRoot), concurrentlyModified, 'utf8');
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, false);
    assert.equal(result.recoveryRequired, true);
    assert.match(result.errors.join('\n'), /concurrently|uncertain|manual recovery/i);
  }
  assert.equal(readFileSync(registryPath(tempRoot), 'utf8'), concurrentlyModified);
  assert.equal(existsSync(targetDir(tempRoot)), true);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_LOCK_RELATIVE_PATH)), true);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.json`)), true);
  assert.equal(existsSync(approvalPath(tempRoot)), true);
  const check = await checkApplyDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(check.valid, false);
});

test('committed apply reports cleanup failure honestly and preserves unknown files', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const foreignPath = path.join(targetDir(tempRoot), 'foreign.txt');

  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      afterRegistryCommit: () => {
        writeFileSync(foreignPath, 'foreign-content', 'utf8');
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, true);
    assert.equal(result.recoveryRequired, true);
    assert.match(result.errors.join('\n'), /cleanup|unexpectedly|manual recovery/i);
  }
  assert.equal(readFileSync(foreignPath, 'utf8'), 'foreign-content');
  assert.equal(existsSync(path.join(targetDir(tempRoot), 'project.json')), true);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_LOCK_RELATIVE_PATH)), true);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.json`)), true);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.registry.bak`)), true);
});

test('registry writer snapshots and compare-and-swap preserve concurrent content', async (t) => {
  const tempRoot = createTempRoot(t);
  writeExistingProject(tempRoot, 'existing-project', 'ExistingProject');
  const sync = await syncProjectsRegistry({rootDir: tempRoot, quiet: true});
  assert.equal(sync.exitCode, 0);
  const filePath = registryPath(tempRoot);
  const snapshot = readGeneratedRegistrySnapshot(filePath);
  assert.equal(snapshot.exists, true);
  assert.equal(snapshot.content, readFileSync(filePath, 'utf8'));

  const same = writeGeneratedRegistryAtomically({
    filePath,
    expectedCurrent: snapshot,
    content: snapshot.content as string,
  });
  assert.equal(same.wrote, false);

  const concurrent = `${snapshot.content as string}// concurrent\n`;
  writeFileSync(filePath, concurrent, 'utf8');
  assert.throws(
    () =>
      writeGeneratedRegistryAtomically({
        filePath,
        expectedCurrent: snapshot,
        content: `${snapshot.content as string}// next\n`,
      }),
    /changed concurrently/i,
  );
  assert.equal(readFileSync(filePath, 'utf8'), concurrent);
  assert.equal(
    entries(path.dirname(filePath)).some((name) => name.endsWith('.tmp')),
    false,
  );

  const currentSnapshot = readGeneratedRegistrySnapshot(filePath);
  const next = `${concurrent}// next\n`;
  const written = writeGeneratedRegistryAtomically({
    filePath,
    expectedCurrent: currentSnapshot,
    content: next,
  });
  assert.equal(written.wrote, true);
  assert.equal(readFileSync(filePath, 'utf8'), next);
  assert.equal(written.snapshot.hash, readGeneratedRegistrySnapshot(filePath).hash);
});

test('apply rejects generated registry identifier collisions', async (t) => {
  const tempRoot = createTempRoot(t);
  writeExistingProject(tempRoot, 'a1', 'A1Project');
  const sync = await syncProjectsRegistry({rootDir: tempRoot, quiet: true});
  assert.equal(sync.exitCode, 0);
  const draft = saveDraftFor(
    tempRoot,
    'a-1',
    'Identifier Collision Draft',
  );
  approveDraftFor(tempRoot, draft);
  const result = await applyDraft(tempRoot, 'a-1', {
    draftId: draft.draftId,
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.match(result.errors.join('\n'), /collision|registry/i);
  }
  assert.equal(existsSync(targetDir(tempRoot, 'a-1')), false);
  assert.equal(existsSync(approvalPath(tempRoot, 'a-1')), true);
});

test('failed rollback with unknown target entries retains evidence', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const foreignPath = path.join(targetDir(tempRoot), 'foreign-during-apply.txt');
  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      beforeRegistryCommit: () => {
        writeFileSync(foreignPath, 'foreign-during-apply', 'utf8');
        throw new Error('injected failure after foreign target file');
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, false);
    assert.equal(result.recoveryRequired, true);
    assert.match(result.errors.join('\n'), /unexpected|manual recovery|identity/i);
  }
  assert.equal(readFileSync(foreignPath, 'utf8'), 'foreign-during-apply');
  assert.equal(existsSync(path.join(targetDir(tempRoot), 'project.json')), true);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_LOCK_RELATIVE_PATH)), true);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.json`)), true);
  assert.equal(existsSync(approvalPath(tempRoot)), true);
});

test('in-place or replaced lock/journal content fails closed and is preserved', async (t) => {
  const lockRoot = await createApplyRoot(t);
  const lockDraft = saveDraftFor(lockRoot);
  approveDraftFor(lockRoot, lockDraft);
  const lockPath = path.join(lockRoot, DRAFT_APPLY_LOCK_RELATIVE_PATH);
  const lockResult = await applyDraft(lockRoot, SLUG, {
    draftId: lockDraft.draftId,
    testHooks: {
      afterRegistryCommit: () => {
        writeFileSync(lockPath, 'mutated-lock-content', 'utf8');
      },
    },
  });
  assert.equal(lockResult.valid, false);
  if (!lockResult.valid) {
    assert.equal(lockResult.applied, true);
    assert.equal(lockResult.recoveryRequired, true);
    assert.match(lockResult.errors.join('\n'), /lock|manual recovery/i);
  }
  assert.equal(readFileSync(lockPath, 'utf8'), 'mutated-lock-content');
  assert.equal(existsSync(targetDir(lockRoot)), true);

  const journalRoot = await createApplyRoot(t);
  const journalDraft = saveDraftFor(journalRoot);
  approveDraftFor(journalRoot, journalDraft);
  const journalPath = path.join(
    journalRoot,
    DRAFT_APPLY_ROOT_RELATIVE_PATH,
    `${SLUG}.json`,
  );
  const journalResult = await applyDraft(journalRoot, SLUG, {
    draftId: journalDraft.draftId,
    testHooks: {
      afterRegistryCommit: () => {
        writeFileSync(journalPath, 'mutated-journal-content', 'utf8');
      },
    },
  });
  assert.equal(journalResult.valid, false);
  if (!journalResult.valid) {
    assert.equal(journalResult.applied, true);
    assert.equal(journalResult.recoveryRequired, true);
    assert.match(journalResult.errors.join('\n'), /journal|manual recovery/i);
  }
  assert.equal(readFileSync(journalPath, 'utf8'), 'mutated-journal-content');
  assert.equal(existsSync(lockPathForRoot(journalRoot)), true);
  assert.equal(existsSync(approvalPath(journalRoot)), true);

  const replaceRoot = await createApplyRoot(t);
  const replaceDraft = saveDraftFor(replaceRoot);
  approveDraftFor(replaceRoot, replaceDraft);
  const replaceLockPath = lockPathForRoot(replaceRoot);
  const replaceResult = await applyDraft(replaceRoot, SLUG, {
    draftId: replaceDraft.draftId,
    testHooks: {
      afterRegistryCommit: () => {
        unlinkSync(replaceLockPath);
        writeFileSync(replaceLockPath, 'replacement-lock', 'utf8');
      },
    },
  });
  assert.equal(replaceResult.valid, false);
  if (!replaceResult.valid) {
    assert.equal(replaceResult.applied, true);
    assert.equal(replaceResult.recoveryRequired, true);
  }
  assert.equal(readFileSync(replaceLockPath, 'utf8'), 'replacement-lock');
});

test('target replacement before registry commit aborts registry publication', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const registryBefore = readFileSync(registryPath(tempRoot), 'utf8');

  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      beforeRegistryCommit: () => {
        writeFileSync(
          path.join(targetDir(tempRoot), 'project.json'),
          'replaced-target-project',
          'utf8',
        );
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, false);
    assert.equal(result.recoveryRequired, true);
    assert.match(result.errors.join('\n'), /content changed|manual recovery/i);
  }
  assert.equal(readFileSync(registryPath(tempRoot), 'utf8'), registryBefore);
  assert.equal(
    readFileSync(path.join(targetDir(tempRoot), 'project.json'), 'utf8'),
    'replaced-target-project',
  );
  assert.equal(existsSync(approvalPath(tempRoot)), true);
  assert.equal(existsSync(lockPathForRoot(tempRoot)), true);
});

test('registry post-rename verification failure restores previous registry and rolls back', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const registryBefore = readFileSync(registryPath(tempRoot), 'utf8');

  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      afterRegistryRename: () => {
        throw new Error('injected post-rename verification failure');
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, false);
    assert.equal(result.recoveryRequired, false);
    assert.match(
      result.errors.join('\n'),
      /previous registry content was restored|rolled back completely/i,
    );
  }
  assert.equal(readFileSync(registryPath(tempRoot), 'utf8'), registryBefore);
  assert.equal(existsSync(targetDir(tempRoot)), false);
  assert.equal(existsSync(approvalPath(tempRoot)), true);
  assert.equal(existsSync(lockPathForRoot(tempRoot)), false);
  assert.equal(
    existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.json`)),
    false,
  );
  const check = await checkApplyDraft(tempRoot, SLUG, draft.draftId);
  assert.equal(check.valid, true);

  const snapshot = readGeneratedRegistrySnapshot(registryPath(tempRoot));
  const nextContent = `${registryBefore}// next registry content\n`;
  let caught: unknown;
  try {
    writeGeneratedRegistryAtomically({
      filePath: registryPath(tempRoot),
      expectedCurrent: snapshot,
      content: nextContent,
      testHooks: {
        afterRename: () => {
          throw new Error('injected direct post-rename failure');
        },
      },
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof GeneratedRegistryWriteError);
  assert.equal(caught.restoredPrevious, true);
  assert.equal(caught.recoveryRequired, false);
  assert.equal(readFileSync(registryPath(tempRoot), 'utf8'), registryBefore);
  assert.equal(
    entries(path.dirname(registryPath(tempRoot))).some((name) =>
      name.endsWith('.tmp'),
    ),
    false,
  );
});

test('concurrent registry modification during post-rename failure is preserved as uncertain', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const concurrent = `${readFileSync(registryPath(tempRoot), 'utf8')}// concurrent-during-failure\n`;

  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      afterRegistryRename: () => {
        writeFileSync(registryPath(tempRoot), concurrent, 'utf8');
        throw new Error('injected failure after concurrent registry write');
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, false);
    assert.equal(result.recoveryRequired, true);
    assert.match(result.errors.join('\n'), /uncertain|manual recovery/i);
  }
  assert.equal(readFileSync(registryPath(tempRoot), 'utf8'), concurrent);
  assert.equal(existsSync(targetDir(tempRoot)), true);
  assert.equal(existsSync(lockPathForRoot(tempRoot)), true);
  assert.equal(
    existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.json`)),
    true,
  );
  assert.equal(existsSync(approvalPath(tempRoot)), true);
});

test('registry writer temp failure preserves registry and cleans owned temp files', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const filePath = registryPath(tempRoot);
  const snapshot = readGeneratedRegistrySnapshot(filePath);
  const before = readFileSync(filePath, 'utf8');
  assert.throws(
    () =>
      writeGeneratedRegistryAtomically({
        filePath,
        expectedCurrent: snapshot,
        content: `${before}// next\n`,
        testHooks: {
          afterTempOpen: () => {
            throw new Error('simulated write failure after exclusive open');
          },
        },
      }),
    /simulated write failure/,
  );
  assert.equal(readFileSync(filePath, 'utf8'), before);
  assert.equal(
    entries(path.dirname(filePath)).some((name) => name.endsWith('.tmp')),
    false,
  );
});

test('approval removal failure after publication retains evidence and modified approval', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const concurrentApproval = serializeCanonicalDraftJson({
    schemaVersion: 1,
    slug: SLUG,
    draftId: '8'.repeat(64),
    hashes: {
      projectJson: draft.hashes.projectJson,
      scriptJson: draft.hashes.scriptJson,
    },
  });
  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      beforeApprovalConsume: () => {
        writeFileSync(approvalPath(tempRoot), concurrentApproval, 'utf8');
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, true);
    assert.equal(result.recoveryRequired, true);
    assert.match(result.errors.join('\n'), /approval|manual recovery/i);
  }
  assert.equal(readFileSync(approvalPath(tempRoot), 'utf8'), concurrentApproval);
  assert.equal(existsSync(targetDir(tempRoot)), true);
  assert.equal(existsSync(lockPathForRoot(tempRoot)), true);
  assert.equal(
    existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.json`)),
    true,
  );
  assert.equal(
    existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.registry.bak`)),
    true,
  );
});

test('registry writer and apply errors suppress paths and temp tokens while preserving safe codes', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const filePath = registryPath(tempRoot);
  const snapshot = readGeneratedRegistrySnapshot(filePath);
  const sentinelToken = 'b1c2d3e4f5061728394a5b6c7d8e9f01';
  const sentinelTempPath = path.join(
    path.dirname(filePath),
    `.projects.generated.ts.${sentinelToken}.tmp`,
  );
  assert.throws(
    () =>
      writeGeneratedRegistryAtomically({
        filePath,
        expectedCurrent: snapshot,
        content: `${readFileSync(filePath, 'utf8')}// next\n`,
        testHooks: {
          afterTempOpen: () => {
            const error = new Error(
              `EACCES: permission denied, open '${sentinelTempPath}'`,
            ) as NodeJS.ErrnoException;
            error.code = 'EACCES';
            throw error;
          },
        },
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      const output = error.message;
      assert.match(
        output,
        /Could not write generated registry safely \(EACCES\)/,
      );
      assert.equal(output.includes(tempRoot), false);
      assert.equal(output.includes(sentinelToken), false);
      assert.equal(output.includes('.tmp'), false);
      return true;
    },
  );
  assert.equal(
    entries(path.dirname(filePath)).some((name) => name.endsWith('.tmp')),
    false,
  );

  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const registryBefore = readFileSync(filePath, 'utf8');
  const sentinelApplyPath = path.join(
    tempRoot,
    'sentinel-apply-root',
    sentinelToken,
  );
  const failed = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      beforeRegistryCommit: () => {
        const error = new Error(
          `EIO: i/o error, open '${sentinelApplyPath}'`,
        ) as NodeJS.ErrnoException;
        error.code = 'EIO';
        throw error;
      },
    },
  });
  assert.equal(failed.valid, false);
  if (!failed.valid) {
    const output = failed.errors.join('\n');
    assert.match(output, /Apply failed safely \(EIO\)/);
    assert.equal(output.includes(tempRoot), false);
    assert.equal(output.includes(sentinelToken), false);
    assert.equal(output.includes('.apply-'), false);
    assert.equal(failed.recoveryRequired, false);
  }
  assert.equal(readFileSync(filePath, 'utf8'), registryBefore);
  assert.equal(existsSync(targetDir(tempRoot)), false);
  assert.equal(existsSync(approvalPath(tempRoot)), true);
  assert.equal(existsSync(lockPathForRoot(tempRoot)), false);
});

test('apply CLI sanitizes sentinel workspace paths while preserving ENOENT', async (t) => {
  const tempRoot = createTempRoot(t);
  const sentinelToken = 'd1e2f3a4b5c60718293a4b5c6d7e8f90';
  const sentinelRoot = path.join(
    tempRoot,
    `sentinel-apply-root-${sentinelToken}`,
  );
  const out: string[] = [];
  const err: string[] = [];
  const missingExit = await runApplyDraftCli(
    [SLUG, '--draft-id', '0'.repeat(64), '--check'],
    {
      rootDir: sentinelRoot,
      print: (message) => out.push(message),
      printError: (message) => err.push(message),
    },
  );
  assert.equal(missingExit, 1);
  assert.deepEqual(out, []);
  const missingOutput = err.join('\n');
  assert.match(missingOutput, /ENOENT/i);
  assert.equal(missingOutput.includes(tempRoot), false);
  assert.equal(missingOutput.includes(sentinelRoot), false);
  assert.equal(missingOutput.includes(sentinelToken), false);

  mkdirSync(sentinelRoot);
  const schemaErr: string[] = [];
  const schemaOut: string[] = [];
  const schemaExit = await runApplyDraftCli(
    [SLUG, '--draft-id', '0'.repeat(64), '--check'],
    {
      rootDir: sentinelRoot,
      print: (message) => schemaOut.push(message),
      printError: (message) => schemaErr.push(message),
    },
  );
  assert.equal(schemaExit, 1);
  assert.deepEqual(schemaOut, []);
  const schemaOutput = schemaErr.join('\n');
  assert.match(schemaOutput, /ENOENT/i);
  assert.equal(schemaOutput.includes(tempRoot), false);
  assert.equal(schemaOutput.includes(sentinelRoot), false);
  assert.equal(schemaOutput.includes(sentinelToken), false);
});

test('target extra entry before registry commit aborts publication and preserves unknown resource without leaking its name', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const registryBefore = readFileSync(registryPath(tempRoot), 'utf8');
  const sentinelToken = 'c1d2e3f4a5b60718293a4b5c6d7e8f90';
  const foreignPath = path.join(targetDir(tempRoot), `${sentinelToken}.txt`);
  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      beforeRegistryCommit: () => {
        writeFileSync(foreignPath, 'foreign-during-apply', 'utf8');
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, false);
    assert.equal(result.recoveryRequired, true);
    const output = result.errors.join('\n');
    assert.match(output, /changed unexpectedly|unexpected|manual recovery/i);
    assert.equal(output.includes(tempRoot), false);
    assert.equal(output.includes(sentinelToken), false);
    assert.equal(output.includes('.apply-'), false);
    assert.equal(output.includes('.tmp'), false);
  }
  assert.equal(readFileSync(foreignPath, 'utf8'), 'foreign-during-apply');
  assert.equal(readFileSync(registryPath(tempRoot), 'utf8'), registryBefore);
  assert.equal(
    existsSync(path.join(targetDir(tempRoot), 'project.json')),
    true,
  );
  assert.equal(existsSync(lockPathForRoot(tempRoot)), true);
  assert.equal(
    existsSync(
      path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.json`),
    ),
    true,
  );
  assert.equal(existsSync(approvalPath(tempRoot)), true);
});

test('registry post-rename failure with no previous registry restores absence', (t) => {
  const tempRoot = createTempRoot(t);
  const filePath = registryPath(tempRoot);
  mkdirSync(path.dirname(filePath), {recursive: true});
  const absent = readGeneratedRegistrySnapshot(filePath);
  assert.equal(absent.exists, false);
  let caught: unknown;
  try {
    writeGeneratedRegistryAtomically({
      filePath,
      expectedCurrent: absent,
      content: '// generated test registry\n',
      testHooks: {
        afterRename: () => {
          throw new Error('simulated post-rename failure');
        },
      },
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof GeneratedRegistryWriteError);
  assert.equal(caught.restoredPrevious, true);
  assert.equal(caught.recoveryRequired, false);
  assert.equal(existsSync(filePath), false);
  assert.equal(
    entries(path.dirname(filePath)).some((name) => name.endsWith('.tmp')),
    false,
  );
});

test('journal mutation before registry commit restores registry and retains evidence', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const registryBefore = readFileSync(registryPath(tempRoot), 'utf8');
  const journalPath = path.join(
    tempRoot,
    DRAFT_APPLY_ROOT_RELATIVE_PATH,
    `${SLUG}.json`,
  );
  const mutatedJournal = 'mutated-journal-before-commit';
  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      beforeRegistryCommit: () => {
        writeFileSync(journalPath, mutatedJournal, 'utf8');
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, false);
    assert.equal(result.recoveryRequired, true);
    const output = result.errors.join('\n');
    assert.match(output, /journal|manual recovery/i);
    assert.equal(output.includes(tempRoot), false);
    assert.equal(output.includes('.apply-'), false);
    assert.equal(output.includes('.tmp'), false);
  }
  assert.equal(readFileSync(registryPath(tempRoot), 'utf8'), registryBefore);
  assert.equal(readFileSync(journalPath, 'utf8'), mutatedJournal);
  assert.equal(existsSync(targetDir(tempRoot)), false);
  assert.equal(existsSync(lockPathForRoot(tempRoot)), true);
  assert.equal(
    existsSync(
      path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.registry.bak`),
    ),
    true,
  );
  assert.equal(existsSync(approvalPath(tempRoot)), true);
});

test('replaced journal after commit fails closed and preserves replacement', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const journalPath = path.join(
    tempRoot,
    DRAFT_APPLY_ROOT_RELATIVE_PATH,
    `${SLUG}.json`,
  );
  const result = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      afterRegistryCommit: () => {
        unlinkSync(journalPath);
        writeFileSync(journalPath, 'replacement-journal', 'utf8');
      },
    },
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.applied, true);
    assert.equal(result.recoveryRequired, true);
    assert.match(result.errors.join('\n'), /journal|manual recovery/i);
  }
  assert.equal(readFileSync(journalPath, 'utf8'), 'replacement-journal');
  assert.equal(existsSync(lockPathForRoot(tempRoot)), true);
  assert.equal(existsSync(approvalPath(tempRoot)), true);
});

test('registry discovery errors sanitize sentinel paths and preserve safe codes', async (t) => {
  const tempRoot = createTempRoot(t);
  const sentinelToken = 'e1f2a3b4c5d60718293a4b5c6d7e8f90';
  const sentinelRoot = path.join(
    tempRoot,
    `sentinel-registry-root-${sentinelToken}`,
  );
  mkdirSync(sentinelRoot);
  writeFileSync(path.join(sentinelRoot, 'projects'), 'not-a-directory', 'utf8');
  await assert.rejects(
    () => syncProjectsRegistry({rootDir: sentinelRoot, quiet: true}),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      const output = error.message;
      assert.match(
        output,
        /Project discovery failed safely \(E[A-Z0-9_]+\)/,
      );
      assert.equal(output.includes(tempRoot), false);
      assert.equal(output.includes(sentinelRoot), false);
      assert.equal(output.includes(sentinelToken), false);
      return true;
    },
  );
});

test('registry writer and apply errors sanitize pathless raw OS messages and preserve codes', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const filePath = registryPath(tempRoot);
  const snapshot = readGeneratedRegistrySnapshot(filePath);
  const eioSentinel = 'PATHLESS_EIO_WRITER_SENTINEL_1A2B3C4D';
  const eioRaw = `EIO: i/o error, read ${eioSentinel}`;
  assert.throws(
    () =>
      writeGeneratedRegistryAtomically({
        filePath,
        expectedCurrent: snapshot,
        content: `${readFileSync(filePath, 'utf8')}// next\n`,
        testHooks: {
          afterTempOpen: () => {
            throw new Error(eioRaw);
          },
        },
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      const output = error.message;
      assert.match(
        output,
        /Could not write generated registry safely \(EIO\)/,
      );
      assert.equal(output.includes('i/o error'), false);
      assert.equal(output.includes(eioSentinel), false);
      return true;
    },
  );
  assert.equal(
    entries(path.dirname(filePath)).some((name) => name.endsWith('.tmp')),
    false,
  );

  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const registryBefore = readFileSync(filePath, 'utf8');
  const ebadfSentinel = 'PATHLESS_EBADF_APPLY_SENTINEL_5E6F7A8B';
  const ebadfRaw = `EBADF: bad file descriptor, fstat ${ebadfSentinel}`;
  const failed = await applyDraft(tempRoot, SLUG, {
    draftId: draft.draftId,
    testHooks: {
      beforeRegistryCommit: () => {
        throw new Error(ebadfRaw);
      },
    },
  });
  assert.equal(failed.valid, false);
  if (!failed.valid) {
    const output = failed.errors.join('\n');
    assert.match(output, /Apply failed safely \(EBADF\)/);
    assert.equal(output.includes('bad file descriptor'), false);
    assert.equal(output.includes(ebadfSentinel), false);
    assert.equal(failed.recoveryRequired, false);
  }
  assert.equal(readFileSync(filePath, 'utf8'), registryBefore);
  assert.equal(existsSync(targetDir(tempRoot)), false);
  assert.equal(existsSync(approvalPath(tempRoot)), true);
  assert.equal(existsSync(lockPathForRoot(tempRoot)), false);
});

test('sync CLI sanitizes pathless raw OS messages and preserves safe codes', async () => {
  const sentinel = 'PATHLESS_EBADF_CLI_SENTINEL_9C0D1E2F';
  const raw = `EBADF: bad file descriptor, fstat ${sentinel}`;
  const result = await new Promise<{
    status: number | null;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'scripts/sync-projects.ts', raw],
      {
        cwd: repoRoot,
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
  assert.notEqual(result.status, 0);
  const output = `${result.stdout}\n${result.stderr}`;
  assert.match(output, /Invalid sync option \(EBADF\)/);
  assert.equal(output.includes('bad file descriptor'), false);
  assert.equal(output.includes(sentinel), false);
});

test('apply CLI validates arguments strictly and returns recovery exit code', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);

  const invalidCases: string[][] = [
    [SLUG, '--draft-id', draft.draftId, '--check', '--check'],
    [SLUG, '--draft-id', 'not-a-hash'],
    [SLUG, '--unknown'],
    [SLUG, 'extra', '--draft-id', draft.draftId],
  ];
  for (const args of invalidCases) {
    const out: string[] = [];
    const err: string[] = [];
    const exit = await runApplyDraftCli(args, {
      rootDir: tempRoot,
      print: (message) => out.push(message),
      printError: (message) => err.push(message),
    });
    assert.equal(exit, 1, args.join(' '));
    assert.deepEqual(out, []);
    assert.ok(err.length > 0);
  }
  assert.equal(existsSync(targetDir(tempRoot)), false);

  const lockPath = lockPathForRoot(tempRoot);
  writeFileSync(lockPath, 'stale-lock-sentinel', 'utf8');
  const out: string[] = [];
  const err: string[] = [];
  const recoveryExit = await runApplyDraftCli(
    [SLUG, '--draft-id', draft.draftId],
    {
      rootDir: tempRoot,
      print: (message) => out.push(message),
      printError: (message) => err.push(message),
    },
  );
  assert.equal(recoveryExit, APPLY_EXIT_RECOVERY_REQUIRED);
  assert.match(err.join('\n'), /Apply lock exists|manual recovery/i);
  assert.equal(readFileSync(lockPath, 'utf8'), 'stale-lock-sentinel');
  assert.equal(existsSync(targetDir(tempRoot)), false);
});

test('apply CLI applies an approved draft successfully', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);
  const out: string[] = [];
  const err: string[] = [];
  const exit = await runApplyDraftCli(
    [SLUG, '--draft-id', draft.draftId],
    {
      rootDir: tempRoot,
      print: (message) => out.push(message),
      printError: (message) => err.push(message),
    },
  );
  assert.equal(exit, 0);
  assert.deepEqual(err, []);
  assert.match(out.join('\n'), /Draft applied for "studio-intro"/);
  assert.equal(existsSync(targetDir(tempRoot)), true);
  assert.equal(existsSync(approvalPath(tempRoot)), false);
});

test('synchronized concurrent apply attempts never overwrite or corrupt the transaction', async (t) => {
  const tempRoot = await createApplyRoot(t);
  const draft = saveDraftFor(tempRoot);
  approveDraftFor(tempRoot, draft);

  const preloadPath = path.join(tempRoot, 'apply-barrier-preload.mjs');
  writeFileSync(
    preloadPath,
    [
      "import fs from 'node:fs';",
      "import {syncBuiltinESMExports} from 'node:module';",
      'const originalOpenSync = fs.openSync;',
      'const sleeper = new Int32Array(new SharedArrayBuffer(4));',
      'fs.openSync = function patchedOpenSync(target, flags, ...rest) {',
      "  const normalized = String(target).replace(/\\\\/g, '/');",
      "  if (normalized.endsWith('/out/draft-apply.lock') && flags === 'wx') {",
      '    const ready = process.env.DRAFT_TEST_READY;',
      '    const release = process.env.DRAFT_TEST_RELEASE;',
      '    if (ready && release) {',
      "      fs.writeFileSync(ready, 'ready', 'utf8');",
      '      const deadline = Date.now() + 15000;',
      '      while (!fs.existsSync(release)) {',
      "        if (Date.now() > deadline) throw new Error('apply barrier timeout');",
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
    path.join(repoRoot, 'scripts', 'lib', 'ai', 'draft-apply.ts'),
  ).href;
  const childCode = [
    "const {applyDraft} = await import(process.env.DRAFT_TEST_MODULE);",
    "const result = await applyDraft(process.env.DRAFT_TEST_ROOT, 'studio-intro', {draftId: process.env.DRAFT_TEST_DRAFT_ID});",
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
        throw new Error('Timed out waiting for apply child barrier.');
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  const readyA = path.join(tempRoot, 'apply-ready-a');
  const readyB = path.join(tempRoot, 'apply-ready-b');
  const release = path.join(tempRoot, 'apply-release');
  const firstPromise = runChild(readyA, release);
  const secondPromise = runChild(readyB, release);
  await Promise.all([waitForFile(readyA), waitForFile(readyB)]);
  writeFileSync(release, 'release', 'utf8');
  const [first, second] = await Promise.all([firstPromise, secondPromise]);
  for (const childResult of [first, second]) {
    assert.equal(childResult.stderr, '');
    assert.ok(childResult.status === 0 || childResult.status === 2);
  }
  const results = [first, second].map(
    (childResult) =>
      JSON.parse(childResult.stdout) as {valid: boolean; errors?: string[]},
  );
  assert.equal(results.filter((result) => result.valid).length, 1);
  assert.equal(results.filter((result) => !result.valid).length, 1);
  const failed = results.find((result) => !result.valid);
  assert.ok(failed);
  assert.match((failed.errors ?? []).join('\n'), /lock|incomplete|recovery/i);

  assert.deepEqual(entries(targetDir(tempRoot)), [
    'project.json',
    'script.json',
  ]);
  assert.equal(existsSync(approvalPath(tempRoot)), false);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_LOCK_RELATIVE_PATH)), false);
  assert.equal(existsSync(path.join(tempRoot, DRAFT_APPLY_ROOT_RELATIVE_PATH, `${SLUG}.json`)), false);
});
