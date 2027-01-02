import type {
  StudioDocumentContent,
  StudioImageAlternative,
  StudioImageAspectRatio,
  StudioImageFormat,
  StudioImagePlan,
  StudioImagePlanStatus,
  StudioImageStyle,
  StudioScene,
} from './studio-document';
import {
  isValidStudioImageAssetPath,
} from './assets';
import {
  STUDIO_IMAGE_REQUEST_MAX_DIMENSION,
  STUDIO_IMAGE_REQUEST_MAX_PIXELS,
} from './image-validation';
import {deleteStudioVoiceover} from './studio-voiceover';

export const STUDIO_IMAGE_PROMPT_MAX_LENGTH = 2000;
export const STUDIO_IMAGE_PROMPT_VARIANTS_MAX = 8;
export const STUDIO_IMAGE_ALTERNATIVES_MAX = 20;
export const STUDIO_IMAGE_PLAN_ERROR_MAX_LENGTH = 500;
export const STUDIO_IMAGE_MIN_DIMENSION = 64;
export const STUDIO_IMAGE_MAX_DIMENSION = STUDIO_IMAGE_REQUEST_MAX_DIMENSION;
export const STUDIO_IMAGE_MAX_PIXELS = STUDIO_IMAGE_REQUEST_MAX_PIXELS;

export const STUDIO_IMAGE_STYLES: readonly StudioImageStyle[] = [
  'cinematic',
  'documentary',
  'educational',
  'explainer',
  'promotional',
  'minimal',
];

export const STUDIO_IMAGE_ASPECT_RATIOS: readonly StudioImageAspectRatio[] = [
  '16:9',
  '9:16',
  '1:1',
  '4:3',
  '3:2',
];

export const STUDIO_IMAGE_FORMATS: readonly StudioImageFormat[] = [
  'png',
  'jpg',
  'webp',
];

export type StudioImageStylePreset = {
  readonly id: StudioImageStyle;
  readonly label: string;
  readonly visualStyle: string;
  readonly compositions: readonly string[];
  readonly lightings: readonly string[];
  readonly colorPalettes: readonly string[];
};

export const STUDIO_IMAGE_STYLE_PRESETS: Readonly<
  Record<StudioImageStyle, StudioImageStylePreset>
> = {
  cinematic: {
    id: 'cinematic',
    label: 'Cinematic',
    visualStyle: 'cinematic film still with shallow depth of field and production design',
    compositions: [
      'wide establishing shot with a strong focal point on the rule-of-thirds line',
      'dramatic low-angle hero composition with layered foreground depth',
      'intimate medium close-up framed with negative space for motion graphics',
    ],
    lightings: [
      'motivated key light with soft rim light and gentle atmospheric haze',
      'high-contrast chiaroscuro lighting with glowing practical accents',
      'warm golden-hour backlight with cool fill shadows',
    ],
    colorPalettes: [
      'deep teal shadows, warm amber highlights, and muted charcoal neutrals',
      'slate blue and burnt orange palette with soft cream accents',
      'moody indigo shadows with restrained coral and gold highlights',
    ],
  },
  documentary: {
    id: 'documentary',
    label: 'Documentary',
    visualStyle: 'observational documentary photograph with natural realism and authentic detail',
    compositions: [
      'environmental portrait framing with candid mid-distance perspective',
      'reportage wide shot showing context and human scale',
      'over-the-shoulder detail composition with clear visual hierarchy',
    ],
    lightings: [
      'available natural window light with soft shadows',
      'overcast daylight with even tones and subtle contrast',
      'warm indoor practical lighting with realistic falloff',
    ],
    colorPalettes: [
      'earthy neutrals, desaturated greens, and warm skin tones',
      'natural daylight whites with muted brown and slate accents',
      'soft documentary contrast with subdued ochre and olive tones',
    ],
  },
  educational: {
    id: 'educational',
    label: 'Educational',
    visualStyle: 'clear educational illustration with accurate, readable visual metaphors',
    compositions: [
      'balanced centered composition with uncluttered background and clear focal subject',
      'step-by-step visual arrangement with organized foreground elements',
      'isometric explanatory scene with distinct, well-separated objects',
    ],
    lightings: [
      'bright even studio lighting with gentle soft shadows',
      'clean diffused daylight with crisp edges and low contrast',
      'soft top lighting with subtle depth separation',
    ],
    colorPalettes: [
      'trustworthy blue and slate palette with warm yellow accents',
      'friendly teal, cream, and coral instructional palette',
      'clean white and cool gray with one saturated highlight color',
    ],
  },
  explainer: {
    id: 'explainer',
    label: 'Explainer',
    visualStyle: 'modern explainer-video key visual with simplified geometry and polished surfaces',
    compositions: [
      'clean hero composition with one central subject and generous negative space',
      'layered split-focus composition suitable for on-screen captions',
      'diagonal dynamic flow guiding the eye from foreground to background',
    ],
    lightings: [
      'soft studio gradient lighting with crisp specular highlights',
      'bright diffuse lighting with subtle colored bounce light',
      'directional softbox lighting with clean shadow shapes',
    ],
    colorPalettes: [
      'vibrant cobalt blue, cyan, and warm white palette',
      'modern violet, aqua, and soft gray palette',
      'confident emerald green and off-white palette with subtle orange accents',
    ],
  },
  promotional: {
    id: 'promotional',
    label: 'Promotional',
    visualStyle: 'premium promotional advertising visual with polished commercial finish',
    compositions: [
      'bold product-hero composition with confident negative space',
      'dynamic lifestyle framing with aspirational energy',
      'clean premium still life with crisp symmetry and focused detail',
    ],
    lightings: [
      'glossy studio lighting with controlled reflections and soft gradients',
      'bright high-key lighting with vibrant color separation',
      'dramatic spotlight lighting with luminous edge highlights',
    ],
    colorPalettes: [
      'rich navy, electric blue, and champagne gold palette',
      'high-energy coral, magenta, and crisp white palette',
      'sophisticated black, warm ivory, and emerald accent palette',
    ],
  },
  minimal: {
    id: 'minimal',
    label: 'Minimal',
    visualStyle: 'minimalist editorial composition with restrained detail and calm negative space',
    compositions: [
      'single-subject composition with abundant negative space and clean geometry',
      'quiet asymmetric balance with a strong horizon or vertical line',
      'sparse still-life arrangement with careful spacing',
    ],
    lightings: [
      'soft diffused daylight with subtle, clean shadows',
      'gentle directional light creating simple tonal gradients',
      'even low-contrast illumination with airy highlights',
    ],
    colorPalettes: [
      'warm off-white, stone gray, and a single muted accent',
      'monochrome ivory and charcoal with soft natural tones',
      'pale sand, sage, and quiet slate palette',
    ],
  },
};

