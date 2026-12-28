import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {StudioApiError, StudioHealthResponse} from '../shared/api';
import {isValidStudioSlug} from '../shared/slug';
import {buildStudioClient, type StudioClientBundle} from './client-bundle';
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

export const STUDIO_HOST = '127.0.0.1';
export const DEFAULT_STUDIO_PORT = 4310;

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
  readonly clientBundle: StudioClientBundle;
  readonly getPort: () => number | null;
  readonly logError: (message: string) => void;
  readonly secrets: readonly string[];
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

  if (resource === 'projects' && segments.length === 2) {
    const payload = await listStudioProjects(context.rootDir, context.env);
    sendJson(req, res, 200, payload);
    return;
  }

  if (resource === 'projects' && segments.length >= 3) {
    if (!isValidStudioSlug(first)) {
      sendApiError(
        req,
        res,
        400,
        'INVALID_SLUG',
        'The project slug is not valid.',
      );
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

  if (resource === 'ai' && first === 'status' && segments.length === 3) {
    sendJson(req, res, 200, getStudioAiStatus(context.rootDir, context.env));
    return;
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

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendApiError(
      req,
      res,
      405,
      'METHOD_NOT_ALLOWED',
      'Studio is read-only and only supports GET and HEAD requests.',
      {Allow: 'GET, HEAD'},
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
  readonly onError?: (message: string) => void;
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

  const clientBundle = options.clientBundle ?? (await buildStudioClient());
  const secrets = collectSecretValues(env);
  const logError =
    options.onError ??
    ((message: string): void => {
      console.error(message);
    });

  const server = createServer();
  const context: RequestContext = {
    rootDir,
    env,
    clientBundle,
    secrets,
    logError,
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
