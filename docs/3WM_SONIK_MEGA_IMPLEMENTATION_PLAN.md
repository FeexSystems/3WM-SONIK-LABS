# 3WM SONIK mega implementation plan

## Executive direction

3WM SONIK should become a professional music-production platform with three dependable surfaces: a fast browser studio, a native desktop studio for low-latency hardware and plugins, and a secure cloud control plane for identity, projects, collaboration, AI jobs, billing, and analytics.

The current repository has enough product surface to support that direction, but its runtime boundaries are not yet stable. The first release objective is therefore not to add more features. It is to make the existing product honest, secure, observable, and operable. New flagship capabilities should land only after the platform has one service ownership model, one data ownership model, one client/server boundary, and repeatable release gates.

This plan is intentionally repository-specific. It uses the current paths, scripts, deployment files, and known health results from revision `204b0ae`.

## Non-negotiable outcomes

By the end of the first stabilization program:

- Browser code never imports Stripe, QStash, Firebase Admin, filesystem, database-admin, or other secret-bearing server modules.
- Express/Cloud Run is the canonical public API unless an explicit exception is recorded in the service matrix.
- Supabase is either the canonical application database or a bounded subsystem. It is not a second undocumented source of truth.
- Firebase is limited to explicitly chosen services such as Auth, Storage, or event triggers.
- Every persisted entity has one owner, one schema location, one migration path, and one deletion policy.
- Gemini and voice calls use a server-side provider gateway with a documented model policy, cost budget, timeout, and fallback.
- The root build, unit tests, coverage, lint, Functions build, Supabase checks, and desktop checks have non-interactive commands with truthful pass/fail semantics.
- The native desktop path has a reproducible build and a capability matrix that distinguishes simulated, partial, and verified audio/plugin features.
- Releases are observable, reversible, and tied to a version and changelog.

## Current baseline

Verified or inherited from the architecture audit:

| Area | Current state | Consequence |
|---|---|---|
| Root type check | Passes | TypeScript can serve as the first platform gate |
| Root web build | Passes with large chunks and Node-module externalization | The browser bundle needs boundary and performance work |
| Electron TypeScript build | Passes | Packaging and native runtime are not yet proven |
| Root lint | 9,413 problems | Lint cannot currently act as a clean release gate |
| Unit tests | 28 failed files and 241 failed tests | Product behavior is not yet regression-safe |
| Coverage script | `vitest --coverage` without `--run` | CI can hang or behave interactively |
| Functions install | `npm ci` fails because the lockfile is stale | Firebase Functions are not reproducible |
| Supabase seed | `config.toml` references missing `supabase/seed.sql` | Local database reset is incomplete |
| Client boundary | Stripe and QStash services are imported by browser components | Secret-bearing implementation is shipped to clients |
| Deployment | Hosting, Cloud Run, Express, Firebase Functions, and Supabase Edge Functions coexist | Ownership is ambiguous |
| Native build | CMake and native sources exist, but no root workflow invokes them | Native capability is unverified |
| Documentation | Roadmap and implementation claims are mixed | Teams can mistake planned features for production behavior |

## Target architecture

```mermaid
flowchart TB
  Browser[React/Vite browser studio] -->|HTTPS /api/v1| API[Express API on Cloud Run]
  Desktop[Electron desktop studio] -->|HTTPS /api/v1 + secure IPC| API
  Desktop --> Native[Native audio runtime]
  Browser --> WebAudio[Web Audio / AudioWorklet / WebGPU path]

  API --> Auth[Identity adapter]
  API --> Data[Canonical application database]
  API --> Object[Canonical object storage]
  API --> Jobs[Job orchestration]
  API --> AI[AI provider gateway]
  API --> Billing[Billing provider gateway]
  API --> Realtime[Realtime gateway]

  Auth --> FirebaseAuth[Firebase Auth or selected identity provider]
  Data --> SupabaseDB[Supabase Postgres]
  Object --> SupabaseStorage[Supabase Storage or selected object store]
  Jobs --> QStash[QStash / durable queue]
  AI --> Gemini[Gemini]
  AI --> Eleven[ElevenLabs where required]
  Billing --> Stripe[Stripe]
  Realtime --> SupabaseRT[Supabase Realtime]

  Triggers[Firebase Functions] --> Events[Explicit event triggers only]
  Data --> Triggers
  Observability[Logs, traces, metrics, audit events] --> API
  API --> Observability
```

