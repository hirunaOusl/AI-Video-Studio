/**
 * Design tokens for the cinematic-dark style.
 * Every value here must stay in sync with STYLE_BLUEPRINT.md.
 */
export const cinematicDark = {
  id: 'cinematic-dark',
  name: 'Cinematic Dark',
  colors: {
    background: '#07090D',
    surface: '#11151D',
    surfaceRaised: '#171C26',
    text: '#F4F1EA',
    textMuted: '#9AA3B2',
    accent: '#E0B15C',
    accentSoft: 'rgba(224, 177, 92, 0.16)',
    border: 'rgba(244, 241, 234, 0.14)',
    shadow: 'rgba(0, 0, 0, 0.55)',
  },
  fonts: {
    // The initial implementation uses system fonts only so no font assets are downloaded.
    display: '"Segoe UI", "Helvetica Neue", Arial, sans-serif',
    body: '"Segoe UI", "Helvetica Neue", Arial, sans-serif',
    mono: 'Consolas, "Cascadia Mono", "Courier New", monospace',
  },
  typography: {
    hero: {
      fontSize: 96,
      fontWeight: 700,
      lineHeight: 1.04,
      letterSpacing: '-0.03em',
    },
    heading: {
      fontSize: 60,
      fontWeight: 600,
      lineHeight: 1.1,
      letterSpacing: '-0.02em',
    },
    body: {
      fontSize: 30,
      fontWeight: 400,
      lineHeight: 1.45,
      letterSpacing: '-0.005em',
    },
    label: {
      fontSize: 22,
      fontWeight: 600,
      lineHeight: 1.2,
      letterSpacing: '0.2em',
    },
    caption: {
      fontSize: 18,
      fontWeight: 400,
      lineHeight: 1.3,
      letterSpacing: '0.04em',
    },
  },
  spacing: {
    xs: 8,
    sm: 16,
    md: 24,
    lg: 32,
    xl: 48,
    '2xl': 72,
  },
  safeArea: {
    x: 120,
    y: 72,
  },
  motion: {
    fast: 12,
    medium: 24,
    slow: 48,
    easeOut: [0.16, 1, 0.3, 1],
  },
} as const;

export type CinematicDarkTokens = typeof cinematicDark;
