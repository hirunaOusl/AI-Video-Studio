import {createReadStream} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {
  StudioApiError,
  StudioDocumentResponse,
  StudioDocumentWriteResponse,
  StudioHealthResponse,
  StudioProjectAssetsResponse,
  StudioPublishResponse,
} from '../shared/api';
import {isValidStudioSlug} from '../shared/slug';
import {
  importStudioProjectAsset,
  listStudioProjectAssets,
  listStudioProjectAudioAssets,
  readStudioProjectMediaAsset,
  removeStudioProjectAsset,
  type StudioProjectAssetsFailureCode,
} from './assets';
import {
  buildStudioClient,
  invalidateStudioClientBundle,
  type StudioClientBundle,
} from './client-bundle';
import {
  getStudioAiStatus,
  getStudioProjectDetail,
  getStudioProjectScenes,
  getStudioProjectValidation,
  listStudioProjects,
} from './projects';
import {
  collectSecretValues,
  sanitizeSafeErrorCode,
  sanitizeStudioText,
} from './sanitize';
import {
  readStudioDocument,
  writeStudioDocument,
} from './studio-store';
import {
  initializeStudioDocument,
  publishStudioDocument,
} from './studio-publish';
import {
  applyStudioAiDraft,
  approveStudioAiDraft,
  generateStudioAiDraft,
  inspectStudioAiDraft,
} from './ai-workflow';
import {
  StudioRenderJobManager,
  type StudioExportFailure,
} from './render-jobs';
import {
  createStudioProject,
  deleteStudioProject,
  duplicateStudioProject,
  renameStudioProject,
  synchronizeProjectRegistry,
  type StudioProjectOperationResult,
} from './project-management';
import {
  buildStudioTtsStatusResponse,
  detectTtsProviders,
  type DetectedTtsProvider,
} from './tts-providers';
import {
  generateStudioVoiceover,
  probeStudioAudioFile,
  type StudioAudioProbeResult,
} from './voiceovers';
import {
  buildStudioImageStatusResponse,
  detectImageProviders,
  type DetectedImageProvider,
} from './image-providers';
import {generateStudioImage} from './images';

export const STUDIO_HOST = '127.0.0.1';
export const DEFAULT_STUDIO_PORT = 4310;
export const MAX_STUDIO_DOCUMENT_BODY_BYTES = 1024 * 1024;
export const MAX_STUDIO_ASSET_IMPORT_BODY_BYTES = 48 * 1024 * 1024;

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store',
};

const HTML_SHELL = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="description" content="Local read-only studio for validated Remotion video projects." />
    <title>AI Video Studio</title>
    <link rel="stylesheet" href="/assets/studio.css" />
  </head>
  <body>
    <div id="root"></div>
    <noscript>AI Video Studio requires JavaScript to run.</noscript>
    <script type="module" src="/assets/studio.js"></script>
  </body>
