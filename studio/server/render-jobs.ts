import {spawn, spawnSync } from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type {
  StudioExportJob,
  StudioExportJobCreateRequest,
  StudioExportJobResponse,
  StudioExportJobsResponse,
  StudioExportJobStatus,
} from '../shared/api';
import type {StudioDocumentContent} from '../shared/studio-document';
import {resolveStudioPreview} from '../shared/studio-preview';
import {
  getStudioExportDimensions,
  STUDIO_EXPORT_ASPECT_RATIOS,
  STUDIO_EXPORT_MAX_FPS,
  STUDIO_EXPORT_MIN_FPS,
  STUDIO_EXPORT_RESOLUTIONS,
  STUDIO_RENDER_COMPOSITION_ID,
  type StudioExportAspectRatio,
  type StudioExportResolution,
} from '../shared/studio-render';
import {isValidStudioSlug} from '../shared/slug';
import {getRemotionCliPath} from '../../scripts/lib/remotion-cli';
import {resolveFfmpeg, resolveFfprobe} from '../../scripts/lib/ffmpeg';
import {readStudioDocument} from './studio-store';
import {collectSecretValues, sanitizeStudioText} from './sanitize';

export const DEFAULT_STUDIO_EXPORT_CONCURRENCY = 1;
export const MAX_STUDIO_EXPORT_CONCURRENCY = 2;
const JOB_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ACTIVE_STATUSES: ReadonlySet<StudioExportJobStatus> = new Set([
  'queued',
  'rendering',
  'postprocessing',
]);

export type StudioExportFailure = {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly status: number;
};

export type StudioExportResult<T> =
  | {readonly ok: true; readonly value: T}
  | StudioExportFailure;

export type StudioExportSnapshotResult =
  | {
      readonly ok: true;
      readonly document: StudioDocumentContent;
      readonly revision: number;
      readonly hash: string;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly status: number;
    };

export type StudioExportExecutorContext = {
  readonly job: StudioExportJob;
  readonly rootDir: string;
  readonly studioDocument: StudioDocumentContent;
  readonly propsPath: string;
  readonly renderTempPath: string;
  readonly finalTempPath: string;
  readonly finalOutputPath: string;
  readonly onProgress: (percent: number, message: string) => void;
  readonly onPhase: (
    phase: 'rendering' | 'postprocessing',
    message: string,
  ) => void;
};

export type StudioExportExecutorHandle = {
  readonly promise: Promise<void>;
  readonly cancel: () => void;
};

export type StudioExportExecutor = (
  context: StudioExportExecutorContext,
) => StudioExportExecutorHandle;

export type StudioRenderJobManagerOptions = {
  readonly rootDir: string;
  readonly concurrency?: number;
  readonly executor?: StudioExportExecutor;
  readonly readStudioSnapshot?: (
    slug: string,
  ) => Promise<StudioExportSnapshotResult>;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly jobIdFactory?: () => string;
  readonly onError?: (message: string) => void;
};

export type StudioRenderPersistenceFailure = {
  readonly jobId: string;
  readonly operation: string;
  readonly message: string;
  readonly at: number;
};

type ActiveJobControl = {
  cancelled: boolean;
  cancelHandle: (() => void) | null;
};

type ActiveJob = {
  readonly jobId: string;
  readonly control: ActiveJobControl;
  readonly cancel: () => void;
  promise: Promise<void>;
};

const failure = <T>(
  code: string,
  message: string,
  status: number,
): StudioExportResult<T> => ({ok: false, code, message, status});

const success = <T>(value: T): StudioExportResult<T> => ({
  ok: true,
  value,
});

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const samePath = (left: string, right: string): boolean => {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
};

const isContainedPath = (
  parentDir: string,
  candidatePath: string,
): boolean => {
  const relative = path.relative(
    path.resolve(parentDir),
    path.resolve(candidatePath),
  );
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const ensureSafeOutDirectory = (
  rootDir: string,
  segments: readonly string[],
): string => {
  let current = realpathSync(path.resolve(rootDir));
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new Error('Unsafe output directory segment.');
    }
    const next = path.join(current, segment);
    let stats;
    try {
      stats = lstatSync(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      mkdirSync(next);
      stats = lstatSync(next);
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error('Output directory chain contains an unsafe entry.');
    }
    const realNext = realpathSync(next);
    if (
      !isContainedPath(current, realNext) ||
      !samePath(path.dirname(realNext), current)
    ) {
      throw new Error('Output directory resolves outside the safe out directory.');
    }
    current = realNext;
  }
  return current;
};

const isJobIdSafe = (value: unknown): value is string => {
  return typeof value === 'string' && JOB_ID_PATTERN.test(value);
};

