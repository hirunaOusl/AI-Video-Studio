import type {
  StudioAiDraftApplyRequest,
  StudioAiDraftApplyResponse,
  StudioAiDraftApproveResponse,
  StudioAiDraftGenerateRequest,
  StudioAiDraftGenerateResponse,
  StudioAiDraftInspectResponse,
  StudioAiStatus,
  StudioAssetImportRequest,
  StudioAssetImportResponse,
  StudioAssetRemovalRequest,
  StudioAssetRemovalResponse,
  StudioDocumentResponse,
  StudioDocumentWriteRequest,
  StudioDocumentWriteResponse,
  StudioExportJobCreateRequest,
  StudioExportJobResponse,
  StudioExportJobsResponse,
  StudioHealthResponse,
  StudioImageGenerateRequest,
  StudioImageGenerateResponse,
  StudioImageStatusResponse,
  StudioProjectAssetsResponse,
  StudioProjectAudioAssetsResponse,
  StudioProjectCreateRequest,
  StudioProjectDeleteRequest,
  StudioProjectDeleteResponse,
  StudioProjectDuplicateRequest,
  StudioProjectMutationResponse,
  StudioProjectRegistrySyncResponse,
  StudioProjectRenameRequest,
  StudioProjectDetailResponse,
  StudioProjectsResponse,
  StudioPublishResponse,
  StudioScenesResponse,
  StudioTtsStatusResponse,
  StudioValidationStatus,
  StudioVoiceoverGenerateRequest,
  StudioVoiceoverGenerateResponse,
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

const readJsonResponse = async <T>(response: Response): Promise<T> => {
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
  return readJsonResponse<T>(response);
};

const putJson = async <T>(path: string, payload: unknown): Promise<T> => {
  let serialized: string;
  try {
    const json = JSON.stringify(payload);
    if (typeof json !== 'string') {
      throw new Error('Payload is not JSON-serializable.');
    }
    serialized = json;
  } catch {
    throw new StudioApiError(
      400,
      'INVALID_REQUEST_BODY',
      'The Studio document request could not be serialized safely.',
    );
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: serialized,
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
  return readJsonResponse<T>(response);
};

const postJson = async <T>(
  path: string,
  payload: unknown = {},
  options: {readonly signal?: AbortSignal} = {},
): Promise<T> => {
  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    throw new StudioApiError(
      400,
      'INVALID_REQUEST_BODY',
      'The Studio request could not be serialized safely.',
    );
  }
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: serialized,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(options.signal !== undefined ? {signal: options.signal} : {}),
    });
  } catch {
    if (options.signal?.aborted === true) {
      throw new StudioApiError(
        0,
        'REQUEST_CANCELLED',
        'The request was cancelled.',
      );
    }
    throw new StudioApiError(
      0,
      'NETWORK_ERROR',
      'Could not reach the local Studio server. Make sure it is still running.',
    );
  }
  return readJsonResponse<T>(response);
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

export const createStudioProject = (
  request: StudioProjectCreateRequest,
): Promise<StudioProjectMutationResponse> => {
  return postJson<StudioProjectMutationResponse>('/api/projects', request);
};

export const renameStudioProject = (
  slug: string,
  request: StudioProjectRenameRequest,
): Promise<StudioProjectMutationResponse> => {
  return postJson<StudioProjectMutationResponse>(
    `${projectPath(slug)}/rename`,
    request,
  );
};

export const duplicateStudioProject = (
  slug: string,
  request: StudioProjectDuplicateRequest,
): Promise<StudioProjectMutationResponse> => {
  return postJson<StudioProjectMutationResponse>(
    `${projectPath(slug)}/duplicate`,
    request,
  );
};

export const deleteStudioProject = (
  slug: string,
  request: StudioProjectDeleteRequest,
): Promise<StudioProjectDeleteResponse> => {
  return postJson<StudioProjectDeleteResponse>(
    `${projectPath(slug)}/delete`,
    request,
  );
};

export const synchronizeProjectRegistry =
  (): Promise<StudioProjectRegistrySyncResponse> => {
    return postJson<StudioProjectRegistrySyncResponse>(
      '/api/registry/sync',
      {},
    );
  };

export const fetchProjectScenes = (
  slug: string,
): Promise<StudioScenesResponse> => {
  return getJson<StudioScenesResponse>(`${projectPath(slug)}/scenes`);
};

export const fetchProjectAssets = (
  slug: string,
): Promise<StudioProjectAssetsResponse> => {
  return getJson<StudioProjectAssetsResponse>(`${projectPath(slug)}/assets`);
};

export const fetchProjectAudioAssets = (
  slug: string,
): Promise<StudioProjectAudioAssetsResponse> => {
  return getJson<StudioProjectAudioAssetsResponse>(
    `${projectPath(slug)}/audio-assets`,
  );
};

export const importStudioAsset = (
  slug: string,
  request: StudioAssetImportRequest,
): Promise<StudioAssetImportResponse> => {
  return postJson<StudioAssetImportResponse>(
    `${projectPath(slug)}/assets/import`,
    request,
  );
};

export const removeStudioAsset = (
  slug: string,
  request: StudioAssetRemovalRequest,
): Promise<StudioAssetRemovalResponse> => {
  return postJson<StudioAssetRemovalResponse>(
    `${projectPath(slug)}/assets/remove`,
    request,
  );
};

export const fetchProjectValidation = (
  slug: string,
): Promise<StudioValidationStatus> => {
  return getJson<StudioValidationStatus>(`${projectPath(slug)}/validation`);
};