const PROVIDER_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const TIMESTAMP_PATTERN =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,3})?Z$/;
const UNSAFE_PROMPT_CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export const isValidStudioImagePrompt = (value: unknown): value is string => {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= STUDIO_IMAGE_PROMPT_MAX_LENGTH &&
    !UNSAFE_PROMPT_CONTROL_PATTERN.test(value)
  );
};

export const isValidStudioImageStyle = (
  value: unknown,
): value is StudioImageStyle => {
  return (
    typeof value === 'string' &&
    (STUDIO_IMAGE_STYLES as readonly string[]).includes(value)
  );
};

export const isValidStudioImageAspectRatio = (
  value: unknown,
): value is StudioImageAspectRatio => {
  return (
    typeof value === 'string' &&
    (STUDIO_IMAGE_ASPECT_RATIOS as readonly string[]).includes(value)
  );
};

export const isValidStudioImageFormat = (
  value: unknown,
): value is StudioImageFormat => {
  return (
    typeof value === 'string' &&
    (STUDIO_IMAGE_FORMATS as readonly string[]).includes(value)
  );
};

export const isValidStudioImageDimensions = (
  width: unknown,
  height: unknown,
): boolean => {
  return (
    typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= STUDIO_IMAGE_MIN_DIMENSION &&
    width <= STUDIO_IMAGE_MAX_DIMENSION &&
    height >= STUDIO_IMAGE_MIN_DIMENSION &&
    height <= STUDIO_IMAGE_MAX_DIMENSION &&
    width * height <= STUDIO_IMAGE_MAX_PIXELS
  );
};

export const isValidStudioImageProviderId = (
  value: unknown,
): value is string => {
  return typeof value === 'string' && PROVIDER_PATTERN.test(value);
};

export const isValidStudioImageTimestamp = (
  value: unknown,
): value is string => {
  return (
    typeof value === 'string' &&
    TIMESTAMP_PATTERN.test(value) &&
    Number.isFinite(Date.parse(value))
  );
};

export const toSafeStudioImageError = (
  message: unknown,
  fallback = 'Image generation failed safely.',
): string => {
  const raw = typeof message === 'string' ? message : '';
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const text = cleaned.length > 0 ? cleaned : fallback;
  return text.slice(0, STUDIO_IMAGE_PLAN_ERROR_MAX_LENGTH);
};

