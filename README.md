# AI Video Studio

A reusable, code-based video production studio built with **Remotion**, **React**, **TypeScript**, and **FFmpeg**. The goal is a modular pipeline for AI-assisted script and scene planning, code-generated video scenes, preview, and MP4 export on a lightweight Windows 11 laptop.

> **Current status: Phase 1A — Project Foundation.**
> The Remotion project compiles and a foundation status composition exists so the toolchain can be verified.
> No video projects, scene pipeline, contract validation, or export scripts are implemented yet.

## Stack

| Tool | Role |
|---|---|
| Remotion 4 | Programmatic video compositions |
| React 19 | Scene components |
| TypeScript 7 (strict) | Type-safe source |
| FFmpeg | Post-render MP4 export (planned, not yet wired up) |
| DeepSeek via OpenCode | AI-assisted planning and code generation (planned, not yet added) |

## Prerequisites

- **Node.js 20 or newer** (verified on Node 26.14.0)
- **npm**
- **FFmpeg and FFprobe** on `PATH` — required later for MP4 export; not needed for preview or type checking
- **Git** (optional until version control is initialized)

No external fonts, media assets, or paid services are required for this phase.

## Getting Started

Dependencies are pinned in `package.json` and installed with:

```powershell
npm install
```

Available scripts:

| Command | Purpose |
|---|---|
| `npm run studio` | Opens Remotion Studio with the foundation composition (`StudioFoundation`). The first run downloads Remotion's headless browser and may take a moment. |
| `npm run typecheck` | Runs the TypeScript compiler in strict mode with no emit. |

### Windows note

If PowerShell blocks `npm` with an execution-policy error for `npm.ps1`, use `npm.cmd` instead:

```powershell
npm.cmd install
npm.cmd run typecheck
npm.cmd run studio
```

## Project Layout

```text
AI-Video-Studio/
├── contracts/                  # JSON Schemas for project.json and scene-plan.json
├── src/
│   ├── index.ts                # Remotion entry point
│   ├── Root.tsx                # Composition registration (StudioFoundation only)
│   ├── compositions/           # ProjectComposition shell
│   ├── components/             # primitives/ and motion/ (empty in Phase 1A)
│   ├── lib/                    # Shared helpers (empty in Phase 1A)
│   └── registry/               # Project/style/template registries (empty in Phase 1A)
├── styles/cinematic-dark/      # STYLE_BLUEPRINT.md + design tokens
├── templates/explainer/        # TEMPLATE.md + manifest
├── remotion.config.ts          # Low-memory render defaults
├── tsconfig.json               # Strict TypeScript config
└── package.json
```

## What Is Implemented

- Strict TypeScript configuration and Remotion render defaults (`jpeg` frames, concurrency 2, overwrite output).
- A foundation composition, `StudioFoundation`, that renders a status card using the `cinematic-dark` tokens.
- Initial contracts: `project.schema.json` and `scene-plan.schema.json`.
- Initial style (`cinematic-dark`) and template (`explainer`) documentation with typed tokens and manifest.

## Not Yet Implemented

- Demo project and real video scenes (`projects/`).
- Project/style/template registries and scene playback in `ProjectComposition`.
- Validation, preview, render, and FFmpeg export scripts.
- Audio, fonts, and asset folders.
- AI automation (`.opencode/`, agents, commands, `AGENTS.md`).
- Additional styles or templates.

## Notes

- `opencode.json` is local OpenCode tooling configuration and is left untouched.
- No GitHub remote is configured and nothing is pushed.
