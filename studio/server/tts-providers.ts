import {spawnSync} from 'node:child_process';
import {promises as dnsPromises} from 'node:dns';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {isIP} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  StudioTtsCapabilities,
  StudioTtsProviderStatus,
  StudioTtsStatusResponse,
  StudioTtsVoice,
} from '../shared/api';
import {
  STUDIO_VOICEOVER_SPEED_MAX,
  STUDIO_VOICEOVER_SPEED_MIN,
  STUDIO_VOICEOVER_TEXT_MAX_LENGTH,
} from '../shared/studio-voiceover';

export const STUDIO_TTS_BASE_URL_ENV = 'STUDIO_TTS_BASE_URL';
export const STUDIO_TTS_API_KEY_ENV = 'STUDIO_TTS_API_KEY';
export const STUDIO_TTS_MODEL_ENV = 'STUDIO_TTS_MODEL';
export const STUDIO_TTS_VOICE_ENV = 'STUDIO_TTS_VOICE';
export const STUDIO_TTS_VOICES_ENV = 'STUDIO_TTS_VOICES';
export const STUDIO_TTS_LANGUAGES_ENV = 'STUDIO_TTS_LANGUAGES';
export const STUDIO_TTS_DISABLE_LOCAL_ENV = 'STUDIO_TTS_DISABLE_LOCAL';

export const TTS_PROVIDER_WINDOWS_SAPI = 'windows-sapi';
export const TTS_PROVIDER_OPENAI_COMPATIBLE = 'openai-compatible';

export const DEFAULT_TTS_TIMEOUT_MS = 45_000;
export const DEFAULT_TTS_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_CHARS = STUDIO_VOICEOVER_TEXT_MAX_LENGTH;

export type TtsSynthesisRequest = {
  readonly text: string;
  readonly voiceId: string;
  readonly language: string;
  readonly speed: number;
  readonly pitch: number;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
};

export type TtsAudioFormat = 'wav' | 'mp3' | 'm4a' | 'aac' | 'ogg';

export type TtsSynthesisResult =
  | {readonly ok: true; readonly bytes: Buffer; readonly format: TtsAudioFormat}
  | {readonly ok: false; readonly code: string; readonly message: string};

export type DetectedTtsProvider = {
  readonly status: StudioTtsProviderStatus;
  readonly synthesize:
    | ((request: TtsSynthesisRequest) => Promise<TtsSynthesisResult>)
    | null;
};

export type LocalTtsVoiceProbe = {
  readonly name: string;
  readonly language: string;
};

export type LocalTtsProbeResult =
  | {readonly ok: true; readonly voices: readonly LocalTtsVoiceProbe[]}
  | {readonly ok: false; readonly message: string};

export type RemoteTtsLookupAddress = {
  readonly address: string;
  readonly family?: number;
};

export type RemoteTtsLookup = (
  hostname: string,
) => Promise<readonly RemoteTtsLookupAddress[]>;

export type TtsFetchLike = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export type DetectTtsProvidersOptions = {
  /** Injectable local probe; defaults to PowerShell System.Speech detection. */
  readonly localProbe?: () => Promise<LocalTtsProbeResult>;
  readonly remoteFetch?: TtsFetchLike;
  readonly remoteLookup?: RemoteTtsLookup;
  readonly remoteTimeoutMs?: number;
  readonly remoteMaxResponseBytes?: number;
  /** Skip spawning local probes entirely (useful for isolated tests). */
  readonly disableLocal?: boolean;
};

const WINDOWS_TTS_CAPABILITIES: StudioTtsCapabilities = {
  speed: {
    min: STUDIO_VOICEOVER_SPEED_MIN,
    max: STUDIO_VOICEOVER_SPEED_MAX,
    default: 1,
  },
  pitch: {supported: false, min: 0, max: 0, default: 0},
  formats: ['wav'],
  maxTextLength: MAX_TEXT_CHARS,
};

const REMOTE_TTS_CAPABILITIES: StudioTtsCapabilities = {
  speed: {
    min: STUDIO_VOICEOVER_SPEED_MIN,
    max: STUDIO_VOICEOVER_SPEED_MAX,
    default: 1,
  },
  pitch: {supported: false, min: 0, max: 0, default: 0},
  formats: ['wav'],
  maxTextLength: MAX_TEXT_CHARS,
};

const PROVIDER_MESSAGE_FALLBACK = 'Text-to-speech provider failed safely.';

