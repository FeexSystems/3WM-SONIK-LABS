# 3WM SONIK — Claude Code Project Guide

## Scope

3WM SONIK is a hybrid React/Vite frontend, Express API, Firebase/Supabase backend, Electron desktop shell, and native audio/DSP project.

The repository includes implemented code, partial integrations, simulations, archived patch scripts, and architecture specifications. Do not assume that README or architecture claims represent verified production behavior.

## Verified commands

```bash
npm ci --ignore-scripts
npm run type-check
npm run build
npm run desktop:build
npx vitest run
npx vitest run --coverage
npm run test:e2e
```

`npm run dev` starts the Vite client and Express server together. Vite uses port 3000; the local API uses port 3001.

For Firebase Functions, run commands from `functions/` after its package lock is synchronized with `package.json`. The current Functions lockfile is stale, so a clean `npm ci` there currently fails.

## Current repository health

- TypeScript type-check passes.
- Root production build passes with Node-module externalization and large-chunk warnings.
- Electron desktop TypeScript build passes.
- Root dependency installation passes, but `npm audit` reports substantial vulnerabilities; review before production releases.
- Lint currently fails with thousands of errors because ESLint scans files outside the effective TypeScript project boundary and because of existing type-safety and style violations.
- Unit tests currently have substantial failures; do not describe the full suite as passing without rerunning it.
- The current `npm run test:coverage` script omits `--run` and can remain in Vitest watch mode. Use `npx vitest run --coverage` for non-interactive coverage runs.
- The live audio WebSocket in `server.ts` currently contains a simulation/echo path rather than a verified Gemini Live production bridge.
- Frontend bundles contain large `agents` and `components` chunks that exceed the configured 500 kB warning threshold.

## Project structure

- `src/` — React application, audio engine, agents, services, routes, middleware, UI, and tests.
- `desktop/` — Electron main and preload processes.
- `native/` — C++ audio engine and plugin-host sources.
- `native_dsp/` — native DSP tooling and source.
- `functions/` — Firebase Functions package with its own `package.json` and lockfile.
- `supabase/` — Supabase migrations and Edge Functions; these are not included in the root TypeScript project.
- `e2e/` — Playwright end-to-end tests.
- `docs/` — architecture, API, audio, integration, and archived audit documentation.
- `scripts/archive/` — historical patch and repair scripts; do not use or modify unless specifically requested.

## Local development topology

- Vite frontend: `http://localhost:3000`
- Express API: `http://localhost:3001` in local development
- Production server: uses `PORT` from the environment; the Dockerfile defaults to port 8080
- `npm run dev` launches both frontend and API through `concurrently`
- API requests from Vite are proxied through `/api` to port 3001

Copy `.env.example` to `.env` and fill only the values required for the workflow being tested. Do not commit `.env` or credentials.

## Client/server isolation

Do not import server-only packages into browser code. This includes:

- `firebase-admin`
- `express`
- `winston`
- `ioredis`
- `pg`
- `stripe`
- `fs`
- `child_process`
- server-oriented Pinecone modules

Dynamic imports of server-only modules can still be statically analyzed and bundled by Vite. Keep provider clients, secrets, database administration, filesystem access, and payment secrets on the server side.

The Vite build currently reports Node-only Pinecone modules such as `fs`, `path`, and `stream` being externalized for browser compatibility. Treat new occurrences as a client/server boundary regression.

## Environment and secrets

Never add predictable fallback values for JWT, session, encryption, payment, or provider secrets. Production must provide secrets through deployment configuration.

In particular:

- Do not use default JWT or session secrets in production.
- Do not expose service keys, admin credentials, private keys, payment secrets, or provider tokens through `VITE_*` variables.
- Keep `ALLOW_DEV_AUTH_BYPASS` disabled outside local development.
- Mock external AI, database, payment, Redis, Pinecone, storage, and audio services in tests.
- Use `.env.example` as the source of documented environment variable names.

## Testing

Use `npx vitest run` for non-interactive unit execution and `npx vitest run --coverage` for coverage. Do not rely on the current `npm run test:coverage` script for automation until it includes `--run`.

Keep tests independent of:

- developer-specific Windows paths
- local browser caches
- unconfigured external API keys
- live payment or AI services
- Redis, Firebase, Supabase, or Pinecone instances unless the test explicitly provides a controlled integration environment

Replace deprecated Vitest `done()` callback patterns with promise-based or `async` tests. Keep the active Vitest setup in `src/test/setup.ts`; `src/setupTests.ts` is legacy reference material.

Playwright requires installed browsers. Use the repository's CI installation command when needed:

```bash
npx playwright install --with-deps
```

Treat `dist/`, coverage output, Playwright reports, and `test-results/` as generated artifacts. Do not add generated test results to commits.

## Build and release checks

Before considering a change complete, run the checks relevant to the modified subsystem:

```bash
npm run type-check
npm run build
npm run desktop:build
npx vitest run
```

Run `npm run lint` as a diagnostic and quality gate, but expect existing failures until the ESLint project boundaries and reported violations are repaired.

If changing Firebase Functions, also run from the Functions package:

```bash
cd functions
npm ci
npm run build
```

If changing native C++ or DSP code, inspect the relevant `CMakeLists.txt` or native toolchain documentation before claiming that the native component has been built. The root web and desktop TypeScript builds do not compile every native target.

## Documentation discipline

Keep documentation aligned with verified implementation. Clearly label capabilities as implemented, partial, simulated, or planned. In particular, verify claims concerning:

- Gemini Live audio streaming
- native ASIO/WASAPI/CoreAudio support
- VST3/AU hosting
- BigQuery ML
- Web3 and multi-rail payment settlement
- Firebase and Supabase responsibilities
- Electron version and desktop packaging

Do not use developer-specific commands such as Windows drive paths in shared documentation. Prefer portable shell commands or provide separate Windows and POSIX examples.

## Change workflow

1. Inspect the relevant source, tests, configuration, and documentation before editing.
2. Make the smallest targeted change that addresses the request.
3. Run focused tests first.
4. Run `npm run type-check` and `npm run build` after source changes.
5. Review client/server import boundaries when adding dependencies or integrations.
6. Do not modify archived scripts, generated artifacts, or deployment configuration unless the task requires it.
7. Report failed checks honestly, including pre-existing failures.
