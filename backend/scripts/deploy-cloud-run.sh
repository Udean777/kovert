#!/usr/bin/env bash
set -euo pipefail

: "${GATEWAY_CONFIG:?GATEWAY_CONFIG is required}"
: "${GCP_PROJECT_ID:?GCP_PROJECT_ID is required}"
: "${GCP_REGION:?GCP_REGION is required}"
: "${GCP_CLOUD_RUN_SERVICE:?GCP_CLOUD_RUN_SERVICE is required}"
: "${GCP_PROCESSOR_IMAGE:?GCP_PROCESSOR_IMAGE is required}"
: "${GCP_GATEWAY_INVOKER_SERVICE_ACCOUNT:?GCP_GATEWAY_INVOKER_SERVICE_ACCOUNT is required}"
: "${IMAGE_TAG:?IMAGE_TAG is required}"
SKIP_BUILD=${SKIP_BUILD:-false}
GCP_CLOUD_BUILD_SERVICE_ACCOUNT=${GCP_CLOUD_BUILD_SERVICE_ACCOUNT:-kovert-cloudbuild-staging@${GCP_PROJECT_ID}.iam.gserviceaccount.com}
GCP_CLOUD_BUILD_LOGS_DIR=${GCP_CLOUD_BUILD_LOGS_DIR:-gs://${GCP_PROJECT_ID}_cloudbuild/logs}

if [[ ! "$GCP_GATEWAY_INVOKER_SERVICE_ACCOUNT" =~ ^[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+\.iam\.gserviceaccount\.com$ ]]; then
  echo "::error::GCP_GATEWAY_INVOKER_SERVICE_ACCOUNT is not a service account email"
  exit 1
fi
if [[ ! -f "$GATEWAY_CONFIG" ]]; then
  echo "::error::Gateway config not found: $GATEWAY_CONFIG"
  exit 1
fi
if [[ "$SKIP_BUILD" != "true" && "$SKIP_BUILD" != "false" ]]; then
  echo "::error::SKIP_BUILD must be true or false"
  exit 1
fi
if [[ "$SKIP_BUILD" == "false" ]]; then
  if ! [[ "$GCP_CLOUD_BUILD_SERVICE_ACCOUNT" =~ ^[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+\.iam\.gserviceaccount\.com$ ]]; then
    echo "::error::GCP_CLOUD_BUILD_SERVICE_ACCOUNT is not a service account email"
    exit 1
  fi
  if ! [[ "$GCP_CLOUD_BUILD_LOGS_DIR" =~ ^gs://[A-Za-z0-9._-]+(/[^[:space:]]*)?$ ]]; then
    echo "::error::GCP_CLOUD_BUILD_LOGS_DIR must be a Google Cloud Storage path"
    exit 1
  fi
fi

EXPECTED_SERVICE_URL=$(jq -er '.vars.CLOUD_RUN_SERVICE_URL' "$GATEWAY_CONFIG")
DEPLOYED_SERVICE_URL=$(gcloud run services describe "$GCP_CLOUD_RUN_SERVICE" \
  --project "$GCP_PROJECT_ID" \
  --region "$GCP_REGION" \
  --format='value(status.url)')
if [[ "$DEPLOYED_SERVICE_URL" != "$EXPECTED_SERVICE_URL" ]]; then
  echo "::error::Cloud Run target URL does not match gateway configuration"
  echo "::error::Configured gateway URL: $EXPECTED_SERVICE_URL"
  echo "::error::Cloud Run service URL: $DEPLOYED_SERVICE_URL"
  exit 1
fi
PREVIOUS_REVISION=$(gcloud run services describe "$GCP_CLOUD_RUN_SERVICE" \
  --project "$GCP_PROJECT_ID" \
  --region "$GCP_REGION" \
  --format='value(status.latestReadyRevisionName)')

check_invoker_policy() {
  local policy
  policy=$(gcloud run services get-iam-policy "$GCP_CLOUD_RUN_SERVICE" \
    --project "$GCP_PROJECT_ID" \
    --region "$GCP_REGION" \
    --format=json)
  jq -e --arg expected "serviceAccount:${GCP_GATEWAY_INVOKER_SERVICE_ACCOUNT}" '
    ([.bindings[]? | select(.role == "roles/run.invoker")] | length) == 1 and
    ([.bindings[]? | select(.role == "roles/run.invoker")][0] | .condition == null and (.members | unique) == [$expected]) and
    all(.bindings[]?.members[]?; . != "allUsers" and . != "allAuthenticatedUsers")
  ' <<< "$policy" >/dev/null || {
    echo "::error::Cloud Run service IAM must grant roles/run.invoker only to the configured gateway service account"
    return 1
  }
}

check_project_invoker_policy() {
  local policy
  policy=$(gcloud projects get-iam-policy "$GCP_PROJECT_ID" --format=json)
  jq -e --arg expected "serviceAccount:${GCP_GATEWAY_INVOKER_SERVICE_ACCOUNT}" '
    ([.bindings[]? | select(.role == "roles/run.invoker") | .members[]?] | unique) as $members |
    ($members == [] or $members == [$expected])
  ' <<< "$policy" >/dev/null || {
    echo "::error::Project-level roles/run.invoker bindings include principals outside the configured gateway service account"
    return 1
  }
}

check_invoker_policy
check_project_invoker_policy

IMAGE="${GCP_REGION}-docker.pkg.dev/${GCP_PROJECT_ID}/cloud-run-source-deploy/${GCP_PROCESSOR_IMAGE}:${IMAGE_TAG}"
if [[ "$SKIP_BUILD" == "false" ]]; then
  gcloud builds submit \
    --project "$GCP_PROJECT_ID" \
    --service-account "projects/${GCP_PROJECT_ID}/serviceAccounts/${GCP_CLOUD_BUILD_SERVICE_ACCOUNT}" \
    --gcs-log-dir "$GCP_CLOUD_BUILD_LOGS_DIR" \
    --tag "$IMAGE" \
    backend
fi
gcloud run deploy "$GCP_CLOUD_RUN_SERVICE" \
  --project "$GCP_PROJECT_ID" \
  --region "$GCP_REGION" \
  --image "$IMAGE" \
  --memory 512Mi \
  --concurrency 1 \
  --max 1 \
  --timeout 150s \
  --invoker-iam-check \
  --set-env-vars "PIPELINE_PROBE_ENABLED=false,COMPRESS_PDF_ENABLED=true,PROTECT_PDF_ENABLED=true,OFFICE_TO_PDF_ENABLED=true,MEDIA_FFMPEG_ENABLED=true,PDF_INTEROP_ENABLED=true"

DEPLOYMENT_STATE=$(gcloud run services describe "$GCP_CLOUD_RUN_SERVICE" \
  --project "$GCP_PROJECT_ID" \
  --region "$GCP_REGION" \
  --format=json)
DEPLOYED_SERVICE_URL=$(jq -er '.status.url' <<< "$DEPLOYMENT_STATE")
CURRENT_REVISION=$(jq -er '.status.latestReadyRevisionName' <<< "$DEPLOYMENT_STATE")
if [[ "$DEPLOYED_SERVICE_URL" != "$EXPECTED_SERVICE_URL" ]]; then
  echo "::error::Deployed Cloud Run service URL no longer matches gateway configuration"
  exit 1
fi
check_invoker_policy
check_project_invoker_policy

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  printf 'previous_revision=%s\ncurrent_revision=%s\n' "$PREVIOUS_REVISION" "$CURRENT_REVISION" >> "$GITHUB_OUTPUT"
fi
