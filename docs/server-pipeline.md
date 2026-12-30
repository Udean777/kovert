# Server pipeline

The browser-local tools continue to run only in the browser. Server jobs use a
Cloudflare Worker, D1, private R2, Queues, and a private SvelteKit processor on
Cloud Run.

## Environment resource map

| Resource    | Staging                         | Production              | Purpose                                                                      |
| ----------- | ------------------------------- | ----------------------- | ---------------------------------------------------------------------------- |
| Worker      | `kovert-gateway-staging`        | `kovert-gateway`        | Public versioned job API and admission gate                                  |
| D1          | `kovert-jobs-staging`           | `kovert-jobs`           | Durable metadata and job states                                              |
| R2 Standard | `kovert-jobs-staging`           | `kovert-jobs`           | Private input and output objects                                             |
| Queue       | `kovert-processing-staging`     | `kovert-processing`     | Bounded processing work                                                      |
| Queue DLQ   | `kovert-processing-staging-dlq` | `kovert-processing-dlq` | Retry exhaustion cleanup                                                     |
| Cloud Run   | `kovert-processor-ts-staging`   | `kovert-processor-ts`   | Private TypeScript processor in `us-central1`; max 1 instance, concurrency 1 |

The staging D1 database and both queues are provisioned. D1 is in APAC with
replication disabled, and the Phase 5 schema is applied. The R2 Standard bucket
is in APAC, has public `r2.dev` access disabled, and has a one-day lifecycle
expiry backstop. The Worker is deployed with D1, R2, Queue, and Durable Object
bindings; secrets are installed. The probe is disabled after a successful
end-to-end staging smoke test.

Staging and production use separate Worker, D1, R2, Queue, and Cloud Run
resources. Keep resource URLs, credentials, and secrets separate. Each Worker
points to its matching private processor and uses native D1, R2, Queue, and
Durable Object bindings; no R2 access key is stored in the app.

## Phase 5 smoke status

On 2026-12-25 WIB, staging checks passed health, CORS preflight, oversized
request rejection, create idempotency, cross-job status/upload/delete denial,
duplicate submit (one processor attempt), exact end-to-end output, expired
download denial, cleanup of a forced `cleanup_pending` job by the scheduled
sweep, admission kill switch and recovery, and IP rate-limit rejection.
Admission error propagation was fixed so Durable Object error codes reach the
API and admission denials return HTTP 429.

The processor timeout gate passed on 2026-12-25 WIB. With Cloud Run set to a
5-second request timeout, a delayed probe produced three HTTP 504 responses,
then D1 recorded `attempt_count=3`, `state=failed`, and `error_code=RETRY_EXHAUSTED`.
Cloud Run was restored to 150 seconds and the Worker and processor probes were
disabled. The temporary `PROBE_TOKEN` was deleted. The failed probe job is
subject to the scheduled cleanup sweep.

## Worker secrets

Set these as Cloudflare Worker secrets after the Worker has been created:

- `JOB_TOKEN_SECRET`: randomly generated 32-byte-or-longer value for opaque,
  per-job token derivation and IP hashing.
- `ADMIN_TOKEN`: separate random 32-byte-or-longer value for the admissions
  kill switch.
- `PROBE_TOKEN`: separate random value used only for staging probe jobs.
- `PASSWORD_ENCRYPTION_SECRET`: separate random 32-byte-or-longer value used
  to encrypt Protect PDF passwords with AES-GCM before they are stored in a
  private R2 object. The Worker decrypts it only when invoking Cloud Run and
  deletes the object after processing, explicit deletion, or expiration.
- `GOOGLE_SERVICE_ACCOUNT_JSON`: staging-only invoker service account key used
  to obtain a Cloud Run ID token. The gateway identity has
  `roles/run.invoker` on the staging service and `roles/iam.serviceAccountTokenCreator`
  on itself for ID-token minting. Rotate and revoke the key if the Worker secret
  is replaced. Never store the key in this repository or `.env`.

