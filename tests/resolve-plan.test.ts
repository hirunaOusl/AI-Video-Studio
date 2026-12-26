import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {ScenePlan} from '../src/lib/project-manifest';
import {
  resolveLegacyScenePlan,
  resolveScriptToScenePlan,
  type ScriptPlan,
} from '../src/lib/resolve-plan';

const createScript = (): ScriptPlan => ({
  projectSlug: 'studio-intro',
  title: 'Reusable Scenes, Repeatable Videos',
  template: 'explainer',
  style: 'cinematic-dark',
  scenes: [
    {
      id: 'hook',
      component: 'hook',
      slot: 'hook',
      title: 'Hook',
      durationInFrames: 150,
      props: {
        eyebrow: 'AI Video Studio',
        headline: 'A clear hook for the video.',
        support: 'A short supporting line that frames the idea.',
      },
    },
    {
      id: 'problem-stats',
      component: 'statistics',
      slot: 'problem',
      title: 'Problem',
      durationInFrames: 180,
      props: {
        heading: 'By the numbers',
        stats: [{value: '3', label: 'Layers reused'}],
      },
    },
    {
      id: 'solution-comparison',
      component: 'comparison',
      slot: 'solution',
      title: 'Solution',
      durationInFrames: 240,
      props: {
        heading: 'Manual vs reusable',
        left: {
          label: 'Manual',
          title: 'Start from zero',
          points: ['Rebuild the layout', 'Re-time every scene'],
        },
        right: {
          label: 'Reusable',
          title: 'Start from a library',
          points: ['Pick a validated scene', 'Let timing calculate itself'],
        },
      },
      notes: 'Uses the reusable comparison scene.',
    },
    {
      id: 'cta',
      component: 'cta',
      slot: 'cta',
      title: 'Call to Action',
      durationInFrames: 150,
      props: {
        eyebrow: 'The takeaway',
        headline: 'Build once. Re-render anytime.',
        support: 'Keep every scene structured and reusable.',
        action: 'Start with one reusable scene.',
      },
    },
  ],
});

const createLegacyPlan = (): ScenePlan => ({
  projectSlug: 'legacy-demo',
  template: 'explainer',
  style: 'cinematic-dark',
  scenes: [
    {
      id: 'S01Hook',
      slot: 'hook',
      title: 'Hook',
      startFrame: 0,
      durationInFrames: 150,
      props: {headline: 'Opening statement'},
      notes: 'Local custom scene',
    },
    {
      id: 'S02Problem',
      slot: 'problem',
      title: 'Problem',
      startFrame: 150,
      durationInFrames: 180,
      props: {points: ['First', 'Second']},
    },
    {
      id: 'S03Solution',
      slot: 'solution',
      title: 'Solution',
      startFrame: 330,
      durationInFrames: 240,
      props: {pillars: [{label: 'STYLE', title: 'Cinematic Dark'}]},
    },
    {
      id: 'S04Cta',
      slot: 'cta',
      title: 'Call to Action',
      startFrame: 570,
      durationInFrames: 150,
      props: {action: 'Go'},
    },
  ],
});

test('resolveScriptToScenePlan maps components, timing, and preserved content deterministically', () => {
  const script = createScript();
  const snapshot = structuredClone(script);

  const resolved = resolveScriptToScenePlan(script, 30);

  assert.equal(resolved.source, 'script');
  assert.equal(resolved.projectSlug, 'studio-intro');
  assert.equal(resolved.title, 'Reusable Scenes, Repeatable Videos');
  assert.equal(resolved.template, 'explainer');
  assert.equal(resolved.style, 'cinematic-dark');
  assert.equal(resolved.fps, 30);
  assert.equal(resolved.totalDurationInFrames, 720);
  assert.equal(resolved.durationSeconds, 24);

  assert.deepEqual(
    resolved.scenes.map((scene) => scene.startFrame),
    [0, 150, 330, 570],
  );
  assert.deepEqual(
    resolved.scenes.map((scene) => scene.id),
    ['hook', 'problem-stats', 'solution-comparison', 'cta'],
  );
  assert.deepEqual(
    resolved.scenes.map((scene) => scene.component),
    ['hook', 'statistics', 'comparison', 'cta'],
  );
  assert.deepEqual(
    resolved.scenes.map((scene) => scene.slot),
    ['hook', 'problem', 'solution', 'cta'],
  );
  assert.deepEqual(
    resolved.scenes.map((scene) => scene.durationInFrames),
    [150, 180, 240, 150],
  );
  assert.deepEqual(
    resolved.scenes.map((scene) => scene.props),
    script.scenes.map((scene) => scene.props),
  );
  assert.equal(
    resolved.scenes[2]?.notes,
    'Uses the reusable comparison scene.',
  );
  assert.equal(Object.hasOwn(resolved.scenes[1] ?? {}, 'notes'), false);
  assert.notEqual(resolved.scenes[0], script.scenes[0]);
  assert.deepEqual(script, snapshot, 'input script must not be mutated');
  assert.deepEqual(resolveScriptToScenePlan(script, 30), resolved);
});