const collectTextValues = (
  value: unknown,
  pieces: string[],
  depth: number,
): void => {
  if (pieces.length >= 5 || depth > 3) {
    return;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      trimmed.length > 0 &&
      trimmed.length <= 200 &&
      !/^#[0-9a-f]{6}$/i.test(trimmed) &&
      !/^projects\//.test(trimmed) &&
      !/^https?:/i.test(trimmed)
    ) {
      pieces.push(trimmed);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectTextValues(item, pieces, depth + 1);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectTextValues(entry, pieces, depth + 1);
    }
  }
};

const SKIPPED_DESCRIPTION_KEYS = new Set([
  'src',
  'alt',
  'fit',
  'backgroundColor',
  'positionX',
  'positionY',
  'scale',
  'cropTop',
  'cropRight',
  'cropBottom',
  'cropLeft',
]);

/** Builds a safe plain-text scene description from title, notes, and props. */
export const describeStudioSceneForImagePrompt = (
  scene: StudioScene,
): string => {
  const pieces: string[] = [];
  if (scene.notes !== undefined && scene.notes.trim().length > 0) {
    pieces.push(scene.notes.trim());
  }
  for (const [key, value] of Object.entries(scene.props)) {
    if (SKIPPED_DESCRIPTION_KEYS.has(key)) {
      continue;
    }
    collectTextValues(value, pieces, 0);
  }
  const unique = [...new Set(pieces.map((piece) => piece.trim()))].filter(
    (piece) => piece.length > 0,
  );
  const description = unique.join('. ').slice(0, 600);
  return description.length > 0 ? description : scene.title;
};

export const getStudioImageStylePreset = (
  style: StudioImageStyle,
): StudioImageStylePreset => STUDIO_IMAGE_STYLE_PRESETS[style];

export const buildStudioImagePrompt = (input: {
  readonly scene: StudioScene;
  readonly style: StudioImageStyle;
  readonly aspectRatio: StudioImageAspectRatio;
  readonly variantIndex?: number;
}): string => {
  const preset = getStudioImageStylePreset(input.style);
  const variant = Math.max(0, Math.floor(input.variantIndex ?? 0));
  const composition = preset.compositions[variant % preset.compositions.length] ?? preset.compositions[0];
  const lighting = preset.lightings[variant % preset.lightings.length] ?? preset.lightings[0];
  const palette = preset.colorPalettes[variant % preset.colorPalettes.length] ?? preset.colorPalettes[0];
  const description = describeStudioSceneForImagePrompt(input.scene);
  const prompt = `Scene "${input.scene.title}". ${description}. Visual style: ${preset.visualStyle}. Composition: ${composition}. Lighting: ${lighting}. Color palette: ${palette}. Aspect ratio ${input.aspectRatio}. Clean, high-quality image with no text, logos, watermarks, or UI elements.`;
  return prompt.slice(0, STUDIO_IMAGE_PROMPT_MAX_LENGTH);
};

export const buildStudioImagePromptVariants = (input: {
  readonly scene: StudioScene;
  readonly style: StudioImageStyle;
  readonly aspectRatio: StudioImageAspectRatio;
}): readonly string[] => {
  const variants = [0, 1, 2].map((variantIndex) =>
    buildStudioImagePrompt({...input, variantIndex}),
  );
  return [...new Set(variants)];
};

export type StudioImagePlanFailureCode =
  | 'IMAGE_PLAN_NOT_FOUND'
  | 'IMAGE_PLAN_INVALID'
  | 'IMAGE_PLAN_CONFLICT'
  | 'IMAGE_PLAN_FULL'
  | 'IMAGE_SCENE_NOT_FOUND'
  | 'IMAGE_ALTERNATIVE_NOT_FOUND'
  | 'IMAGE_NOT_APPROVED'
  | 'SCENE_NOT_IMAGE'
  | 'TRACK_LOCKED'
  | 'CANNOT_REMOVE_LAST_SCENE'
  | 'SCENE_IN_USE';

export type StudioImagePlanMutationResult =
  | {
      readonly ok: true;
      readonly document: StudioDocumentContent;
      readonly plan: StudioImagePlan;
    }
  | {readonly ok: false; readonly code: StudioImagePlanFailureCode; readonly message: string};

export type StudioImageDocumentMutationResult =
  | {
      readonly ok: true;
      readonly document: StudioDocumentContent;
      readonly [key: string]: unknown;
    }
  | {readonly ok: false; readonly code: StudioImagePlanFailureCode; readonly message: string};

const failPlan = (
  code: StudioImagePlanFailureCode,
  message: string,
): {readonly ok: false; readonly code: StudioImagePlanFailureCode; readonly message: string} => ({
  ok: false,
  code,
  message,
});

const withPlans = (
  document: StudioDocumentContent,
  imagePlans: readonly StudioImagePlan[],
): StudioDocumentContent => {
  return {...document, imagePlans};
};

