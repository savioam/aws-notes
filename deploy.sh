#!/bin/bash
# ──────────────────────────────────────────────
# MERN Notes App — Full AWS Deployment Script
# Deploys infrastructure via CloudFormation,
# then builds and uploads the frontend to S3.
# ──────────────────────────────────────────────
set -e
export PATH="/opt/homebrew/bin:$PATH"

# ── Configuration ─────────────────────────────
STACK_NAME="mern-notes"
REGION="us-east-1"
KEY_NAME="mern-notes-key"
KEY_FILE="$HOME/.ssh/${KEY_NAME}.pem"
DB_PASSWORD="ChangeMe_Db_2024"
JWT_SECRET="ChangeMe_Jwt_2024"
PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "============================================"
echo " MERN Notes App — AWS Deployment"
echo "============================================"
echo ""
echo "Stack:   $STACK_NAME"
echo "Region:  $REGION"
echo "Project: $PROJECT_DIR"
echo ""

# ── Step 1: Create EC2 Key Pair (skip if exists) ──
echo "── Step 1: EC2 Key Pair ──"
if [ -f "$KEY_FILE" ]; then
  echo "Key file $KEY_FILE already exists, skipping."
else
  # Check if key pair exists in AWS
  if aws ec2 describe-key-pairs --key-names "$KEY_NAME" --region "$REGION" > /dev/null 2>&1; then
    echo "Key pair '$KEY_NAME' exists in AWS but no local .pem file."
    echo "Either download it or delete it with:"
    echo "  aws ec2 delete-key-pair --key-name $KEY_NAME --region $REGION"
    echo "Then re-run this script."
    exit 1
  fi

  echo "Creating key pair: $KEY_NAME"
  mkdir -p "$HOME/.ssh"
  aws ec2 create-key-pair \
    --key-name "$KEY_NAME" \
    --region "$REGION" \
    --query 'KeyMaterial' \
    --output text > "$KEY_FILE"
  chmod 400 "$KEY_FILE"
  echo "Saved to $KEY_FILE"
fi
echo ""

# ── Step 2: Deploy CloudFormation Stack ───────
echo "── Step 2: CloudFormation Stack ──"

# Check if stack already exists
STACK_STATUS=$(aws cloudformation describe-stacks \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --query 'Stacks[0].StackStatus' \
  --output text 2>/dev/null || echo "DOES_NOT_EXIST")

if [ "$STACK_STATUS" = "CREATE_COMPLETE" ] || [ "$STACK_STATUS" = "UPDATE_COMPLETE" ]; then
  echo "Stack '$STACK_NAME' already exists (status: $STACK_STATUS). Skipping creation."
elif [ "$STACK_STATUS" = "DOES_NOT_EXIST" ]; then
  echo "Creating stack '$STACK_NAME'... (this takes ~10-15 minutes)"
  aws cloudformation create-stack \
    --stack-name "$STACK_NAME" \
    --region "$REGION" \
    --template-body "file://${PROJECT_DIR}/infra/cloudformation.yaml" \
    --capabilities CAPABILITY_NAMED_IAM \
    --parameters \
      ParameterKey=DBPassword,ParameterValue="$DB_PASSWORD" \
      ParameterKey=JWTSecret,ParameterValue="$JWT_SECRET" \
      ParameterKey=EC2KeyPair,ParameterValue="$KEY_NAME"

  echo "Waiting for stack to complete..."
  aws cloudformation wait stack-create-complete \
    --stack-name "$STACK_NAME" \
    --region "$REGION"
  echo "Stack created successfully!"
else
  echo "Stack is in state: $STACK_STATUS"
  echo "Cannot proceed. Fix or delete the stack first:"
  echo "  aws cloudformation delete-stack --stack-name $STACK_NAME --region $REGION"
  exit 1
fi
echo ""

# ── Step 3: Get Stack Outputs ─────────────────
echo "── Step 3: Reading Stack Outputs ──"

get_output() {
  aws cloudformation describe-stacks \
    --stack-name "$STACK_NAME" \
    --region "$REGION" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" \
    --output text
}

