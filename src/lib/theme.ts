import {createContext, useContext} from 'react';
import type {CinematicDarkTokens} from '../../styles/cinematic-dark/tokens';
import {getStyleEntry} from '../registry/styles';

/**
 * Theme resolution for scene components.
 * Components read tokens from context so a project's style stays swappable.
 */
export type StudioTheme = CinematicDarkTokens;

export const ThemeContext = createContext<StudioTheme | null>(null);

export const resolveTheme = (styleId: string): StudioTheme => {
  return getStyleEntry(styleId).tokens;
};

export const useStudioTheme = (): StudioTheme => {
  const theme = useContext(ThemeContext);
  if (!theme) {
    throw new Error('useStudioTheme must be used inside a ThemeContext.Provider.');
  }
  return theme;
};

const REFERENCE_WIDTH = 1920;
const REFERENCE_HEIGHT = 1080;

/** Scales the 1920x1080 token values proportionally for other frame sizes. */
export const getLayoutScale = (width: number, height: number): number => {
  return Math.min(width / REFERENCE_WIDTH, height / REFERENCE_HEIGHT);
};