### Recommended ownership decisions

These decisions should be accepted by the technical owner before implementation begins. They reduce the number of active architectures and can be changed later through a recorded decision.

| Concern | Recommended owner | Repository boundary |
|---|---|---|
| Public HTTP API | Express on Cloud Run | `server.ts`, `src/routes/`, `src/services/server/` |
| Browser API access | Typed HTTP client | New `src/lib/api/` or `src/client/` |
| Identity | Firebase Auth initially | `src/lib/firebase.ts` for browser; server verification adapter for API |
| Application relational data | Supabase Postgres | `supabase/migrations/`, server repository layer |
| User audio/object files | One selected storage provider | Server storage adapter; no direct admin access in browser |
| Realtime collaboration | Supabase Realtime initially | Dedicated realtime adapter; remove parallel undocumented cursor path |
| Background jobs | QStash behind server job adapter | Server-only `src/jobs/` or `server/jobs/` |
| AI provider calls | Server AI gateway | `server/providers/ai/` or equivalent |
| Payments and webhooks | Express billing gateway plus Stripe | Server-only billing modules; webhook idempotency in database |
| Firebase Functions | Auth/storage/event triggers only | `functions/`, with no duplicated public API |
| Supabase Edge Functions | Keep only where latency or provider runtime requires it | Each function gets an explicit owner and route contract |
| Vector memory | Pinecone adapter behind server interface | No direct browser provider access |

If the team chooses different providers, preserve the boundaries and replace the implementation behind adapters.

## Decision log to complete before coding

| Decision | Owner | Deadline | Output |
|---|---|---:|---|
| Select canonical application database | CTO/tech lead | Day 3 | ADR-001 and ownership matrix |
| Select canonical object storage | Platform lead | Day 3 | ADR-002 and migration policy |
| Decide direct versus proxied Gemini access | AI lead | Day 3 | ADR-003 and credential policy |
| Define Cloud Run versus Firebase Functions responsibilities | Platform lead | Day 5 | ADR-004 and deployment diagram |
| Decide whether Realtime Database is retired | Platform lead | Day 5 | ADR-005 and rules/deployment change |
| Define web-first versus desktop-first launch scope | Product lead | Day 5 | Release scope document |
| Define supported desktop platforms and hardware | Audio lead | Day 7 | Capability matrix |
| Define free, Creator, Pro, Studio, and label economics | Product/finance | Day 10 | Pricing and entitlement spec |

## Phase 0: containment and truth restoration, days 0–30

### Epic 0.1: Create the architecture control plane

**Files and outputs**

- Add `docs/architecture/ownership-matrix.md`.
- Add `docs/architecture/deployment-topology.md`.
- Add `docs/architecture/data-model.md`.
- Add `docs/architecture/decision-log.md`.
- Add `docs/architecture/capability-status.md`.
- Update `CLAUDE.md` only after the decisions are accepted.

**Implementation**

1. Inventory every route, provider client, database entity, function, Edge Function, and deployment target.
2. Assign one owner and one runtime to each item.
3. Mark every capability as `verified`, `implemented-unverified`, `simulated`, `partial`, or `planned`.
4. Add a rule that new providers require an owner, secret scope, test strategy, and removal plan.

**Acceptance criteria**

- A developer can identify the owner of every public endpoint and persisted entity in under five minutes.
- The documents contain no unqualified claims about native drivers, VST3/AU, Gemini Live, or payment settlement.
- CI checks that referenced deployment files and explicit source paths exist.

### Epic 0.2: Stop client shipment of server services

**Files**