The local admin token is stored in ignored `.env` as
`KO_GCP_GATEWAY_ADMIN_TOKEN`; its Worker secret name remains `ADMIN_TOKEN`.

The Worker refuses job creation or admin changes when required secrets are
missing. `STAGE_PROBE_ENABLED` stays `false` after the timeout gate. Compress
PDF and Protect PDF are Phase 6 tools. Office-to-PDF tools are guarded by the
`OFFICE_TO_PDF_ENABLED` Worker variable and processor environment variable. The
frontend also requires `VITE_OFFICE_TO_PDF_ENABLED=true` at build time. The
existing Worker and processor flags were preserved during the TypeScript
cutover; the probe remains disabled.

The TypeScript processor Dockerfile runs type checking, the Bun test suite, and
the SvelteKit production build in its build stage. Build the processor image
from the repository root with:

```sh
docker build -f backend/Dockerfile -t kovert-processor:local backend
```

The image includes LibreOffice, Ghostscript, qpdf, and FFmpeg so the conversion
fixtures exercise the same native tools used by the processor.

## Local UI-to-Worker-to-backend smoke status

On 2026-12-26 WIB, the full browser flow passed against a local-only stack:
Vite UI on port 5174, Wrangler with local D1/R2/Queues on port 8787, and the
`linux/amd64` processor container on port 8080 with a 512 MiB memory limit.
The local Worker used `LOCAL_PROCESSOR_MODE=true` and a loopback-only processor
URL; the staging config does not set these variables. No staging service or
resource was used for this local run.

The DOCX, PPTX, and XLSX UI flows each completed create (201), upload (200),
submit (202), status polling, and download (200). D1 recorded `completed`, one
attempt, and no error for all three jobs. Downloaded PDFs passed `qpdf --check`
and matched expected page counts/text: DOCX 3 pages (19,470 bytes), PPTX 3
pages (10,351 bytes), and XLSX 2 pages (16,412 bytes). The local test stack and
temporary fixture/config files were removed after verification.

The same local-only UI stack also passed the Phase 6 PDF flows. Compress PDF
completed with the Ebook preset and returned `already_compact` for the 710-byte
fixture; the downloaded PDF passed `qpdf --check`. Protect PDF completed with a
1,560-byte output; `qpdf` accepted the test password and rejected a wrong one.
Both jobs completed in one attempt with no stored error. The Protect PDF
password was handled by the local Worker and was not included in the job row.

## Media tools

The processor supports `extract-audio`, `video-to-gif`, `compress-video`,
`convert-video`, `trim-video`, and `mute-video` behind
`MEDIA_FFMPEG_ENABLED`. The Worker and processor flags are enabled in staging
and production; the frontend flag controls whether the corresponding shortcuts
use the server workspace. The browser worker remains the path when frontend
server flags are off.

Media inputs are limited to 100 MiB, 10 minutes, 8 streams, and 3840×2160;
outputs are limited to 25 MiB, and FFmpeg processes time out after 90 seconds.
GIF clips are limited to 30 seconds, widths of 320/480/640 pixels, and
5/8/10/12/15 fps. Compression presets are `balanced` and `smaller`. The
admission gate reserves 100 compute seconds per media job.

## Contract and limits

Contract version 1 provides create, streamed upload, submit, status, download,
and delete endpoints under `/v1/jobs`. Job IDs are random UUIDs. Upload and
access tokens are derived separately and only hashes are stored in D1. Uploads
are checked against their declared size and stored as private R2 objects. PDF
and Office inputs are capped at 25 MiB; server media inputs are capped at
100 MiB. All server outputs are capped at 25 MiB. PDF content is signature
checked for PDF tools.