const parseCreateRequest = (
  input: unknown,
):
  | {
      readonly ok: true;
      readonly resolution: StudioExportResolution;
      readonly aspectRatio: StudioExportAspectRatio;
      readonly fps: number;
      readonly width: number;
      readonly height: number;
    }
  | StudioExportFailure => {
  const configFailure = (
    code: string,
    message: string,
    status: number,
  ): StudioExportFailure => ({ok: false, code, message, status});
  if (!isPlainRecord(input)) {
    return configFailure('INVALID_EXPORT_CONFIG', 'Export configuration must be an object.', 400);
  }
  const allowedKeys = new Set(['resolution', 'aspectRatio', 'fps']);
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    return configFailure('INVALID_EXPORT_CONFIG', 'Export configuration contains an unexpected field.', 400);
  }
  const resolution = input.resolution;
  const aspectRatio = input.aspectRatio;
  const fps = input.fps;
  if (
    typeof resolution !== 'string' ||
    !(STUDIO_EXPORT_RESOLUTIONS as readonly string[]).includes(resolution)
  ) {
    return configFailure('INVALID_EXPORT_CONFIG', 'Resolution must be 1080p or 720p.', 400);
  }
  if (
    typeof aspectRatio !== 'string' ||
    !(STUDIO_EXPORT_ASPECT_RATIOS as readonly string[]).includes(aspectRatio)
  ) {
    return configFailure('INVALID_EXPORT_CONFIG', 'Aspect ratio must be 16:9, 9:16, or 1:1.', 400);
  }
  if (
    typeof fps !== 'number' ||
    !Number.isInteger(fps) ||
    fps < STUDIO_EXPORT_MIN_FPS ||
    fps > STUDIO_EXPORT_MAX_FPS
  ) {
    return configFailure(
      'INVALID_EXPORT_CONFIG',
      `FPS must be an integer between ${STUDIO_EXPORT_MIN_FPS} and ${STUDIO_EXPORT_MAX_FPS}.`,
      400,
    );
  }
  const dimensions = getStudioExportDimensions(
    resolution as StudioExportResolution,
    aspectRatio as StudioExportAspectRatio,
  );
  return {
    ok: true,
    resolution: resolution as StudioExportResolution,
    aspectRatio: aspectRatio as StudioExportAspectRatio,
    fps,
    width: dimensions.width,
    height: dimensions.height,
  };
};

const isExportJobRecord = (value: unknown): value is StudioExportJob => {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    isJobIdSafe(value.id) &&
    isValidStudioSlug(value.projectSlug) &&
    typeof value.status === 'string' &&
    ['queued', 'rendering', 'postprocessing', 'completed', 'failed', 'cancelled'].includes(
      value.status,
    ) &&
    typeof value.phase === 'string' &&
    ['queued', 'rendering', 'postprocessing', 'completed', 'failed', 'cancelled'].includes(
      value.phase,
    ) &&
    typeof value.resolution === 'string' &&
    (STUDIO_EXPORT_RESOLUTIONS as readonly string[]).includes(value.resolution) &&
    typeof value.aspectRatio === 'string' &&
    (STUDIO_EXPORT_ASPECT_RATIOS as readonly string[]).includes(value.aspectRatio) &&
    typeof value.fps === 'number' &&
    typeof value.width === 'number' &&
    typeof value.height === 'number' &&
    typeof value.totalFrames === 'number' &&
    typeof value.progressPercent === 'number' &&
    typeof value.message === 'string' &&
    (value.error === null || typeof value.error === 'string') &&
    (value.outputRelativePath === null ||
      typeof value.outputRelativePath === 'string') &&
    (value.outputSizeBytes === null ||
      typeof value.outputSizeBytes === 'number') &&
    typeof value.studioRevision === 'number' &&
    typeof value.studioHash === 'string' &&
    typeof value.createdAt === 'number' &&
    (value.startedAt === null || typeof value.startedAt === 'number') &&
    (value.completedAt === null || typeof value.completedAt === 'number') &&
    typeof value.updatedAt === 'number' &&
    (value.retryOfJobId === null || isJobIdSafe(value.retryOfJobId))
  );
};

const killChildTree = (child: ReturnType<typeof spawn> | null): void => {
  if (child === null || child.killed || child.exitCode !== null) {
    return;
  }
  try {
    if (process.platform === 'win32' && typeof child.pid === 'number') {
      spawnSync(
        'taskkill',
        ['/pid', String(child.pid), '/T', '/F'],
        {stdio: 'ignore', windowsHide: true},
      );
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // Best-effort cancellation.
  }
};

type ProbeInfo = {
  readonly video: {
    readonly codec: string;
    readonly pixFmt: string | null;
    readonly width: number;
    readonly height: number;
  };
  readonly audio: {readonly codec: string} | null;
  readonly durationSeconds: number;
};

const probeMedia = (inputPath: string): ProbeInfo => {
  const ffprobe = resolveFfprobe();
  const result = spawnSync(
    ffprobe.path,
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      inputPath,
    ],
    {encoding: 'utf8', timeout: 30_000, windowsHide: true},
  );
  if (result.error || result.status !== 0) {
    throw new Error('FFprobe could not verify the media file safely.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout ?? '') as unknown;
  } catch {
    throw new Error('FFprobe returned invalid media metadata.');
  }
  if (!isPlainRecord(parsed) || !Array.isArray(parsed.streams)) {
    throw new Error('FFprobe returned invalid media metadata.');
  }
  const streams = parsed.streams.filter(isPlainRecord);
  const video = streams.find((stream) => stream.codec_type === 'video');
  if (
    video === undefined ||
    typeof video.codec_name !== 'string' ||
    typeof video.width !== 'number' ||
    typeof video.height !== 'number' ||
    video.width <= 0 ||
    video.height <= 0
  ) {
    throw new Error('Media file has no valid video stream.');
  }
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const format = isPlainRecord(parsed.format) ? parsed.format : {};
  const durationSeconds = Number(
    format.duration ?? video.duration ?? Number.NaN,
  );
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error('Media file has no valid duration.');
  }
  return {
    video: {
      codec: video.codec_name,
      pixFmt: typeof video.pix_fmt === 'string' ? video.pix_fmt : null,
      width: video.width,
      height: video.height,
    },
    audio:
      audio !== undefined && typeof audio.codec_name === 'string'
        ? {codec: audio.codec_name}
        : null,
    durationSeconds,
  };
};

