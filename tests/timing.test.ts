import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  assertValidDurationInFrames,
  assertValidFps,
  buildTimeline,
} from '../src/lib/timing';

type TestScene = {
  id: string;
  durationInFrames: number;
  props?: Record<string, unknown>;
};

const buildWithUnknownInput = (scenes: unknown, fps: unknown = 30) => {
  return buildTimeline(scenes as TestScene[], fps as number);
};

test('buildTimeline calculates cumulative startFrame values, total frames, and durationSeconds', () => {
  const scenes: TestScene[] = [
    {id: 'S01Hook', durationInFrames: 150, props: {headline: 'One'}},
    {id: 'S02Problem', durationInFrames: 210, props: {headline: 'Two'}},
    {id: 'S03Solution', durationInFrames: 300, props: {headline: 'Three'}},
    {id: 'S04Cta', durationInFrames: 150, props: {headline: 'Four'}},
  ];

  const timeline = buildTimeline(scenes, 30);

  assert.deepEqual(
    timeline.scenes.map((scene) => scene.startFrame),
    [0, 150, 360, 660],
  );
  assert.equal(timeline.totalDurationInFrames, 810);
  assert.equal(timeline.durationSeconds, 27);
  assert.deepEqual(
    timeline.scenes.map((scene) => scene.id),
    ['S01Hook', 'S02Problem', 'S03Solution', 'S04Cta'],
  );
  assert.deepEqual(timeline.scenes[0]?.props, {headline: 'One'});
});

test('buildTimeline does not mutate inputs and returns new scene objects', () => {
  const input: TestScene[] = [
    {id: 'one', durationInFrames: 30},
    {id: 'two', durationInFrames: 60},
  ];
  const snapshot = structuredClone(input);

  const timeline = buildTimeline(input, 30);

  assert.deepEqual(input, snapshot);
  assert.equal(Object.hasOwn(input[0] ?? {}, 'startFrame'), false);
  assert.notEqual(timeline.scenes[0], input[0]);
  assert.equal(timeline.scenes[0]?.startFrame, 0);
  assert.equal(timeline.scenes[1]?.startFrame, 30);
});

test('buildTimeline ignores any startFrame values already present on input scenes', () => {
  const legacyScenes = [
    {id: 'one', durationInFrames: 100, startFrame: 999},
    {id: 'two', durationInFrames: 50, startFrame: 0},
  ];

  const timeline = buildWithUnknownInput(legacyScenes, 30);

  assert.deepEqual(
    timeline.scenes.map((scene) => scene.startFrame),
    [0, 100],
  );
  assert.equal(timeline.totalDurationInFrames, 150);
});

test('buildTimeline returns an empty timeline when there are no scenes', () => {
  const timeline = buildTimeline([], 30);

  assert.deepEqual(timeline, {
    scenes: [],
    totalDurationInFrames: 0,
    durationSeconds: 0,
  });
});

test('buildTimeline calculates durationSeconds for non-30 fps values', () => {
  assert.equal(
    buildTimeline([{durationInFrames: 60}], 24).durationSeconds,
    2.5,
  );
  assert.equal(
    buildTimeline([{durationInFrames: 30}], 29.97).durationSeconds,
    30 / 29.97,
  );
});

test('buildTimeline rejects zero, negative, fractional, missing, and invalid durations', () => {
  const invalidScenes: Array<{label: string; scene: unknown}> = [
    {label: 'zero', scene: {durationInFrames: 0}},
    {label: 'negative', scene: {durationInFrames: -1}},
    {label: 'fractional', scene: {durationInFrames: 1.5}},
    {label: 'missing property', scene: {id: 'no-duration'}},
    {label: 'undefined', scene: {durationInFrames: undefined}},
    {label: 'null', scene: {durationInFrames: null}},
    {label: 'string', scene: {durationInFrames: '150'}},
    {label: 'NaN', scene: {durationInFrames: Number.NaN}},
    {label: 'positive Infinity', scene: {durationInFrames: Number.POSITIVE_INFINITY}},
    {label: 'negative Infinity', scene: {durationInFrames: Number.NEGATIVE_INFINITY}},
  ];

  for (const {label, scene} of invalidScenes) {
    assert.throws(
      () => buildWithUnknownInput([scene], 30),
      /scenes\[0\]\.durationInFrames/,
      label,
    );
  }
});

test('buildTimeline rejects invalid scene containers and non-object scenes', () => {
  assert.throws(
    () => buildWithUnknownInput(null, 30),
    /scenes must be an array/,
  );
  assert.throws(
    () => buildWithUnknownInput({durationInFrames: 150}, 30),
    /scenes must be an array/,
  );
  assert.throws(() => buildWithUnknownInput([null], 30), /scenes\[0\]/);
  assert.throws(
    () => buildWithUnknownInput(['not-an-object'], 30),
    /scenes\[0\]/,
  );
  assert.throws(
    () => buildWithUnknownInput([{durationInFrames: 150}, null], 30),
    /scenes\[1\]/,
  );
});

test('buildTimeline rejects invalid frame rates', () => {
  const buildWithUnknownFps = (scenes: unknown, fps: unknown) => {
    return buildTimeline(scenes as TestScene[], fps as number);
  };
  const invalidFps: unknown[] = [
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    undefined,
    '30',
  ];

  for (const fps of invalidFps) {
    assert.throws(
      () => buildWithUnknownFps([{durationInFrames: 150}], fps),
      /fps must be a finite number greater than 0/,
      `fps=${String(fps)}`,
    );
  }
});

test('exported duration and fps assertions validate valid values', () => {
  assert.doesNotThrow(() => assertValidDurationInFrames(1));
  assert.doesNotThrow(() => assertValidFps(30));
  assert.doesNotThrow(() => assertValidFps(29.97));
  assert.throws(() => assertValidDurationInFrames(0), /greater than 0/);
});
