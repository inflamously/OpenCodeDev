$envFile = "$PSScriptRoot\.env"
if (Test-Path $envFile) {
  Get-Content $envFile | ForEach-Object {
    if ($_ -match '^\s*([^#=\s]+)\s*=\s*(.*)$') {
      Set-Item "env:$($Matches[1])" $Matches[2].Trim('"')
    }
  }
}

function oc {
  $root      = "I:\Programming\OpenCodeDev"
  $harness   = "${root}\harness"
  $settings  = "${harness}\settings"
  $artifacts = "${harness}\artifacts"
  $port      = 8080
  $name = "opencode-" + (Split-Path -Leaf (Get-Location))

  if (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) {
    Start-Process llama-server -ArgumentList @(
      "-hf", $env:CUSTOM_OC_LLAMA_MODEL,
      "--alias", "qwen3.8", "--jinja", "-ngl", "99",
      "-c", $env:CUSTOM_OC_LLAMA_CONTEXT,
      "-fa", "on", "--cache-type-k", "q8_0", "--cache-type-v", "q8_0",
      "--host", "127.0.0.1", "--port", $port
    )
    Write-Host "Waiting for model..."
    do {
      Start-Sleep 2
      $ok = try { Invoke-RestMethod "http://127.0.0.1:$port/health"; $true } catch { $false }
    } until ($ok)
  }

  if (-not (sbx ls | Select-String -SimpleMatch $name)) {
    sbx create opencode --name $name `
      -e OPENCODE_CONFIG=/home/agent/oc-config.jsonc . `
      "${root}\opencode.jsonc:/home/agent/oc-config.jsonc:ro" `
      "${settings}:/home/agent/custom-oc:ro" `
      "${settings}\agents:/home/agent/.config/opencode/agents:ro" `
      "${artifacts}:/home/agent/artifacts"
    sbx policy allow network --sandbox $name localhost:$port
  }

  sbx run --name $name @args
}