/**
 * Pure, deterministic timeline utilities.
 * This module has no filesystem, React, or Remotion dependencies so it can be
 * used by the app, validation scripts, and tests alike.
 */

export type SceneTiming = {
  readonly durationInFrames: number;
};

export type TimelineScene<T extends SceneTiming> = T & {
  readonly startFrame: number;
};

export type TimelineResult<T extends SceneTiming> = {
  readonly scenes: readonly TimelineScene<T>[];
  readonly totalDurationInFrames: number;
  readonly durationSeconds: number;
};

const describeValue = (value: unknown): string => {
  if (typeof value === 'number') {
    return String(value);
  }
  if (value === undefined) {
    return 'undefined';
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

/** Rejects zero, negative, fractional, missing, or non-finite durations. */
export function assertValidDurationInFrames(
  value: unknown,
  label = 'durationInFrames',
): asserts value is number {
  if (typeof value !== 'number') {
    throw new Error(
      `${label} must be a finite positive integer, received ${describeValue(value)}.`,
    );
  }
  if (!Number.isFinite(value)) {
    throw new Error(
      `${label} must be a finite positive integer, received ${String(value)}.`,
    );
  }
  if (!Number.isInteger(value)) {
    throw new Error(
      `${label} must be an integer, received ${String(value)}.`,
    );
  }
  if (value <= 0) {
    throw new Error(
      `${label} must be greater than 0, received ${String(value)}.`,
    );
  }
}

/** Rejects missing, zero, negative, and non-finite frame rates. */
export function assertValidFps(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(
      `fps must be a finite number greater than 0, received ${typeof value === 'number' ? String(value) : describeValue(value)}.`,
    );
  }
}

/**
 * Computes cumulative startFrame values, total frames, and duration in seconds
 * from scene durations. Input scenes are never mutated and startFrame values
 * are never read from the input.
 */
export const buildTimeline = <T extends SceneTiming>(
  scenes: readonly T[],
  fps: number,
): TimelineResult<T> => {
  if (!Array.isArray(scenes)) {
    throw new Error(
      `scenes must be an array, received ${describeValue(scenes)}.`,
    );
  }
  assertValidFps(fps);

  const timedScenes: TimelineScene<T>[] = [];
  let nextStartFrame = 0;

  for (let index = 0; index < scenes.length; index += 1) {
    const scene = scenes[index];
    if (scene === null || typeof scene !== 'object') {
      throw new Error(
        `scenes[${index}] must be an object with a durationInFrames property, received ${describeValue(scene)}.`,
      );
    }

    const label = `scenes[${index}].durationInFrames`;
    const rawDuration = (scene as {readonly durationInFrames?: unknown})
      .durationInFrames;
    assertValidDurationInFrames(rawDuration, label);

    timedScenes.push({...scene, startFrame: nextStartFrame});
    nextStartFrame += rawDuration;
  }

  return {
    scenes: timedScenes,
    totalDurationInFrames: nextStartFrame,
    durationSeconds: nextStartFrame / fps,
  };
};