const normalizeEnvValue = (
  env: NodeJS.ProcessEnv,
  name: string,
): string => {
  const raw = env[name];
  return typeof raw === 'string' ? raw.trim() : '';
};

const isPrivateIpv4 = (address: string): boolean => {
  const parts = address.split('.').map((part) => Number(part));
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51) ||
    (a === 203 && b === 0) ||
    a >= 224
  );
};

/**
 * Returns true when an IP address is not a safe public internet destination.
 * Blocks loopback, private, link-local, metadata, multicast, and reserved
 * ranges for both IPv4 and IPv6 (including IPv4-mapped IPv6).
 */
export const isUnsafeTtsAddress = (address: string): boolean => {
  const normalized = address.trim().toLowerCase();
  const zoneIndex = normalized.indexOf('%');
  const withoutZone =
    zoneIndex >= 0 ? normalized.slice(0, zoneIndex) : normalized;
  if (isIP(withoutZone) === 4) {
    return isPrivateIpv4(withoutZone);
  }
  if (isIP(withoutZone) === 6) {
    if (withoutZone === '::1' || withoutZone === '::') {
      return true;
    }
    if (withoutZone.startsWith('::ffff:')) {
      return isPrivateIpv4(withoutZone.slice('::ffff:'.length));
    }
    const firstGroup = Number.parseInt(withoutZone.split(':')[0] ?? '', 16);
    if (!Number.isFinite(firstGroup)) {
      return true;
    }
    return (
      (firstGroup & 0xfe00) === 0xfc00 ||
      (firstGroup & 0xffc0) === 0xfe80 ||
      (firstGroup & 0xff00) === 0xff00
    );
  }
  return true;
};

const validateRemoteBaseUrl = (
  raw: string,
): {readonly ok: true; readonly url: URL} | {readonly ok: false; readonly message: string} => {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return {ok: false, message: 'Remote TTS base URL is not a valid URL.'};
  }
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      message: 'Remote TTS base URL must use HTTPS.',
    };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      message: 'Remote TTS base URL must not include embedded credentials.',
    };
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return {
      ok: false,
      message: 'Remote TTS base URL must not include a query string or fragment.',
    };
  }
  if (parsed.port.length > 0 && parsed.port !== '443') {
    return {
      ok: false,
      message: 'Remote TTS base URL must use the standard HTTPS port.',
    };
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return {
      ok: false,
      message: 'Remote TTS base URL must not target local hostnames.',
    };
  }
  if (isIP(hostname) !== 0 && isUnsafeTtsAddress(hostname)) {
    return {
      ok: false,
      message: 'Remote TTS base URL must not target private or local addresses.',
    };
  }
  return {ok: true, url: parsed};
};

const rateFromSpeed = (speed: number): number => {
  return Math.max(-10, Math.min(10, Math.round((speed - 1) * 10)));
};

const defaultWindowsProbe = (): LocalTtsProbeResult => {
  const script = [
    "$ErrorActionPreference='Stop'",
    'try {',
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    '$lines = @()',
    'foreach ($v in $s.GetInstalledVoices()) {',
    '  if ($v.Enabled) { $lines += ($v.VoiceInfo.Name + "|" + $v.VoiceInfo.Culture.Name) }',
    '}',
    '$s.Dispose()',
    '[Console]::Out.Write(($lines -join "`n"))',
    '} catch { exit 1 }',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0) {
    return {ok: false, message: 'Local Windows speech synthesis is unavailable.'};
  }
  const voices = (result.stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .flatMap((line) => {
      const separator = line.indexOf('|');
      if (separator <= 0) {
        return [];
      }
      const name = line.slice(0, separator).trim();
      const language = line.slice(separator + 1).trim();
      if (
        !/^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,119}$/.test(name) ||
        !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language)
      ) {
        return [];
      }
      return [{name, language}];
    });
  return {ok: true, voices};
};

let cachedDefaultProbe: LocalTtsProbeResult | null = null;
const runDefaultProbe = (): LocalTtsProbeResult => {
  if (cachedDefaultProbe === null) {
    cachedDefaultProbe = defaultWindowsProbe();
  }
  return cachedDefaultProbe;
};

