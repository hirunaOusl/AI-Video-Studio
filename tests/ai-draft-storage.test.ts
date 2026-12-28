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
  DRAFT_FILE_NAMES,
  DRAFT_RESERVATION_FILE_NAME,
  DRAFT_ROOT_RELATIVE_PATH,
  inspectDraft,
  saveDraft,
  type DraftFileName,
} from '../scripts/lib/ai/draft-storage';
import {
  buildProjectDraft,
  computeProjectDraftIntegrity,
  PROJECT_DRAFT_SCHEMA_VERSION,
  serializeCanonicalDraftJson,
  type ProjectDraft,
  type ValidatedScriptGeneration,
} from '../scripts/lib/ai/project-draft';
import {buildSceneCatalogContext} from '../scripts/lib/ai/scene-catalog-context';
import {validateGeneratedScript} from '../scripts/lib/ai/validate-script-output';
import {runInspectDraftCli} from '../scripts/inspect-draft';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const context = buildSceneCatalogContext(repoRoot);

const PROJECT_SLUG = 'studio-intro';
const PROJECT_TITLE = 'Reusable Scenes, Repeatable Videos';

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

const createGeneration = (
  slug = PROJECT_SLUG,
  title = PROJECT_TITLE,
): ValidatedScriptGeneration => {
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

const sampleDraft = (): ProjectDraft => {
  return buildProjectDraft({
    metadata: {slug: PROJECT_SLUG},
    generation: createGeneration(),
    context,
  });
};

const draftForSlug = (slug: string): ProjectDraft => {
  return buildProjectDraft({
    metadata: {slug},
    generation: createGeneration(slug, `Project ${slug}`),
    context,
  });
};

const draftForSlugTitle = (slug: string, title: string): ProjectDraft => {
  return buildProjectDraft({
    metadata: {slug, title},
    generation: createGeneration(slug, title),
    context,
  });
};

const withScriptJsonSideEffect = (
  draft: ProjectDraft,
  onWrite: () => void,
): ProjectDraft => {
  const originalScriptJson = draft.files.scriptJson;
  const files = {
    projectJson: draft.files.projectJson,
    draftJson: draft.files.draftJson,
  };
  let scriptReads = 0;
  let triggered = false;
  Object.defineProperty(files, 'scriptJson', {
    enumerable: true,
    configurable: true,
    get() {
      scriptReads += 1;
      if (scriptReads >= 2 && !triggered) {
        triggered = true;
        onWrite();
      }
      return originalScriptJson;
    },
  });
  return {
    ...draft,
    files: files as ProjectDraft['files'],
  };
};

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-draft-storage-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  return tempRoot;
};

const draftDirectory = (rootDir: string, slug = PROJECT_SLUG): string => {
  return path.join(rootDir, 'out', 'drafts', slug);
};

const storedFileContents = (
  draft: ProjectDraft,
): Record<DraftFileName, string> => ({
  'draft.json': draft.files.draftJson,
  'project.json': draft.files.projectJson,
  'script.json': draft.files.scriptJson,
});

const readStoredFiles = (
  rootDir: string,
  slug = PROJECT_SLUG,
): Record<DraftFileName, string> => {
  const directory = draftDirectory(rootDir, slug);
  return {
    'draft.json': readFileSync(path.join(directory, 'draft.json'), 'utf8'),
    'project.json': readFileSync(
      path.join(directory, 'project.json'),
      'utf8',
    ),
    'script.json': readFileSync(path.join(directory, 'script.json'), 'utf8'),
  };
};

const writeStoredFiles = (
  rootDir: string,
  files: Partial<Record<DraftFileName, string>>,
  slug = PROJECT_SLUG,
): void => {
  const directory = draftDirectory(rootDir, slug);
  for (const fileName of DRAFT_FILE_NAMES) {
    const content = files[fileName];
    if (content !== undefined) {
      writeFileSync(path.join(directory, fileName), content, 'utf8');
    }
  }
};

const sortedEntryNames = (directory: string): string[] => {
  return readdirSync(directory).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
};

const waitForFile = async (
  filePath: string,
  timeoutMs: number,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(filePath)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${path.basename(filePath)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

type SnapshotEntry = {
  readonly relativePath: string;
  readonly type: 'file' | 'directory' | 'symlink' | 'other';
  readonly content?: string;
  readonly mtimeMs: number;
  readonly size: number;
};

const snapshotTree = (rootDir: string): SnapshotEntry[] => {
  const entries: SnapshotEntry[] = [];
  const walk = (directory: string): void => {
    const itemNames = sortedEntryNames(directory);
    for (const itemName of itemNames) {
      const fullPath = path.join(directory, itemName);
      const relativePath = path
        .relative(rootDir, fullPath)
        .split(path.sep)
        .join('/');
      const stats = lstatSync(fullPath);
      if (stats.isSymbolicLink()) {
        entries.push({
          relativePath,
          type: 'symlink',
          mtimeMs: stats.mtimeMs,
          size: stats.size,
        });
      } else if (stats.isDirectory()) {
        entries.push({
          relativePath,
          type: 'directory',
          mtimeMs: stats.mtimeMs,
          size: stats.size,
        });
        walk(fullPath);
      } else if (stats.isFile()) {
        entries.push({
          relativePath,
          type: 'file',
          content: readFileSync(fullPath, 'utf8'),
          mtimeMs: stats.mtimeMs,
          size: stats.size,
        });
      } else {
        entries.push({
          relativePath,
          type: 'other',
          mtimeMs: stats.mtimeMs,
          size: stats.size,
        });
      }
    }
  };
  walk(rootDir);
  return entries;
};

const rewriteDraftManifest = (
  rootDir: string,
  mutate: (manifest: Record<string, unknown>) => void,
): void => {
  const manifestPath = path.join(
    draftDirectory(rootDir),
    'draft.json',
  );
  const manifest = JSON.parse(
    readFileSync(manifestPath, 'utf8'),
  ) as Record<string, unknown>;
  mutate(manifest);
  writeFileSync(manifestPath, serializeCanonicalDraftJson(manifest), 'utf8');
};

const createDraftWithPayloads = (
  base: ProjectDraft,
  project: ProjectDraft['project'],
  script: ProjectDraft['script'],
): ProjectDraft => {
  const projectJson = serializeCanonicalDraftJson(project);
  const scriptJson = serializeCanonicalDraftJson(script);
  const integrity = computeProjectDraftIntegrity(
    base.metadata.slug,
    projectJson,
    scriptJson,
  );
  const draftJson = serializeCanonicalDraftJson({
    schemaVersion: PROJECT_DRAFT_SCHEMA_VERSION,
    slug: base.metadata.slug,
    draftId: integrity.draftId,
    files: {
      'project.json': integrity.hashes.projectJson,
      'script.json': integrity.hashes.scriptJson,
    },
    validation: {
      valid: true,
      sceneCount: base.metadata.sceneCount,
      totalDurationInFrames: base.metadata.durationInFrames,
      durationSeconds: base.metadata.durationSeconds,
    },
  });
  return {
    ...base,
    project,
    script,
    files: {
      projectJson,
      scriptJson,
      draftJson,
    },
    hashes: integrity.hashes,
    draftId: integrity.draftId,
  };
};

const createValidationFailingDraft = (draft: ProjectDraft): ProjectDraft => {
  const project = {
    ...draft.project,
    durationInFrames: draft.project.durationInFrames + 100,
  };
  return createDraftWithPayloads(draft, project, draft.script);
};

const rewriteStoredDraftPayloads = (
  rootDir: string,
  baseDraft: ProjectDraft,
  project: Record<string, unknown>,
  script: Record<string, unknown>,
): void => {
  const nextDraft = createDraftWithPayloads(
    baseDraft,
    project as unknown as ProjectDraft['project'],
    script as unknown as ProjectDraft['script'],
  );
  writeStoredFiles(rootDir, storedFileContents(nextDraft));
};

const SYMLINK_DENIED_CODES = new Set([
  'EPERM',
  'EACCES',
  'ENOTSUP',
  'UNKNOWN',
  'EINVAL',
]);

const tryCreateDirectoryLink = (
  target: string,
  linkPath: string,
): boolean => {
  try {
    symlinkSync(
      target,
      linkPath,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== undefined && SYMLINK_DENIED_CODES.has(code)) {
      return false;
    }
    throw error;
  }
};

const tryCreateFileLink = (target: string, linkPath: string): boolean => {
  try {
    symlinkSync(target, linkPath, 'file');
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== undefined && SYMLINK_DENIED_CODES.has(code)) {
      return false;
    }
    throw error;
  }
};

test('saves and inspects a draft round trip with exactly three approved files', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = sampleDraft();

  const saveResult = saveDraft(tempRoot, draft);
  assert.equal(saveResult.valid, true);
  if (!saveResult.valid) {
    return;
  }
  assert.equal(saveResult.slug, PROJECT_SLUG);
  assert.equal(saveResult.draftId, draft.draftId);
  assert.equal(
    saveResult.relativeDirectory,
    `${DRAFT_ROOT_RELATIVE_PATH}/${PROJECT_SLUG}`,
  );
  assert.deepEqual(saveResult.files, DRAFT_FILE_NAMES);

  const directory = draftDirectory(tempRoot);
  assert.deepEqual(sortedEntryNames(directory), [
    'draft.json',
    'project.json',
    'script.json',
  ]);
  assert.deepEqual(sortedEntryNames(path.join(tempRoot, 'out', 'drafts')), [
    PROJECT_SLUG,
  ]);
  assert.deepEqual(readStoredFiles(tempRoot), storedFileContents(draft));

  const inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, true);
  if (!inspection.valid) {
    return;
  }
  assert.equal(inspection.slug, PROJECT_SLUG);
  assert.equal(inspection.draftId, draft.draftId);
  assert.equal(
    inspection.relativeDirectory,
    `${DRAFT_ROOT_RELATIVE_PATH}/${PROJECT_SLUG}`,
  );
  assert.deepEqual(inspection.draft, draft);
  assert.equal(inspection.resolvedPlan.source, 'script');
  assert.equal(inspection.validation.sceneCount, 4);
  assert.equal(inspection.validation.totalDurationInFrames, 720);
  assert.equal(inspection.validation.durationSeconds, 24);

  const rawFiles = readStoredFiles(tempRoot);
  const recomputed = computeProjectDraftIntegrity(
    PROJECT_SLUG,
    rawFiles['project.json'],
    rawFiles['script.json'],
  );
  assert.deepEqual(inspection.draft.hashes, recomputed.hashes);
  assert.equal(inspection.draftId, recomputed.draftId);
});

