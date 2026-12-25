import {cinematicDark} from '../../styles/cinematic-dark/tokens';

/**
 * Maps style IDs to their tokens and blueprint metadata.
 * Only cinematic-dark exists in Phase 1B.
 */
export const styleRegistry = {
  'cinematic-dark': {
    id: 'cinematic-dark',
    name: cinematicDark.name,
    blueprint: 'styles/cinematic-dark/STYLE_BLUEPRINT.md',
    tokens: cinematicDark,
  },
} as const;

export type StyleId = keyof typeof styleRegistry;
export type StyleEntry = (typeof styleRegistry)[StyleId];

export const isStyleId = (id: string): id is StyleId => {
  return Object.hasOwn(styleRegistry, id);
};

export const getStyleEntry = (id: string): StyleEntry => {
  if (!isStyleId(id)) {
    const available = Object.keys(styleRegistry).join(', ');
    throw new Error(`Unknown style "${id}". Registered styles: ${available}`);
  }
  return styleRegistry[id];
};
