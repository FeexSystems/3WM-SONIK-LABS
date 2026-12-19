# Design Document

## Overview

This is a **remediation design**, not a new feature design. It translates the 10 requirement
groups in `requirements.md` (traced to `docs/AUDIT_2026-12-19.md` findings #1–#34, generated
against commit `05b3b9e`) into concrete, file-level engineering changes against the *existing*
3WM SONIK codebase. No new product capability is introduced. Every change below either:

- closes an access-control/financial-integrity gap (Req 1),
- corrects a documentation/telemetry truthfulness gap (Req 2, 9),
- removes an exploitable shortcut (Req 3),
- adds missing runtime safety nets (Req 4),
- fixes a fabricated-success / weak-auth gap in backend functions (Req 5),
- makes CI gates honest (Req 6),
- bounds cost/dependency risk (Req 7),
- raises test coverage and test/log/validation consistency (Req 8), or
- verifies/corrects a P3 polish item (Req 10).

Design decisions below default to the **smallest change that makes the acceptance criteria
true**, consistent with `CLAUDE.md`'s change workflow ("make the smallest targeted change"),
and every mechanism reuses a pattern that already exists elsewhere in this codebase
(`requireAuth`, `validateRequest.ts`, `rateLimit.ts`, `logger.ts`, the Supabase
`process-audio`/`job-callbacks` hardening pattern) rather than inventing a new one. Where the
literal acceptance criterion text cannot be implemented exactly as worded because the
referenced code doesn't support it (e.g. `constructWebhookEvent`'s real signature), the design
calls this out explicitly and proposes the closest compliant alternative.

Grounding performed for this design (current repo state, not just `requirements.md`'s
file:line citations):

