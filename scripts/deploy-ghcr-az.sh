#!/usr/bin/env bash
set -euo pipefail

# Usage: 
#   ./scripts/deploy-ghcr-az.sh [options]
#   ./scripts/deploy-ghcr-az.sh --env prod
#   ./scripts/deploy-ghcr-az.sh --env dev --rollback 20260117-abc1234
#   ./scripts/deploy-ghcr-az.sh --env prod --list-revisions
#   ./scripts/deploy-ghcr-az.sh --image-tag develop
#
# Options:
#   --env <environment>     Target environment: dev or prod (default: dev)
#   --image-tag <tag>       Base image tag (default: develop for dev, latest for prod)
#   --rollback <revision>   Deploy a specific revision (format: YYYYMMDD-gitsha)
#   --list-revisions        List available revisions
#   --skip-build            Skip building, deploy existing revision
#
# Environment Variables:
#   REPO: ghcr.io/networkengineer-cloud/go-volunteer-media
#   APP_NAME: Override app name (default: ca-volunteer-media-{env})
#   RG: Override resource group (default: rg-volunteer-media-{env})
#   VITE_LAUNCHDARKLY_CLIENT_ID: LaunchDarkly client-side ID baked into the
#     frontend bundle at build time (not read at container runtime - Vite
#     inlines VITE_-prefixed vars during `vite build`). Not a secret: LD's
#     client-side ID is designed to be exposed in browser JS. Leave unset
#     to build without LaunchDarkly, same as before this var existed.

# Defaults
ENVIRONMENT="dev"
IMAGE_TAG=""
REPO="${REPO:-ghcr.io/networkengineer-cloud/go-volunteer-media}"
APP_NAME=""
RG=""
VITE_LAUNCHDARKLY_CLIENT_ID="${VITE_LAUNCHDARKLY_CLIENT_ID:-}"
ROLLBACK_REVISION=""
LIST_REVISIONS=false
SKIP_BUILD=false

# Parse arguments
while [[ $# -gt 0 ]]; do
  case $1 in
    --env)
      ENVIRONMENT="$2"
      if [[ "${ENVIRONMENT}" != "dev" && "${ENVIRONMENT}" != "prod" ]]; then
        echo "Error: --env must be 'dev' or 'prod'"
        exit 1
      fi
      shift 2
      ;;
    --image-tag)
      IMAGE_TAG="$2"
      shift 2
      ;;
    --rollback)
      ROLLBACK_REVISION="$2"
      shift 2
      ;;
    --list-revisions)
      LIST_REVISIONS=true
      shift
      ;;
    --skip-build)
      SKIP_BUILD=true
      shift
      ;;
    -h|--help)
      echo "Usage: ./scripts/deploy-ghcr-az.sh [options]"
      echo ""
      echo "Options:"
      echo "  --env <environment>     Target environment: dev or prod (default: dev)"
      echo "  --image-tag <tag>       Base image tag (default: develop for dev, latest for prod)"
      echo "  --rollback <revision>   Deploy a specific revision (format: YYYYMMDD-gitsha)"
      echo "  --list-revisions        List available revisions"
      echo "  --skip-build            Skip building, deploy existing revision"
      echo "  -h, --help              Show this help message"
      echo ""
      echo "Examples:"
      echo "  ./scripts/deploy-ghcr-az.sh --env prod"
      echo "  ./scripts/deploy-ghcr-az.sh --env dev --image-tag main"
      echo "  ./scripts/deploy-ghcr-az.sh --env prod --rollback 20260117-abc1234"
      echo "  ./scripts/deploy-ghcr-az.sh --env prod --list-revisions"
      exit 0
      ;;
    *)
      echo "Error: Unknown option '$1'"
      echo "Run './scripts/deploy-ghcr-az.sh --help' for usage information"
      exit 1
      ;;
  esac
done

# Set environment-specific defaults
if [[ -z "${APP_NAME}" ]]; then
  APP_NAME="ca-volunteer-media-${ENVIRONMENT}"
fi

if [[ -z "${RG}" ]]; then
  RG="rg-volunteer-media-${ENVIRONMENT}"
fi

if [[ -z "${IMAGE_TAG}" ]]; then
  if [[ "${ENVIRONMENT}" == "prod" ]]; then
    IMAGE_TAG="latest"
  else
    IMAGE_TAG="develop"
  fi
fi

echo "=========================================="
echo "Deployment Configuration"
echo "=========================================="
echo "Environment:    ${ENVIRONMENT}"
echo "Image Tag:      ${IMAGE_TAG}"
echo "App Name:       ${APP_NAME}"
echo "Resource Group: ${RG}"
echo "Repository:     ${REPO}"
echo "=========================================="
echo ""