test('rejects duplicate drafts and preserves existing files, directories, and broken links', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = sampleDraft();
  const firstSave = saveDraft(tempRoot, draft);
  assert.equal(firstSave.valid, true);

  const originalFiles = readStoredFiles(tempRoot);
  const originalManifestMtime = lstatSync(
    path.join(draftDirectory(tempRoot), 'draft.json'),
  ).mtimeMs;

  const duplicateSave = saveDraft(tempRoot, draft);
  assert.equal(duplicateSave.valid, false);
  if (!duplicateSave.valid) {
    assert.match(duplicateSave.errors.join('\n'), /already exists|overwrite/i);
  }
  assert.deepEqual(readStoredFiles(tempRoot), originalFiles);
  assert.equal(
    lstatSync(path.join(draftDirectory(tempRoot), 'draft.json')).mtimeMs,
    originalManifestMtime,
  );
  assert.deepEqual(sortedEntryNames(draftDirectory(tempRoot)), [
    'draft.json',
    'project.json',
    'script.json',
  ]);

  const fileObstacleRoot = createTempRoot(t);
  const fileObstacle = draftDirectory(fileObstacleRoot);
  mkdirSync(path.dirname(fileObstacle), {recursive: true});
  writeFileSync(fileObstacle, 'existing-file-sentinel', 'utf8');
  const fileSave = saveDraft(fileObstacleRoot, draft);
  assert.equal(fileSave.valid, false);
  if (!fileSave.valid) {
    assert.match(fileSave.errors.join('\n'), /already exists|overwrite/i);
  }
  assert.equal(readFileSync(fileObstacle, 'utf8'), 'existing-file-sentinel');

  const directoryObstacleRoot = createTempRoot(t);
  const directoryObstacle = draftDirectory(directoryObstacleRoot);
  mkdirSync(directoryObstacle, {recursive: true});
  writeFileSync(
    path.join(directoryObstacle, 'foreign.txt'),
    'foreign-directory-sentinel',
    'utf8',
  );
  const directorySave = saveDraft(directoryObstacleRoot, draft);
  assert.equal(directorySave.valid, false);
  if (!directorySave.valid) {
    assert.match(directorySave.errors.join('\n'), /already exists|overwrite/i);
  }
  assert.equal(
    readFileSync(path.join(directoryObstacle, 'foreign.txt'), 'utf8'),
    'foreign-directory-sentinel',
  );
  assert.deepEqual(sortedEntryNames(directoryObstacle), ['foreign.txt']);

  if (process.platform !== 'win32') {
    const brokenLinkRoot = createTempRoot(t);
    const brokenLink = draftDirectory(brokenLinkRoot);
    mkdirSync(path.dirname(brokenLink), {recursive: true});
    symlinkSync(
      path.join(brokenLinkRoot, 'missing-target'),
      brokenLink,
      'file',
    );
    assert.equal(lstatSync(brokenLink).isSymbolicLink(), true);
    const brokenSave = saveDraft(brokenLinkRoot, draft);
    assert.equal(brokenSave.valid, false);
    if (!brokenSave.valid) {
      assert.match(brokenSave.errors.join('\n'), /already exists|overwrite/i);
    }
    assert.equal(lstatSync(brokenLink).isSymbolicLink(), true);
  }
});