const WINDOWS_SAPI_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'try {',
  'Add-Type -AssemblyName System.Speech',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  'try {',
  '  $s.SelectVoice($env:STUDIO_TTS_VOICE)',
  '  $s.Rate = [int]$env:STUDIO_TTS_RATE',
  '  $s.SetOutputToWaveFile($env:STUDIO_TTS_OUTPUT)',
  '  $text = [System.IO.File]::ReadAllText($env:STUDIO_TTS_INPUT, [System.Text.Encoding]::UTF8)',
  '  $s.Speak($text)',
  '} finally { $s.Dispose() }',
  '} catch { [Console]::Error.WriteLine("TTS synthesis failed"); exit 1 }',
].join('\n');

const synthesizeWindowsSapi = (
  request: TtsSynthesisRequest,
  voiceNames: ReadonlySet<string>,
): TtsSynthesisResult => {
  if (!voiceNames.has(request.voiceId)) {
    return {
      ok: false,
      code: 'TTS_VOICE_UNAVAILABLE',
      message: 'The selected local voice is not available.',
    };
  }
  if (request.pitch !== 0) {
    return {
      ok: false,
      code: 'TTS_SETTINGS_UNSUPPORTED',
      message: 'Local Windows speech synthesis does not support pitch adjustment.',
    };
  }
  let tempDir: string | null = null;
  try {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'ai-video-studio-tts-'));
    const textPath = path.join(tempDir, 'input.txt');
    const scriptPath = path.join(tempDir, 'synthesize.ps1');
    const outputPath = path.join(tempDir, 'output.wav');
    writeFileSync(textPath, request.text, {encoding: 'utf8', mode: 0o600});
    writeFileSync(scriptPath, WINDOWS_SAPI_SCRIPT, {
      encoding: 'utf8',
      mode: 0o600,
    });
    const childEnv: NodeJS.ProcessEnv = {
      SystemRoot: process.env.SystemRoot,
      windir: process.env.windir,
      PATH: process.env.PATH ?? process.env.Path,
      TEMP: tempDir,
      TMP: tempDir,
      STUDIO_TTS_INPUT: textPath,
      STUDIO_TTS_OUTPUT: outputPath,
      STUDIO_TTS_VOICE: request.voiceId,
      STUDIO_TTS_RATE: String(rateFromSpeed(request.speed)),
    };
    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
      ],
      {
        encoding: 'utf8',
        env: childEnv,
        timeout: Math.min(request.timeoutMs, 60_000),
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
    );
    if (result.error) {
      const isTimeout =
        (result.error as {readonly code?: string}).code === 'ETIMEDOUT';
      return {
        ok: false,
        code: isTimeout ? 'TTS_TIMEOUT' : 'TTS_SYNTHESIS_FAILED',
        message: isTimeout
          ? 'Local speech synthesis timed out.'
          : 'Local speech synthesis failed.',
      };
    }
    if (result.status !== 0) {
      return {
        ok: false,
        code: 'TTS_SYNTHESIS_FAILED',
        message: 'Local speech synthesis failed.',
      };
    }
    if (!existsSync(outputPath)) {
      return {
        ok: false,
        code: 'TTS_INVALID_AUDIO',
        message: 'Local speech synthesis produced no audio.',
      };
    }
    const stats = statSync(outputPath);
    if (stats.size === 0 || stats.size > request.maxResponseBytes) {
      return {
        ok: false,
        code: 'TTS_RESPONSE_TOO_LARGE',
        message: 'Local speech synthesis output exceeds the safe size limit.',
      };
    }
    const bytes = readFileSync(outputPath);
    if (
      bytes.length < 12 ||
      bytes.subarray(0, 4).toString('ascii') !== 'RIFF' ||
      bytes.subarray(8, 12).toString('ascii') !== 'WAVE'
    ) {
      return {
        ok: false,
        code: 'TTS_INVALID_AUDIO',
        message: 'Local speech synthesis returned invalid audio.',
      };
    }
    return {ok: true, bytes, format: 'wav'};
  } catch {
    return {
      ok: false,
      code: 'TTS_SYNTHESIS_FAILED',
      message: 'Local speech synthesis failed.',
    };
  } finally {
    if (tempDir !== null) {
      try {
        rmSync(tempDir, {recursive: true, force: true});
      } catch {
        // Best-effort cleanup only.
      }
    }
  }
};

