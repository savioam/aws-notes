#!/bin/bash
# AWS resource cleanup script
# Usage:
#   ./cleanup.sh                                — dry run, all regions
#   ./cleanup.sh --region us-east-1            — dry run, one region
#   ./cleanup.sh --region us-east-1 --no-dry-run  — live, one region
#   ./cleanup.sh --no-dry-run                  — live, all regions
set -e

DRY_RUN=true
REGION_FILTER=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-dry-run)
      DRY_RUN=false
      shift ;;
    --region)
      REGION_FILTER="$2"
      shift 2 ;;
    --region=*)
      REGION_FILTER="${1#*=}"
      shift ;;
    *)
      echo "Unknown argument: $1"
      echo "Usage: $0 [--region <region>] [--no-dry-run]"
      exit 1 ;;
  esac
done

run() {
  if [ "$DRY_RUN" = true ]; then
    echo "  [dry run] $*"
  else
    "$@"
  fi
}

ACCOUNT=$(aws sts get-caller-identity --query Account --output text)

if [ -n "$REGION_FILTER" ]; then
  REGIONS="$REGION_FILTER"
else
  REGIONS=$(aws ec2 describe-regions --query 'Regions[*].RegionName' --output text)
fi

echo "Account : $ACCOUNT"
echo "Regions : ${REGION_FILTER:-all}"
if [ "$DRY_RUN" = true ]; then
  echo "Mode    : DRY RUN — nothing will be deleted"
  echo "Tip     : pass --no-dry-run to actually delete resources"
else
  echo "Mode    : LIVE — resources will be permanently deleted"
fi
echo ""

for REGION in $REGIONS; do
  echo "=== Region: $REGION ==="

  # EC2 instances
  INSTANCES=$(aws ec2 describe-instances --region $REGION \
    --filters Name=instance-state-name,Values=running,stopped \
    --query 'Reservations[*].Instances[*].InstanceId' --output text)
  for ID in $INSTANCES; do
    echo "  EC2: $ID"
    run aws ec2 terminate-instances --region $REGION --instance-ids $ID
  done

  # EBS volumes (detached only)
  VOLS=$(aws ec2 describe-volumes --region $REGION \
    --filters Name=status,Values=available \
    --query 'Volumes[*].VolumeId' --output text)
  for VOL in $VOLS; do
    echo "  EBS: $VOL"
    run aws ec2 delete-volume --region $REGION --volume-id $VOL
  done

  # Elastic IPs (unattached)
  ALLOCS=$(aws ec2 describe-addresses --region $REGION \
    --query 'Addresses[?AssociationId==null].AllocationId' --output text)
  for ALLOC in $ALLOCS; do
    echo "  EIP: $ALLOC"
    run aws ec2 release-address --region $REGION --allocation-id $ALLOC
  done

  # NAT gateways
  NATS=$(aws ec2 describe-nat-gateways --region $REGION \
    --filter Name=state,Values=available \
    --query 'NatGateways[*].NatGatewayId' --output text)
  for NAT in $NATS; do
    echo "  NAT: $NAT"
    run aws ec2 delete-nat-gateway --region $REGION --nat-gateway-id $NAT
  done

  # RDS instances
  DBS=$(aws rds describe-db-instances --region $REGION \
    --query 'DBInstances[*].DBInstanceIdentifier' --output text)
  for DB in $DBS; do
    echo "  RDS: $DB"
    run aws rds delete-db-instance --region $REGION --db-instance-identifier $DB --skip-final-snapshot
  done

  # Load balancers
  LBS=$(aws elbv2 describe-load-balancers --region $REGION \
    --query 'LoadBalancers[*].LoadBalancerArn' --output text)
  for LB in $LBS; do
    echo "  LB: $LB"
    run aws elbv2 delete-load-balancer --region $REGION --load-balancer-arn $LB
  done

  # ECS services
  CLUSTERS=$(aws ecs list-clusters --region $REGION --query clusterArns --output text)
  for CLUSTER in $CLUSTERS; do
    SERVICES=$(aws ecs list-services --region $REGION --cluster $CLUSTER --query serviceArns --output text)
    for SVC in $SERVICES; do
      echo "  ECS: $SVC"
      run aws ecs update-service --region $REGION --cluster $CLUSTER --service $SVC --desired-count 0
      run aws ecs delete-service --region $REGION --cluster $CLUSTER --service $SVC --force
    done
  done

  # Lambda functions
  FUNCS=$(aws lambda list-functions --region $REGION \
    --query 'Functions[*].FunctionName' --output text)
  for FN in $FUNCS; do
    echo "  Lambda: $FN"
    run aws lambda delete-function --region $REGION --function-name $FN
  done

  # Snapshots (owned by this account)
  SNAPS=$(aws ec2 describe-snapshots --region $REGION \
    --owner-ids $ACCOUNT \
    --query 'Snapshots[*].SnapshotId' --output text)
  for SNAP in $SNAPS; do
    echo "  Snapshot: $SNAP"
    run aws ec2 delete-snapshot --region $REGION --snapshot-id $SNAP
  done

done

echo ""
if [ "$DRY_RUN" = true ]; then
  echo "Dry run complete. Run with --no-dry-run to delete the above resources."
else
  echo "Cleanup complete."
fi
