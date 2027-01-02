import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Children, isValidElement, type ReactNode} from 'react';
import {RemotionRoot} from '../src/Root';
import type {ScenePlan} from '../src/lib/project-manifest';
import type {ScriptScene} from '../src/lib/resolve-plan';
import {
  buildProjectRegistry,
} from '../src/registry/build-project-registry';
import {
  getProjectDurationInFrames,
  getProjectEntry,
  getProjectEntryByCompositionId,
  isProjectSlug,
  projectRegistry,
} from '../src/registry/projects';
import {
  generatedProjects,
  type GeneratedCanonicalProject,
  type GeneratedLegacyProject,
  type GeneratedProject,
} from '../src/registry/projects.generated';
import {
  reusableSceneRegistry,
  type SceneComponent,
} from '../src/registry/scenes';

const createComponent = (label: string): SceneComponent => {
  const Component = () => null;
  Component.displayName = label;
  return Component as SceneComponent;
};

const createCanonicalGenerated = (
  slug: string,
  compositionId: string,
  options: {
    localScenes?: Record<string, SceneComponent>;
    scenes?: ScriptScene[];
    durationInFrames?: number;
    template?: string;
    style?: string;
  } = {},
): GeneratedCanonicalProject => {
  const title = `Project ${slug}`;
  const scenes: ScriptScene[] = options.scenes ?? [
    {
      id: 'hook',
      component: 'hook',
      slot: 'hook',
      title: 'Hook',
      durationInFrames: 150,
      props: {
        eyebrow: 'AI Video Studio',
        headline: 'Canonical hook',
        support: 'Canonical supporting line.',
      },
    },
    {
      id: 'cta',
      component: 'cta',
      slot: 'cta',
      title: 'Call to Action',
      durationInFrames: 150,
      props: {
        eyebrow: 'The takeaway',
        headline: 'Canonical CTA',
        support: 'Canonical CTA support.',
        action: 'Take action.',
      },
    },
  ];
  const totalDuration = scenes.reduce(
    (total, scene) => total + scene.durationInFrames,
    0,
  );

  return {
    planKind: 'script',
    manifest: {
      slug,
      title,
      template: options.template ?? 'explainer',
      style: options.style ?? 'cinematic-dark',
      compositionId,
      fps: 30,
      width: 1920,
      height: 1080,
      aspectRatio: '16:9',
      durationInFrames: options.durationInFrames ?? totalDuration,
      script: 'script.json',
    },
    script: {
      projectSlug: slug,
      title,
      template: options.template ?? 'explainer',
      style: options.style ?? 'cinematic-dark',
      scenes,
    },
    scenes: options.localScenes ?? {},
  };
};

const createLegacyGenerated = (
  slug: string,
  compositionId: string,
  options: {
    localScenes?: Record<string, SceneComponent>;
    scenes?: ScenePlan['scenes'];
    durationInFrames?: number;
  } = {},
): GeneratedLegacyProject => {
  const title = `Project ${slug}`;
  const localScenes = options.localScenes ?? {
    S01Hook: createComponent('S01Hook'),
    S02Cta: createComponent('S02Cta'),
  };
  const scenes: ScenePlan['scenes'] = options.scenes ?? [
    {
      id: 'S01Hook',
      slot: 'hook',
      title: 'Hook',
      startFrame: 0,
      durationInFrames: 90,
      props: {eyebrow: 'EYEBROW', headline: 'Legacy hook', support: 'Support.'},
      notes: 'Legacy opening note.',
    },
    {
      id: 'S02Cta',
      slot: 'cta',
      title: 'Call to Action',
      startFrame: 999,
      durationInFrames: 90,
      props: {eyebrow: 'EYEBROW', headline: 'Legacy CTA', support: 'Support.', action: 'Act.'},
    },
  ];
  const totalDuration = scenes.reduce(
    (total, scene) => total + scene.durationInFrames,
    0,
  );

  return {
    planKind: 'scenePlan',
    manifest: {
      slug,
      title,
      template: 'explainer',
      style: 'cinematic-dark',
      compositionId,
      fps: 30,
      width: 1920,
      height: 1080,
      aspectRatio: '16:9',
      durationInFrames: options.durationInFrames ?? totalDuration,
      scenePlan: 'scene-plan.json',
    },
    scenePlan: {
      projectSlug: slug,
      template: 'explainer',
      style: 'cinematic-dark',
      scenes,
    },
    scenes: localScenes,
  };
};

