import {spawnSync} from 'node:child_process';
import {
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  StudioVoiceoverGenerateResponse,
} from '../shared/api';
import {isValidStudioSlug} from '../shared/slug';
import {
  isValidStudioVoiceoverLanguage,
  isValidStudioVoiceoverPitch,
  isValidStudioVoiceoverProviderId,
  isValidStudioVoiceoverSpeed,
  isValidStudioVoiceoverText,
  isValidStudioVoiceoverVoiceId,
} from '../shared/studio-voiceover';
import {resolveFfprobe} from '../../scripts/lib/ffmpeg';
import {
  storeStudioGeneratedAudioAsset,
} from './assets';
import {
  buildStudioTtsStatusResponse,
  DEFAULT_TTS_MAX_RESPONSE_BYTES,
  DEFAULT_TTS_TIMEOUT_MS,
  detectTtsProviders,
  type DetectTtsProvidersOptions,
  type DetectedTtsProvider,
  type TtsSynthesisRequest,
  type TtsSynthesisResult,
} from './tts-providers';
import {loadStudioDocumentProjectContext} from './studio-document-validation';
import {collectSecretValues, sanitizeStudioText} from './sanitize';

const MAX_STUDIO_VOICEOVER_GENERATION_SECONDS = 600;
const MAX_STUDIO_VOICEOVER_FILE_BYTES = 32 * 1024 * 1024;
const ALLOWED_AUDIO_CODECS = new Set([
  'mp3',
  'aac',
  'vorbis',
  'opus',
  'flac',
]);
const ACTIVE_GENERATIONS = new Set<string>();

export type StudioAudioProbeResult =
  | {
      readonly ok: true;
      readonly durationSeconds: number;
      readonly codec: string;
    }
  | {readonly ok: false; readonly message: string};

/** Validates a local audio file with ffprobe and returns its playable duration. */
export const probeStudioAudioFile = (
  filePath: string,
): StudioAudioProbeResult => {
  let ffprobePath: string;
  try {
    ffprobePath = resolveFfprobe().path;
  } catch {
    return {ok: false, message: 'FFprobe is unavailable for audio validation.'};
  }
  const result = spawnSync(
    ffprobePath,
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration:stream=codec_type,codec_name',
      '-of',
      'json',
      filePath,
    ],
    {
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0) {
    return {ok: false, message: 'Generated audio could not be validated.'};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout ?? '') as unknown;
  } catch {
    return {ok: false, message: 'Generated audio metadata could not be read.'};
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {ok: false, message: 'Generated audio metadata is invalid.'};
  }
  const record = parsed as Record<string, unknown>;
  const format = record.format;
  const streams = record.streams;
  const durationRaw =
    format !== null && typeof format === 'object' && !Array.isArray(format)
      ? (format as Record<string, unknown>).duration
      : undefined;
  const durationSeconds = Number(durationRaw);
  if (
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0 ||
    durationSeconds > MAX_STUDIO_VOICEOVER_GENERATION_SECONDS
  ) {
    return {ok: false, message: 'Generated audio duration is invalid.'};
  }
  if (!Array.isArray(streams)) {
    return {ok: false, message: 'Generated audio has no audio stream.'};
  }
  const audioStream = streams.find(
    (stream) =>
      stream !== null &&
      typeof stream === 'object' &&
      !Array.isArray(stream) &&
      (stream as Record<string, unknown>).codec_type === 'audio',
  ) as Record<string, unknown> | undefined;
  const codec =
    audioStream !== undefined && typeof audioStream.codec_name === 'string'
      ? audioStream.codec_name
      : null;
  if (
    codec === null ||
    !(ALLOWED_AUDIO_CODECS.has(codec) || codec.startsWith('pcm_'))
  ) {
    return {ok: false, message: 'Generated audio has no supported audio stream.'};
  }
  return {ok: true, durationSeconds, codec};
};