- Read `src/routes/tracks.routes.ts` in full — confirmed none of the five handlers compare
  `track.userId` to `req.user.uid`; `POST /:id/generate-stem` has the same gap and is **not**
  in the Requirement 1 criteria list (the design flags this as an in-scope omission to fix
  alongside the other five, since Requirement 1 Criterion 2 mandates a *shared* check that
  "future handlers cannot omit" — leaving a sixth handler unprotected would contradict that
  criterion's intent).
- Read `src/middleware/auth.ts` — the demo bypass is in `requireAuth` (lines 36–42 as cited);
  `csrfValidate` in `src/middleware/csrf.ts` (lines 207–210) has the **same** substring/prefix
  pattern (`startsWith('demo')` / `.includes('/demo-')`) independently implemented. This is not
  in the Requirement 3 findings list, but it is the same bug in a second location and the fix
  must be applied in both places or the CSRF layer re-introduces the bypass surface.
- Read `src/config/environment.ts` — `validateConfig()` already has a `production` branch
  that checks `jwtSecret`/`sessionSecret` are non-empty, but `loadConfig()` *always* assigns
  the hardcoded fallback first (`getEnv('JWT_SECRET') || '<default>'`), so `value` is never
  empty by the time `validateConfig` runs — the existing production check is structurally
  dead code against its own stated intent.
- Read `firestore.rules` — confirmed the single `allow write` rule and the `generation_jobs`
  rule exactly as cited.
- Read `server.ts` — confirmed the WS stub, confirmed there is no `unhandledRejection`/
  `SIGTERM` handling anywhere in the file, and confirmed `src/services/geminiLiveClient.ts`
  exports `GeminiLiveSession`, which is **browser-oriented** (`new WebSocket(url)` against the
  global browser `WebSocket`, and a Web-Audio-based `GeminiLiveAudioStreamer` for mic
  capture/playback) — it cannot be imported into `server.ts` unmodified, since `server.ts` runs
  in Node without DOM/Web Audio globals. Section "Requirement 4" below designs the actual
  bridge accordingly.
- Read `src/routes/billing.routes.ts`, `billingService.ts`, `stripeService.ts` — confirmed no
  `requireAuth` import anywhere in the file; confirmed `stripeService.constructWebhookEvent`'s
  real signature is `(payload: string | Buffer, signature: string): Stripe.Event | null`
  (two args, using an internally-held `this.webhookSecret`), not the three-arg
  `(payload, signature, secret)` form `requirements.md` Criterion 8 describes — the design
  uses the real two-arg signature.
- Read `src/services/paystackService.ts` in full (cross-checked after an initial pass had missed
  this) — `verifyWebhookSignature(payload: string | Buffer, signature: string): boolean` (lines
  279–283) **already exists** and already performs real HMAC-SHA512 verification
  (`crypto.createHmac('sha512', this.secretKey).update(bodyString).digest('hex')`, compared
  against the signature argument). A repo-wide grep (`grep -rn "verifyWebhookSignature"`)
  confirms it is defined but **never called** from `billing.routes.ts`, `billingService.ts`, or
  anywhere else — it is unwired, not missing. This changes Requirement 1 Criterion 9's fix from
  "write HMAC verification logic" to "invoke the HMAC verification logic that already exists,"
  which is the smaller, more accurate change; see 1d below.
- Read `src/routes/__tests__/billing.routes.test.ts` — it currently sends requests with **no**
  `Authorization` header and asserts `200`/`400` responses. Adding `requireAuth` to these
  routes (Req 1 Criterion 6) will make every one of those assertions fail with `401` unless the
  test file is updated in the same change — this is a concrete, must-not-forget coupling,
  called out again in "Risk and Rollback."
- Read `functions/src/index.ts`, `supabase/functions/api/index.ts`,
  `supabase/functions/process-audio/index.ts` — confirmed the fabricated-completion code and
  confirmed the exact `auth.getUser()` pattern to copy.
- Read `src/routes/vector.routes.ts`, `src/utils/audioHelpers.ts`, `src/middleware/rateLimit.ts`,
  `src/middleware/validateRequest.ts`, `src/middleware/csrf.ts` — confirmed CSRF storage is
  **already Redis-based** (`src/lib/redis.ts`-backed `csrf:${sessionToken}` keys with TTL), not
  the archived in-memory `Map` the Audit's #31 flagged as "status unknown." This resolves
  Requirement 10 Criterion 3 as a **documentation-only** fix (no code change needed) — see
  Requirement 10 below.
- Read `eslint.config.js`, `tsconfig.json`, `functions/package.json`,
  `.github/workflows/ci-cd.yml`, `.github/workflows/pre-ship.yml`,
  `docs/CI_CD_PIPELINE_CONFIGURATION.md`, `docs/archive/README.md` — confirmed both workflows
  run `npm run lint` and `npm run test:coverage` as hard gates with no `continue-on-error`,
  confirmed the proposed `quality-gates.yml`/`test:ci` fix in the CI doc is unapplied, and
  confirmed root `tsconfig.json` already excludes `supabase`/`remotion` (but not
  `scripts/*.ts`), which is the root cause ESLint's `parserOptions.project: true` trips on.
- Read `native/src/NodeAddon.cpp` — its own header comment ("Node.js N-API C++ Addon Bridge")
  is the false claim Requirement 2 Criterion 5 targets; the file uses `extern "C"` linkage only,
  confirming the Audit's finding verbatim.

## Architecture

### System Architecture Diagram

```mermaid
graph TB
    subgraph Client["Browser Client"]
        UI[React App]
    end

    subgraph Edge["Express API (server.ts)"]
        MW1[requireAuth]
        MW2[requireTrackOwnership - NEW]
        MW3[rateLimit.* - existing]
        MW4[validateRequest - zod]
        TR[tracks.routes.ts]
        BR[billing.routes.ts]
        VR[vector.routes.ts]
        WSUP[WS upgrade handler - NEW auth gate]
        BRIDGE[GeminiLiveServerBridge - NEW]
        SIG[process signal handlers - NEW]
    end

    subgraph FireAdmin["Firebase Admin SDK (bypasses firestore.rules)"]
        DB[(Firestore: tracks, generation_jobs)]
    end

    subgraph Rules["firestore.rules (client SDK path only)"]
        RULE1[tracks: create/update/delete split - FIXED]
        RULE2[generation_jobs: create allowlist - FIXED]
    end

    subgraph Payments["Payment providers"]
        STRIPE[Stripe]
        PAYSTACK[Paystack]
    end

    subgraph Functions["functions/src/index.ts (Firebase Functions)"]
        TRIGGER[onGenerationJobCreated - FIXED]
    end

    subgraph Supabase["supabase/functions"]
        API_FN[api/index.ts - auth.getUser FIX]
        PROC[process-audio - already hardened, pattern source]
    end

    subgraph GeminiLive["Google Generative Language API"]
        GLIVE[BidiGenerateContent WS]
    end

    UI -->|Authorization Bearer token| MW1
    MW1 --> MW2
    MW2 -->|403 if not owner| TR
    MW1 --> MW3 --> MW4 --> BR
    MW1 --> VR
    BR -->|webhook sig/HMAC verify - NEW| STRIPE
    BR -->|webhook sig/HMAC verify - NEW| PAYSTACK
    TR --> DB
    DB -.->|client SDK writes, if any| RULE1
    DB -.-> RULE2
    TRIGGER --> DB
    UI -->|ws upgrade /ws/live/:sessionId| WSUP
    WSUP -->|session validated - NEW| BRIDGE
    BRIDGE -->|server-held GEMINI_API_KEY, never client-exposed| GLIVE
    UI -.->|JWT| API_FN
```

### Data Flow Diagram — Requirement 1 (ownership + webhook integrity)

```mermaid
graph LR
    A[Request: GET/PATCH/POST /tracks/:id ...] --> B[requireAuth]
    B --> C[requireTrackOwnership middleware]
    C --> D[db.collection tracks .doc id .get]
    D --> E{doc exists?}
    E -->|No| F[404 Track not found]
    E -->|Yes| G{track.userId === req.user.uid?}
    G -->|No| H[403 Forbidden - log attempt]
    G -->|Yes| I[attach req.track, next]
    I --> J[Route handler reads req.track, no second fetch]

    K[Stripe/Paystack webhook POST] --> L[Raw body capture - express.raw for this route]
    L --> M{Signature/HMAC valid?}
    M -->|No| N[4xx reject, no state change]
    M -->|Yes| O[billingService.handle*Webhook]
```

## Components and Interfaces

### Requirement 1 — Data/financial-integrity access control

**1a. Shared ownership middleware (`src/middleware/trackOwnership.ts`, new file)**

```ts
// src/middleware/trackOwnership.ts
import { Response, NextFunction } from 'express';
import { AuthRequest } from './auth';
import { db } from '../config/firebase';
import { Track } from '../types';
import { logger } from '../lib/logger';

export interface TrackRequest extends AuthRequest {
  track?: Track;
}

/**
 * Loads the track by :id once and verifies req.user.uid === track.userId.
 * Must run after requireAuth. Attaches the loaded doc to req.track so handlers
 * do not re-fetch it (also closes a minor perf/consistency gap where several
 * handlers fetch the same doc twice).
 */
export const requireTrackOwnership = async (
  req: TrackRequest,
  res: Response,
  next: NextFunction
) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const uid = req.user?.uid;

  if (!uid) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const doc = await db.collection('tracks').doc(id).get();
    if (!doc.exists) {
      return res.status(404).json({ error: 'Track not found' });
    }
    const track = doc.data() as Track;

    // A track with no userId (legacy/demo seed data) is never owned by a real
    // uid; deny rather than silently allow, except for the server-defined demo
    // identity created by requireAuth's narrowed demo bypass (Req 3).
    if (!track.userId || track.userId !== uid) {
      logger.warn(`Ownership check denied: uid=${uid} track=${id} ownerId=${track.userId ?? 'none'}`);
      return res.status(403).json({ error: 'Forbidden' });
    }

    req.track = track;
    next();
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'Unknown error';
    logger.error(`Ownership check error for track ${id}: ${message}`);
    return res.status(500).json({ error: 'Failed to verify track ownership' });
  }
};
```

- Inserted into the Express route chain **immediately after `requireAuth`** and **before** any
  rate-limit/validation/CSRF middleware that doesn't need the track, on all six handlers that
  load a track by `:id`: `GET /:id`, `PATCH /:id/settings`, `POST /:id/ai-command`,
  `POST /:id/master`, `GET /:id/export-quota`, and `POST /:id/generate-stem` (the sixth handler
  found during grounding; see Overview). Example for `GET /:id`:

  ```ts
  router.get(
    '/:id',
    requireAuth,
    requireTrackOwnership,
    lenientRateLimit,
    cacheGetRequests(60),
    async (req: TrackRequest, res: Response) => {
      void syncToDB(req.track!);
      return res.json(req.track);
    }
  );
  ```

  `POST /` (track creation) is unaffected — there is no existing track to own yet — but the
  design additionally sets `newTrack.userId = req.user?.uid` in that handler so tracks created
  going forward actually carry an owner (closing the implicit gap that `requireTrackOwnership`
  on later reads/writes was about to depend on never actually being empty — see "Risk and
  Rollback"). This is the smallest change that keeps Criterion 1–3 true for both historic and
  future documents without redesigning the track schema.
- Returns on failure: `403 { error: 'Forbidden' }` (not 404, so the UI can distinguish
  "doesn't exist" from "not yours" if desired — the Audit's suggested fix text uses "403";
  Criterion 1 is explicit about `403`).
- `PATCH /:id/settings` and `POST /:id/ai-command` currently contain inline `id.startsWith('demo')`
  fallback branches that *construct* a synthetic demo track when no doc exists. Those branches
  run **before** any DB-backed ownership check today; under the new chain they become
  unreachable for non-demo ids (good) but must remain reachable for the small, explicit demo-id
  allowlist from Requirement 3 (`demo-track-1`, etc.) — see Requirement 3's exact-match set,
  which `requireAuth` populates onto `req.user = { uid: 'demo-user' }`. Because
  `requireTrackOwnership` denies when `track.userId !== uid` and a synthetic demo track has no
  Firestore doc at all (`doc.exists` is false), the design keeps a narrow carve-out: if
  `doc.exists` is false **and** `id` is in the same exact demo-id allowlist used by `auth.ts`,
  `requireTrackOwnership` calls `next()` without attaching `req.track`, and the handler's
  existing demo-fallback construction logic runs unchanged. This preserves the legitimate demo
  sandbox UX (not in scope to remove) while still closing the IDOR for every real id.

**1b. Firestore rules — `tracks` collection (`firestore.rules`)**

Current (buggy):

```
match /tracks/{trackId} {
  allow read: if request.auth != null && (resource.data.userId == request.auth.uid || resource == null);
  allow write: if request.auth != null && (request.resource.data.userId == request.auth.uid);
}
```

Corrected structure (splits `write` into `create`/`update`/`delete`; `delete` has no
`request.resource`, so it must never test `request.resource.data`):

```
match /tracks/{trackId} {
  allow read: if request.auth != null
    && (resource.data.userId == request.auth.uid || resource == null);

  allow create: if request.auth != null
    && request.resource.data.userId == request.auth.uid;

  allow update: if request.auth != null
    && resource.data.userId == request.auth.uid
    && request.resource.data.userId == request.auth.uid;

  allow delete: if request.auth != null
    && resource.data.userId == request.auth.uid;
}
```

- `update` checks **both** the existing doc's owner (`resource.data.userId`) and that the
  incoming write doesn't change the owner (`request.resource.data.userId` must still equal
  `request.auth.uid`) — this is the Criterion 4 fix.
- `delete` checks only `resource.data.userId` (there is no `request.resource` on delete); this
  removes the unconditional denial described in Criterion 5.
- This only affects writes made through the **client Firestore SDK** with a user's ID token;
  the Admin SDK path used by `tracks.routes.ts` (Requirement 1a) bypasses these rules entirely,
  exactly as the Audit notes — the rules fix and the middleware fix are independent, both
  required, and neither substitutes for the other.

**1c. Billing route auth + identity derivation (`src/routes/billing.routes.ts`)**

- Add `import { requireAuth } from '../middleware/auth';` and insert `requireAuth` as the first
  middleware on every route **except** the three webhook routes (`/webhook`,
  `/paystack/webhook`, `/crypto-webhook`) and the public `/plans` catalog route, which stays
  unauthenticated by design (it's read-only pricing metadata, not a Confirmed-fine item but
  explicitly not named in Criterion 6's route list either).
- Routes gaining `requireAuth`: `/create-checkout-session`, `/create-portal-session`,
  `/payment-intent`, `/connect/create-account`, `/connect/onboarding-link`,
  `/identity/create-session`, `/invoicing/create`, `/create-crypto-charge`,
  `/paystack/initialize`, `/paystack/verify`, `/paystack/banks`, `/paystack/subaccount`.
  (`/create-portal-session` et al. are not in Criterion 6's explicit list but trust the same
  client-supplied identifiers — `customerId`, `accountId` — and are fixed under the same
  pattern since Criterion 2's "single shared check... so future handlers cannot omit it" intent
  applies equally here; leaving sibling routes in the same file unauthenticated while fixing
  only the six named ones would reintroduce the same class of bug one line down.)
- Within each handler, replace `const { workspaceId, userId, ... } = req.body` with deriving
  identity from `req.user.uid` (and, where a workspace concept exists, from `req.dbUser`/a
  workspace-membership lookup rather than `req.body.workspaceId`). Minimal-diff version:

  ```ts
  router.post('/create-checkout-session', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const { workspaceId, plan, billingPeriod, successUrl, cancelUrl, customerEmail } = req.body;
      const userId = req.user!.uid; // derived from session, never from body

      if (!workspaceId || !plan) {
        return res.status(400).json({ error: 'workspaceId and plan are required' });
      }
      const session = await stripeService.createSubscriptionCheckout({
        workspaceId, userId, plan: plan as SaaSPlan,
        billingPeriod: billingPeriod || 'MONTHLY',
        successUrl: successUrl || `${req.protocol}://${req.get('host')}/#/billing?status=success`,
        cancelUrl: cancelUrl || `${req.protocol}://${req.get('host')}/#/billing?status=cancelled`,
        customerEmail,
      });
      return res.json({ status: 'success', data: session });
    } catch (error: any) {
      return res.status(500).json({ error: error.message || 'Failed to create checkout session' });
    }
  });
  ```

  `workspaceId` itself remains client-supplied in this pass (no workspace-membership model
  exists yet in the read code) — Criterion 7 only requires `userId`/`workspaceId` not be
  *trusted blindly for identity*; the concrete, in-scope fix is deriving `userId` from
  `req.user`, consistent with the pattern in `tracks.routes.ts`. A full workspace-ACL check is
  out of scope (no such membership table was found during grounding); this is flagged in "Risk
  and Rollback" as a residual gap to track separately, not silently closed.

**1d. Webhook signature/HMAC verification**

- Stripe (`POST /webhook`): the route must receive the **raw** body for signature
  verification, but `server.ts` currently applies `express.json()` globally before routes run
  (see `server.ts:97–112`). Fix: mount a route-specific raw-body parser ahead of the global JSON
  parser for this one path, matching the existing per-path-branch pattern already used for the
  voice body-limit split:

  ```ts
  // server.ts, inserted before the global express.json() branch, scoped only to this path
  app.use('/api/v1/billing/webhook', express.raw({ type: 'application/json' }));
  ```

  Then in `billing.routes.ts`:

  ```ts
  router.post('/webhook', (req: Request, res: Response) => {
    const signature = req.headers['stripe-signature'] as string | undefined;
    if (!signature) {
      return res.status(400).json({ error: 'Missing Stripe-Signature header' });
    }
    try {
      const event = stripeService.constructWebhookEvent(req.body, signature);
      if (!event) {
        return res.status(400).json({ error: 'Webhook verification unavailable (no secret configured)' });
      }
      const result = billingService.handleStripeWebhook(event);
      return res.json({ status: 'success', result });
    } catch (error: any) {
      // Stripe SDK throws on signature mismatch — reject, no state change.
      return res.status(400).json({ error: error.message || 'Invalid webhook signature' });
    }
  });
  ```

  Note: `stripeService.constructWebhookEvent`'s real signature is `(payload, signature)` — it
  already reads `this.webhookSecret` internally — so the design calls it with the real
  two-argument shape rather than the three-argument form `requirements.md` Criterion 8
  describes; this satisfies the criterion's intent ("verify ... before processing ... reject on
  mismatch") without changing `stripeService.ts`'s existing method signature.
- Paystack (`POST /paystack/webhook`): **no new verification logic needs to be written.**
  `src/services/paystackService.ts` (lines 279–283) already exports
  `verifyWebhookSignature(payload: string | Buffer, signature: string): boolean`, which already
  computes `crypto.createHmac('sha512', this.secretKey).update(bodyString).digest('hex')` and
  compares it against the signature argument — a correct, real HMAC-SHA512 implementation. It is
  simply never called from the route. The fix is to call it:

  ```ts
  router.post('/paystack/webhook', (req: Request, res: Response) => {
    const signature = req.headers['x-paystack-signature'] as string | undefined;
    if (!signature || !paystackService.verifyWebhookSignature(req.body, signature)) {
      return res.status(400).json({ error: 'Invalid Paystack signature' });
    }
    try {
      const event = JSON.parse((req.body as Buffer).toString('utf8'));
      const result = billingService.handlePaystackWebhook(event);
      return res.json({ status: 'success', result });
    } catch (error: any) {
      return res.status(400).json({ error: error.message || 'Failed to process webhook' });
    }
  });
  ```

  This route also needs `express.raw()` scoping like the Stripe route, since
  `verifyWebhookSignature` must hash the exact raw bytes, not a re-serialized parsed object. (A
  hardening note for implementation time, beyond what Criterion 9 requires: swapping the
  function's internal `hash === signature` string comparison for `crypto.timingSafeEqual` on
  equal-length buffers would remove a timing side-channel — that is a `paystackService.ts`
  change the criterion does not mandate, since "perform a real HMAC verification... before
  processing" is already satisfied by calling the existing, already-correct function as-is.)
  Once wired up, update the doc comment at `billingService.ts:325` from `"(HMAC verified)"`
  (currently aspirational — `handlePaystackWebhook` itself performs no verification) to
  accurately describe that verification now happens in the route, via
  `paystackService.verifyWebhookSignature`, before `handlePaystackWebhook` is ever called.
- Both webhook routes: on verification failure, return a non-2xx status and do not call
  `billingService.handle*Webhook` at all — satisfies Criterion 10 (no state change as a side
  effect of a rejected request) by construction, since the service call is inside the
  success branch.

### Requirement 2 — Native audio/desktop documentation truthfulness and IPC safety

**2a. Documentation corrections (no code behavior change)**

- `README.md` (current lines ~131–139): change "ASIO, WASAPI, and CoreAudio" / "Native VST3 &
  AU host" bullets to prefix each with **"(Planned / not built)"**, matching
  `docs/HYBRID_DESKTOP_NATIVE_MEGAPLAN.md`'s own `[NOT BUILT]` label format exactly (reuse the
  literal string `[NOT BUILT]` for consistency, e.g. `**Native Audio Engine** [NOT BUILT]:
  Multi-driver engine (SonikAudioEngine) intended to support low-latency ASIO, WASAPI, and
  CoreAudio`).
- `ARCHITECTURE_MAP.md` (lines ~146, ~154): same `[NOT BUILT]` labeling on the
  "Electron IPC -> C++ SonikAudioEngine (ASIO / WASAPI / CoreAudio / VST3 / AU Host)" diagram
  node and the "Native C++ Engine & VST3 Host" bullet.
- No other document may contradict this labeling; `docs/HYBRID_DESKTOP_NATIVE_MEGAPLAN.md`
  already uses this label and is the source of truth being propagated outward, not changed.

**2b. IPC simulated-telemetry labeling (`desktop/main.ts`)**

- Minimal code change, not a removal (the Audit presents removal as the alternative, but
  labeling is lower-risk and preserves the existing sandbox-demo UX that depends on these IPC
  calls returning *something*): introduce one shared constant and attach it to each simulated
  handler's payload rather than scattering ad-hoc flags.

  ```ts
  // desktop/main.ts
  const SIMULATED_TELEMETRY = true; // No real native bridge exists yet; see Req 2 (Audit #5).

  ipcMain.handle('sonik:getPeakLevels', async () => ({
    left: -14.2,
    right: -14.2,
    lufs: -14.0,
    simulated: SIMULATED_TELEMETRY,
  }));

  ipcMain.handle('sonik:getAudioDevices', async () => [
    {
      id: 'native-asio-default',
      name: process.platform === 'win32' ? '3WM Low-Latency ASIO Driver' : 'CoreAudio Built-in Output',
      type: 'output',
      driverType: process.platform === 'win32' ? 'ASIO' : 'CoreAudio',
      simulated: SIMULATED_TELEMETRY,
    },
  ]);
  ```

  `sonik:getSystemMetrics` keeps its real `os.cpus()`/`os.totalmem()` readings (those *are*
  real OS telemetry, not fabricated) but the fabricated `bufferUnderrunsCount: 0` /
  `dspLatencyMs` fields derived from a non-existent engine get the same `simulated: true` flag
  on just those sub-fields. The renderer-side consumer (`window.sonikDesktopAPI` callers) is
  not required to branch on this flag in this pass — the acceptance criterion only requires the
  value be "identifiable as simulated," satisfied by the flag's presence; wiring the UI to
  visibly surface it is left to a follow-up task, consistent with "this requirement only
  mandates the documentation/labeling correction" from the Introduction's open-decision note.
- This is additive (new object field), so `desktop:build`'s `tsc -p desktop/tsconfig.json`
  compile is unaffected as long as the IPC payload's TypeScript type (if one exists in a shared
  `desktop/types.ts` or preload bridge typing) is updated to include the new optional field.

**2c. `native/src/NodeAddon.cpp` comment correction**

- Change the file header comment from "3WM SONIK — Node.js N-API C++ Addon Bridge" to something
  like "3WM SONIK — C-linkage FFI exports for the (not yet wired) native audio engine. NOTE:
  this file does not use node_api.h/Napi::/NODE_API_MODULE and is not currently loadable via
  Node's require(); see docs/HYBRID_DESKTOP_NATIVE_MEGAPLAN.md Phase 3 [NOT BUILT]." This is a
  comment-only change; it does not affect `desktop:build` (which only compiles TypeScript, not
  this C++ file — confirmed under Requirement 7's Electron-packaging finding) or any CMake
  target.

**2d. Explicitly out of scope**

- No native build-out (N-API rewrite, VST3 scanning, ASIO/WASAPI/CoreAudio driver binding) is
  designed or scheduled here. If the product/security owner decides to build it, that is new,
  separately-scoped work per Criterion 3 and the Introduction's first open decision.

**2e. Verification:** `npm run type-check` and `npm run build` after the doc-only changes
(2a, 2c); `npm run desktop:build` additionally after 2b's IPC payload change.

### Requirement 3 — Auth and secrets hardening

**3a. Demo bypass — exact allowlist (`src/middleware/auth.ts`, and `src/middleware/csrf.ts`
found during grounding to have the identical bug)**

```ts
// src/config/demoIds.ts (new, shared by auth.ts and csrf.ts so there is one source of truth)
export const DEMO_TRACK_IDS: ReadonlySet<string> = new Set(['demo-track-1']);