Admission defaults are 3 requests per IP per hour, 4 admitted jobs/day and 16
jobs/month, 300 compute seconds/day and 1,200/month, and 100 MiB/day and
400 MiB/month of estimated Cloud Run outbound data. Each admission reserves
60 compute seconds and 25 MiB; completed work reconciles measured output and
processor time. Office inputs must be DOCX, PPTX, or XLSX ZIP packages with the
matching document part. Macro-bearing files, external relationships, external
spreadsheet links, oversized archive expansions, and malformed packages are
rejected before LibreOffice runs. LibreOffice uses a per-job profile and
temporary directory. The image pins the Writer/Calc/Impress package version and
includes Liberation and Noto font packages. New work fails closed if the
admission gate is unavailable.
The durable object kill switch can stop new reservations without affecting
existing browser-local jobs.

Job access expires after 15 minutes. Successful processing deletes the input
immediately; a scheduled sweep retries input deletion failures. Explicit
deletion removes input and output. A 5-minute scheduled sweep retries failed
cleanup and removes expired objects. Configure an R2 lifecycle rule as a
backstop after confirming the account's bucket lifecycle settings.

Cloud Run uses request-based billing, zero minimum instances, one maximum
instance, concurrency one, 512 MiB memory, and a 150-second request timeout.
The backend runs unprivileged and enforces the 25 MiB general input limit,
100 MiB media input limit, and 25 MiB output limit. The GCP budget is a
notification at approximately USD 1 (configured in IDR); it is not a hard
spending cap. The Worker admission quotas are the runtime stop.

## Cloudflare access and R2 activation

The current Cloudflare MCP connection can read and write D1, Queues, Worker
scripts, and R2. A dedicated account token is stored in the ignored local
`.env` for Wrangler deployment. Worker secrets are held in Cloudflare; the
gateway service account key has no checked-in or retained local copy. The
staging probe is disabled in both Worker configuration and Cloud Run.

## Privacy and logging

Do not log input bytes, filenames, passwords, secrets, authorization headers,
signed URLs, or full request bodies. The gateway stores a sanitized display
filename in D1 for a later download response. The Protect PDF workspace states
that server processing is used and that the file and encrypted password expire
within 15 minutes.

## TypeScript processor migration status

On 2026-12-27 WIB, the processor was migrated to a separate SvelteKit
`adapter-node` app built with strict TypeScript. Cloud Build produced the
Linux/amd64 image
`kovert-processor:ts-migration-20261227-r3`
(`sha256:cdf3f94afa0f15d80637c0d73c6716e717427bdce99710d68295b4884e930201`).
Its build passed strict type checking, 14 Bun tests, and the SvelteKit
production build. Job envelopes and processing inputs use discriminated unions
with an exhaustive tool switch. The container exercised PDF
protection/unlocking/compression, PDF to
DOCX/XLSX, DOCX/PPTX/XLSX to PDF through LibreOffice, and all seven media tools.
The runtime image audit found Node 24 and the required native tools.

Cloud Run now has private TypeScript services `kovert-processor-ts-staging`
and `kovert-processor-ts`, each with 512 MiB memory, a 150-second timeout,
concurrency 1, max 1 instance, and invoke access only for its corresponding
gateway service account. Staging and production Workers now point to these
services. The legacy Cloud Run services and their `v1`/`v2` image tags were
deleted after cutover. Legacy application and test files have been removed from
`backend/`.

End-to-end jobs completed through the staging Worker for `compress-pdf`
(889-byte output), `xlsx-to-pdf` (8,229-byte PDF), and `convert-audio`
(33,062-byte MP3). Production completed the same tools (`compress-pdf` 888 B,
`xlsx-to-pdf` 8,229 B, `convert-audio` 33,062 B). Each run covered create,
upload, queue processing, status polling, download, output validation, and
delete. An initial response-header mismatch was fixed by explicitly sending
`Content-Length` from the processor, which the Worker requires.

