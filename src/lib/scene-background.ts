export const SCENE_BACKGROUND_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

export const isValidSceneBackgroundColor = (
  value: unknown,
): value is string => {
  return (
    typeof value === 'string' && SCENE_BACKGROUND_COLOR_PATTERN.test(value)
  );
};

export type SceneBackgroundTheme = {
  readonly colors: {
    readonly background: string;
    readonly accentSoft: string;
    readonly surface: string;
  };
};

export type ResolvedSceneBackground = {
  readonly custom: boolean;
  readonly baseColor: string;
  readonly overlay: string;
};

/**
 * Resolves a scene background color without changing the default appearance
 * when the prop is absent or invalid. Custom colors keep the subtle accent
 * glow used by the cinematic-dark shell so preview and renders stay consistent.
 */
export const resolveSceneBackground = (
  backgroundColor: unknown,
  theme: SceneBackgroundTheme,
): ResolvedSceneBackground => {
  if (!isValidSceneBackgroundColor(backgroundColor)) {
    return {
      custom: false,
      baseColor: theme.colors.background,
      overlay: `radial-gradient(circle at 16% 10%, ${theme.colors.accentSoft}, transparent 44%), linear-gradient(155deg, ${theme.colors.background} 0%, ${theme.colors.surface} 100%)`,
    };
  }
  return {
    custom: true,
    baseColor: backgroundColor,
    overlay: `radial-gradient(circle at 16% 10%, ${theme.colors.accentSoft}, transparent 44%)`,
  };
};
