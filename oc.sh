#!/usr/bin/env bash
# Source this file (e.g. from ~/.bashrc):  source /path/to/OpenCodeDev/oc.sh

_oc_root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Load .env (KEY=value, optional double quotes, # comments ignored)
if [[ -f "$_oc_root/.env" ]]; then
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    if [[ $line =~ ^[[:space:]]*([^#=[:space:]]+)[[:space:]]*=[[:space:]]*(.*)$ ]]; then
      val=${BASH_REMATCH[2]}
      val=${val#\"}
      val=${val%\"}
      export "${BASH_REMATCH[1]}=$val"
    fi
  done < "$_oc_root/.env"
  unset line val
fi

oc() {
  local root="$_oc_root"
  local harness="$root/harness"
  local settings="$harness/settings"
  local artifacts="$harness/artifacts"
  local port=8080
  local name="opencode-$(basename "$PWD")"

  # Start llama-server if nothing is listening on the port yet
  if ! (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    nohup llama-server \
      -hf "$CUSTOM_OC_LLAMA_MODEL" \
      --alias qwen3.8 --jinja -ngl 99 \
      -c "$CUSTOM_OC_LLAMA_CONTEXT" \
      -fa on --cache-type-k q8_0 --cache-type-v q8_0 \
      --host 127.0.0.1 --port "$port" \
      > "${TMPDIR:-/tmp}/llama-server.log" 2>&1 &
    disown

    echo "Waiting for model..."
    until curl -sf "http://127.0.0.1:$port/health" > /dev/null; do
      sleep 2
    done
  fi

  # Create the sandbox once per project folder
  if ! sbx ls | grep -qF -- "$name"; then
    sbx create opencode --name "$name" \
      -e OPENCODE_CONFIG=/home/agent/oc-config.jsonc . \
      "$root/opencode.jsonc:/home/agent/oc-config.jsonc:ro" \
      "$settings:/home/agent/custom-oc:ro" \
      "$settings/agents:/home/agent/.config/opencode/agents:ro" \
      "$artifacts:/home/agent/artifacts"
    sbx policy allow network --sandbox "$name" "localhost:$port"
  fi

  sbx run --name "$name" "$@"
}