type CompositionProps = {
  id?: unknown;
  durationInFrames?: unknown;
  fps?: unknown;
  width?: unknown;
  height?: unknown;
  defaultProps?: unknown;
  children?: ReactNode;
};

const collectCompositionProps = (node: ReactNode): CompositionProps[] => {
  const result: CompositionProps[] = [];
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) {
      return;
    }
    const props = child.props as CompositionProps;
    if ('id' in props && 'durationInFrames' in props) {
      result.push(props);
    }
    if (props.children !== undefined) {
      result.push(...collectCompositionProps(props.children));
    }
  });
  return result;
};

test('builds the runtime registry from generated entries and preserves metadata', () => {
  const registry = buildProjectRegistry(generatedProjects);
  const generated = generatedProjects['demo-explainer'];
  const entry = registry['demo-explainer'];

  assert.ok(entry);
  assert.equal(entry.manifest, generated.manifest);
  assert.equal(entry.planKind, 'scenePlan');
  if (entry.planKind === 'scenePlan') {
    assert.equal(entry.scenePlan, generated.scenePlan);
  }
  assert.equal(entry.scenes, generated.scenes);
  assert.equal(entry.template.id, 'explainer');
  assert.equal(entry.style.id, 'cinematic-dark');
  assert.equal(entry.resolvedPlan.totalDurationInFrames, 810);
});

test('resolves canonical script projects with reusable and local components', () => {
  const localScene = createComponent('CustomLocalScene');
  const generated = createCanonicalGenerated(
    'canonical-demo',
    'CanonicalDemo',
    {
      localScenes: {'custom-scene': localScene},
      scenes: [
        {
          id: 'hook',
          component: 'hook',
          slot: 'hook',
          title: 'Hook',
          durationInFrames: 150,
          props: {
            eyebrow: 'AI Video Studio',
            headline: 'Canonical hook',
            support: 'Supporting line.',
          },
        },
        {
          id: 'local',
          component: 'custom-scene',
          slot: 'cta',
          title: 'Local Scene',
          durationInFrames: 120,
          props: {label: 'local'},
          notes: 'Local scene note.',
        },
      ],
    },
  );

  const registry = buildProjectRegistry({'canonical-demo': generated});
  const entry = registry['canonical-demo'];
  assert.ok(entry);
  assert.equal(entry.planKind, 'script');
  if (entry.planKind !== 'script') {
    return;
  }

  assert.equal(entry.slug, 'canonical-demo');
  assert.equal(entry.manifest, generated.manifest);
  assert.equal(entry.manifest.compositionId, 'CanonicalDemo');
  assert.equal(entry.script, generated.script);
  assert.equal(entry.scenes, generated.scenes);
  assert.equal(entry.scenes['custom-scene'], localScene);
  assert.equal(entry.components['custom-scene'], localScene);
  assert.equal(
    entry.components['hook'],
    reusableSceneRegistry.hook.component,
  );
  assert.equal(entry.resolvedPlan.source, 'script');
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.id),
    ['hook', 'local'],
  );
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.component),
    ['hook', 'custom-scene'],
  );
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.startFrame),
    [0, 150],
  );
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.durationInFrames),
    [150, 120],
  );
  assert.equal(entry.resolvedPlan.scenes[1]?.notes, 'Local scene note.');
  assert.equal(entry.resolvedPlan.scenes[1]?.props.label, 'local');
  assert.equal(entry.resolvedPlan.totalDurationInFrames, 270);
  assert.equal(entry.resolvedPlan.durationSeconds, 9);
  assert.equal(entry.template.id, 'explainer');
  assert.equal(entry.style.id, 'cinematic-dark');
});

