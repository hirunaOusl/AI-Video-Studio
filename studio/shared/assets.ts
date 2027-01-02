import {isValidStudioSlug} from './slug';

export const STUDIO_IMAGE_ASSET_EXTENSIONS = [
  'png',
  'jpg',
  'jpeg',
  'webp',
] as const;

export type StudioImageAssetExtension =
  (typeof STUDIO_IMAGE_ASSET_EXTENSIONS)[number];

export const STUDIO_AUDIO_ASSET_EXTENSIONS = [
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
] as const;

export type StudioAudioAssetExtension =
  (typeof STUDIO_AUDIO_ASSET_EXTENSIONS)[number];

const SAFE_ASSET_SEGMENT_SOURCE = '[A-Za-z0-9][A-Za-z0-9._-]*';
const SAFE_ASSET_FILE_NAME_PATTERN = new RegExp(
  `^${SAFE_ASSET_SEGMENT_SOURCE}\\.(?:png|jpe?g|webp)$`,
);
const SAFE_ASSET_DIRECTORY_NAME_PATTERN = new RegExp(
  `^${SAFE_ASSET_SEGMENT_SOURCE}$`,
);
const SAFE_ASSET_AUDIO_FILE_NAME_PATTERN = new RegExp(
  `^${SAFE_ASSET_SEGMENT_SOURCE}\\.(?:mp3|wav|m4a|aac|ogg)$`,
);
const LOCAL_IMAGE_ASSET_PATH_PATTERN = new RegExp(
  `^projects/[a-z0-9]+(?:-[a-z0-9]+)*/(?:${SAFE_ASSET_SEGMENT_SOURCE}/)*${SAFE_ASSET_SEGMENT_SOURCE}\\.(?:png|jpe?g|webp)$`,
);
const LOCAL_AUDIO_ASSET_PATH_PATTERN = new RegExp(
  `^projects/[a-z0-9]+(?:-[a-z0-9]+)*/(?:${SAFE_ASSET_SEGMENT_SOURCE}/)*${SAFE_ASSET_SEGMENT_SOURCE}\\.(?:mp3|wav|m4a|aac|ogg)$`,
);

export const isStudioImageAssetDirectoryName = (
  value: unknown,
): value is string => {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 255 &&
    SAFE_ASSET_DIRECTORY_NAME_PATTERN.test(value)
  );
};

export const isStudioImageAssetFileName = (
  value: unknown,
): value is string => {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 255 &&
    SAFE_ASSET_FILE_NAME_PATTERN.test(value)
  );
};

export const isStudioAudioAssetFileName = (
  value: unknown,
): value is string => {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 255 &&
    SAFE_ASSET_AUDIO_FILE_NAME_PATTERN.test(value)
  );
};

export const isValidStudioImageAssetPath = (
  value: unknown,
  projectSlug?: string,
): value is string => {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    !LOCAL_IMAGE_ASSET_PATH_PATTERN.test(value)
  ) {
    return false;
  }
  if (projectSlug === undefined) {
    return true;
  }
  if (!isValidStudioSlug(projectSlug)) {
    return false;
  }
  return value.startsWith(`projects/${projectSlug}/`);
};

export const isValidStudioAudioAssetPath = (
  value: unknown,
  projectSlug?: string,
): value is string => {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    !LOCAL_AUDIO_ASSET_PATH_PATTERN.test(value)
  ) {
    return false;
  }
  if (projectSlug === undefined) {
    return true;
  }
  if (!isValidStudioSlug(projectSlug)) {
    return false;
  }
  return value.startsWith(`projects/${projectSlug}/`);
};