test('rejects tampered files, hashes, draft IDs, summaries, and non-canonical JSON', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = sampleDraft();
  assert.equal(saveDraft(tempRoot, draft).valid, true);
  const original = storedFileContents(draft);

  const projectTampered = JSON.parse(
    original['project.json'],
  ) as Record<string, unknown>;
  projectTampered.title = 'Tampered Project';
  writeStoredFiles(tempRoot, {
    'project.json': serializeCanonicalDraftJson(projectTampered),
  });
  let inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    const errors = inspection.errors.join('\n');
    assert.match(errors, /hash mismatch/i);
    assert.match(errors, /project\.json/);
  }
  writeStoredFiles(tempRoot, {
    'project.json': original['project.json'],
  });

  const scriptTampered = JSON.parse(
    original['script.json'],
  ) as Record<string, unknown>;
  scriptTampered.title = 'Tampered Script';
  writeStoredFiles(tempRoot, {
    'script.json': serializeCanonicalDraftJson(scriptTampered),
  });
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    const errors = inspection.errors.join('\n');
    assert.match(errors, /hash mismatch/i);
    assert.match(errors, /script\.json/);
  }
  writeStoredFiles(tempRoot, {'script.json': original['script.json']});

  rewriteDraftManifest(tempRoot, (manifest) => {
    manifest.draftId = '0'.repeat(64);
  });
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    assert.match(inspection.errors.join('\n'), /draftId|draft ID/i);
  }
  writeStoredFiles(tempRoot, {'draft.json': original['draft.json']});

  rewriteDraftManifest(tempRoot, (manifest) => {
    (manifest.files as Record<string, string>)['project.json'] = 'f'.repeat(64);
  });
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    const errors = inspection.errors.join('\n');
    assert.match(errors, /hash mismatch/i);
    assert.match(errors, /project\.json/);
  }
  writeStoredFiles(tempRoot, {'draft.json': original['draft.json']});

  rewriteDraftManifest(tempRoot, (manifest) => {
    (manifest.validation as Record<string, unknown>).sceneCount = 99;
  });
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    assert.match(inspection.errors.join('\n'), /sceneCount|validation/i);
  }
  writeStoredFiles(tempRoot, {'draft.json': original['draft.json']});

  rewriteDraftManifest(tempRoot, (manifest) => {
    manifest.schemaVersion = 2;
  });
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    assert.match(inspection.errors.join('\n'), /schemaVersion/);
  }
  writeStoredFiles(tempRoot, {'draft.json': original['draft.json']});

  rewriteDraftManifest(tempRoot, (manifest) => {
    manifest.slug = 'other-project';
  });
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    assert.match(inspection.errors.join('\n'), /slug/i);
  }
  writeStoredFiles(tempRoot, {'draft.json': original['draft.json']});

  // Updating both the file and stored file hash without updating draftId must
  // fail because draftId is recomputed from slug + stored hashes.
  writeStoredFiles(tempRoot, {
    'project.json': serializeCanonicalDraftJson(projectTampered),
  });
  const tamperedProjectJson = serializeCanonicalDraftJson(projectTampered);
  const tamperedHash = computeProjectDraftIntegrity(
    PROJECT_SLUG,
    tamperedProjectJson,
    original['script.json'],
  ).hashes.projectJson;
  rewriteDraftManifest(tempRoot, (manifest) => {
    (manifest.files as Record<string, string>)['project.json'] = tamperedHash;
  });
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    assert.match(inspection.errors.join('\n'), /draftId|draft ID/i);
  }
  writeStoredFiles(tempRoot, original);

  // Non-canonical formatting is rejected even when hashes/draftId are rebuilt.
  const compactProjectJson = JSON.stringify(projectTampered);
  const compactIntegrity = computeProjectDraftIntegrity(
    PROJECT_SLUG,
    compactProjectJson,
    original['script.json'],
  );
  const compactManifest = JSON.parse(
    original['draft.json'],
  ) as Record<string, unknown>;
  compactManifest.draftId = compactIntegrity.draftId;
  compactManifest.files = {
    'project.json': compactIntegrity.hashes.projectJson,
    'script.json': compactIntegrity.hashes.scriptJson,
  };
  writeStoredFiles(tempRoot, {
    'project.json': compactProjectJson,
    'draft.json': serializeCanonicalDraftJson(compactManifest),
  });
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    assert.match(inspection.errors.join('\n'), /canonical JSON/i);
  }
  writeStoredFiles(tempRoot, original);

  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, true);
});

test('rejects missing, unexpected, non-regular, and malformed draft files', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = sampleDraft();
  assert.equal(saveDraft(tempRoot, draft).valid, true);
  const original = storedFileContents(draft);
  const directory = draftDirectory(tempRoot);

  for (const fileName of DRAFT_FILE_NAMES) {
    unlinkSync(path.join(directory, fileName));
    const inspection = inspectDraft(tempRoot, PROJECT_SLUG);
    assert.equal(inspection.valid, false);
    if (!inspection.valid) {
      assert.match(
        inspection.errors.join('\n'),
        new RegExp(`Missing required draft file "${fileName.replace('.', '\\.')}"`, 'i'),
      );
    }
    writeStoredFiles(tempRoot, {[fileName]: original[fileName]});
  }

  const extraFile = path.join(directory, 'notes.txt');
  writeFileSync(extraFile, 'unexpected', 'utf8');
  let inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    const errors = inspection.errors.join('\n');
    assert.match(errors, /unexpected file in draft directory\./i);
    assert.equal(errors.includes('notes.txt'), false);
  }
  unlinkSync(extraFile);

  const extraDirectory = path.join(directory, 'nested');
  mkdirSync(extraDirectory);
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    const errors = inspection.errors.join('\n');
    assert.match(errors, /unexpected directory in draft directory\./i);
    assert.equal(errors.includes('nested'), false);
  }
  rmSync(extraDirectory, {recursive: true, force: true});

  const markerPath = path.join(directory, DRAFT_RESERVATION_FILE_NAME);
  writeFileSync(markerPath, 'foreign-owner-token', 'utf8');
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    const errors = inspection.errors.join('\n');
    assert.match(errors, /incomplete/i);
    assert.match(errors, /reservation marker/i);
  }
  assert.equal(readFileSync(markerPath, 'utf8'), 'foreign-owner-token');
  unlinkSync(markerPath);

  const projectPath = path.join(directory, 'project.json');
  unlinkSync(projectPath);
  mkdirSync(projectPath);
  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    assert.match(inspection.errors.join('\n'), /regular file/i);
  }
  rmSync(projectPath, {recursive: true, force: true});
  writeStoredFiles(tempRoot, {'project.json': original['project.json']});

  for (const fileName of DRAFT_FILE_NAMES) {
    const sentinel = 'TOP_SECRET';
    writeStoredFiles(tempRoot, {[fileName]: `${sentinel} not valid JSON`});
    inspection = inspectDraft(tempRoot, PROJECT_SLUG);
    assert.equal(inspection.valid, false);
    if (!inspection.valid) {
      const errors = inspection.errors.join('\n');
      assert.match(errors, new RegExp(fileName.replace('.', '\\.')));
      assert.match(errors, /invalid JSON\./i);
      assert.equal(errors.includes(sentinel), false);
    }
    writeStoredFiles(tempRoot, {[fileName]: original[fileName]});
  }

  for (const fileName of DRAFT_FILE_NAMES) {
    writeStoredFiles(tempRoot, {[fileName]: '[]\n'});
    inspection = inspectDraft(tempRoot, PROJECT_SLUG);
    assert.equal(inspection.valid, false);
    if (!inspection.valid) {
      const errors = inspection.errors.join('\n');
      assert.match(errors, new RegExp(fileName.replace('.', '\\.')));
      assert.match(errors, /JSON object/i);
    }
    writeStoredFiles(tempRoot, {[fileName]: original[fileName]});
  }

  inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, true);
});

test('draft input verification rejects malformed draft JSON without echoing its content', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = sampleDraft();
  const sentinel = 'TOP_SECRET';
  const malformedDraft: ProjectDraft = {
    ...draft,
    files: {
      ...draft.files,
      draftJson: `${sentinel} not valid JSON`,
    },
  };

  const result = saveDraft(tempRoot, malformedDraft);
  assert.equal(result.valid, false);
  if (!result.valid) {
    const errors = result.errors.join('\n');
    assert.match(errors, /draft\.json: invalid JSON\./);
    assert.equal(errors.includes(sentinel), false);
  }
  assert.equal(existsSync(path.join(tempRoot, 'out')), false);
});

test('rejects stored drafts with secret script pointers without leaking them', (t) => {
  const tempRoot = createTempRoot(t);
  const sentinel = 'TOP_SECRET_POINTER';
  const draft = sampleDraft();
  assert.equal(saveDraft(tempRoot, draft).valid, true);

  const project = JSON.parse(
    draft.files.projectJson,
  ) as Record<string, unknown>;
  const script = JSON.parse(draft.files.scriptJson) as Record<string, unknown>;
  project.script = sentinel;
  rewriteStoredDraftPayloads(tempRoot, draft, project, script);

  const inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    const errors = inspection.errors.join('\n');
    assert.match(errors, /Draft project validation failed/i);
    assert.match(errors, /validation error/i);
    assert.equal(errors.includes(sentinel), false);
  }

  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCode = runInspectDraftCli([PROJECT_SLUG], {
    rootDir: tempRoot,
    print: (message) => stdout.push(message),
    printError: (message) => stderr.push(message),
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(stdout, []);
  const cliOutput = stderr.join('\n');
  assert.match(cliOutput, /Draft project validation failed/i);
  assert.match(cliOutput, /validation error/i);
  assert.equal(cliOutput.includes(sentinel), false);
});

test('rejects stored drafts with title mismatches without leaking titles or control characters', (t) => {
  const tempRoot = createTempRoot(t);
  const sentinel = 'TOP_SECRET_TITLE';
  const draft = sampleDraft();
  assert.equal(saveDraft(tempRoot, draft).valid, true);

  const project = JSON.parse(
    draft.files.projectJson,
  ) as Record<string, unknown>;
  const script = JSON.parse(draft.files.scriptJson) as Record<string, unknown>;
  project.title = `${sentinel}\n\u001b[31mPROJECT`;
  script.title = `${sentinel}\u0007SCRIPT`;
  rewriteStoredDraftPayloads(tempRoot, draft, project, script);

  const inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, false);
  if (!inspection.valid) {
    const errors = inspection.errors.join('\n');
    assert.match(errors, /Draft project validation failed/i);
    assert.match(errors, /validation error/i);
    assert.equal(errors.includes(sentinel), false);
    assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(errors), false);
  }

  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCode = runInspectDraftCli([PROJECT_SLUG], {
    rootDir: tempRoot,
    print: (message) => stdout.push(message),
    printError: (message) => stderr.push(message),
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(stdout, []);
  const cliOutput = stderr.join('\n');
  assert.match(cliOutput, /Draft project validation failed/i);
  assert.equal(cliOutput.includes(sentinel), false);
  for (const line of stderr) {
    assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(line), false);
  }
});

