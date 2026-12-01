oc() {
  s="$HOME/ai/settings"
  sbx run opencode \
    -e OPENCODE_CONFIG=/home/agent/custom-oc/opencode.jsonc . \
    "$s:/home/agent/custom-oc:ro" \
    "$HOME/ai/artifacts:/home/agent/artifacts" "$@"
}