- `src/components/pricing/PaymentCheckoutModal.tsx`
- `src/components/export/ExportConfirmationModal.tsx`
- `src/components/workspace/JobQueueMonitor.tsx`
- `src/components/views/UsageBillingView.tsx`
- `src/audio/stemSeparation.ts`
- `src/services/stripeService.ts`
- `src/services/billingService.ts`
- `src/services/qstashService.ts`
- `src/routes/billing.routes.ts`

**Implementation**

1. Move provider implementations into a server-only directory.
2. Create typed browser clients that call `/api/v1/billing` and `/api/v1/jobs`.
3. Keep shared DTOs and enums in a dependency-free package or `src/contracts/`.
4. Add an ESLint boundary rule that rejects browser imports from server-only paths.
5. Add a bundle test that fails when `STRIPE_SECRET_KEY`, `QSTASH_TOKEN`, `SUPABASE_SERVICE_KEY`, or server SDK markers appear in browser output.
6. Ensure payment actions are authorized on the server using the authenticated user and workspace, never a client-supplied price or account identity.

**Acceptance criteria**

- `PaymentCheckoutModal` imports only a browser API client and shared types.
- Client bundle contains no Stripe secret names or QStash token names.
- Payment intent, checkout, portal, Connect, KYC, and webhook operations execute only on the server.
- Job scheduling requires server authorization, idempotency, and a durable record.

### Epic 0.3: Repair deterministic development and CI commands

**Files**

- `package.json`
- `.github/workflows/ci-cd.yml`
- `.github/workflows/pre-ship.yml`
- `functions/package.json`
- `functions/package-lock.json`
- `supabase/config.toml`
- `supabase/seed.sql` or the configuration that references it

**Implementation**

1. Change coverage scripts to use `vitest run --coverage`.
2. Synchronize the Functions lockfile and run `npm ci` in `functions/`.
3. Add explicit root scripts: `test:unit`, `test:coverage:ci`, `test:functions`, `test:supabase`, `build:native:check`, and `check:docs`.
4. Remove or implement the empty `gcp-build` script.
5. Decide whether to create `supabase/seed.sql` or remove the stale `sql_paths` entry.
6. Make CI install and validate each active runtime.
7. Split lint into a baseline diagnostic and a changed-files gate until the existing violation count is reduced.

**Acceptance criteria**

- Every CI test command terminates without interactive flags.
- Functions install and build from a clean checkout.
- Supabase local reset has a documented, successful path.
- The CI job fails when a required runtime cannot build.

### Epic 0.4: Security baseline

**Implementation**

- Remove predictable production fallbacks for auth, JWT, session, encryption, and provider secrets.
- Centralize environment parsing and validate required variables at server startup.
- Add webhook signature verification and replay protection for Stripe, Paystack, Coinbase, and job callbacks.
- Add rate limits for auth, AI, voice, export, payment, and webhook routes.
- Redact secrets, authorization headers, audio payloads, and payment data from logs.
- Add dependency scanning with an owner and deadline for every high or critical vulnerability.
- Review `ALLOW_DEV_AUTH_BYPASS` and fail production startup if enabled.

**Acceptance criteria**

- Production startup fails clearly when a required secret is missing.
- Test fixtures use explicit mocks rather than live providers.
- Webhooks are idempotent and reject invalid signatures.
- Security scans produce an actionable report without hiding all failures behind `continue-on-error`.

## Phase 1: platform foundation, days 31–90

### Epic 1.1: Establish a typed service layer

Create these boundaries:

```text
src/contracts/                 shared request/response/event types
src/client/api/                browser-safe API clients
server/routes/                 or current src/routes with clear server ownership
server/services/               application services
server/providers/              Stripe, AI, storage, QStash, vector adapters
server/repositories/           database access
server/jobs/                   job definitions and workers
```

The exact move can be incremental. The important property is that browser modules cannot import provider SDKs or repositories.

Add schema validation for every public request and response. Use stable error codes, request IDs, pagination, idempotency keys, and authorization checks at the service boundary.

### Epic 1.2: Make Supabase or the selected database authoritative