test('save validation and canonicalization failures do not expose input values or property names', (t) => {
  const sentinel = 'TOP_SECRET_PROPERTY';
  const validationRoot = createTempRoot(t);
  const base = sampleDraft();
  const projectRecord: Record<string, unknown> = {
    ...base.project,
    title: `Project ${sentinel}`,
    [sentinel]: 'attacker-controlled-value',
  };
  const scriptRecord: Record<string, unknown> = {
    ...base.script,
    title: `Script ${sentinel}`,
  };
  const invalidDraft = createDraftWithPayloads(
    base,
    projectRecord as unknown as ProjectDraft['project'],
    scriptRecord as unknown as ProjectDraft['script'],
  );
  const validationResult = saveDraft(validationRoot, invalidDraft);
  assert.equal(validationResult.valid, false);
  if (!validationResult.valid) {
    const errors = validationResult.errors.join('\n');
    assert.match(errors, /Draft validation failed/i);
    assert.match(errors, /validation error/i);
    assert.equal(errors.includes(sentinel), false);
    assert.equal(errors.includes('attacker-controlled-value'), false);
  }
  assert.equal(existsSync(draftDirectory(validationRoot)), false);

  const canonicalRoot = createTempRoot(t);
  const canonicalBase = sampleDraft();
  const badProject: Record<string, unknown> = {...canonicalBase.project};
  Object.defineProperty(badProject, sentinel, {
    value: () => 'executable',
    enumerable: true,
    configurable: true,
    writable: true,
  });
  const badDraft: ProjectDraft = {
    ...canonicalBase,
    project: badProject as unknown as ProjectDraft['project'],
  };
  const canonicalResult = saveDraft(canonicalRoot, badDraft);
  assert.equal(canonicalResult.valid, false);
  if (!canonicalResult.valid) {
    const errors = canonicalResult.errors.join('\n');
    assert.match(errors, /project data is not JSON-compatible\./i);
    assert.equal(errors.includes(sentinel), false);
  }
  assert.equal(existsSync(path.join(canonicalRoot, 'out')), false);
});

test('rejects empty reservations and interrupted temporary-file states', (t) => {
  const emptyRoot = createTempRoot(t);
  const emptyDirectory = draftDirectory(emptyRoot);
  mkdirSync(emptyDirectory, {recursive: true});

  const emptyInspection = inspectDraft(emptyRoot, PROJECT_SLUG);
  assert.equal(emptyInspection.valid, false);
  if (!emptyInspection.valid) {
    assert.match(
      emptyInspection.errors.join('\n'),
      /Missing required draft file "draft\.json"/,
    );
  }
  const emptySave = saveDraft(emptyRoot, sampleDraft());
  assert.equal(emptySave.valid, false);
  if (!emptySave.valid) {
    assert.match(emptySave.errors.join('\n'), /already exists|overwrite/i);
  }
  assert.deepEqual(sortedEntryNames(emptyDirectory), []);

  const tempRoot = createTempRoot(t);
  const draft = sampleDraft();
  assert.equal(saveDraft(tempRoot, draft).valid, true);
  const tokenSentinel = 'TOKEN_SENTINEL_12345';
  const tempName = `.tmp-project.json.${tokenSentinel}`;
  const tempPath = path.join(draftDirectory(tempRoot), tempName);
  writeFileSync(tempPath, 'partial temp content', 'utf8');
  const tempInspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(tempInspection.valid, false);
  if (!tempInspection.valid) {
    const errors = tempInspection.errors.join('\n');
    assert.match(errors, /Unexpected file in draft directory\./);
    assert.equal(errors.includes(tokenSentinel), false);
    assert.equal(errors.includes(tempName), false);
  }
  assert.equal(readFileSync(tempPath, 'utf8'), 'partial temp content');

  const staleRoot = createTempRoot(t);
  const staleDirectory = draftDirectory(staleRoot);
  mkdirSync(staleDirectory, {recursive: true});
  const staleMarker = path.join(staleDirectory, DRAFT_RESERVATION_FILE_NAME);
  const staleProject = path.join(staleDirectory, 'project.json');
  const staleTempToken = 'TOKEN_SENTINEL_STALE_54321';
  const staleTemp = path.join(
    staleDirectory,
    `.tmp-script.json.${staleTempToken}`,
  );
  writeFileSync(staleMarker, 'foreign-owner-token', 'utf8');
  writeFileSync(staleProject, 'partial project', 'utf8');
  writeFileSync(staleTemp, 'partial temp', 'utf8');
  const staleSnapshot = snapshotTree(staleDirectory);

  const staleInspection = inspectDraft(staleRoot, PROJECT_SLUG);
  assert.equal(staleInspection.valid, false);
  if (!staleInspection.valid) {
    const errors = staleInspection.errors.join('\n');
    assert.match(errors, /incomplete|reservation marker/i);
    assert.match(errors, /Unexpected file in draft directory\./);
    assert.equal(errors.includes(staleTempToken), false);
    assert.equal(errors.includes('.tmp-script.json'), false);
  }
  assert.deepEqual(snapshotTree(staleDirectory), staleSnapshot);
});