const makeUniqueId = (
  prefix: string,
  existing: ReadonlySet<string>,
): string => {
  let index = 1;
  while (existing.has(`${prefix}_${index}`)) {
    index += 1;
  }
  return `${prefix}_${index}`;
};

export const findStudioImagePlanForScene = (
  document: StudioDocumentContent,
  sceneId: string,
): StudioImagePlan | undefined => {
  return (document.imagePlans ?? []).find((plan) => plan.sceneId === sceneId);
};

export const findStudioImagePlan = (
  document: StudioDocumentContent,
  planId: string,
): StudioImagePlan | undefined => {
  return (document.imagePlans ?? []).find((plan) => plan.id === planId);
};

const validatePlanFields = (input: {
  readonly prompt: unknown;
  readonly style: unknown;
  readonly aspectRatio: unknown;
  readonly width: unknown;
  readonly height: unknown;
}): string | null => {
  if (!isValidStudioImagePrompt(input.prompt)) {
    return 'Image prompt must be non-empty and up to 2000 characters.';
  }
  if (!isValidStudioImageStyle(input.style)) {
    return 'Image style is not supported.';
  }
  if (!isValidStudioImageAspectRatio(input.aspectRatio)) {
    return 'Image aspect ratio is not supported.';
  }
  if (!isValidStudioImageDimensions(input.width, input.height)) {
    return 'Image dimensions are not within the supported range.';
  }
  return null;
};

const validatePromptVariants = (variants: unknown): readonly string[] | null => {
  if (!Array.isArray(variants) || variants.length > STUDIO_IMAGE_PROMPT_VARIANTS_MAX) {
    return null;
  }
  const result: string[] = [];
  for (const variant of variants) {
    if (!isValidStudioImagePrompt(variant)) {
      return null;
    }
    if (!result.includes(variant)) {
      result.push(variant);
    }
  }
  return result;
};

export const createStudioImagePlanDraft = (
  document: StudioDocumentContent,
  input: {
    readonly sceneId: string;
    readonly prompt: string;
    readonly style: StudioImageStyle;
    readonly aspectRatio: StudioImageAspectRatio;
    readonly width: number;
    readonly height: number;
    readonly promptVariants?: readonly string[];
    readonly now: string;
    readonly id?: string;
  },
): StudioImagePlanMutationResult => {
  if (!document.scenes.some((scene) => scene.id === input.sceneId)) {
    return failPlan(
      'IMAGE_SCENE_NOT_FOUND',
      `Scene "${input.sceneId}" was not found.`,
    );
  }
  const existingPlans = document.imagePlans ?? [];
  if (existingPlans.some((plan) => plan.sceneId === input.sceneId)) {
    return failPlan(
      'IMAGE_PLAN_CONFLICT',
      'This scene already has an image plan.',
    );
  }
  const fieldError = validatePlanFields(input);
  if (fieldError !== null) {
    return failPlan('IMAGE_PLAN_INVALID', fieldError);
  }
  if (!isValidStudioImageTimestamp(input.now)) {
    return failPlan('IMAGE_PLAN_INVALID', 'Timestamp is not valid.');
  }
  const variants = validatePromptVariants(input.promptVariants ?? []);
  if (variants === null) {
    return failPlan(
      'IMAGE_PLAN_INVALID',
      'Prompt variants are not valid.',
    );
  }
  const existingIds = new Set(existingPlans.map((plan) => plan.id));
  if (input.id !== undefined) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(input.id) || existingIds.has(input.id)) {
      return failPlan('IMAGE_PLAN_INVALID', 'Image plan id is not valid or already exists.');
    }
  }
  if (existingPlans.length >= 200) {
    return failPlan('IMAGE_PLAN_FULL', 'Too many image plans in this document.');
  }
  const id = input.id ?? makeUniqueId('imgplan', existingIds);
  const plan: StudioImagePlan = {
    id,
    sceneId: input.sceneId,
    prompt: input.prompt,
    promptVariants: variants,
    style: input.style,
    aspectRatio: input.aspectRatio,
    width: input.width,
    height: input.height,
    status: 'draft',
    alternatives: [],
    createdAt: input.now,
    updatedAt: input.now,
  };
  return {
    ok: true,
    document: withPlans(document, [...existingPlans, plan]),
    plan,
  };
};

export type StudioImagePlanPatch = {
  readonly prompt?: string;
  readonly style?: StudioImageStyle;
  readonly aspectRatio?: StudioImageAspectRatio;
  readonly width?: number;
  readonly height?: number;
  readonly now: string;
};