</html>
`;

type RequestContext = {
  readonly rootDir: string;
  readonly env: NodeJS.ProcessEnv;
  clientBundle: StudioClientBundle;
  readonly refreshClientBundle: () => Promise<void>;
  readonly renderJobs: StudioRenderJobManager;
  readonly getPort: () => number | null;
  readonly logError: (message: string) => void;
  readonly secrets: readonly string[];
  readonly ttsProviders?: (
    env: NodeJS.ProcessEnv,
  ) => Promise<readonly DetectedTtsProvider[]>;
  readonly ttsTimeoutMs?: number;
  readonly ttsProbeAudio?: (filePath: string) => StudioAudioProbeResult;
  readonly imageProviders?: (
    env: NodeJS.ProcessEnv,
  ) => Promise<readonly DetectedImageProvider[]>;
  readonly imageTimeoutMs?: number;
};

type ParsedRequestPath = {
  readonly segments: readonly string[];
};

const sendResponse = (
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  headers: Readonly<Record<string, string>>,
  body?: string | Buffer,
): void => {
  res.statusCode = statusCode;
  for (const [name, value] of Object.entries({
    ...SECURITY_HEADERS,
    ...headers,
  })) {
    res.setHeader(name, value);
  }
  if (body !== undefined) {
    res.setHeader('Content-Length', String(Buffer.byteLength(body)));
  }
  if (req.method === 'HEAD' || body === undefined) {
    res.end();
    return;
  }
  res.end(body);
};

const sendJson = (
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): void => {
  sendResponse(
    req,
    res,
    statusCode,
    {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
    JSON.stringify(payload),
  );
};

const sendApiError = (
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): void => {
  const payload: StudioApiError = {error: code, message};
  sendJson(req, res, statusCode, payload, extraHeaders);
};

const sendHtml = (
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
): void => {
  sendResponse(
    req,
    res,
    statusCode,
    {'Content-Type': 'text/html; charset=utf-8'},
    HTML_SHELL,
  );
};

const isLoopbackRemoteAddress = (address: string | undefined): boolean => {
  if (!address) {
    return false;
  }
  const normalized = address.toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::ffff:127.0.0.1' ||
    normalized === '::1'
  );
};

const hostWithPort = (host: string, port: number): string => {
  return port === 80 ? host : `${host}:${port}`;
};

const parseRequestPath = (
  rawUrl: string | undefined,
): ParsedRequestPath | null => {
  if (
    typeof rawUrl !== 'string' ||
    rawUrl.length === 0 ||
    rawUrl.length > 2048 ||
    !rawUrl.startsWith('/') ||
    rawUrl.startsWith('//')
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl, 'http://127.0.0.1');
  } catch {
    return null;
  }

  // Reject protocol-relative URLs or absolute URLs that point elsewhere.
  if (
    parsed.protocol !== 'http:' ||
    parsed.hostname !== '127.0.0.1' ||
    parsed.port !== '' ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    return null;
  }

  const rawPath = parsed.pathname;
  if (rawPath.includes('\\')) {
    return null;
  }
  if (rawPath === '/') {
    return {segments: []};
  }

  const rawSegments = rawPath.split('/').slice(1);
  if (rawSegments.length > 1 && rawSegments[rawSegments.length - 1] === '') {
    rawSegments.pop();
  }

  const segments: string[] = [];
  for (const rawSegment of rawSegments) {
    if (rawSegment.length === 0) {
      return null;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }
    if (
      decoded.length === 0 ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0') ||
      /[\u0000-\u001f\u007f]/.test(decoded)
    ) {
      return null;
    }
    segments.push(decoded);
  }

  return {segments};
};

const isAllowedLocalRequest = (
  req: IncomingMessage,
  allowedHosts: ReadonlySet<string>,
  allowedOrigins: ReadonlySet<string>,
): boolean => {
  const host = req.headers.host;
  if (typeof host !== 'string' || !allowedHosts.has(host.toLowerCase())) {
    return false;
  }

  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (typeof origin !== 'string' || !allowedOrigins.has(origin.toLowerCase())) {
      return false;
    }
  }

  const referer = req.headers.referer;
  if (referer !== undefined) {
    if (typeof referer !== 'string') {
      return false;
    }
    try {
      const parsedReferer = new URL(referer);
      if (
        parsedReferer.protocol !== 'http:' ||
        !allowedHosts.has(parsedReferer.host.toLowerCase())
      ) {
        return false;
      }
    } catch {
      return false;
    }
  }

  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite !== undefined) {
    const value = Array.isArray(fetchSite)
      ? fetchSite.join(',')
      : fetchSite;
    const normalized = value.toLowerCase();
    if (normalized !== 'same-origin' && normalized !== 'none') {
      return false;
    }
  }

  return true;
};

const isStudioDocumentApiRoute = (
  segments: readonly string[],
): boolean => {
  return (
    segments.length === 4 &&
    segments[0] === 'api' &&
    segments[1] === 'projects' &&
    segments[3] === 'studio-document'
  );
};

const isStudioInitializeApiRoute = (
  segments: readonly string[],
): boolean => {
  return (
    segments.length === 5 &&
    segments[0] === 'api' &&
    segments[1] === 'projects' &&
    segments[3] === 'studio-document' &&
    segments[4] === 'initialize'
  );
};

const isStudioPublishApiRoute = (
  segments: readonly string[],
): boolean => {
  return (
    segments.length === 4 &&
    segments[0] === 'api' &&
    segments[1] === 'projects' &&
    segments[3] === 'publish'
  );
};

const isStudioAssetImportApiRoute = (
  segments: readonly string[],
): boolean => {
  return (
    segments.length === 5 &&
    segments[0] === 'api' &&
    segments[1] === 'projects' &&
    segments[3] === 'assets' &&
    segments[4] === 'import'
  );
};

const isStudioAssetRemoveApiRoute = (
  segments: readonly string[],
): boolean => {
  return (
    segments.length === 5 &&
    segments[0] === 'api' &&
    segments[1] === 'projects' &&
    segments[3] === 'assets' &&
    segments[4] === 'remove'
  );
};

const isStudioAiDraftPostApiRoute = (
  segments: readonly string[],
): boolean => {
  return (
    segments[0] === 'api' &&
    segments[1] === 'ai' &&
    segments[2] === 'drafts' &&
    (segments.length === 3 ||
      (segments.length === 5 &&
        (segments[4] === 'approve' || segments[4] === 'apply')))
  );
};

const isStudioExportPostApiRoute = (
  segments: readonly string[],
): boolean => {
  return (
    segments[0] === 'api' &&
    segments[1] === 'projects' &&
    typeof segments[2] === 'string' &&
    segments[3] === 'export-jobs' &&
    (segments.length === 4 ||
      (segments.length === 6 &&
        (segments[5] === 'cancel' || segments[5] === 'retry')))
  );
};

const isStudioVoiceoverGenerateApiRoute = (
  segments: readonly string[],
): boolean => {
  return (
    segments.length === 5 &&
    segments[0] === 'api' &&
    segments[1] === 'projects' &&
    segments[3] === 'voiceovers' &&
    segments[4] === 'generate'
  );
};

const isStudioImageGenerateApiRoute = (
  segments: readonly string[],
): boolean => {
  return (
    segments.length === 5 &&
    segments[0] === 'api' &&
    segments[1] === 'projects' &&
    segments[3] === 'images' &&
    segments[4] === 'generate'
  );
};

const isStudioProjectPostApiRoute = (
  segments: readonly string[],
): boolean => {
  if (
    segments.length === 2 &&
    segments[0] === 'api' &&
    segments[1] === 'projects'
  ) {
    return true;
  }
  if (
    segments.length === 4 &&
    segments[0] === 'api' &&
    segments[1] === 'projects' &&
    (segments[3] === 'rename' ||
      segments[3] === 'duplicate' ||
      segments[3] === 'delete')
  ) {
    return true;
  }
  return (
    segments.length === 3 &&
    segments[0] === 'api' &&
    segments[1] === 'registry' &&
    segments[2] === 'sync'
  );
};

type StudioImageAssetRoute = {
  readonly slug: string;
  readonly relativeSegments: readonly string[];
};

const parseStudioImageAssetRoute = (
  segments: readonly string[],
): StudioImageAssetRoute | null => {
  if (segments[0] === 'projects' && segments.length >= 3) {
    return {
      slug: segments[1] ?? '',
      relativeSegments: segments.slice(2),
    };
  }
  if (
    segments[0] === 'public' &&
    segments[1] === 'projects' &&
    segments.length >= 4
  ) {
    return {
      slug: segments[2] ?? '',
      relativeSegments: segments.slice(3),
    };
  }
  return null;
};

const isJsonContentType = (req: IncomingMessage): boolean => {
  const contentType = req.headers['content-type'];
  if (typeof contentType !== 'string') {
    return false;
  }
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
};

type LimitedBodyResult =
  | {readonly ok: true; readonly body: string}
  | {
      readonly ok: false;
      readonly code: 'PAYLOAD_TOO_LARGE' | 'REQUEST_ABORTED';
    };

const readRequestBodyLimited = (
  req: IncomingMessage,
  maxBytes = MAX_STUDIO_DOCUMENT_BODY_BYTES,
): Promise<LimitedBodyResult> => {
  const contentLengthHeader = req.headers['content-length'];
  if (
    typeof contentLengthHeader === 'string' &&
    /^\d+$/.test(contentLengthHeader.trim())
  ) {
    const declaredLength = Number(contentLengthHeader.trim());
    if (
      !Number.isSafeInteger(declaredLength) ||
      declaredLength > maxBytes
    ) {
      req.resume();
      return Promise.resolve({ok: false, code: 'PAYLOAD_TOO_LARGE'});
    }
  }

  return new Promise<LimitedBodyResult>((resolve) => {
    let settled = false;
    let totalBytes = 0;
    const chunks: Buffer[] = [];

    const cleanup = (): void => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onRequestError);
      req.off('aborted', onAborted);
    };
    const finish = (result: LimitedBodyResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(result);
    };
    const onData = (chunk: Buffer): void => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        finish({ok: false, code: 'PAYLOAD_TOO_LARGE'});
        req.resume();
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = (): void => {
      finish({
        ok: true,
        body: Buffer.concat(chunks).toString('utf8'),
      });
    };
    const onRequestError = (): void => {
      finish({ok: false, code: 'REQUEST_ABORTED'});
    };
    const onAborted = (): void => {
      finish({ok: false, code: 'REQUEST_ABORTED'});
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onRequestError);
    req.on('aborted', onAborted);
  });
};

type JsonBodyReadResult =
  | {readonly ok: true; readonly value: unknown}
  | {
      readonly ok: false;
      readonly aborted: true;
    }
  | {
      readonly ok: false;
      readonly aborted?: false;
      readonly status: number;
      readonly code: string;
      readonly message: string;
    };

const readJsonBody = async (
  req: IncomingMessage,
  maxBytes = MAX_STUDIO_DOCUMENT_BODY_BYTES,
): Promise<JsonBodyReadResult> => {
  if (!isJsonContentType(req)) {
    req.resume();
    return {
      ok: false,
      status: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'Requests must use application/json.',
    };
  }
  const bodyResult = await readRequestBodyLimited(req, maxBytes);
  if (!bodyResult.ok) {
    if (bodyResult.code === 'REQUEST_ABORTED') {
      return {ok: false, aborted: true};
    }
    return {
      ok: false,
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds the Studio API limit.',
    };
  }
  try {
    return {ok: true, value: JSON.parse(bodyResult.body) as unknown};
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_JSON',
      message: 'Request body must contain valid JSON.',
    };
  }
};

type ParsedStudioDocumentWriteEnvelope =
  | {
      readonly ok: true;
      readonly content: unknown;
      readonly expectedRevision: number | null;
      readonly expectedHash?: string;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
    };

const parseStudioDocumentWriteEnvelope = (
  body: string,
): ParsedStudioDocumentWriteEnvelope => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body) as unknown;
  } catch {
    return {
      ok: false,
      code: 'INVALID_JSON',
      message: 'Request body must contain valid JSON.',
    };
  }

  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed)
  ) {
    return {
      ok: false,
      code: 'INVALID_REQUEST_BODY',
      message: 'Request body must be a JSON object.',
    };
  }
  const prototype = Object.getPrototypeOf(parsed) as unknown;
  if (prototype !== Object.prototype && prototype !== null) {
    return {
      ok: false,
      code: 'INVALID_REQUEST_BODY',
      message: 'Request body must be a plain JSON object.',
    };
  }

  const record = parsed as Record<string, unknown>;
  const allowedKeys = new Set(['content', 'expectedRevision', 'expectedHash']);
  if (Object.keys(record).some((key) => !allowedKeys.has(key))) {
    return {
      ok: false,
      code: 'UNEXPECTED_FIELD',
      message: 'Request body contains an unexpected field.',
    };
  }
  if (
    !Object.hasOwn(record, 'content') ||
    !Object.hasOwn(record, 'expectedRevision')
  ) {
    return {
      ok: false,
      code: 'INVALID_REQUEST_BODY',
      message: 'Request body must include content and expectedRevision.',
    };
  }

  const expectedRevision = record.expectedRevision;
  if (expectedRevision !== null && typeof expectedRevision !== 'number') {
    return {
      ok: false,
      code: 'INVALID_EXPECTED_REVISION',
      message: 'expectedRevision must be null or an integer.',
    };
  }

  if (Object.hasOwn(record, 'expectedHash')) {
    const expectedHash = record.expectedHash;
    if (typeof expectedHash !== 'string') {
      return {
        ok: false,
        code: 'INVALID_EXPECTED_HASH',
        message: 'expectedHash must be a SHA-256 hex digest.',
      };
    }
    return {
      ok: true,
      content: record.content,
      expectedRevision,
      expectedHash,
    };
  }

  return {
    ok: true,
    content: record.content,
    expectedRevision,
  };
};

type StoreApiFailure = {
  readonly code: string;
  readonly errors: readonly {readonly message: string}[];
};

const SEND_CONFLICT_CODES = new Set([
  'REVISION_CONFLICT',
  'HASH_CONFLICT',
  'REVISION_LIMIT_REACHED',
  'STUDIO_TARGET_UNSAFE',
]);

const SERVER_ERROR_CODES = new Set([
  'STUDIO_ROOT_UNAVAILABLE',
  'STUDIO_DOCUMENT_READ_FAILED',
  'STUDIO_DOCUMENT_WRITE_FAILED',
  'STUDIO_DOCUMENT_VERIFICATION_FAILED',
  'STUDIO_DOCUMENT_RECOVERY_REQUIRED',
  'STUDIO_SCHEMA_UNAVAILABLE',
  'STUDIO_SCHEMA_INVALID',
  'PROJECT_DISCOVERY_FAILED',
  'SCENE_CATALOG_ERROR',
]);

const getStoreFailureStatus = (
  failure: StoreApiFailure,
  operation: 'read' | 'write',
): number => {
  if (failure.code === 'INVALID_SLUG') {
    return 400;
  }
  if (failure.code === 'PROJECT_NOT_FOUND') {
    return 404;
  }
  if (SEND_CONFLICT_CODES.has(failure.code)) {
    return 409;
  }
  if (SERVER_ERROR_CODES.has(failure.code)) {
    return 500;
  }
  return operation === 'read' ? 422 : 400;
};

const sendStoreFailure = (
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
  failure: StoreApiFailure,
  operation: 'read' | 'write',
): void => {
  const statusCode = getStoreFailureStatus(failure, operation);
  const fallback =
    operation === 'read'
      ? 'Studio document could not be read safely.'
      : 'Studio document could not be written safely.';
  const rawMessage = failure.errors[0]?.message ?? fallback;
  const message = sanitizeStudioText(rawMessage, fallback, context.secrets);
  const code =
    sanitizeSafeErrorCode(failure.code) ??
    (operation === 'read'
      ? 'STUDIO_DOCUMENT_READ_FAILED'
      : 'STUDIO_DOCUMENT_WRITE_FAILED');
  sendApiError(req, res, statusCode, code, message);
};

const getAssetFailureStatus = (
  code: StudioProjectAssetsFailureCode,
): number => {
  if (code === 'INVALID_SLUG') {
    return 400;
  }
  if (code === 'PROJECT_NOT_FOUND' || code === 'ASSET_NOT_FOUND') {
    return 404;
  }
  if (code === 'ASSET_DIRECTORY_UNSAFE') {
    return 409;
  }
  if (code === 'ASSET_TOO_LARGE' || code === 'ASSET_IMPORT_TOO_LARGE') {
    return 413;
  }
  if (
    code === 'ASSET_IMPORT_INVALID' ||
    code === 'ASSET_IMPORT_UNSUPPORTED'
  ) {
    return 400;
  }
  return 500;
};

const getPublishFailureStatus = (code: string): number => {
  if (code === 'INVALID_SLUG') {
    return 400;
  }
  if (
    code === 'PROJECT_NOT_FOUND' ||
    code === 'STUDIO_DOCUMENT_NOT_FOUND'
  ) {
    return 404;
  }
  if (code === 'STUDIO_PUBLISH_UNSAFE') {
    return 409;
  }
  if (
    code === 'STUDIO_PUBLISH_UNSUPPORTED' ||
    code === 'STUDIO_PUBLISH_TIMELINE_UNSUPPORTED' ||
    code === 'STUDIO_PUBLISH_VALIDATION_FAILED'
  ) {
    return 422;
  }
  if (code === 'STUDIO_PUBLISH_FAILED') {
    return 500;
  }
  return 400;
};

const handleStudioDocumentGet = async (
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
  slug: string,
): Promise<void> => {
  const result = await readStudioDocument(context.rootDir, slug);
  if (!result.ok) {
    sendStoreFailure(req, res, context, result, 'read');
    return;
  }
  if (!result.snapshot.exists) {
    sendApiError(
      req,
      res,
      404,
      'STUDIO_DOCUMENT_NOT_FOUND',
      'Studio document was not found.',
    );
    return;
  }

  const {document, revision, hash} = result.snapshot;
  if (document === null || revision === null || hash === null) {
    sendApiError(
      req,
      res,
      500,
      'STUDIO_DOCUMENT_READ_FAILED',
      'Studio document could not be read safely.',
    );
    return;
  }

  const payload: StudioDocumentResponse = {document, revision, hash};
  sendJson(req, res, 200, payload);
};

const handleStudioDocumentPut = async (
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
  slug: string,
): Promise<void> => {
  if (!isJsonContentType(req)) {
    req.resume();
    sendApiError(
      req,
      res,
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Requests must use application/json.',
    );
    return;
  }

  const bodyResult = await readRequestBodyLimited(req);
  if (!bodyResult.ok) {
    if (bodyResult.code === 'REQUEST_ABORTED') {
      return;
    }
    sendApiError(
      req,
      res,
      413,
      'PAYLOAD_TOO_LARGE',
      'Request body exceeds the Studio API limit.',
    );
    return;
  }

  const envelope = parseStudioDocumentWriteEnvelope(bodyResult.body);
  if (!envelope.ok) {
    sendApiError(req, res, 400, envelope.code, envelope.message);
    return;
  }

  const result = await writeStudioDocument({
    rootDir: context.rootDir,
    slug,
    content: envelope.content,
    expectedRevision: envelope.expectedRevision,
    ...(envelope.expectedHash !== undefined
      ? {expectedHash: envelope.expectedHash}
      : {}),
  });
  if (!result.ok) {
    sendStoreFailure(req, res, context, result, 'write');
    return;
  }

  const {hash} = result.snapshot;
  if (hash === null) {
    sendApiError(
      req,
      res,
      500,
      'STUDIO_DOCUMENT_WRITE_FAILED',
      'Studio document could not be written safely.',
    );
    return;
  }

  const payload: StudioDocumentWriteResponse = {
    created: result.created,
    document: result.document,
    revision: result.document.revision,
    hash,
  };
  sendJson(req, res, 200, payload);
};

const sendProjectOperationFailure = <T>(
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
  result: StudioProjectOperationResult<T>,
): void => {
  if (result.ok) {
    return;
  }
  sendApiError(
    req,
    res,
    result.status,
    sanitizeSafeErrorCode(result.code) ?? 'PROJECT_OPERATION_FAILED',
    sanitizeStudioText(
      result.message,
      'Project operation failed safely.',
      context.secrets,
    ),
  );
};

const refreshClientBundleAfterProjectChange = async (
  context: RequestContext,
): Promise<void> => {
  try {
    await context.refreshClientBundle();
  } catch {
    context.logError('Studio client bundle refresh failed safely.');
  }
};

const sendExportFailure = (
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
  failure: StudioExportFailure,
): void => {
  sendApiError(
    req,
    res,
    failure.status,
    sanitizeSafeErrorCode(failure.code) ?? 'EXPORT_REQUEST_FAILED',
    sanitizeStudioText(
      failure.message,
      'Export request failed safely.',
      context.secrets,
    ),
  );
};

const sendExportDownload = (
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  fileName: string,
  sizeBytes: number,
): void => {
  const safeFileName = fileName.replace(/[^A-Za-z0-9._-]/g, '_');
  res.statusCode = 200;
  for (const [name, value] of Object.entries({
    ...SECURITY_HEADERS,
    'Content-Type': 'video/mp4',
    'Content-Length': String(sizeBytes),
    'Content-Disposition': `attachment; filename="${safeFileName}"`,
  })) {
    res.setHeader(name, value);
  }
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      sendApiError(req, res, 500, 'EXPORT_DOWNLOAD_FAILED', 'Export file could not be streamed.');
    } else {
      res.destroy();
    }
  });
  req.on('aborted', () => {
    stream.destroy();
  });
  stream.pipe(res);
};

const handleStudioDocumentInitialize = async (
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
  slug: string,
): Promise<void> => {
  req.resume();
  const result = await initializeStudioDocument(context.rootDir, slug);
  if (!result.ok) {
    sendStoreFailure(req, res, context, result, 'write');
    return;
  }
  const {hash} = result.snapshot;
  if (hash === null) {
    sendApiError(
      req,
      res,
      500,
      'STUDIO_DOCUMENT_WRITE_FAILED',
      'Studio document could not be initialized safely.',
    );
    return;
  }
  const payload: StudioDocumentWriteResponse = {
    created: result.created,
    document: result.document,
    revision: result.document.revision,
    hash,
  };
  sendJson(req, res, 200, payload);
};

const handleStudioDocumentPublish = async (
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
  slug: string,
): Promise<void> => {
  req.resume();
  const result = await publishStudioDocument(context.rootDir, slug);
  if (!result.ok) {
    sendApiError(
      req,
      res,
      getPublishFailureStatus(result.code),
      result.code,
      sanitizeStudioText(
        result.message,
        'Studio publish failed safely.',
        context.secrets,
      ),
    );
    return;
  }
  const payload: StudioPublishResponse = result.response;
  sendJson(req, res, 200, payload);
};

const handleApiRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
  segments: readonly string[],
): Promise<void> => {
  const [, resource, first, second] = segments;

  if (resource === 'health' && segments.length === 2) {
    const payload: StudioHealthResponse = {
      status: 'ok',
      service: 'ai-video-studio',
      readOnly: true,
    };
    sendJson(req, res, 200, payload);
    return;
  }

  if (resource === 'registry' && first === 'sync' && segments.length === 3) {
    if (req.method !== 'POST') {
      sendApiError(
        req,
        res,
        405,
        'METHOD_NOT_ALLOWED',
        'Registry synchronization requires POST.',
        {Allow: 'POST'},
      );
      return;
    }
    const body = await readJsonBody(req);
    if (!body.ok) {
      if (body.aborted) {
        return;
      }
      sendApiError(req, res, body.status, body.code, body.message);
      return;
    }
    if (
      body.value === null ||
      typeof body.value !== 'object' ||
      Array.isArray(body.value) ||
      Object.keys(body.value as Record<string, unknown>).length > 0
    ) {
      sendApiError(
        req,
        res,
        400,
        'INVALID_REQUEST_BODY',
        'Registry synchronization request body must be an empty JSON object.',
      );
      return;
    }
    try {
      const result = await synchronizeProjectRegistry(context.rootDir);
      await refreshClientBundleAfterProjectChange(context);
      sendJson(req, res, 200, result);
    } catch {
      sendApiError(
        req,
        res,
        500,
        'REGISTRY_SYNC_FAILED',
        'Project registry synchronization failed safely.',
      );
    }
    return;
  }

  if (resource === 'projects' && segments.length === 2) {
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      if (!body.ok) {
        if (body.aborted) {
          return;
        }
        sendApiError(req, res, body.status, body.code, body.message);
        return;
      }
      const result = await createStudioProject(
        context.rootDir,
        context.env,
        body.value,
      );
      if (!result.ok) {
        sendProjectOperationFailure(req, res, context, result);
        return;
      }
      await refreshClientBundleAfterProjectChange(context);
      sendJson(req, res, 200, result.value);
      return;
    }
    const payload = await listStudioProjects(context.rootDir, context.env);
    sendJson(req, res, 200, payload);
    return;
  }

  if (resource === 'projects' && segments.length >= 3) {
    if (!isValidStudioSlug(first)) {
      if (req.method === 'PUT') {
        req.resume();
      }
      sendApiError(
        req,
        res,
        400,
        'INVALID_SLUG',
        'The project slug is not valid.',
      );
      return;
    }

    if (
      segments.length === 4 &&
      (second === 'rename' || second === 'duplicate' || second === 'delete')
    ) {
      if (req.method !== 'POST') {
        if (req.method === 'PUT') {
          req.resume();
        }
        sendApiError(
          req,
          res,
          405,
          'METHOD_NOT_ALLOWED',
          `Project ${second} requires POST.`,
          {Allow: 'POST'},
        );
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        if (body.aborted) {
          return;
        }
        sendApiError(req, res, body.status, body.code, body.message);
        return;
      }
      const result =
        second === 'rename'
          ? await renameStudioProject(
              context.rootDir,
              context.env,
              first,
              body.value,
            )
          : second === 'duplicate'
            ? await duplicateStudioProject(
                context.rootDir,
                context.env,
                first,
                body.value,
              )
            : await deleteStudioProject(
                context.rootDir,
                context.env,
                first,
                body.value,
              );
      if (!result.ok) {
        sendProjectOperationFailure(req, res, context, result);
        return;
      }
      await refreshClientBundleAfterProjectChange(context);
      sendJson(req, res, 200, result.value);
      return;
    }

    if (segments.length === 4 && second === 'studio-document') {
      if (req.method === 'PUT') {
        await handleStudioDocumentPut(req, res, context, first);
        return;
      }
      await handleStudioDocumentGet(req, res, context, first);
      return;
    }

    if (segments.length === 5 && second === 'studio-document' && segments[4] === 'initialize') {
      if (req.method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'METHOD_NOT_ALLOWED',
          'Studio document initialization requires POST.',
          {Allow: 'POST'},
        );
        return;
      }
      await handleStudioDocumentInitialize(req, res, context, first);
      return;
    }

    if (segments.length === 4 && second === 'publish') {
      if (req.method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'METHOD_NOT_ALLOWED',
          'Studio publish requires POST.',
          {Allow: 'POST'},
        );
        return;
      }
      await handleStudioDocumentPublish(req, res, context, first);
      return;
    }

    if (segments.length === 6 && second === 'export-jobs') {
      const jobId = segments[4] ?? '';
      const action = segments[5];
      if (action === 'download') {
        const result = context.renderJobs.getCompletedExportFile(first, jobId);
        if (!result.ok) {
          sendExportFailure(req, res, context, result);
          return;
        }
        sendExportDownload(
          req,
          res,
          result.value.filePath,
          result.value.fileName,
          result.value.sizeBytes,
        );
        return;
      }
      if (action === 'cancel' || action === 'retry') {
        if (req.method !== 'POST') {
          sendApiError(
            req,
            res,
            405,
            'METHOD_NOT_ALLOWED',
            `Export ${action} requires POST.`,
            {Allow: 'POST'},
          );
          return;
        }
        const body = await readJsonBody(req);
        if (!body.ok) {
          if (body.aborted) {
            return;
          }
          sendApiError(req, res, body.status, body.code, body.message);
          return;
        }
        const result =
          action === 'cancel'
            ? context.renderJobs.cancelJob(first, jobId)
            : await context.renderJobs.retryJob(first, jobId);
        if (!result.ok) {
          sendExportFailure(req, res, context, result);
          return;
        }
        sendJson(req, res, 200, result.value);
        return;
      }
    }

    if (segments.length === 5 && second === 'export-jobs') {
      const result = context.renderJobs.getJob(first, segments[4] ?? '');
      if (!result.ok) {
        sendExportFailure(req, res, context, result);
        return;
      }
      sendJson(req, res, 200, result.value);
      return;
    }

    if (segments.length === 4 && second === 'export-jobs') {
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.ok) {
          if (body.aborted) {
            return;
          }
          sendApiError(req, res, body.status, body.code, body.message);
          return;
        }
        const result = await context.renderJobs.createJob(first, body.value);
        if (!result.ok) {
          sendExportFailure(req, res, context, result);
          return;
        }
        sendJson(req, res, 200, result.value);
        return;
      }
      const result = context.renderJobs.listJobs(first);
      if (!result.ok) {
        sendExportFailure(req, res, context, result);
        return;
      }
      sendJson(req, res, 200, result.value);
      return;
    }

    if (segments.length === 5 && second === 'assets' && segments[4] === 'import') {
      if (req.method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'METHOD_NOT_ALLOWED',
          'Asset import requires POST.',
          {Allow: 'POST'},
        );
        return;
      }
      if (!isJsonContentType(req)) {
        req.resume();
        sendApiError(
          req,
          res,
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          'Requests must use application/json.',
        );
        return;
      }
      const bodyResult = await readRequestBodyLimited(
        req,
        MAX_STUDIO_ASSET_IMPORT_BODY_BYTES,
      );
      if (!bodyResult.ok) {
        if (bodyResult.code === 'REQUEST_ABORTED') {
          return;
        }
        sendApiError(
          req,
          res,
          413,
          'PAYLOAD_TOO_LARGE',
          'Request body exceeds the Studio asset import limit.',
        );
        return;
      }
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(bodyResult.body) as unknown;
      } catch {
        sendApiError(
          req,
          res,
          400,
          'INVALID_JSON',
          'Request body must contain valid JSON.',
        );
        return;
      }
      const result = importStudioProjectAsset(
        context.rootDir,
        first,
        parsedBody,
      );
      if (!result.ok) {
        sendApiError(
          req,
          res,
          getAssetFailureStatus(result.code),
          result.code,
          sanitizeStudioText(
            result.message,
            'Project asset could not be imported safely.',
            context.secrets,
          ),
        );
        return;
      }
      sendJson(req, res, 200, result.response);
      return;
    }

    if (segments.length === 5 && second === 'voiceovers' && segments[4] === 'generate') {
      if (req.method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'METHOD_NOT_ALLOWED',
          'Voiceover generation requires POST.',
          {Allow: 'POST'},
        );
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        if (body.aborted) {
          return;
        }
        sendApiError(req, res, body.status, body.code, body.message);
        return;
      }
      const providers =
        context.ttsProviders !== undefined
          ? await context.ttsProviders(context.env)
          : undefined;
      const result = await generateStudioVoiceover(
        context.rootDir,
        context.env,
        first,
        body.value,
        {
          ...(providers !== undefined ? {providers} : {}),
          ...(context.ttsTimeoutMs !== undefined
            ? {timeoutMs: context.ttsTimeoutMs}
            : {}),
          ...(context.ttsProbeAudio !== undefined
            ? {probeAudio: context.ttsProbeAudio}
            : {}),
        },
      );
      sendJson(req, res, 200, result);
      return;
    }

    if (segments.length === 5 && second === 'images' && segments[4] === 'generate') {
      if (req.method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'METHOD_NOT_ALLOWED',
          'Image generation requires POST.',
          {Allow: 'POST'},
        );
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        if (body.aborted) {
          return;
        }
        sendApiError(req, res, body.status, body.code, body.message);
        return;
      }
      const providers =
        context.imageProviders !== undefined
          ? await context.imageProviders(context.env)
          : undefined;
      const controller = new AbortController();
      const onAborted = (): void => controller.abort();
      const onClose = (): void => {
        if (!res.writableEnded) {
          controller.abort();
        }
      };
      req.on('aborted', onAborted);
      res.on('close', onClose);
      let result;
      try {
        result = await generateStudioImage(
          context.rootDir,
          context.env,
          first,
          body.value,
          {
            ...(providers !== undefined ? {providers} : {}),
            ...(context.imageTimeoutMs !== undefined
              ? {timeoutMs: context.imageTimeoutMs}
              : {}),
            signal: controller.signal,
          },
        );
      } finally {
        req.off('aborted', onAborted);
        res.off('close', onClose);
      }
      if (!res.writableEnded && !res.destroyed) {
        sendJson(req, res, 200, result);
      }
      return;
    }

    if (segments.length === 5 && second === 'assets' && segments[4] === 'remove') {
      if (req.method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'METHOD_NOT_ALLOWED',
          'Asset removal requires POST.',
          {Allow: 'POST'},
        );
        return;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        if (body.aborted) {
          return;
        }
        sendApiError(req, res, body.status, body.code, body.message);
        return;
      }
      if (
        body.value !== null &&
        typeof body.value === 'object' &&
        !Array.isArray(body.value) &&
        typeof (body.value as Record<string, unknown>).path === 'string'
      ) {
        const assetPath = (body.value as Record<string, unknown>).path as string;
        const docResult = await readStudioDocument(context.rootDir, first);
        if (docResult.ok && docResult.snapshot.exists && docResult.snapshot.document !== null) {
          const document = docResult.snapshot.document;
          const referenced =
            document.scenes.some(
              (scene) =>
                typeof scene.props.src === 'string' && scene.props.src === assetPath,
            ) ||
            document.audio.some((audio) => audio.src === assetPath) ||
            document.overlays.some(
              (overlay) => overlay.kind === 'image' && overlay.src === assetPath,
            ) ||
            (document.voiceovers ?? []).some(
              (voiceover) => voiceover.audioAssetPath === assetPath,
            ) ||
            (document.imagePlans ?? []).some((plan) =>
              plan.alternatives.some(
                (alternative) => alternative.assetPath === assetPath,
              ),
            );
          if (referenced) {
            sendApiError(
              req,
              res,
              409,
              'ASSET_IN_USE',
              'Asset is referenced by the Studio document. Remove the reference or plan first.',
            );
            return;
          }
        }
      }
      const result = removeStudioProjectAsset(context.rootDir, first, body.value);
      if (!result.ok) {
        sendApiError(
          req,
          res,
          getAssetFailureStatus(result.code),
          result.code,
          sanitizeStudioText(
            result.message,
            'Project asset could not be removed safely.',
            context.secrets,
          ),
        );
        return;
      }
      sendJson(req, res, 200, result.response);
      return;
    }

    if (segments.length === 4 && second === 'audio-assets') {
      const payload = listStudioProjectAudioAssets(context.rootDir, first);
      if (payload === null) {
        sendApiError(
          req,
          res,
          404,
          'PROJECT_NOT_FOUND',
          'Project was not found.',
        );
        return;
      }
      sendJson(req, res, 200, payload);
      return;
    }

    if (segments.length === 4 && second === 'assets') {
      const result = listStudioProjectAssets(context.rootDir, first);
      if (!result.ok) {
        sendApiError(
          req,
          res,
          getAssetFailureStatus(result.code),
          result.code,
          sanitizeStudioText(
            result.message,
            'Project assets could not be listed safely.',
            context.secrets,
          ),
        );
        return;
      }
      const payload: StudioProjectAssetsResponse = result.response;
      sendJson(req, res, 200, payload);
      return;
    }

    if (segments.length === 3) {
      const detail = await getStudioProjectDetail(
        context.rootDir,
        first,
        context.env,
      );
      if (detail === null) {
        sendApiError(req, res, 404, 'PROJECT_NOT_FOUND', 'Project was not found.');
        return;
      }
      sendJson(req, res, 200, detail);
      return;
    }

    if (segments.length === 4 && second === 'scenes') {
      const scenes = await getStudioProjectScenes(
        context.rootDir,
        first,
        context.env,
      );
      if (scenes === null) {
        sendApiError(req, res, 404, 'PROJECT_NOT_FOUND', 'Project was not found.');
        return;
      }
      sendJson(req, res, 200, scenes);
      return;
    }

    if (segments.length === 4 && second === 'validation') {
      const validation = await getStudioProjectValidation(
        context.rootDir,
        first,
        context.env,
      );
      if (validation === null) {
        sendApiError(req, res, 404, 'PROJECT_NOT_FOUND', 'Project was not found.');
        return;
      }
      sendJson(req, res, 200, validation);
      return;
    }
  }

  if (resource === 'image' && first === 'status' && segments.length === 3) {
    try {
      const providers =
        context.imageProviders !== undefined
          ? await context.imageProviders(context.env)
          : await detectImageProviders(context.env);
      sendJson(req, res, 200, buildStudioImageStatusResponse(providers));
    } catch {
      sendApiError(
        req,
        res,
        500,
        'IMAGE_STATUS_FAILED',
        'Image-generation provider status could not be loaded safely.',
      );
    }
    return;
  }

  if (resource === 'tts' && first === 'status' && segments.length === 3) {
    try {
      const providers =
        context.ttsProviders !== undefined
          ? await context.ttsProviders(context.env)
          : await detectTtsProviders(context.env);
      sendJson(req, res, 200, buildStudioTtsStatusResponse(providers));
    } catch {
      sendApiError(
        req,
        res,
        500,
        'TTS_STATUS_FAILED',
        'Text-to-speech provider status could not be loaded safely.',
      );
    }
    return;
  }

  if (resource === 'ai' && first === 'status' && segments.length === 3) {
    sendJson(req, res, 200, getStudioAiStatus(context.rootDir, context.env));
    return;
  }

  if (resource === 'ai' && first === 'drafts') {
    if (segments.length === 3 && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (!body.ok) {
        if (body.aborted) {
          return;
        }
        sendApiError(req, res, body.status, body.code, body.message);
        return;
      }
      const result = await generateStudioAiDraft(
        context.rootDir,
        context.env,
        body.value,
      );
      sendJson(req, res, 200, result);
      return;
    }
    if (
      segments.length === 4 &&
      (req.method === 'GET' || req.method === 'HEAD')
    ) {
      const slug = segments[3] ?? '';
      sendJson(req, res, 200, inspectStudioAiDraft(context.rootDir, slug));
      return;
    }
    if (segments.length === 5 && req.method === 'POST') {
      const slug = segments[3] ?? '';
      const action = segments[4];
      if (action === 'approve' || action === 'apply') {
        const body = await readJsonBody(req);
        if (!body.ok) {
          if (body.aborted) {
            return;
          }
          sendApiError(req, res, body.status, body.code, body.message);
          return;
        }
        if (action === 'approve') {
          sendJson(
            req,
            res,
            200,
            approveStudioAiDraft(context.rootDir, slug, body.value),
          );
          return;
        }
        sendJson(
          req,
          res,
          200,
          await applyStudioAiDraft(context.rootDir, slug, body.value),
        );
        return;
      }
    }
  }

  sendApiError(req, res, 404, 'NOT_FOUND', 'Studio API route was not found.');
};

const handleRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
): Promise<void> => {
  if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
    sendApiError(
      req,
      res,
      403,
      'FORBIDDEN',
      'Studio only accepts local loopback requests.',
    );
    return;
  }

  const port = context.getPort();
  if (port === null) {
    sendApiError(
      req,
      res,
      503,
      'SERVER_NOT_READY',
      'Studio server is not ready.',
    );
    return;
  }

  const localHost = hostWithPort(STUDIO_HOST, port);
  const localhostHost = hostWithPort('localhost', port);
  const allowedHosts = new Set([localHost, localhostHost]);
  const allowedOrigins = new Set([
    `http://${localHost}`,
    `http://${localhostHost}`,
  ]);

  if (!isAllowedLocalRequest(req, allowedHosts, allowedOrigins)) {
    sendApiError(
      req,
      res,
      403,
      'FORBIDDEN_REQUEST',
      'Requests must come from the local Studio origin.',
    );
    return;
  }

  const method = req.method ?? '';
  if (method === 'POST') {
    const parsedPostPath = parseRequestPath(req.url);
    if (parsedPostPath === null) {
      req.resume();
      sendApiError(
        req,
        res,
        400,
        'INVALID_PATH',
        'The request path is not valid.',
      );
      return;
    }
    if (
      isStudioInitializeApiRoute(parsedPostPath.segments) ||
      isStudioPublishApiRoute(parsedPostPath.segments) ||
      isStudioAssetImportApiRoute(parsedPostPath.segments) ||
      isStudioAssetRemoveApiRoute(parsedPostPath.segments) ||
      isStudioVoiceoverGenerateApiRoute(parsedPostPath.segments) ||
      isStudioImageGenerateApiRoute(parsedPostPath.segments) ||
      isStudioAiDraftPostApiRoute(parsedPostPath.segments) ||
      isStudioExportPostApiRoute(parsedPostPath.segments) ||
      isStudioProjectPostApiRoute(parsedPostPath.segments)
    ) {
      await handleApiRequest(req, res, context, parsedPostPath.segments);
      return;
    }
    req.resume();
    const allow = isStudioDocumentApiRoute(parsedPostPath.segments)
      ? 'GET, HEAD, PUT'
      : 'GET, HEAD';
    sendApiError(
      req,
      res,
      405,
      'METHOD_NOT_ALLOWED',
      allow === 'GET, HEAD, PUT'
        ? 'Only the Studio document endpoint supports PUT; GET and HEAD are allowed.'
        : 'This request method is not supported for this Studio route.',
      {Allow: allow},
    );
    return;
  }

  if (method === 'PUT') {
    const parsedPutPath = parseRequestPath(req.url);
    if (parsedPutPath === null) {
      req.resume();
      sendApiError(
        req,
        res,
        400,
        'INVALID_PATH',
        'The request path is not valid.',
      );
      return;
    }
    if (!isStudioDocumentApiRoute(parsedPutPath.segments)) {
      req.resume();
      sendApiError(
        req,
        res,
        405,
        'METHOD_NOT_ALLOWED',
        'Only the Studio document endpoint supports PUT requests.',
        {Allow: 'GET, HEAD'},
      );
      return;
    }
    await handleApiRequest(req, res, context, parsedPutPath.segments);
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    req.resume();
    const parsedMethodPath = parseRequestPath(req.url);
    const allow =
      parsedMethodPath !== null &&
      isStudioDocumentApiRoute(parsedMethodPath.segments)
        ? 'GET, HEAD, PUT'
        : 'GET, HEAD';
    sendApiError(
      req,
      res,
      405,
      'METHOD_NOT_ALLOWED',
      allow === 'GET, HEAD, PUT'
        ? 'Only the Studio document endpoint supports PUT; GET and HEAD are allowed.'
        : 'This request method is not supported for this Studio route.',
      {Allow: allow},
    );
    return;
  }

  const parsedPath = parseRequestPath(req.url);
  if (parsedPath === null) {
    sendApiError(
      req,
      res,
      400,
      'INVALID_PATH',
      'The request path is not valid.',
    );
    return;
  }

  const {segments} = parsedPath;
  const [first, second] = segments;

  if (first === 'api') {
    await handleApiRequest(req, res, context, segments);
    return;
  }

  const imageAssetRoute = parseStudioImageAssetRoute(segments);
  if (imageAssetRoute !== null) {
    const result = readStudioProjectMediaAsset(
      context.rootDir,
      imageAssetRoute.slug,
      imageAssetRoute.relativeSegments,
    );
    if (!result.ok) {
      sendApiError(
        req,
        res,
        getAssetFailureStatus(result.code),
        result.code,
        sanitizeStudioText(
          result.message,
          'Project asset could not be read safely.',
          context.secrets,
        ),
      );
      return;
    }
    sendResponse(
      req,
      res,
      200,
      {'Content-Type': result.contentType},
      result.bytes,
    );
    return;
  }

  if (segments.length === 0) {
    sendHtml(req, res, 200);
    return;
  }

  if (segments.length === 2 && first === 'assets' && second === 'studio.js') {
    sendResponse(
      req,
      res,
      200,
      {'Content-Type': 'text/javascript; charset=utf-8'},
      context.clientBundle.js,
    );
    return;
  }

  if (segments.length === 2 && first === 'assets' && second === 'studio.css') {
    sendResponse(
      req,
      res,
      200,
      {'Content-Type': 'text/css; charset=utf-8'},
      context.clientBundle.css,
    );
    return;
  }

  if (segments.length === 1 && first === 'favicon.ico') {
    sendResponse(req, res, 204, {});
    return;
  }

  if (segments.length === 2 && first === 'projects') {
    if (isValidStudioSlug(second)) {
      sendHtml(req, res, 200);
      return;
    }
  }

  // Keep the SPA affordance for unknown non-API paths without ever exposing
  // repository files; return the same shell with a 404 status.
  sendHtml(req, res, 404);
};