test('cleanup failures preserve the ownership marker and incomplete reservation', (t) => {
  const markerTamperRoot = createTempRoot(t);
  const sibling = draftForSlug('other-project');
  assert.equal(saveDraft(markerTamperRoot, sibling).valid, true);
  const siblingSnapshot = snapshotTree(
    draftDirectory(markerTamperRoot, 'other-project'),
  );
  const markerTamperedDraft = withScriptJsonSideEffect(
    createValidationFailingDraft(sampleDraft()),
    () => {
      writeFileSync(
        path.join(draftDirectory(markerTamperRoot), DRAFT_RESERVATION_FILE_NAME),
        'tampered-foreign-token',
        'utf8',
      );
    },
  );
  const markerTamperedResult = saveDraft(
    markerTamperRoot,
    markerTamperedDraft,
  );
  assert.equal(markerTamperedResult.valid, false);
  if (!markerTamperedResult.valid) {
    const errors = markerTamperedResult.errors.join('\n');
    assert.match(errors, /Draft validation failed/i);
    assert.match(errors, /Cleanup skipped|ownership marker changed/i);
  }
  assert.equal(
    readFileSync(
      path.join(draftDirectory(markerTamperRoot), DRAFT_RESERVATION_FILE_NAME),
      'utf8',
    ),
    'tampered-foreign-token',
  );
  assert.equal(
    existsSync(path.join(draftDirectory(markerTamperRoot), 'project.json')),
    true,
  );
  assert.equal(
    existsSync(path.join(draftDirectory(markerTamperRoot), 'script.json')),
    true,
  );
  assert.equal(
    existsSync(path.join(draftDirectory(markerTamperRoot), 'draft.json')),
    false,
  );
  assert.deepEqual(
    snapshotTree(draftDirectory(markerTamperRoot, 'other-project')),
    siblingSnapshot,
  );
  const markerTamperedInspection = inspectDraft(
    markerTamperRoot,
    PROJECT_SLUG,
  );
  assert.equal(markerTamperedInspection.valid, false);
  if (!markerTamperedInspection.valid) {
    assert.match(
      markerTamperedInspection.errors.join('\n'),
      /incomplete|reservation marker/i,
    );
  }

  const nonRegularMarkerRoot = createTempRoot(t);
  const outsideMarker = path.join(nonRegularMarkerRoot, 'outside-marker.txt');
  const markerState: {action: 'symlink' | 'directory'} = {action: 'directory'};
  let capturedMarkerToken = '';
  const nonRegularMarkerDraft = withScriptJsonSideEffect(
    createValidationFailingDraft(sampleDraft()),
    () => {
      const markerPath = path.join(
        draftDirectory(nonRegularMarkerRoot),
        DRAFT_RESERVATION_FILE_NAME,
      );
      const markerToken = readFileSync(markerPath, 'utf8');
      capturedMarkerToken = markerToken;
      writeFileSync(outsideMarker, markerToken, 'utf8');
      unlinkSync(markerPath);
      if (tryCreateFileLink(outsideMarker, markerPath)) {
        markerState.action = 'symlink';
      } else {
        mkdirSync(markerPath);
        markerState.action = 'directory';
      }
    },
  );
  const nonRegularResult = saveDraft(
    nonRegularMarkerRoot,
    nonRegularMarkerDraft,
  );
  assert.equal(nonRegularResult.valid, false);
  if (!nonRegularResult.valid) {
    assert.match(
      nonRegularResult.errors.join('\n'),
      /Cleanup skipped|symbolic link|regular file/i,
    );
  }
  const replacedMarkerPath = path.join(
    draftDirectory(nonRegularMarkerRoot),
    DRAFT_RESERVATION_FILE_NAME,
  );
  if (markerState.action === 'symlink') {
    assert.equal(lstatSync(replacedMarkerPath).isSymbolicLink(), true);
  } else {
    assert.equal(lstatSync(replacedMarkerPath).isDirectory(), true);
  }
  assert.ok(capturedMarkerToken.length > 0);
  assert.equal(readFileSync(outsideMarker, 'utf8'), capturedMarkerToken);
  assert.equal(
    existsSync(path.join(draftDirectory(nonRegularMarkerRoot), 'project.json')),
    true,
  );
  const nonRegularInspection = inspectDraft(
    nonRegularMarkerRoot,
    PROJECT_SLUG,
  );
  assert.equal(nonRegularInspection.valid, false);

  const foreignFileRoot = createTempRoot(t);
  assert.equal(saveDraft(foreignFileRoot, sibling).valid, true);
  const foreignSiblingSnapshot = snapshotTree(
    draftDirectory(foreignFileRoot, 'other-project'),
  );
  const foreignFileDraft = withScriptJsonSideEffect(
    createValidationFailingDraft(sampleDraft()),
    () => {
      writeFileSync(
        path.join(draftDirectory(foreignFileRoot), 'foreign.txt'),
        'foreign-content-must-survive',
        'utf8',
      );
    },
  );
  const foreignFileResult = saveDraft(foreignFileRoot, foreignFileDraft);
  assert.equal(foreignFileResult.valid, false);
  if (!foreignFileResult.valid) {
    assert.match(
      foreignFileResult.errors.join('\n'),
      /Cleanup could not finalize|unexpected or missing entries/i,
    );
  }
  const foreignFileDirectory = draftDirectory(foreignFileRoot);
  assert.equal(
    readFileSync(path.join(foreignFileDirectory, 'foreign.txt'), 'utf8'),
    'foreign-content-must-survive',
  );
  assert.equal(
    existsSync(path.join(foreignFileDirectory, DRAFT_RESERVATION_FILE_NAME)),
    true,
  );
  assert.equal(
    existsSync(path.join(foreignFileDirectory, 'project.json')),
    false,
  );
  assert.equal(
    existsSync(path.join(foreignFileDirectory, 'script.json')),
    false,
  );
  assert.deepEqual(
    snapshotTree(draftDirectory(foreignFileRoot, 'other-project')),
    foreignSiblingSnapshot,
  );
  const foreignInspection = inspectDraft(foreignFileRoot, PROJECT_SLUG);
  assert.equal(foreignInspection.valid, false);
  if (!foreignInspection.valid) {
    const errors = foreignInspection.errors.join('\n');
    assert.match(errors, /incomplete|reservation marker/i);
    assert.match(errors, /Unexpected file in draft directory\./);
    assert.equal(errors.includes('foreign.txt'), false);
  }

  const replacedOwnedFileRoot = createTempRoot(t);
  const replacedOwnedDraft = withScriptJsonSideEffect(
    createValidationFailingDraft(sampleDraft()),
    () => {
      const projectPath = path.join(
        draftDirectory(replacedOwnedFileRoot),
        'project.json',
      );
      unlinkSync(projectPath);
      mkdirSync(projectPath);
    },
  );
  const replacedOwnedResult = saveDraft(
    replacedOwnedFileRoot,
    replacedOwnedDraft,
  );
  assert.equal(replacedOwnedResult.valid, false);
  if (!replacedOwnedResult.valid) {
    assert.match(
      replacedOwnedResult.errors.join('\n'),
      /Cleanup stopped before removing "project\.json"|regular file/i,
    );
  }
  assert.equal(
    lstatSync(path.join(draftDirectory(replacedOwnedFileRoot), 'project.json'))
      .isDirectory(),
    true,
  );
  assert.equal(
    existsSync(path.join(draftDirectory(replacedOwnedFileRoot), 'script.json')),
    true,
  );
  assert.equal(
    existsSync(
      path.join(
        draftDirectory(replacedOwnedFileRoot),
        DRAFT_RESERVATION_FILE_NAME,
      ),
    ),
    true,
  );
  assert.equal(
    existsSync(path.join(draftDirectory(replacedOwnedFileRoot), 'draft.json')),
    false,
  );
  const replacedOwnedInspection = inspectDraft(
    replacedOwnedFileRoot,
    PROJECT_SLUG,
  );
  assert.equal(replacedOwnedInspection.valid, false);
});

test('rejects traversal and unsafe slugs without creating or touching paths', (t) => {
  const tempRoot = createTempRoot(t);
  const sentinel = 'TRAVERSAL_SENTINEL_DO_NOT_LEAK';
  const sentinelDirectory = path.join(tempRoot, 'outside-sentinel');
  mkdirSync(sentinelDirectory, {recursive: true});
  writeFileSync(
    path.join(sentinelDirectory, 'secret.txt'),
    sentinel,
    'utf8',
  );
  const sentinelSnapshot = snapshotTree(sentinelDirectory);
  const draft = sampleDraft();

  const unsafeSlugs = [
    '',
    '.',
    '..',
    '../outside-sentinel',
    '../../outside-sentinel',
    'a/b',
    'a\\b',
    'C:escape',
    path.join(tempRoot, 'outside-sentinel'),
    ' Studio ',
    'Studio',
    'con',
    'nul',
    'com1',
    'bad\0slug',
    'bad\nslug',
  ];

  for (const slug of unsafeSlugs) {
    const inspection = inspectDraft(tempRoot, slug);
    assert.equal(inspection.valid, false, `inspect ${JSON.stringify(slug)}`);
    if (!inspection.valid) {
      const errors = inspection.errors.join('\n');
      assert.equal(errors, 'Invalid project draft slug.');
      assert.equal(errors.includes(sentinel), false);
    }

    const unsafeDraft: ProjectDraft = {
      ...draft,
      metadata: {...draft.metadata, slug},
    };
    const saveResult = saveDraft(tempRoot, unsafeDraft);
    assert.equal(saveResult.valid, false, `save ${JSON.stringify(slug)}`);
    if (!saveResult.valid) {
      const errors = saveResult.errors.join('\n');
      assert.equal(errors, 'Invalid project draft slug.');
      assert.equal(errors.includes(sentinel), false);
    }
  }

  assert.equal(existsSync(path.join(tempRoot, 'out')), false);
  assert.deepEqual(snapshotTree(sentinelDirectory), sentinelSnapshot);
});