Staging admission limits allow up to 20 jobs per client IP per hour, 60 jobs
per day, and 1,200 jobs per month. The budget caps are 3,600 compute seconds
and 2,048 MiB of estimated egress per day, with monthly caps of 72,000 compute
seconds and 40,000 MiB of egress. These limits leave room for repeated CI smoke
runs while bounding staging use. The container fixture matrix covers every
enabled tool; staging and production smoke runs cover one PDF, one Office, and
one media job each.

The reusable API smoke helper is `backend/scripts/staging-smoke.ts`; set
`KOVERT_GATEWAY_URL` to select staging or production. The [README](../README.md)
now describes the local and server processing boundary and links back to this
runbook.

## Deployment workflows and release gate

`.github/workflows/deploy-staging.yml` runs on pushes to `dev` and manual
dispatch from `dev`. It calls the reusable CI workflow, builds and deploys the
staging processor, applies staging D1 migrations, deploys the staging Worker,
deploys a Pages preview on the `dev` branch, then runs the API smoke test. The
job summaries record the commit, Cloud Run revision, Pages URL, and CSP mode.
`CSP_STAGING_REPORT_ONLY` defaults to `true`; the staging build strips all
enforcing CSP meta tags and replaces the enforcing `_headers` CSP with one
`Content-Security-Policy-Report-Only` header. The policy merges SvelteKit's
route-specific hashes so valid inline scripts remain represented in the
report-only policy.

`.github/workflows/deploy.yml` runs on pushes to `main` and manual dispatch
from `main`. Production jobs are blocked while `CSP_STAGING_REPORT_ONLY` is
`true`. Review staging reports, fix valid violations, deploy staging again
with the variable set to `false`, and only then allow production jobs to run.
The production gate also fetches `https://dev.kovert.pages.dev/` and verifies
that the response has an enforcing CSP header and meta policy and no
Report-Only header.
The workflow calls CI, builds a uniquely tagged processor image
(`commit-sha-run-id`), deploys that image and the production-shaped Worker to
staging, and waits for the staging API smoke test. It then deploys the same
image tag to production with `SKIP_BUILD=true`, applies production D1
migrations, deploys the production Worker and Pages frontend, and runs the
production API smoke test. The smoke step must pass for the workflow to finish
successfully; the summary includes the commit and previous/current Cloud Run
revisions.

The Cloud Run deploy helper checks that the selected service URL matches the
Worker configuration and that the service allows only its configured gateway
service account, with no public or project-level invoker grant. A failed
production smoke test does not automatically roll back. Use the previous
revision recorded in the summary to restore Cloud Run traffic:

```sh
gcloud run services update-traffic kovert-processor-ts \
  --project "$GCP_PROJECT_ID" \
  --region "$GCP_REGION" \
  --to-revisions "$PREVIOUS_REVISION=100"
```

Worker and Pages rollbacks are separate Cloudflare deployment actions. Check
their deployment history and restore the corresponding prior deployment if
the production API smoke test shows a gateway or frontend regression.

To run the API smoke test manually, install the backend lockfile dependencies
and select an environment URL:

```sh
cd backend
bun install --frozen-lockfile
KOVERT_GATEWAY_URL=https://kovert-gateway-staging.sajudinmaruf.workers.dev bun scripts/staging-smoke.ts
```

Set `KOVERT_GATEWAY_URL` to the production Worker URL for the production check.
The script exercises a PDF, Office, and media job through create, upload,
submit, status, download, and delete.

### CSP Report-Only staging rollout

The staging Pages branch URL is `https://dev.kovert.pages.dev`. The staging
Worker accepts bounded CSP reports at `/csp-report` only when
`CSP_REPORTING_ENABLED=true` (staging only). Reports are limited to 8 KiB and
10 entries per request. Worker logs contain only the effective directive,
redacted document/source/blocked URLs without query strings, and numeric source
locations. Raw report bodies, referrers, and original policy text are not
logged.