export const fetchStudioDocument = (
  slug: string,
): Promise<StudioDocumentResponse> => {
  return getJson<StudioDocumentResponse>(
    `${projectPath(slug)}/studio-document`,
  );
};

export const saveStudioDocument = (
  slug: string,
  request: StudioDocumentWriteRequest,
): Promise<StudioDocumentWriteResponse> => {
  return putJson<StudioDocumentWriteResponse>(
    `${projectPath(slug)}/studio-document`,
    request,
  );
};

export const initializeStudioDocument = (
  slug: string,
): Promise<StudioDocumentWriteResponse> => {
  return postJson<StudioDocumentWriteResponse>(
    `${projectPath(slug)}/studio-document/initialize`,
  );
};

export const publishStudioDocument = (
  slug: string,
): Promise<StudioPublishResponse> => {
  return postJson<StudioPublishResponse>(`${projectPath(slug)}/publish`);
};

export const fetchStudioExportJobs = (
  slug: string,
): Promise<StudioExportJobsResponse> => {
  return getJson<StudioExportJobsResponse>(
    `${projectPath(slug)}/export-jobs`,
  );
};

export const fetchStudioExportJob = (
  slug: string,
  jobId: string,
): Promise<StudioExportJobResponse> => {
  return getJson<StudioExportJobResponse>(
    `${projectPath(slug)}/export-jobs/${encodeURIComponent(jobId)}`,
  );
};

export const createStudioExportJob = (
  slug: string,
  request: StudioExportJobCreateRequest,
): Promise<StudioExportJobResponse> => {
  return postJson<StudioExportJobResponse>(
    `${projectPath(slug)}/export-jobs`,
    request,
  );
};

export const cancelStudioExportJob = (
  slug: string,
  jobId: string,
): Promise<StudioExportJobResponse> => {
  return postJson<StudioExportJobResponse>(
    `${projectPath(slug)}/export-jobs/${encodeURIComponent(jobId)}/cancel`,
    {},
  );
};

export const retryStudioExportJob = (
  slug: string,
  jobId: string,
): Promise<StudioExportJobResponse> => {
  return postJson<StudioExportJobResponse>(
    `${projectPath(slug)}/export-jobs/${encodeURIComponent(jobId)}/retry`,
    {},
  );
};

export const getStudioExportDownloadPath = (
  slug: string,
  jobId: string,
): string => {
  return `${projectPath(slug)}/export-jobs/${encodeURIComponent(jobId)}/download`;
};

export const fetchImageStatus = (): Promise<StudioImageStatusResponse> => {
  return getJson<StudioImageStatusResponse>('/api/image/status');
};

export const generateStudioImageAsset = (
  slug: string,
  request: StudioImageGenerateRequest,
  signal?: AbortSignal,
): Promise<StudioImageGenerateResponse> => {
  if (!isValidStudioSlug(slug)) {
    throw new StudioApiError(
      400,
      'INVALID_SLUG',
      'The project slug is not valid.',
    );
  }
  return postJson<StudioImageGenerateResponse>(
    `/api/projects/${slug}/images/generate`,
    request,
    signal !== undefined ? {signal} : {},
  );
};

export const fetchTtsStatus = (): Promise<StudioTtsStatusResponse> => {
  return getJson<StudioTtsStatusResponse>('/api/tts/status');
};

export const generateStudioVoiceoverAudio = (
  slug: string,
  request: StudioVoiceoverGenerateRequest,
): Promise<StudioVoiceoverGenerateResponse> => {
  if (!isValidStudioSlug(slug)) {
    throw new StudioApiError(
      400,
      'INVALID_SLUG',
      'The project slug is not valid.',
    );
  }
  return postJson<StudioVoiceoverGenerateResponse>(
    `/api/projects/${slug}/voiceovers/generate`,
    request,
  );
};

export const fetchAiStatus = (): Promise<StudioAiStatus> => {
  return getJson<StudioAiStatus>('/api/ai/status');
};

export const generateAiDraft = (
  request: StudioAiDraftGenerateRequest,
): Promise<StudioAiDraftGenerateResponse> => {
  return postJson<StudioAiDraftGenerateResponse>('/api/ai/drafts', request);
};

export const inspectAiDraft = (
  slug: string,
): Promise<StudioAiDraftInspectResponse> => {
  if (!isValidStudioSlug(slug)) {
    throw new StudioApiError(
      400,
      'INVALID_SLUG',
      'The project slug is not valid.',
    );
  }
  return getJson<StudioAiDraftInspectResponse>(`/api/ai/drafts/${slug}`);
};

export const approveAiDraft = (
  slug: string,
  draftId: string,
): Promise<StudioAiDraftApproveResponse> => {
  if (!isValidStudioSlug(slug)) {
    throw new StudioApiError(
      400,
      'INVALID_SLUG',
      'The project slug is not valid.',
    );
  }
  return postJson<StudioAiDraftApproveResponse>(
    `/api/ai/drafts/${slug}/approve`,
    {draftId},
  );
};

export const applyAiDraft = (
  slug: string,
  request: StudioAiDraftApplyRequest,
): Promise<StudioAiDraftApplyResponse> => {
  if (!isValidStudioSlug(slug)) {
    throw new StudioApiError(
      400,
      'INVALID_SLUG',
      'The project slug is not valid.',
    );
  }
  return postJson<StudioAiDraftApplyResponse>(
    `/api/ai/drafts/${slug}/apply`,
    request,
  );
};