export const updateStudioImagePlan = (
  document: StudioDocumentContent,
  planId: string,
  patch: StudioImagePlanPatch,
): StudioImagePlanMutationResult => {
  const plans = document.imagePlans ?? [];
  const existing = plans.find((plan) => plan.id === planId);
  if (existing === undefined) {
    return failPlan('IMAGE_PLAN_NOT_FOUND', `Image plan "${planId}" was not found.`);
  }
  if (!isValidStudioImageTimestamp(patch.now)) {
    return failPlan('IMAGE_PLAN_INVALID', 'Timestamp is not valid.');
  }
  const nextPrompt = patch.prompt ?? existing.prompt;
  const nextStyle = patch.style ?? existing.style;
  const nextAspect = patch.aspectRatio ?? existing.aspectRatio;
  const nextWidth = patch.width ?? existing.width;
  const nextHeight = patch.height ?? existing.height;
  const fieldError = validatePlanFields({
    prompt: nextPrompt,
    style: nextStyle,
    aspectRatio: nextAspect,
    width: nextWidth,
    height: nextHeight,
  });
  if (fieldError !== null) {
    return failPlan('IMAGE_PLAN_INVALID', fieldError);
  }
  let next: StudioImagePlan;
  if (existing.status === 'ready') {
    next = {
      ...existing,
      prompt: nextPrompt,
      style: nextStyle,
      aspectRatio: nextAspect,
      width: nextWidth,
      height: nextHeight,
      updatedAt: patch.now,
    };
  } else {
    const {error: _error, approvedAlternativeId: _approved, ...rest} = existing;
    next = {
      ...rest,
      prompt: nextPrompt,
      style: nextStyle,
      aspectRatio: nextAspect,
      width: nextWidth,
      height: nextHeight,
      status: 'draft',
      alternatives: [],
      updatedAt: patch.now,
    };
  }
  return {
    ok: true,
    document: withPlans(
      document,
      plans.map((plan) => (plan.id === planId ? next : plan)),
    ),
    plan: next,
  };
};

export const setStudioImagePromptVariants = (
  document: StudioDocumentContent,
  planId: string,
  variants: readonly string[],
  now: string,
): StudioImagePlanMutationResult => {
  const plans = document.imagePlans ?? [];
  const existing = plans.find((plan) => plan.id === planId);
  if (existing === undefined) {
    return failPlan('IMAGE_PLAN_NOT_FOUND', `Image plan "${planId}" was not found.`);
  }
  if (!isValidStudioImageTimestamp(now)) {
    return failPlan('IMAGE_PLAN_INVALID', 'Timestamp is not valid.');
  }
  const normalized = validatePromptVariants(variants);
  if (normalized === null) {
    return failPlan('IMAGE_PLAN_INVALID', 'Prompt variants are not valid.');
  }
  const next: StudioImagePlan = {
    ...existing,
    promptVariants: normalized,
    updatedAt: now,
  };
  return {
    ok: true,
    document: withPlans(document, plans.map((plan) => (plan.id === planId ? next : plan))),
    plan: next,
  };
};

export const addStudioImageAlternative = (
  document: StudioDocumentContent,
  input: {
    readonly planId: string;
    readonly assetPath: string;
    readonly prompt?: string;
    readonly width: number;
    readonly height: number;
    readonly format: StudioImageFormat;
    readonly provider: string;
    readonly now: string;
  },
): StudioImagePlanMutationResult => {
  const plans = document.imagePlans ?? [];
  const existing = plans.find((plan) => plan.id === input.planId);
  if (existing === undefined) {
    return failPlan('IMAGE_PLAN_NOT_FOUND', `Image plan "${input.planId}" was not found.`);
  }
  if (!isValidStudioImageTimestamp(input.now)) {
    return failPlan('IMAGE_PLAN_INVALID', 'Timestamp is not valid.');
  }
  const prompt = input.prompt ?? existing.prompt;
  if (
    !isValidStudioImagePrompt(prompt) ||
    !isValidStudioImageAssetPath(input.assetPath, document.projectSlug) ||
    !isValidStudioImageDimensions(input.width, input.height) ||
    !isValidStudioImageFormat(input.format) ||
    !isValidStudioImageProviderId(input.provider)
  ) {
    return failPlan(
      'IMAGE_PLAN_INVALID',
      'Generated image metadata is not valid for this project.',
    );
  }
  if (existing.alternatives.length >= STUDIO_IMAGE_ALTERNATIVES_MAX) {
    return failPlan(
      'IMAGE_PLAN_FULL',
      'This image plan has reached the maximum number of alternatives.',
    );
  }
  const existingIds = new Set<string>();
  for (const plan of plans) {
    existingIds.add(plan.id);
    for (const alt of plan.alternatives) {
      existingIds.add(alt.id);
    }
  }
  const id = makeUniqueId('imgalt', existingIds);
  const alternative: StudioImageAlternative = {
    id,
    assetPath: input.assetPath,
    prompt,
    width: input.width,
    height: input.height,
    format: input.format,
    provider: input.provider,
    status: 'pending',
    createdAt: input.now,
  };
  const next: StudioImagePlan = {
    ...existing,
    status: 'ready',
    alternatives: [...existing.alternatives, alternative],
    updatedAt: input.now,
  };
  const {error: _error, ...withoutError} = next;
  return {
    ok: true,
    document: withPlans(
      document,
      plans.map((plan) => (plan.id === input.planId ? withoutError : plan)),
    ),
    plan: withoutError,
  };
};

