import type {StudioImageAsset} from '../shared/api';
import {
  isStudioImageAssetFileName,
  isValidStudioImageAssetPath,
} from '../shared/assets';

export const isStudioImageSrcProperty = (
  component: string,
  propertyName: string,
): boolean => {
  return component === 'image' && propertyName === 'src';
};

/**
 * Validates and normalizes the asset-listing response before it reaches the
 * picker. Returns null when the response envelope is malformed or belongs to
 * another project, and drops individual entries that do not match the approved
 * project-scoped local image path contract.
 */
export const getSafeStudioImageAssets = (
  slug: string,
  response: unknown,
): readonly StudioImageAsset[] | null => {
  if (
    response === null ||
    typeof response !== 'object' ||
    Array.isArray(response)
  ) {
    return null;
  }
  const record = response as Record<string, unknown>;
  if (record.slug !== slug || !Array.isArray(record.assets)) {
    return null;
  }

  const seen = new Set<string>();
  const assets: StudioImageAsset[] = [];
  for (const entry of record.assets) {
    if (
      entry === null ||
      typeof entry !== 'object' ||
      Array.isArray(entry)
    ) {
      continue;
    }
    const candidate = entry as Record<string, unknown>;
    const assetPath = candidate.path;
    const relativePath = candidate.relativePath;
    const name = candidate.name;
    if (
      typeof assetPath !== 'string' ||
      typeof relativePath !== 'string' ||
      typeof name !== 'string'
    ) {
      continue;
    }
    if (
      !isValidStudioImageAssetPath(assetPath, slug) ||
      !isStudioImageAssetFileName(name) ||
      assetPath !== `projects/${slug}/${relativePath}` ||
      assetPath.slice(assetPath.lastIndexOf('/') + 1) !== name ||
      seen.has(assetPath)
    ) {
      continue;
    }
    seen.add(assetPath);
    assets.push({path: assetPath, relativePath, name});
  }
  return assets;
};