export function isExactDemoId(id: string | undefined): boolean {
  return !!id && DEMO_TRACK_IDS.has(id);
}
```

```ts
// src/middleware/auth.ts
import { isExactDemoId } from '../config/demoIds';

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const pathTrackId = (req.params as any)?.id || '';
  if (isExactDemoId(pathTrackId)) {
    req.user = { uid: 'demo-user', email: 'demo@3wm-sonik.io' } as DecodedIdToken;
    req.dbUser = { uid: 'demo-user', email: 'demo@3wm-sonik.io', name: 'Demo Producer', role: 'Artist' };
    return next();
  }
  // ... rest unchanged
};
```

```ts
// src/middleware/csrf.ts — same exact-match swap, replacing the startsWith/includes checks
import { isExactDemoId } from '../config/demoIds';
// ...
if (isExactDemoId(pathTrackId)) {
  return next();
}
```

- `req.path.includes('/demo-')` / `.includes('demo-track-1')` substring checks are deleted
  entirely in both files — they are what let any id merely *containing* `/demo-` qualify.
- A request for `id = 'demo-track-999-hacker'` (starts with `demo`, not in the allowlist) now
  falls through to the normal authenticated/rejected path in both `requireAuth` and
  `csrfValidate` — satisfies Criterion 2.
- The `GET /` list route's own unauthenticated demo-tracks array (lines ~207–264 of
  `tracks.routes.ts`) is unaffected — it never calls `requireAuth`'s bypass path; it's an
  intentional unauthenticated read that returns a hardcoded array when `req.user` is absent,
  and is not part of the bypass vulnerability.

**3b. Secret fail-fast at startup (`src/config/environment.ts`)**

Root cause identified during grounding: `loadConfig()` always resolves `jwtSecret`/
`sessionSecret` to a non-empty value via `||`, so `validateConfig()`'s existing production
check (`if (!value || value === '')`) can never trigger — the hardcoded default always "passes"
that check. The fix removes the fallback from `loadConfig()` for the production path and moves
the environment-sensitive default resolution into `validateConfig()` itself:

```ts
// src/config/environment.ts
const DEV_ONLY_JWT_FALLBACK = '3wm_sonik_default_jwt_secret_key_minimum_32_characters_long_2026';
const DEV_ONLY_SESSION_FALLBACK = '3wm_sonik_default_session_secret_key_minimum_32_characters_long_2026';

private loadConfig(): EnvironmentConfig {
  return {
    // ...
    jwtSecret: getEnv('JWT_SECRET') ?? '', // no default here
    sessionSecret: getEnv('SESSION_SECRET'), // stays optional/undefined if unset
    // ...
  };
}

