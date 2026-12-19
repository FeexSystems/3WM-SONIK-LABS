# Requirements Document

## Introduction

This document defines the requirements for a remediation plan addressing the findings in
`docs/AUDIT_2026-12-19.md` (the "Audit"), generated against commit `05b3b9e` on branch
`agent/ember-bloom-azq5`. The Audit is the authoritative source of findings; `CLAUDE.md` is
the authoritative source of binding operating constraints (verified commands, repository
health caveats, client/server isolation rules, secrets rules, testing rules, and
documentation discipline rules). This is a **remediation plan for an existing codebase**, not
a new feature: every requirement below traces to one or more numbered Audit findings
(P0 #1–#5, P1 #6–#15, P2 #16–#28, P3 #29–#34) and must not contradict any constraint in
`CLAUDE.md`. No new product scope is introduced beyond what the Audit and `CLAUDE.md` already
describe.

Each requirement group below carries a **Priority** field (P0/P1/P2/P3) preserved from the
Audit's own severity ranking, and a **Findings** field listing the exact Audit item numbers it
covers, so later design/tasks phases can trace back to concrete code locations without
re-deriving scope. Acceptance criteria reference the exact files, routes, and rules named in
the Audit, and reference the specific verification commands listed in `CLAUDE.md`
(`npm run type-check`, `npm run build`, `npm run desktop:build`, `npx vitest run`,
`npx vitest run --coverage`, `npm run test:e2e`, `npm run lint` as a diagnostic gate only)
wherever a fix needs to be validated.

Items explicitly listed under the Audit's "Confirmed fine" section are out of scope for this
plan and must not be re-flagged or "fixed."

**Open decisions flagged for a product/security owner** (the model has not silently decided
these; see Requirement 2 and Requirement 5 for where they bind):

- Whether native audio/plugin hosting (`native/`, `desktop/main.ts` IPC) should be built out to
  match the originally documented claims, or whether documentation should be permanently
  corrected to "planned / not built" with no commitment to build it. Requirement 2 only
  mandates the documentation correction (Audit #5, #15), which is unconditionally required
  regardless of this decision; it does not mandate a native build-out.
- Whether Firebase (`functions/src/index.ts`) or Supabase (`supabase/functions/*`) is the
  long-term authoritative backend for billing/job identity and completion status, given that
  Supabase's edge functions are already hardened and Firebase's are not (Audit #11). This plan
  requires Firebase to stop fabricating success (matching the Supabase pattern) but does not
  decide which platform is retained long-term.
- Whether `npm audit`'s 103 vulnerabilities (Audit #18) should be remediated via a scoped,
  breaking-change-tolerant upgrade of `@remotion/*` or via another mitigation (e.g. dependency
  replacement); this plan requires a documented scoped plan, not a specific resolution.

## Requirements

### Requirement 1: Data/financial-integrity access control

**Priority:** P0
**Findings covered:** #1, #2, #3, #4

**User Story:** As a platform operator, I want per-track data access, Firestore write rules,
billing routes, and payment webhooks to enforce real ownership and authenticity checks, so
that no authenticated user can read, mutate, or financially impersonate another user, and no
unauthenticated actor can forge a paid-plan grant.

#### Acceptance Criteria

1. WHEN an authenticated user requests `GET /:id`, `PATCH /:id/settings`,
   `POST /:id/ai-command`, `POST /:id/master`, or `GET /:id/export-quota` on
   `src/routes/tracks.routes.ts` for a track whose `userId` does not match `req.user.uid`,
   THEN the system SHALL respond with `403` and SHALL NOT perform the requested read or
   mutation.
2. WHEN the ownership check in Criterion 1 is implemented, THEN the system SHALL apply it via
   a single shared check (a reusable helper or middleware) rather than duplicated inline logic
   in each of the five handlers in `src/routes/tracks.routes.ts`, so that future handlers
   cannot omit it.
3. IF a track id is guessable (e.g. `track-${Date.now()}`-style ids) THEN the system SHALL
   still deny cross-user access per Criterion 1 regardless of id predictability, since the
   ownership check does not depend on id secrecy.
4. WHEN any client submits a Firestore `tracks` collection write (`create`, `update`, or
   `delete`) THEN `firestore.rules` SHALL evaluate `update` and `delete` against the
   **existing** document's `resource.data.userId == request.auth.uid`, in addition to any
   `create`-time check on `request.resource.data.userId`.
5. WHEN the true owner of a `tracks` document issues a `delete` THEN `firestore.rules` SHALL
   permit it (the current rule's evaluation of `request.resource.data.userId` against `null`
   on delete, which unconditionally denies deletion including for the owner, SHALL be
   eliminated).
6. WHEN any request is made to `/create-checkout-session`, `/payment-intent`,
   `/connect/create-account`, `/invoicing/create`, `/create-crypto-charge`, or
   `/paystack/initialize` in `src/routes/billing.routes.ts` THEN the system SHALL require a
   valid authenticated session via `requireAuth` (consistent with the pattern already used in
   other route files) before executing any billing logic.
7. WHEN a billing route in Criterion 6 determines `userId` or `workspaceId` THEN the system
   SHALL derive that identity from `req.user` (the authenticated session), and SHALL NOT trust
   `userId`/`workspaceId` values supplied directly in `req.body`.
8. WHEN a Stripe webhook event is received at the route(s) currently calling
   `billingService.handleStripeWebhook(req.body)` (`src/routes/billing.routes.ts:365-393`)
   THEN the system SHALL verify the `Stripe-Signature` header against the raw request body
   using `stripeService.ts`'s existing `constructWebhookEvent(payload, signature, secret)`
   before processing, and SHALL reject (non-2xx, no state change) on signature mismatch.
9. WHEN a Paystack webhook event is received at the route currently calling
   `billingService.handlePaystackWebhook(req.body)` THEN the system SHALL perform a real HMAC
   verification of the payload against Paystack's shared secret before processing, and the
   doc comment at `billingService.ts:325` claiming "(HMAC verified)" SHALL become accurate
   rather than aspirational.
10. IF webhook signature/HMAC verification fails for either provider THEN the system SHALL
    NOT grant, upgrade, or alter any plan/subscription/payment state as a side effect of the
    rejected request.
11. WHEN Criteria 1–10 are implemented THEN `npx vitest run` SHALL include passing tests that
    cover: cross-user track access returning 403, Firestore rule denial of cross-owner
    update/delete and allowance of owner delete (via the Firebase rules test harness already
    in use, if present, or an equivalent), unauthenticated billing route rejection, and
    webhook rejection on invalid signature/HMAC.

### Requirement 2: Native audio/desktop documentation truthfulness and IPC safety

**Priority:** P0 (documentation correction) / P1 (IPC surface handling)
**Findings covered:** #5, #15

**User Story:** As a developer or integrator evaluating 3WM SONIK, I want the documentation and
IPC surface to accurately reflect that native ASIO/WASAPI/CoreAudio and VST3/AU hosting are
simulated and not implemented, so that I do not build on top of fabricated telemetry or
falsely assume a working native audio bridge exists.

#### Acceptance Criteria

1. WHEN `README.md` (currently lines 133-137) describes native audio or plugin-hosting
   capability THEN it SHALL label ASIO/WASAPI/CoreAudio support and VST3/AU hosting as
   "planned / not built," consistent with `docs/HYBRID_DESKTOP_NATIVE_MEGAPLAN.md`'s existing
   `[NOT BUILT]` label, and SHALL NOT present them as current, unqualified capabilities.
2. WHEN `ARCHITECTURE_MAP.md` (currently lines 146 and 154) describes the same capabilities
   THEN it SHALL carry the same "planned / not built" labeling as Criterion 1, with no
   contradiction between `README.md`, `ARCHITECTURE_MAP.md`, and
   `docs/HYBRID_DESKTOP_NATIVE_MEGAPLAN.md`.
3. IF the product/security owner decides (per the open decision flagged in this document's
   Introduction) to build out real native audio/plugin support THEN that build-out SHALL be
   tracked as separate, newly scoped work and SHALL NOT be assumed as in-scope for this
   remediation plan.
4. WHILE `desktop/main.ts`'s IPC handlers (`sonik:getPeakLevels`, `sonik:getSystemMetrics`,
   `sonik:getAudioDevices`) continue to return hardcoded/fabricated values instead of a real
   native bridge, THEN each such handler's return value or an accompanying in-app indicator
   SHALL be identifiable as simulated (e.g. via a clearly named constant, log line, or
   documented flag) rather than presented indistinguishably from live device telemetry, OR the
   IPC surface SHALL be removed until a real bridge exists.
5. WHEN `native/src/NodeAddon.cpp` is evaluated for Node loadability THEN any documentation or
   code comment claiming it is a working, `require()`-loadable Node addon SHALL be corrected,
   since it currently contains no `node_api.h`/`Napi::`/`NODE_API_MODULE` usage.
6. WHEN this requirement's documentation changes are complete THEN `npm run type-check` and
   `npm run build` SHALL still pass (documentation-only changes must not break the build), and
   `npm run desktop:build` SHALL still pass if any IPC surface code changed under Criterion 4.

### Requirement 3: Auth and secrets hardening

**Priority:** P1
**Findings covered:** #6, #7, #8

**User Story:** As a security-conscious operator, I want authentication bypass logic, secret
defaults, and provider API keys to be free of exploitable shortcuts, so that production
deployments cannot be impersonated, forged, or have provider credentials stolen via the
client bundle.

#### Acceptance Criteria

1. WHEN `src/middleware/auth.ts` (currently lines 36-42) evaluates whether a request qualifies
   for the demo-user identity bypass THEN it SHALL match against an exact, server-defined,
   finite set of demo resource ids, and SHALL NOT grant the bypass based on a prefix or
   substring match (`startsWith('demo')` / `.includes('/demo-')`) against
   attacker-controlled `req.params.id` or `req.path` values.
2. WHEN the fix in Criterion 1 is applied THEN a request whose id happens to start with
   `demo` but is not in the exact allowed set SHALL be treated as a normal authenticated (or
   rejected, if unauthenticated) request, not granted the demo identity.
3. WHEN the server process starts in a production environment (as determined by the existing
   environment/config convention in `src/config/environment.ts`) AND `JWT_SECRET` is unset,
   THEN the system SHALL throw/fail fast at startup rather than falling back to the hardcoded
   value `'3wm_sonik_default_jwt_secret_key_minimum_32_characters_long_2026'`
   (`src/config/environment.ts:192-197`).
4. WHEN the server process starts in a production environment AND the session-secret
   environment variable is unset THEN the system SHALL throw/fail fast at startup rather than
   falling back to its matching hardcoded default, by the same rule as Criterion 3.
5. IF the server process starts in a local development environment (consistent with
   `CLAUDE.md`'s "Environment and secrets" rules) THEN a development-only fallback secret MAY
   be used, but it SHALL be clearly distinguished from a production code path and SHALL NOT be
   reachable when the production environment flag is set.
6. WHEN any Gemini/Lyria provider key is required client-side (`src/audio/lyriaRealtimeEngine.ts:69`,
   `src/components/agents/GeminiLiveCouncilBar.tsx:17`,
   `src/services/geminiInteractionsService.ts:15`, `src/services/lyriaMusicService.ts:23`)
   THEN the system SHALL proxy the Gemini/Lyria call through a server-side route instead of
   reading the key from a `VITE_*` environment variable in browser-reachable code.
7. WHEN the proxying in Criterion 6 is complete THEN no real provider key SHALL be exposed via
   any `VITE_*`-prefixed environment variable in client-bundled code, consistent with
   `CLAUDE.md`'s rule against exposing service keys/provider tokens through `VITE_*` variables.
8. WHEN Criteria 1–7 are implemented THEN `npm run type-check` and `npm run build` SHALL pass,
   and `npx vitest run` SHALL include passing tests for: the narrowed demo-bypass matching
   logic, startup failure on missing production secrets (or an equivalent mockable check), and
   absence of the provider key from any client-bundle-reachable code path.

### Requirement 4: Server runtime reliability

**Priority:** P1
**Findings covered:** #9, #10

**User Story:** As an operator running 3WM SONIK on Cloud Run/Docker, I want the Gemini Live
WebSocket path and the server process itself to handle errors and shutdown signals safely, so
that the process does not crash unexpectedly and in-flight requests/sockets are not dropped
abruptly on scale-down.

#### Acceptance Criteria

1. WHEN a client opens the Gemini Live WebSocket exposed in `server.ts` (currently lines
   159-191) THEN the connection handling SHALL wire `ws` events to `src/services/geminiLiveClient.ts`
   instead of leaving `ws.on('message', ...)` (182-186) as a no-op, and the stale comment at
   line 180 claiming echo behavior SHALL be corrected to match actual behavior.
2. WHEN a WebSocket connection in Criterion 1 emits an `error` event THEN `server.ts` SHALL
   register an `ws.on('error', ...)` handler that logs and safely closes the connection,
   so that an unhandled `error` event on the underlying EventEmitter cannot crash the process.
3. WHEN a client requests the WebSocket upgrade for the Gemini Live path THEN the system SHALL
   authenticate the upgrade request (validating `sessionId`, currently taken from the URL at
   line 177, against a real session or token) before accepting the connection, and SHALL
   reject the upgrade if authentication fails.
4. WHEN `server.ts` is running and the Node process emits an `unhandledRejection` or
   `uncaughtException` event THEN the system SHALL log the error and exit the process with a
   non-zero status code, rather than leaving the failure unhandled.
5. WHEN `server.ts`'s process receives `SIGTERM` or `SIGINT` (e.g. from a Cloud Run/Docker
   scale-down, matching the `PORT`/8080 default in `environment.ts:220` and the Dockerfile)
   THEN the system SHALL close all active WebSocket clients, close the `http.Server`, and then
   exit, instead of terminating abruptly mid-request.
6. WHEN Criteria 1–5 are implemented THEN `server.ts` SHALL gain test coverage (there are
   currently zero test files covering it) via `npx vitest run`, using supertest for HTTP
   routes and a mock WebSocket client for the upgrade/connection/shutdown paths, consistent
   with `CLAUDE.md`'s instruction to mock external AI/WS services in tests rather than
   depending on a live Gemini Live backend.
7. WHEN `npm run type-check` and `npm run build` are run after these changes THEN both SHALL
   pass.

### Requirement 5: Backend (Firebase Functions / Supabase edge function) correctness and auth

**Priority:** P1
**Findings covered:** #11, #12

**User Story:** As a platform operator, I want the Firebase Functions AI-job pipeline and the
Supabase `api` edge function to avoid fabricating success states and to properly validate
caller identity, so that no UI trusts a fake "completed" job and no unauthenticated caller can
drive paid vector-store operations.

#### Acceptance Criteria

1. WHEN `functions/src/index.ts`'s `onGenerationJobCreated` trigger (currently lines 113-118)
   runs without a real dispatch to the 3WM Orchestrator implemented THEN it SHALL leave or set
   the job status to a `not_implemented`/`processing`-equivalent state, and SHALL NOT set
   `status: 'completed'` together with the fabricated `assetUrl: 'https://placeholder.url/generated.wav'`.
2. WHEN the fix in Criterion 1 is implemented THEN its behavior SHALL mirror the pattern
   already proven in `supabase/functions/process-audio` and `supabase/functions/job-callbacks`
   (return/leave a non-success state instead of a fake success), per the Audit's "Confirmed
   fine" note that those Supabase functions are already hardened this way.
3. IF the product/security owner later decides (per the open decision in this document's
   Introduction) which platform — Firebase Functions or Supabase edge functions — is
   long-term authoritative for job/billing identity, THEN that decision SHALL be made
   explicitly and documented; this requirement does not presuppose an answer.
4. WHEN a request is made to the Supabase `api` edge function (`supabase/functions/api/index.ts`,
   currently lines 46-53) THEN the system SHALL validate the Authorization header's JWT via
   `auth.getUser()` (matching the pattern already used in `process-audio`) before proceeding to
   call Pinecone/OpenAI/Gemini embed/upsert/query/delete operations, and SHALL NOT proceed on
   the basis of the header merely being non-empty.
5. WHEN a Firestore `generation_jobs` document is created (`firestore.rules:12-15`) THEN the
   create rule SHALL enforce a field allowlist that prevents a client from creating a job
   already marked `completed` with an attacker-controlled `assetUrl`, closing the gap that
   compounds Criterion 1's fabricated-success risk.
6. WHEN Criteria 1, 4, and 5 are implemented THEN the changes SHALL be validated by: for the
   Firebase change, `cd functions && npm run build` (per `CLAUDE.md`'s Firebase Functions
   check, noting the lockfile caveat in Requirement 7); for the Supabase/Firestore rule
   changes, any available rules-emulator or edge-function test harness, with manual
   verification documented if no automated harness exists yet.

### Requirement 6: CI/build pipeline truthfulness

**Priority:** P1 (misleading hard gates) / P2 (script and lint root-cause fixes)
**Findings covered:** #13, #19, #20

**User Story:** As a contributor relying on CI status, I want GitHub Actions workflows and
local scripts to either reflect real, passing gates or be explicitly marked as proposed, so
that a green CI check is never a false signal over known-broken lint/coverage/test state.

#### Acceptance Criteria

1. WHEN `ci-cd.yml` or `pre-ship.yml` runs `npm run lint` as a hard gate THEN the workflow
   SHALL either (a) stop treating lint as a hard, unconditional gate (e.g. via
   `continue-on-error` or removal from the required-checks path) until the ESLint
   project-boundary root cause in Criterion 4 is fixed, or (b) the lint root cause SHALL be
   fixed first so the hard gate reflects reality; the workflow SHALL NOT continue gating on a
   check both files describe as producing "thousands of errors" while treating it as
   blocking without one of these two resolutions.
2. WHEN `pre-ship.yml` enforces its 80% coverage gate (`coverage-summary.json` + `jq`) THEN the
   gate SHALL either be relaxed/removed until the underlying suite's "substantial failures"
   (per `CLAUDE.md`) are resolved, or the workflow SHALL be updated only after the suite is
   demonstrably passing at that threshold via `npx vitest run --coverage`.
3. WHEN either workflow invokes a coverage script THEN it SHALL invoke a non-interactive
   script equivalent to `vitest run --coverage` (see Criterion 5), and SHALL NOT invoke a
   script that can remain in watch mode.
4. WHEN `eslint.config.js` globs `**/*.{ts,tsx}` with `parserOptions.project: true` THEN its
   ignore list SHALL add `supabase/`, `scripts/*.ts`, `scripts/archive`, and `remotion/` (or
   equivalent scoping), and `scripts/` and `functions/` SHALL receive their own non-type-aware
   or correctly-pathed lint configuration block, so that typescript-eslint's project service
   can resolve an enclosing tsconfig for every linted file instead of failing to parse files
   under `supabase/functions/**` and `scripts/*.ts`.
5. WHEN `package.json`'s `test:coverage` script is defined THEN it SHALL be
   `"vitest run --coverage"` (including `run`), not `"vitest --coverage"`, so that the script
   exits after producing a coverage report rather than entering watch mode.
6. WHEN `docs/CI_CD_PIPELINE_CONFIGURATION.md`'s proposed `quality-gates.yml` split, dropped
   hard coverage threshold, and fixed `test:ci` script remain unapplied to the real workflow
   files THEN the document SHALL be explicitly labeled "PROPOSED — not yet applied," OR the
   proposed changes SHALL be applied to the actual workflow YAML; the document SHALL NOT
   continue describing a pipeline that does not exist as if it were current.
7. WHEN Criteria 1–6 are implemented THEN `npm run lint` MAY still report pre-existing
   violations (per `CLAUDE.md`, lint remains a diagnostic gate, not a guarantee of zero
   errors), but it SHALL no longer fail to parse files solely due to the project-boundary gap
   in Criterion 4, and `npx vitest run --coverage` SHALL be the command used to validate the
   coverage gate rather than the unsafe `npm run test:coverage` invocation.

### Requirement 7: Cost/rate-limit and dependency hygiene

**Priority:** P2
**Findings covered:** #16, #17, #18, #24, #25, #26

**User Story:** As a platform operator, I want vector/embedding routes rate-limited,
placeholder credentials to fail loudly, dependency vulnerabilities tracked with a real upgrade
plan, and the Functions lockfile/Electron packaging state to be accurate, so that the system
is not exposed to unbounded cost, silent misconfiguration, or an inflated, hard-to-audit
dependency surface.

#### Acceptance Criteria

1. WHEN a request is made to `/embed`, `/upsert`, `/query`, or `/delete` in
   `src/routes/vector.routes.ts` (currently lines 33/79/103/133) THEN the system SHALL apply
   rate-limit middleware consistent with the pattern already used in `tracks.routes.ts`, in
   addition to the existing `requireAuth` check.
2. WHEN `src/utils/audioHelpers.ts` (currently lines 28 and 66) resolves the ElevenLabs API key
   AND `VITE_ELEVENLABS_API_KEY` is unset THEN the system SHALL fail loudly (throw or log an
   explicit misconfiguration error) rather than silently substituting the placeholder value
   `'test-elevenlabs-api-key'` in server-side sync code paths.
3. WHEN dependency vulnerabilities reported by `npm audit` (currently 103: 5 critical / 44
   high / 48 moderate / 6 low, including the `ws` pong-flood DoS and `zod` memory-exhaustion
   advisories pulled in via `@remotion/media`) are addressed THEN the remediation SHALL take
   the form of a documented, scoped upgrade plan for `@remotion/*` and affected packages
   (acknowledging breaking-change risk) rather than an unreviewed `npm audit fix --force`.
4. WHEN the `functions/` package's lockfile is regenerated THEN it SHALL include correct
   entries for `@emnapi/core@1.11.3`/`@emnapi/runtime@1.11.3` and resolve the version mismatch
   on `@emnapi/wasi-threads`, so that `cd functions && npm ci` succeeds without the currently
   confirmed failure; the `EBADENGINE` mismatch between `functions/package.json`'s pinned
   Node 20 and the Node 22 runtime SHALL also be resolved or explicitly documented as
   accepted.
5. WHEN documentation describes Electron packaging THEN it SHALL state that `desktop:build`
   only performs a TypeScript compile (`tsc -p desktop/tsconfig.json`) and that no
   `electron-builder`/`electron-forge` installer pipeline (AppImage/dmg/exe) is configured yet,
   rather than implying a packaged desktop app exists.
6. WHEN the dependency tree (currently 2568 resolved packages, including `firebase-tools`,
   full AWS/Azure/GCP SDKs, an Apify/crawlee stack, `@remotion/cli`'s ffmpeg binaries, and both
   `webpack` and `@rspack` transitively) is reviewed THEN the review SHALL produce a
   documented actual-usage assessment identifying candidates for removal before the next
   dependency bump; this requirement does not mandate removal within this plan, only the
   assessment.
7. WHEN Criteria 1–2 are implemented THEN `npx vitest run` SHALL include passing tests for the
   rate-limit behavior and the fail-loud behavior on missing `VITE_ELEVENLABS_API_KEY`, and
   `npm run type-check` / `npm run build` SHALL pass.

### Requirement 8: Test coverage and quality debt

**Priority:** P1 (coverage gaps) / P2 (deprecated callbacks, fragile mocks)
**Findings covered:** #14, #21, #22, #27, #32

**User Story:** As a maintainer, I want the codebase's test suite to cover its core subsystems,
use modern async test patterns, validate requests consistently, log consistently, and mock
external dependencies hermetically, so that test results are trustworthy signals of
correctness rather than artifacts of environment state or missing coverage.

#### Acceptance Criteria

1. WHEN test coverage is assessed for `src/agents/` (26 source files, 3 tests),
   `src/components/` (136 source files, 3 tests), `src/collaboration/` (8 source files, 0
   tests), `src/hooks/` (12 source files, 0 tests), and `src/lib/` (9 source files, 0 tests)
   THEN new unit tests SHALL be added prioritizing `agents/` and `audio/`-adjacent modules
   first (per the Audit's stated fix order), runnable via `npx vitest run`.
2. WHEN `src/audio/qualityPresets.test.ts` (lines 50, 53, 228, 232, 238, 249) and
   `src/services/projectStore.test.ts` (lines 87, 92, 191, 194) are updated THEN their
   deprecated Vitest `done()` callback patterns SHALL be replaced with promise-based or
   `async` test patterns, consistent with `CLAUDE.md`'s own stated remediation, so that a
   missed `done()` call on an error branch cannot hang the test until timeout.
3. WHEN request validation is assessed across `billing.routes.ts`, `dashboard.routes.ts`,
   `n8n.routes.ts`, `vector.routes.ts`, and `settings.routes.ts` THEN these routes SHALL adopt
   the same `validateRequest.ts` zod-based validation already wired into
   `tracks.routes.ts`/`voice.routes.ts`, replacing ad-hoc truthiness checks; in particular,
   `billing.routes.ts`'s `amountUsd` handling (currently lines 107-119, casting with
   `Number()` with no bounds check) SHALL reject NaN and out-of-bounds values before reaching
   `stripeService.createPaymentIntent`.
4. WHEN logging occurs in `server.ts`, `security.ts`, `billing.routes.ts`, and `redis.ts`
   THEN these files SHALL use the configured winston logger (`src/lib/logger.ts`) instead of
   raw `console.*` calls, for consistent log aggregation.
5. WHEN `src/routes/__tests__/billing.routes.test.ts` runs THEN it SHALL include an explicit
   `vi.mock('stripe')` so that its isolation from a real Stripe client does not depend on
   `STRIPE_SECRET_KEY` being unset in the test environment, consistent with `CLAUDE.md`'s rule
   to mock external payment services in tests.
6. WHEN Criteria 1–5 are implemented THEN `npx vitest run --coverage` SHALL show measurable
   coverage improvement in `src/agents/`, `src/components/`, `src/collaboration/`,
   `src/hooks/`, and `src/lib/` relative to the pre-remediation baseline, and the full command
   SHALL be run non-interactively (not the unfixed `npm run test:coverage` script) to confirm.
7. WHEN `server.ts` test coverage is added (cross-referenced with Requirement 4, Criterion 6)
   THEN it SHALL count toward closing the "zero test files" gap identified for `server.ts` in
   this requirement's scope.

### Requirement 9: Documentation consolidation

**Priority:** P2 (backlog consolidation) / P3 (baseline labeling)
**Findings covered:** #28, #34

**User Story:** As a contributor navigating the project's audit/plan documents, I want a single
authoritative backlog with stale and resolved items clearly marked, so that I do not duplicate
work already done or treat a quantitative baseline tied to an old commit as current.

#### Acceptance Criteria

1. WHEN `docs/3WM_SONIK_MEGA_IMPLEMENTATION_PLAN.md` is designated THEN it SHALL be treated as
   the single authoritative backlog document, superseding overlapping items currently spread
   across 6 archived audits, the mega-plan, and the CI doc track under three different
   priority/phase schemes.
2. WHEN items are confirmed resolved by this Audit (server.ts refactor — now 202 lines, not
   2900; OpenAI adapter now implemented, not stubbed; Redis-based rate limiting now the stated
   production path) THEN `docs/archive/README.md` SHALL gain a "resolved since archiving"
   addendum explicitly marking these items closed, so they are not re-flagged in a future
   audit.
3. WHEN `docs/3WM_SONIK_MEGA_IMPLEMENTATION_PLAN.md`'s quantitative test-failure baseline
   (currently tied to commit `204b0ae`, two commits behind HEAD at the time of the Audit) is
   read THEN it SHALL be labeled "as of `204b0ae` — rerun before relying on exact counts,"
   consistent with `CLAUDE.md`'s own rule against describing the full suite as passing without
   rerunning it.
4. WHEN this requirement's documentation changes are complete THEN they SHALL be purely
   documentation changes with no required code behavior change, and `npm run type-check` /
   `npm run build` SHALL be unaffected (used only as a sanity check that no documentation
   change accidentally touched source).
5. WHEN this requirement is executed THEN, per the Audit's suggested remediation order, it
   SHALL be performed **after** the fixes in Requirements 1–8 land, so the consolidated
   backlog reflects post-remediation reality rather than being written before the fixes exist.

### Requirement 10: Remaining low-severity polish items

**Priority:** P3
**Findings covered:** #29, #30, #31, #33

**User Story:** As a maintainer, I want the remaining low-severity audit items verified and
either confirmed safe or corrected, so that latent risks (browser-reachable
`dangerouslyAllowBrowser`, resurgent deprecated audio APIs, uncertain CSRF storage, and
inconsistent TS config flags) do not silently accumulate.

#### Acceptance Criteria

1. WHEN `src/services/unifiedAIService.ts`'s `OpenAIAdapter` constructs its client with
   `dangerouslyAllowBrowser: true` THEN a boundary check SHALL confirm this module is never
   reachable from an actual browser bundle (not just test/JSDOM environments), consistent with
   `CLAUDE.md`'s client/server isolation rules; if reachability from a browser bundle is
   found, THEN the flag's usage SHALL be corrected to avoid exposing it to real browser
   execution.
2. WHEN the codebase is grepped for `ScriptProcessorNode` usage (currently present at
   `src/audio/geminiLiveEngine.ts:175`, after prior removal from `src/audio/engine.ts`) THEN
   a repo-wide sweep SHALL be performed before the next audio-engine change, and any
   remaining `ScriptProcessorNode` usage SHALL be migrated to `AudioWorkletNode` or explicitly
   justified if migration is not yet feasible.
3. WHEN `src/middleware/csrf.ts`'s token storage mechanism is re-checked against the
   previously archived finding of an in-memory `Map`-based store THEN the current
   implementation's storage mechanism SHALL be explicitly documented as either still
   `Map`-based (and evaluated for multi-instance/production suitability) or changed, resolving
   the "status unknown" flag from the Audit.
4. WHEN `noUnusedLocals`/`noUnusedParameters` settings across `tsconfig.json`,
   `functions/tsconfig.json`, and `desktop/tsconfig.json` are reviewed THEN the project SHALL
   adopt one consistent enforcement layer (either TypeScript compiler flags or ESLint's
   `no-unused-vars`) applied uniformly across all three configs, rather than the current
   inconsistent mix.
5. WHEN Criteria 1–4 are implemented THEN `npm run type-check`, `npm run build`, and
   `npm run desktop:build` SHALL pass, and `npx vitest run` SHALL pass for any test added or
   modified as part of this requirement.

## Traceability Summary

| Audit Finding(s) | Requirement |
|---|---|
| #1, #2, #3, #4 | Requirement 1 |
| #5, #15 | Requirement 2 |
| #6, #7, #8 | Requirement 3 |
| #9, #10 | Requirement 4 |
| #11, #12 | Requirement 5 |
| #13, #19, #20 | Requirement 6 |
| #16, #17, #18, #24, #25, #26 | Requirement 7 |
| #14, #21, #22, #27, #32 | Requirement 8 |
| #28, #34 | Requirement 9 |
| #29, #30, #31, #33 | Requirement 10 |

All 34 numbered findings (P0 #1–#5, P1 #6–#15, P2 #16–#28, P3 #29–#34) are mapped above. Items
in the Audit's "Confirmed fine" list are intentionally excluded from this plan's scope.

## Non-Functional Requirements

1. No requirement in this plan SHALL introduce a predictable fallback value for JWT, session,
   encryption, payment, or provider secrets, consistent with `CLAUDE.md`'s "Environment and
   secrets" section.
2. No fix in this plan SHALL introduce a new import of a server-only package
   (`firebase-admin`, `express`, `winston`, `ioredis`, `pg`, `stripe`, `fs`, `child_process`,
   or server-oriented Pinecone modules) into browser-reachable code.
3. All new or modified tests SHALL mock external AI, database, payment, Redis, Pinecone,
   storage, and audio services rather than depending on live providers, consistent with
   `CLAUDE.md`'s testing rules.
4. All new or modified tests SHALL avoid developer-specific Windows paths, local browser
   caches, and unconfigured external API keys as dependencies.
5. Every requirement's acceptance criteria that reference a verification command SHALL use
   the exact commands listed in `CLAUDE.md`'s "Verified commands" and "Testing" sections
   (`npm run type-check`, `npm run build`, `npm run desktop:build`, `npx vitest run`,
   `npx vitest run --coverage`, `npm run test:e2e`, `npm run lint` as diagnostic only), and
   SHALL NOT rely on `npm run test:coverage` until Requirement 6, Criterion 5 fixes it.
6. Documentation changes made under this plan SHALL label capabilities as implemented,
   partial, simulated, or planned accurately, per `CLAUDE.md`'s "Documentation discipline"
   section.