const parseCommaList = (raw: string): readonly string[] => {
  return [
    ...new Set(
      raw
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ];
};

const readLimitedFetchBody = async (
  response: Response,
  maxBytes: number,
): Promise<Buffer | null> => {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null && /^\d+$/.test(contentLength.trim())) {
    if (Number(contentLength.trim()) > maxBytes) {
      return null;
    }
  }
  if (response.body !== null) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) {
          break;
        }
        if (value === undefined) {
          continue;
        }
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancellation errors while enforcing the size limit.
          }
          return null;
        }
        chunks.push(value);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore lock release errors.
      }
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  }
  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > maxBytes) {
    return null;
  }
  return Buffer.from(arrayBuffer);
};

const defaultRemoteLookup: RemoteTtsLookup = async (hostname) => {
  const results = await dnsPromises.lookup(hostname, {all: true, verbatim: true});
  return results.map((entry) => ({address: entry.address, family: entry.family}));
};

const createRemoteProvider = (
  env: NodeJS.ProcessEnv,
  options: DetectTtsProvidersOptions,
): DetectedTtsProvider => {
  const baseUrlRaw = normalizeEnvValue(env, STUDIO_TTS_BASE_URL_ENV);
  const apiKey = normalizeEnvValue(env, STUDIO_TTS_API_KEY_ENV);
  const model = normalizeEnvValue(env, STUDIO_TTS_MODEL_ENV);
  const singleVoice = normalizeEnvValue(env, STUDIO_TTS_VOICE_ENV);
  const voiceListRaw = normalizeEnvValue(env, STUDIO_TTS_VOICES_ENV);
  const languageListRaw = normalizeEnvValue(env, STUDIO_TTS_LANGUAGES_ENV);
  const apiKeyPresent = apiKey.length > 0;
  const base = {
    id: TTS_PROVIDER_OPENAI_COMPATIBLE,
    label: 'OpenAI-compatible TTS endpoint',
    kind: 'remote' as const,
    apiKeyEnvVar: STUDIO_TTS_API_KEY_ENV,
    apiKeyPresent,
    capabilities: REMOTE_TTS_CAPABILITIES,
  };

  const makeUnavailable = (
    status: StudioTtsProviderStatus['status'],
    message: string,
    languages: readonly string[] = ['en-US'],
    voices: readonly StudioTtsVoice[] = [],
  ): DetectedTtsProvider => ({
    status: {
      ...base,
      status,
      available: false,
      message,
      languages,
      voices,
    },
    synthesize: null,
  });

  if (
    baseUrlRaw.length === 0 &&
    !apiKeyPresent &&
    model.length === 0 &&
    singleVoice.length === 0 &&
    voiceListRaw.length === 0
  ) {
    return makeUnavailable(
      'config-missing',
      `Remote TTS is not configured. Set ${STUDIO_TTS_BASE_URL_ENV}, ${STUDIO_TTS_MODEL_ENV}, ${STUDIO_TTS_VOICE_ENV}, and ${STUDIO_TTS_API_KEY_ENV} on the server.`,
    );
  }
  if (baseUrlRaw.length === 0) {
    return makeUnavailable(
      'config-invalid',
      `Remote TTS requires ${STUDIO_TTS_BASE_URL_ENV}.`,
    );
  }
  const validatedUrl = validateRemoteBaseUrl(baseUrlRaw);
  if (!validatedUrl.ok) {
    return makeUnavailable('config-invalid', validatedUrl.message);
  }
  if (!apiKeyPresent) {
    return makeUnavailable(
      'api-key-missing',
      `Remote TTS API key is missing. Set ${STUDIO_TTS_API_KEY_ENV} on the server.`,
    );
  }
  if (model.length === 0) {
    return makeUnavailable(
      'config-invalid',
      `Remote TTS requires ${STUDIO_TTS_MODEL_ENV}.`,
    );
  }
  const voiceIds = parseCommaList(
    voiceListRaw.length > 0 ? voiceListRaw : singleVoice,
  );
  if (voiceIds.length === 0) {
    return makeUnavailable(
      'config-invalid',
      `Remote TTS requires ${STUDIO_TTS_VOICE_ENV} or ${STUDIO_TTS_VOICES_ENV}.`,
    );
  }
  if (
    voiceIds.some(
      (voiceId) => !/^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,119}$/.test(voiceId),
    )
  ) {
    return makeUnavailable(
      'config-invalid',
      'Remote TTS voice identifiers are not valid.',
    );
  }
  const languages = parseCommaList(
    languageListRaw.length > 0 ? languageListRaw : 'en-US',
  );
  if (
    languages.length === 0 ||
    languages.some(
      (language) => !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language),
    )
  ) {
    return makeUnavailable(
      'config-invalid',
      'Remote TTS language identifiers are not valid.',
    );
  }
  const voices: readonly StudioTtsVoice[] = voiceIds.map((voiceId) => ({
    id: voiceId,
    name: voiceId,
    language: languages[0] ?? 'en-US',
  }));
  const fetchImpl = options.remoteFetch ?? fetch;
  const lookup = options.remoteLookup ?? defaultRemoteLookup;
  const timeoutMs = options.remoteTimeoutMs ?? DEFAULT_TTS_TIMEOUT_MS;
  const maxResponseBytes =
    options.remoteMaxResponseBytes ?? DEFAULT_TTS_MAX_RESPONSE_BYTES;

  const synthesize = async (
    request: TtsSynthesisRequest,
  ): Promise<TtsSynthesisResult> => {
    if (!voices.some((voice) => voice.id === request.voiceId)) {
      return {
        ok: false,
        code: 'TTS_VOICE_UNAVAILABLE',
        message: 'The selected remote voice is not configured.',
      };
    }
    if (request.pitch !== 0) {
      return {
        ok: false,
        code: 'TTS_SETTINGS_UNSUPPORTED',
        message: 'The remote TTS provider does not support pitch adjustment.',
      };
    }
    const urlCheck = validateRemoteBaseUrl(baseUrlRaw);
    if (!urlCheck.ok) {
      return {
        ok: false,
        code: 'TTS_PROVIDER_CONFIG_INVALID',
        message: urlCheck.message,
      };
    }
    const hostname = urlCheck.url.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '');
    if (isIP(hostname) === 0) {
      let addresses: readonly RemoteTtsLookupAddress[];
      try {
        addresses = await lookup(hostname);
      } catch {
        return {
          ok: false,
          code: 'TTS_NETWORK_ERROR',
          message: 'Remote TTS host could not be resolved.',
        };
      }
      if (
        addresses.length === 0 ||
        addresses.some((entry) => isUnsafeTtsAddress(entry.address))
      ) {
        return {
          ok: false,
          code: 'TTS_URL_BLOCKED',
          message: 'Remote TTS host resolved to a blocked address.',
        };
      }
    }
    const controller = new AbortController();
    const effectiveTimeout = Math.max(
      1,
      Math.min(request.timeoutMs, timeoutMs),
    );
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);
    try {
      const endpoint = `${baseUrlRaw.replace(/\/+$/, '')}/audio/speech`;
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          Accept: 'audio/wav, audio/mpeg, application/octet-stream',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          input: request.text,
          voice: request.voiceId,
          response_format: 'wav',
          speed: request.speed,
        }),
        redirect: 'manual',
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        return {
          ok: false,
          code: 'TTS_URL_BLOCKED',
          message: 'Remote TTS redirects are not allowed.',
        };
      }
      if (!response.ok) {
        return {
          ok: false,
          code: 'TTS_PROVIDER_ERROR',
          message: `Remote TTS provider returned HTTP ${response.status}.`,
        };
      }
      const contentType = (
        response.headers.get('content-type') ?? ''
      ).toLowerCase();
      if (
        contentType.includes('text/html') ||
        contentType.includes('application/json')
      ) {
        return {
          ok: false,
          code: 'TTS_INVALID_AUDIO',
          message: 'Remote TTS provider returned a non-audio response.',
        };
      }
      const limit = Math.min(request.maxResponseBytes, maxResponseBytes);
      const bytes = await readLimitedFetchBody(response, limit);
      if (bytes === null) {
        return {
          ok: false,
          code: 'TTS_RESPONSE_TOO_LARGE',
          message: 'Remote TTS response exceeds the safe size limit.',
        };
      }
      if (
        bytes.length < 12 ||
        bytes.subarray(0, 4).toString('ascii') !== 'RIFF' ||
        bytes.subarray(8, 12).toString('ascii') !== 'WAVE'
      ) {
        return {
          ok: false,
          code: 'TTS_INVALID_AUDIO',
          message: 'Remote TTS provider returned invalid audio.',
        };
      }
      return {ok: true, bytes, format: 'wav'};
    } catch (error) {
      const aborted =
        controller.signal.aborted ||
        (error instanceof Error &&
          (error.name === 'AbortError' || error.name === 'TimeoutError'));
      return {
        ok: false,
        code: aborted ? 'TTS_TIMEOUT' : 'TTS_NETWORK_ERROR',
        message: aborted
          ? 'Remote TTS request timed out.'
          : 'Remote TTS request failed safely.',
      };
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    status: {
      ...base,
      status: 'ready',
      available: true,
      message: `Remote TTS configured with model "${model}".`,
      languages,
      voices,
    },
    synthesize,
  };
};