test('resolves legacy scenePlan projects and derives timeline from durations', () => {
  const localScenes = {
    S01Hook: createComponent('LegacyHook'),
    S02Cta: createComponent('LegacyCta'),
  };
  const generated = createLegacyGenerated('legacy-demo', 'LegacyDemo', {
    localScenes,
  });

  const registry = buildProjectRegistry({'legacy-demo': generated});
  const entry = registry['legacy-demo'];
  assert.ok(entry);
  assert.equal(entry.planKind, 'scenePlan');
  if (entry.planKind !== 'scenePlan') {
    return;
  }

  assert.equal(entry.slug, 'legacy-demo');
  assert.equal(entry.manifest, generated.manifest);
  assert.equal(entry.manifest.compositionId, 'LegacyDemo');
  assert.equal(entry.scenePlan, generated.scenePlan);
  assert.equal(entry.scenes, localScenes);
  assert.equal(entry.components.S01Hook, localScenes.S01Hook);
  assert.equal(entry.components.S02Cta, localScenes.S02Cta);
  assert.equal(entry.resolvedPlan.source, 'scenePlan');
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.id),
    ['S01Hook', 'S02Cta'],
  );
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.component),
    ['S01Hook', 'S02Cta'],
  );
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.startFrame),
    [0, 90],
  );
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.durationInFrames),
    [90, 90],
  );
  assert.equal(entry.resolvedPlan.scenes[0]?.notes, 'Legacy opening note.');
  assert.equal(entry.resolvedPlan.totalDurationInFrames, 180);
  assert.equal(entry.resolvedPlan.durationSeconds, 6);
  assert.equal(entry.template.id, 'explainer');
  assert.equal(entry.style.id, 'cinematic-dark');
});

test('builds multiple generated projects in deterministic slug order', () => {
  const legacyLocalScene = createComponent('AlphaLegacyScene');
  const canonicalLocalScene = createComponent('ZetaCanonicalScene');
  const legacy = createLegacyGenerated('alpha-legacy', 'AlphaLegacy', {
    localScenes: {
      S01Hook: legacyLocalScene,
      S02Cta: createComponent('AlphaLegacyCta'),
    },
  });
  const canonical = createCanonicalGenerated(
    'zeta-canonical',
    'ZetaCanonical',
    {
      localScenes: {'custom-scene': canonicalLocalScene},
      scenes: [
        {
          id: 'custom',
          component: 'custom-scene',
          slot: 'hook',
          title: 'Custom',
          durationInFrames: 60,
          props: {},
        },
      ],
    },
  );

  const registry = buildProjectRegistry({
    'zeta-canonical': canonical,
    'alpha-legacy': legacy,
  });

  assert.deepEqual(Object.keys(registry), ['alpha-legacy', 'zeta-canonical']);
  assert.equal(registry['alpha-legacy'].planKind, 'scenePlan');
  assert.equal(registry['alpha-legacy'].manifest.compositionId, 'AlphaLegacy');
  assert.equal(
    registry['alpha-legacy'].scenes.S01Hook,
    legacyLocalScene,
  );
  assert.equal(registry['zeta-canonical'].planKind, 'script');
  assert.equal(
    registry['zeta-canonical'].manifest.compositionId,
    'ZetaCanonical',
  );
  assert.equal(
    registry['zeta-canonical'].scenes['custom-scene'],
    canonicalLocalScene,
  );
  assert.equal(
    registry['zeta-canonical'].resolvedPlan.totalDurationInFrames,
    60,
  );
});

test('rejects duplicate composition IDs with project context', () => {
  const entries: Record<string, GeneratedProject> = {
    alpha: createLegacyGenerated('alpha', 'DuplicateComposition'),
    beta: createCanonicalGenerated('beta', 'DuplicateComposition'),
  };

  assert.throws(
    () => buildProjectRegistry(entries),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(
        error.message,
        /Invalid generated project registry entry "beta"/,
      );
      assert.match(error.message, /compositionId collision/);
      assert.match(error.message, /DuplicateComposition/);
      assert.match(error.message, /"alpha"/);
      assert.match(error.message, /"beta"/);
      return true;
    },
  );
});

