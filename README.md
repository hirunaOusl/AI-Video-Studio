# AI Video Studio

A reusable, code-based video production studio built with **Remotion**, **React**, **TypeScript**, and **FFmpeg**. The goal is a modular pipeline for AI-assisted script and scene planning, code-generated video scenes, preview, and MP4 export on a lightweight Windows 11 laptop.

> **Current status: Phase 2C-5 — AI draft generation, approval, and safe apply workflow.**
> AI can generate validated canonical script drafts from a brief, save them under `out/drafts/<slug>`, and require explicit inspection, approval, and a transaction-safe apply before creating `projects/<slug>` and updating the generated registry. The existing `demo-explainer` project remains visually unchanged.

## Stack

| Tool | Role |
|---|---|
| Remotion 4 | Programmatic video compositions and MP4 render |
| React 19 | Scene components |
| TypeScript 7 (strict) | Type-safe source and scripts |
| Ajv | JSON Schema validation of project data |
| tsx | Runs the TypeScript CLI scripts |
| FFmpeg 9.1 + FFprobe | Export compatibility pass and output verification |
| DeepSeek via OpenCode | OpenAI-compatible AI planning client configured through `opencode.json` (provider/model selection; API key from environment) |

## Prerequisites

- **Node.js 20 or newer** (verified on Node 26.14.0)
- **npm**
- **FFmpeg and FFprobe** — resolved in this order:
  1. `FFMPEG_PATH` / `FFPROBE_PATH` environment variables (full executable path, or a directory containing it)
  2. `PATH`
  3. Installed WinGet package location (e.g. `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg_...\ffmpeg-*-full_build\bin\`)
- **Git**

Live AI draft generation requires a configured provider/API key in `opencode.json`/environment and may involve paid provider services. Local rendering and export require no external fonts or media assets, and no npm package bundles FFmpeg.

## Getting Started

Dependencies are pinned in `package.json` and installed with:

```powershell
npm install
```

### Windows note

If PowerShell blocks `npm` with an execution-policy error for `npm.ps1`, use `npm.cmd` instead of `npm` for every command below.

### Environment check

```powershell
npm run doctor
```

`doctor` checks Node, npm, installed project dependencies, `opencode.json`, API-key **presence only** (never the value), and FFmpeg/FFprobe versions and locations. It exits non-zero if a failure is found; missing API keys are a warning in doctor, while AI draft generation requires the configured key at request time.

## Workflow Commands

| Command | Purpose |
|---|---|
| `npm run doctor` | Environment and dependency health check |
| `npm run sync` | Discover project folders, validate them, and deterministically regenerate `src/registry/projects.generated.ts` |
| `npm run sync -- --check` | Fail if the generated registry is stale, any project is invalid, or no valid projects exist; never writes files |
| `npm run sync -- --strict` | Strict validation during sync: fail if any project is invalid or no valid project exists |
| `npm run sync -- --quiet` | Suppress successful status messages while retaining errors and invalid-project diagnostics |
| `npm run validate -- [slug]` | Validate `project.json` plus canonical `script.json` or legacy `scene-plan.json` against JSON Schemas and semantic rules (slug defaults to `demo-explainer`) |
| `npm run timing -- [slug] [--check]` | Recalculate legacy scene `startFrame` values from durations and sync `project.durationInFrames`; `--check` reports drift without writing |
| `npm run generate-draft -- <slug> --brief-file <path> --title "<title>" [--template explainer] [--style cinematic-dark]` | Generate a validated AI script draft from a brief, build canonical project/script/draft files, and save exclusively to `out/drafts/<slug>` |
| `npm run inspect-draft -- <slug>` | Read-only inspection of a stored draft's canonical files, hashes, and `draftId` |
| `npm run approve-draft -- <slug> --draft-id <draftId>` | Record explicit approval for the inspected draft under `out/draft-approvals/<slug>.json` |
| `npm run apply-draft -- <slug> --draft-id <draftId> [--check]` | Verify approval and safely apply the draft into `projects/<slug>` and the generated registry; `--check` is read-only |
| `npm run preview -- [slug] [studio-flags]` | Validate, then launch Remotion Studio with all generated projects registered (select the desired composition in Studio; extra flags such as `--no-open --port 3100` are forwarded) |
| `npm run studio` | Launch Remotion Studio directly without validation |
| `npm run render -- <slug>` | Validate, then render `out/renders/<slug>.mp4` with Remotion at concurrency 2 |
| `npm run export -- <slug>` / `npm run export-mp4 -- <slug>` | Verify the rendered MP4 with FFprobe, then create `out/exports/<slug>.mp4` with `+faststart` |
| `npm run typecheck` | Strict TypeScript check covering `src/`, `projects/`, `scripts/`, `styles/`, `templates/`, and `remotion.config.ts` |

Typical flow for a project:

```powershell
npm run doctor
npm run sync -- --check
npm run timing -- demo-explainer --check
npm run validate -- demo-explainer
npm run preview -- demo-explainer
npm run render -- demo-explainer
npm run export -- demo-explainer
```

The composition is 1920×1080 at 30 fps, 810 frames (27 s). Rendering uses `out/renders/<slug>.mp4`; export writes `out/exports/<slug>.mp4`. Both folders are inside the gitignored `out/` directory.

### AI draft workflow

The AI workflow is explicit and fail-closed:

1. Generate a draft from an untrusted brief file using the configured `opencode.json` provider/model and the scene catalog/template/style constraints:

   ```powershell
   npm run generate-draft -- studio-intro --brief-file path/to/brief.md --title "Reusable Scenes, Repeatable Videos"
   ```

   The command defaults to template `explainer` and style `cinematic-dark`; `--template` and `--style` can be supplied explicitly and are validated against the registries. The brief is read-only input. Generation uses the existing bounded request → parse → validate → repair pipeline, builds canonical `project.json`, `script.json`, and `draft.json` files via `buildProjectDraft`, and saves them exclusively under `out/drafts/<slug>`. It prints the `draftId`, relative draft directory, and next commands. It never approves or applies a draft automatically.

   Generation refuses to overwrite an existing draft. If you need to regenerate the same slug, manually remove `out/drafts/<slug>` first (and any matching approval in `out/draft-approvals/<slug>.json`) after confirming no operation is using it. There is no automatic draft cleanup or deletion command.

2. Inspect the stored draft:

   ```powershell
   npm run inspect-draft -- studio-intro
   ```

3. Approve it explicitly with the inspected draft ID:

   ```powershell
   npm run approve-draft -- studio-intro --draft-id <draftId>
   ```

4. Check and apply the approved draft:

   ```powershell
   npm run apply-draft -- studio-intro --draft-id <draftId> --check
   npm run apply-draft -- studio-intro --draft-id <draftId>
   ```

   Apply uses a global lock, staging directory, journal/backup, registry compare-and-swap, rollback, and fresh verification. It rejects existing targets, slug/composition collisions, stale registries, and invalid projects; detected concurrent or uncertain state requires manual recovery and preserves evidence. After a successful apply, validate and render/export normally:

   ```powershell
   npm run validate -- studio-intro
   npm run preview -- studio-intro
   npm run render -- studio-intro
   npm run export -- studio-intro
   ```

   `preview` validates the requested slug and launches Remotion Studio with all generated projects registered; select the desired composition in Studio if it is not selected automatically. `render` targets the requested project's composition directly.

### Project synchronization and runtime registry

- Project folders live under `projects/<slug>/`. Node-side discovery reads `project.json`, validates the referenced canonical `script.json` or legacy `scene-plan.json`, and optionally loads a project-local `scenes/index.ts` exporting `sceneRegistry`.
- Invalid projects and duplicate `compositionId` collisions are reported and excluded from generated output. The browser runtime never imports discovery, validation, Ajv, or Node built-ins.
- `npm run sync` deterministically sorts projects by slug, generates stable import identifiers, and writes `src/registry/projects.generated.ts` atomically. `--check` compares source without importing the generated module.
- `src/registry/build-project-registry.ts` resolves both plan formats with the pure resolver, merges reusable scene components with local scenes, and builds `projectRegistry` from the generated static entries.
- `src/Root.tsx` registers a Remotion composition for every valid generated project using its manifest composition settings and resolved timeline.

After adding or changing a project folder, run `npm run sync` (then `npm run sync -- --check` in CI/verification) before previewing or rendering.

### Local Studio trust boundary

Project folders may contain executable local TypeScript scene modules (for example `projects/demo-explainer/scenes/index.ts`). Project discovery can dynamically import and execute `scenes/index.ts` when validating projects, and the local Studio server uses the same discovery path. Only run the Studio against trusted local project repositories. Binding the Studio server to `127.0.0.1` limits network exposure, but it does not sandbox or isolate local project code; project modules run with the Node.js process permissions and environment of the Studio server.

### Export behavior

- The rendered MP4 is probed with FFprobe before export.
- If the video stream is already H.264 with `yuv420p`, video is stream-copied (no quality loss, no unnecessary re-encode). Otherwise it is encoded with `libx264`, CRF 18, `yuv420p`.
- AAC audio (or no audio) is copied; other audio codecs are encoded to AAC 192k.
- Output always uses `-movflags +faststart`, is written to a temporary file first, verified with FFprobe, then moved to `out/exports/<slug>.mp4`.

## Project Layout

```text
AI-Video-Studio/
├── contracts/                  # JSON Schemas for project manifests, scripts, scene plans, and scene props
├── projects/
│   └── demo-explainer/         # Reference project (unchanged visual design)
│       ├── project.json        # Manifest: template, style, composition settings, duration, plan pointer
│       ├── brief.md            # Creative brief
│       ├── script.md           # Timed script for the four scenes
│       ├── scene-plan.json     # Scene data: order, timing, props, notes
│       └── scenes/             # Hand-authored scene components + local scene registry
├── scripts/
│   ├── lib/
│   │   ├── ai/                  # AI config/client, prompt/validation, draft model, storage, approval, and apply
│   │   ├── ffmpeg.ts           # FFmpeg/FFprobe resolution and verification
│   │   ├── project-discovery.ts # Node-only filesystem discovery and local scene loading
│   │   ├── project-files.ts    # Manifest-first plan loader and reusable scene catalog
│   │   ├── project-registry-generator.ts # Deterministic generated-registry source
│   │   ├── remotion-cli.ts     # Windows-safe Remotion CLI runner
│   │   └── validate-project.ts # Shared project validation loader/report
│   ├── doctor.ts               # Environment health check
│   ├── sync-projects.ts        # Deterministic registry sync CLI
│   ├── validate-project.ts     # Validation CLI
│   ├── recalc-timing.ts        # Deterministic timeline repair
│   ├── generate-draft.ts       # AI brief -> validated draft CLI
│   ├── inspect-draft.ts        # Read-only draft inspection CLI
│   ├── approve-draft.ts        # Explicit draft approval CLI
│   ├── apply-draft.ts          # Transaction-safe draft apply CLI
│   ├── preview.ts              # Validate + Remotion Studio
│   ├── render.ts               # Validate + Remotion MP4 render
│   └── export-mp4.ts           # FFprobe verify + FFmpeg compatibility export
├── src/
│   ├── index.ts                # Remotion entry point
│   ├── Root.tsx                # Registers compositions for all generated projects
│   ├── compositions/           # ProjectComposition: plays resolved scenes with transitions
│   ├── components/
│   │   ├── primitives/         # SceneShell, Eyebrow, SceneHeading, BodyCopy, AccentRule
│   │   ├── motion/             # Reveal, SceneTransition (Remotion-native)
│   │   └── scenes/             # Reusable scene component library
│   ├── lib/                    # theme, animation, timing, project-manifest, resolve-plan, validation
│   └── registry/               # styles.ts, templates.ts, scenes.ts, build-project-registry.ts,
│                               # projects.generated.ts, projects.ts
├── styles/cinematic-dark/      # STYLE_BLUEPRINT.md + design tokens
├── templates/explainer/        # TEMPLATE.md + manifest (proof beat optional)
├── out/                        # Gitignored runtime output: drafts, approvals, apply transaction state, renders, exports
├── remotion.config.ts          # Low-memory render defaults (JPEG frames, concurrency 2)
├── tsconfig.json               # Strict TypeScript config
└── package.json
```

## What Is Implemented

- Strict TypeScript configuration and Remotion render defaults (`jpeg` frames, concurrency 2, overwrite output).
- `cinematic-dark` design tokens consumed through a theme context by reusable primitives and motion components.
- `explainer` template manifest with five slots; `proof` is optional for short formats and folded into the solution scene in the demo.
- `demo-explainer` project with manifest, brief, timed script, scene plan, and four hand-authored scenes (150 + 210 + 300 + 150 = 810 frames).
- Reusable scene component library with strict per-scene props schemas, plus canonical `script.json` validation and deterministic plan resolution alongside legacy `scene-plan.json` support.
- Node-only filesystem project discovery, local scene loading, deterministic registry generation, and `npm run sync` with `--check`, `--strict`, and `--quiet`.
- Browser-safe runtime registry built from generated static entries; `ProjectComposition` plays resolved scenes in order with Remotion `<Sequence>` and a 12-frame fade transition, and `Root` registers every generated project.
- Doctor, sync, preview, render, export, timing recalculation, and validation CLI scripts.
- AI configuration/client foundation, prompt-injection-resistant script prompts, strict script output parsing/validation, and bounded repair loop.
- Deterministic canonical project draft model with slug/composition collision checks, fail-closed draft storage, explicit approval records, and transaction-safe draft apply with rollback and evidence retention.
- Local-first Studio server (`npm run studio-app`) with loopback-only security, project dashboard/workspace, Studio document sidecar editing with validation, autosave, recovery, and Undo/Redo.
- Studio-document-driven preview (`StudioComposition`) with safe read-only local image/audio serving and live updates from the editor; canonical preview remains available when no Studio document exists.
- Add Scene UI in the Studio editor: supports all 10 reusable scene types with contract-valid defaults, unique scene/clip IDs, insertion at the end of the primary unlocked video track (creating a new video track only when needed), automatic selection and playhead positioning, immediate timeline/preview updates, validation/revision/CAS integration, autosave, recovery, and Undo/Redo.
- Scene background color editing for all reusable scene types: optional six-digit hex `backgroundColor` props are validated in shared schemas/metadata, editable through a color picker/text control in the editor, persisted only in `studio.json`, and rendered consistently in Studio preview and Remotion MP4 exports through the shared `SceneShell`; scenes without the prop keep the original cinematic-dark default appearance.
- Scene entrance/exit animations (fade, slide, scale, zoom; frame-based duration, direction, easing, optional delay) and scene-to-scene transitions (none/cut, crossfade, fade through black, slide, wipe; plus legacy edge fade) with validated clip-boundary timing, locked-track protection, editor and timeline controls, shared preview/export motion calculations, and backward-compatible rendering for scenes without custom animation settings.
- Image asset discovery/picker, image fit/crop/position/scale controls, multi-track timeline editing (move/trim/split/delete/reorder/snap/tracks), overlays/layers editor, local image/audio asset import/replacement, and audio studio basics.
- Explicit Studio document initialization from canonical projects and explicit Publish/Apply to canonical `script.json`/`scene-plan.json` + `project.json` with backups and validation; canonical files are never changed automatically.
- Server-side AI draft workflow in the Studio UI (brief → validated script draft → storyboard inspection → explicit approve → explicit apply) using the existing provider configuration and existing `generate-draft`/`inspect-draft`/`approve-draft`/`apply-draft` storage/approval/apply engines; secrets stay server-side and AI never generates TSX.
- Studio Export & Render Job System: renders directly from the saved `studio.json` snapshot through a dedicated Remotion `StudioDocument` composition and FFmpeg H.264/yuv420p/faststart compatibility pipeline; supports 1080p/720p, 16:9/9:16/1:1, configurable 1–60 FPS, bounded single-job concurrency, progress, cancellation, retry, persistent export history under `out/studio-render-jobs/`, and completed MP4 downloads from `out/studio-exports/<slug>/`.
- Complete local project management in the Studio Dashboard and API: create validated canonical projects (title, slug, description, template/style, resolution, FPS), open workspaces, rename titles and slugs (rewriting canonical plans, Studio document asset paths, and moving local public assets), duplicate projects with independent project files, Studio documents, and local assets, and delete projects only after explicit slug confirmation. Mutations synchronize `src/registry/projects.generated.ts`, refresh the cached client bundle, keep backups under `out/studio-backups/projects/`, reject duplicate titles/slugs and unsafe paths or symlinks/junctions, and roll back/clean staging on failure. The Dashboard adds search, sorting, creation/update metadata, Studio-document status, and loading/empty/success/error/confirmation states.
- `generate-draft`, `inspect-draft`, `approve-draft`, and `apply-draft` CLIs.

## Not Yet Implemented

- Optional TTS UI and narration generation; the existing AI provider architecture remains the only approved path for future TTS.
- Advanced animation keyframe editors (position/scale/opacity keyframes); existing scene fades and Remotion scene animations remain active.
- Background image editing for scenes; scene backgrounds currently support local six-digit hex colors only (background images remain limited to image scenes and overlays).
- External fonts, waveform editing, and additional asset-management features beyond local image/audio import/replace. Studio overlays/audio remain in `studio.json`; canonical project formats do not yet represent them.
- Additional styles or templates.
- AI-generated project-local scene code (the current AI workflow generates validated canonical scripts using reusable scenes only).

## Notes

- `opencode.json` is local OpenCode tooling configuration and is left untouched.
- `TOKENROUTER_API_KEY` (or the environment variable configured for the selected provider in `opencode.json`) is available to OpenCode and is read by the AI client at request time for live generation; diagnostics check presence only and never print secret values.
- No GitHub remote operations are performed by the scripts.

### Optional Voiceover (TTS) and Image Generation Providers

- Local TTS: on Windows, the Studio server automatically detects installed `System.Speech` voices (`windows-sapi`) without downloads or API keys.
- Optional remote TTS (OpenAI-compatible `/audio/speech`): set server-side environment variables `STUDIO_TTS_BASE_URL` (HTTPS), `STUDIO_TTS_MODEL`, `STUDIO_TTS_VOICE` or `STUDIO_TTS_VOICES`, optional `STUDIO_TTS_LANGUAGES`, and `STUDIO_TTS_API_KEY`. Set `STUDIO_TTS_DISABLE_LOCAL=1` to disable local Windows speech.
- Optional remote image generation (OpenAI-compatible `/images/generations`, base64 JSON responses only): set server-side environment variables `STUDIO_IMAGE_BASE_URL` (HTTPS), `STUDIO_IMAGE_MODEL`, and `STUDIO_IMAGE_API_KEY`; optionally restrict capabilities with `STUDIO_IMAGE_SIZES` (for example `1024x1024,1536x1024`) and `STUDIO_IMAGE_FORMATS` (`png,jpg,webp`).
- Credentials are read only on the Node.js server and are never sent to browser code or logs. When no image provider is configured, the Image Studio shows a clear unavailable state while prompt editing, local prompt generation, image reuse, and manual Asset Manager imports remain functional. Existing text-only providers (including DeepSeek/TokenRouter configuration) are never assumed to support image generation.
- Remote provider requests enforce HTTPS/host/IP SSRF protections, reject redirects, and apply timeouts and response-size limits. Provider URLs are never persisted as scene or asset references.