export const setStudioImageAlternativeDecision = (
  document: StudioDocumentContent,
  input: {
    readonly planId: string;
    readonly alternativeId: string;
    readonly decision: 'approved' | 'rejected' | 'pending';
    readonly now: string;
  },
): StudioImagePlanMutationResult => {
  const plans = document.imagePlans ?? [];
  const existing = plans.find((plan) => plan.id === input.planId);
  if (existing === undefined) {
    return failPlan('IMAGE_PLAN_NOT_FOUND', `Image plan "${input.planId}" was not found.`);
  }
  if (!existing.alternatives.some((alt) => alt.id === input.alternativeId)) {
    return failPlan(
      'IMAGE_ALTERNATIVE_NOT_FOUND',
      `Image alternative "${input.alternativeId}" was not found.`,
    );
  }
  if (!isValidStudioImageTimestamp(input.now)) {
    return failPlan('IMAGE_PLAN_INVALID', 'Timestamp is not valid.');
  }
  const nextAlternatives: readonly StudioImageAlternative[] =
    existing.alternatives.map((alt) => {
      let status = alt.status;
      if (alt.id === input.alternativeId) {
        status = input.decision;
      } else if (input.decision === 'approved' && alt.status === 'approved') {
        status = 'rejected';
      }
      return {
        ...alt,
        status,
      };
    });
  const hasApproved = nextAlternatives.some((alt) => alt.status === 'approved');
  const approvedAlternativeId =
    input.decision === 'approved'
      ? input.alternativeId
      : hasApproved && existing.approvedAlternativeId !== input.alternativeId
        ? existing.approvedAlternativeId
        : nextAlternatives.find((alt) => alt.status === 'approved')?.id;
  let next: StudioImagePlan;
  if (approvedAlternativeId !== undefined) {
    next = {
      ...existing,
      alternatives: nextAlternatives,
      approvedAlternativeId,
      updatedAt: input.now,
    };
  } else {
    const {approvedAlternativeId: _approved, ...rest} = existing;
    next = {
      ...rest,
      alternatives: nextAlternatives,
      updatedAt: input.now,
    };
  }
  return {
    ok: true,
    document: withPlans(document, plans.map((plan) => (plan.id === input.planId ? next : plan))),
    plan: next,
  };
};

export const markStudioImageGenerationFailed = (
  document: StudioDocumentContent,
  planId: string,
  message: unknown,
  now: string,
): StudioImagePlanMutationResult => {
  const plans = document.imagePlans ?? [];
  const existing = plans.find((plan) => plan.id === planId);
  if (existing === undefined) {
    return failPlan('IMAGE_PLAN_NOT_FOUND', `Image plan "${planId}" was not found.`);
  }
  if (!isValidStudioImageTimestamp(now)) {
    return failPlan('IMAGE_PLAN_INVALID', 'Timestamp is not valid.');
  }
  if (existing.status === 'ready') {
    return {ok: true, document, plan: existing};
  }
  const {
    approvedAlternativeId: _approved,
    ...rest
  } = existing;
  const failed: StudioImagePlan = {
    ...rest,
    status: 'failed',
    alternatives: [],
    error: toSafeStudioImageError(message),
    updatedAt: now,
  };
  return {
    ok: true,
    document: withPlans(document, plans.map((plan) => (plan.id === planId ? failed : plan))),
    plan: failed,
  };
};

