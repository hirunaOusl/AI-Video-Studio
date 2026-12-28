export type StudioHealthResponse = {
  readonly status: 'ok';
  readonly service: 'ai-video-studio';
  readonly readOnly: true;
};

export type StudioProjectSummary = {
  readonly slug: string;
  readonly title: string;
  readonly description?: string;
  readonly template: string;
  readonly style: string;
  readonly compositionId: string;
  readonly planKind: 'script' | 'scenePlan';
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: string;
  readonly durationInFrames: number;
  readonly durationSeconds: number;
  readonly sceneCount: number;
  readonly valid: true;
  readonly errors: readonly string[];
  readonly previewAvailable: boolean;
};

export type StudioInvalidProjectSummary = {
  readonly slug: string;
  readonly valid: false;
  readonly errors: readonly string[];
  readonly previewAvailable: false;
};

export type StudioProjectsResponse = {
  readonly projects: readonly StudioProjectSummary[];
  readonly invalidProjects: readonly StudioInvalidProjectSummary[];
  readonly registry: {
    readonly upToDate: boolean;
  };
};

export type StudioValidationStatus = {
  readonly slug: string;
  readonly valid: boolean;
  readonly errors: readonly string[];
};

export type StudioProjectDetailResponse =
  | {
      readonly valid: true;
      readonly project: StudioProjectSummary;
      readonly validation: StudioValidationStatus;
    }
  | {
      readonly valid: false;
      readonly slug: string;
      readonly errors: readonly string[];
      readonly validation: StudioValidationStatus;
    };

export type StudioSceneMetadata = {
  readonly id: string;
  readonly component: string;
  readonly slot: string;
  readonly title: string;
  readonly startFrame: number;
  readonly durationInFrames: number;
  readonly notes?: string;
};

export type StudioScenesResponse =
  | {
      readonly valid: true;
      readonly slug: string;
      readonly title: string;
      readonly template: string;
      readonly style: string;
      readonly compositionId: string;
      readonly planKind: 'script' | 'scenePlan';
      readonly fps: number;
      readonly width: number;
      readonly height: number;
      readonly durationInFrames: number;
      readonly durationSeconds: number;
      readonly scenes: readonly StudioSceneMetadata[];
    }
  | {
      readonly valid: false;
      readonly slug: string;
      readonly errors: readonly string[];
    };

export type StudioAiStatus = {
  readonly configured: boolean;
  readonly available: boolean;
  readonly status:
    | 'ready'
    | 'api-key-missing'
    | 'config-missing'
    | 'config-invalid'
    | 'unavailable';
  readonly provider: string | null;
  readonly model: string | null;
  readonly modelId: string | null;
  readonly apiKeyEnvVar: string | null;
  readonly apiKeyPresent: boolean;
  readonly message: string;
};

export type StudioApiError = {
  readonly error: string;
  readonly message: string;
};
