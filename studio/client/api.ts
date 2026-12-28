import type {
  StudioAiStatus,
  StudioHealthResponse,
  StudioProjectDetailResponse,
  StudioProjectsResponse,
  StudioScenesResponse,
  StudioValidationStatus,
} from '../shared/api';
import {isValidStudioSlug} from '../shared/slug';

export class StudioApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'StudioApiError';
    this.status = status;
    this.code = code;
  }
}

const readResponseBody = async (
  response: Response,
): Promise<unknown> => {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return null;
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
};

const readError = async (response: Response): Promise<StudioApiError> => {
  const body = await readResponseBody(response);
  if (
    body !== null &&
    typeof body === 'object' &&
    typeof (body as {error?: unknown}).error === 'string' &&
    typeof (body as {message?: unknown}).message === 'string'
  ) {
    return new StudioApiError(
      response.status,
      (body as {error: string}).error,
      (body as {message: string}).message,
    );
  }
  return new StudioApiError(
    response.status,
    'REQUEST_FAILED',
    'The local Studio API request failed safely.',
  );
};

const getJson = async <T>(path: string): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'GET',
      headers: {Accept: 'application/json'},
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new StudioApiError(
      0,
      'NETWORK_ERROR',
      'Could not reach the local Studio server. Make sure it is still running.',
    );
  }

  if (!response.ok) {
    throw await readError(response);
  }

  const body = await readResponseBody(response);
  if (body === null) {
    throw new StudioApiError(
      500,
      'INVALID_RESPONSE',
      'The local Studio API returned an unexpected response.',
    );
  }
  return body as T;
};

const projectPath = (slug: string): string => {
  if (!isValidStudioSlug(slug)) {
    throw new StudioApiError(
      400,
      'INVALID_SLUG',
      'The project slug is not valid.',
    );
  }
  return `/api/projects/${slug}`;
};

export const fetchHealth = (): Promise<StudioHealthResponse> => {
  return getJson<StudioHealthResponse>('/api/health');
};

export const fetchProjects = (): Promise<StudioProjectsResponse> => {
  return getJson<StudioProjectsResponse>('/api/projects');
};

export const fetchProjectDetail = (
  slug: string,
): Promise<StudioProjectDetailResponse> => {
  return getJson<StudioProjectDetailResponse>(projectPath(slug));
};

export const fetchProjectScenes = (
  slug: string,
): Promise<StudioScenesResponse> => {
  return getJson<StudioScenesResponse>(`${projectPath(slug)}/scenes`);
};

export const fetchProjectValidation = (
  slug: string,
): Promise<StudioValidationStatus> => {
  return getJson<StudioValidationStatus>(`${projectPath(slug)}/validation`);
};

export const fetchAiStatus = (): Promise<StudioAiStatus> => {
  return getJson<StudioAiStatus>('/api/ai/status');
};
