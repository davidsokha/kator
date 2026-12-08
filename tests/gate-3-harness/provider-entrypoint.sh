#!/bin/sh
set -eu
gateway=$1
mode=$2
uid=$3
gid=$4
provider=$5
shift 5

. /opt/kator-gate3-harness/provider-firewall.sh

export HOME=/tmp/provider-home TMPDIR=/tmp
export CODEX_HOME=/tmp/provider-home/.codex CLAUDE_CONFIG_DIR=/tmp/provider-home/.claude
mkdir -p "$CODEX_HOME" "$CLAUDE_CONFIG_DIR"
chown "$uid:$gid" "$HOME" "$CODEX_HOME" "$CLAUDE_CONFIG_DIR"
export HTTPS_PROXY="http://$gateway:3128" HTTP_PROXY="http://$gateway:3128"
export DISABLE_NONESSENTIAL_MODEL_CALLS=1
if [ "$mode" = fixture ]; then
  unset HTTP_PROXY HTTPS_PROXY
  export OPENAI_BASE_URL="http://$gateway:3128/v1" ANTHROPIC_BASE_URL="http://$gateway:3128"
  export OPENAI_API_KEY=kator-offline-key ANTHROPIC_API_KEY=kator-offline-key
fi
if [ "$provider" = codex ]; then
  unset ANTHROPIC_API_KEY
else
  unset OPENAI_API_KEY
fi
exec setpriv --bounding-set=-all,+setuid,+setgid --inh-caps=-all --ambient-caps=-all \
  --reuid="$uid" --regid="$gid" --clear-groups /opt/kator-provider "$@"
