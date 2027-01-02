import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import type {StudioDocumentContent} from '../studio/shared/studio-document';
import {
  calculateStudioRenderMetadata,
  getStudioExportDimensions,
  STUDIO_RENDER_COMPOSITION_ID,
} from '../studio/shared/studio-render';
import {
  buildStudioRenderRemotionArgs,
  StudioRenderJobManager,
  type StudioExportExecutor,
  type StudioExportExecutorContext,
  type StudioExportSnapshotResult,
} from '../studio/server/render-jobs';
import {startStudioServer, type StudioServer} from '../studio/server/server';

const SLUG = 'export-fixture';

const createDocument = (projectSlug = SLUG): StudioDocumentContent => ({
  schemaVersion: 1,
  kind: 'studio-document',
  projectSlug,
  durationInFrames: 120,
  scenes: [
    {
      id: 'scene-title',
      component: 'title',
      slot: 'hook',
      title: 'Title',
      durationInFrames: 120,
      props: {
        eyebrow: 'STUDIO',
        title: 'Studio export',
        subtitle: 'Rendered from studio.json',
      },
    },
  ],
  tracks: [
    {
      id: 'track_video',
      kind: 'video',
      name: 'Main video',
      order: 0,
      locked: false,
      hidden: false,
      muted: false,
    },
  ],
  clips: [
    {
      id: 'clip_title',
      trackId: 'track_video',
      kind: 'scene',
      refId: 'scene-title',
      startFrame: 0,
      durationInFrames: 120,
      sourceStartFrame: 0,
    },
  ],
  overlays: [],
  transitions: [],
  audio: [],
});

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-render-jobs-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  return tempRoot;
};

const createSnapshotReader = (
  documents: Readonly<Record<string, StudioDocumentContent>> = {[SLUG]: createDocument()},
): ((slug: string) => Promise<StudioExportSnapshotResult>) => {
  return async (slug: string) => {
    const document = documents[slug];
    if (document === undefined) {
      return {
        ok: false,
        code: 'STUDIO_DOCUMENT_NOT_FOUND',
        message: 'Save a Studio document before starting an export.',
        status: 404,
      };
    }
    return {ok: true, document, revision: 3, hash: 'a'.repeat(64)};
  };
};

type FakeExecution = {
  readonly context: StudioExportExecutorContext;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
  cancelled: boolean;
};

const createFakeExecutor = (): {
  readonly executor: StudioExportExecutor;
  readonly calls: FakeExecution[];
  readonly complete: (index: number, writeOutput?: boolean) => void;
  readonly fail: (index: number, message: string) => void;
} => {
  const calls: FakeExecution[] = [];
  const executor: StudioExportExecutor = (context) => {
    let resolvePromise: (() => void) | undefined;
    let rejectPromise: ((error: Error) => void) | undefined;
    const promise = new Promise<void>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    const record: FakeExecution = {
      context,
      resolve: () => resolvePromise?.(),
      reject: (error) => rejectPromise?.(error),
      cancelled: false,
    };
    calls.push(record);
    return {
      promise,
      cancel: () => {
        record.cancelled = true;
        rejectPromise?.(new Error('cancelled'));
      },
    };
  };
  return {
    executor,
    calls,
    complete: (index, writeOutput = true) => {
      const call = calls[index];
      if (call === undefined) {
        throw new Error(`Missing executor call ${index}`);
      }
      if (writeOutput) {
        mkdirSync(path.dirname(call.context.finalOutputPath), {recursive: true});
        writeFileSync(call.context.finalOutputPath, Buffer.from('mp4-data'));
      }
      call.resolve();
    },
    fail: (index, message) => {
      calls[index]?.reject(new Error(message));
    },
  };
};

const waitFor = async (
  predicate: () => boolean,
  message: string,
): Promise<void> => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(message);
};