const formatMegabytes = (bytes: number): string => {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

export const buildStudioRenderRemotionArgs = (
  rootDir: string,
  cliPath: string,
  propsPath: string,
  renderTempPath: string,
): readonly string[] => {
  return [
    cliPath,
    'render',
    'src/index.ts',
    STUDIO_RENDER_COMPOSITION_ID,
    path.relative(rootDir, renderTempPath).split(path.sep).join('/'),
    `--props=${path.relative(rootDir, propsPath).split(path.sep).join('/')}`,
    '--concurrency=1',
    '--codec=h264',
    '--overwrite',
  ];
};

export const createDefaultStudioExportExecutor =
  (rootDir: string): StudioExportExecutor => {
    return (context) => {
      let cancelled = false;
      let currentChild: ReturnType<typeof spawn> | null = null;
      const cancel = (): void => {
        cancelled = true;
        killChildTree(currentChild);
      };

      const promise = (async () => {
        const propsPath = context.propsPath;
        mkdirSync(path.dirname(context.renderTempPath), {recursive: true});
        rmSync(context.renderTempPath, {force: true});
        rmSync(context.finalTempPath, {force: true});
        const cliPath = getRemotionCliPath(rootDir);
        const args = buildStudioRenderRemotionArgs(
          rootDir,
          cliPath,
          propsPath,
          context.renderTempPath,
        );
        await new Promise<void>((resolve, reject) => {
          try {
            currentChild = spawn(process.execPath, args, {
              cwd: rootDir,
              windowsHide: true,
              shell: false,
              stdio: ['ignore', 'pipe', 'pipe'],
            });
          } catch {
            reject(new Error('Remotion render could not start safely.'));
            return;
          }
          let progressBuffer = '';
          let lastProgress = -1;
          const onOutput = (chunk: Buffer): void => {
            if (cancelled) {
              return;
            }
            progressBuffer = `${progressBuffer}${chunk.toString('utf8')}`.slice(-4000);
            const matches = [
              ...progressBuffer.matchAll(/Rendered\s+(\d+)\s*\/\s*(\d+)/gi),
            ];
            const last = matches[matches.length - 1];
            if (last === undefined) {
              return;
            }
            const done = Number(last[1]);
            const total = Number(last[2]);
            if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) {
              return;
            }
            const percent = Math.min(90, Math.floor((done / total) * 90));
            if (percent !== lastProgress) {
              lastProgress = percent;
              context.onProgress(
                percent,
                `Rendering ${done}/${total} frames…`,
              );
            }
          };
          currentChild.stdout?.on('data', onOutput);
          currentChild.stderr?.on('data', onOutput);
          currentChild.once('error', () => {
            currentChild = null;
            reject(new Error('Remotion render failed to start.'));
          });
          currentChild.once('close', (code) => {
            currentChild = null;
            if (code === 0) {
              resolve();
            } else {
              reject(
                new Error(
                  `Remotion render failed with exit code ${String(code)}.`,
                ),
              );
            }
          });
        });
        if (cancelled) {
          throw new Error('Export was cancelled.');
        }
        let renderStats;
        try {
          renderStats = lstatSync(context.renderTempPath);
        } catch {
          throw new Error('Remotion render did not produce an output file.');
        }
        if (renderStats.isSymbolicLink() || !renderStats.isFile() || renderStats.size <= 0) {
          throw new Error('Remotion render output is missing or empty.');
        }

        context.onPhase('postprocessing', 'Finalizing H.264 MP4 compatibility…');
        const inputInfo = probeMedia(context.renderTempPath);
        const canCopyVideo =
          inputInfo.video.codec === 'h264' &&
          inputInfo.video.pixFmt === 'yuv420p';
        const canCopyAudio =
          inputInfo.audio === null || inputInfo.audio.codec === 'aac';
        const ffmpeg = resolveFfmpeg();
        const ffmpegArgs: string[] = [
          '-y',
          '-hide_banner',
          '-nostdin',
          '-loglevel',
          'warning',
          '-i',
          context.renderTempPath,
          '-map',
          '0:v:0',
        ];
        if (inputInfo.audio !== null) {
          ffmpegArgs.push('-map', '0:a:0');
        }
        if (canCopyVideo) {
          ffmpegArgs.push('-c:v', 'copy');
        } else {
          if (inputInfo.video.pixFmt?.startsWith('yuvj')) {
            ffmpegArgs.push(
              '-vf',
              'scale=in_range=full:out_range=limited,format=yuv420p',
            );
          }
          ffmpegArgs.push(
            '-c:v',
            'libx264',
            '-preset',
            'medium',
            '-crf',
            '18',
            '-pix_fmt',
            'yuv420p',
            '-color_range',
            'tv',
          );
        }
        if (inputInfo.audio !== null) {
          if (canCopyAudio) {
            ffmpegArgs.push('-c:a', 'copy');
          } else {
            ffmpegArgs.push('-c:a', 'aac', '-b:a', '192k');
          }
        } else {
          ffmpegArgs.push('-an');
        }
        ffmpegArgs.push(
          '-movflags',
          '+faststart',
          '-f',
          'mp4',
          context.finalTempPath,
        );
        mkdirSync(path.dirname(context.finalTempPath), {recursive: true});
        rmSync(context.finalTempPath, {force: true});
        await new Promise<void>((resolve, reject) => {
          try {
            currentChild = spawn(ffmpeg.path, ffmpegArgs, {
              cwd: rootDir,
              windowsHide: true,
              shell: false,
              stdio: ['ignore', 'ignore', 'pipe'],
            });
          } catch {
            reject(new Error('FFmpeg export could not start safely.'));
            return;
          }
          currentChild.once('error', () => {
            currentChild = null;
            reject(new Error('FFmpeg export failed to start.'));
          });
          currentChild.once('close', (code) => {
            currentChild = null;
            if (code === 0) {
              resolve();
            } else {
              reject(
                new Error(`FFmpeg export failed with exit code ${String(code)}.`),
              );
            }
          });
        });
        if (cancelled) {
          throw new Error('Export was cancelled.');
        }
        const outputInfo = probeMedia(context.finalTempPath);
        if (outputInfo.video.codec !== 'h264') {
          throw new Error(`Exported codec is "${outputInfo.video.codec}", expected h264.`);
        }
        if (outputInfo.video.pixFmt !== 'yuv420p') {
          throw new Error('Exported pixel format is not yuv420p.');
        }
        if (
          outputInfo.video.width !== inputInfo.video.width ||
          outputInfo.video.height !== inputInfo.video.height
        ) {
          throw new Error('Exported dimensions do not match the rendered video.');
        }
        if (Boolean(outputInfo.audio) !== Boolean(inputInfo.audio)) {
          throw new Error('Exported audio presence does not match the rendered video.');
        }
        if (outputInfo.audio !== null && outputInfo.audio.codec !== 'aac') {
          throw new Error('Exported audio codec is not AAC.');
        }
        const durationTolerance = Math.max(
          0.25,
          inputInfo.durationSeconds * 0.01,
        );
        if (
          Math.abs(outputInfo.durationSeconds - inputInfo.durationSeconds) >
          durationTolerance
        ) {
          throw new Error('Exported duration does not match the rendered video.');
        }
        const finalSize = statSync(context.finalTempPath).size;
        if (finalSize <= 0) {
          throw new Error('Exported video is empty.');
        }
        mkdirSync(path.dirname(context.finalOutputPath), {recursive: true});
        rmSync(context.finalOutputPath, {force: true});
        renameSync(context.finalTempPath, context.finalOutputPath);
      })();

      return {promise, cancel};
    };
  };