After the `dev` workflow succeeds, open the Pages preview and exercise the home,
help/privacy, PDF, Office, and media flows. In Cloudflare Workers Observability
for `kovert-gateway-staging`, inspect `csp_violation` log events and resolve
valid violations. Keep `CSP_STAGING_REPORT_ONLY=true` during observation. Once
the report stream is clean for the exercised paths, set the repository variable
to `false` and rerun staging. Confirm the Pages response has an enforcing CSP
and no Report-Only header before allowing the production workflow to proceed.

## GitHub Actions to Cloud Run deployment identity

Production and staging authenticate with GitHub OIDC through separate Google
Workload Identity Federation providers and deployment service accounts. GitHub
does not use a service-account JSON key for deployment. Configure these
repository variables:

| Variable                                      | Required/default                                                                                      | Purpose                                                    |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `GCP_WORKLOAD_IDENTITY_PROVIDER`              | `projects/525235946138/locations/global/workloadIdentityPools/kovert-github-prod/providers/github`    | Production WIF provider resource name                      |
| `GCP_DEPLOY_SERVICE_ACCOUNT`                  | `kovert-cicd@gen-lang-client-0932087959.iam.gserviceaccount.com`                                      | Production deployment service account email                |
| `GCP_GATEWAY_INVOKER_SERVICE_ACCOUNT`         | `kovert-gateway@gen-lang-client-0932087959.iam.gserviceaccount.com`                                   | Production gateway principal checked against Cloud Run IAM |
| `GCP_STAGING_WORKLOAD_IDENTITY_PROVIDER`      | `projects/525235946138/locations/global/workloadIdentityPools/kovert-github-staging/providers/github` | Staging WIF provider resource name                         |
| `GCP_STAGING_DEPLOY_SERVICE_ACCOUNT`          | `kovert-cicd-staging@gen-lang-client-0932087959.iam.gserviceaccount.com`                              | Staging deployment service account email                   |
| `GCP_GATEWAY_STAGING_INVOKER_SERVICE_ACCOUNT` | `kovert-gateway-staging@gen-lang-client-0932087959.iam.gserviceaccount.com`                           | Staging gateway principal checked against Cloud Run IAM    |
| `GCP_PROJECT_ID`                              | `gen-lang-client-0932087959`                                                                          | GCP project containing both services                       |
| `GCP_REGION`                                  | `us-central1`                                                                                         | Cloud Run region                                           |
| `GCP_CLOUD_RUN_SERVICE`                       | `kovert-processor-ts`                                                                                 | Production Cloud Run service override                      |
| `GCP_STAGING_CLOUD_RUN_SERVICE`               | `kovert-processor-ts-staging`                                                                         | Staging Cloud Run service override                         |
| `GCP_PROCESSOR_IMAGE`                         | `kovert-processor`                                                                                    | Artifact Registry image name                               |
| `VITE_GATEWAY_URL`                            | Production gateway URL in `deploy.yml`                                                                | Frontend API origin and production smoke target            |
| `STAGING_GATEWAY_URL`                         | Staging gateway URL                                                                                   | Staging smoke target                                       |
| `VITE_OFFICE_TO_PDF_ENABLED`                  | `false`                                                                                               | Build-time frontend visibility for Office-to-PDF tools     |
| `VITE_MEDIA_FFMPEG_ENABLED`                   | `false`                                                                                               | Build-time frontend visibility for server media tools      |
| `CLOUDFLARE_PAGES_PROJECT`                    | `kovert`                                                                                              | Cloudflare Pages project name                              |
| `CSP_STAGING_REPORT_ONLY`                     | `true`                                                                                                | Keep staging in Report-Only until violations are reviewed  |

WIF provider values use the full resource name, for example
`projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL/providers/PROVIDER`.

Configure these GitHub secrets separately:

- `CLOUDFLARE_ACCOUNT_ID` for the Cloudflare account.
- `CLOUDFLARE_STAGING_API_TOKEN` for staging Worker deployment and D1 migrations.
- `CLOUDFLARE_STAGING_PAGES_API_TOKEN` for staging Pages preview deployments.
- `CLOUDFLARE_API_TOKEN` for production Worker deployment and D1 migrations.
- `CLOUDFLARE_PAGES_API_TOKEN` for production Pages deployment; the workflow
  falls back to `CLOUDFLARE_API_TOKEN` when this secret is not set.

