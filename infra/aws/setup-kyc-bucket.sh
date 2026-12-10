#!/usr/bin/env bash
# Creates the private KYC documents bucket and a least-privilege IAM identity
# for the Backend, then writes the Backend's S3 settings into Backend/.env.
#
# Usage (Git Bash, after `aws login`):
#   infra/aws/setup-kyc-bucket.sh <bucket-name> <region> "<allowed-origin>[,<origin>...]"
# Example:
#   infra/aws/setup-kyc-bucket.sh dhobi-matrimony-kyc-123456789012 ap-south-1 \
#     "http://localhost:5173,http://localhost:5174,https://app.example.com,https://admin.example.com"
#
# Safe to run again: every step checks what already exists. The secret access
# key is never printed; it goes straight into Backend/.env (git-ignored).
set -euo pipefail

BUCKET="${1:?bucket name required}"
REGION="${2:?region required}"
ORIGINS="${3:?comma-separated allowed origins required}"
IAM_USER="dhobi-matrimony-backend"
POLICY_NAME="dhobi-matrimony-kyc-s3"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# The AWS CLI on Windows cannot read Git Bash paths inside file:// URLs; give it a native path.
if command -v cygpath >/dev/null 2>&1; then WORK_URL="$(cygpath -m "$WORK")"; else WORK_URL="$WORK"; fi

echo "1/7 Bucket s3://$BUCKET in $REGION"
if aws s3api head-bucket --bucket "$BUCKET" --region "$REGION" 2>/dev/null; then
  echo "    exists, keeping it"
else
  if [ "$REGION" = "us-east-1" ]; then
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" >/dev/null
  else
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" \
      --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null
  fi
  echo "    created"
fi

echo "2/7 Block all public access"
aws s3api put-public-access-block --bucket "$BUCKET" --region "$REGION" \
  --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true

echo "3/7 Default encryption (SSE-S3) and bucket-owner-enforced ownership (ACLs off)"
aws s3api put-bucket-encryption --bucket "$BUCKET" --region "$REGION" \
  --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}'
aws s3api put-bucket-ownership-controls --bucket "$BUCKET" --region "$REGION" \
  --ownership-controls '{"Rules":[{"ObjectOwnership":"BucketOwnerEnforced"}]}'

echo "4/7 CORS for browser uploads from: $ORIGINS"
node -e '
  const [template, origins, out] = process.argv.slice(1);
  const cors = JSON.parse(require("fs").readFileSync(template, "utf8"));
  cors.CORSRules[0].AllowedOrigins = origins.split(",").map((o) => o.trim()).filter(Boolean);
  require("fs").writeFileSync(out, JSON.stringify(cors));
' "$HERE/kyc-bucket-cors.json" "$ORIGINS" "$WORK/cors.json"
aws s3api put-bucket-cors --bucket "$BUCKET" --region "$REGION" --cors-configuration "file://$WORK_URL/cors.json"

echo "5/7 IAM policy $POLICY_NAME (Put/Get/Delete objects + ListBucket on this bucket only)"
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
POLICY_ARN="arn:aws:iam::$ACCOUNT_ID:policy/$POLICY_NAME"
sed "s/__BUCKET__/$BUCKET/g" "$HERE/kyc-bucket-policy.json" > "$WORK/policy.json"
if aws iam get-policy --policy-arn "$POLICY_ARN" >/dev/null 2>&1; then
  # Keep at most 5 versions: drop the oldest non-default one before adding a new default.
  OLD="$(aws iam list-policy-versions --policy-arn "$POLICY_ARN" \
    --query 'Versions[?IsDefaultVersion==`false`].VersionId' --output text | awk '{print $NF}')"
  COUNT="$(aws iam list-policy-versions --policy-arn "$POLICY_ARN" --query 'length(Versions)' --output text)"
  if [ "$COUNT" -ge 5 ] && [ -n "$OLD" ]; then
    aws iam delete-policy-version --policy-arn "$POLICY_ARN" --version-id "$OLD"
  fi
  aws iam create-policy-version --policy-arn "$POLICY_ARN" \
    --policy-document "file://$WORK_URL/policy.json" --set-as-default >/dev/null
  echo "    updated"
else
  aws iam create-policy --policy-name "$POLICY_NAME" \
    --policy-document "file://$WORK_URL/policy.json" >/dev/null
  echo "    created"
fi

echo "6/7 IAM user $IAM_USER (programmatic access only, no console password)"
if aws iam get-user --user-name "$IAM_USER" >/dev/null 2>&1; then
  echo "    exists, keeping it"
else
  aws iam create-user --user-name "$IAM_USER" >/dev/null
  echo "    created"
fi
aws iam attach-user-policy --user-name "$IAM_USER" --policy-arn "$POLICY_ARN"

echo "7/7 Access key -> Backend/.env"
KEYS="$(aws iam list-access-keys --user-name "$IAM_USER" --query 'length(AccessKeyMetadata)' --output text)"
if [ "$KEYS" -gt 0 ]; then
  echo "    $IAM_USER already has an access key; not creating another."
  echo "    To rotate: create a new key in the IAM console, put it in Backend/.env, then delete the old one."
  node "$HERE/write-backend-env.mjs" "$ROOT/Backend/.env" "$BUCKET" "$REGION"
else
  aws iam create-access-key --user-name "$IAM_USER" --output json > "$WORK/key.json"
  node "$HERE/write-backend-env.mjs" "$ROOT/Backend/.env" "$BUCKET" "$REGION" "$WORK/key.json"
fi

echo "Done. Bucket: $BUCKET  Region: $REGION  Account: $ACCOUNT_ID"