test('hides unexpected entry filenames and temporary tokens from errors and CLI output', (t) => {
  const inspectAndCli = (
    rootDir: string,
  ): {errors: string; cliOutput: string} => {
    const inspection = inspectDraft(rootDir, PROJECT_SLUG);
    assert.equal(inspection.valid, false);
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = runInspectDraftCli([PROJECT_SLUG], {
      rootDir,
      print: (message) => stdout.push(message),
      printError: (message) => stderr.push(message),
    });
    assert.equal(exitCode, 1);
    assert.deepEqual(stdout, []);
    return {
      errors: inspection.valid ? '' : inspection.errors.join('\n'),
      cliOutput: stderr.join('\n'),
    };
  };

  const fileRoot = createTempRoot(t);
  assert.equal(saveDraft(fileRoot, sampleDraft()).valid, true);
  const fileSentinel = 'TOP_SECRET_FILENAME_FILE.txt';
  const unexpectedFile = path.join(draftDirectory(fileRoot), fileSentinel);
  writeFileSync(unexpectedFile, 'unexpected file content', 'utf8');
  const fileResult = inspectAndCli(fileRoot);
  assert.match(fileResult.errors, /Unexpected file in draft directory\./);
  assert.match(fileResult.cliOutput, /Unexpected file in draft directory\./);
  assert.equal(fileResult.errors.includes(fileSentinel), false);
  assert.equal(fileResult.cliOutput.includes(fileSentinel), false);
  assert.equal(
    readFileSync(unexpectedFile, 'utf8'),
    'unexpected file content',
  );

  const directoryRoot = createTempRoot(t);
  assert.equal(saveDraft(directoryRoot, sampleDraft()).valid, true);
  const directorySentinel = 'TOP_SECRET_FILENAME_DIR';
  const unexpectedDirectory = path.join(
    draftDirectory(directoryRoot),
    directorySentinel,
  );
  mkdirSync(unexpectedDirectory);
  const directoryResult = inspectAndCli(directoryRoot);
  assert.match(
    directoryResult.errors,
    /Unexpected directory in draft directory\./,
  );
  assert.match(
    directoryResult.cliOutput,
    /Unexpected directory in draft directory\./,
  );
  assert.equal(directoryResult.errors.includes(directorySentinel), false);
  assert.equal(directoryResult.cliOutput.includes(directorySentinel), false);
  assert.equal(lstatSync(unexpectedDirectory).isDirectory(), true);

  const linkRoot = createTempRoot(t);
  assert.equal(saveDraft(linkRoot, sampleDraft()).valid, true);
  const linkSentinel = 'TOP_SECRET_FILENAME_LINK';
  const targetFile = path.join(linkRoot, 'link-target-file');
  writeFileSync(targetFile, 'target', 'utf8');
  const targetDirectory = path.join(linkRoot, 'link-target-directory');
  mkdirSync(targetDirectory);
  const unexpectedLink = path.join(
    draftDirectory(linkRoot),
    linkSentinel,
  );
  const linkCreated =
    tryCreateFileLink(targetFile, unexpectedLink) ||
    tryCreateDirectoryLink(targetDirectory, unexpectedLink);
  if (linkCreated) {
    const linkResult = inspectAndCli(linkRoot);
    assert.match(
      linkResult.errors,
      /Unexpected symbolic link in draft directory\./,
    );
    assert.match(
      linkResult.cliOutput,
      /Unexpected symbolic link in draft directory\./,
    );
    assert.equal(linkResult.errors.includes(linkSentinel), false);
    assert.equal(linkResult.cliOutput.includes(linkSentinel), false);
    assert.equal(lstatSync(unexpectedLink).isSymbolicLink(), true);
  } else {
    t.diagnostic(
      'symlink/junction creation unavailable for unexpected-entry test',
    );
  }

  const tempRoot = createTempRoot(t);
  assert.equal(saveDraft(tempRoot, sampleDraft()).valid, true);
  const tokenSentinel = 'TOP_SECRET_TOKEN_987654321';
  const temporaryName = `.tmp-project.json.${tokenSentinel}`;
  const temporaryPath = path.join(
    draftDirectory(tempRoot),
    temporaryName,
  );
  writeFileSync(temporaryPath, 'interrupted temp content', 'utf8');
  const tempResult = inspectAndCli(tempRoot);
  assert.match(tempResult.errors, /Unexpected file in draft directory\./);
  assert.match(tempResult.cliOutput, /Unexpected file in draft directory\./);
  assert.equal(tempResult.errors.includes(tokenSentinel), false);
  assert.equal(tempResult.errors.includes(temporaryName), false);
  assert.equal(tempResult.cliOutput.includes(tokenSentinel), false);
  assert.equal(tempResult.cliOutput.includes(temporaryName), false);
  assert.equal(
    readFileSync(temporaryPath, 'utf8'),
    'interrupted temp content',
  );
});

test('rejects symlinked storage directories and files without following them', (t) => {
  const sentinel = 'SYMLINK_SENTINEL_DO_NOT_FOLLOW';
  const draft = sampleDraft();
  let createdAnyLink = false;

  const linkCases: Array<{
    name: string;
    setup: (root: string, outside: string) => string;
  }> = [
    {
      name: 'out directory',
      setup: (root, outside) => {
        const linkPath = path.join(root, 'out');
        return tryCreateDirectoryLink(outside, linkPath) ? linkPath : '';
      },
    },
    {
      name: 'out/drafts directory',
      setup: (root, outside) => {
        mkdirSync(path.join(root, 'out'), {recursive: true});
        const linkPath = path.join(root, 'out', 'drafts');
        return tryCreateDirectoryLink(outside, linkPath) ? linkPath : '';
      },
    },
    {
      name: 'draft directory',
      setup: (root, outside) => {
        mkdirSync(path.join(root, 'out', 'drafts'), {recursive: true});
        const linkPath = path.join(root, 'out', 'drafts', PROJECT_SLUG);
        return tryCreateDirectoryLink(outside, linkPath) ? linkPath : '';
      },
    },
  ];

  for (const linkCase of linkCases) {
    const tempRoot = createTempRoot(t);
    const outsideDirectory = path.join(tempRoot, 'outside-dir');
    mkdirSync(outsideDirectory, {recursive: true});
    writeFileSync(
      path.join(outsideDirectory, 'sentinel.txt'),
      sentinel,
      'utf8',
    );
    const linkPath = linkCase.setup(tempRoot, outsideDirectory);
    if (!linkPath) {
      t.diagnostic(`directory link creation unavailable for ${linkCase.name}`);
      continue;
    }
    createdAnyLink = true;
    const outsideSnapshot = snapshotTree(outsideDirectory);

    const inspection = inspectDraft(tempRoot, PROJECT_SLUG);
    assert.equal(inspection.valid, false, linkCase.name);
    if (!inspection.valid) {
      const errors = inspection.errors.join('\n');
      assert.match(errors, /symbolic link|resolves outside/i, linkCase.name);
      assert.equal(errors.includes(sentinel), false, linkCase.name);
    }
    assert.deepEqual(snapshotTree(outsideDirectory), outsideSnapshot);

    const saveResult = saveDraft(tempRoot, draft);
    assert.equal(saveResult.valid, false, linkCase.name);
    if (!saveResult.valid) {
      const errors = saveResult.errors.join('\n');
      assert.match(
        errors,
        /symbolic link|resolves outside|already exists|overwrite/i,
        linkCase.name,
      );
      assert.equal(errors.includes(sentinel), false, linkCase.name);
    }
    assert.deepEqual(snapshotTree(outsideDirectory), outsideSnapshot);
  }

  const fileLinkRoot = createTempRoot(t);
  assert.equal(saveDraft(fileLinkRoot, draft).valid, true);
  const outsideFile = path.join(fileLinkRoot, 'outside-secret.json');
  writeFileSync(outsideFile, sentinel, 'utf8');
  const projectPath = path.join(
    draftDirectory(fileLinkRoot),
    'project.json',
  );
  unlinkSync(projectPath);
  if (tryCreateFileLink(outsideFile, projectPath)) {
    createdAnyLink = true;
    const inspection = inspectDraft(fileLinkRoot, PROJECT_SLUG);
    assert.equal(inspection.valid, false);
    if (!inspection.valid) {
      const errors = inspection.errors.join('\n');
      assert.match(errors, /symbolic link/i);
      assert.equal(errors.includes(sentinel), false);
    }
    assert.equal(readFileSync(outsideFile, 'utf8'), sentinel);
  } else {
    t.diagnostic('file symlink creation unavailable on this system');
  }

  if (!createdAnyLink) {
    t.skip('symlink and junction creation unavailable on this system');
  }
});

