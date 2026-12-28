# Server pipeline

The browser-local tools continue to run only in the browser. Server jobs use a
Cloudflare Worker, D1, private R2, Queues, and a private SvelteKit processor on
Cloud Run.

## Staging resource map

| Resource | Staging name | Purpose |
| --- | --- | --- |
| Worker | `kovert-gateway-staging` | Public versioned job API and admission gate |
| D1 | `kovert-jobs-staging` | Durable metadata and job states |
| R2 Standard | `kovert-jobs-staging` | Private input and output objects |
| Queue | `kovert-processing-staging` | Bounded processing work |
| Queue DLQ | `kovert-processing-staging-dlq` | Retry exhaustion cleanup |
| Cloud Run | `kovert-processor-ts-staging` | Private TypeScript processor; `us-central1`, max 1 instance, concurrency 1 |

The staging D1 database and both queues are provisioned. D1 is in APAC with
replication disabled, and the Phase 5 schema is applied. The R2 Standard bucket
is in APAC, has public `r2.dev` access disabled, and has a one-day lifecycle
expiry backstop. The Worker is deployed with D1, R2, Queue, and Durable Object
bindings; secrets are installed. The probe is disabled after a successful
end-to-end staging smoke test.

Production has separate Worker, D1, R2, Queue, and Cloud Run resources. Keep
resource URLs, credentials, and secrets separate between environments. Each
Worker points to its matching private processor and uses native D1, R2, Queue,
and Durable Object bindings; no R2 access key is stored in the app.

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
are capped at 25 MiB, checked against the declared size, and PDF content is
signature checked for PDF tools. Uploads are private R2 objects.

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
The backend runs unprivileged and has a 25 MiB request/output limit. The GCP
budget is a notification at approximately USD 1 (configured in IDR); it is not
a hard spending cap. The Worker admission quotas are the runtime stop.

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

The staging admission gate allows three jobs per client IP per hour. The
container fixture matrix covers every enabled tool; the staging and production
smoke runs cover one PDF, one Office, and one media job each without changing
the admission limits.

The reusable API smoke helper is `backend/scripts/staging-smoke.ts`; set
`KOVERT_GATEWAY_URL` to select staging or production. README remains unchanged.