export const assignStudioImageAlternativeToScene = (
  document: StudioDocumentContent,
  input: {
    readonly planId: string;
    readonly alternativeId: string;
    readonly now: string;
  },
): StudioImageDocumentMutationResult => {
  const plans = document.imagePlans ?? [];
  const plan = plans.find((candidate) => candidate.id === input.planId);
  if (plan === undefined) {
    return failPlan('IMAGE_PLAN_NOT_FOUND', `Image plan "${input.planId}" was not found.`);
  }
  const alternative = plan.alternatives.find(
    (candidate) => candidate.id === input.alternativeId,
  );
  if (alternative === undefined) {
    return failPlan(
      'IMAGE_ALTERNATIVE_NOT_FOUND',
      `Image alternative "${input.alternativeId}" was not found.`,
    );
  }
  if (
    alternative.status !== 'approved' ||
    plan.approvedAlternativeId !== alternative.id
  ) {
    return failPlan(
      'IMAGE_NOT_APPROVED',
      'Approve this image alternative before assigning it to the scene.',
    );
  }
  if (!isValidStudioImageTimestamp(input.now)) {
    return failPlan('IMAGE_PLAN_INVALID', 'Timestamp is not valid.');
  }
  const sceneIndex = document.scenes.findIndex((scene) => scene.id === plan.sceneId);
  if (sceneIndex < 0) {
    return failPlan('IMAGE_SCENE_NOT_FOUND', 'The planned scene no longer exists.');
  }
  const scene = document.scenes[sceneIndex];
  if (scene === undefined) {
    return failPlan('IMAGE_SCENE_NOT_FOUND', 'The planned scene no longer exists.');
  }
  if (scene.component !== 'image') {
    return failPlan(
      'SCENE_NOT_IMAGE',
      'Only Image scenes accept an assigned image. Add or select an Image scene first.',
    );
  }
  if (!isValidStudioImageAssetPath(alternative.assetPath, document.projectSlug)) {
    return failPlan(
      'IMAGE_PLAN_INVALID',
      'The approved image asset path is not valid for this project.',
    );
  }
  const existingAlt =
    typeof scene.props.alt === 'string' && scene.props.alt.trim().length > 0
      ? scene.props.alt
      : `Generated image for ${scene.title}`.slice(0, 120);
  const nextScene: StudioScene = {
    ...scene,
    props: {
      ...scene.props,
      src: alternative.assetPath,
      alt: existingAlt,
    },
  };
  const nextScenes = [...document.scenes];
  nextScenes[sceneIndex] = nextScene;
  const nextPlans = plans.map((candidate) =>
    candidate.id === plan.id ? {...candidate, updatedAt: input.now} : candidate,
  );
  return {
    ok: true,
    document: {...document, scenes: nextScenes, imagePlans: nextPlans},
    plan: nextPlans.find((candidate) => candidate.id === plan.id) ?? plan,
    scene: nextScene,
  };
};

export const reuseStudioProjectImageOnScene = (
  document: StudioDocumentContent,
  input: {
    readonly sceneId: string;
    readonly assetPath: string;
    readonly now: string;
  },
): StudioImageDocumentMutationResult => {
  if (!isValidStudioImageAssetPath(input.assetPath, document.projectSlug)) {
    return failPlan(
      'IMAGE_PLAN_INVALID',
      'The selected image is not a valid local project image asset.',
    );
  }
  if (!isValidStudioImageTimestamp(input.now)) {
    return failPlan('IMAGE_PLAN_INVALID', 'Timestamp is not valid.');
  }
  const sceneIndex = document.scenes.findIndex((scene) => scene.id === input.sceneId);
  if (sceneIndex < 0) {
    return failPlan('IMAGE_SCENE_NOT_FOUND', `Scene "${input.sceneId}" was not found.`);
  }
  const scene = document.scenes[sceneIndex];
  if (scene === undefined) {
    return failPlan('IMAGE_SCENE_NOT_FOUND', `Scene "${input.sceneId}" was not found.`);
  }
  if (scene.component !== 'image') {
    return failPlan(
      'SCENE_NOT_IMAGE',
      'Only Image scenes accept an assigned image. Add or select an Image scene first.',
    );
  }
  const existingAlt =
    typeof scene.props.alt === 'string' && scene.props.alt.trim().length > 0
      ? scene.props.alt
      : `Image for ${scene.title}`.slice(0, 120);
  const nextScene: StudioScene = {
    ...scene,
    props: {
      ...scene.props,
      src: input.assetPath,
      alt: existingAlt,
    },
  };
  const nextScenes = [...document.scenes];
  nextScenes[sceneIndex] = nextScene;
  const nextPlans = (document.imagePlans ?? []).map((plan) =>
    plan.sceneId === input.sceneId ? {...plan, updatedAt: input.now} : plan,
  );
  return {
    ok: true,
    document: {
      ...document,
      scenes: nextScenes,
      ...(document.imagePlans !== undefined ? {imagePlans: nextPlans} : {}),
    },
    scene: nextScene,
  };
};

export const removeStudioImagePlan = (
  document: StudioDocumentContent,
  planId: string,
): StudioImageDocumentMutationResult => {
  const plans = document.imagePlans ?? [];
  if (!plans.some((plan) => plan.id === planId)) {
    return failPlan('IMAGE_PLAN_NOT_FOUND', `Image plan "${planId}" was not found.`);
  }
  return {
    ok: true,
    document: {
      ...document,
      imagePlans: plans.filter((plan) => plan.id !== planId),
    },
  };
};

