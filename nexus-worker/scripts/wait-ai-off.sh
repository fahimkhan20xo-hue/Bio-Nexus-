#!/usr/bin/env bash
# Waits until a deployed Worker reports that AI is OFF, on several looks in a row. Used right after a deploy that must switch AI off
# (after the staging AI tests, and after a failed production launch).
#   usage: wait-ai-off.sh <base url> [wrangler deploy arguments, for example "--env staging"]
#
# After a deploy the old and the new version can both answer for a while, so ONE look proves nothing. This looks every few
# seconds, needs the answer "off" several times in a row, deploys once more if AI is still on after a while, and fails
# loudly (never a false "all good") if AI is still on, keeps flipping, or the server does not answer.
set -uo pipefail
url="${1:?usage: wait-ai-off.sh <base url> [wrangler deploy arguments]}"
deploy_args="${2:-}"
step="${WAIT_STEP:-2}"                  # seconds between two looks
need="${WAIT_CONSECUTIVE:-8}"           # "off" this many looks in a row
redeploy_at="${WAIT_REDEPLOY_AT:-40}"   # deploy once more if AI is not confirmed off after this many seconds
max="${WAIT_MAX:-120}"                  # give up after this many seconds
deploy_cmd="${WRANGLER_CMD:-npx wrangler deploy}"

# no jq needed: node is always there (the workflow sets it up) and refuses anything that is not JSON
is_off() {
  printf '%s' "$1" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.exit(JSON.parse(s).aiEnabled===false?0:1)}catch(e){process.exit(1)}})'
}

waited=0
redeployed=0
streak=0
body=""
while [ "$waited" -le "$max" ]; do
  body="$(curl -fsS --max-time 10 "${url%/}/v1/health" 2>/dev/null || true)"
  if is_off "$body"; then
    streak=$((streak + 1))
    if [ "$streak" -ge "$need" ]; then
      echo "AI is OFF (${need} looks in a row, after ${waited}s): ${body}"
      exit 0
    fi
  else
    streak=0
  fi
  if [ "$redeployed" -eq 0 ] && [ "$waited" -ge "$redeploy_at" ]; then
    echo "AI is still not confirmed off after ${waited}s: deploying once more"
    # shellcheck disable=SC2086
    $deploy_cmd $deploy_args 2>&1 | tail -n 5
    redeployed=1
  fi
  sleep "$step"
  waited=$((waited + step))
done
echo "::error::AI is NOT confirmed off ${max}s after the deploy (still on, flipping between versions, or no answer). Last answer: ${body}"
exit 1