1. Define relational schemas for users, workspaces, projects, tracks, stems, generation jobs, state snapshots, app state, waitlist, subscriptions, entitlements, credit transactions, and processed webhook events.
2. Add migrations for missing entities.
3. Add row-level security policies and server-side service-role access only where needed.
4. Create repositories with transaction boundaries.
5. Write a migration and rollback guide.
6. Migrate reads and writes from ambiguous Firestore/local state paths in small slices.
7. Keep Firebase Auth identifiers as external identity keys if Firebase Auth remains selected.

**Acceptance criteria**

- Every entity has a migration and repository test.
- Cross-tenant reads fail in authorization tests.
- Webhook processing and credit updates are transactionally idempotent.
- Local development can create a clean database with seed data.

### Epic 1.3: Consolidate public API and deployment

1. Keep `/api/v1` as canonical.
2. Add deprecation headers and telemetry to unversioned aliases.
3. Route all public application operations through Express/Cloud Run.
4. Limit Firebase Functions to explicit triggers.
5. Retire or document duplicate Supabase public API and voice endpoints.
6. Add health, readiness, dependency, and version endpoints.
7. Add OpenAPI generation from route contracts.

**Acceptance criteria**

- The API documentation matches route registration.
- Every API endpoint appears in one ownership table.
- Old aliases have a removal version and usage telemetry.
- Cloud Run, Firebase Hosting, Functions, and Supabase deployments are independently documented and reproducible.

### Epic 1.4: Realtime collaboration foundation

Choose one realtime protocol for project collaboration. The recommended first implementation is Supabase Realtime for presence and database change notifications, with WebSocket signaling only where audio or peer transport requires it.

Implement:

- workspace/project channels;
- authenticated membership checks;
- presence and cursor events;
- revision numbers and conflict handling;
- offline queue and reconnect behavior;
- audit events for destructive changes;
- load tests for the expected collaborator count.

Retire `database.rules.json` if Firebase Realtime Database is not selected. If retained, wire it into `firebase.json` and document its exact role.

## Phase 2: product-grade studio, months 3–6

### Epic 2.1: Define the professional producer wedge

The first focused product promise should be:

> A fast AI co-production workspace that turns a producer’s voice, rough loop, or reference into an editable, explainable, collaborative session without losing creative control.

Prioritize the workflows that prove that promise:

1. Create a session from an audio idea or voice instruction.
2. Generate a structured musical suggestion with editable notes, tempo, key, arrangement, and stems.
3. Let the producer accept, reject, or revise each agent action.
4. Render and compare versions without destructive overwrite.
5. Share a project with collaborators and preserve comments, decisions, and versions.
6. Export a reliable deliverable.

Defer broad platform claims until these workflows are fast and dependable.

### Epic 2.2: Build the controlled agent council

Implement an agent runtime with:

- a typed action schema;
- explicit tools and permission scopes;
- plan/preview/execute phases;
- user approval for destructive or billable actions;
- deterministic replay for tests;
- structured traces for every action;
- project-scoped memory with retention controls;
- model routing by task, latency, and cost;
- provider fallback;
- evaluation datasets for music and voice tasks.

The agents should propose operations against the shared world model. They should not directly mutate payment, storage, or database providers.

**Acceptance criteria**

- Every agent action has an ID, actor, target, parameters, permission, status, and undo strategy.
- The system can replay a failed action from an event fixture.
- A user can inspect why an action was proposed.
- Cost and latency are recorded per model call.

### Epic 2.3: Server-side voice gateway

Unify `src/services/geminiLiveClient.ts`, `server.ts`’s simulated WebSocket, Supabase `voice-chat`, and ElevenLabs integration behind one documented voice session protocol.

The gateway should provide:

- short-lived authenticated session tokens;
- streaming audio input/output;
- transcript and tool-call events;
- model selection policy;
- interruption and barge-in handling;
- timeout and reconnect behavior;
- provider fallback;
- consent and retention controls;
- per-session cost limits.

Choose and document the canonical Gemini model. Do not allow model names to drift across Firebase, Supabase, browser, and server code.