export class StudioRenderJobManager {
  private readonly rootDir: string;
  private readonly jobsDir: string;
  private readonly workRoot: string;
  private readonly exportsRoot: string;
  private readonly concurrency: number;
  private readonly executor: StudioExportExecutor;
  private readonly readSnapshot: (slug: string) => Promise<StudioExportSnapshotResult>;
  private readonly now: () => number;
  private readonly jobIdFactory: () => string;
  private readonly secrets: readonly string[];
  private readonly onError: (message: string) => void;
  private readonly persistenceFailures: StudioRenderPersistenceFailure[] = [];
  private readonly jobs = new Map<string, StudioExportJob>();
  private readonly queue: string[] = [];
  private readonly active = new Map<string, ActiveJob>();
  private shuttingDown = false;

  constructor(options: StudioRenderJobManagerOptions) {
    this.rootDir = path.resolve(options.rootDir);
    this.jobsDir = path.join(this.rootDir, 'out', 'studio-render-jobs');
    this.workRoot = path.join(this.jobsDir, 'work');
    this.exportsRoot = path.join(this.rootDir, 'out', 'studio-exports');
    const requestedConcurrency =
      options.concurrency ?? DEFAULT_STUDIO_EXPORT_CONCURRENCY;
    this.concurrency = Math.min(
      MAX_STUDIO_EXPORT_CONCURRENCY,
      Math.max(1, Math.round(requestedConcurrency)),
    );
    this.executor =
      options.executor ?? createDefaultStudioExportExecutor(this.rootDir);
    this.readSnapshot =
      options.readStudioSnapshot ??
      ((slug) => this.readSavedStudioSnapshot(slug));
    this.now = options.now ?? Date.now;
    this.jobIdFactory =
      options.jobIdFactory ??
      (() =>
        `studio-export-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`);
    this.secrets = collectSecretValues(options.env ?? process.env);
    this.onError =
      options.onError ??
      ((message: string): void => {
        console.error(message);
      });
    this.loadPersistedJobs();
  }

  getPersistenceFailures(): readonly StudioRenderPersistenceFailure[] {
    return [...this.persistenceFailures];
  }