private validateConfig(): void {
  const isProd = this.config.nodeEnv === 'production';

  if (isProd) {
    if (!this.config.jwtSecret) {
      throw new EnvironmentValidationError(['JWT_SECRET']);
    }
    if (!this.config.sessionSecret) {
      throw new EnvironmentValidationError(['SESSION_SECRET']);
    }
  } else {
    // Development/test-only fallback — never reachable when nodeEnv === 'production'.
    if (!this.config.jwtSecret) this.config.jwtSecret = DEV_ONLY_JWT_FALLBACK;
    if (!this.config.sessionSecret) this.config.sessionSecret = DEV_ONLY_SESSION_FALLBACK;
  }
  // ... existing missingVars / numeric / nodeEnv checks continue to run after this block
}
```

- `jwtSecret`'s type changes from `string` to allow a transient `''`/`undefined` state before
  `validateConfig()` runs; `EnvironmentConfig.jwtSecret` stays declared `string` (always
  populated by the time `getConfig()` is callable, since the constructor throws before
  returning otherwise) — no caller-facing type change.
- Throwing `EnvironmentValidationError` at `new EnvironmentConfigService()` construction time
  (module load, i.e. `server.ts` import time, happens before `startServer()`'s own try/catch at
  `server.ts:58-67`) means `server.ts`'s existing `process.exit(1)` fail-fast path is reused
  automatically — no new signal-handling code needed for this criterion specifically.
- Satisfies Criterion 3/4 (fail fast in production, no fallback reachable) and Criterion 5
  (dev-only fallback stays reachable only in the `else` branch, i.e. only when
  `nodeEnv !== 'production'`).

**3c. Gemini/Lyria provider key proxying**

- New server-side route group, e.g. `src/routes/ai.routes.ts` (or extend an existing AI-adjacent
  routes file) exposing endpoints like `POST /api/v1/ai/lyria/music` and
  `POST /api/v1/ai/council/interact`, each `requireAuth`-gated, each reading
  `envConfig.getConfig().geminiApiKey` (server-side only, already defined in
  `environment.ts`'s non-`VITE_`-prefixed `GEMINI_API_KEY` lookup) and calling the same
  underlying Gemini/Lyria SDK logic currently duplicated client-side in
  `lyriaRealtimeEngine.ts`, `GeminiLiveCouncilBar.tsx`, `geminiInteractionsService.ts`, and
  `lyriaMusicService.ts`.
- Each of those four client-side files is changed to call the new server route via `fetch`
  (with the user's bearer token) instead of reading `import.meta.env.VITE_GEMINI_API_KEY`
  directly and instantiating a client-side SDK client with it.
- `.env.example` and any deployment config documentation are updated to mark
  `VITE_GEMINI_API_KEY` as removed/deprecated in favor of a server-only `GEMINI_API_KEY`
  (already present in `environment.ts`'s schema, confirmed during grounding — no new env var
  name needs inventing).
- This is the one sub-change in this plan most likely to need UI/UX follow-up (loading states
  for a network round-trip that was previously synchronous-feeling against a directly-held
  client SDK) — flagged in "Risk and Rollback."

**3d. Verification:** `npm run type-check`, `npm run build`, and `npx vitest run` with new
tests for: (i) the narrowed demo-id matcher (`isExactDemoId` unit tests covering exact match,
prefix-only, substring-only, and path-contains cases), (ii) `EnvironmentConfigService`
throwing in a mocked `NODE_ENV=production` + unset `JWT_SECRET`/`SESSION_SECRET` environment
(module re-import per test via `vi.resetModules()` since it's a singleton), and (iii) a grep-
style or bundle-inspection test asserting `VITE_GEMINI_API_KEY` no longer appears in the four
previously-cited client files.

### Requirement 4 — Server runtime reliability

**4a. Gemini Live bridge (`server.ts` + new `src/services/geminiLiveServerBridge.ts`)**

Because `GeminiLiveSession` (in `geminiLiveClient.ts`) is browser-oriented and unusable inside
`server.ts` as-is (confirmed during grounding), the design adds a new, Node-native bridge module
rather than importing that class directly — this is the one place this design deviates from the
literal "wire `ws` events to `geminiLiveClient.ts`" wording in Criterion 1, and does so to keep
the fix buildable under `npm run build`'s Node/esbuild target:

```ts
// src/services/geminiLiveServerBridge.ts (new)
import WebSocket from 'ws';
import { envConfig } from '../config/environment';
import { logger } from '../lib/logger';

export class GeminiLiveServerBridge {
  private upstream: WebSocket | null = null;

  constructor(private clientSocket: WebSocket, private agentId: 'emar' | 'ricky' | 'kingpin') {}