const handleUnexpectedError = (
  error: unknown,
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
): void => {
  const fallback = 'Studio request failed safely.';
  const safeCode =
    error !== null && typeof error === 'object'
      ? sanitizeSafeErrorCode((error as {readonly code?: unknown}).code)
      : null;
  const rawMessage = error instanceof Error ? error.message : fallback;
  const safeMessage = sanitizeStudioText(rawMessage, fallback, context.secrets);
  context.logError(
    safeCode !== null
      ? `Studio request failed safely (${safeCode}).`
      : `Studio request failed: ${safeMessage}`,
  );

  if (!res.headersSent) {
    sendApiError(req, res, 500, 'INTERNAL_ERROR', fallback);
    return;
  }
  if (!res.writableEnded) {
    res.end();
  }
};

export type StudioServerOptions = {
  readonly rootDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly port?: number;
  readonly clientBundle?: StudioClientBundle;
  readonly renderJobManager?: StudioRenderJobManager;
  readonly onError?: (message: string) => void;
  readonly ttsProviders?: (
    env: NodeJS.ProcessEnv,
  ) => Promise<readonly DetectedTtsProvider[]>;
  readonly ttsTimeoutMs?: number;
  readonly ttsProbeAudio?: (filePath: string) => StudioAudioProbeResult;
  readonly imageProviders?: (
    env: NodeJS.ProcessEnv,
  ) => Promise<readonly DetectedImageProvider[]>;
  readonly imageTimeoutMs?: number;
};