test('reports useful errors for invalid generated projects', () => {
  const assertInvalid = (
    entries: Record<string, GeneratedProject>,
    slug: string,
    patterns: RegExp[],
  ): void => {
    assert.throws(
      () => buildProjectRegistry(entries),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(
          error.message,
          new RegExp(`Invalid generated project registry entry "${slug}"`),
        );
        for (const pattern of patterns) {
          assert.match(error.message, pattern);
        }
        return true;
      },
    );
  };

  const mismatchedSlug = createCanonicalGenerated(
    'alpha',
    'MismatchedSlug',
  );
  mismatchedSlug.manifest = {...mismatchedSlug.manifest, slug: 'other'};
  assertInvalid(
    {alpha: mismatchedSlug},
    'alpha',
    [/manifest\.slug "other" does not match registry key "alpha"/],
  );

  const invalidDuration = createCanonicalGenerated(
    'alpha',
    'InvalidDuration',
    {
      scenes: [
        {
          id: 'bad',
          component: 'hook',
          slot: 'hook',
          title: 'Bad',
          durationInFrames: 0,
          props: {},
        },
      ],
    },
  );
  assertInvalid({alpha: invalidDuration}, 'alpha', [/durationInFrames/]);

  const mismatchedDuration = createCanonicalGenerated(
    'alpha',
    'MismatchedDuration',
    {durationInFrames: 999},
  );
  assertInvalid(
    {alpha: mismatchedDuration},
    'alpha',
    [/resolved timeline total 300 frames/],
  );

  const unknownComponent = createCanonicalGenerated(
    'alpha',
    'UnknownComponent',
    {
      scenes: [
        {
          id: 'bad',
          component: 'missing-component',
          slot: 'hook',
          title: 'Bad',
          durationInFrames: 150,
          props: {},
        },
      ],
    },
  );
  assertInvalid(
    {alpha: unknownComponent},
    'alpha',
    [/unregistered component "missing-component"/],
  );

  const unsupportedPlanKind = {
    ...createCanonicalGenerated('alpha', 'UnsupportedPlanKind'),
    planKind: 'unsupported',
  } as unknown as GeneratedProject;
  assertInvalid(
    {alpha: unsupportedPlanKind},
    'alpha',
    [/unsupported planKind/],
  );

  const localCollision = createCanonicalGenerated(
    'alpha',
    'LocalCollision',
    {localScenes: {hook: createComponent('CollidingHook')}},
  );
  assertInvalid(
    {alpha: localCollision},
    'alpha',
    [/local scene ID collision with reusable scene\(s\): hook/],
  );

  const unknownTemplate = createCanonicalGenerated(
    'alpha',
    'UnknownTemplate',
    {template: 'missing-template'},
  );
  assertInvalid(
    {alpha: unknownTemplate},
    'alpha',
    [/Unknown template "missing-template"/],
  );
});

test('handles unknown project and composition IDs with clear errors', () => {
  assert.equal(isProjectSlug('demo-explainer'), true);
  assert.equal(isProjectSlug('how-ai-works'), true);
  assert.equal(isProjectSlug('missing-project'), false);
  assert.throws(
    () => getProjectEntry('missing-project'),
    /Unknown project "missing-project"\. Registered projects: demo-explainer, how-ai-works/,
  );

  const byComposition = getProjectEntryByCompositionId('DemoExplainer');
  assert.equal(byComposition.manifest.slug, 'demo-explainer');
  assert.equal(byComposition, getProjectEntry('demo-explainer'));
  const aiByComposition = getProjectEntryByCompositionId('HowAiWorks');
  assert.equal(aiByComposition.manifest.slug, 'how-ai-works');
  assert.equal(aiByComposition, getProjectEntry('how-ai-works'));
  assert.throws(
    () => getProjectEntryByCompositionId('MissingComposition'),
    /Unknown composition ID "MissingComposition"\. Registered compositions: DemoExplainer, HowAiWorks/,
  );
});

