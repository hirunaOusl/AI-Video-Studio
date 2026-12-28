export const STUDIO_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Browser-safe project slug validation shared by the local API and Studio UI.
 * Slugs are single lowercase path segments; traversal and encoded separators
 * are always rejected before any project lookup.
 */
export const isValidStudioSlug = (slug: unknown): slug is string => {
  return (
    typeof slug === 'string' &&
    slug.length > 0 &&
    slug.length <= 100 &&
    STUDIO_SLUG_PATTERN.test(slug)
  );
};