test('resolveLegacyScenePlan maps scene ids to components and preserves timing/content', () => {
  const plan = createLegacyPlan();
  const snapshot = structuredClone(plan);

  const resolved = resolveLegacyScenePlan(plan, 30, 'Legacy Demo Title');

  assert.equal(resolved.source, 'scenePlan');
  assert.equal(resolved.projectSlug, 'legacy-demo');
  assert.equal(resolved.title, 'Legacy Demo Title');
  assert.equal(resolved.template, 'explainer');
  assert.equal(resolved.style, 'cinematic-dark');
  assert.equal(resolved.fps, 30);
  assert.equal(resolved.totalDurationInFrames, 720);
  assert.equal(resolved.durationSeconds, 24);

  assert.deepEqual(
    resolved.scenes.map((scene) => scene.startFrame),
    [0, 150, 330, 570],
  );
  assert.deepEqual(
    resolved.scenes.map((scene) => scene.id),
    ['S01Hook', 'S02Problem', 'S03Solution', 'S04Cta'],
  );
  assert.deepEqual(
    resolved.scenes.map((scene) => scene.component),
    ['S01Hook', 'S02Problem', 'S03Solution', 'S04Cta'],
  );
  assert.deepEqual(
    resolved.scenes.map((scene) => scene.title),
    ['Hook', 'Problem', 'Solution', 'Call to Action'],
  );
  assert.deepEqual(
    resolved.scenes.map((scene) => scene.props),
    plan.scenes.map((scene) => scene.props),
  );
  assert.equal(resolved.scenes[0]?.notes, 'Local custom scene');
  assert.equal(Object.hasOwn(resolved.scenes[1] ?? {}, 'notes'), false);
  assert.notEqual(resolved.scenes[0], plan.scenes[0]);
  assert.deepEqual(plan, snapshot, 'input scene plan must not be mutated');
  assert.deepEqual(
    resolveLegacyScenePlan(plan, 30, 'Legacy Demo Title'),
    resolved,
  );
});

test('legacy resolution derives start frames from durations and ignores stale stored starts', () => {
  const plan = createLegacyPlan();
  const stale = structuredClone(plan);
  stale.scenes[1]!.startFrame = 999;

  const resolved = resolveLegacyScenePlan(stale, 30, 'Legacy Demo Title');

  assert.deepEqual(
    resolved.scenes.map((scene) => scene.startFrame),
    [0, 150, 330, 570],
  );
  assert.equal(resolved.totalDurationInFrames, 720);
});

test('canonical and legacy resolvers share timing calculations at other frame rates', () => {
  const script = createScript();
  const plan = createLegacyPlan();

  for (const fps of [24, 60]) {
    const canonical = resolveScriptToScenePlan(script, fps);
    const legacy = resolveLegacyScenePlan(plan, fps, 'Legacy Demo Title');

    assert.equal(canonical.fps, fps);
    assert.equal(legacy.fps, fps);
    assert.equal(canonical.totalDurationInFrames, 720);
    assert.equal(legacy.totalDurationInFrames, 720);
    assert.equal(canonical.durationSeconds, 720 / fps);
    assert.equal(legacy.durationSeconds, 720 / fps);
    assert.deepEqual(
      canonical.scenes.map((scene) => scene.startFrame),
      legacy.scenes.map((scene) => scene.startFrame),
    );
  }
});

test('resolvers reject zero, negative, fractional, missing, and non-numeric durations', () => {
  const script = createScript();
  const plan = createLegacyPlan();
  const firstScriptScene = script.scenes[0]!;
  const firstLegacyScene = plan.scenes[0]!;

  const invalidDurations: unknown[] = [
    0,
    -1,
    1.5,
    '150',
    null,
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ];

  for (const duration of invalidDurations) {
    assert.throws(
      () =>
        resolveScriptToScenePlan(
          {
            ...script,
            scenes: [
              {...firstScriptScene, durationInFrames: duration as number},
            ],
          },
          30,
        ),
      /durationInFrames/,
      `canonical duration=${String(duration)}`,
    );
    assert.throws(
      () =>
        resolveLegacyScenePlan(
          {
            ...plan,
            scenes: [
              {...firstLegacyScene, durationInFrames: duration as number},
            ],
          },
          30,
          'Legacy Demo Title',
        ),
      /durationInFrames/,
      `legacy duration=${String(duration)}`,
    );
  }

  const {durationInFrames: _omitted, ...scriptSceneWithoutDuration} =
    firstScriptScene;
  assert.throws(
    () =>
      resolveScriptToScenePlan(
        {
          ...script,
          scenes: [scriptSceneWithoutDuration as unknown as ScriptPlan['scenes'][number]],
        },
        30,
      ),
    /scenes\[0\]\.durationInFrames/,
  );

  const {durationInFrames: _omittedLegacy, ...legacySceneWithoutDuration} =
    firstLegacyScene;
  assert.throws(
    () =>
      resolveLegacyScenePlan(
        {
          ...plan,
          scenes: [legacySceneWithoutDuration as unknown as ScenePlan['scenes'][number]],
        },
        30,
        'Legacy Demo Title',
      ),
    /scenes\[0\]\.durationInFrames/,
  );
});

test('resolvers reject invalid frame rates', () => {
  const script = createScript();
  const plan = createLegacyPlan();

  const invalidFps: number[] = [
    0,
    -30,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    undefined as unknown as number,
  ];

  for (const fps of invalidFps) {
    assert.throws(
      () => resolveScriptToScenePlan(script, fps),
      /fps must be a finite number greater than 0/,
      `canonical fps=${String(fps)}`,
    );
    assert.throws(
      () => resolveLegacyScenePlan(plan, fps, 'Legacy Demo Title'),
      /fps must be a finite number greater than 0/,
      `legacy fps=${String(fps)}`,
    );
  }
});