EC2_IP=$(get_output "EC2PublicIP")
BACKEND_URL=$(get_output "BackendURL")
BUCKET_NAME=$(get_output "FrontendBucketName")
CLOUDFRONT_URL=$(get_output "CloudFrontURL")
RDS_ENDPOINT=$(get_output "RDSEndpoint")

echo "EC2 Public IP:  $EC2_IP"
echo "Backend URL:    $BACKEND_URL"
echo "S3 Bucket:      $BUCKET_NAME"
echo "CloudFront URL: $CLOUDFRONT_URL"
echo "RDS Endpoint:   $RDS_ENDPOINT"
echo ""

# ── Step 4: Wait for EC2 to be reachable ──────
echo "── Step 4: Waiting for EC2 instance ──"
echo "Waiting for EC2 status checks to pass..."
INSTANCE_ID=$(aws ec2 describe-instances \
  --region "$REGION" \
  --filters "Name=ip-address,Values=$EC2_IP" \
  --query 'Reservations[0].Instances[0].InstanceId' \
  --output text)

aws ec2 wait instance-status-ok \
  --instance-ids "$INSTANCE_ID" \
  --region "$REGION"
echo "EC2 instance is ready: $INSTANCE_ID"
echo ""

# ── Step 5: Update CORS on EC2 ────────────────
echo "── Step 5: Updating CORS origin on EC2 ──"
ssh -o StrictHostKeyChecking=no -i "$KEY_FILE" "ec2-user@${EC2_IP}" << REMOTECMD
  cd /home/ec2-user/app
  sed -i 's|CORS_ORIGIN=.*|CORS_ORIGIN=${CLOUDFRONT_URL}|' .env
  docker compose up -d backend
REMOTECMD
echo "CORS updated to: $CLOUDFRONT_URL"
echo ""

# ── Step 6: Verify Backend Health ─────────────
echo "── Step 6: Checking backend health ──"
for i in 1 2 3 4 5; do
  HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" "${BACKEND_URL}/health" 2>/dev/null || echo "000")
  if [ "$HTTP_CODE" = "200" ]; then
    echo "Backend is healthy!"
    break
  fi
  echo "Attempt $i: got $HTTP_CODE, retrying in 10s..."
  sleep 10
done

if [ "$HTTP_CODE" != "200" ]; then
  echo "WARNING: Backend health check failed. SSH in to debug:"
  echo "  ssh -i $KEY_FILE ec2-user@$EC2_IP"
  echo "  docker compose logs backend"
  echo ""
  echo "Continuing with frontend deployment anyway..."
fi
echo ""

# ── Step 7: Build Frontend ────────────────────
echo "── Step 7: Building frontend ──"
cd "$PROJECT_DIR/frontend"
VITE_API_URL="$BACKEND_URL" npm run build
echo "Frontend built successfully."
echo ""

# ── Step 8: Upload to S3 ─────────────────────
echo "── Step 8: Uploading to S3 ──"
aws s3 sync dist/ "s3://${BUCKET_NAME}" \
  --region "$REGION" \
  --delete
echo "Frontend uploaded to S3."
echo ""

# ── Step 9: Invalidate CloudFront Cache ───────
echo "── Step 9: Invalidating CloudFront cache ──"
DIST_ID=$(aws cloudfront list-distributions \
  --query "DistributionList.Items[?Comment=='${STACK_NAME} frontend'].Id" \
  --output text)

if [ -n "$DIST_ID" ] && [ "$DIST_ID" != "None" ]; then
  aws cloudfront create-invalidation \
    --distribution-id "$DIST_ID" \
    --paths "/*" > /dev/null
  echo "Cache invalidation started for distribution: $DIST_ID"
else
  echo "WARNING: Could not find CloudFront distribution ID. Skipping invalidation."
fi
echo ""

# ── Done ──────────────────────────────────────
echo "============================================"
echo " Deployment Complete!"
echo "============================================"
echo ""
echo " Frontend: $CLOUDFRONT_URL"
echo " Backend:  $BACKEND_URL"
echo " SSH:      ssh -i $KEY_FILE ec2-user@$EC2_IP"
echo ""
echo " To tear down everything:"
echo "   aws s3 rm s3://$BUCKET_NAME --recursive"
echo "   aws cloudformation delete-stack --stack-name $STACK_NAME --region $REGION"
echo ""
