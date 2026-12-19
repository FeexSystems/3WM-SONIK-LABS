# 3WM SONIK CI/CD pipeline configuration

> **STATUS: PROPOSED — partially applied as of this remediation; see
> `.github/workflows/ci-cd.yml` / `pre-ship.yml` for the current, real gating behavior.**

This document defines a GitHub Actions pipeline that runs type-checking and tests for every pushed commit and every pull request. It also establishes the controls required to prevent an unverified commit from entering `main` or `develop`.

The repository already contains `.github/workflows/ci-cd.yml` and `.github/workflows/pre-ship.yml`. They overlap and currently have different quality rules. Consolidate them into one required workflow before enabling branch protection.

## 1. Target pipeline behavior

The pipeline should run on:

- Every push to any branch.
- Every pull request targeting `main` or `develop`.
- Every merge commit produced by a protected branch.
- Manual dispatch for rerunning release checks without creating a new commit.

The required checks are:

1. Install dependencies with `npm ci`.
2. Run `npm run type-check`.
3. Run tests once with `npm run test:ci`.
4. Build the application with `npm run build`.
5. Publish test and build artifacts when a job fails or completes.

The pipeline must fail on type errors, test failures, or build failures. Security scans and coverage reporting may be separate jobs, but they must not silently turn a failed quality gate into a green check.

## 2. Correct the test command first

The current `test:coverage` script is:

```json
"test:coverage": "vitest --coverage"
```

In CI, Vitest must be explicitly told to run once. Add a CI-specific script instead of changing the developer watch workflow:

```json
{
  "scripts": {
    "test": "vitest",
    "test:watch": "vitest --watch",
    "test:ci": "vitest run",
    "test:coverage": "vitest run --coverage"
  }
}
```

Use `npm run test:ci` as the required gate. Use `npm run test:coverage` in the optional coverage job after the baseline is stable.

Do not use `npm run test:coverage` in a required job until the script includes `vitest run`.

## 3. Consolidate the workflows

Create `.github/workflows/quality-gates.yml` with the following configuration:

```yaml
name: Quality Gates

on:
  push:
    branches:
      - '**'
  pull_request:
    branches:
      - main
      - develop
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: quality-${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true

jobs:
  quality:
    name: Type-check, test, and build
    runs-on: ubuntu-latest
    timeout-minutes: 20

    steps:
      - name: Check out repository
        uses: actions/checkout@v4

      - name: Set up Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 20.x
          cache: npm
          cache-dependency-path: package-lock.json

      - name: Install dependencies
        run: npm ci

      - name: Type-check
        run: npm run type-check

      - name: Run unit tests once
        run: npm run test:ci
        env:
          CI: true
          NODE_ENV: test

      - name: Build application
        run: npm run build
        env:
          NODE_ENV: production

      - name: Upload build artifact
        if: always() && hashFiles('dist/**') != ''
        uses: actions/upload-artifact@v4
        with:
          name: dist-${{ github.sha }}
          path: dist/
          if-no-files-found: error
          retention-days: 7
```

This job is intentionally small. It makes the required status check easy to understand and avoids duplicating installation and test behavior across multiple workflows.

## 4. Add a separate end-to-end job

The repository's Playwright configuration starts the application with `npm run dev` and uses `http://localhost:3000`. Keep browser tests separate so a unit-test failure remains easy to diagnose:

```yaml
  e2e:
    name: End-to-end tests
    runs-on: ubuntu-latest
    timeout-minutes: 30
    needs: quality

    steps:
      - name: Check out repository
        uses: actions/checkout@v4

      - name: Set up Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 20.x
          cache: npm
          cache-dependency-path: package-lock.json

      - name: Install dependencies
        run: npm ci

      - name: Install Playwright browser
        run: npx playwright install --with-deps chromium

      - name: Run end-to-end tests
        run: npm run test:e2e
        env:
          CI: true
          NODE_ENV: test

      - name: Upload Playwright report
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: playwright-report-${{ github.sha }}
          path: playwright-report/
          if-no-files-found: ignore
          retention-days: 7
```

If the end-to-end suite requires external services or secrets, keep it as a required pull-request check only after those dependencies have deterministic CI values. Never place production credentials in this job.

## 5. Add coverage as a non-blocking-to-blocking progression

The current repository has a documented coverage threshold proposal, but the test suite is not yet green. Start with coverage publication that does not block merges, then make the threshold required after the baseline is repaired.

Initial optional job:

```yaml
  coverage:
    name: Coverage report
    runs-on: ubuntu-latest
    needs: quality
    continue-on-error: true

    steps:
      - name: Check out repository
        uses: actions/checkout@v4

      - name: Set up Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 20.x
          cache: npm
          cache-dependency-path: package-lock.json

      - name: Install dependencies
        run: npm ci

      - name: Run coverage
        run: npm run test:coverage
        env:
          CI: true
          NODE_ENV: test

      - name: Upload coverage artifact
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: coverage-${{ github.sha }}
          path: coverage/
          if-no-files-found: ignore
          retention-days: 7
```

After the suite is green, remove `continue-on-error: true` and add an explicit threshold in `vitest.config.ts` or a checked-in verification script. The threshold must be based on the measured baseline, not an aspirational value that makes every pull request unusable.

## 6. Add deployment only after quality gates pass

Deploy only from protected branches and only after the quality job succeeds. The existing Firebase Hosting configuration publishes `dist` and rewrites `/api/**` to the Cloud Run service `threewm-sonik`.