Create the staging Worker token as an account-owned API token with Workers
Scripts Edit scoped to `kovert-gateway-staging`, D1 Edit scoped to
`kovert-jobs-staging`, and Workers Tail Read on the staging Worker for CSP log
observation. Do not add zone route or production Worker access. Create the
staging Pages token separately with Pages Write for the `kovert` Pages project
if the token UI supports project scoping; otherwise keep it account-scoped and
use it only for the staging preview workflow. Cloudflare documents Workers
Scripts Edit and Pages Write as distinct product permissions. The separate
`GOOGLE_SERVICE_ACCOUNT_JSON` runtime secret remains in Cloudflare and is not a
GitHub deployment credential.

The frontend feature flags default to `false` in CI. Set the repository
variables to `true` when their matching server tools should appear in the
production build. The Worker and processor flags are configured separately in
each `gateway/wrangler*.jsonc` file.

The WIF pools and providers are provisioned as separate production and staging
identities. The production provider is restricted to `Udean777/kovert`,
`refs/heads/main`, `.github/workflows/deploy.yml`, and `push` or
`workflow_dispatch`. The staging provider is restricted to this repository and
these exact workflow/branch pairs:
`.github/workflows/deploy-staging.yml` on `refs/heads/dev`, and
`.github/workflows/deploy.yml` on `refs/heads/main` for the pre-production
staging gate. Allow `push` and `workflow_dispatch` events only on each listed
branch. Grant each mapped GitHub principal `roles/iam.workloadIdentityUser`
only on its matching deployment service account.

Each WIF principal has `roles/iam.workloadIdentityUser` only on its matching
deployment service account. `roles/iam.serviceAccountUser` is scoped to that
environment's Cloud Run runtime service account. Image reads are scoped to the
`cloud-run-source-deploy` Artifact Registry repository and Cloud Build source
uploads use `roles/storage.objectCreator` on the Cloud Build source bucket.
The `kovertIamPolicyViewer` custom role grants only
`resourcemanager.projects.getIamPolicy` for the deploy helper's project IAM
preflight.

The current `gcloud builds get-default-service-account` result is the project
Compute Engine default service account, which has the project-wide
`roles/editor` grant. Cloud Build therefore still has broader effective
permissions than the Artifact Registry repository binding alone suggests. A
dedicated build identity should replace that default before claiming full
least-privilege build permissions; this project-wide binding was not changed as
part of the staging setup.

The project-wide `roles/cloudbuild.builds.editor`, `roles/run.admin`, and
`roles/serviceusage.serviceUsageConsumer` grants for the new staging deployment
identity are not yet present. The automatic approval review rejected applying
those broad project roles. Staging WIF can authenticate, but the workflow will
not deploy until these project permissions are approved or replaced with an
approved least-privilege deployment role. Production already has those project
roles plus project-wide `roles/artifactregistry.writer` and
`roles/storage.objectAdmin` on its existing deployment identity. The matching
repository-reader and source-bucket object-creator grants are in place; remove
the wider production bindings after the first successful WIF deploy. Keep the
preexisting `GCP_SA_KEY` secret until a WIF deployment succeeds, then remove it.

After a successful deployment using Workload Identity Federation, remove the
old `GCP_SA_KEY` GitHub secret. Production first deploys the same tagged
processor image to staging, runs API smoke tests there, then promotes that
image tag to production. This only replaces GitHub's deployment credential.
The separate `GOOGLE_SERVICE_ACCOUNT_JSON` Worker runtime secret still signs
Cloud Run identity-token requests; keep it limited to the matching gateway
invoker service account, rotate it separately, and do not copy it into GitHub.