test('render dimensions and metadata cover all export presets', () => {
  assert.deepEqual(getStudioExportDimensions('1080p', '16:9'), {
    width: 1920,
    height: 1080,
  });
  assert.deepEqual(getStudioExportDimensions('720p', '16:9'), {
    width: 1280,
    height: 720,
  });
  assert.deepEqual(getStudioExportDimensions('1080p', '9:16'), {
    width: 1080,
    height: 1920,
  });
  assert.deepEqual(getStudioExportDimensions('720p', '9:16'), {
    width: 720,
    height: 1280,
  });
  assert.deepEqual(getStudioExportDimensions('1080p', '1:1'), {
    width: 1080,
    height: 1080,
  });
  assert.deepEqual(getStudioExportDimensions('720p', '1:1'), {
    width: 720,
    height: 720,
  });
  assert.deepEqual(
    calculateStudioRenderMetadata({
      projectSlug: SLUG,
      studioDocument: createDocument(),
      width: 1280,
      height: 720,
      fps: 24,
    }),
    {durationInFrames: 120, fps: 24, width: 1280, height: 720},
  );
  assert.equal(STUDIO_RENDER_COMPOSITION_ID, 'StudioDocument');
  const virtualRoot = path.resolve('virtual-repo-root');
  const args = buildStudioRenderRemotionArgs(
    virtualRoot,
    path.join(virtualRoot, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'),
    path.join(virtualRoot, 'out', 'studio-render-jobs', 'work', 'job-1', 'props.json'),
    path.join(virtualRoot, 'out', 'studio-render-jobs', 'work', 'job-1', 'render.mp4'),
  );
  assert.deepEqual(args.slice(1), [
    'render',
    'src/index.ts',
    'StudioDocument',
    'out/studio-render-jobs/work/job-1/render.mp4',
    '--props=out/studio-render-jobs/work/job-1/props.json',
    '--concurrency=1',
    '--codec=h264',
    '--overwrite',
  ]);
  assert.equal(args.includes(';'), false);
});

test('export job lifecycle reports progress and persists completed history', async (t) => {
  const tempRoot = createTempRoot(t);
  const fake = createFakeExecutor();
  let jobCounter = 0;
  const manager = new StudioRenderJobManager({
    rootDir: tempRoot,
    executor: fake.executor,
    readStudioSnapshot: createSnapshotReader(),
    jobIdFactory: () => `job-${++jobCounter}`,
  });
  const created = await manager.createJob(SLUG, {
    resolution: '1080p',
    aspectRatio: '16:9',
    fps: 30,
  });
  assert.equal(created.ok, true);
  if (!created.ok) {
    return;
  }
  assert.equal(created.value.job.id, 'job-1');
  assert.equal(created.value.job.status, 'queued');

  await waitFor(() => fake.calls.length === 1, 'job did not start');
  const call = fake.calls[0];
  assert.ok(call);
  assert.equal(call.context.job.status, 'rendering');
  assert.equal(
    call.context.propsPath,
    path.join(tempRoot, 'out', 'studio-render-jobs', 'work', 'job-1', 'props.json'),
  );
  const props = JSON.parse(readFileSync(call.context.propsPath, 'utf8')) as {
    projectSlug: string;
    studioDocument: StudioDocumentContent;
    width: number;
    height: number;
    fps: number;
  };
  assert.equal(props.projectSlug, SLUG);
  assert.equal(props.width, 1920);
  assert.equal(props.height, 1080);
  assert.equal(props.fps, 30);
  assert.equal(props.studioDocument.scenes[0]?.id, 'scene-title');

  call.context.onProgress(45, 'Rendering 60/120 frames…');
  const rendering = manager.getJob(SLUG, 'job-1');
  assert.equal(rendering.ok, true);
  if (rendering.ok) {
    assert.equal(rendering.value.job.progressPercent, 45);
    assert.equal(rendering.value.job.status, 'rendering');
  }
  call.context.onPhase('postprocessing', 'Finalizing H.264 MP4 compatibility…');
  const post = manager.getJob(SLUG, 'job-1');
  assert.equal(post.ok, true);
  if (post.ok) {
    assert.equal(post.value.job.status, 'postprocessing');
    assert.equal(post.value.job.progressPercent, 92);
  }
  fake.complete(0);
  await waitFor(
    () => {
      const result = manager.getJob(SLUG, 'job-1');
      return result.ok && result.value.job.status === 'completed';
    },
    'job did not complete',
  );
  const completed = manager.getJob(SLUG, 'job-1');
  assert.equal(completed.ok, true);
  if (completed.ok) {
    assert.equal(completed.value.job.progressPercent, 100);
    assert.equal(
      completed.value.job.outputRelativePath,
      `out/studio-exports/${SLUG}/job-1.mp4`,
    );
    assert.equal(completed.value.job.outputSizeBytes, 8);
  }
  const file = manager.getCompletedExportFile(SLUG, 'job-1');
  assert.equal(file.ok, true);
  if (file.ok) {
    assert.equal(file.value.fileName, `${SLUG}-job-1.mp4`);
    assert.equal(file.value.sizeBytes, 8);
    assert.equal(existsSync(file.value.filePath), true);
  }
  assert.equal(
    existsSync(path.join(tempRoot, 'out', 'studio-render-jobs', 'work', 'job-1')),
    false,
  );

  const reloaded = new StudioRenderJobManager({
    rootDir: tempRoot,
    executor: fake.executor,
    readStudioSnapshot: createSnapshotReader(),
  });
  const list = reloaded.listJobs(SLUG);
  assert.equal(list.ok, true);
  if (list.ok) {
    assert.equal(list.value.jobs.length, 1);
    assert.equal(list.value.jobs[0]?.status, 'completed');
  }
  await manager.shutdown();

  assert.equal(
    lstatSync(
      path.join(tempRoot, 'out', 'studio-exports', SLUG, 'job-1.mp4'),
    ).isFile(),
    true,
  );
});

test('persistence failures during export updates are reported safely without failing rendering', async (t) => {
  const tempRoot = createTempRoot(t);
  const fake = createFakeExecutor();
  const errors: string[] = [];
  const secret = 'render-persistence-secret-4321';
  const manager = new StudioRenderJobManager({
    rootDir: tempRoot,
    executor: fake.executor,
    readStudioSnapshot: createSnapshotReader(),
    env: {STUDIO_RENDER_SECRET: secret},
    onError: (message) => errors.push(message),
    jobIdFactory: () => 'persist-1',
  });
  const created = await manager.createJob(SLUG, {
    resolution: '1080p',
    aspectRatio: '16:9',
    fps: 30,
  });
  assert.equal(created.ok, true);
  await waitFor(() => fake.calls.length === 1, 'job did not start');
  const call = fake.calls[0];
  assert.ok(call);

  const jobsDir = path.join(tempRoot, 'out', 'studio-render-jobs');
  rmSync(jobsDir, {recursive: true, force: true});
  writeFileSync(jobsDir, 'not-a-directory');

  call.context.onProgress(50, `Rendering with ${secret}`);
  const rendering = manager.getJob(SLUG, 'persist-1');
  assert.equal(rendering.ok, true);
  if (rendering.ok) {
    assert.equal(rendering.value.job.status, 'rendering');
    assert.equal(rendering.value.job.progressPercent, 50);
  }
  assert.ok(errors.length >= 1);
  const failures = manager.getPersistenceFailures();
  assert.ok(failures.length >= 1);
  for (const message of [...errors, ...failures.map((failure) => failure.message)]) {
    assert.equal(message.includes(secret), false);
    assert.equal(message.includes(tempRoot), false);
    assert.equal(/[A-Za-z]:[\\/]/.test(message), false);
  }

  fake.complete(0);
  await waitFor(
    () => {
      const result = manager.getJob(SLUG, 'persist-1');
      return result.ok && result.value.job.status === 'completed';
    },
    'job did not complete after persistence failure',
  );
  const completed = manager.getJob(SLUG, 'persist-1');
  assert.equal(completed.ok, true);
  if (completed.ok) {
    assert.equal(completed.value.job.outputRelativePath, `out/studio-exports/${SLUG}/persist-1.mp4`);
    assert.equal(completed.value.job.outputSizeBytes, 8);
  }
  const file = manager.getCompletedExportFile(SLUG, 'persist-1');
  assert.equal(file.ok, true);
  assert.ok(errors.length >= 2);
  assert.equal(
    existsSync(path.join(tempRoot, 'out', 'studio-exports', SLUG, 'persist-1.mp4')),
    true,
  );
  await manager.shutdown();
});

test('export validation rejects invalid configs, missing snapshots, and duplicate active jobs', async (t) => {
  const tempRoot = createTempRoot(t);
  const fake = createFakeExecutor();
  let jobCounter = 0;
  const manager = new StudioRenderJobManager({
    rootDir: tempRoot,
    executor: fake.executor,
    readStudioSnapshot: createSnapshotReader(),
    jobIdFactory: () => `safe-${++jobCounter}`,
  });
  for (const invalid of [
    {resolution: '4k', aspectRatio: '16:9', fps: 30},
    {resolution: '1080p', aspectRatio: '4:3', fps: 30},
    {resolution: '1080p', aspectRatio: '16:9', fps: 0},
    {resolution: '1080p', aspectRatio: '16:9', fps: 30.5},
    {resolution: '1080p', aspectRatio: '16:9', fps: 30, extra: true},
  ]) {
    const result = await manager.createJob(SLUG, invalid);
    assert.equal(result.ok, false, JSON.stringify(invalid));
    if (!result.ok) {
      assert.equal(result.status, 400);
      assert.equal(result.code, 'INVALID_EXPORT_CONFIG');
    }
  }
  const invalidSlug = await manager.createJob('../bad', {
    resolution: '1080p',
    aspectRatio: '16:9',
    fps: 30,
  });
  assert.equal(invalidSlug.ok, false);
  const missing = await manager.createJob('missing-project', {
    resolution: '1080p',
    aspectRatio: '16:9',
    fps: 30,
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.equal(missing.code, 'STUDIO_DOCUMENT_NOT_FOUND');
  }

  const first = await manager.createJob(SLUG, {
    resolution: '720p',
    aspectRatio: '9:16',
    fps: 24,
  });
  assert.equal(first.ok, true);
  const duplicate = await manager.createJob(SLUG, {
    resolution: '1080p',
    aspectRatio: '16:9',
    fps: 30,
  });
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) {
    assert.equal(duplicate.code, 'ACTIVE_EXPORT_JOB_EXISTS');
    assert.equal(duplicate.status, 409);
  }
  await waitFor(() => fake.calls.length === 1, 'first job did not start');
  fake.complete(0);
  await waitFor(
    () => {
      const result = manager.listJobs(SLUG);
      return result.ok && result.value.jobs[0]?.status === 'completed';
    },
    'first job did not complete',
  );
  const afterComplete = await manager.createJob(SLUG, {
    resolution: '1080p',
    aspectRatio: '1:1',
    fps: 60,
  });
  assert.equal(afterComplete.ok, true);
  if (afterComplete.ok) {
    await waitFor(() => fake.calls.length === 2, 'second job did not start');
    fake.complete(1);
    await waitFor(
      () => {
        const result = manager.getJob(SLUG, afterComplete.value.job.id);
        return result.ok && result.value.job.status === 'completed';
      },
      'second job did not complete',
    );
  }
  await manager.shutdown();
});

test('bounded concurrency queues across projects and cancellation handles queued and running jobs', async (t) => {
  const tempRoot = createTempRoot(t);
  const fake = createFakeExecutor();
  let counter = 0;
  const manager = new StudioRenderJobManager({
    rootDir: tempRoot,
    concurrency: 1,
    executor: fake.executor,
    readStudioSnapshot: createSnapshotReader({
      'slug-a': createDocument('slug-a'),
      'slug-b': createDocument('slug-b'),
    }),
    jobIdFactory: () => `queued-${++counter}`,
  });
  const a = await manager.createJob('slug-a', {
    resolution: '1080p',
    aspectRatio: '16:9',
    fps: 30,
  });
  const b = await manager.createJob('slug-b', {
    resolution: '720p',
    aspectRatio: '16:9',
    fps: 30,
  });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  await waitFor(() => fake.calls.length === 1, 'first job did not start');
  assert.equal(fake.calls[0]?.context.job.projectSlug, 'slug-a');
  const bStatus = b.ok ? manager.getJob('slug-b', b.value.job.id) : null;
  assert.equal(bStatus?.ok, true);
  if (bStatus?.ok) {
    assert.equal(bStatus.value.job.status, 'queued');
  }
  fake.complete(0);
  await waitFor(() => fake.calls.length === 2, 'queued job did not start after first completed');
  assert.equal(fake.calls[1]?.context.job.projectSlug, 'slug-b');

  const cancelledRunning = b.ok ? manager.cancelJob('slug-b', b.value.job.id) : null;
  assert.equal(cancelledRunning?.ok, true);
  if (cancelledRunning?.ok) {
    assert.equal(cancelledRunning.value.job.status, 'cancelled');
  }
  assert.equal(fake.calls[1]?.cancelled, true);
  await waitFor(
    () => {
      const status = b.ok ? manager.getJob('slug-b', b.value.job.id) : null;
      return status?.ok === true && status.value.job.status === 'cancelled';
    },
    'running job not cancelled',
  );

  const c = await manager.createJob('slug-a', {
    resolution: '720p',
    aspectRatio: '16:9',
    fps: 30,
  });
  assert.equal(c.ok, true);
  await waitFor(() => fake.calls.length === 3, 'third job did not start');
  const cancelQueued = await manager.createJob('slug-b', {
    resolution: '720p',
    aspectRatio: '16:9',
    fps: 30,
  });
  assert.equal(cancelQueued.ok, true);
  if (cancelQueued.ok) {
    const cancelled = manager.cancelJob('slug-b', cancelQueued.value.job.id);
    assert.equal(cancelled.ok, true);
    if (cancelled.ok) {
      assert.equal(cancelled.value.job.status, 'cancelled');
    }
  }
  fake.complete(2);
  await waitFor(
    () => {
      const status = c.ok ? manager.getJob('slug-a', c.value.job.id) : null;
      return status?.ok === true && status.value.job.status === 'completed';
    },
    'third job not completed',
  );
  assert.equal(fake.calls.length, 3);
  await manager.shutdown();
});

test('failed jobs sanitize errors and can be retried explicitly', async (t) => {
  const tempRoot = createTempRoot(t);
  const fake = createFakeExecutor();
  let counter = 0;
  const secret = 'render-secret-value-1234';
  const manager = new StudioRenderJobManager({
    rootDir: tempRoot,
    executor: fake.executor,
    readStudioSnapshot: createSnapshotReader(),
    env: {STUDIO_RENDER_SECRET: secret},
    jobIdFactory: () => `retry-${++counter}`,
  });
  const created = await manager.createJob(SLUG, {
    resolution: '1080p',
    aspectRatio: '9:16',
    fps: 30,
  });
  assert.equal(created.ok, true);
  await waitFor(() => fake.calls.length === 1, 'job did not start');
  fake.fail(0, `FFmpeg failed with ${secret}`);
  await waitFor(
    () => {
      const result = manager.getJob(SLUG, 'retry-1');
      return result.ok && result.value.job.status === 'failed';
    },
    'job did not fail',
  );
  const failed = manager.getJob(SLUG, 'retry-1');
  assert.equal(failed.ok, true);
  if (failed.ok) {
    assert.equal(failed.value.job.error?.includes(secret), false);
    assert.equal(failed.value.job.status, 'failed');
  }
  const retried = await manager.retryJob(SLUG, 'retry-1');
  assert.equal(retried.ok, true);
  if (!retried.ok) {
    await manager.shutdown();
    return;
  }
  assert.equal(retried.value.job.retryOfJobId, 'retry-1');
  assert.equal(retried.value.job.resolution, '1080p');
  assert.equal(retried.value.job.aspectRatio, '9:16');
  await waitFor(() => fake.calls.length === 2, 'retry job did not start');
  fake.complete(1);
  await waitFor(
    () => {
      const result = manager.getJob(SLUG, retried.value.job.id);
      return result.ok && result.value.job.status === 'completed';
    },
    'retry job did not complete',
  );
  const retryAgain = await manager.retryJob(SLUG, retried.value.job.id);
  assert.equal(retryAgain.ok, false);
  if (!retryAgain.ok) {
    assert.equal(retryAgain.code, 'INVALID_EXPORT_JOB_STATE');
  }
  const cancelCompleted = manager.cancelJob(SLUG, retried.value.job.id);
  assert.equal(cancelCompleted.ok, false);
  await manager.shutdown();
});

test('output and job identifier safety checks reject traversal and unsafe outputs', async (t) => {
  const tempRoot = createTempRoot(t);
  const fake = createFakeExecutor();
  const manager = new StudioRenderJobManager({
    rootDir: tempRoot,
    executor: fake.executor,
    readStudioSnapshot: createSnapshotReader(),
    jobIdFactory: () => '../escape',
  });
  const badId = await manager.createJob(SLUG, {
    resolution: '1080p',
    aspectRatio: '16:9',
    fps: 30,
  });
  assert.equal(badId.ok, false);
  if (!badId.ok) {
    assert.equal(badId.code, 'EXPORT_JOB_CREATE_FAILED');
  }
  assert.equal(
    manager.getJob(SLUG, '../escape').ok,
    false,
  );
  assert.equal(
    manager.getCompletedExportFile(SLUG, '../escape').ok,
    false,
  );

  const safeManager = new StudioRenderJobManager({
    rootDir: tempRoot,
    executor: fake.executor,
    readStudioSnapshot: createSnapshotReader(),
    jobIdFactory: () => 'safe-job',
  });
  const created = await safeManager.createJob(SLUG, {
    resolution: '720p',
    aspectRatio: '1:1',
    fps: 30,
  });
  assert.equal(created.ok, true);
  await waitFor(() => fake.calls.length === 1, 'safe job did not start');
  // Simulate a process that claims success without writing an output file.
  fake.calls[0]?.resolve();
  await waitFor(
    () => {
      const result = safeManager.getJob(SLUG, 'safe-job');
      return result.ok && result.value.job.status === 'failed';
    },
    'missing output did not fail safely',
  );
  assert.equal(
    safeManager.getCompletedExportFile(SLUG, 'safe-job').ok,
    false,
  );

  // Symlinked output inside the export dir must not be accepted.
  const outsideTarget = path.join(tempRoot, 'outside.mp4');
  writeFileSync(outsideTarget, 'outside');
  const symlinkManager = new StudioRenderJobManager({
    rootDir: tempRoot,
    executor: fake.executor,
    readStudioSnapshot: createSnapshotReader(),
    jobIdFactory: () => 'symlink-job',
  });
  const attempted = await symlinkManager.createJob(SLUG, {
    resolution: '1080p',
    aspectRatio: '16:9',
    fps: 30,
  });
  assert.equal(attempted.ok, true);
  await waitFor(() => fake.calls.length === 2, 'symlink job did not start');
  const symlinkContext = fake.calls[1]?.context;
  if (symlinkContext !== undefined) {
    mkdirSync(path.dirname(symlinkContext.finalOutputPath), {recursive: true});
    try {
      symlinkSync(outsideTarget, symlinkContext.finalOutputPath, 'file');
      fake.calls[1]?.resolve();
      await waitFor(
        () => {
          const result = symlinkManager.getJob(SLUG, 'symlink-job');
          return result.ok && result.value.job.status === 'failed';
        },
        'symlink output did not fail safely',
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        fake.calls[1]?.resolve();
      } else {
        throw error;
      }
    }
  }
  await manager.shutdown();
  await safeManager.shutdown();
  await symlinkManager.shutdown();
});

const request = (
  server: StudioServer,
  requestPath: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
  } = {},
): Promise<{status: number; headers: http.IncomingHttpHeaders; body: Buffer}> => {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.port,
        path: requestPath,
        method: options.method ?? 'GET',
        headers: {Connection: 'close', ...options.headers},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.end(options.body);
    } else {
      req.end();
    }
  });
};