### Epic 2.4: Billing and creator economics

Define entitlements independently from payment providers:

```text
Plan -> entitlements -> usage meters -> ledger entries -> provider transactions
```

Implement:

- workspace-level subscriptions;
- usage credits for expensive AI/audio operations;
- free-tier limits;
- creator payout and Connect rules;
- invoice and tax metadata;
- refunds and chargebacks;
- webhook replay handling;
- admin reconciliation reports;
- customer self-service portal.

Never calculate entitlement from a browser-visible plan label. The server must resolve plan, workspace, user, usage, and ledger state.

## Phase 3: audio and desktop differentiation, months 3–9

### Epic 3.1: Web audio reliability

Treat Web Audio as the default web path. Add:

- AudioContext lifecycle management;
- AudioWorklet coverage for CPU-sensitive effects;
- voice activity detection and input device handling;
- offline rendering tests;
- buffer underrun telemetry;
- CPU and memory budgets;
- browser capability detection;
- graceful fallback for unsupported WebGPU/WASM features;
- reduced-motion and accessibility support for visual layers.

Define a measurable web target, such as stable processing at a documented buffer size on supported browsers. Test on representative low, middle, and high hardware tiers.

### Epic 3.2: Native desktop foundation

The native path should be additive. The web studio must remain usable when native components are absent.

1. Define a narrow IPC contract in `desktop/preload.ts`.
2. Add runtime capability discovery.
3. Build and load one native library through a documented path.
4. Add platform adapters for Windows, macOS, and Linux only after the first target is reliable.
5. Add CMake configure/build scripts and CI artifacts.
6. Add native smoke tests for device enumeration and audio loopback.
7. Add crash containment and diagnostic collection.

The first desktop release should support a documented subset of devices. Do not claim ASIO, CoreAudio, WASAPI, or low-latency performance until measured on hardware.

### Epic 3.3: VST3/AU hosting as a separate product track

Plugin hosting is a high-risk subsystem. Treat it as a separate milestone after native audio I/O is stable.

Required work:

- select and document the plugin SDK and license;
- implement scanner and metadata cache;
- isolate third-party plugins in a worker process;
- define plugin crash recovery;
- define parameter automation and state serialization;
- define GUI embedding strategy per OS;
- add a compatibility test suite with known plugins;
- publish a supported-plugin matrix.

The current native sources include simulated/default plugin behavior. Keep that behavior behind an explicit mock flag and never present it as installed-plugin discovery.

### Epic 3.4: Offline mode

Provide a bounded offline mode rather than claiming complete offline parity:

- local project cache;
- local audio playback and editing;
- export queue;
- deferred sync;
- conflict resolution;
- cached agent templates;
- clear unavailable-provider states.

Document which AI, billing, collaboration, and export actions require connectivity.

## Phase 4: scale, ecosystem, and market leadership, months 6–12

### Product extensions

After the core workflow is reliable, add carefully selected differentiators:

- producer-to-label review rooms;
- versioned stems and approval workflows;
- session templates and reusable agent playbooks;
- team roles and granular permissions;
- marketplace for presets, templates, and agent skills;
- creator attribution and royalty metadata;
- API and webhooks for studios and labels;
- plugin and sample-library integrations;
- education mode with guided production feedback;
- high-quality mobile companion for review, capture, and approvals.

### AI extensions

- project-specific retrieval with user-controlled memory;
- evaluation harness for arrangement, mix, lyric, and voice tasks;
- provider routing based on cost and latency;
- local models for low-latency classification and simple musical transformations;
- human feedback capture for agent quality;
- prompt/version registry and rollback;
- safety checks for copyrighted reference uploads and impersonation risks.

### Platform extensions

- multi-region read strategy if usage requires it;
- queue partitioning by workload type;
- large-file multipart upload;
- CDN and signed URL policy;
- retention and deletion automation;
- tenant-level rate and spend controls;
- public developer API with versioned contracts.

## Repository implementation map