  private safeMessage(message: string, fallback: string): string {
    return sanitizeStudioText(message, fallback, this.secrets);
  }

  private reportPersistenceFailure(
    jobId: string,
    operation: string,
    error: unknown,
  ): void {
    const detail = this.safeMessage(
      error instanceof Error ? error.message : '',
      'Export job history could not be persisted.',
    );
    const message = `Export job "${jobId}" history persistence failed during ${operation}: ${detail}`;
    this.persistenceFailures.push({
      jobId,
      operation,
      message,
      at: this.now(),
    });
    if (this.persistenceFailures.length > 100) {
      this.persistenceFailures.shift();
    }
    try {
      this.onError(message);
    } catch {
      // Error reporting must not break rendering or job state transitions.
    }
  }

  private readSavedStudioSnapshot = async (
    slug: string,
  ): Promise<StudioExportSnapshotResult> => {
    if (!isValidStudioSlug(slug)) {
      return {
        ok: false,
        code: 'INVALID_SLUG',
        message: 'The project slug is not valid.',
        status: 400,
      };
    }
    const result = await readStudioDocument(this.rootDir, slug);
    if (!result.ok) {
      const code = result.code;
      const status =
        code === 'INVALID_SLUG'
          ? 400
          : code === 'PROJECT_NOT_FOUND'
            ? 404
            : code === 'STUDIO_DOCUMENT_NOT_FOUND'
              ? 404
              : 422;
      return {
        ok: false,
        code,
        message: this.safeMessage(
          result.errors[0]?.message ?? 'Studio document could not be read safely.',
          'Studio document could not be read safely.',
        ),
        status,
      };
    }
    if (!result.snapshot.exists) {
      return {
        ok: false,
        code: 'STUDIO_DOCUMENT_NOT_FOUND',
        message: 'Save a Studio document before starting an export.',
        status: 404,
      };
    }
    const {document, revision, hash} = result.snapshot;
    if (document === null || revision === null || hash === null) {
      return {
        ok: false,
        code: 'STUDIO_DOCUMENT_INVALID',
        message: 'Studio document content is unavailable.',
        status: 422,
      };
    }
    return {ok: true, document, revision, hash};
  };

  private loadPersistedJobs(): void {
    let entries: string[];
    try {
      entries = readdirSync(this.jobsDir).filter((name) =>
        name.endsWith('.json'),
      );
    } catch {
      return;
    }
    for (const entry of entries) {
      const jobId = entry.slice(0, -'.json'.length);
      if (!isJobIdSafe(jobId)) {
        continue;
      }
      try {
        const parsed = JSON.parse(
          readFileSync(path.join(this.jobsDir, entry), 'utf8'),
        ) as unknown;
        if (!isExportJobRecord(parsed) || parsed.id !== jobId) {
          continue;
        }
        let job = parsed;
        if (ACTIVE_STATUSES.has(job.status)) {
          job = {
            ...job,
            status: 'failed',
            phase: 'failed',
            error: 'Studio server restarted before this export job completed.',
            message: 'Export interrupted by server restart.',
            completedAt: this.now(),
            updatedAt: this.now(),
          };
          this.persistJobBestEffort(job, 'startup-recovery');
        }
        this.jobs.set(job.id, job);
      } catch {
        // Ignore malformed/job history files safely.
      }
    }
  }

  private persistJobBestEffort(
    job: StudioExportJob,
    operation = 'update',
  ): void {
    try {
      this.persistJob(job);
    } catch (error) {
      this.reportPersistenceFailure(job.id, operation, error);
    }
  }

  private persistJob(job: StudioExportJob): void {
    const jobsDir = ensureSafeOutDirectory(this.rootDir, [
      'out',
      'studio-render-jobs',
    ]);
    const jobPath = path.join(jobsDir, `${job.id}.json`);
    const temporaryPath = path.join(
      jobsDir,
      `.${job.id}.${randomBytes(4).toString('hex')}.tmp`,
    );
    writeFileSync(temporaryPath, `${JSON.stringify(job, null, 2)}\n`, 'utf8');
    try {
      renameSync(temporaryPath, jobPath);
    } catch (error) {
      rmSync(temporaryPath, {force: true});
      throw error;
    }
  }

  private updateJob(
    jobId: string,
    patch: Partial<StudioExportJob>,
    persist = true,
  ): StudioExportJob | null {
    const current = this.jobs.get(jobId);
    if (current === undefined) {
      return null;
    }
    const next: StudioExportJob = {
      ...current,
      ...patch,
      updatedAt: this.now(),
    };
    this.jobs.set(jobId, next);
    if (persist) {
      this.persistJobBestEffort(next, next.status);
    }
    return next;
  }

  private ensureOutDirectories(slug: string, jobId: string): {
    readonly workDir: string;
    readonly exportDir: string;
  } {
    if (!isValidStudioSlug(slug) || !isJobIdSafe(jobId)) {
      throw new Error('Export path identifiers are not safe.');
    }
    const workDir = ensureSafeOutDirectory(this.rootDir, [
      'out',
      'studio-render-jobs',
      'work',
      jobId,
    ]);
    const exportDir = ensureSafeOutDirectory(this.rootDir, [
      'out',
      'studio-exports',
      slug,
    ]);
    return {workDir, exportDir};
  }

