import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  initializeStudioDocument,
  publishStudioDocument,
} from '../studio/server/studio-publish';
import {startStudioServer, type StudioServer} from '../studio/server/server';
import {
  readStudioDocument,
  writeStudioDocument,
} from '../studio/server/studio-store';
import type {StudioDocumentContent} from '../studio/shared/studio-document';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const SLUG = 'publish-fixture';

const writeFile = async (filePath: string, content: string): Promise<void> => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, content, 'utf8');
};

const createFixtureRoot = async (t: {
  after: (callback: () => void) => void;
}): Promise<string> => {
  const tempRoot = mkdtempSync(
    path.join(os.tmpdir(), 'ai-video-studio-publish-'),
  );
  t.after(() => rmSync(tempRoot, {recursive: true, force: true}));
  cpSync(path.join(repoRoot, 'contracts'), path.join(tempRoot, 'contracts'), {
    recursive: true,
  });
  const projectDir = path.join(tempRoot, 'projects', SLUG);
  await writeFile(
    path.join(projectDir, 'project.json'),
    `${JSON.stringify(
      {
        slug: SLUG,
        title: 'Publish Fixture',
        template: 'explainer',
        style: 'cinematic-dark',
        compositionId: 'PublishFixture',
        fps: 30,
        width: 1920,
        height: 1080,
        aspectRatio: '16:9',
        durationInFrames: 720,
        script: 'script.json',
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(projectDir, 'script.json'),
    `${JSON.stringify(
      {
        projectSlug: SLUG,
        title: 'Publish Fixture',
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
              eyebrow: 'EYEBROW',
              headline: 'Original headline',
              support: 'Original support line',
            },
          },
          {
            id: 'problem',
            component: 'statistics',
            slot: 'problem',
            title: 'Problem',
            durationInFrames: 180,
            props: {
              heading: 'Problem stats',
              stats: [
                {value: '1', label: 'One'},
                {value: '2', label: 'Two'},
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
              heading: 'Solution comparison',
              left: {label: 'A', title: 'Before', points: ['One', 'Two']},
              right: {label: 'B', title: 'After', points: ['Three', 'Four']},
            },
          },
          {
            id: 'cta',
            component: 'cta',
            slot: 'cta',
            title: 'CTA',
            durationInFrames: 150,
            props: {
              eyebrow: 'EYEBROW',
              headline: 'Original CTA',
              support: 'Original CTA support',
              action: 'Act now',
            },
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  return tempRoot;
};

const contentWithoutRevision = (
  content: StudioDocumentContent & {readonly revision?: number},
): StudioDocumentContent => {
  return {
    schemaVersion: content.schemaVersion,
    kind: content.kind,
    projectSlug: content.projectSlug,
    durationInFrames: content.durationInFrames,
    scenes: content.scenes,
    tracks: content.tracks,
    clips: content.clips,
    overlays: content.overlays,
    transitions: content.transitions,
    audio: content.audio,
  };
};

test('initializeStudioDocument creates a Studio sidecar from canonical scenes', async (t) => {
  const tempRoot = await createFixtureRoot(t);
  const initialized = await initializeStudioDocument(tempRoot, SLUG);
  assert.equal(initialized.ok, true);
  if (!initialized.ok) {
    return;
  }
  assert.equal(initialized.created, true);
  assert.equal(initialized.document.scenes.length, 4);
  assert.equal(initialized.document.tracks[0]?.kind, 'video');
  assert.equal(initialized.document.clips.length, 4);
  assert.equal(initialized.document.clips[0]?.refId, 'hook');
  assert.equal(initialized.document.clips[1]?.startFrame, 150);
  assert.equal(initialized.document.durationInFrames, 720);
  assert.equal(
    existsSync(path.join(tempRoot, 'projects', SLUG, 'studio.json')),
    true,
  );

  const duplicate = await initializeStudioDocument(tempRoot, SLUG);
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) {
    assert.equal(duplicate.code, 'REVISION_CONFLICT');
  }
});

test('publishStudioDocument updates canonical script/project files with backup and validation', async (t) => {
  const tempRoot = await createFixtureRoot(t);
  const initialized = await initializeStudioDocument(tempRoot, SLUG);
  assert.equal(initialized.ok, true);
  const read = await readStudioDocument(tempRoot, SLUG);
  assert.equal(read.ok, true);
  if (!read.ok || read.snapshot.document === null) {
    return;
  }
  const content = contentWithoutRevision(read.snapshot.document);
  const updatedContent: StudioDocumentContent = {
    ...content,
    scenes: content.scenes.map((scene) =>
      scene.id === 'hook'
        ? {
            ...scene,
            title: 'Published Hook',
            props: {
              ...scene.props,
              headline: 'Published headline',
            },
          }
        : scene,
    ),
  };
  const saved = await writeStudioDocument({
    rootDir: tempRoot,
    slug: SLUG,
    content: updatedContent,
    expectedRevision: read.snapshot.revision,
    ...(read.snapshot.hash !== null ? {expectedHash: read.snapshot.hash} : {}),
  });
  assert.equal(saved.ok, true);

  const published = await publishStudioDocument(tempRoot, SLUG);
  assert.equal(published.ok, true);
  if (!published.ok) {
    return;
  }
  assert.equal(published.response.planKind, 'script');
  assert.deepEqual(published.response.updatedFiles, [
    `projects/${SLUG}/script.json`,
    `projects/${SLUG}/project.json`,
  ]);
  assert.equal(published.response.warnings.length, 0);
  assert.equal(
    existsSync(path.join(tempRoot, published.response.backupPath)),
    true,
  );
  const script = JSON.parse(
    readFileSync(path.join(tempRoot, 'projects', SLUG, 'script.json'), 'utf8'),
  ) as {scenes: Array<{title: string; props: Record<string, unknown>}>};
  assert.equal(script.scenes[0]?.title, 'Published Hook');
  assert.equal(script.scenes[0]?.props.headline, 'Published headline');
  const project = JSON.parse(
    readFileSync(path.join(tempRoot, 'projects', SLUG, 'project.json'), 'utf8'),
  ) as {durationInFrames: number};
  assert.equal(project.durationInFrames, 720);
});

test('publishStudioDocument rejects non-contiguous timeline edits and leaves files unchanged', async (t) => {
  const tempRoot = await createFixtureRoot(t);
  const initialized = await initializeStudioDocument(tempRoot, SLUG);
  assert.equal(initialized.ok, true);
  const read = await readStudioDocument(tempRoot, SLUG);
  assert.equal(read.ok, true);
  if (!read.ok || read.snapshot.document === null) {
    return;
  }
  const content = contentWithoutRevision(read.snapshot.document);
  const movedContent: StudioDocumentContent = {
    ...content,
    clips: content.clips.map((clip, index) =>
      index === 0 ? {...clip, startFrame: 10, durationInFrames: 120} : clip,
    ),
  };
  const saved = await writeStudioDocument({
    rootDir: tempRoot,
    slug: SLUG,
    content: movedContent,
    expectedRevision: read.snapshot.revision,
    ...(read.snapshot.hash !== null ? {expectedHash: read.snapshot.hash} : {}),
  });
  assert.equal(saved.ok, true);
  const scriptBefore = readFileSync(
    path.join(tempRoot, 'projects', SLUG, 'script.json'),
    'utf8',
  );
  const published = await publishStudioDocument(tempRoot, SLUG);
  assert.equal(published.ok, false);
  if (!published.ok) {
    assert.equal(published.code, 'STUDIO_PUBLISH_TIMELINE_UNSUPPORTED');
  }
  assert.equal(
    readFileSync(path.join(tempRoot, 'projects', SLUG, 'script.json'), 'utf8'),
    scriptBefore,
  );
});

const request = (
  server: StudioServer,
  requestPath: string,
  method = 'GET',
): Promise<{status: number; headers: http.IncomingHttpHeaders; body: string}> => {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.port,
        path: requestPath,
        method,
        headers: {Connection: 'close'},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
};

test('Studio initialize and publish HTTP endpoints require POST and explicit actions', async (t) => {
  const tempRoot = await createFixtureRoot(t);
  const server = await startStudioServer({
    rootDir: tempRoot,
    port: 0,
    clientBundle: {js: '', css: ''},
  });
  t.after(async () => {
    await server.close();
  });

  const getInitialize = await request(
    server,
    `/api/projects/${SLUG}/studio-document/initialize`,
  );
  assert.equal(getInitialize.status, 405);
  assert.equal(getInitialize.headers.allow, 'POST');

  const initialize = await request(
    server,
    `/api/projects/${SLUG}/studio-document/initialize`,
    'POST',
  );
  assert.equal(initialize.status, 200);
  assert.equal(JSON.parse(initialize.body).created, true);

  const getPublish = await request(server, `/api/projects/${SLUG}/publish`);
  assert.equal(getPublish.status, 405);
  assert.equal(getPublish.headers.allow, 'POST');

  const publish = await request(
    server,
    `/api/projects/${SLUG}/publish`,
    'POST',
  );
  assert.equal(publish.status, 200);
  const payload = JSON.parse(publish.body) as {
    planKind: string;
    updatedFiles: string[];
  };
  assert.equal(payload.planKind, 'script');
  assert.deepEqual(payload.updatedFiles, [
    `projects/${SLUG}/script.json`,
    `projects/${SLUG}/project.json`,
  ]);
});