const createWindowsProvider = async (
  env: NodeJS.ProcessEnv,
  options: DetectTtsProvidersOptions,
): Promise<DetectedTtsProvider> => {
  const base = {
    id: TTS_PROVIDER_WINDOWS_SAPI,
    label: 'Windows local speech (System.Speech)',
    kind: 'local' as const,
    apiKeyEnvVar: null,
    apiKeyPresent: false,
    capabilities: WINDOWS_TTS_CAPABILITIES,
  };
  const makeUnavailable = (
    status: StudioTtsProviderStatus['status'],
    message: string,
  ): DetectedTtsProvider => ({
    status: {
      ...base,
      status,
      available: false,
      message,
      languages: [],
      voices: [],
    },
    synthesize: null,
  });
  if (options.disableLocal === true) {
    return makeUnavailable(
      'unavailable',
      'Local speech synthesis is disabled for this server.',
    );
  }
  if (normalizeEnvValue(env, STUDIO_TTS_DISABLE_LOCAL_ENV) === '1') {
    return makeUnavailable(
      'unavailable',
      `Local speech synthesis is disabled by ${STUDIO_TTS_DISABLE_LOCAL_ENV}.`,
    );
  }
  if (process.platform !== 'win32' && options.localProbe === undefined) {
    return makeUnavailable(
      'unavailable',
      'Local Windows speech synthesis is only available on Windows.',
    );
  }
  let probe: LocalTtsProbeResult;
  if (options.localProbe !== undefined) {
    try {
      probe = await options.localProbe();
    } catch {
      probe = {
        ok: false,
        message: 'Local speech synthesis probe failed.',
      };
    }
  } else {
    probe = runDefaultProbe();
  }
  if (!probe.ok) {
    return makeUnavailable('unavailable', probe.message);
  }
  const voices: readonly StudioTtsVoice[] = probe.voices.map((voice) => ({
    id: voice.name,
    name: voice.name,
    language: voice.language,
  }));
  if (voices.length === 0) {
    return makeUnavailable(
      'unavailable',
      'No local Windows speech voices are installed.',
    );
  }
  const languages = [...new Set(voices.map((voice) => voice.language))].sort();
  const voiceNames = new Set(voices.map((voice) => voice.id));
  return {
    status: {
      ...base,
      status: 'ready',
      available: true,
      message: `Local Windows speech synthesis is available with ${voices.length} voice(s).`,
      languages,
      voices,
    },
    synthesize: async (request) => synthesizeWindowsSapi(request, voiceNames),
  };
};