  listJobs(slug: string): StudioExportResult<StudioExportJobsResponse> {
    if (!isValidStudioSlug(slug)) {
      return failure('INVALID_SLUG', 'The project slug is not valid.', 400);
    }
    const jobs = [...this.jobs.values()]
      .filter((job) => job.projectSlug === slug)
      .sort((left, right) => {
        const updatedDiff = right.updatedAt - left.updatedAt;
        return updatedDiff !== 0
          ? updatedDiff
          : right.createdAt - left.createdAt;
      });
    return success({jobs});
  }

  getJob(
    slug: string,
    jobId: string,
  ): StudioExportResult<StudioExportJobResponse> {
    if (!isValidStudioSlug(slug)) {
      return failure('INVALID_SLUG', 'The project slug is not valid.', 400);
    }
    if (!isJobIdSafe(jobId)) {
      return failure('EXPORT_JOB_NOT_FOUND', 'Export job was not found.', 404);
    }
    const job = this.jobs.get(jobId);
    if (job === undefined || job.projectSlug !== slug) {
      return failure('EXPORT_JOB_NOT_FOUND', 'Export job was not found.', 404);
    }
    return success({job});
  }

  async createJob(
    slug: string,
    input: unknown,
  ): Promise<StudioExportResult<StudioExportJobResponse>> {
    return this.createJobInternal(slug, input, null);
  }

