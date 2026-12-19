# Implementation Plan

This plan converts `design.md`'s file-level mechanisms into discrete coding tasks, grouped by
the 10 requirement groups in `requirements.md` and sequenced per `design.md`'s "Sequencing and
Dependencies" section: **P0** (Requirement 1, then Requirement 2's documentation correction)
first, then **P1** (Requirements 3, 4, 5), then **P1/P2 CI truthfulness** (Requirement 6), then
**P2** (Requirements 7, 8), then **P3 polish** (Requirement 10, independent, may land anytime),
with **documentation consolidation** (Requirement 9) strictly last since it depends on
Requirements 1–8 landing first. Every task is scoped to a single coherent code change, names the
exact file(s) it touches, lists the `CLAUDE.md`-verified command(s) required to consider it done,
and flags same-commit couplings or open-decision blocking status called out in `design.md`.

No task introduces new product scope. Tasks marked **[OPEN DECISION — BLOCKED]** must wait for
the product/security owner's resolution of one of the three open decisions in `requirements.md`'s
Introduction; all other tasks are explicitly **not** blocked and may proceed immediately,
regardless of those decisions, per `design.md`'s "Open Decisions Accommodation" section.

---

## Requirement 1: Data/financial-integrity access control (P0)

- [ ] 1.1 Implement shared track-ownership middleware and apply it to all six track handlers
  - Create `src/middleware/trackOwnership.ts` (new file) exporting `TrackRequest` and
    `requireTrackOwnership`, which loads the track once via `db.collection('tracks').doc(id).get()`,
    denies with `403` when `track.userId !== req.user.uid` (and `404` when the doc does not
    exist, except for the exact demo-id carve-out described below), and attaches the loaded
    document to `req.track` so handlers stop re-fetching it.
  - Insert `requireTrackOwnership` immediately after `requireAuth` on all six handlers in
    `src/routes/tracks.routes.ts`: `GET /:id`, `PATCH /:id/settings`, `POST /:id/ai-command`,
    `POST /:id/master`, `GET /:id/export-quota`, and `POST /:id/generate-stem` (the sixth handler
    found during design grounding — not in the original Audit list but required by Criterion 2's
    "future handlers cannot omit it" intent).
  - In `POST /` (track creation), set `newTrack.userId = req.user?.uid` so newly created tracks
    always carry a real owner.
  - Preserve the existing demo-sandbox UX: when `doc.exists` is `false` and `id` is in the exact
    demo-id allowlist (see Task 3.1 — `isExactDemoId`), call `next()` without attaching
    `req.track` so the handler's existing demo-fallback construction logic still runs.
  - Write unit tests for `requireTrackOwnership` (owner allowed, non-owner denied with `403`,
    nonexistent id denied with `404`, demo-id carve-out passes through) and route-level tests
    asserting cross-user `GET/PATCH/POST` on each of the six handlers returns `403`.
  - _Requirements: 1.1, 1.2, 1.3_
  - _Depends on: Task 3.1 (`isExactDemoId`) for the demo-id carve-out; land after or together with 3.1._
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [x] 1.2 Fix `firestore.rules` create/update/delete semantics for the `tracks` collection
  - Split the single `allow write` rule in `firestore.rules` into separate `allow create`,
    `allow update`, and `allow delete` rules.
  - `create`: keep `request.resource.data.userId == request.auth.uid`.
  - `update`: require both `resource.data.userId == request.auth.uid` (existing doc's owner) and
    `request.resource.data.userId == request.auth.uid` (owner cannot change on update).
  - `delete`: require only `resource.data.userId == request.auth.uid` (must not reference
    `request.resource`, which is `null` on delete — this removes the unconditional delete denial).
  - _Requirements: 1.4, 1.5_
  - _Verification: Firestore rules-emulator test (see Task 1.6); `npm run type-check` and
    `npm run build` as a sanity check that no source file was accidentally touched._

- [ ] 1.3 Add `requireAuth` to all non-webhook billing routes, derive identity from the session,
      and update `billing.routes.test.ts` in the same commit
  - In `src/routes/billing.routes.ts`, import `requireAuth` from `../middleware/auth` and add it
    as the first middleware on: `/create-checkout-session`, `/create-portal-session`,
    `/payment-intent`, `/connect/create-account`, `/connect/onboarding-link`,
    `/identity/create-session`, `/invoicing/create`, `/create-crypto-charge`,
    `/paystack/initialize`, `/paystack/verify`, `/paystack/banks`, `/paystack/subaccount`. Leave
    `/plans` and the three webhook routes unauthenticated (webhooks are handled in Tasks 1.4/1.5).
  - Within each handler, derive `userId` from `req.user!.uid` instead of trusting
    `req.body.userId`/`req.body.workspaceId` for identity.
  - **Same commit requirement:** update `src/routes/__tests__/billing.routes.test.ts` to attach a
    mocked/valid bearer token for every existing success-path assertion (every current request
    sends no `Authorization` header and will otherwise start failing with `401`), and add new
    explicit `401`-without-auth assertions for each newly-gated route. Add `vi.mock('stripe')` at
    the top of this same test file (per design's Requirement 8 cross-reference) so Stripe
    isolation no longer depends on `STRIPE_SECRET_KEY` being unset in the test environment.
  - _Requirements: 1.6, 1.7, 1.11, 8.5_
  - _Must land in the same commit as the `billing.routes.test.ts` auth-header and Stripe-mock
    updates — confirmed during design grounding that the existing test file has zero auth headers
    and will fail outright otherwise, not just produce a weaker test._
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [ ] 1.4 Implement Stripe webhook signature verification with raw-body scoping
  - In `server.ts`, add `app.use('/api/v1/billing/webhook', express.raw({ type: 'application/json' }))`
    before the global `express.json()` registration so this one route receives the raw body
    needed for signature verification.
  - In `src/routes/billing.routes.ts`'s `POST /webhook` handler, read the `Stripe-Signature`
    header, call `stripeService.constructWebhookEvent(req.body, signature)` (the real two-argument
    signature confirmed during grounding — not the three-argument form in the original Audit
    text), reject with a non-2xx status and no call into `billingService.handleStripeWebhook` on a
    missing header, `null` return, or thrown signature-mismatch error.
  - Add unit tests covering: valid signature processes the event, missing header rejects with
    `400`, invalid signature rejects with `400` and does not call `handleStripeWebhook`.
  - _Requirements: 1.8, 1.10, 1.11_
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [ ] 1.5 Wire up existing Paystack HMAC verification on the Paystack webhook route
  - Scope `express.raw({ type: 'application/json' })` to `/api/v1/billing/paystack/webhook` in
    `server.ts` (same mechanism as Task 1.4), since `verifyWebhookSignature` must hash the exact
    raw bytes.
  - In `src/routes/billing.routes.ts`'s Paystack webhook handler, call the already-implemented
    `paystackService.verifyWebhookSignature(req.body, signature)` (do **not** write new HMAC
    logic — it already exists at `paystackService.ts:279-283` and is simply never called) using
    the `x-paystack-signature` header; reject with `400` and skip
    `billingService.handlePaystackWebhook` on missing/invalid signature.
  - Update the doc comment at `billingService.ts:325` from the aspirational `"(HMAC verified)"` to
    accurately state that verification now happens in the route via
    `paystackService.verifyWebhookSignature` before `handlePaystackWebhook` is ever invoked.
  - Add unit tests covering valid/invalid/missing-signature cases, asserting no state change on
    rejection.
  - _Requirements: 1.9, 1.10, 1.11_
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [ ] 1.6 Add a Firestore rules-emulator test harness and tests for `tracks` ownership rules
  - Since no rules-emulator test harness was confirmed present during grounding, add a minimal
    `firebase-tools`-based rules-emulator test (scoped narrowly to the `tracks` and
    `generation_jobs` collections' rules, not a general rules-testing framework).
  - Cover: cross-owner `update` denial, cross-owner `delete` denial, true-owner `delete`
    allowance, true-owner `update` allowance when `userId` is unchanged, and owner-changing
    `update` denial.
  - _Requirements: 1.4, 1.5, 1.11_
  - _Depends on: Task 1.2 (rules must be fixed before testing the fixed behavior). This harness is
    extended by Task 5.3 to also cover `generation_jobs`'s create-time field allowlist._
  - _Verification: rules-emulator test run (no existing `npm` script found for this — document
    the exact invocation used in the PR description, per Requirement 5 Criterion 6's documented
    fallback); `npm run type-check` / `npm run build` as a sanity check only._

---

## Requirement 2: Native audio/desktop documentation truthfulness and IPC safety (P0 docs / P1 IPC)

- [x] 2.1 Correct `README.md` and `ARCHITECTURE_MAP.md` native audio/plugin-hosting labeling
  - In `README.md` (current lines ~131-139), prefix the ASIO/WASAPI/CoreAudio and VST3/AU hosting
    bullets with the literal `[NOT BUILT]` label, matching
    `docs/HYBRID_DESKTOP_NATIVE_MEGAPLAN.md`'s existing format exactly.
  - In `ARCHITECTURE_MAP.md` (lines ~146, ~154), apply the same `[NOT BUILT]` labeling to the
    "Electron IPC -> C++ SonikAudioEngine" diagram node and the "Native C++ Engine & VST3 Host"
    bullet.
  - Documentation-only change; do not modify `docs/HYBRID_DESKTOP_NATIVE_MEGAPLAN.md` itself (it
    is the source of truth being propagated outward).
  - _Requirements: 2.1, 2.2_
  - _Not blocked by any open decision — this correction is unconditionally required regardless of
    whether native audio is later built out (per requirements.md's Introduction and Criterion 3)._
  - _Verification: `npm run type-check`, `npm run build` (documentation-only changes must not
    break the build)._

- [x] 2.2 Correct the false Node-addon claim in `native/src/NodeAddon.cpp`'s header comment
  - Change the file header comment from "3WM SONIK — Node.js N-API C++ Addon Bridge" to an
    accurate description noting it uses `extern "C"` linkage only, contains no
    `node_api.h`/`Napi::`/`NODE_API_MODULE` usage, and is not currently loadable via Node's
    `require()`; reference `docs/HYBRID_DESKTOP_NATIVE_MEGAPLAN.md`'s `[NOT BUILT]` Phase 3 label.
  - Comment-only change; no CMake target or build output is affected.
  - _Requirements: 2.5_
  - _Not blocked by any open decision._
  - _Verification: `npm run type-check`, `npm run build`._

- [x] 2.3 Label simulated/fabricated IPC telemetry in `desktop/main.ts`
  - Introduce a shared `SIMULATED_TELEMETRY = true` constant and attach a `simulated` field to the
    payloads returned by `sonik:getPeakLevels` and `sonik:getAudioDevices`.
  - For `sonik:getSystemMetrics`, keep the real `os.cpus()`/`os.totalmem()` readings unflagged, but
    add the same `simulated: true` flag only to the fabricated sub-fields
    (`bufferUnderrunsCount`, `dspLatencyMs`) that have no real engine backing them.
  - Update any shared IPC payload TypeScript type (`desktop/types.ts` or the preload bridge
    typing) to include the new optional `simulated` field so `desktop:build`'s `tsc` compile stays
    clean.
  - _Requirements: 2.4_
  - _Not blocked by any open decision — labeling is independent of whether a real native bridge is
    later built; the acceptance criterion only requires the value be identifiable as simulated._
  - _Verification: `npm run type-check`, `npm run build`, `npm run desktop:build`._

---

## Requirement 3: Auth and secrets hardening (P1)

- [x] 3.1 Create the shared exact-match demo-id allowlist module
  - Create `src/config/demoIds.ts` (new) exporting `DEMO_TRACK_IDS: ReadonlySet<string>` (e.g.
    `new Set(['demo-track-1'])`) and `isExactDemoId(id: string | undefined): boolean`.
  - Write unit tests covering exact match, prefix-only match (`demo-track-999-hacker`),
    substring-only match, and path-contains cases, asserting only the exact allowlisted id passes.
  - _Requirements: 3.1, 3.2_
  - _Must land before Task 3.2, since `auth.ts` and `csrf.ts` both import this module — landing it
    first avoids the two call sites drifting again._
  - _Verification: `npm run type-check`, `npx vitest run`._

- [ ] 3.2 Replace the prefix/substring demo-bypass matching in `src/middleware/auth.ts` and
      `src/middleware/csrf.ts` with the exact-match helper
  - In `src/middleware/auth.ts` (lines 36-42), replace the `startsWith('demo')` /
    `.includes('/demo-')` checks with `isExactDemoId(pathTrackId)` from Task 3.1.
  - In `src/middleware/csrf.ts` (lines 207-210), which independently implements the identical
    substring/prefix bug (found during grounding, not in the original Audit's Requirement 3
    findings list, but the same vulnerability class), apply the same `isExactDemoId` swap and
    delete the substring/prefix checks entirely.
  - Apply both files in the same change so the bypass surface cannot be reintroduced in one file
    while being fixed in the other.
  - Add tests asserting a request with `id = 'demo-track-999-hacker'` is treated as a normal
    authenticated/rejected request (not granted the demo identity) in both `requireAuth` and
    `csrfValidate`.
  - _Requirements: 3.1, 3.2_
  - _Depends on: Task 3.1._
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [x] 3.3 Fix the secret fail-fast dead-code bug in `src/config/environment.ts`
  - Remove the `|| '<hardcoded-default>'` fallback from `loadConfig()`'s resolution of
    `jwtSecret`/`sessionSecret` (currently always resolves to a non-empty value before
    `validateConfig()` runs, making the existing production check structurally unreachable).
  - In `validateConfig()`, when `nodeEnv === 'production'`, throw `EnvironmentValidationError` if
    `jwtSecret`/`sessionSecret` is empty; when `nodeEnv !== 'production'`, assign the
    `DEV_ONLY_JWT_FALLBACK`/`DEV_ONLY_SESSION_FALLBACK` constants only inside that non-production
    branch, so the fallback is structurally unreachable when `nodeEnv === 'production'`.
  - Add unit tests (using `vi.resetModules()` to re-import the singleton per test) asserting:
    construction throws under `NODE_ENV=production` with `JWT_SECRET`/`SESSION_SECRET` unset, and
    construction succeeds with the dev-only fallback under a non-production `NODE_ENV`.
  - _Requirements: 3.3, 3.4, 3.5_
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [ ] 3.4 Proxy Gemini/Lyria provider key usage through a server-side route
  - Add a new server-side route group (e.g. `src/routes/ai.routes.ts`), `requireAuth`-gated,
    exposing endpoints such as `POST /api/v1/ai/lyria/music` and
    `POST /api/v1/ai/council/interact`, reading `envConfig.getConfig().geminiApiKey`
    (server-side-only `GEMINI_API_KEY`, already defined in `environment.ts`) and calling the
    Gemini/Lyria SDK logic currently duplicated client-side.
  - Update `src/audio/lyriaRealtimeEngine.ts`, `src/components/agents/GeminiLiveCouncilBar.tsx`,
    `src/services/geminiInteractionsService.ts`, and `src/services/lyriaMusicService.ts` to call
    the new server route via `fetch` with the user's bearer token instead of reading
    `import.meta.env.VITE_GEMINI_API_KEY` and instantiating a client-side SDK client directly.
  - Update `.env.example` to mark `VITE_GEMINI_API_KEY` as removed/deprecated in favor of the
    server-only `GEMINI_API_KEY`.
  - Add a grep-style/bundle-inspection test asserting `VITE_GEMINI_API_KEY` no longer appears in
    any of the four previously-cited client files.
  - _Requirements: 3.6, 3.7_
  - _Not blocked by any open decision._
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

---

## Requirement 4: Server runtime reliability (P1)

- [ ] 4.1 Implement `GeminiLiveServerBridge`, wire `server.ts`'s WebSocket connection handling,
      and add upgrade-time authentication together
  - Create `src/services/geminiLiveServerBridge.ts` (new) exporting `GeminiLiveServerBridge`, a
    Node-native class (not a reuse of the browser-oriented `geminiLiveClient.ts`, which depends on
    the global `WebSocket`/Web Audio and cannot run in Node) that opens an upstream connection to
    `wss://generativelanguage.googleapis.com/.../BidiGenerateContent` using the server-held
    `GEMINI_API_KEY`, relays messages bidirectionally, and closes cleanly on `error`/`close`.
  - In `server.ts`, replace the no-op `ws.on('message', ...)` stub (lines ~159-191) with
    `GeminiLiveServerBridge` wiring: `connect()` on `wss.on('connection', ...)`,
    `forwardClientMessage` on `ws.on('message', ...)`, and an `ws.on('error', ...)` handler that
    logs via `logger.error` and safely closes the connection. Delete the stale "simulate a
    connection and echo audio back" comment at line ~180.
  - Add a `server.on('upgrade', ...)` handler that extracts `sessionId` and a `?token=` query
    param from the upgrade URL (browser `WebSocket` cannot set custom headers, so the ID token
    must travel as a query param), verifies it via a new `verifySessionToken` helper that reuses
    the same `adminAuth.verifyIdToken` primitive `requireAuth` already uses, and rejects the
    upgrade with `401` + `socket.destroy()` on failure before calling `wss.handleUpgrade`.
  - **Coordinated client change, same PR:** update the client code that opens the Gemini Live
    WebSocket (e.g. `GeminiLiveCouncilBar.tsx` or wherever the WS is opened) to pass the Firebase
    ID token as a `?token=` query param.
  - Implement these two pieces (bridge wiring and upgrade-auth) together, not as separate PRs,
    since both touch the same ~30-line `server.ts` WS block.
  - _Requirements: 4.1, 4.2, 4.3_
  - _Verification: `npm run type-check`, `npm run build`._

- [ ] 4.2 Add process-level safety net and graceful shutdown to `server.ts`
  - Register `process.on('unhandledRejection', ...)` and `process.on('uncaughtException', ...)`
    at the very top of `startServer()` (before any async work), logging via `logger.error` and
    calling `process.exit(1)`.
  - Implement `gracefulShutdown(signal)`, registered on `SIGTERM` and `SIGINT`, that closes all
    active `wss.clients`, closes the `http.Server`, then exits `0`, with a 10-second safety-timeout
    fallback that calls `process.exit(1)` if shutdown does not complete.
  - _Requirements: 4.4, 4.5_
  - _Verification: `npm run type-check`, `npm run build`._

- [ ] 4.3 Refactor `server.ts` into a testable `createApp()`/`createServer()` factory and add
      `server.test.ts` coverage
  - Separate the Express `app`/`http.Server`/`wss` construction from the `server.listen(...)` call
    (e.g. export `createApp()`/`createServer()` factories used by both `startServer()` and the new
    test file) so tests can mount the app without binding a real port, keeping the change
    CJS/ESM-compatible with the existing `npm run build` esbuild bundling.
  - Add `server.test.ts` (new — currently zero test files cover `server.ts`) using `supertest`
    for HTTP routes and a mock WebSocket client for: upgrade rejection on missing/invalid token
    (Task 4.1), `ws.on('error')` not crashing the process, and `SIGTERM` triggering `wss`/`server`
    close calls (spy-asserted, not a real process exit in-test).
  - Mock the outbound `GeminiLiveServerBridge` upstream connection (e.g. `vi.mock('ws')`) rather
    than hitting Google's live endpoint, per `CLAUDE.md`'s rule to mock external AI/WS services.
  - This task's coverage also closes Requirement 8 Criterion 7's "zero test files for `server.ts`"
    gap — it is one deliverable, not duplicated work.
  - _Requirements: 4.6, 8.7_
  - _Depends on: Tasks 4.1 and 4.2 (the behavior under test must exist first)._
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

---

## Requirement 5: Backend (Firebase Functions / Supabase edge function) correctness and auth (P1)

- [x] 5.1 Stop `functions/src/index.ts`'s `onGenerationJobCreated` from fabricating completion
  - In `functions/src/index.ts` (lines ~113-118), delete the `snap.ref.update({ status:
    'completed', assetUrl: 'https://placeholder.url/generated.wav' })` call. Update the job to
    `status: 'processing'` with a `functions.logger.warn(...)` noting the orchestrator dispatch is
    not yet implemented, mirroring the already-hardened pattern in
    `supabase/functions/process-audio` / `job-callbacks`.
  - _Requirements: 5.1, 5.2_
  - _Not blocked by the open decision on Firebase-vs-Supabase billing authority — this fix is
    required regardless of which platform is later chosen as authoritative (per design.md's
    "Open Decisions Accommodation")._
  - _The code change itself is not blocked, but this task's mandated verification command
    (`cd functions && npm run build`) cannot succeed until Task 7.3 (Functions lockfile
    regeneration) lands, since `npm ci` currently fails there first. Write and review this change
    immediately; defer the actual `npm run build` verification run until after Task 7.3._
  - _Verification: `cd functions && npm run build` (blocked on Task 7.3 — see note above)._

- [x] 5.2 Validate caller identity in the Supabase `api` edge function
  - In `supabase/functions/api/index.ts` (lines ~46-53), replace the "header is non-empty" check
    with a real JWT validation: require `Authorization: Bearer <token>`, construct a Supabase
    client scoped to that header, and call `auth.getUser()` — a line-for-line copy of the
    already-hardened pattern in `supabase/functions/process-audio/index.ts` — before proceeding to
    any Pinecone/OpenAI/Gemini embed/upsert/query/delete operation. Reject with `401` on a missing
    or invalid token.
  - _Requirements: 5.4_
  - _Not blocked by any open decision; independent of the Functions lockfile issue (Task 7.3)._
  - _Verification: manual verification documented in the PR/commit description (no Supabase
    edge-function or rules-emulator automated harness currently exists in this repo, confirmed
    during design grounding — Requirement 5 Criterion 6 explicitly allows this fallback)._

- [ ] 5.3 Fix the `generation_jobs` Firestore create rule with a true field allowlist
  - In `firestore.rules` (lines ~12-15), change the `generation_jobs` `allow create` rule to
    require, in addition to the existing `request.resource.data.userId == request.auth.uid`
    check: `request.resource.data.status == 'pending'`, `!('assetUrl' in
    request.resource.data)`, and `request.resource.data.keys().hasOnly([...])` with an explicit
    field allowlist verified against the real client-writable field set in `src/types` at
    implementation time (design's best-reconstruction placeholder: `['userId', 'status',
    'prompt', 'type', 'createdAt']`).
  - Extend the rules-emulator harness from Task 1.6 with tests asserting a client-created job
    cannot set `status: 'completed'`, cannot include `assetUrl`, and cannot include any field
    outside the allowlist at create time.
  - _Requirements: 5.5_
  - _Depends on: Task 1.6 (shares the same rules-emulator harness)._
  - _Verification: rules-emulator test run (documented in PR description); `npm run type-check` /
    `npm run build` as a sanity check only._

---

## Requirement 6: CI/build pipeline truthfulness (P1 misleading gates / P2 root-cause fixes)

- [x] 6.1 Fix the ESLint project-boundary root cause in `eslint.config.js`
  - Add `supabase`, `remotion`, and `scripts/archive` to the top-level `ignores` array (mirroring
    what root `tsconfig.json` already excludes).
  - Add a new non-type-aware config block scoped to `files: ['scripts/*.ts']` (ESLint recommended
    + `tseslint.configs.recommended`, `parserOptions: { project: false }`) so typescript-eslint's
    project service never needs to resolve an enclosing tsconfig for these files.
  - Add a new type-aware config block scoped to `files: ['functions/src/**/*.ts']` pointing
    `parserOptions.project` at `./functions/tsconfig.json`.
  - _Requirements: 6.4_
  - _Not blocked by any open decision._
  - _Verification: `npm run lint` (diagnostic only — confirm no "Parsing error: ... was not found
    by the project service" messages remain for `supabase/functions/**` or `scripts/*.ts`, though
    pre-existing style/type-safety violations may still be reported)._

- [x] 6.2 Fix `package.json`'s `test:coverage` script and add a `test:ci` script
  - Change `test:coverage` from `"vitest --coverage"` to `"vitest run --coverage"`.
  - Add a new `test:ci` script: `"vitest run"`, for use as the CI hard gate (Task 6.3).
  - _Requirements: 6.3, 6.5_
  - _Not blocked by any open decision. Should land early since other requirements' verification
    steps reference `npx vitest run --coverage`, though that command already works directly today
    without this script fix._
  - _Verification: `npx vitest run --coverage` (confirm it exits after reporting, not watch mode)._

- [ ] 6.3 Soften misleading hard gates in `ci-cd.yml` and `pre-ship.yml`
  - Add `continue-on-error: true` to the `npm run lint` step in both workflows (matching the
    pattern already used for `npm audit` in both files), until the broader "thousands of errors"
    style/type-safety backlog (out of this plan's scope) is separately cleared.
  - Remove or comment out `pre-ship.yml`'s `jq`-based 80% coverage-threshold gate, with a tracking
    comment noting it is gated on Requirement 8's coverage work landing and `npx vitest run
    --coverage` being demonstrably at or above 80%.
  - Replace both workflows' `npm run test:coverage` invocation with `npm run test:ci` (Task 6.2)
    for the required gate; keep `test:coverage` for an optional Codecov-upload step only.
  - _Requirements: 6.1, 6.2, 6.3_
  - _Depends on: Task 6.2 (`test:ci` script must exist first)._
  - _Not blocked by any open decision._
  - _Verification: no automated check available for workflow YAML changes themselves — validated
    by inspection and, if feasible, a local `act`/workflow-lint style dry run; not a CLAUDE.md
    command. Confirm `npm run type-check` and `npm run build` are unaffected._

- [x] 6.4 Label `docs/CI_CD_PIPELINE_CONFIGURATION.md` as proposed, not current
  - Add a header banner: "STATUS: PROPOSED — partially applied as of this remediation; see
    `.github/workflows/ci-cd.yml` / `pre-ship.yml` for the current, real gating behavior."
  - Documentation-only change.
  - _Requirements: 6.6_
  - _Not blocked by any open decision._
  - _Verification: `npm run type-check`, `npm run build` (sanity check only)._

---

## Requirement 7: Cost/rate-limit and dependency hygiene (P2)

- [ ] 7.1 Add rate-limit middleware to `src/routes/vector.routes.ts`
  - Apply the existing exported `moderateRateLimit` (Redis-backed, per `rateLimit.ts`) after
    `requireAuth` on `POST /embed`, `POST /upsert`, `POST /query`, and `POST /delete` (currently
    lines 33/79/103/133).
  - Add unit tests asserting `429` after exceeding the rate limit, mocking the Redis-backed
    limiter consistent with existing Redis-backed middleware test patterns in the suite.
  - _Requirements: 7.1, 7.7_
  - _Not blocked by any open decision._
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [ ] 7.2 Fail loudly on missing `VITE_ELEVENLABS_API_KEY` in `src/utils/audioHelpers.ts`
  - At both call sites (lines 28 and 66), throw an explicit misconfiguration `Error` when
    `process.env.VITE_ELEVENLABS_API_KEY` is unset, instead of silently substituting
    `'test-elevenlabs-api-key'`. Both call sites remain inside their existing
    `try { ... } catch (err) { logger.error(...); return Buffer.alloc(1024); } ` blocks, so the
    thrown error is caught and logged loudly rather than crashing the request.
  - Add unit tests asserting the missing-key case throws/logs as expected, mocking
    `process.env` per `CLAUDE.md`'s rule against depending on unconfigured external API keys.
  - _Requirements: 7.2, 7.7_
  - _Not blocked by any open decision._
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [x] 7.3 Regenerate the `functions/` package lockfile
  - Regenerate `functions/package-lock.json` so it includes correct `@emnapi/core@1.11.3` /
    `@emnapi/runtime@1.11.3` entries and resolves the `@emnapi/wasi-threads` version mismatch,
    so `cd functions && npm ci` succeeds.
  - Decide and document whether to bump `functions/package.json`'s `"engines"` field from Node 20
    to Node 22 (matching the actual runtime) or pin CI to Node 20 for this package, resolving the
    `EBADENGINE` warning either way.
  - Keep the `package-lock.json` diff in the PR for review rather than regenerating silently.
  - _Requirements: 7.4_
  - _Not blocked by any open decision._
  - _This task should land early/before attempting Task 5.1's `cd functions && npm run build`
    verification step, since that command cannot succeed until `npm ci` succeeds here._
  - _Verification: `cd functions && npm ci && npm run build`._

- [ ] 7.4 Produce a documented `npm audit` remediation plan
  - Add a new doc section (in `docs/3WM_SONIK_MEGA_IMPLEMENTATION_PLAN.md` once Task 9.1
    designates it authoritative, or a standalone `docs/DEPENDENCY_REMEDIATION_PLAN.md`) containing
    the exact severity breakdown (5 critical / 44 high / 48 moderate / 6 low), the `@remotion/*`
    breaking-change upgrade path as the primary candidate, the specific `ws`/`zod` advisory IDs
    pulled in transitively, and an explicit statement that `npm audit fix --force` must not be run
    unreviewed.
  - Documentation-only; no dependency version bump is performed in this task.
  - _Requirements: 7.3_
  - _**[OPEN DECISION — not blocked for this task itself]** The open decision in
    requirements.md's Introduction concerns which remediation *approach* (breaking `@remotion/*`
    upgrade vs. dependency replacement vs. another mitigation) to actually execute — that decision
    is deferred to the product/security owner and is genuinely blocked. Producing this documented
    plan, however, is not blocked by that decision and should proceed now; it is the deliverable
    this task commits to, not a specific `npm` command._
  - _Verification: `npm run type-check`, `npm run build` (sanity check only — documentation-only
    change)._

- [ ] 7.5 Correct Electron packaging documentation claims
  - Wherever documentation claims a packaged desktop app exists, correct it to state that
    `npm run desktop:build` performs a TypeScript compile only (`tsc -p desktop/tsconfig.json`)
    and that no `electron-builder`/`electron-forge` installer pipeline (AppImage/dmg/exe) is
    configured yet.
  - Documentation-only.
  - _Requirements: 7.5_
  - _Not blocked by any open decision._
  - _Verification: `npm run type-check`, `npm run build`, `npm run desktop:build` (sanity check
    only)._

- [ ] 7.6 Produce a dependency-tree usage assessment
  - Add a documented table (new section in the Task 7.4 remediation doc, or a standalone
    `docs/DEPENDENCY_USAGE_AUDIT.md`) listing `firebase-tools`, the AWS/Azure/GCP SDK packages,
    the Apify/crawlee stack, `@remotion/cli`'s ffmpeg binaries, and both `webpack` and `@rspack`,
    each annotated "in active use by `<file/feature>`" or "candidate for removal — no import
    found."
  - Assessment-only deliverable; no package is removed in this task.
  - _Requirements: 7.6_
  - _Not blocked by any open decision._
  - _Verification: `npm run type-check`, `npm run build` (sanity check only)._

---

## Requirement 8: Test coverage and quality debt (P1 coverage gaps / P2 deprecated callbacks, fragile mocks)

- [ ] 8.1 Capture a pre-remediation coverage baseline snapshot
  - Run `npx vitest run --coverage` once and save the output (e.g. to a scratch file or the PR
    description — not committed to the repo as a generated artifact per `CLAUDE.md`) before any
    of Tasks 8.2-8.6 add new tests, so "measurable improvement" (Criterion 6) has a concrete
    baseline to diff against.
  - _Requirements: 8.6_
  - _Depends on: Task 1.1 (`requireTrackOwnership`) and Task 3.2 (narrowed demo-bypass) landing
    first, so later tests assert the corrected behavior rather than behavior that is about to
    change out from under them._
  - _Verification: `npx vitest run --coverage` (output captured, not a pass/fail gate itself)._

- [ ] 8.2 Add unit tests for `src/agents/` and audio-adjacent modules
  - Per the Audit's stated fix order, add new unit tests prioritizing `src/agents/` (26 source
    files, 3 tests) and audio-adjacent modules first, following the existing Vitest conventions
    and mocking style already used in the 3-test `agents/` baseline (mock any AI provider calls).
  - _Requirements: 8.1_
  - _Depends on: Task 8.1 (baseline snapshot should exist first)._
  - _Verification: `npx vitest run`._

- [ ] 8.3 Add unit tests for `src/components/`, `src/collaboration/`, `src/hooks/`, `src/lib/`
  - Add new unit tests for these remaining under-covered directories (`src/components/`: 136
    source files, 3 tests; `src/collaboration/`: 8 source files, 0 tests; `src/hooks/`: 12 source
    files, 0 tests; `src/lib/`: 9 source files, 0 tests), mocking external AI/DB/payment/Redis/
    Pinecone/storage/audio services per `CLAUDE.md`'s testing rules.
  - _Requirements: 8.1_
  - _Depends on: Task 8.2 (per the Audit's stated priority order)._
  - _Verification: `npx vitest run`._

- [x] 8.4 Replace deprecated `done()` callback patterns with async/promise patterns
  - In `src/audio/qualityPresets.test.ts` (lines 50, 53, 228, 232, 238, 249) and
    `src/services/projectStore.test.ts` (lines 87, 92, 191, 194), convert each
    `it('...', (done) => { ...; done(); })` test to an `async` test or a `Promise`-returning test
    body, so a missed `done()` call on an error branch cannot hang the test until timeout.
  - _Requirements: 8.2_
  - _Not blocked by any open decision; independent of other Requirement 8 tasks._
  - _Verification: `npx vitest run`._

- [ ] 8.5 Adopt `validateRequest.ts` zod validation across remaining ad-hoc-validated routes
  - Add zod schemas to `src/schemas/api.schemas.ts` (extending the existing file) and wire
    `validateRequest(schema)` into `src/routes/billing.routes.ts`, `src/routes/dashboard.routes.ts`,
    `src/routes/n8n.routes.ts`, `src/routes/vector.routes.ts`, and `src/routes/settings.routes.ts`,
    matching the pattern already used in `tracks.routes.ts`/`voice.routes.ts`.
  - Specifically replace `billing.routes.ts`'s `amountUsd` handling (currently lines 107-119,
    `Number()` cast with no bounds check) with a `paymentIntentSchema` enforcing
    `z.number().positive().max(100_000)`, rejecting `NaN`/negative/out-of-bounds values with `400`
    before `stripeService.createPaymentIntent` is called.
  - Add unit tests covering boundary values for the new schemas (especially `amountUsd`).
  - _Requirements: 8.3_
  - _Depends on: Task 1.3 (billing routes already gained `requireAuth` — validation is added on
    top of that auth change, not instead of it)._
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [ ] 8.6 Replace raw `console.*` calls with the winston logger
  - In `server.ts`, `src/middleware/security.ts`, `src/routes/billing.routes.ts`, and
    `src/lib/redis.ts` (14 confirmed `console.*` call sites in `redis.ts` alone), replace
    `console.log`/`console.warn`/`console.error` with `logger.info`/`logger.warn`/`logger.error`
    from `src/lib/logger.ts`, at the same log level, with no other behavior change.
  - _Requirements: 8.4_
  - _Not blocked by any open decision; independent of other Requirement 8 tasks._
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [ ] 8.7 Confirm measurable coverage improvement against the baseline
  - Run `npx vitest run --coverage` after Tasks 8.1-8.6 (and Task 4.3's `server.ts` coverage) land
    and compare `src/agents/`, `src/components/`, `src/collaboration/`, `src/hooks/`, and
    `src/lib/` coverage numbers against the Task 8.1 baseline snapshot, confirming measurable
    improvement.
  - _Requirements: 8.6, 8.7_
  - _Depends on: Tasks 8.1-8.6 and Task 4.3._
  - _Verification: `npx vitest run --coverage` (non-interactive; not `npm run test:coverage` until
    Task 6.2 fixes it — and even then, prefer the direct `npx` invocation for this confirmation
    step per the non-functional requirements)._

---

## Requirement 10: Remaining low-severity polish items (P3) — independent, may land in parallel with any of Requirements 1-9

- [ ] 10.1 Verify and document the `dangerouslyAllowBrowser` boundary in `unifiedAIService.ts`
  - Add a boundary-check test (static import-graph check, or a documented manual
    grep/`npm run build` bundle-analysis result) asserting `unifiedAIService.ts`'s `OpenAIAdapter`
    is not reachable from any Vite browser entry chunk.
  - Update the code comment from "Required for JSDOM test environments" to accurately describe the
    flag as defense-in-depth for a module that is currently server-only, with a note that this
    must be re-verified if the import graph changes.
  - If a browser-reachable import path is found, set `dangerouslyAllowBrowser: false` and ensure
    no browser code path constructs this adapter directly (not expected based on grounding, which
    found no current violation).
  - _Requirements: 10.1_
  - _Not blocked by any open decision._
  - _Verification: `npm run type-check`, `npm run build`, `npx vitest run`._

- [ ] 10.2 Document and track the remaining `ScriptProcessorNode` usage
  - Run a repo-wide grep sweep for `ScriptProcessorNode` and record the result (confirmed single
    remaining usage at `src/audio/geminiLiveEngine.ts:175`) in the PR description.
  - Add an inline code comment at that usage site (e.g. `// TODO(Req 10.2): migrate to
    AudioWorkletNode — see docs/AUDIT_2026-12-19.md #30`) documenting it as a known, tracked
    exception rather than migrating it in this pass.
  - _Requirements: 10.2_
  - _Not blocked by any open decision; migration itself is explicitly deferred, not performed._
  - _Verification: `npm run type-check`, `npm run build` (sanity check only — comment-only change)._

- [ ] 10.3 Document CSRF token storage status (no code change)
  - Update the Audit/backlog tracking (standalone note, or folded into Task 9.2's addendum) to
    state: "CSRF storage status re-checked 2026-12-19: `src/middleware/csrf.ts` is already
    Redis-backed (`csrf:${sessionToken}` keys with TTL), suitable for multi-instance production
    use; the archived in-memory `Map`-based finding is resolved and should not be re-flagged."
  - Documentation-only; no code change, since grounding confirmed the implementation is already
    correct.
  - _Requirements: 10.3_
  - _Not blocked by any open decision._
  - _Verification: `npm run type-check`, `npm run build` (sanity check only)._

- [ ] 10.4 Standardize `noUnusedLocals`/`noUnusedParameters` enforcement across all three tsconfigs
  - Explicitly set `noUnusedLocals: false` and `noUnusedParameters: false` in `tsconfig.json`
    (already correct, make explicit), `functions/tsconfig.json`, and `desktop/tsconfig.json`, so
    the single enforcement layer is ESLint's `@typescript-eslint/no-unused-vars` (already
    configured with `argsIgnorePattern`/`varsIgnorePattern`), not a mix of compiler flags.
  - Extend the `functions/src/**/*.ts`-scoped ESLint block added in Task 6.1 to also cover
    `desktop/**/*.ts`, so the one enforcement layer actually reaches all three compilation units.
  - _Requirements: 10.4_
  - _Depends on: Task 6.1 (extends the same ESLint config block)._
  - _Not blocked by any open decision._
  - _Verification: `npm run type-check`, `npm run build`, `npm run desktop:build`._

---

## Requirement 9: Documentation consolidation (P2 backlog consolidation / P3 baseline labeling)

**This entire requirement group is blocked until Requirements 1-8 land**, per
`requirements.md` Criterion 5 and `design.md`'s explicit sequencing dependency — the consolidated
backlog must reflect post-remediation reality, not be written before the fixes exist.

- [ ] 9.1 Designate the mega implementation plan as the single authoritative backlog
  - In `docs/3WM_SONIK_MEGA_IMPLEMENTATION_PLAN.md`, add a note designating it as the single
    authoritative backlog document, superseding overlapping items currently spread across the 6
    archived audits, this remediation plan's own `requirements.md`/`design.md`, and the CI doc
    track, with a short "Superseded documents" list explaining each is either archived-for-
    provenance or closed-out once its tasks ship.
  - _Requirements: 9.1_
  - _Depends on: Requirements 1-8 (all tasks above) landing first._
  - _Verification: `npm run type-check`, `npm run build` (sanity check only)._

- [ ] 9.2 Add a "Resolved since archiving" addendum to `docs/archive/README.md`
  - Add an addendum explicitly marking the following as resolved: `server.ts` refactor (202 lines,
    not 2900), OpenAI adapter implemented (not stubbed), Redis-based rate limiting as the stated
    production path — all three already true in the current codebase, confirmed during design
    grounding, not caused by this plan. Fold in Task 10.3's CSRF status note if not already
    documented elsewhere.
  - _Requirements: 9.2_
  - _Depends on: Requirements 1-8 landing first (per Criterion 5)._
  - _Verification: `npm run type-check`, `npm run build` (sanity check only)._

- [ ] 9.3 Label the mega implementation plan's quantitative test-failure baseline
  - In `docs/3WM_SONIK_MEGA_IMPLEMENTATION_PLAN.md`, label the test-failure baseline (currently
    tied to commit `204b0ae`) with: "As of commit `204b0ae` — rerun `npx vitest run` before
    relying on these exact counts."
  - _Requirements: 9.3_
  - _Depends on: Requirements 1-8 landing first (per Criterion 5)._
  - _Verification: `npm run type-check`, `npm run build` (sanity check only)._

---

## Tasks Dependency Diagram

```mermaid
flowchart TD
    T1_1[1.1 Shared track-ownership middleware]
    T1_2[1.2 Fix firestore.rules tracks CRUD semantics]
    T1_3[1.3 Billing requireAuth + test file update + Stripe mock]
    T1_4[1.4 Stripe webhook signature verification]
    T1_5[1.5 Wire up Paystack HMAC verification]
    T1_6[1.6 Rules-emulator harness: tracks ownership]

    T2_1[2.1 README/ARCHITECTURE_MAP NOT BUILT labeling]
    T2_2[2.2 NodeAddon.cpp comment correction]
    T2_3[2.3 desktop/main.ts simulated IPC labeling]

    T3_1[3.1 Shared isExactDemoId module]
    T3_2[3.2 Apply isExactDemoId to auth.ts + csrf.ts]
    T3_3[3.3 Fix environment.ts secret fail-fast bug]
    T3_4[3.4 Server-side Gemini/Lyria proxy + client migration]

    T4_1[4.1 GeminiLiveServerBridge + WS wiring + upgrade auth]
    T4_2[4.2 Process safety net + graceful shutdown]
    T4_3[4.3 createApp factory + server.test.ts]

    T5_1[5.1 Stop Firebase Functions fabricating completion]
    T5_2[5.2 Supabase api edge function auth.getUser]
    T5_3[5.3 generation_jobs create rule field allowlist]

    T6_1[6.1 Fix ESLint project-boundary config]
    T6_2[6.2 Fix test:coverage script, add test:ci]
    T6_3[6.3 Soften CI hard gates]
    T6_4[6.4 Label CI doc as PROPOSED]

    T7_1[7.1 Rate-limit vector.routes.ts]
    T7_2[7.2 Fail-loud ElevenLabs key]
    T7_3[7.3 Regenerate functions lockfile]
    T7_4[7.4 npm audit remediation plan doc]
    T7_5[7.5 Electron packaging doc correction]
    T7_6[7.6 Dependency usage assessment]

    T8_1[8.1 Coverage baseline snapshot]
    T8_2[8.2 Tests: agents/ + audio-adjacent]
    T8_3[8.3 Tests: components/collaboration/hooks/lib]
    T8_4[8.4 Remove done callback patterns]
    T8_5[8.5 validateRequest zod adoption]
    T8_6[8.6 console.* to winston logger]
    T8_7[8.7 Confirm measurable coverage improvement]

    T10_1[10.1 dangerouslyAllowBrowser boundary check]
    T10_2[10.2 ScriptProcessorNode sweep + TODO]
    T10_3[10.3 Document CSRF storage status]
    T10_4[10.4 noUnusedLocals/Parameters consistency]

    T9_1[9.1 Designate authoritative backlog doc]
    T9_2[9.2 Resolved-since-archiving addendum]
    T9_3[9.3 Label test-failure baseline]

    T3_1 --> T1_1
    T1_2 --> T1_6
    T1_3 --> T8_5
    T1_1 --> T8_1
    T3_2 --> T8_1
    T3_1 --> T3_2
    T1_6 --> T5_3
    T6_1 --> T10_4
    T6_2 --> T6_3
    T4_1 --> T4_3
    T4_2 --> T4_3
    T7_3 -.verification only.-> T5_1
    T8_1 --> T8_2 --> T8_3
    T4_3 --> T8_7
    T8_1 --> T8_7
    T8_2 --> T8_7
    T8_3 --> T8_7
    T8_4 --> T8_7
    T8_5 --> T8_7
    T8_6 --> T8_7

    T1_1 --> T9_1
    T1_2 --> T9_1
    T1_3 --> T9_1
    T1_4 --> T9_1
    T1_5 --> T9_1
    T1_6 --> T9_1
    T2_1 --> T9_1
    T2_2 --> T9_1
    T2_3 --> T9_1
    T3_3 --> T9_1
    T3_4 --> T9_1
    T4_3 --> T9_1
    T5_1 --> T9_1
    T5_2 --> T9_1
    T5_3 --> T9_1
    T6_3 --> T9_1
    T6_4 --> T9_1
    T7_1 --> T9_1
    T7_2 --> T9_1
    T7_4 --> T9_1
    T7_5 --> T9_1
    T7_6 --> T9_1
    T8_7 --> T9_1
    T9_1 --> T9_2 --> T9_3

    style T1_1 fill:#ffcdd2
    style T1_2 fill:#ffcdd2
    style T1_3 fill:#ffcdd2
    style T1_4 fill:#ffcdd2
    style T1_5 fill:#ffcdd2
    style T1_6 fill:#ffcdd2
    style T2_1 fill:#ffe0b2
    style T2_2 fill:#ffe0b2
    style T7_4 fill:#fff9c4
    style T9_1 fill:#c8e6c9
    style T9_2 fill:#c8e6c9
    style T9_3 fill:#c8e6c9
```

Red = P0 (Requirement 1). Orange = P0 documentation correction (Requirement 2a/2c). Yellow =
open-decision-adjacent deliverable (Task 7.4 — the plan document itself is not blocked, but the
decision it informs is). Green = Requirement 9, blocked until everything above lands.
