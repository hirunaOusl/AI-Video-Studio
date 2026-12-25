import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, renameSync, rmSync, statSync} from 'node:fs';
import path from 'node:path';
import {resolveFfmpeg, resolveFfprobe} from './lib/ffmpeg';

type FfprobeStream = {
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  duration?: string;
  profile?: string;
  channels?: number;
};

type FfprobeFormat = {
  format_name?: string;
  duration?: string;
  size?: string;
};

type FfprobeOutput = {
  streams?: FfprobeStream[];
  format?: FfprobeFormat;
};

type MediaInfo = {
  filePath: string;
  sizeBytes: number;
  durationSeconds: number;
  formatName: string;
  video: {
    codecName: string;
    pixelFormat: string | null;
    width: number;
    height: number;
    profile: string | null;
  };
  audio: {
    codecName: string;
    channels: number | null;
  } | null;
};

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const probeMedia = (ffprobePath: string, filePath: string): MediaInfo => {
  const result = spawnSync(
    ffprobePath,
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    {encoding: 'utf8', timeout: 30_000, windowsHide: true},
  );

  if (result.error) {
    throw new Error(`ffprobe could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? '').trim();
    throw new Error(
      `ffprobe failed for "${filePath}" (exit ${String(result.status)})${stderr ? `: ${stderr}` : ''}`,
    );
  }

  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(result.stdout ?? '') as FfprobeOutput;
  } catch {
    throw new Error(`ffprobe returned invalid JSON for "${filePath}".`);
  }

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((stream) => stream.codec_type === 'video');
  if (!videoStream || !videoStream.codec_name) {
    throw new Error(`No video stream found in "${filePath}".`);
  }
  if (
    typeof videoStream.width !== 'number' ||
    typeof videoStream.height !== 'number' ||
    videoStream.width <= 0 ||
    videoStream.height <= 0
  ) {
    throw new Error(`Video stream in "${filePath}" has invalid dimensions.`);
  }

  const audioStream =
    streams.find((stream) => stream.codec_type === 'audio') ?? null;
  const durationSeconds = Number(
    parsed.format?.duration ?? videoStream.duration ?? Number.NaN,
  );
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error(`Could not determine a valid duration for "${filePath}".`);
  }

  const formatName = parsed.format?.format_name ?? 'unknown';
  const formatTokens = formatName.split(',');
  if (!formatTokens.includes('mp4')) {
    throw new Error(
      `Expected an MP4 container for "${filePath}", but found format "${formatName}".`,
    );
  }

  const sizeBytes = statSync(filePath).size;
  if (sizeBytes <= 0) {
    throw new Error(`File is empty: "${filePath}".`);
  }

  return {
    filePath,
    sizeBytes,
    durationSeconds,
    formatName,
    video: {
      codecName: videoStream.codec_name,
      pixelFormat: videoStream.pix_fmt ?? null,
      width: videoStream.width,
      height: videoStream.height,
      profile: videoStream.profile ?? null,
    },
    audio: audioStream
      ? {
          codecName: audioStream.codec_name ?? 'unknown',
          channels:
            typeof audioStream.channels === 'number'
              ? audioStream.channels
              : null,
        }
      : null,
  };
};

const formatMegabytes = (bytes: number): string => {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const describeMedia = (info: MediaInfo): string => {
  const video = `${info.video.codecName}/${info.video.pixelFormat ?? 'unknown'} ${info.video.width}x${info.video.height}`;
  const audio = info.audio
    ? `${info.audio.codecName}${info.audio.channels ? ` (${info.audio.channels} ch)` : ''}`
    : 'none';
  return `${video}, audio: ${audio}, ${info.durationSeconds.toFixed(2)}s, ${formatMegabytes(info.sizeBytes)}`;
};

const main = (): number => {
  const slug = process.argv[2];
  if (!slug) {
    console.error('Usage: npm run export -- <project-slug>');
    return 1;
  }
  if (!SLUG_PATTERN.test(slug)) {
    console.error(
      `Invalid project slug "${slug}". Use lowercase letters, digits, and hyphens.`,
    );
    return 1;
  }

  const rootDir = process.cwd();
  const rendersDir = path.join(rootDir, 'out', 'renders');
  const exportsDir = path.join(rootDir, 'out', 'exports');
  const inputPath = path.join(rendersDir, `${slug}.mp4`);
  const outputPath = path.join(exportsDir, `${slug}.mp4`);
  const temporaryPath = path.join(exportsDir, `.${slug}.tmp.mp4`);

  if (!existsSync(inputPath)) {
    console.error(
      `Rendered file not found: ${path.join('out', 'renders', `${slug}.mp4`)}. Run "npm run render -- ${slug}" first.`,
    );
    return 1;
  }

  const ffmpegTool = resolveFfmpeg();
  const ffprobeTool = resolveFfprobe();

  // 1. Verify the rendered MP4 before touching the export folder.
  const inputInfo = probeMedia(ffprobeTool.path, inputPath);
  console.log(`Rendered MP4 verified: ${describeMedia(inputInfo)}`);

  // 2. Decide whether stream copy is sufficient, or a compatibility re-encode is needed.
  const canCopyVideo =
    inputInfo.video.codecName === 'h264' &&
    inputInfo.video.pixelFormat === 'yuv420p';
  const canCopyAudio =
    inputInfo.audio === null || inputInfo.audio.codecName === 'aac';

  const ffmpegArgs: string[] = [
    '-y',
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'warning',
    '-i',
    inputPath,
    '-map',
    '0:v:0',
  ];

  if (inputInfo.audio) {
    ffmpegArgs.push('-map', '0:a:0');
  }

  if (canCopyVideo) {
    ffmpegArgs.push('-c:v', 'copy');
  } else {
    // Remotion's JPEG frames can produce full-range yuvj420p H.264. Convert to
    // standard limited-range yuv420p so the export plays correctly everywhere.
    if (inputInfo.video.pixelFormat?.startsWith('yuvj')) {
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

  if (inputInfo.audio) {
    if (canCopyAudio) {
      ffmpegArgs.push('-c:a', 'copy');
    } else {
      ffmpegArgs.push('-c:a', 'aac', '-b:a', '192k');
    }
  } else {
    ffmpegArgs.push('-an');
  }

  ffmpegArgs.push('-movflags', '+faststart', '-f', 'mp4', temporaryPath);

  const rangeConversionNote =
    !canCopyVideo && inputInfo.video.pixelFormat?.startsWith('yuvj')
      ? ' + full-to-limited range conversion'
      : '';

  console.log(
    `Export strategy: video ${canCopyVideo ? 'stream copy' : `H.264 re-encode (libx264, CRF 18, yuv420p)${rangeConversionNote}`}; audio ${
      inputInfo.audio
        ? canCopyAudio
          ? 'stream copy'
          : 'AAC re-encode (192k)'
        : 'none'
    }; +faststart`,
  );

  mkdirSync(exportsDir, {recursive: true});
  rmSync(temporaryPath, {force: true});

  try {
    const ffmpegResult = spawnSync(ffmpegTool.path, ffmpegArgs, {
      encoding: 'utf8',
      timeout: 10 * 60 * 1000,
      windowsHide: true,
    });

    if (ffmpegResult.error) {
      throw new Error(`FFmpeg could not start: ${ffmpegResult.error.message}`);
    }
    if (ffmpegResult.status !== 0) {
      const stderr = (ffmpegResult.stderr ?? '').trim();
      throw new Error(
        `FFmpeg export failed (exit ${String(ffmpegResult.status)})${stderr ? `: ${stderr}` : ''}`,
      );
    }

    // 3. Verify the exported MP4 before promoting it to its final name.
    const outputInfo = probeMedia(ffprobeTool.path, temporaryPath);

    if (outputInfo.video.codecName !== 'h264') {
      throw new Error(
        `Exported video codec is "${outputInfo.video.codecName}", expected h264.`,
      );
    }
    if (outputInfo.video.pixelFormat !== 'yuv420p') {
      throw new Error(
        `Exported pixel format is "${outputInfo.video.pixelFormat ?? 'unknown'}", expected yuv420p.`,
      );
    }
    if (
      outputInfo.video.width !== inputInfo.video.width ||
      outputInfo.video.height !== inputInfo.video.height
    ) {
      throw new Error(
        `Exported dimensions ${outputInfo.video.width}x${outputInfo.video.height} do not match input ${inputInfo.video.width}x${inputInfo.video.height}.`,
      );
    }
    const durationTolerance = Math.max(0.25, inputInfo.durationSeconds * 0.01);
    if (
      Math.abs(outputInfo.durationSeconds - inputInfo.durationSeconds) >
      durationTolerance
    ) {
      throw new Error(
        `Exported duration ${outputInfo.durationSeconds.toFixed(3)}s differs from input ${inputInfo.durationSeconds.toFixed(3)}s.`,
      );
    }
    if (Boolean(outputInfo.audio) !== Boolean(inputInfo.audio)) {
      throw new Error(
        `Exported audio presence (${outputInfo.audio ? 'present' : 'none'}) does not match input (${inputInfo.audio ? 'present' : 'none'}).`,
      );
    }
    if (outputInfo.audio && outputInfo.audio.codecName !== 'aac') {
      throw new Error(
        `Exported audio codec is "${outputInfo.audio.codecName}", expected aac.`,
      );
    }

    rmSync(outputPath, {force: true});
    renameSync(temporaryPath, outputPath);

    const finalInfo = probeMedia(ffprobeTool.path, outputPath);
    console.log(`Export verified: ${describeMedia(finalInfo)}`);
    console.log(
      `Export complete: ${path.join('out', 'exports', `${slug}.mp4`)} (${formatMegabytes(finalInfo.sizeBytes)})`,
    );
    return 0;
  } catch (error) {
    rmSync(temporaryPath, {force: true});
    throw error;
  }
};

try {
  process.exitCode = main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Export failed: ${message}`);
  process.exitCode = 1;
}
