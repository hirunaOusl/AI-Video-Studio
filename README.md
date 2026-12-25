# AI Video Studio

A reusable, code-based video production studio built with **Remotion**, **React**, **TypeScript**, and **FFmpeg**. The goal is a modular pipeline for AI-assisted script and scene planning, code-generated video scenes, preview, and MP4 export on a lightweight Windows 11 laptop.

> **Current status: Phase 2A — Deterministic Workflow & Reproducible Rendering.**
> The existing `demo-explainer` project (hand-authored scenes, `cinematic-dark` style, `explainer` template) is unchanged visually and can now be validated, previewed, rendered, and exported through repeatable CLI scripts. AI automation and reusable scene migration are not implemented yet.

## Stack

| Tool | Role |
|---|---|
| Remotion 4 | Programmatic video compositions and MP4 render |
| React 19 | Scene components |
| TypeScript 7 (strict) | Type-safe source and scripts |
| Ajv | JSON Schema validation of project data |
| tsx | Runs the TypeScript CLI scripts |
| FFmpeg 9.1 + FFprobe | Export compatibility pass and output verification |
| DeepSeek via OpenCode | AI-assisted planning and code generation (planned; not added yet) |

## Prerequisites

- **Node.js 20 or newer** (verified on Node 26.14.0)
- **npm**
- **FFmpeg and FFprobe** — resolved in this order:
  1. `FFMPEG_PATH` / `FFPROBE_PATH` environment variables (full executable path, or a directory containing it)
  2. `PATH`
  3. Installed WinGet package location (e.g. `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg_...\ffmpeg-*-full_build\bin\`)
- **Git**

No external fonts, media assets, or paid services are required. No npm package bundles FFmpeg.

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

`doctor` checks Node, npm, installed project dependencies, `opencode.json`, API-key **presence only** (never the value), and FFmpeg/FFprobe versions and locations. It exits non-zero if a failure is found; missing API keys are a warning because Phase 2A does not call AI.

## Workflow Commands

| Command | Purpose |
|---|---|
| `npm run doctor` | Environment and dependency health check |
| `npm run validate -- [slug]` | Validate `project.json` + `scene-plan.json` against JSON Schemas and semantic rules (slug defaults to `demo-explainer`) |
| `npm run timing -- [slug] [--check]` | Recalculate scene `startFrame` values from durations and sync `project.durationInFrames`; `--check` reports drift without writing |
| `npm run preview -- [slug] [studio-flags]` | Validate, then launch Remotion Studio (extra flags such as `--no-open --port 3100` are forwarded) |
| `npm run studio` | Launch Remotion Studio directly without validation |
| `npm run render -- <slug>` | Validate, then render `out/renders/<slug>.mp4` with Remotion at concurrency 2 |
| `npm run export -- <slug>` | Verify the rendered MP4 with FFprobe, then create `out/exports/<slug>.mp4` with `+faststart` |
| `npm run typecheck` | Strict TypeScript check covering `src/`, `projects/`, `scripts/`, `styles/`, `templates/`, and `remotion.config.ts` |

Typical flow for a project:

```powershell
npm run doctor
npm run timing -- demo-explainer --check
npm run validate -- demo-explainer
npm run preview -- demo-explainer
npm run render -- demo-explainer
npm run export -- demo-explainer
```

The composition is 1920×1080 at 30 fps, 810 frames (27 s). Rendering uses `out/renders/<slug>.mp4`; export writes `out/exports/<slug>.mp4`. Both folders are inside the gitignored `out/` directory.

### Export behavior

- The rendered MP4 is probed with FFprobe before export.
- If the video stream is already H.264 with `yuv420p`, video is stream-copied (no quality loss, no unnecessary re-encode). Otherwise it is encoded with `libx264`, CRF 18, `yuv420p`.
- AAC audio (or no audio) is copied; other audio codecs are encoded to AAC 192k.
- Output always uses `-movflags +faststart`, is written to a temporary file first, verified with FFprobe, then moved to `out/exports/<slug>.mp4`.

## Project Layout

```text
AI-Video-Studio/
├── contracts/                  # JSON Schemas for project.json and scene-plan.json
├── projects/demo-explainer/    # Reference project (unchanged visual design)
│   ├── project.json            # Manifest: template, style, composition settings, duration
│   ├── brief.md                # Creative brief
│   ├── script.md               # Timed script for the four scenes
│   ├── scene-plan.json         # Scene data: order, timing, props, notes
│   └── scenes/                 # Hand-authored scene components + scene registry
├── scripts/
│   ├── lib/
│   │   ├── ffmpeg.ts           # FFmpeg/FFprobe resolution and verification
│   │   ├── remotion-cli.ts     # Windows-safe Remotion CLI runner
│   │   └── validate-project.ts # Shared project validation loader/report
│   ├── doctor.ts               # Environment health check
│   ├── validate-project.ts     # Validation CLI
│   ├── recalc-timing.ts        # Deterministic timeline repair
│   ├── preview.ts              # Validate + Remotion Studio
│   ├── render.ts               # Validate + Remotion MP4 render
│   └── export-mp4.ts           # FFprobe verify + FFmpeg compatibility export
├── src/
│   ├── index.ts                # Remotion entry point
│   ├── Root.tsx                # Registers DemoExplainer
│   ├── compositions/           # ProjectComposition: plays scenes in order with transitions
│   ├── components/
│   │   ├── primitives/         # SceneShell, Eyebrow, SceneHeading, BodyCopy, AccentRule
│   │   └── motion/             # Reveal, SceneTransition (Remotion-native)
│   ├── lib/                    # theme.ts, animation.ts, validate.ts
│   └── registry/               # styles.ts, templates.ts, projects.ts
├── styles/cinematic-dark/      # STYLE_BLUEPRINT.md + design tokens
├── templates/explainer/        # TEMPLATE.md + manifest (proof beat optional)
├── out/                        # Renders/exports (gitignored, generated at runtime)
├── remotion.config.ts          # Low-memory render defaults (JPEG frames, concurrency 2)
├── tsconfig.json               # Strict TypeScript config
└── package.json
```

## What Is Implemented

- Strict TypeScript configuration and Remotion render defaults (`jpeg` frames, concurrency 2, overwrite output).
- `cinematic-dark` design tokens consumed through a theme context by reusable primitives and motion components.
- `explainer` template manifest with five slots; `proof` is optional for short formats and folded into the solution scene in the demo.
- `demo-explainer` project with manifest, brief, timed script, scene plan, and four hand-authored scenes (150 + 210 + 300 + 150 = 810 frames).
- `ProjectComposition` plays scenes in plan order with Remotion `<Sequence>` and a 12-frame fade transition.
- Project/style/template/scene registries and strict JSON Schema + semantic validation.
- Doctor, preview, render, export, timing recalculation, and validation CLI scripts.

## Not Yet Implemented

- AI automation (`.opencode/` agents/commands/skills, `AGENTS.md`, script schema/generation).
- Reusable scene component library and per-scene prop validation.
- Multi-project generated registry (currently `demo-explainer` is the only registered project).
- Audio, external fonts, and `public/` asset folders.
- Additional styles or templates.

## Notes

- `opencode.json` is local OpenCode tooling configuration and is left untouched by Phase 2A.
- `TOKENROUTER_API_KEY` is read from the environment only by OpenCode; scripts check presence as a boolean and never print secrets.
- No GitHub remote operations are performed by the scripts.