test('Studio export HTTP API creates, lists, cancels, retries, and downloads jobs safely', async (t) => {
  const tempRoot = createTempRoot(t);
  const fake = createFakeExecutor();
  let counter = 0;
  const manager = new StudioRenderJobManager({
    rootDir: tempRoot,
    executor: fake.executor,
    readStudioSnapshot: createSnapshotReader(),
    jobIdFactory: () => `api-job-${++counter}`,
  });
  const server = await startStudioServer({
    rootDir: tempRoot,
    port: 0,
    clientBundle: {js: '', css: ''},
    renderJobManager: manager,
  });
  t.after(async () => {
    await server.close();
  });

  const create = await request(server, `/api/projects/${SLUG}/export-jobs`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json; charset=utf-8'},
    body: JSON.stringify({
      resolution: '1080p',
      aspectRatio: '16:9',
      fps: 30,
    }),
  });
  assert.equal(create.status, 200);
  const created = JSON.parse(create.body.toString('utf8')) as {
    job: {id: string; status: string};
  };
  assert.equal(created.job.id, 'api-job-1');
  assert.equal(created.job.status, 'queued');
  await waitFor(() => fake.calls.length === 1, 'API job did not start');

  const list = await request(server, `/api/projects/${SLUG}/export-jobs`);
  assert.equal(list.status, 200);
  const listed = JSON.parse(list.body.toString('utf8')) as {
    jobs: Array<{id: string; status: string}>;
  };
  assert.equal(listed.jobs.length, 1);
  assert.equal(listed.jobs[0]?.id, 'api-job-1');

  const duplicate = await request(server, `/api/projects/${SLUG}/export-jobs`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json; charset=utf-8'},
    body: JSON.stringify({
      resolution: '720p',
      aspectRatio: '16:9',
      fps: 30,
    }),
  });
  assert.equal(duplicate.status, 409);
  assert.equal(JSON.parse(duplicate.body.toString('utf8')).error, 'ACTIVE_EXPORT_JOB_EXISTS');

  const notReadyDownload = await request(
    server,
    `/api/projects/${SLUG}/export-jobs/api-job-1/download`,
  );
  assert.equal(notReadyDownload.status, 409);

  fake.complete(0);
  await waitFor(
    () => {
      const result = manager.getJob(SLUG, 'api-job-1');
      return result.ok && result.value.job.status === 'completed';
    },
    'API job did not complete',
  );
  const download = await request(
    server,
    `/api/projects/${SLUG}/export-jobs/api-job-1/download`,
  );
  assert.equal(download.status, 200);
  assert.equal(download.headers['content-type'], 'video/mp4');
  assert.match(
    String(download.headers['content-disposition']),
    /attachment; filename="export-fixture-api-job-1\.mp4"/,
  );
  assert.equal(download.body.toString('utf8'), 'mp4-data');
  const head = await request(
    server,
    `/api/projects/${SLUG}/export-jobs/api-job-1/download`,
    {method: 'HEAD'},
  );
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);

  const cancelCompleted = await request(
    server,
    `/api/projects/${SLUG}/export-jobs/api-job-1/cancel`,
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json; charset=utf-8'},
      body: '{}',
    },
  );
  assert.equal(cancelCompleted.status, 409);

  const invalidConfig = await request(server, `/api/projects/${SLUG}/export-jobs`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json; charset=utf-8'},
    body: JSON.stringify({resolution: '4k', aspectRatio: '16:9', fps: 30}),
  });
  assert.equal(invalidConfig.status, 400);
  assert.equal(JSON.parse(invalidConfig.body.toString('utf8')).error, 'INVALID_EXPORT_CONFIG');

  const forbiddenHeaders: Array<Record<string, string>> = [
    {Host: 'evil.example'},
    {Origin: 'http://evil.example'},
    {'Sec-Fetch-Site': 'cross-site'},
  ];
  for (const headers of forbiddenHeaders) {
    const forbidden = await request(server, `/api/projects/${SLUG}/export-jobs`, {
      headers,
    });
    assert.equal(forbidden.status, 403);
  }
  const traversal = await request(
    server,
    `/api/projects/${SLUG}/export-jobs/%2e%2e%2fescape`,
  );
  assert.equal(traversal.status, 400);
});