export type StudioServer = {
  readonly server: Server;
  readonly host: typeof STUDIO_HOST;
  readonly port: number;
  readonly url: string;
  readonly close: () => Promise<void>;
};

export const startStudioServer = async (
  options: StudioServerOptions = {},
): Promise<StudioServer> => {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const env = options.env ?? process.env;
  const port = options.port ?? DEFAULT_STUDIO_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Studio port must be an integer between 0 and 65535.');
  }

  const customClientBundle = options.clientBundle;
  const initialClientBundle = customClientBundle ?? (await buildStudioClient());
  const secrets = collectSecretValues(env);
  const logError =
    options.onError ??
    ((message: string): void => {
      console.error(message);
    });

  const renderJobs =
    options.renderJobManager ??
    new StudioRenderJobManager({rootDir, env, onError: logError});
  const server = createServer();
  let context: RequestContext;
  context = {
    rootDir,
    env,
    clientBundle: initialClientBundle,
    refreshClientBundle: async () => {
      if (customClientBundle !== undefined) {
        return;
      }
      invalidateStudioClientBundle();
      const nextBundle = await buildStudioClient();
      context.clientBundle = nextBundle;
    },
    renderJobs,
    secrets,
    logError,
    ...(options.ttsProviders !== undefined
      ? {ttsProviders: options.ttsProviders}
      : {}),
    ...(options.ttsTimeoutMs !== undefined
      ? {ttsTimeoutMs: options.ttsTimeoutMs}
      : {}),
    ...(options.ttsProbeAudio !== undefined
      ? {ttsProbeAudio: options.ttsProbeAudio}
      : {}),
    ...(options.imageProviders !== undefined
      ? {imageProviders: options.imageProviders}
      : {}),
    ...(options.imageTimeoutMs !== undefined
      ? {imageTimeoutMs: options.imageTimeoutMs}
      : {}),
    getPort: () => {
      const address = server.address();
      return address !== null && typeof address === 'object'
        ? address.port
        : null;
    },
  };

  server.on('request', (req, res) => {
    void handleRequest(req, res, context).catch((error: unknown) => {
      handleUnexpectedError(error, req, res, context);
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, STUDIO_HOST);
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    throw new Error('Studio server did not bind to a TCP port.');
  }

  const actualPort = address.port;
  const url = `http://${STUDIO_HOST}:${actualPort}`;
  const close = async (): Promise<void> => {
    await renderJobs.shutdown();
    if (!server.listening) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
      server.closeAllConnections?.();
    });
  };

  return {
    server,
    host: STUDIO_HOST,
    port: actualPort,
    url,
    close,
  };
};