/**
 * Safely removes an image scene and its associated scene clip, transitions,
 * voiceover references, and image plan. Locked tracks and the final scene are
 * protected. Generated asset files are intentionally left in the Asset Manager.
 */
export const removeStudioSceneImage = (
  document: StudioDocumentContent,
  input: {readonly sceneId: string; readonly now: string},
): StudioImageDocumentMutationResult => {
  if (!isValidStudioImageTimestamp(input.now)) {
    return failPlan('IMAGE_PLAN_INVALID', 'Timestamp is not valid.');
  }
  const scene = document.scenes.find((candidate) => candidate.id === input.sceneId);
  if (scene === undefined) {
    return failPlan('IMAGE_SCENE_NOT_FOUND', `Scene "${input.sceneId}" was not found.`);
  }
  if (scene.component !== 'image') {
    return failPlan(
      'SCENE_NOT_IMAGE',
      'Only Image scenes have an assigned image to remove.',
    );
  }
  if (document.scenes.length <= 1) {
    return failPlan(
      'CANNOT_REMOVE_LAST_SCENE',
      'The final scene cannot be removed from the Studio document.',
    );
  }
  const removedClips = document.clips.filter(
    (clip) => clip.kind === 'scene' && clip.refId === input.sceneId,
  );
  const removedClipIds = new Set(removedClips.map((clip) => clip.id));
  const removedTrackIds = new Set(removedClips.map((clip) => clip.trackId));
  const lockedTrack = document.tracks.find(
    (track) => removedTrackIds.has(track.id) && track.locked,
  );
  if (lockedTrack !== undefined) {
    return failPlan(
      'TRACK_LOCKED',
      `Track "${lockedTrack.name}" is locked. Unlock it before removing this image scene.`,
    );
  }
  let working: StudioDocumentContent = document;
  for (const voiceover of [...(document.voiceovers ?? [])]) {
    if (!voiceover.sceneIds.includes(input.sceneId)) {
      continue;
    }
    if (voiceover.sceneIds.length === 1) {
      const deleted = deleteStudioVoiceover(working, voiceover.id);
      if (!deleted.ok) {
        if (deleted.code === 'TRACK_LOCKED') {
          return failPlan('TRACK_LOCKED', deleted.message);
        }
        return failPlan('IMAGE_PLAN_INVALID', deleted.message);
      }
      working = deleted.document;
    } else {
      working = {
        ...working,
        voiceovers: (working.voiceovers ?? []).map((entry) =>
          entry.id === voiceover.id
            ? {
                ...entry,
                sceneIds: entry.sceneIds.filter((id) => id !== input.sceneId),
                updatedAt: input.now,
              }
            : entry,
        ),
      };
    }
  }
  const removedBoundaries = new Set<number>();
  for (const clip of removedClips) {
    removedBoundaries.add(clip.startFrame);
    removedBoundaries.add(clip.startFrame + clip.durationInFrames);
  }
  const removedClipTrackIds = new Set(removedClips.map((clip) => clip.trackId));
  const transparentClipIds = new Set(removedClipIds);
  for (const clip of working.clips) {
    if (
      clip.kind === 'scene' &&
      removedClipTrackIds.has(clip.trackId) &&
      !transparentClipIds.has(clip.id) &&
      (removedBoundaries.has(clip.startFrame) ||
        removedBoundaries.has(clip.startFrame + clip.durationInFrames))
    ) {
      transparentClipIds.add(clip.id);
    }
  }
  const nextScenes = working.scenes.filter((candidate) => candidate.id !== input.sceneId);
  const nextClips = working.clips.filter((clip) => !removedClipIds.has(clip.id));
  const nextTransitions = working.transitions.filter(
    (transition) => !transparentClipIds.has(transition.clipId),
  );
  const nextPlans =
    working.imagePlans === undefined
      ? undefined
      : working.imagePlans.filter((plan) => plan.sceneId !== input.sceneId);
  const nextDocument: StudioDocumentContent = {
    ...working,
    scenes: nextScenes,
    clips: nextClips,
    transitions: nextTransitions,
    ...(nextPlans !== undefined ? {imagePlans: nextPlans} : {}),
  };
  return {ok: true, document: nextDocument, removedSceneId: input.sceneId};
};

export const getStudioImagePlanStatusLabel = (
  status: StudioImagePlanStatus,
): string => {
  if (status === 'ready') {
    return 'Ready';
  }
  if (status === 'failed') {
    return 'Failed';
  }
  return 'Draft';
};