export type StudioVoiceoverGenerationFailureResult = Extract<
  StudioVoiceoverGenerateResponse,
  {readonly ok: false}
>;

export type GenerateStudioVoiceoverOptions = {
  /** Explicit provider list (for tests/mocks). Defaults to detection. */
  readonly providers?: readonly DetectedTtsProvider[];
  readonly detectOptions?: DetectTtsProvidersOptions;
  readonly timeoutMs?: number;
  readonly probeAudio?: (filePath: string) => StudioAudioProbeResult;
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const failure = (
  voiceoverId: string,
  code: string,
  message: string,
  secrets: readonly string[],
): StudioVoiceoverGenerationFailureResult => {
  return {
    ok: false,
    voiceoverId,
    code,
    message: sanitizeStudioText(
      message,
      'Voiceover generation failed safely.',
      secrets,
    ),
  };
};

const PROVIDER_STATUS_FAILURES: Readonly<Record<string, string>> = {
  unavailable: 'TTS_PROVIDER_UNAVAILABLE',
  'api-key-missing': 'TTS_PROVIDER_API_KEY_MISSING',
  'config-missing': 'TTS_PROVIDER_CONFIG_MISSING',
  'config-invalid': 'TTS_PROVIDER_CONFIG_INVALID',
};

const synthesizeWithTimeout = async (
  synthesize: (request: TtsSynthesisRequest) => Promise<TtsSynthesisResult>,
  request: TtsSynthesisRequest,
): Promise<TtsSynthesisResult> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<TtsSynthesisResult>((resolve) => {
      timer = setTimeout(() => {
        resolve({
          ok: false,
          code: 'TTS_TIMEOUT',
          message: 'Text-to-speech synthesis timed out.',
        });
      }, Math.max(1, request.timeoutMs));
    });
    return await Promise.race([synthesize(request), timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
};

export const generateStudioVoiceover = async (
  rootDir: string,
  env: NodeJS.ProcessEnv,
  slug: string,
  input: unknown,
  options: GenerateStudioVoiceoverOptions = {},
): Promise<StudioVoiceoverGenerateResponse> => {
  const secrets = collectSecretValues(env);
  const rawVoiceoverId =
    isPlainRecord(input) && typeof input.voiceoverId === 'string'
      ? input.voiceoverId
      : '';
  if (!isValidStudioSlug(slug)) {
    return failure(rawVoiceoverId, 'INVALID_SLUG', 'The project slug is not valid.', secrets);
  }
  if (!isPlainRecord(input)) {
    return failure(rawVoiceoverId, 'INVALID_REQUEST', 'Voiceover request must be a JSON object.', secrets);
  }
  const allowedKeys = new Set([
    'voiceoverId',
    'text',
    'provider',
    'voiceId',
    'language',
    'speed',
    'pitch',
  ]);
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    return failure(rawVoiceoverId, 'INVALID_REQUEST', 'Voiceover request contains an unexpected field.', secrets);
  }
  const {voiceoverId, text, provider: providerId, voiceId, language, speed, pitch} = input;
  if (
    typeof voiceoverId !== 'string' ||
    !/^[A-Za-z][A-Za-z0-9_-]*$/.test(voiceoverId) ||
    voiceoverId.length > 100
  ) {
    return failure(rawVoiceoverId, 'INVALID_REQUEST', 'Voiceover id is not valid.', secrets);
  }
  if (!isValidStudioVoiceoverText(text)) {
    return failure(
      voiceoverId,
      'INVALID_REQUEST',
      'Narration text must be non-empty and within the supported length.',
      secrets,
    );
  }
  if (
    !isValidStudioVoiceoverProviderId(providerId) ||
    !isValidStudioVoiceoverVoiceId(voiceId) ||
    !isValidStudioVoiceoverLanguage(language) ||
    !isValidStudioVoiceoverSpeed(speed) ||
    !isValidStudioVoiceoverPitch(pitch)
  ) {
    return failure(
      voiceoverId,
      'INVALID_REQUEST',
      'Voiceover provider, voice, language, speed, or pitch is not valid.',
      secrets,
    );
  }

  const generationKey = `${path.resolve(rootDir)}|${slug}|${voiceoverId}`;
  if (ACTIVE_GENERATIONS.has(generationKey)) {
    return failure(
      voiceoverId,
      'TTS_GENERATION_IN_PROGRESS',
      'Narration generation is already in progress for this voiceover.',
      secrets,
    );
  }
  ACTIVE_GENERATIONS.add(generationKey);

  try {
    const context = await loadStudioDocumentProjectContext(rootDir, slug);
    if (!context.valid) {
      const first = context.errors[0];
      const code =
        first?.code === 'PROJECT_NOT_FOUND'
          ? 'PROJECT_NOT_FOUND'
          : first?.code === 'INVALID_SLUG'
            ? 'INVALID_SLUG'
            : 'PROJECT_INVALID';
      return failure(
        voiceoverId,
        code,
        code === 'PROJECT_NOT_FOUND'
          ? 'Project was not found.'
          : 'Project is not valid for voiceover generation.',
        secrets,
      );
    }
    const fps = context.context.project.project.fps;
    if (!Number.isInteger(fps) || fps < 1) {
      return failure(voiceoverId, 'PROJECT_INVALID', 'Project frame rate is not valid.', secrets);
    }

    const providers =
      options.providers ??
      (await detectTtsProviders(env, options.detectOptions ?? {}));
    const provider = providers.find(
      (candidate) => candidate.status.id === providerId,
    );
    if (provider === undefined) {
      return failure(
        voiceoverId,
        'TTS_PROVIDER_UNKNOWN',
        'The selected TTS provider is not available on this server.',
        secrets,
      );
    }
    if (!provider.status.available || provider.synthesize === null) {
      return failure(
        voiceoverId,
        PROVIDER_STATUS_FAILURES[provider.status.status] ??
          'TTS_PROVIDER_UNAVAILABLE',
        provider.status.message,
        secrets,
      );
    }
    const capabilities = provider.status.capabilities;
    if (
      speed < capabilities.speed.min ||
      speed > capabilities.speed.max ||
      !Number.isFinite(speed)
    ) {
      return failure(
        voiceoverId,
        'TTS_SETTINGS_UNSUPPORTED',
        'The selected speed is outside the provider supported range.',
        secrets,
      );
    }
    if (capabilities.pitch.supported) {
      if (pitch < capabilities.pitch.min || pitch > capabilities.pitch.max) {
        return failure(
          voiceoverId,
          'TTS_SETTINGS_UNSUPPORTED',
          'The selected pitch is outside the provider supported range.',
          secrets,
        );
      }
    } else if (pitch !== 0) {
      return failure(
        voiceoverId,
        'TTS_SETTINGS_UNSUPPORTED',
        'The selected provider does not support pitch adjustment.',
        secrets,
      );
    }
    if (!provider.status.voices.some((voice) => voice.id === voiceId)) {
      return failure(
        voiceoverId,
        'TTS_VOICE_UNAVAILABLE',
        'The selected voice is not available for this provider.',
        secrets,
      );
    }
    if (!provider.status.languages.includes(language)) {
      return failure(
        voiceoverId,
        'TTS_LANGUAGE_UNSUPPORTED',
        'The selected language is not available for this provider.',
        secrets,
      );
    }
    if (text.length > capabilities.maxTextLength) {
      return failure(
        voiceoverId,
        'TTS_TEXT_TOO_LONG',
        'Narration text exceeds the provider supported length.',
        secrets,
      );
    }

    const timeoutMs = Math.max(
      1,
      options.timeoutMs ??
        options.detectOptions?.remoteTimeoutMs ??
        DEFAULT_TTS_TIMEOUT_MS,
    );
    const maxResponseBytes = Math.min(
      MAX_STUDIO_VOICEOVER_FILE_BYTES,
      options.detectOptions?.remoteMaxResponseBytes ??
        DEFAULT_TTS_MAX_RESPONSE_BYTES,
    );
    let synthesis: TtsSynthesisResult;
    try {
      synthesis = await synthesizeWithTimeout(provider.synthesize, {
        text,
        voiceId,
        language,
        speed,
        pitch,
        timeoutMs,
        maxResponseBytes,
      });
    } catch {
      return failure(
        voiceoverId,
        'TTS_PROVIDER_FAILED',
        'The TTS provider failed safely.',
        secrets,
      );
    }
    if (!synthesis.ok) {
      return failure(voiceoverId, synthesis.code, synthesis.message, secrets);
    }
    if (
      synthesis.bytes.length === 0 ||
      synthesis.bytes.length > maxResponseBytes
    ) {
      return failure(
        voiceoverId,
        'TTS_INVALID_AUDIO',
        'Generated audio is empty or exceeds the safe size limit.',
        secrets,
      );
    }

    let tempDir: string | null = null;
    let durationSeconds: number;
    try {
      tempDir = mkdtempSync(path.join(os.tmpdir(), 'ai-video-studio-vo-'));
      const tempAudioPath = path.join(tempDir, `sample.${synthesis.format}`);
      writeFileSync(tempAudioPath, synthesis.bytes, {mode: 0o600});
      const fileStats = statSync(tempAudioPath);
      if (
        fileStats.size === 0 ||
        fileStats.size > maxResponseBytes
      ) {
        return failure(
          voiceoverId,
          'TTS_INVALID_AUDIO',
          'Generated audio size is not valid.',
          secrets,
        );
      }
      const probe = (options.probeAudio ?? probeStudioAudioFile)(tempAudioPath);
      if (!probe.ok) {
        return failure(voiceoverId, 'TTS_INVALID_AUDIO', probe.message, secrets);
      }
      durationSeconds = probe.durationSeconds;
    } finally {
      if (tempDir !== null) {
        try {
          rmSync(tempDir, {recursive: true, force: true});
        } catch {
          // Best-effort cleanup only.
        }
      }
    }

    const durationInFrames = Math.max(
      1,
      Math.ceil(durationSeconds * fps),
    );
    const baseName =
      `voiceover_${voiceoverId.toLowerCase()}`.replace(/[^a-z0-9_-]/g, '_').slice(0, 60) ||
      'voiceover';
    const stored = storeStudioGeneratedAudioAsset(rootDir, slug, {
      baseName,
      extension: synthesis.format,
      bytes: synthesis.bytes,
    });
    if (!stored.ok) {
      return failure(
        voiceoverId,
        stored.code === 'ASSET_IMPORT_TOO_LARGE' ||
          stored.code === 'ASSET_IMPORT_UNSUPPORTED' ||
          stored.code === 'ASSET_IMPORT_INVALID'
          ? 'TTS_INVALID_AUDIO'
          : stored.code,
        stored.message,
        secrets,
      );
    }
    return {
      ok: true,
      voiceoverId,
      provider: provider.status.id,
      voiceId,
      language,
      speed,
      pitch,
      asset: stored.response.asset,
      format: synthesis.format,
      durationSeconds,
      durationInFrames,
    };
  } catch {
    return failure(
      voiceoverId,
      'TTS_GENERATION_FAILED',
      'Voiceover generation failed safely.',
      secrets,
    );
  } finally {
    ACTIVE_GENERATIONS.delete(generationKey);
  }
};

export const getStudioTtsStatusForEnv = async (
  env: NodeJS.ProcessEnv,
  options: DetectTtsProvidersOptions = {},
) => {
  const providers = await detectTtsProviders(env, options);
  return {
    providerStatus: buildStudioTtsStatusResponse(providers),
    providers,
  };
};