# Function to list available revisions
list_revisions() {
  echo "Available revisions in ${REPO}:"
  echo "========================================"
  
  # List tags from Docker registry (if gh CLI is available)
  if command -v gh &> /dev/null; then
    echo "Fetching from GitHub Container Registry..."
    gh api -H "Accept: application/vnd.github+json" \
      "/orgs/networkengineer-cloud/packages/container/go-volunteer-media/versions" \
      --jq '.[] | select(.metadata.container.tags[] | test("^[0-9]{8}-")) | .metadata.container.tags[] | select(test("^[0-9]{8}-"))' 2>/dev/null | sort -r | head -20 || echo "Could not fetch from registry"
  fi
  
  echo ""
  echo "Active Azure Container App revisions:"
  echo "========================================"
  az containerapp revision list \
    --name "${APP_NAME}" \
    --resource-group "${RG}" \
    --query "[].{Name:name,Created:properties.createdTime,Active:properties.active,Traffic:properties.trafficWeight,Image:properties.template.containers[0].image}" \
    -o table
}

# Handle --list-revisions
if [[ "${LIST_REVISIONS}" == true ]]; then
  list_revisions
  exit 0
fi

# Retry a docker push a few times. ghcr.io pushes occasionally fail on the
# final blob-commit request with "timeout awaiting response headers" even
# though all bytes already uploaded - a transient hiccup in the local Docker
# network path, not a real failure. A retry is cheap: Docker skips layers
# that already landed and only redoes the one that timed out.
push_with_retry() {
  local image="$1"
  local attempt=1
  local max_attempts=3
  until docker push "${image}"; do
    if [[ "${attempt}" -ge "${max_attempts}" ]]; then
      echo "Error: docker push ${image} failed after ${max_attempts} attempts"
      return 1
    fi
    echo "Push failed (attempt ${attempt}/${max_attempts}), retrying ${image} in 10s..."
    sleep 10
    attempt=$((attempt + 1))
  done
}

# Generate revision tag (date + git SHA)
if [[ -z "${ROLLBACK_REVISION}" ]]; then
  DATE=$(date +%Y%m%d)
  GIT_SHA=$(git rev-parse --short HEAD 2>/dev/null || echo "unknown")
  REVISION_TAG="${DATE}-${GIT_SHA}"
  
  echo "Creating new revision for ${ENVIRONMENT}: ${REVISION_TAG}"
else
  REVISION_TAG="${ROLLBACK_REVISION}"
  echo "Rolling back ${ENVIRONMENT} to revision: ${REVISION_TAG}"
  SKIP_BUILD=true
fi

FULL_IMAGE_TAG="${REPO}:${REVISION_TAG}"

# Build and push new image (unless rolling back)
if [[ "${SKIP_BUILD}" == false ]]; then
  echo "Building image ${FULL_IMAGE_TAG} for linux/amd64..."
  BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  GIT_SHA_FULL=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
  # The org.opencontainers.image.* labels override the ones inherited from
  # the base image (Dockerfile.base), which otherwise report the base
  # image's title, commit and build date for every app image.
  docker build --platform linux/amd64 \
    --cache-from "${REPO}:${IMAGE_TAG}" \
    --build-arg GIT_SHA="${GIT_SHA}" \
    --build-arg VITE_LAUNCHDARKLY_CLIENT_ID="${VITE_LAUNCHDARKLY_CLIENT_ID}" \
    -t "${FULL_IMAGE_TAG}" \
    -t "${REPO}:${IMAGE_TAG}" \
    --label "revision=${REVISION_TAG}" \
    --label "git-sha=${GIT_SHA}" \
    --label "build-date=${BUILD_DATE}" \
    --label "org.opencontainers.image.title=go-volunteer-media" \
    --label "org.opencontainers.image.description=MyHAWS Volunteer Portal" \
    --label "org.opencontainers.image.revision=${GIT_SHA_FULL}" \
    --label "org.opencontainers.image.version=${REVISION_TAG}" \
    --label "org.opencontainers.image.created=${BUILD_DATE}" \
    .
  
  echo "Pushing revision image to registry..."
  push_with_retry "${FULL_IMAGE_TAG}"

  echo "Pushing base tag to registry..."
  push_with_retry "${REPO}:${IMAGE_TAG}"
else
  echo "Skipping build (--skip-build or --rollback specified)"

  # Verify the image exists
  if ! docker manifest inspect "${FULL_IMAGE_TAG}" &> /dev/null; then
    echo "Error: Image ${FULL_IMAGE_TAG} not found in registry"
    echo "Available revisions:"
    list_revisions
    exit 1
  fi
fi