| Workstream | Primary paths | First implementation |
|---|---|---|
| Browser/server boundary | `src/components/`, `src/services/`, `src/routes/`, `vite.config.ts` | Separate API clients from provider services |
| API contracts | `src/routes/`, `src/schemas/`, new `src/contracts/` | Request/response schemas and error codes |
| Data | `supabase/migrations/`, new repositories | Canonical entities and RLS |
| Jobs | `src/workers/`, QStash service, Edge callbacks | Durable job records and idempotency |
| AI | `src/agents/`, `geminiLiveClient.ts`, Supabase voice function | Provider gateway and action protocol |
| Billing | `billing.routes.ts`, Stripe service, billing migration | Server-only entitlements and ledger |
| Desktop | `desktop/`, `native/`, `native_dsp/` | IPC contract, CMake build, capability discovery |
| CI | `.github/workflows/`, `package.json` | Non-interactive checks and subsystem builds |
| Documentation | `docs/architecture/`, `CLAUDE.md`, API docs | Ownership, status, deployment, data model |

## Testing and quality strategy

### Test pyramid

- Unit tests for schemas, repositories, entitlement calculations, agent planning, DSP math, and adapters.
- Contract tests for every API route and Edge Function boundary.
- Integration tests against disposable Postgres/Supabase and mocked providers.
- Browser tests for onboarding, session creation, agent approval, export, and billing UI.
- End-to-end tests for a complete producer journey.
- Native smoke tests for device discovery, IPC, loopback, and crash recovery.
- Load tests for API, realtime sessions, voice sessions, queues, and large uploads.
- Evaluation tests for AI output quality, cost, latency, and refusal behavior.

### Required CI gates

1. Install root and Functions dependencies from clean lockfiles.
2. Type-check root and Functions.
3. Run changed-file lint gate.
4. Run unit tests with `vitest run`.
5. Run coverage in non-interactive mode.
6. Run API contract and integration tests.
7. Build web and server artifacts.
8. Build desktop TypeScript.
9. Run bundle secret scan.
10. Run dependency and secret scans.
11. Run native build checks on supported runners.
12. Publish immutable artifacts with commit SHA and version.

## Observability and operations

### Logs and traces

Every request, job, agent action, voice session, payment event, and export should carry:

- request or correlation ID;
- tenant/workspace ID;
- user ID where permitted;
- release version;
- provider/model name;
- latency;
- outcome and error code;
- cost or usage units.

Do not log raw credentials, full payment payloads, private audio, or unrestricted prompts.

### Initial SLOs

| Service | Initial target |
|---|---:|
| API availability | 99.9% monthly |
| API p95 latency for non-AI reads | under 300 ms |
| Project save success | 99.95% |
| Job state durability | 99.99% of accepted jobs have a terminal state |
| Voice gateway connection success | 99% on supported browsers |
| Export completion | 99% for supported input sizes |
| Payment webhook processing | 99.99% idempotent processing |
| Browser audio underrun rate | measured baseline, then reduce each release |

### Resilience requirements

- health and readiness probes;
- provider timeouts and circuit breakers;
- retry policy with idempotency keys;
- dead-letter queue and replay tool;
- database backup and restore drill;
- object-storage recovery test;
- incident runbook;
- release rollback procedure;
- provider outage status messaging.

## Security and privacy program

- Use least-privilege service accounts and separate development, staging, and production projects.
- Store provider secrets in deployment secret management, never in `VITE_*` variables.
- Use short-lived signed URLs for audio and exports.
- Encrypt sensitive data at rest and in transit.
- Define audio, prompt, transcript, and project retention controls.
- Support tenant deletion and export requests.
- Record consent for voice capture and AI processing.
- Rate-limit costly operations by user and workspace.
- Scan dependencies continuously and assign remediation owners.
- Add threat models for payments, collaborative editing, voice impersonation, plugin loading, and file uploads.

## Product scorecard

Track these metrics from the first pilot:

| Funnel | Metric | Target direction |
|---|---|---|
| Activation | Time from signup to first playable session | Down |
| Activation | Percentage completing first AI-assisted edit | Up |
| Creative value | Accepted agent suggestions per active session | Up with quality guardrails |
| Reliability | Failed saves, failed jobs, failed exports | Down |
| Collaboration | Projects with two or more active collaborators | Up |
| Retention | Weekly active producers returning in week four | Up |
| Monetization | Free-to-paid conversion | Up |
| Economics | Gross margin per active paid workspace | Up |
| AI quality | Human-rated useful responses and actions | Up |
| Performance | Voice p95 latency and audio underruns | Down |
| Trust | Support incidents involving data, billing, or unexpected agent actions | Down |

## Risk register

| Risk | Impact | Mitigation | Trigger |
|---|---|---|---|
| Multiple databases remain authoritative | Data loss and inconsistent product state | Ownership matrix, repository layer, migration plan | Same entity written by two backends |
| Provider secrets reach browser | Security and financial exposure | Server-only imports, bundle scan, secret rotation | Secret names or SDKs in client bundle |
| Native scope expands too early | Schedule and reliability failure | Web-first baseline, capability matrix, separate plugin milestone | No stable loopback path |
| AI costs grow faster than revenue | Margin loss | Usage meters, model router, per-tenant budgets | Cost per active workspace exceeds plan |
| Agent action causes destructive change | Loss of trust | Preview/approval/undo/event log | Unapproved mutation in integration test |
| CI stays red for months | Hidden regressions | Baseline lint, changed-file gates, test recovery plan | Main branch cannot pass release gates |
| Large media breaks API | Slow or failed sessions | Multipart upload, object storage, async jobs | Request body or timeout failures |
| Plugin crashes desktop | Data loss and support burden | Out-of-process hosting and recovery | Native crash without session recovery |
| Vendor outage blocks creation | Product downtime | Provider adapters, fallback, clear degraded mode | Error budget consumed by one provider |
| Documentation diverges again | Unsafe future changes | Architecture checks and quarterly review | New provider or route lacks owner |

## Definition of done for the transformation program

The program is complete when:

- the service ownership matrix is accepted and enforced;
- the canonical data model has migrations, RLS, repositories, and recovery tests;
- browser bundles contain no server provider implementations or secret names;
- public API contracts and deprecations are documented;
- AI and voice calls use a server gateway with cost and latency telemetry;
- billing is server-authorized and webhook-idempotent;
- root, Functions, Supabase, web, desktop, and supported native checks run non-interactively;
- the web studio passes a producer end-to-end journey;
- the desktop capability matrix is backed by hardware test evidence;
- backups, restore drills, monitoring, incident response, and rollback are operational;
- product pricing and entitlements are backed by usage and ledger data;
- each release has a version, changelog, artifacts, migration notes, and rollback plan.

## First ten implementation actions

1. Accept the ownership decisions in the decision log.
2. Move Stripe, billing, and QStash implementations behind a server-only boundary.
3. Replace browser service imports with typed API clients.
4. Add the client bundle secret/SDK scan.
5. Repair coverage, Functions lockfile, Supabase seed configuration, and empty `gcp-build` behavior.
6. Publish the Firebase/Supabase/Cloud Run deployment topology.
7. Publish the entity ownership and migration matrix.
8. Define and implement server-side AI/voice gateway contracts.
9. Establish clean CI gates for changed code while reducing the existing lint and test baseline.
10. Ship one measured producer journey end to end before expanding native, plugin, or marketplace scope.

## Release checklist

- [ ] Architecture decision records updated.
- [ ] Changed files have tests or an explicit tested exception.
- [ ] No server-only imports in browser code.
- [ ] No secrets in client output, source, logs, or artifacts.
- [ ] Migrations are reviewed and reversible where possible.
- [ ] Seed and local reset paths work.
- [ ] API contracts and OpenAPI output are updated.
- [ ] Unit, integration, E2E, and relevant native checks pass.
- [ ] Bundle size and audio performance budgets pass.
- [ ] Provider costs and rate limits are configured.
- [ ] Backup and rollback plans are verified.
- [ ] Changelog, version, release artifacts, and deployment notes are complete.