A production deployment job should have these properties:

```yaml
  deploy-production:
    name: Deploy production
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    needs:
      - quality
      - e2e
    runs-on: ubuntu-latest
    environment:
      name: production
      url: https://<production-hostname>
    permissions:
      contents: read
      id-token: write

    steps:
      - name: Check out repository
        uses: actions/checkout@v4

      - name: Set up Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 20.x
          cache: npm
          cache-dependency-path: package-lock.json

      - name: Install dependencies
        run: npm ci

      - name: Build production assets
        run: npm run build
        env:
          NODE_ENV: production

      - name: Authenticate to Google Cloud
        uses: google-github-actions/auth@v2
        with:
          workload_identity_provider: ${{ secrets.GCP_WORKLOAD_IDENTITY_PROVIDER }}
          service_account: ${{ secrets.GCP_DEPLOY_SERVICE_ACCOUNT }}

      - name: Deploy Firebase Hosting and Functions
        uses: FirebaseExtended/action-hosting-deploy@v0
        with:
          repoToken: ${{ secrets.GITHUB_TOKEN }}
          firebaseServiceAccount: ${{ secrets.FIREBASE_SERVICE_ACCOUNT }}
          projectId: ${{ secrets.FIREBASE_PROJECT_ID }}
          channelId: live
```

Choose one Google authentication method. Do not configure both long-lived service-account JSON and workload identity for the same deployment path. Workload identity is preferred because it avoids storing a private key in GitHub Secrets.

Before enabling this job, document ownership for Firebase Functions, Cloud Run, and Supabase Edge Functions. The repository currently contains more than one backend deployment surface. A single pipeline must not deploy all of them until their ownership and release boundaries are explicit.

## 7. Add local pre-commit checks

CI is the enforcement point for pushed commits. Local hooks reduce feedback time but can be bypassed and must not replace branch protection.

The repository already includes Husky and lint-staged dependencies. Configure Husky with a fast pre-commit hook:

```bash
npx husky init
printf '%s\n' 'npm run type-check && npm run test:ci' > .husky/pre-commit
chmod +x .husky/pre-commit
```

For large repositories, use the following staged rollout instead:

```bash
npx husky init
printf '%s\n' 'npx lint-staged && npm run type-check' > .husky/pre-commit
chmod +x .husky/pre-commit
```

Use pre-commit for fast checks. Keep the full build and browser suite in CI so commits remain usable on developer machines.

## 8. Configure branch protection

In GitHub repository settings, protect `main` and `develop` with these settings:

- Require a pull request before merging.
- Require at least one approving review.
- Require status checks to pass before merging.
- Select `Type-check, test, and build` as a required check.
- Select `End-to-end tests` once its dependencies are deterministic.
- Require branches to be up to date before merging.
- Dismiss stale approvals when new commits are pushed.
- Restrict force pushes and branch deletion.
- Require linear history if the team uses squash or rebase merges.
- Allow administrators to bypass only for documented incident response.

The required check name must remain stable. If the job is renamed, update branch protection in the same change.

## 9. Remove or disable duplicate workflows

After `quality-gates.yml` is verified, remove or archive the overlapping jobs in:

- `.github/workflows/ci-cd.yml`
- `.github/workflows/pre-ship.yml`

Do not leave two workflows with different meanings for “green.” In particular:

- Remove `continue-on-error: true` from required security or quality checks.
- Remove the Node 18 matrix until the repository declares Node 18 support.
- Do not use a coverage command that can remain in watch mode.
- Do not make an empty or placeholder bundle-size check a required gate.
- Do not upload secrets or hard-coded production credentials as environment values.

A clean end state is one required quality workflow, one optional or required browser workflow, and one deployment workflow gated by both.

## 10. Validate the pipeline in order

Apply the changes in small commits:

1. `chore: add deterministic CI test script`
2. `ci: add required type-check test and build workflow`
3. `ci: separate Playwright end-to-end gate`
4. `ci: configure branch protection and deployment environment`
5. `chore: remove duplicate CI workflows`

For each commit, run locally:

```bash
npm ci
npm run type-check
npm run test:ci
npm run build
```

Then open a pull request from a temporary branch and verify:

- The workflow runs on the push.
- The workflow runs again on the pull request.
- A deliberate type error fails the type-check job.
- A deliberate failing test fails the test job.
- A build failure blocks the deployment job.
- A new commit cancels the previous in-progress run for the same branch.
- The deployment job does not run on pull requests.
- The protected branch refuses a merge while a required check is red or missing.

## 11. Repository-specific readiness notes

The current audit found these conditions that must be handled during rollout:

- `npm run type-check` passes in the current baseline.
- `npm run build` passes in the current baseline.
- The unit-test suite currently has failing files and tests, so the test gate will correctly remain red until those failures are fixed or explicitly quarantined.
- `npm run test:coverage` currently lacks an explicit `run` argument and can remain in watch mode. Fix it before using coverage in CI.
- `functions/package-lock.json` is stale, so do not add a required Functions install job until its dependency lockfile is repaired.
- Firebase Hosting, Cloud Run, Firebase Functions, and Supabase Edge Functions are all present. Define deployment ownership before adding automatic production releases.

The first practical milestone is therefore a required root `quality` job that runs `npm ci`, `npm run type-check`, `npm run test:ci`, and `npm run build` on Node 20. Once the existing test failures are resolved, add the browser gate and then enable production deployment behind protected environments.