test('fails atomically, cleans up owned resources only, and never auto-deletes foreign reservations', (t) => {
  const tempRoot = createTempRoot(t);
  const siblingDraft = draftForSlug('other-project');
  assert.equal(saveDraft(tempRoot, siblingDraft).valid, true);
  const siblingSnapshot = snapshotTree(draftDirectory(tempRoot, 'other-project'));

  const invalidDraft = createValidationFailingDraft(sampleDraft());
  const failedSave = saveDraft(tempRoot, invalidDraft);
  assert.equal(failedSave.valid, false);
  if (!failedSave.valid) {
    assert.match(
      failedSave.errors.join('\n'),
      /durationInFrames|Draft validation failed/i,
    );
  }
  assert.equal(existsSync(draftDirectory(tempRoot)), false);
  assert.deepEqual(
    snapshotTree(draftDirectory(tempRoot, 'other-project')),
    siblingSnapshot,
  );
  const draftsRoot = path.join(tempRoot, 'out', 'drafts');
  assert.deepEqual(sortedEntryNames(draftsRoot), ['other-project']);
  for (const entry of readdirSync(draftsRoot)) {
    assert.equal(entry.startsWith('.tmp-'), false);
  }

  const obstacleRoot = createTempRoot(t);
  mkdirSync(path.join(obstacleRoot, 'out'), {recursive: true});
  const draftsObstacle = path.join(obstacleRoot, 'out', 'drafts');
  writeFileSync(draftsObstacle, 'drafts-path-file-sentinel', 'utf8');
  const obstacleSave = saveDraft(obstacleRoot, sampleDraft());
  assert.equal(obstacleSave.valid, false);
  if (!obstacleSave.valid) {
    assert.match(obstacleSave.errors.join('\n'), /must be a directory/i);
  }
  assert.equal(readFileSync(draftsObstacle, 'utf8'), 'drafts-path-file-sentinel');

  const staleRoot = createTempRoot(t);
  const staleDirectory = draftDirectory(staleRoot);
  mkdirSync(staleDirectory, {recursive: true});
  const staleMarker = path.join(staleDirectory, DRAFT_RESERVATION_FILE_NAME);
  const staleProject = path.join(staleDirectory, 'project.json');
  writeFileSync(staleMarker, 'foreign-owner-token', 'utf8');
  writeFileSync(staleProject, 'foreign-partial-project', 'utf8');
  const staleSnapshot = snapshotTree(staleDirectory);

  const duplicateSave = saveDraft(staleRoot, sampleDraft());
  assert.equal(duplicateSave.valid, false);
  if (!duplicateSave.valid) {
    assert.match(duplicateSave.errors.join('\n'), /already exists|overwrite/i);
  }
  assert.deepEqual(snapshotTree(staleDirectory), staleSnapshot);

  const staleInspection = inspectDraft(staleRoot, PROJECT_SLUG);
  assert.equal(staleInspection.valid, false);
  if (!staleInspection.valid) {
    assert.match(staleInspection.errors.join('\n'), /incomplete|reservation marker/i);
  }
  assert.deepEqual(snapshotTree(staleDirectory), staleSnapshot);
});

test('inspection is read-only and does not create directories or modify project state', (t) => {
  const tempRoot = createTempRoot(t);
  mkdirSync(path.join(tempRoot, 'projects', 'sample'), {recursive: true});
  writeFileSync(
    path.join(tempRoot, 'projects', 'sample', 'project.json'),
    '{"sentinel":"project-state"}',
    'utf8',
  );
  mkdirSync(path.join(tempRoot, 'src', 'registry'), {recursive: true});
  writeFileSync(
    path.join(tempRoot, 'src', 'registry', 'projects.generated.ts'),
    'export const generated = "sentinel";\n',
    'utf8',
  );
  assert.equal(saveDraft(tempRoot, sampleDraft()).valid, true);

  const brokenDirectory = draftDirectory(tempRoot, 'broken-draft');
  mkdirSync(brokenDirectory, {recursive: true});
  writeFileSync(
    path.join(brokenDirectory, DRAFT_RESERVATION_FILE_NAME),
    'foreign-token',
    'utf8',
  );
  writeFileSync(path.join(brokenDirectory, 'project.json'), '{bad', 'utf8');

  const before = snapshotTree(tempRoot);
  const validInspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(validInspection.valid, true);
  const missingInspection = inspectDraft(tempRoot, 'missing-draft');
  assert.equal(missingInspection.valid, false);
  const brokenInspection = inspectDraft(tempRoot, 'broken-draft');
  assert.equal(brokenInspection.valid, false);
  assert.deepEqual(snapshotTree(tempRoot), before);

  const freshRoot = createTempRoot(t);
  const freshBefore = snapshotTree(freshRoot);
  const noStorageInspection = inspectDraft(freshRoot, PROJECT_SLUG);
  assert.equal(noStorageInspection.valid, false);
  if (!noStorageInspection.valid) {
    assert.match(noStorageInspection.errors.join('\n'), /does not exist/i);
  }
  assert.equal(existsSync(path.join(freshRoot, 'out')), false);
  assert.deepEqual(snapshotTree(freshRoot), freshBefore);
});