# Resolve the tag to its immutable digest before deploying. REVISION_TAG is
# just {date}-{git-sha}, so re-running a deploy on the same day at an
# unchanged commit reuses the exact same tag string - Azure then sees no
# diff on `--image` and can skip pulling the new content, silently leaving
# the previous (stale) revision running even though the registry has been
# updated. `docker pull` re-resolves the tag against the registry right
# before we deploy, so the digest we hand to Azure always matches what was
# just pushed, not whatever the tag happened to resolve to earlier.
echo "Resolving ${FULL_IMAGE_TAG} to its digest..."
docker pull --platform linux/amd64 "${FULL_IMAGE_TAG}" > /dev/null
IMAGE_DIGEST=$(docker inspect "${FULL_IMAGE_TAG}" --format '{{index .RepoDigests 0}}')
if [[ -z "${IMAGE_DIGEST}" ]]; then
  echo "Error: Could not resolve digest for ${FULL_IMAGE_TAG}"
  exit 1
fi

echo ""
echo "Updating Azure Container App '${APP_NAME}' (${ENVIRONMENT}) to use image ${IMAGE_DIGEST}..."

# Generate Azure revision suffix (alphanumeric and hyphens only). Azure
# rejects re-provisioning a suffix that already exists on the app, even
# after the earlier revision is inactive - so a suffix built only from
# {date}-{git-sha} collides on a second same-day deploy at an unchanged
# commit. Appending the build time keeps it unique per invocation while
# staying far under Azure's revision-name length limit.
GIT_SHORT=$(echo ${REVISION_TAG} | cut -d'-' -f2 | cut -c1-6)  # First 6 chars of git SHA
BUILD_TIME=$(date -u +%H%M%S)  # HHMMSS (UTC)
REVISION_SUFFIX="${GIT_SHORT}${BUILD_TIME}"

echo "Using Azure revision suffix: ${REVISION_SUFFIX}"

az containerapp update \
  --name "${APP_NAME}" \
  --resource-group "${RG}" \
  --image "${IMAGE_DIGEST}" \
  --revision-suffix "${REVISION_SUFFIX}"

# Check the revision this deploy just created. Azure names it
# "{app}--{suffix}", so there is no need to guess from `revision list`,
# whose order is not by creation time: taking "[0]" there reported an
# older, already-healthy revision instead of the new one.
AZURE_REVISION="${APP_NAME}--${REVISION_SUFFIX}"
echo "New revision: ${AZURE_REVISION}"
echo ""
echo "Waiting for revision to become healthy (up to 5 minutes)..."

HEALTH=""
RUNNING=""
for _ in $(seq 1 30); do
  STATE=$(az containerapp revision show \
    --name "${APP_NAME}" \
    --resource-group "${RG}" \
    --revision "${AZURE_REVISION}" \
    --query "[properties.healthState, properties.runningState]" \
    -o tsv 2>/dev/null | tr '\n' ' ' || true)
  read -r HEALTH RUNNING <<< "${STATE}"
  echo "  health=${HEALTH:-unknown} running=${RUNNING:-unknown}"
  if [[ "${HEALTH}" == "Healthy" && "${RUNNING}" == "Running" ]]; then
    break
  fi
  if [[ "${HEALTH}" == "Unhealthy" || "${RUNNING}" == "Failed" || "${RUNNING}" == "Degraded" ]]; then
    break
  fi
  sleep 10
done

az containerapp revision show \
  --name "${APP_NAME}" \
  --resource-group "${RG}" \
  --revision "${AZURE_REVISION}" \
  --query "{Name:name,Active:properties.active,Traffic:properties.trafficWeight,Replicas:properties.replicas,Health:properties.healthState,Running:properties.runningState,Image:properties.template.containers[0].image}" \
  -o table || true

if [[ "${HEALTH}" != "Healthy" || "${RUNNING}" != "Running" ]]; then
  echo ""
  echo "Error: revision ${AZURE_REVISION} did not become healthy (health=${HEALTH:-unknown}, running=${RUNNING:-unknown})"
  echo "Check logs: az containerapp logs show --name ${APP_NAME} --resource-group ${RG} --revision ${AZURE_REVISION}"
  exit 1
fi

echo ""
echo "=========================================="
echo "Deployment finished successfully!"
echo "=========================================="
echo "Environment: ${ENVIRONMENT}"
echo "Revision:    ${REVISION_TAG}"
echo "Tag:         ${FULL_IMAGE_TAG}"
echo "Deployed:    ${IMAGE_DIGEST}"
echo ""
echo "To rollback to this revision later, run:"
echo "  ./scripts/deploy-ghcr-az.sh --env ${ENVIRONMENT} --rollback ${REVISION_TAG}"
echo ""
echo "To list all revisions:"
echo "  ./scripts/deploy-ghcr-az.sh --env ${ENVIRONMENT} --list-revisions"