  private async createJobInternal(
    slug: string,
    input: unknown,
    retryOfJobId: string | null,
  ): Promise<StudioExportResult<StudioExportJobResponse>> {
    if (!isValidStudioSlug(slug)) {
      return failure('INVALID_SLUG', 'The project slug is not valid.', 400);
    }
    const parsed = parseCreateRequest(input);
    if (!parsed.ok) {
      return parsed;
    }
    if (this.shuttingDown) {
      return failure('EXPORT_MANAGER_CLOSED', 'Studio server is shutting down.', 503);
    }
    const hasActive = [...this.jobs.values()].some(
      (job) => job.projectSlug === slug && ACTIVE_STATUSES.has(job.status),
    );
    if (hasActive) {
      return failure(
        'ACTIVE_EXPORT_JOB_EXISTS',
        'An export job is already active for this project. Cancel or wait for it before starting another.',
        409,
      );
    }
    const snapshot = await this.readSnapshot(slug);
    if (!snapshot.ok) {
      return failure(snapshot.code, snapshot.message, snapshot.status);
    }
    const totalFrames = resolveStudioPreview(snapshot.document).durationInFrames;
    let jobId = '';
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const candidate = this.jobIdFactory();
      if (
        isJobIdSafe(candidate) &&
        !this.jobs.has(candidate) &&
        !this.active.has(candidate)
      ) {
        jobId = candidate;
        break;
      }
    }
    if (jobId.length === 0) {
      return failure('EXPORT_JOB_CREATE_FAILED', 'Could not allocate a unique export job ID.', 500);
    }
    const now = this.now();
    const job: StudioExportJob = {
      id: jobId,
      projectSlug: slug,
      status: 'queued',
      phase: 'queued',
      resolution: parsed.resolution,
      aspectRatio: parsed.aspectRatio,
      fps: parsed.fps,
      width: parsed.width,
      height: parsed.height,
      totalFrames,
      progressPercent: 0,
      message: 'Queued for rendering.',
      error: null,
      outputRelativePath: null,
      outputSizeBytes: null,
      studioRevision: snapshot.revision,
      studioHash: snapshot.hash,
      createdAt: now,
      startedAt: null,
      completedAt: null,
      updatedAt: now,
      retryOfJobId,
    };
    try {
      const {workDir} = this.ensureOutDirectories(slug, jobId);
      const propsPath = path.join(workDir, 'props.json');
      writeFileSync(
        propsPath,
        `${JSON.stringify(
          {
            projectSlug: slug,
            studioDocument: snapshot.document,
            width: parsed.width,
            height: parsed.height,
            fps: parsed.fps,
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
      this.jobs.set(jobId, job);
      this.persistJob(job);
      this.queue.push(jobId);
    } catch (error) {
      this.reportPersistenceFailure(jobId, 'create', error);
      this.jobs.delete(jobId);
      rmSync(path.join(this.workRoot, jobId), {recursive: true, force: true});
      return failure('EXPORT_JOB_CREATE_FAILED', 'Could not prepare the export job safely.', 500);
    }
    queueMicrotask(() => this.pump());
    return success({job});
  }

  private pump(): void {
    if (this.shuttingDown) {
      return;
    }
    while (this.active.size < this.concurrency && this.queue.length > 0) {
      const nextId = this.queue.shift();
      if (nextId === undefined) {
        return;
      }
      const job = this.jobs.get(nextId);
      if (job === undefined || job.status !== 'queued') {
        continue;
      }
      if (this.active.has(nextId)) {
        continue;
      }
      this.startJob(job);
    }
  }

  private startJob(job: StudioExportJob): void {
    const control: ActiveJobControl = {cancelled: false, cancelHandle: null};
    const active: ActiveJob = {
      jobId: job.id,
      control,
      cancel: () => {
        control.cancelled = true;
        control.cancelHandle?.();
      },
      promise: Promise.resolve(),
    };
    this.active.set(job.id, active);
    const runPromise = this.runJob(job, control).finally(() => {
      this.active.delete(job.id);
      this.cleanupWorkAndTemps(job);
      this.pump();
    });
    active.promise = runPromise;
  }

  private cleanupWorkAndTemps(job: StudioExportJob): void {
    try {
      rmSync(path.join(this.workRoot, job.id), {
        recursive: true,
        force: true,
      });
    } catch {
      // Best effort cleanup.
    }
    try {
      const exportDir = path.join(this.exportsRoot, job.projectSlug);
      rmSync(path.join(exportDir, `.${job.id}.tmp.mp4`), {force: true});
    } catch {
      // Best effort cleanup.
    }
  }

  private verifyOutputFile(
    slug: string,
    jobId: string,
  ): StudioExportResult<{readonly filePath: string; readonly sizeBytes: number}> {
    if (!isValidStudioSlug(slug) || !isJobIdSafe(jobId)) {
      return failure('EXPORT_OUTPUT_UNSAFE', 'Export output path is not safe.', 409);
    }
    const exportDir = path.join(this.exportsRoot, slug);
    const filePath = path.join(exportDir, `${jobId}.mp4`);
    if (!isContainedPath(exportDir, filePath)) {
      return failure('EXPORT_OUTPUT_UNSAFE', 'Export output path is not safe.', 409);
    }
    let stats;
    try {
      stats = lstatSync(filePath);
    } catch {
      return failure('EXPORT_FILE_UNAVAILABLE', 'Export output file is not available.', 404);
    }
    if (stats.isSymbolicLink() || !stats.isFile() || stats.size <= 0) {
      return failure('EXPORT_OUTPUT_UNSAFE', 'Export output file is not safe.', 409);
    }
    let exportDirReal: string;
    let fileReal: string;
    let outReal: string;
    try {
      outReal = realpathSync(path.join(this.rootDir, 'out'));
      exportDirReal = realpathSync(exportDir);
      fileReal = realpathSync(filePath);
    } catch {
      return failure('EXPORT_FILE_UNAVAILABLE', 'Export output file is not available.', 404);
    }
    if (
      !isContainedPath(outReal, exportDirReal) ||
      !isContainedPath(exportDirReal, fileReal) ||
      !samePath(path.dirname(fileReal), exportDirReal)
    ) {
      return failure('EXPORT_OUTPUT_UNSAFE', 'Export output file resolves outside the export directory.', 409);
    }
    return success({filePath, sizeBytes: stats.size});
  }

  private async runJob(
    initialJob: StudioExportJob,
    control: ActiveJobControl,
  ): Promise<void> {
    const jobId = initialJob.id;
    const slug = initialJob.projectSlug;
    let workDir: string;
    try {
      const dirs = this.ensureOutDirectories(slug, jobId);
      workDir = dirs.workDir;
    } catch {
      this.updateJob(jobId, {
        status: 'failed',
        phase: 'failed',
        error: 'Could not prepare safe export directories.',
        message: 'Export failed.',
        completedAt: this.now(),
      });
      return;
    }
    const propsPath = path.join(workDir, 'props.json');
    const renderTempPath = path.join(workDir, 'render.mp4');
    const finalTempPath = path.join(this.exportsRoot, slug, `.${jobId}.tmp.mp4`);
    const finalOutputPath = path.join(this.exportsRoot, slug, `${jobId}.mp4`);
    let props: StudioDocumentContent | null = null;
    try {
      const parsedProps = JSON.parse(readFileSync(propsPath, 'utf8')) as unknown;
      if (isPlainRecord(parsedProps) && isPlainRecord(parsedProps.studioDocument)) {
        props = parsedProps.studioDocument as unknown as StudioDocumentContent;
      }
    } catch {
      props = null;
    }
    const job = this.jobs.get(jobId) ?? initialJob;
    if (props === null) {
      this.updateJob(jobId, {
        status: 'failed',
        phase: 'failed',
        error: 'Export job snapshot is unavailable.',
        message: 'Export failed.',
        completedAt: this.now(),
      });
      return;
    }
    this.updateJob(jobId, {
      status: 'rendering',
      phase: 'rendering',
      message: 'Starting Remotion render…',
      startedAt: this.now(),
    });
    const runningJob = this.jobs.get(jobId) ?? job;
    let succeeded = false;
    try {
      const handle = this.executor({
        job: runningJob,
        rootDir: this.rootDir,
        studioDocument: props,
        propsPath,
        renderTempPath,
        finalTempPath,
        finalOutputPath,
        onProgress: (percent, message) => {
          if (control.cancelled) {
            return;
          }
          const current = this.jobs.get(jobId);
          if (current === undefined || current.status === 'cancelled') {
            return;
          }
          const clamped = Math.min(95, Math.max(0, Math.round(percent)));
          this.updateJob(jobId, {
            progressPercent: Math.max(current.progressPercent, clamped),
            message,
          });
        },
        onPhase: (phase, message) => {
          if (control.cancelled) {
            return;
          }
          const current = this.jobs.get(jobId);
          if (current === undefined || current.status === 'cancelled') {
            return;
          }
          this.updateJob(jobId, {
            status: phase,
            phase,
            message,
            progressPercent:
              phase === 'postprocessing'
                ? Math.max(current.progressPercent, 92)
                : current.progressPercent,
          });
        },
      });
      control.cancelHandle = handle.cancel;
      if (control.cancelled) {
        handle.cancel();
      }
      await handle.promise;
      if (
        control.cancelled ||
        this.jobs.get(jobId)?.status === 'cancelled'
      ) {
        rmSync(finalOutputPath, {force: true});
        return;
      }
      const verified = this.verifyOutputFile(slug, jobId);
      if (!verified.ok) {
        throw new Error(verified.message);
      }
      const relativePath = path
        .relative(this.rootDir, verified.value.filePath)
        .split(path.sep)
        .join('/');
      this.updateJob(jobId, {
        status: 'completed',
        phase: 'completed',
        progressPercent: 100,
        message: `Export complete (${formatMegabytes(verified.value.sizeBytes)}).`,
        error: null,
        outputRelativePath: relativePath,
        outputSizeBytes: verified.value.sizeBytes,
        completedAt: this.now(),
      });
      succeeded = true;
    } catch (error) {
      const current = this.jobs.get(jobId);
      if (control.cancelled || current?.status === 'cancelled') {
        rmSync(finalOutputPath, {force: true});
        return;
      }
      const rawMessage =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : 'Export failed safely.';
      this.updateJob(jobId, {
        status: 'failed',
        phase: 'failed',
        error: this.safeMessage(rawMessage, 'Export failed safely.'),
        message: 'Export failed.',
        completedAt: this.now(),
      });
    } finally {
      rmSync(finalTempPath, {force: true});
      rmSync(renderTempPath, {force: true});
      if (!succeeded) {
        rmSync(finalOutputPath, {force: true});
      }
    }
  }

  cancelJob(
    slug: string,
    jobId: string,
  ): StudioExportResult<StudioExportJobResponse> {
    const found = this.getJob(slug, jobId);
    if (!found.ok) {
      return found;
    }
    const job = found.value.job;
    if (!ACTIVE_STATUSES.has(job.status)) {
      return failure(
        'INVALID_EXPORT_JOB_STATE',
        'Only queued or active export jobs can be cancelled.',
        409,
      );
    }
    const cancelled = this.updateJob(jobId, {
      status: 'cancelled',
      phase: 'cancelled',
      message: 'Cancelled by user.',
      error: null,
      completedAt: this.now(),
    });
    const queueIndex = this.queue.indexOf(jobId);
    if (queueIndex >= 0) {
      this.queue.splice(queueIndex, 1);
    }
    const active = this.active.get(jobId);
    if (active !== undefined) {
      active.cancel();
    }
    return success({job: cancelled ?? job});
  }

  async retryJob(
    slug: string,
    jobId: string,
  ): Promise<StudioExportResult<StudioExportJobResponse>> {
    const found = this.getJob(slug, jobId);
    if (!found.ok) {
      return found;
    }
    const previous = found.value.job;
    if (previous.status !== 'failed' && previous.status !== 'cancelled') {
      return failure(
        'INVALID_EXPORT_JOB_STATE',
        'Only failed or cancelled export jobs can be retried.',
        409,
      );
    }
    return this.createJobInternal(
      slug,
      {
        resolution: previous.resolution,
        aspectRatio: previous.aspectRatio,
        fps: previous.fps,
      },
      previous.id,
    );
  }

  getCompletedExportFile(
    slug: string,
    jobId: string,
  ): StudioExportResult<{
    readonly filePath: string;
    readonly fileName: string;
    readonly sizeBytes: number;
  }> {
    const found = this.getJob(slug, jobId);
    if (!found.ok) {
      return found;
    }
    const job = found.value.job;
    if (job.status !== 'completed') {
      return failure(
        'EXPORT_NOT_READY',
        'Export job has not completed successfully.',
        409,
      );
    }
    const expectedRelative = `out/studio-exports/${slug}/${jobId}.mp4`;
    if (job.outputRelativePath !== expectedRelative) {
      return failure(
        'EXPORT_OUTPUT_UNSAFE',
        'Export output path is not safe.',
        409,
      );
    }
    const verified = this.verifyOutputFile(slug, jobId);
    if (!verified.ok) {
      return verified;
    }
    return success({
      filePath: verified.value.filePath,
      fileName: `${slug}-${jobId}.mp4`,
      sizeBytes: verified.value.sizeBytes,
    });
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    while (this.queue.length > 0) {
      const queuedId = this.queue.shift();
      if (queuedId !== undefined) {
        this.updateJob(queuedId, {
          status: 'cancelled',
          phase: 'cancelled',
          message: 'Cancelled because the Studio server is shutting down.',
          error: null,
          completedAt: this.now(),
        });
      }
    }
    const activeJobs = [...this.active.values()];
    for (const active of activeJobs) {
      this.updateJob(active.jobId, {
        status: 'cancelled',
        phase: 'cancelled',
        message: 'Cancelled because the Studio server is shutting down.',
        error: null,
        completedAt: this.now(),
      });
      active.cancel();
    }
    await Promise.allSettled(activeJobs.map((active) => active.promise));
  }
}
