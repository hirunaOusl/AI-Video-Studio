import assert from 'node:assert/strict';
import {cpSync, mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  applyStudioAiDraft,
  approveStudioAiDraft,
  generateStudioAiDraft,
  inspectStudioAiDraft,
} from '../studio/server/ai-workflow';
import type {ScriptGenerationClient} from '../scripts/lib/ai/script-generation';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const createTempRoot = (t: {
  after: (callback: () => void) => void;
}): string => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-studio-ai-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  return tempRoot;
};

const createValidScript = (slug: string, title: string) => ({
  projectSlug: slug,
  title,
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
        support: 'A short supporting line.',
      },
    },
    {
      id: 'problem',
      component: 'statistics',
      slot: 'problem',
      title: 'Problem',
      durationInFrames: 180,
      props: {
        heading: 'By the numbers',
        stats: [
          {value: '3', label: 'Layers'},
          {value: '100%', label: 'Consistent'},
        ],
      },
    },
    {
      id: 'solution',
      component: 'comparison',
      slot: 'solution',
      title: 'Solution',
      durationInFrames: 240,
      props: {
        heading: 'Manual vs reusable',
        left: {label: 'Manual', title: 'Before', points: ['One', 'Two']},
        right: {label: 'Reusable', title: 'After', points: ['Three', 'Four']},
      },
    },
    {
      id: 'cta',
      component: 'cta',
      slot: 'cta',
      title: 'CTA',
      durationInFrames: 150,
      props: {
        eyebrow: 'Takeaway',
        headline: 'Build once.',
        support: 'Reuse everywhere.',
        action: 'Start now',
      },
    },
  ],
});

test('Studio AI workflow generates drafts, inspects, approves, and validates apply requests', async (t) => {
  const tempRoot = createTempRoot(t);
  const client: ScriptGenerationClient = {
    createChatCompletion: async () => ({
      content: JSON.stringify(createValidScript('ai-studio-demo', 'AI Studio Demo')),
    }),
  };
  const generated = await generateStudioAiDraft(
    tempRoot,
    {},
    {
      slug: 'ai-studio-demo',
      title: 'AI Studio Demo',
      brief: 'Explain reusable video scenes.',
    },
    {client},
  );
  assert.equal(generated.valid, true);
  if (!generated.valid) {
    return;
  }
  assert.equal(generated.summary.sceneCount, 4);
  assert.equal(generated.summary.scenes[0]?.component, 'hook');

  const inspected = inspectStudioAiDraft(tempRoot, 'ai-studio-demo');
  assert.equal(inspected.valid, true);
  if (inspected.valid) {
    assert.equal(inspected.summary.draftId, generated.draftId);
  }

  const approved = approveStudioAiDraft(tempRoot, 'ai-studio-demo', {
    draftId: generated.draftId,
  });
  assert.equal(approved.valid, true);
  if (approved.valid) {
    assert.match(approved.approvalRelativePath, /out\/draft-approvals/);
  }

  const check = await applyStudioAiDraft(tempRoot, 'ai-studio-demo', {
    draftId: generated.draftId,
    check: true,
  });
  assert.equal(check.valid, false);
  if (!check.valid) {
    assert.equal(check.applied, false);
    assert.ok(check.errors.length > 0);
  }

  const invalid = await generateStudioAiDraft(tempRoot, {}, {
    slug: 'Bad_Slug',
    title: 'X',
    brief: 'Brief',
  });
  assert.equal(invalid.valid, false);
  const invalidInspect = inspectStudioAiDraft(tempRoot, 'missing-draft');
  assert.equal(invalidInspect.valid, false);
});