  connect() {
    const apiKey = envConfig.getConfig().geminiApiKey;
    if (!apiKey) {
      this.clientSocket.close(1011, 'Gemini Live not configured on server');
      return;
    }
    const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=${apiKey}`;
    this.upstream = new WebSocket(url);

    this.upstream.on('open', () => { /* send setup message, same shape as GeminiLiveSession.connect */ });
    this.upstream.on('message', (data) => this.clientSocket.send(data));
    this.upstream.on('error', (err) => {
      logger.error('[GeminiLiveBridge] upstream error', err);
      this.clientSocket.close(1011, 'Upstream error');
    });
    this.upstream.on('close', () => this.clientSocket.close());
  }

  forwardClientMessage(message: WebSocket.RawData) {
    if (this.upstream?.readyState === WebSocket.OPEN) this.upstream.send(message);
  }

  close() {
    this.upstream?.close();
  }
}
```

This reuses the **protocol shape** already proven in `GeminiLiveSession` (the `setup`/
`realtimeInput.mediaChunks`/`serverContent.modelTurn.parts` JSON message contract and the
per-agent model/voice config in `COUNCIL_AGENTS`) without reusing its browser-only transport and
audio-capture code — `councilTools`/`COUNCIL_AGENTS` are imported directly since they are
already plain data with no DOM dependency.

`server.ts`'s WS block becomes:

```ts
wss.on('connection', (ws: WebSocket, request: any) => {
  logger.info('[LiveAudio] WebSocket connection established from UI.');
  const sessionId = request.url.split('/').pop();
  const bridge = new GeminiLiveServerBridge(ws, 'emar'); // agent selection TBD by query param
  bridge.connect();

  ws.on('message', (message) => bridge.forwardClientMessage(message));
  ws.on('error', (err) => {
    logger.error(`[LiveAudio] WebSocket error (session ${sessionId}):`, err);
    ws.close();
  });
  ws.on('close', () => {
    logger.info('[LiveAudio] WebSocket connection closed.');
    bridge.close();
  });
});
```

The stale line-180 comment ("For now, we will simulate a connection and echo audio back...")
is deleted and replaced with an accurate comment describing the bridge.

**4b. Upgrade-time authentication**

```ts
server.on('upgrade', (request: any, socket: any, head: any) => {
  const url = request.url || '';
  if (!url.startsWith('/ws/live/')) {
    socket.destroy();
    return;
  }
  const sessionId = url.split('/').pop();
  const token = new URL(url, 'http://internal').searchParams.get('token');
  verifySessionToken(sessionId, token) // new helper: reuses adminAuth.verifyIdToken, same
    .then((ok) => {                    // verification primitive requireAuth already uses
      if (!ok) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws: any) => wss.emit('connection', ws, request));
    })
    .catch(() => { socket.destroy(); });
});
```

`verifySessionToken` is a small new helper in `src/services/geminiLiveServerBridge.ts` (or
`auth.ts`) that calls the same `adminAuth.verifyIdToken(token)` Firebase Admin primitive
`requireAuth` already uses — no new auth mechanism, just applied at the upgrade boundary instead
of only on HTTP routes. The client (`GeminiLiveCouncilBar.tsx` or wherever the WS is opened)
must now pass its Firebase ID token as a `?token=` query param (WS upgrade requests cannot carry
custom headers from browser `WebSocket` without a subprotocol trick) — a client-side change
coupled to this fix, flagged in "Risk and Rollback."

**4c. Process-level safety net**

```ts
// server.ts, added once at module scope inside startServer() or just above it
process.on('unhandledRejection', (reason) => {
  logger.error('[Process] Unhandled promise rejection:', reason);
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  logger.error('[Process] Uncaught exception:', err);
  process.exit(1);
});

function gracefulShutdown(signal: string) {
  logger.info(`[Process] Received ${signal}, shutting down gracefully...`);
  wss.clients.forEach((client) => client.close(1001, 'Server shutting down'));
  server.close(() => {
    logger.info('[Process] HTTP server closed. Exiting.');
    process.exit(0);
  });
  // Safety timeout in case some socket never closes.
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
```

Placed after `wss`/`server` are constructed (so they're in closure scope) but the
`process.on('unhandledRejection'/'uncaughtException')` handlers are registered at the very top
of `startServer()`, before any async work, so they catch failures during Firebase Admin init
too.

**4d. Test coverage** — new `server.test.ts` using `supertest` against the exported Express
`app` (requires a small refactor: `startServer()`'s `app`/`server`/`wss` construction must be
separable from the `server.listen(...)` call so tests can mount the app without binding a real
port — e.g. export an `createApp()`/`createServer()` factory used by both `startServer()` and
the test file) plus a mock `ws` client (using the `ws` package's own client mode, or a
lightweight mock) exercising: upgrade rejection on missing/invalid token, `ws.on('error')` not
crashing the process, and `SIGTERM` triggering `wss`/`server` close calls (spy-asserted, not a
real process exit in-test). Per `CLAUDE.md`/Requirement 4 Criterion 6, the real Gemini Live
upstream is mocked (`vi.mock('ws')` for the outbound `GeminiLiveServerBridge` connection) rather
than hitting Google's live endpoint.

**4e. Verification:** `npm run type-check`, `npm run build` (esbuild bundles `server.ts`, so
the `app`/`server` factory refactor must stay CJS/ESM-compatible with the existing build
command), `npx vitest run`.

### Requirement 5 — Backend correctness and auth

**5a. `functions/src/index.ts` — stop fabricating completion**

```ts
export const onGenerationJobCreated = functions.firestore
  .document('generation_jobs/{jobId}')
  .onCreate(async (snap, context) => {
    const jobId = String(context.params.jobId);
    functions.logger.info(`New generation job received: ${jobId}`);

    await snap.ref.update({
      status: 'processing',
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    // TODO: Dispatch task to the 3WM Orchestrator (Kappachino Emar, Ricky, Kingpin).
    // Mirrors supabase/functions/process-audio and job-callbacks: leave the job in a
    // non-fabricated state until real dispatch exists, rather than claiming completion.
    functions.logger.warn(
      `Generation job ${jobId} has no orchestrator dispatch implemented yet; ` +
      `leaving status as 'processing' (not_implemented) instead of fabricating completion.`
    );
  });
```

The second `snap.ref.update({ status: 'completed', assetUrl: 'https://placeholder.url/...' })`
call is deleted outright. The job is left in `processing` (functionally the `not_implemented`
state the criterion asks for — there is no existing `not_implemented` enum value in the current
`generation_jobs` schema, so reusing the already-present `processing` status, with a clear log
line, is the minimal-schema-impact choice; introducing a brand-new status string would require a
coordinated client-side change to every UI that switches on job status, which is out of scope
for this plan unless the product owner requests it).

**5b. Supabase `api` edge function auth (`supabase/functions/api/index.ts`)**

```ts
// Replace the "header exists" check with the process-audio pattern:
const authHeader = req.headers.get('Authorization');
if (!authHeader?.startsWith('Bearer ')) {
  return new Response(JSON.stringify({ error: 'Unauthorized: missing bearer token' }), {
    status: 401,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

const supabaseClient = createClient(supabaseUrl, supabaseAnonKey, {
  global: { headers: { Authorization: authHeader } },
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data: userData, error: userError } = await supabaseClient.auth.getUser();
if (userError || !userData?.user) {
  return new Response(JSON.stringify({ error: 'Unauthorized: invalid token' }), {
    status: 401,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}
// ... proceed to embed/upsert/query/delete only past this point
```

This is a line-for-line copy of `process-audio/index.ts`'s already-hardened pattern (confirmed
during grounding), applied before the existing `path.endsWith(...)` routing logic in `api/index.ts`.

**5c. `firestore.rules` — `generation_jobs` create allowlist**

Current:
```
allow create: if request.auth != null && request.resource.data.userId == request.auth.uid;
```

Corrected: Criterion 5's text requires the create rule to "enforce a field allowlist," which is
stricter than just blocking the two attacker-relevant fields — a `status`/`assetUrl` check alone
is a denylist on two fields, not an allowlist on the whole document. The design adds an explicit
`hasOnly(...)` field allowlist on top of the `status == 'pending'` / no-`assetUrl` checks so the
rule is a true allowlist, satisfying the criterion's literal wording:

```
allow create: if request.auth != null
  && request.resource.data.userId == request.auth.uid
  && request.resource.data.status == 'pending'
  && !('assetUrl' in request.resource.data)
  && request.resource.data.keys().hasOnly(
       ['userId', 'status', 'prompt', 'type', 'createdAt']
     );
```

The exact allowed field list (`['userId', 'status', 'prompt', 'type', 'createdAt']`) is this
design's best reconstruction from the fields `onGenerationJobCreated` and the client-facing job
type actually use; it must be verified against `src/types`'s `GenerationJob`-equivalent interface
at implementation time and adjusted to match the real client-writable field set — the binding
requirement is "field allowlist that prevents a client-settable `completed` status +
`assetUrl`," which the `status == 'pending'` + `!('assetUrl' in ...)` + `hasOnly(...)` combination
enforces regardless of the exact allowlist contents. This forces every client-created job to
start as `status: 'pending'` with no `assetUrl` field present at all and with no field outside
the allowlist present; only server-side code (Admin SDK, which bypasses rules) can later set
`processing`/`completed`/`assetUrl`, or any field not in the create-time allowlist. The `update`
rule is unchanged (still requires `resource.data.userId == request.auth.uid`, i.e. owner-only).

**5d. Open decision deferral** — per Criterion 3 and the Introduction's second open decision,
this design does not pick Firebase or Supabase as long-term authoritative; 5a/5b/5c make both
platforms consistent (neither fabricates success, both validate caller identity) so whichever
platform is later chosen retains the hardened behavior.

**5e. Verification:** `cd functions && npm run build` for 5a (noting the lockfile caveat from
Requirement 7, which must be resolved first or `npm ci` fails before `build` can even run —
see "Sequencing and Dependencies"); manual verification documented in the PR/commit description
for 5b/5c since no Supabase edge-function or rules-emulator automated harness currently exists
in this repo (grounding did not find one) — Criterion 6 explicitly allows this fallback.

### Requirement 6 — CI/build pipeline truthfulness

Given the open decision in the Introduction is about *scope*, not CI mechanics, and
`requirements.md` Criterion 1 gives two explicit options ("(a) stop treating lint as a hard gate
... or (b) fix the root cause first"), this design picks **(b) for the ESLint project-boundary
root cause** (it's a small, well-understood config fix — see 6a) combined with **(a) for the
general "thousands of pre-existing violations" gate** (soften to non-blocking until that larger
backlog is separately worked through), since `CLAUDE.md` itself already treats lint as
diagnostic-only.

**6a. `eslint.config.js` — fix the project-boundary root cause**

```js
{ ignores: ['dist', 'node_modules', 'coverage', 'supabase', 'remotion', 'scripts/archive'] },
{
  // existing type-aware block, files: ['**/*.{ts,tsx}'], unchanged except the ignores above
  // now actually exclude supabase/** and remotion/** from this type-aware pass
},
{
  // NEW: non-type-aware block for scripts/*.ts, so typescript-eslint's project service
  // never needs to resolve an enclosing tsconfig for these files
  files: ['scripts/*.ts'],
  extends: [js.configs.recommended, ...tseslint.configs.recommended], // no recommendedTypeChecked
  languageOptions: {
    ecmaVersion: 2020,
    globals: { ...globals.node },
    parserOptions: { project: false },
  },
},
{
  // NEW: functions/ gets its own correctly-pathed type-aware block pointing at its own tsconfig
  files: ['functions/src/**/*.ts'],
  languageOptions: {
    parserOptions: { project: './functions/tsconfig.json', tsconfigRootDir: import.meta.dirname },
  },
},
```

This directly targets the mechanism confirmed during grounding: root `tsconfig.json` already
excludes `supabase`/`remotion` but `eslint.config.js`'s top-level `ignores` array didn't mirror
that, and `scripts/*.ts` was included by `**/*.{ts,tsx}` with no tsconfig covering it at all.

**6b. Workflow gating (`ci-cd.yml`, `pre-ship.yml`)**

- `npm run lint` step in both workflows gets `continue-on-error: true` added (matching the
  pattern the repo already uses for `npm audit` in both files) **until** a follow-up pass (not
  in this plan's scope — Requirement 6 only commits to the parse-failure root cause, not
  zeroing out the "thousands of errors" style/type-safety backlog) brings the full lint run
  clean enough to re-promote to a hard gate.
- `pre-ship.yml`'s coverage-threshold step (the `jq`-based 80% check) gets removed/commented
  out with a tracking comment, since `CLAUDE.md` states the suite has "substantial failures" —
  re-enabling it is gated on Requirement 8's coverage work actually landing and
  `npx vitest run --coverage` being demonstrably at-or-above 80%, per Criterion 2's explicit
  "either/or."
- Both workflows' `npm run test:coverage` invocation is replaced with `npm run test:ci`
  (new script, see 6c) for the required gate, keeping `test:coverage` (now also fixed, 6c) for
  the optional Codecov upload step only — satisfies Criterion 3.

**6c. `package.json` script fix**

```json
{
  "scripts": {
    "test:ci": "vitest run",
    "test:coverage": "vitest run --coverage"
  }
}
```

(One-character-class fix confirmed by grounding: current value is `"vitest --coverage"`.)

**6d. `docs/CI_CD_PIPELINE_CONFIGURATION.md` labeling**

Add a header banner: **"STATUS: PROPOSED — partially applied as of this remediation; see
`.github/workflows/ci-cd.yml` / `pre-ship.yml` for the current, real gating behavior."** This
satisfies Criterion 6 regardless of how much of the doc's `quality-gates.yml` consolidation
proposal is actually merged in this pass (6b only partially applies it — it does not create the
new consolidated `quality-gates.yml` file, to keep this change minimal and reviewable); the doc
must not claim to describe the live pipeline until it matches 1:1.

**6e. Verification:** `npm run lint` is allowed to still report pre-existing violations
(diagnostic only, per Criterion 7) but must no longer *fail to parse* `supabase/functions/**`
or `scripts/*.ts` — verified by running `npm run lint` and confirming no "parser error" /
"Parsing error: ... was not found by the project service" messages remain for those paths (grep
the output). `npx vitest run --coverage` is the command used to validate the coverage gate
decision in 6b, not `npm run test:coverage` directly in CI automation (still fine for local
manual use now that it's fixed).

### Requirement 7 — Cost/rate-limit and dependency hygiene

**7a. Rate limiting on `vector.routes.ts`**

```ts
import { moderateRateLimit } from '../middleware/rateLimit'; // reuse existing exported limiter

router.post('/embed', requireAuth, moderateRateLimit, async (req, res) => { /* unchanged body */ });
router.post('/upsert', requireAuth, moderateRateLimit, async (req, res) => { /* unchanged body */ });
router.post('/query', requireAuth, moderateRateLimit, async (req, res) => { /* unchanged body */ });
router.post('/delete', requireAuth, moderateRateLimit, async (req, res) => { /* unchanged body */ });
```

Reuses `moderateRateLimit` (already Redis-backed per `rateLimit.ts`, confirmed during
grounding) rather than defining a new limiter — matches "the pattern already used in
`tracks.routes.ts`" per Criterion 1 with minimal new surface. A dedicated
`vectorOperationRateLimit` with tighter limits may be warranted given these call paid
OpenAI/Gemini/Pinecone APIs, but reusing an existing exported limiter is the smallest change
that satisfies the criterion; tightening the specific threshold is a follow-up tuning decision,
not a blocker.

**7b. Fail-loud ElevenLabs key (`src/utils/audioHelpers.ts` lines 28, 66)**

```ts
const elevenLabsApiKey = process.env.VITE_ELEVENLABS_API_KEY;
if (!elevenLabsApiKey) {
  throw new Error(
    'Misconfiguration: VITE_ELEVENLABS_API_KEY is not set in the server environment. ' +
    'Refusing to substitute a placeholder credential.'
  );
}
```

Both call sites (lines 28 and 66) get this same guard. Because both are already inside
`try { ... } catch (err) { logger.error(...); return Buffer.alloc(1024); }` blocks, the thrown
error is caught by the existing handler and logged loudly (via `logger.error`, already wired)
rather than crashing the request — "fail loudly" is satisfied via the existing error-logging
path, not a process crash, consistent with not degrading availability for an otherwise
non-fatal missing-optional-feature condition. If stricter behavior (hard 500 to the caller) is
preferred, the call sites in `tracks.routes.ts`'s `generateAIAudioBuffer` usage can check for
this specific error type and propagate a 503 — left as an implementation-time choice since
`requirements.md` only requires "fail loudly," not a specific HTTP status.

**7c. `npm audit` remediation — documented plan, not a fix in this pass**

New doc section (in `docs/3WM_SONIK_MEGA_IMPLEMENTATION_PLAN.md` once Requirement 9 designates
it authoritative, or a standalone `docs/DEPENDENCY_REMEDIATION_PLAN.md` referenced from there)
containing: the exact `npm audit` severity breakdown (5 critical/44 high/48 moderate/6 low,
sourced from `requirements.md`/the Audit, not re-run blind), the specific `@remotion/*`
breaking-change upgrade path as the primary candidate, `ws`/`zod` advisory IDs pulled in
transitively, and an explicit statement that `npm audit fix --force` is not to be run
unreviewed. This plan document is the deliverable for Criterion 3 — no dependency version
bump is performed in this design pass itself (the open decision in the Introduction is
explicitly left to the product/security owner).

**7d. `functions/` lockfile regeneration**

Regenerate `functions/package-lock.json` (`cd functions && rm -f package-lock.json && npm
install`, or `npm install @emnapi/core@1.11.3 @emnapi/runtime@1.11.3 --save-exact` plus
resolving the `@emnapi/wasi-threads` mismatch) so `npm ci` succeeds; separately decide/document
whether to bump `functions/package.json`'s `"engines"` field from Node 20 to Node 22 (matching
the runtime that's actually being used) or pin CI to Node 20 for this package specifically —
either resolves the `EBADENGINE` warning, and Criterion 4 accepts documenting the choice instead
of mandating one.

**7e. Electron packaging documentation**

Any doc claiming a packaged desktop app exists (if found beyond what's already corrected under
Requirement 2) gets corrected to: "`npm run desktop:build` performs a TypeScript compile only
(`tsc -p desktop/tsconfig.json`); no `electron-builder`/`electron-forge` installer pipeline
(AppImage/dmg/exe) is configured." No code change.

**7f. Dependency-tree usage assessment**

A documented table (new section in the dependency remediation doc from 7c, or a standalone
`docs/DEPENDENCY_USAGE_AUDIT.md`) listing `firebase-tools`, the AWS/Azure/GCP SDK packages,
the Apify/crawlee stack, `@remotion/cli`'s ffmpeg binaries, and both `webpack`+`@rspack`, each
annotated "in active use by `<file/feature>`" or "candidate for removal — no import found."
This is an assessment deliverable only; no package is removed in this pass per Criterion 6.

**7g. Verification:** `npx vitest run` with new tests for 7a (rate-limit 429 after N requests,
mocking the Redis-backed limiter the same way existing `tracks.routes.ts` rate-limit tests do,
if any exist — otherwise following the same mocking approach used for other Redis-backed
middleware tests in the suite) and 7b (missing-key throws/logs, mocking `process.env` per
`CLAUDE.md`'s "unconfigured external API keys" testing rule); `npm run type-check` / `npm run
build`; `cd functions && npm ci && npm run build` only after 7d lands (sequencing dependency,
see below).

### Requirement 8 — Test coverage and quality debt

**8a. New unit tests, `agents/`/`audio/`-adjacent first** — per the Audit's stated fix order,
prioritize `src/agents/` (26 source files, 3 tests) and audio-adjacent modules before
`src/components/`, `src/collaboration/`, `src/hooks/`, `src/lib/`. Each new test file follows
the existing Vitest conventions already in the 3-test baseline for `agents/` (same mocking
style for any AI provider calls, per the non-functional requirement to mock externals).

**8b. `done()` callback removal**

`src/audio/qualityPresets.test.ts` (lines 50, 53, 228, 232, 238, 249) and
`src/services/projectStore.test.ts` (lines 87, 92, 191, 194): convert each
`it('...', (done) => { ...; done(); })` to `it('...', async () => { await ...; })`, or to a
`Promise`-returning test body where the original used `done()` inside a callback (e.g.
`someAsyncApi((err, result) => { if (err) return done(err); expect(...); done(); })` becomes
`await new Promise<void>((resolve, reject) => someAsyncApi((err, result) => { if (err) return
reject(err); expect(...); resolve(); }))`), per `CLAUDE.md`'s own stated remediation.

**8c. `validateRequest.ts` adoption**

`billing.routes.ts`, `dashboard.routes.ts`, `n8n.routes.ts`, `vector.routes.ts`,
`settings.routes.ts` each get zod schemas added to `src/schemas/api.schemas.ts` (extending the
existing file that already holds `trackUploadSchema`) and `validateRequest(schema)` inserted
into each route, matching the `tracks.routes.ts`/`voice.routes.ts` pattern exactly. The specific
fix called out in Criterion 3 — `billing.routes.ts`'s `amountUsd` — gets a schema like:

```ts
export const paymentIntentSchema = z.object({
  amountUsd: z.number().positive().max(100_000), // bounds chosen to match realistic stem/pack pricing
  workspaceId: z.string().min(1),
  description: z.string().optional(),
  metadata: z.record(z.string(), z.string()).optional(),
});
```

replacing the current `Number(amountUsd)` cast with no bounds check; `validateRequest` rejects
`NaN`/negative/out-of-range values with `400` before `stripeService.createPaymentIntent` is ever
called.

**8d. Winston logger adoption**

`server.ts`, `src/middleware/security.ts`, `src/routes/billing.routes.ts`, `src/lib/redis.ts`:
replace `console.log`/`console.warn`/`console.error` calls with the existing
`import { logger } from '../lib/logger'` (or relative path from `server.ts`) and the matching
`logger.info`/`logger.warn`/`logger.error` call. No behavior change beyond output
routing/formatting; `redis.ts`'s 14 confirmed `console.*` call sites (grounded via grep) all
become `logger.*` equivalents at the same log level.

**8e. `billing.routes.test.ts` — explicit Stripe mock**

```ts
vi.mock('stripe', () => {
  return {
    default: vi.fn().mockImplementation(() => ({
      checkout: { sessions: { create: vi.fn().mockResolvedValue({ id: 'cs_test', url: 'https://stripe.test/cs_test?plan=PRO' }) } },
      // ... other methods used by stripeService.ts, mocked per method actually exercised by the test file
      webhooks: { constructEvent: vi.fn() },
    })),
  };
});
```

Added at the top of `src/routes/__tests__/billing.routes.test.ts`, so the test's isolation from
a real Stripe client no longer depends on `STRIPE_SECRET_KEY` being absent from the test
environment (the actual current safety net, confirmed during grounding) — it's hermetic by
construction instead. **This same test file must also be updated in the same change as
Requirement 1c** (adding `requireAuth`) — every existing request in this file currently sends
no `Authorization` header and expects `200`/`400`; once `requireAuth` is added those requests
will receive `401` instead. The updated tests attach a mocked/valid bearer token (reusing
whatever `requireAuth` test-mocking convention `tracks.routes.ts`'s own test file already uses,
if present, for consistency) for the success-path assertions, and add new explicit 401-without-
auth assertions.

**8f. Cross-reference with Requirement 4** — `server.ts` coverage work (Requirement 4 Criterion
6) is the same deliverable as this requirement's "zero test files for `server.ts`" gap
(Criterion 7); it is designed once, under Requirement 4's "4d," and simply also counts here —
no duplicate work.

**8g. Verification:** `npx vitest run --coverage`, comparing `src/agents/`, `src/components/`,
`src/collaboration/`, `src/hooks/`, `src/lib/` coverage numbers against the pre-remediation
baseline (captured once, before 8a–8e land, as a snapshot — see "Sequencing" below) to
demonstrate "measurable improvement" per Criterion 6; `npm run type-check` / `npm run build`.

### Requirement 9 — Documentation consolidation

No code change. Performed **after** Requirements 1–8 land (explicit dependency, Criterion 5):

- `docs/3WM_SONIK_MEGA_IMPLEMENTATION_PLAN.md` is annotated as the single authoritative backlog
  document; a short "Superseded documents" note is added pointing at the 6 archived audits, this
  plan's own `requirements.md`/`design.md`, and the CI doc track, explaining each is either
  archived-for-provenance or (for this remediation plan's own docs) closed-out once its tasks
  ship.
- `docs/archive/README.md` gains a "Resolved since archiving" addendum listing: `server.ts`
  refactor (202 lines, not 2900 — already true today, confirmed during grounding, not something
  this plan causes), OpenAI adapter implemented (not stubbed — also already true today), and
  Redis-based rate limiting as the stated production path (also already true — `rateLimit.ts`
  grounding confirmed `redis*RateLimit.middleware()` exports are what routes actually use).
  These three are **already resolved in the current codebase**; Requirement 9's job is purely to
  mark them so in the doc, not to resolve them (they were never broken by this plan).
- `docs/3WM_SONIK_MEGA_IMPLEMENTATION_PLAN.md`'s quantitative test-failure baseline gets the
  literal label: **"As of commit `204b0ae` — rerun `npx vitest run` before relying on these
  exact counts."**

**Verification:** `npm run type-check` / `npm run build` as a sanity check only (per Criterion
4) — these must be unaffected since no source file changes.

### Requirement 10 — Remaining low-severity polish items

**10a. `dangerouslyAllowBrowser` boundary check (`unifiedAIService.ts` `OpenAIAdapter`)**

Grounding found `OpenAIAdapter` is only instantiated server-side via
`getUnifiedAIService({ provider: 'elevenlabs'/'openai', ... })` calls inside
`src/utils/audioHelpers.ts` (Node-only module, imports `db`/`firebaseBreaker`) and similar
server route files — no `src/components/**` or other browser-bundled file was found importing
`unifiedAIService.ts`'s OpenAI path in this grounding pass. This design's action: add an
explicit boundary-check test (a Vitest test that statically imports `unifiedAIService.ts` and
asserts, via a lightweight AST/import-graph check or simply documents the manual grep/`npm run
build` bundle-analysis result, that it is not reachable from any Vite entry chunk) and change the
code comment from "Required for JSDOM test environments" to accurately state it is also a
defense-in-depth flag for a module that is currently server-only, with a `// eslint-disable`-
adjacent note that this must be re-verified if the module's import graph changes. If a future
grep finds a browser-reachable import path, the fix is to set `dangerouslyAllowBrowser: false`
(default) and ensure no browser code path ever constructs this adapter directly — not addressed
here since grounding found no current violation.

**10b. `ScriptProcessorNode` sweep**

Confirmed single remaining usage: `src/audio/geminiLiveEngine.ts:175`. This design documents it
with an inline code comment explaining it is a known, tracked exception (`// TODO(Req 10.2):
migrate to AudioWorkletNode — see docs/AUDIT_2026-12-19.md #30`) rather than migrating it in
this pass, since an `AudioWorkletNode` rewrite of the Gemini Live audio pipeline is nontrivial
and risks destabilizing the one live-audio path Requirement 4 is simultaneously hardening at the
transport layer — doing both at once in one plan raises regression risk for no corresponding
acceptance-criterion requirement (Criterion 2 only requires "migrated... or explicitly justified
if migration is not yet feasible"). The repo-wide grep sweep itself (confirming no other
occurrences beyond this one and the already-removed `engine.ts` instance) is performed and its
result recorded in the PR description.

**10c. CSRF token storage — already resolved, documentation-only**

Grounding confirmed `src/middleware/csrf.ts` is **already Redis-backed** (`redisClient.get/set`
with `csrf:${sessionToken}` keys and TTL-based expiration), not the archived in-memory `Map`.
No code change. The fix is purely to update the Audit/backlog tracking (as part of Requirement
9's consolidation pass, or a standalone note) to say: "CSRF storage status re-checked
2026-12-19: Redis-backed, suitable for multi-instance production use; the archived `Map`-based
finding is resolved and should not be re-flagged."

**10d. `noUnusedLocals`/`noUnusedParameters` consistency**

Confirmed current state: root `tsconfig.json` sets both to `false` explicitly;
`functions/tsconfig.json` sets `noUnusedLocals: true` (no `noUnusedParameters` entry found);
`desktop/tsconfig.json` was not found to set either (inherits TypeScript's own default of
`false`). Design decision: standardize on **ESLint's `@typescript-eslint/no-unused-vars`** as
the single enforcement layer (it already exists, already configured with
`argsIgnorePattern: '^_'`/`varsIgnorePattern: '^_'` in `eslint.config.js`'s main block, and
already applies repo-wide more consistently than three separately-maintained tsconfig flags) —
set `noUnusedLocals: false` / `noUnusedParameters: false` explicitly in all three tsconfigs
(root already correct; add explicit `false` entries to `functions/tsconfig.json` and
`desktop/tsconfig.json` so the choice is self-documenting rather than relying on an implicit
default), and extend the new `functions/src/**/*.ts`-scoped ESLint block from Requirement 6a to
also cover `desktop/**/*.ts` so the one enforcement layer actually reaches all three
compilation units.

**10e. Verification:** `npm run type-check`, `npm run build`, `npm run desktop:build`, and
`npx vitest run` for 10a's new boundary-check test.

## Data Models

### Core structures introduced or changed

```ts
// src/middleware/trackOwnership.ts
export interface TrackRequest extends AuthRequest {
  track?: Track; // populated by requireTrackOwnership on success
}

// src/config/demoIds.ts
export const DEMO_TRACK_IDS: ReadonlySet<string>;
export function isExactDemoId(id: string | undefined): boolean;

// src/config/environment.ts — EnvironmentConfig unchanged in shape; jwtSecret/sessionSecret
// resolution semantics change (see Req 3b) but the exported type keeps:
interface EnvironmentConfig {
  jwtSecret: string;       // always populated by the time getConfig() is reachable
  sessionSecret?: string;  // stays optional in type; enforced non-empty in production at runtime
  // ...unchanged fields
}

// src/services/geminiLiveServerBridge.ts (new)
export class GeminiLiveServerBridge {
  constructor(clientSocket: WebSocket, agentId: 'emar' | 'ricky' | 'kingpin');
  connect(): void;
  forwardClientMessage(message: WebSocket.RawData): void;
  close(): void;
}

// src/schemas/api.schemas.ts — additions
export const paymentIntentSchema: ZodSchema; // amountUsd bounded, replaces ad-hoc Number() cast
// + one schema per newly-validated route in dashboard/n8n/vector/settings routes
```

### Firestore rules structure (before/after)

```mermaid
graph TB
    subgraph Before["Before (firestore.rules)"]
        B1["tracks: allow write if request.resource.data.userId == uid<br/>(create+update+delete share one rule;<br/>delete always denied, update ignores existing owner)"]
        B2["generation_jobs: allow create if request.resource.data.userId == uid<br/>(no field allowlist — client can set status/assetUrl)"]
    end
    subgraph After["After"]
        A1["tracks: allow create (request.resource check)<br/>allow update (resource + request.resource check)<br/>allow delete (resource check only)"]
        A2["generation_jobs: allow create if userId matches<br/>AND status == 'pending' AND assetUrl absent<br/>AND keys().hasOnly(field allowlist)"]
    end
    B1 -->|split + existing-doc check added| A1
    B2 -->|field allowlist added| A2
```

### Webhook verification result shape

```ts
// Conceptual contract added at the billing.routes.ts boundary (no new exported type strictly
// required, but documented here for clarity):
type WebhookVerificationOutcome =
  | { verified: true; event: Stripe.Event }
  | { verified: false; reason: 'missing-signature' | 'invalid-signature' | 'not-configured' };
```

## Business Process

### Process 1: Authenticated track access with ownership enforcement

```mermaid
sequenceDiagram
    participant C as Client
    participant A as requireAuth
    participant O as requireTrackOwnership
    participant H as Route Handler
    participant DB as Firestore (Admin SDK)

    C->>A: GET /api/v1/tracks/:id (Bearer token)
    A->>A: verifyIdToken
    A-->>C: 401 if invalid/missing token
    A->>O: next() with req.user.uid set
    O->>DB: db.collection('tracks').doc(id).get()
    DB-->>O: doc (exists or not)
    alt doc missing and id in DEMO_TRACK_IDS
        O->>H: next() (demo fallback path, no req.track)
    else doc missing
        O-->>C: 404 Track not found
    else track.userId !== uid
        O-->>C: 403 Forbidden
    else owner matches
        O->>H: next() with req.track populated
        H-->>C: 200 track JSON
    end
```

### Process 2: Stripe webhook signature verification

```mermaid
sequenceDiagram
    participant S as Stripe
    participant E as server.ts (express.raw scoped route)
    participant R as billing.routes.ts /webhook
    participant SS as stripeService.constructWebhookEvent
    participant BS as billingService.handleStripeWebhook

    S->>E: POST /api/v1/billing/webhook (raw body + Stripe-Signature header)
    E->>R: raw Buffer body, header intact
    R->>SS: constructWebhookEvent(rawBody, signature)
    alt signature invalid or secret missing
        SS-->>R: throws / returns null
        R-->>S: 400, no state change
    else signature valid
        SS-->>R: Stripe.Event
        R->>BS: handleStripeWebhook(event)
        BS-->>R: handled result
        R-->>S: 200
    end
```

### Process 3: Gemini Live WS connection lifecycle

```mermaid
sequenceDiagram
    participant C as Browser Client
    participant SRV as server.ts (http.Server)
    participant WSS as wss (ws.Server, noServer)
    participant BR as GeminiLiveServerBridge
    participant G as Gemini BidiGenerateContent (upstream)

    C->>SRV: HTTP Upgrade /ws/live/:sessionId?token=<idToken>
    SRV->>SRV: verifySessionToken(sessionId, token)
    alt invalid token
        SRV-->>C: 401, socket.destroy()
    else valid token
        SRV->>WSS: handleUpgrade -> emit('connection', ws)
        WSS->>BR: new GeminiLiveServerBridge(ws, agentId).connect()
        BR->>G: open upstream WS with server-held GEMINI_API_KEY
        loop audio streaming
            C->>WSS: ws.on('message') PCM chunk
            WSS->>BR: forwardClientMessage
            BR->>G: relay
            G-->>BR: serverContent audio/text
            BR-->>C: ws.send relay
        end
        alt ws error event
            WSS->>WSS: log + ws.close() (no process crash)
        end
    end
```

### Process 4: Process shutdown (SIGTERM/SIGINT)

```mermaid
flowchart TD
    A[SIGTERM/SIGINT received] --> B[gracefulShutdown]
    B --> C[wss.clients.forEach client.close]
    C --> D[server.close callback]
    D --> E[process.exit 0]
    B --> F[setTimeout 10s safety net]
    F -->|if close never completes| G[process.exit 1]
```

### Process 5: CI gating decision (Requirement 6)

```mermaid
flowchart TD
    A[PR pushed] --> B[npm ci]
    B --> C[npm run type-check - hard gate]
    C --> D[npm run lint - continue-on-error until backlog cleared]
    D --> E[npm run test:ci - vitest run, hard gate]
    E --> F[npm run build - hard gate]
    F --> G{coverage gate re-enabled?}
    G -->|not yet - suite has known failures| H[coverage reported, not blocking]
    G -->|after Req 8 lands and vitest run --coverage >= 80%| I[coverage becomes hard gate]
```

## Sequencing and Dependencies

1. **Requirement 1 (P0)** ships first and independently of everything else — it is the
   exploitable-today IDOR/billing/webhook gap. No other requirement blocks it.
2. **Requirement 2's documentation fix (2a, 2c)** ships immediately alongside/after Requirement
   1, independent of IPC code (2b) — matches the Audit's own suggested order ("do this
   immediately even before the underlying native work is scheduled").
3. **Requirement 3** is independent of 1/2 but note: 3a's `isExactDemoId` helper is a dependency
   for *both* `auth.ts` and `csrf.ts` — land it as one shared module before touching either
   call site, or the two files drift again.
4. **Requirement 4** depends on nothing structurally, but 4a's server-side bridge and 4b's
   upgrade-auth both touch the same `server.ts` WS block — implement them together, not as two
   separate PRs touching the same ~30 lines twice.
5. **Requirement 5**: 5a (Firebase Functions) is blocked by **Requirement 7d** (the Functions
   lockfile fix) for verification purposes — `cd functions && npm run build` cannot even be
   attempted reliably until `npm ci` succeeds there. The code change (5a) can be written
   first; it just cannot be *verified* via the mandated command until 7d lands. 5b/5c are
   independent of Functions entirely.
6. **Requirement 6** (6a ESLint fix) should land before or alongside Requirement 8's test work,
   since a clean parse boundary makes it easier to trust `npm run lint` output while reviewing
   Requirement 8's new test files. 6c (`test:ci`/`test:coverage` script fix) should land early —
   every other requirement's "verify via `npx vitest run --coverage`" instruction benefits from
   it, though `npx vitest run --coverage` directly (bypassing the npm script) already works
   today without 6c, so nothing is actually blocked on it.
7. **Requirement 7**: 7a/7b are independent, small, land anytime. 7d (lockfile) should land
   early since 5a's verification depends on it (see #5 above). 7c/7f/7e are documentation
   deliverables with no code dependency.
8. **Requirement 8** overlaps with **Requirement 4's server.ts coverage** (4d/8f, one
   deliverable, not duplicated) and benefits from **Requirement 1's `TrackRequest`/
   `requireTrackOwnership`** and **Requirement 3's narrowed demo-bypass** landing first, since
   new tests should assert the corrected behavior, not the pre-fix behavior that's about to
   change out from under them. A coverage **baseline snapshot** (`npx vitest run --coverage`
   captured and saved, e.g. to a scratch file or PR description — not committed to the repo as a
   generated artifact per `CLAUDE.md`) should be taken once *before* Requirement 8's test
   additions begin, so "measurable improvement" (Criterion 6) has something concrete to diff
   against.
9. **Requirement 9** depends explicitly on **Requirements 1–8 all landing first** (Criterion 5,
   verbatim) — it is the last requirement implemented, a pure documentation consolidation pass
   over the post-remediation state.
10. **Requirement 10** is independent of the others and can land in parallel with any of 1–9;
    10c in particular requires no code change at all and can close immediately.

## Open Decisions Accommodation

This design does not resolve the three open decisions flagged in `requirements.md`'s
Introduction; it is structured so either answer to each can be adopted later without rework:

1. **Native audio/plugin build-out scope (Requirement 2).** Only the documentation correction
   (2a) and comment/IPC-labeling fixes (2b, 2c) are designed and scheduled. No N-API bridge,
   VST3 scanner, or ASIO/WASAPI/CoreAudio driver code is designed. If the product/security owner
   later approves a real build-out, it starts from an honestly-labeled baseline (no false
   "already implemented" claims to unwind first) and is scoped as new work, not a continuation
   of this plan.
2. **Firebase vs. Supabase billing/job authority (Requirement 5).** 5a and 5b independently
   bring both platforms to the same "no fabricated success, caller identity validated" bar. This
   design makes no change that would be more expensive to undo on one platform than the other —
   neither function gains new persistent state, schema, or client dependency that presumes it
   is the long-term authority. Whichever platform is chosen later, its hardened behavior is
   already in place; the other platform's code can be deprecated/removed without having to first
   un-fabricate anything.
3. **`npm audit` remediation approach (Requirement 7).** 7c produces a documented, scoped plan
   (upgrade-path candidates, specific advisories, an explicit "no blind `--force`" statement)
   but performs no dependency version bump itself. Whether the eventual choice is a breaking
   `@remotion/*` upgrade, a dependency replacement, or an accepted-risk documentation-only
   closure, the plan document is the artifact this design commits to — not a specific `npm`
   command.

## Error Handling Strategy

- **Ownership/ auth failures** (Req 1, 3): always return a JSON error body with a stable
  `error` field and the HTTP status the relevant criterion specifies (`401`/`403`/`404`); never
  leak whether a resource exists to an unauthorized caller beyond what Criterion 1 already
  implies (403 for "exists but not yours" is explicit in the criteria, so this is accepted,
  not a new leak).
- **Webhook verification failures** (Req 1d): non-2xx response, no call into
  `billingService.handle*Webhook`, no logging of the raw payload (to avoid persisting
  potentially-sensitive unverified payment data); log only the failure reason and a request id.
- **Environment/secret fail-fast** (Req 3b): throws `EnvironmentValidationError` synchronously
  at module construction time; `server.ts`'s existing `try { envConfig.getConfig(); } catch {
  process.exit(1); }` wrapper (already present at `server.ts:58-67`) is the catch point — no new
  top-level error boundary needed, confirmed reused as-is.
- **WS bridge failures** (Req 4): every `ws`/upstream-`WebSocket` `error` event is logged via
  `logger.error` and followed by a `close()` call on the corresponding socket — never left
  unhandled, never rethrown to the process.
- **Process-level failures** (Req 4c): `unhandledRejection`/`uncaughtException` both log via
  `logger.error` and call `process.exit(1)` — intentionally fatal (crash-and-restart under
  Cloud Run/Docker's own supervision) rather than attempting in-process recovery from an
  unknown-safety-state error.
- **Fabricated-success removal** (Req 5a): no exception is thrown; the job is left in a valid,
  non-terminal state (`processing`) with a warning-level log line — callers polling job status
  see "still working," not an error, which is the correct signal until real dispatch exists.
- **Fail-loud misconfiguration** (Req 7b): thrown `Error` caught by the existing
  `logger.error` + `Buffer.alloc(1024)` fallback in `audioHelpers.ts` — the request does not
  hard-crash the server process, but the misconfiguration is unmissable in logs rather than
  silently masked by a placeholder credential.
- **Validation failures** (Req 8c): `validateRequest`'s existing `400` + structured
  `{ error, details: [{ field, message }] }` shape (already implemented, unchanged) is reused
  for every newly-validated route — no new error shape introduced.

## Testing Strategy

- **Unit tests** (Vitest, `npx vitest run`): ownership middleware (`requireTrackOwnership`),
  `isExactDemoId`, `EnvironmentConfigService` production fail-fast, `GeminiLiveServerBridge`
  (with `vi.mock('ws')` for the upstream connection), webhook signature/HMAC verification
  (valid/invalid/missing-signature cases for both Stripe and Paystack, mocking the Stripe SDK
  per Req 8e), rate-limit 429 behavior on `vector.routes.ts`, fail-loud ElevenLabs key
  behavior, and the new zod schemas added under Req 8c (boundary values for `amountUsd`, etc.).
- **Integration tests**: `server.ts` via `supertest` against a factored-out `createApp()` (Req
  4d), covering HTTP routes end-to-end through the real middleware chain (including the new
  `requireTrackOwnership`), plus a mock WS client exercising upgrade-auth rejection, connection,
  message relay (with the upstream Gemini connection mocked), and graceful-shutdown behavior.
- **Firestore rules tests**: if a rules-emulator test harness already exists in this repo (not
  confirmed present during this grounding pass — none was found under a quick search), extend
  it with: cross-owner `update`/`delete` denial, true-owner `delete` allowance, and
  `generation_jobs` create-time field-allowlist rejection of a `completed` status /
  attacker-supplied `assetUrl`. If no such harness exists, the design's fallback (per
  Requirement 5 Criterion 6 and Requirement 1 Criterion 11's "if present, or an equivalent")
  is to add a minimal `firebase-tools`-based rules-emulator test as new infrastructure, scoped
  narrowly to these two collections' rules — not a general rules-testing framework buildout.
- **Coverage**: `npx vitest run --coverage` (never the unfixed `npm run test:coverage` for
  automation, per the non-functional requirements) is the command used to confirm Req 8's
  "measurable improvement" against the pre-remediation baseline snapshot (see "Sequencing,"
  item 8).
- **E2E**: `npm run test:e2e` is not expected to need new scenarios for most of these fixes
  (they are API/security-layer changes), except where Req 3c's client-side Gemini/Lyria
  proxying changes a user-visible flow (AI council interaction latency/loading state) — a
  smoke-level Playwright check of that flow is added if an existing e2e spec already covers the
  council bar; otherwise this is deferred to manual verification, consistent with not inventing
  new e2e infrastructure beyond this plan's scope.
- **Mocking discipline**: every new/modified test mocks Stripe, Paystack, Redis, Firebase Admin,
  Pinecone, OpenAI/Gemini, and the Gemini Live upstream WS per the non-functional requirements
  and `CLAUDE.md`'s testing rules — no test in this plan depends on a live external credential
  or service.

## Risk and Rollback Considerations

- **Firestore rules change (Req 1b, 5c) alters write semantics for existing documents.** Any
  `tracks` document already missing a `userId` field, or any `generation_jobs` document not
  already in `status: 'pending'` at creation time going forward, is a behavior-sensitive edge
  case. Mitigation: the Admin-SDK-backed Express routes (Req 1a) are the actual enforcement
  layer for `tracks.routes.ts` traffic and are unaffected by `firestore.rules` (rules only gate
  the client Firestore SDK path); the rules change is therefore lower-blast-radius than it looks
  for this specific app, but any *other* client-SDK write path not covered by this grounding
  pass (e.g. a mobile client or a different web surface writing directly to Firestore) could
  break if it relies on the old permissive `write` rule or omits `status: 'pending'` at create
  time. **Rollback:** rules changes are deployed independently via `firebase deploy
  --only firestore:rules` and can be reverted to the prior rule set in isolation without a code
  redeploy, if a client integration is found to depend on the old (buggy) semantics.
- **Billing route auth (Req 1c) breaks any currently-working-without-auth client flow.** Any
  client code currently calling `/create-checkout-session` etc. without attaching an
  `Authorization` header will start receiving `401`. This is the most coordination-sensitive
  change in the whole plan. **Mitigation:** grep the frontend for every fetch call to these
  billing endpoints before merging, and update each to attach the user's bearer token in the
  same change (not a follow-up); `src/routes/__tests__/billing.routes.test.ts` must be updated
  in the same commit (confirmed during grounding it will otherwise fail outright, not just
  produce a weaker test). **Rollback:** since `requireAuth` is added per-route as explicit
  middleware, a revert is a single-line removal per route if a client integration turns out to
  be unauthenticated by design (e.g. a legitimate anonymous checkout flow that was never
  supposed to require login) — if that's discovered, it should be resolved as a product
  decision, not silently reverted.
- **Secret fail-fast (Req 3b) must not crash existing deployments that haven't set the env var
  yet.** Any currently-running production deployment that has been implicitly relying on the
  hardcoded JWT/session default will **crash on next restart** once this ships (that is the
  intended behavior per Criterion 3, but it is a breaking operational change, not a silent one).
  **Mitigation:** this must ship with an explicit deployment-runbook note ("set `JWT_SECRET` and
  `SESSION_SECRET` in the production environment *before* deploying this change") and ideally a
  pre-deploy check (e.g. a CI/CD step or a `scripts/verify-prod-secrets.sh`) run against the
  target environment's actual configured secrets prior to rollout, not just caught at
  server-start time in production itself. **Rollback:** if a production environment is found
  mid-incident to be missing the secret, the safe rollback is to set the real env var (the
  correct fix), not to revert this change and silently restore the forgeable default.
- **WS upgrade-time auth (Req 4b) requires a coordinated client change** (passing the ID token
  as a `?token=` query param, since browser `WebSocket` cannot set custom headers). Any existing
  client code opening `/ws/live/:sessionId` without that param will have its upgrade rejected
  post-deploy. **Mitigation:** ship the client-side change in the same PR/release, not
  sequenced after. **Rollback:** the upgrade-auth check is isolated to the `server.on('upgrade',
  ...)` handler and can be reverted independently of the rest of Req 4 (process safety net,
  bridge wiring) if the client-side coordination slips.
- **Gemini/Lyria server-side proxying (Req 3c) changes a previously-synchronous-feeling
  client-SDK call into a network round-trip through the server.** Possible latency/UX
  regression for real-time council interactions. **Mitigation:** the server-side route should
  be placed geographically/architecturally close to where `server.ts` already runs (no new
  infrastructure), and existing retry/loading-state UI in the affected components should be
  reviewed, not assumed unaffected. **Rollback:** the four client files can have the proxy call
  reverted to direct-SDK-with-key independently of the server route's existence, though doing so
  reintroduces the exact key-exposure vulnerability this requirement exists to close — rollback
  of this specific piece should be a last resort, not a default fallback.
- **CI gate softening (Req 6b) temporarily reduces enforcement strength.** Setting
  `continue-on-error: true` on lint and removing the hard coverage threshold means CI will no
  longer block merges on those signals during the period before the underlying lint/test
  backlog is fully cleared. **Mitigation:** this is explicitly time-boxed by this plan's own
  Requirement 6 Criterion 1(b)/Criterion 2 wording ("until... is fixed" / "until... resolved")
  — it is not a permanent downgrade, and the CI doc's "PROPOSED" banner (6d) keeps this visible
  rather than silently normalized. **Rollback:** trivial — remove `continue-on-error: true` /
  restore the coverage step once the respective backlog is cleared; no data or schema is
  involved.
- **ESLint scope change (Req 6a) could newly reveal errors in previously-unparsed files**
  (`scripts/*.ts`, `functions/src/**`) that were silently never linted before. **Mitigation:**
  run `npm run lint` once after 6a lands and triage any newly-surfaced findings as a follow-up
  backlog item, not a blocker for this change (lint remains diagnostic-only per `CLAUDE.md`).
- **`functions/` lockfile regeneration (Req 7d) could shift transitive versions** beyond just
  the two named `@emnapi/*` packages. **Mitigation:** run `cd functions && npm run build`
  immediately after regeneration and treat any new build break as part of this same fix, not a
  separate incident; keep the diff of `package-lock.json` in the PR for review rather than
  regenerating silently in a way reviewers can't inspect.