test('inspect CLI prints concise diagnostics and returns proper exit codes', (t) => {
  const tempRoot = createTempRoot(t);
  const draft = sampleDraft();
  assert.equal(saveDraft(tempRoot, draft).valid, true);

  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCode = runInspectDraftCli([PROJECT_SLUG], {
    rootDir: tempRoot,
    print: (message) => stdout.push(message),
    printError: (message) => stderr.push(message),
  });
  assert.equal(exitCode, 0);
  const joinedOut = stdout.join('\n');
  assert.match(joinedOut, /Draft inspection passed for "studio-intro"/);
  assert.match(joinedOut, /out\/drafts\/studio-intro/);
  assert.match(joinedOut, new RegExp(draft.draftId));
  assert.match(joinedOut, /title: Reusable Scenes, Repeatable Videos/);
  assert.match(joinedOut, /template: explainer/);
  assert.match(joinedOut, /style: cinematic-dark/);
  assert.match(joinedOut, /compositionId: StudioIntro/);
  assert.match(joinedOut, /4 scenes, 720 frames, 24\.0s at 30 fps/);
  assert.equal(
    joinedOut.includes(
      '- hook | component=hook | slot=hook | title=Hook | durationInFrames=150',
    ),
    true,
  );
  assert.equal(
    joinedOut.includes(
      '- problem-stats | component=statistics | slot=problem | title=Problem | durationInFrames=180',
    ),
    true,
  );
  assert.equal(
    joinedOut.includes(
      '- solution-comparison | component=comparison | slot=solution | title=Solution | durationInFrames=240',
    ),
    true,
  );
  assert.equal(
    joinedOut.includes(
      '- cta | component=cta | slot=cta | title=Call to Action | durationInFrames=150',
    ),
    true,
  );
  assert.equal(joinedOut.includes('"projectSlug"'), false);
  assert.deepEqual(stderr, []);

  const missingOut: string[] = [];
  const missingErr: string[] = [];
  const missingExit = runInspectDraftCli(['missing-draft'], {
    rootDir: tempRoot,
    print: (message) => missingOut.push(message),
    printError: (message) => missingErr.push(message),
  });
  assert.equal(missingExit, 1);
  assert.deepEqual(missingOut, []);
  assert.match(missingErr.join('\n'), /Draft inspection failed for "missing-draft"/);
  assert.match(missingErr.join('\n'), /does not exist/i);

  const malformedRoot = createTempRoot(t);
  assert.equal(saveDraft(malformedRoot, draft).valid, true);
  const secretSentinel = 'TOP_SECRET';
  writeStoredFiles(malformedRoot, {
    'project.json': `${secretSentinel} not valid JSON`,
  });
  const malformedOut: string[] = [];
  const malformedErr: string[] = [];
  const malformedExit = runInspectDraftCli([PROJECT_SLUG], {
    rootDir: malformedRoot,
    print: (message) => malformedOut.push(message),
    printError: (message) => malformedErr.push(message),
  });
  assert.equal(malformedExit, 1);
  assert.deepEqual(malformedOut, []);
  const malformedCliOutput = malformedErr.join('\n');
  assert.match(malformedCliOutput, /project\.json: invalid JSON\./);
  assert.equal(malformedCliOutput.includes(secretSentinel), false);

  const controlOut: string[] = [];
  const controlErr: string[] = [];
  const controlSlug = 'bad\nslug\u001b[31m';
  const controlExit = runInspectDraftCli([controlSlug], {
    rootDir: tempRoot,
    print: (message) => controlOut.push(message),
    printError: (message) => controlErr.push(message),
  });
  assert.equal(controlExit, 1);
  assert.deepEqual(controlOut, []);
  const controlOutput = controlErr.join('\n');
  assert.match(controlOutput, /\\u000a/);
  assert.match(controlOutput, /\\u001b/);
  for (const line of controlErr) {
    assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(line), false);
  }

  const usageOut: string[] = [];
  const usageErr: string[] = [];
  assert.equal(
    runInspectDraftCli([], {
      rootDir: tempRoot,
      print: (message) => usageOut.push(message),
      printError: (message) => usageErr.push(message),
    }),
    1,
  );
  assert.match(usageErr.join('\n'), /Usage: npm run inspect-draft -- <project-slug>/);
  usageErr.length = 0;
  assert.equal(
    runInspectDraftCli([PROJECT_SLUG, 'extra'], {
      rootDir: tempRoot,
      print: (message) => usageOut.push(message),
      printError: (message) => usageErr.push(message),
    }),
    1,
  );
  assert.match(usageErr.join('\n'), /Usage: npm run inspect-draft -- <project-slug>/);
});

test('concurrent saves for the same slug never overwrite each other', async (t) => {
  const tempRoot = createTempRoot(t);
  const draftA = draftForSlugTitle(
    PROJECT_SLUG,
    'Concurrent Draft Alpha',
  );
  const draftB = draftForSlugTitle(
    PROJECT_SLUG,
    'Concurrent Draft Beta',
  );
  const fixtureA = path.join(tempRoot, 'draft-fixture-a.json');
  const fixtureB = path.join(tempRoot, 'draft-fixture-b.json');
  writeFileSync(fixtureA, JSON.stringify(draftA), 'utf8');
  writeFileSync(fixtureB, JSON.stringify(draftB), 'utf8');

  const preloadPath = path.join(tempRoot, 'draft-barrier-preload.mjs');
  writeFileSync(
    preloadPath,
    [
      "import fs from 'node:fs';",
      "import {syncBuiltinESMExports} from 'node:module';",
      'const originalMkdirSync = fs.mkdirSync;',
      'const sleeper = new Int32Array(new SharedArrayBuffer(4));',
      'fs.mkdirSync = function patchedMkdirSync(target, ...args) {',
      "  const normalized = String(target).replace(/\\\\/g, '/');",
      "  if (normalized.endsWith('/out/drafts/studio-intro')) {",
      '    const ready = process.env.DRAFT_TEST_READY;',
      '    const release = process.env.DRAFT_TEST_RELEASE;',
      '    if (ready && release) {',
      "      fs.writeFileSync(ready, 'ready', 'utf8');",
      '      const deadline = Date.now() + 15000;',
      '      while (!fs.existsSync(release)) {',
      "        if (Date.now() > deadline) throw new Error('draft barrier timeout');",
      '        Atomics.wait(sleeper, 0, 0, 5);',
      '      }',
      '    }',
      '  }',
      '  return originalMkdirSync.call(this, target, ...args);',
      '};',
      'syncBuiltinESMExports();',
      '',
    ].join('\n'),
    'utf8',
  );
  const preloadUrl = pathToFileURL(preloadPath).href;

  const storageModuleUrl = pathToFileURL(
    path.join(repoRoot, 'scripts', 'lib', 'ai', 'draft-storage.ts'),
  ).href;
  const childCode = [
    "import {readFileSync} from 'node:fs';",
    `import {saveDraft} from ${JSON.stringify(storageModuleUrl)};`,
    "const draft = JSON.parse(readFileSync(process.env.DRAFT_TEST_FIXTURE, 'utf8'));",
    'const result = saveDraft(process.env.DRAFT_TEST_ROOT, draft);',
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
    fixturePath: string,
    readyPath: string,
    releasePath: string,
  ): Promise<{
    status: number | null;
    stdout: string;
    stderr: string;
  }> => {
    const childEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      DRAFT_TEST_ROOT: tempRoot,
      DRAFT_TEST_FIXTURE: fixturePath,
      DRAFT_TEST_READY: readyPath,
      DRAFT_TEST_RELEASE: releasePath,
    };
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
          env: childEnv,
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

  const readyA = path.join(tempRoot, 'ready-a');
  const readyB = path.join(tempRoot, 'ready-b');
  const releasePath = path.join(tempRoot, 'release');
  const firstPromise = runChild(fixtureA, readyA, releasePath);
  const secondPromise = runChild(fixtureB, readyB, releasePath);
  await Promise.all([
    waitForFile(readyA, 15000),
    waitForFile(readyB, 15000),
  ]);
  writeFileSync(releasePath, 'release', 'utf8');
  const [first, second] = await Promise.all([firstPromise, secondPromise]);

  for (const childResult of [first, second]) {
    assert.equal(
      childResult.stderr,
      '',
      `child stderr: ${childResult.stderr}`,
    );
    assert.ok(
      childResult.status === 0 || childResult.status === 2,
      `unexpected child status ${String(childResult.status)}`,
    );
  }
  const results = [first, second].map(
    (childResult, index) => {
      const parsed = JSON.parse(childResult.stdout) as {
        valid: boolean;
        errors?: string[];
      };
      assert.equal(
        childResult.status,
        parsed.valid ? 0 : 2,
        `status/result mismatch for child ${String(index)}`,
      );
      return parsed;
    },
  );
  assert.equal(results.filter((result) => result.valid).length, 1);
  assert.equal(results.filter((result) => !result.valid).length, 1);
  const winnerIndex = results.findIndex((result) => result.valid);
  assert.ok(winnerIndex === 0 || winnerIndex === 1);
  const winnerDraft = winnerIndex === 0 ? draftA : draftB;
  const failed = results.find((result) => !result.valid);
  assert.ok(failed);
  assert.match((failed.errors ?? []).join('\n'), /already exists|overwrite/i);

  assert.deepEqual(readStoredFiles(tempRoot), storedFileContents(winnerDraft));
  assert.deepEqual(sortedEntryNames(draftDirectory(tempRoot)), [
    'draft.json',
    'project.json',
    'script.json',
  ]);
  const inspection = inspectDraft(tempRoot, PROJECT_SLUG);
  assert.equal(inspection.valid, true);
  if (inspection.valid) {
    assert.deepEqual(inspection.draft, winnerDraft);
  }
});
