export const formatDurationSeconds = (seconds: number): string => {
  const safe =
    Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  if (safe >= 60) {
    const minutes = Math.floor(safe / 60);
    const remaining = safe - minutes * 60;
    return `${minutes}m ${remaining.toFixed(0)}s`;
  }
  return `${safe.toFixed(1)}s`;
};

export const formatTimecode = (seconds: number): string => {
  const safe =
    Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const minutes = Math.floor(safe / 60);
  const remaining = safe - minutes * 60;
  const wholeSeconds = Math.floor(remaining);
  const tenths = Math.min(9, Math.floor((remaining - wholeSeconds) * 10));
  return `${minutes}:${wholeSeconds.toString().padStart(2, '0')}.${tenths}`;
};

export const formatSceneRange = (
  startFrame: number,
  durationInFrames: number,
  fps: number,
): string => {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const start = startFrame / safeFps;
  const end = (startFrame + durationInFrames) / safeFps;
  return `${formatTimecode(start)} – ${formatTimecode(end)}`;
};

export const formatResolution = (width: number, height: number): string => {
  return `${width} × ${height}`;
};

export const formatPlanKind = (planKind: 'script' | 'scenePlan'): string => {
  return planKind === 'script' ? 'Canonical script' : 'Legacy scene plan';
};

export const describeAiStatusLabel = (
  status:
    | 'ready'
    | 'api-key-missing'
    | 'config-missing'
    | 'config-invalid'
    | 'unavailable',
): string => {
  switch (status) {
    case 'ready':
      return 'AI configured';
    case 'api-key-missing':
      return 'API key missing';
    case 'config-missing':
      return 'AI not configured';
    case 'config-invalid':
      return 'AI config invalid';
    default:
      return 'AI status unavailable';
  }
};