const USAGE = 'Usage: npm run studio-app -- [--port <number>]';

const parsePortValue = (value: string): number => {
  if (!/^\d{1,5}$/.test(value)) {
    throw new Error('Port must be an integer between 0 and 65535.');
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error('Port must be an integer between 0 and 65535.');
  }
  return parsed;
};

const parseCliArgs = (
  args: readonly string[],
): {readonly help: boolean; readonly port: number} => {
  let port = DEFAULT_STUDIO_PORT;
  let help = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--port') {
      const value = args[index + 1];
      if (value === undefined) {
        throw new Error('Missing value for --port.');
      }
      port = parsePortValue(value);
      index += 1;
      continue;
    }
    if (arg?.startsWith('--port=')) {
      port = parsePortValue(arg.slice('--port='.length));
      continue;
    }
    throw new Error(`Unknown option "${arg ?? ''}".`);
  }
  return {help, port};
};

const isDirectExecution = (): boolean => {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  const entryUrl = pathToFileURL(path.resolve(entry)).href;
  return process.platform === 'win32'
    ? entryUrl.toLowerCase() === import.meta.url.toLowerCase()
    : entryUrl === import.meta.url;
};

const runCli = async (): Promise<number> => {
  let options: {readonly help: boolean; readonly port: number};
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    const secrets = collectSecretValues(process.env);
    const message =
      error instanceof Error
        ? sanitizeStudioText(error.message, 'Invalid Studio option.', secrets)
        : 'Invalid Studio option.';
    console.error(message);
    console.error(USAGE);
    return 1;
  }

  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const secrets = collectSecretValues(process.env);
  try {
    const instance = await startStudioServer({
      rootDir: process.cwd(),
      env: process.env,
      port: options.port,
    });
    console.log(`AI Video Studio (read-only) running at ${instance.url}`);
    console.log('Press Ctrl+C to stop.');

    const shutdown = (): void => {
      void instance.close().then(
        () => {
          process.exitCode = 0;
        },
        (error: unknown) => {
          const message =
            error instanceof Error
              ? sanitizeStudioText(error.message, 'Studio shutdown failed.', secrets)
              : 'Studio shutdown failed.';
          console.error(message);
          process.exitCode = 1;
        },
      );
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return -1;
  } catch (error) {
    const message =
      error instanceof Error
        ? sanitizeStudioText(
            error.message,
            'Studio server failed to start.',
            secrets,
          )
        : 'Studio server failed to start.';
    console.error(message);
    return 1;
  }
};

if (isDirectExecution()) {
  void runCli().then(
    (exitCode) => {
      if (exitCode >= 0) {
        process.exitCode = exitCode;
      }
    },
    (error: unknown) => {
      const message =
        error instanceof Error
          ? sanitizeStudioText(
              error.message,
              'Studio server failed to start.',
              collectSecretValues(process.env),
            )
          : 'Studio server failed to start.';
      console.error(message);
      process.exitCode = 1;
    },
  );
}