/**
 * Detects configured TTS providers without making live network requests or
 * returning any credential values. DeepSeek/text-only chat configuration is
 * intentionally never treated as an audio provider.
 */
export const detectTtsProviders = async (
  env: NodeJS.ProcessEnv,
  options: DetectTtsProvidersOptions = {},
): Promise<readonly DetectedTtsProvider[]> => {
  const local = await createWindowsProvider(env, options);
  const remote = createRemoteProvider(env, options);
  return [local, remote];
};

export const buildStudioTtsStatusResponse = (
  providers: readonly DetectedTtsProvider[],
): StudioTtsStatusResponse => {
  const statuses = providers.map((provider) => provider.status);
  const availableProviderIds = statuses
    .filter((status) => status.available)
    .map((status) => status.id);
  const defaultProviderId = availableProviderIds[0] ?? null;
  return {
    providers: statuses,
    availableProviderIds,
    defaultProviderId,
    message:
      defaultProviderId === null
        ? 'No TTS provider is currently available. Narration text can still be edited.'
        : `Available TTS providers: ${availableProviderIds.join(', ')}.`,
  };
};

export const getStudioTtsStatus = async (
  env: NodeJS.ProcessEnv,
  options: DetectTtsProvidersOptions = {},
): Promise<StudioTtsStatusResponse> => {
  const providers = await detectTtsProviders(env, options);
  return buildStudioTtsStatusResponse(providers);
};

export const TTS_PROVIDER_FAILURE_FALLBACK = PROVIDER_MESSAGE_FALLBACK;
