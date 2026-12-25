# AI Video Studio

A reusable, code-based video production studio built with **Remotion**, **React**, **TypeScript**, and **FFmpeg**. The goal is a modular pipeline for AI-assisted script and scene planning, code-generated video scenes, preview, and MP4 export on a lightweight Windows 11 laptop.

> **Current status: Phase 1B — Project Data and Scene Architecture.**
> The `demo-explainer` project is wired end to end: manifest, brief, script, scene plan,
> four hand-authored scenes, registries, and schema validation. Remotion Studio preview
> works. MP4 rendering/export and AI automation are not implemented yet.

## Stack

| Tool | Role |
|---|---|
| Remotion 4 | Programmatic video compositions |
| React 19 | Scene components |
| TypeScript 7 (strict) | Type-safe source |
| Ajv | JSON Schema validation of project data |
| FFmpeg | Post-render MP4 export (planned, not yet wired up) |
| DeepSeek via OpenCode | AI-assisted planning and code generation (planned, not yet added) |

## Prerequisites

- **Node.js 20 or newer** (verified on Node 26.14.0)
- **npm**
- **FFmpeg and FFprobe** on `PATH` — required later for MP4 export; not needed for preview, validation, or type checking
- **Git**

No external fonts, media assets, or paid services are required for this phase.

## Getting Started

Dependencies are pinned in `package.json` and installed with:

```powershell
npm install
```

Available scripts:

| Command | Purpose |
|---|---|
| `npm run studio` | Opens Remotion Studio with the `DemoExplainer` composition (1920×1080, 30 fps, 810 frames / 27 s). The first run downloads Remotion's headless browser and may take a moment. |
| `npm run validate` | Validates `projects/demo-explainer/project.json` and `scene-plan.json` against the JSON Schemas and checks timeline, duration, component mapping, and template slots. |
| `npm run typecheck` | Runs the TypeScript compiler in strict mode, covering `src/`, `projects/`, `scripts/`, `styles/`, `templates/`, and `remotion.config.ts`. |

### Windows note

If PowerShell blocks `npm` with an execution-policy error for `npm.ps1`, use `npm.cmd` instead:

```powershell
npm.cmd install
npm.cmd run validate
npm.cmd run typecheck
npm.cmd run studio
```

## Project Layout

```text
AI-Video-Studio/
├── contracts/                  # JSON Schemas for project.json and scene-plan.json
├── projects/demo-explainer/    # Reference project
│   ├── project.json            # Manifest: template, style, composition settings, duration
│   ├── brief.md                # Creative brief
│   ├── script.md               # Timed script for the four scenes
│   ├── scene-plan.json         # Scene data: order, timing, props, notes
│   └── scenes/                 # Hand-authored scene components + scene registry
├── scripts/
│   └── validate-project.ts     # Schema + semantic validation CLI
├── src/
│   ├── index.ts                # Remotion entry point
│   ├── Root.tsx                # Registers DemoExplainer from the project registry
│   ├── compositions/           # ProjectComposition: plays scenes in order with transitions
│   ├── components/
│   │   ├── primitives/         # SceneShell, Eyebrow, SceneHeading, BodyCopy, AccentRule
│   │   └── motion/             # Reveal, SceneTransition (Remotion-native)
│   ├── lib/                    # theme.ts, animation.ts, validate.ts
│   └── registry/               # styles.ts, templates.ts, projects.ts
├── styles/cinematic-dark/      # STYLE_BLUEPRINT.md + design tokens
├── templates/explainer/        # TEMPLATE.md + manifest (proof beat optional)
├── remotion.config.ts          # Low-memory render defaults
├── tsconfig.json               # Strict TypeScript config
└── package.json
```

## What Is Implemented

- Strict TypeScript configuration and Remotion render defaults (`jpeg` frames, concurrency 2, overwrite output).
- `cinematic-dark` design tokens consumed through a theme context (`src/lib/theme.ts`) by reusable primitives and motion components.
- `explainer` template manifest with five slots; `proof` is optional for short formats and folded into the solution scene in the demo.
- `demo-explainer` project with a manifest, brief, timed script, and four scenes:
  - `S01Hook` — 150 frames
  - `S02Problem` — 210 frames
  - `S03Solution` — 300 frames (includes the folded proof line)
  - `S04Cta` — 150 frames
- `ProjectComposition` plays scenes in plan order with Remotion `<Sequence>` and a 12-frame fade-in/fade-out `SceneTransition`.
- Composition duration is calculated from the sum of scene durations (`getProjectDurationInFrames`) and checked against `project.json`.
- Project, style, template, and scene registries.
- Validation script: JSON Schema (Ajv) checks plus cross-file consistency and timeline checks.

## Not Yet Implemented

- Preview, render, and FFmpeg export scripts (no MP4 rendering yet).
- Audio, fonts, and `public/` asset folders.
- AI automation (`.opencode/`, agents, commands, `AGENTS.md`).
- Additional styles or templates.

## Notes

- `opencode.json` is local OpenCode tooling configuration and is left untouched.
- No GitHub remote is configured and nothing is pushed.