test('preserves DemoExplainer compatibility and resolved timeline', () => {
  assert.deepEqual(Object.keys(projectRegistry), [
    'demo-explainer',
    'how-ai-works',
  ]);
  const entry = getProjectEntry('demo-explainer');

  assert.equal(entry.planKind, 'scenePlan');
  if (entry.planKind !== 'scenePlan') {
    return;
  }

  assert.equal(entry.manifest.slug, 'demo-explainer');
  assert.equal(entry.manifest.compositionId, 'DemoExplainer');
  assert.equal(entry.manifest.fps, 30);
  assert.equal(entry.manifest.width, 1920);
  assert.equal(entry.manifest.height, 1080);
  assert.equal(entry.manifest.durationInFrames, 810);
  assert.equal(entry.scenePlan.scenes.length, 4);
  assert.equal(getProjectDurationInFrames('demo-explainer'), 810);

  assert.equal(entry.resolvedPlan.source, 'scenePlan');
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.id),
    ['S01Hook', 'S02Problem', 'S03Solution', 'S04Cta'],
  );
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.durationInFrames),
    [150, 210, 300, 150],
  );
  assert.deepEqual(
    entry.resolvedPlan.scenes.map((scene) => scene.startFrame),
    [0, 150, 360, 660],
  );
  assert.equal(entry.resolvedPlan.totalDurationInFrames, 810);
  assert.equal(entry.resolvedPlan.durationSeconds, 27);
  assert.equal(entry.resolvedPlan.scenes[0]?.title, 'Hook');
  assert.equal(entry.resolvedPlan.scenes[3]?.title, 'Call to Action');
  assert.equal(entry.scenes, generatedProjects['demo-explainer'].scenes);
  for (const scene of entry.resolvedPlan.scenes) {
    assert.equal(typeof entry.components[scene.component], 'function');
  }

  const aiEntry = getProjectEntry('how-ai-works');
  assert.equal(aiEntry.planKind, 'script');
  if (aiEntry.planKind !== 'script') {
    return;
  }
  assert.equal(aiEntry.manifest.slug, 'how-ai-works');
  assert.equal(aiEntry.manifest.compositionId, 'HowAiWorks');
  assert.equal(aiEntry.manifest.template, 'explainer');
  assert.equal(aiEntry.manifest.style, 'cinematic-dark');
  assert.equal(aiEntry.manifest.fps, 30);
  assert.equal(aiEntry.manifest.width, 1920);
  assert.equal(aiEntry.manifest.height, 1080);
  assert.equal(aiEntry.manifest.durationInFrames, 870);
  assert.equal(getProjectDurationInFrames('how-ai-works'), 870);
  assert.deepEqual(
    aiEntry.resolvedPlan.scenes.map((scene) => scene.id),
    ['hook-1', 'problem-1', 'solution-1', 'proof-1', 'cta-1'],
  );
  assert.deepEqual(
    aiEntry.resolvedPlan.scenes.map((scene) => scene.durationInFrames),
    [150, 180, 210, 180, 150],
  );
  assert.deepEqual(
    aiEntry.resolvedPlan.scenes.map((scene) => scene.startFrame),
    [0, 150, 330, 540, 720],
  );
  assert.equal(aiEntry.resolvedPlan.totalDurationInFrames, 870);
  assert.equal(aiEntry.resolvedPlan.durationSeconds, 29);
  assert.equal(aiEntry.scenes, generatedProjects['how-ai-works'].scenes);
});

test('Root registers DemoExplainer and generated projects through the static runtime registry', () => {
  const tree = RemotionRoot({}) as ReactNode;
  const compositionProps = collectCompositionProps(tree);

  assert.equal(compositionProps.length, 3);
  const demoProps = compositionProps.find((props) => props.id === 'DemoExplainer');
  assert.ok(demoProps);
  assert.equal(demoProps.id, 'DemoExplainer');
  assert.equal(demoProps.durationInFrames, 810);
  assert.equal(demoProps.fps, 30);
  assert.equal(demoProps.width, 1920);
  assert.equal(demoProps.height, 1080);
  assert.deepEqual(demoProps.defaultProps, {projectSlug: 'demo-explainer'});

  const aiProps = compositionProps.find((props) => props.id === 'HowAiWorks');
  assert.ok(aiProps);
  assert.equal(aiProps.id, 'HowAiWorks');
  assert.equal(aiProps.durationInFrames, 870);
  assert.equal(aiProps.fps, 30);
  assert.equal(aiProps.width, 1920);
  assert.equal(aiProps.height, 1080);
  assert.deepEqual(aiProps.defaultProps, {projectSlug: 'how-ai-works'});

  const studioProps = compositionProps.find(
    (props) => props.id === 'StudioDocument',
  );
  assert.ok(studioProps);
  assert.equal(studioProps.id, 'StudioDocument');
  assert.equal(studioProps.fps, 30);
  assert.equal(studioProps.width, 1920);
  assert.equal(studioProps.height, 1080);
  assert.equal(
    (studioProps.defaultProps as {readonly projectSlug?: unknown}).projectSlug,
    'demo-explainer',
  );
});
