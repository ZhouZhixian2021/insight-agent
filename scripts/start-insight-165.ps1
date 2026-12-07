[CmdletBinding()]
param(
  [ValidateRange(1024, 65535)][int]$Port = 54513,
  [switch]$NoOpen,
  [string]$DataDirectory = (Join-Path $env:LOCALAPPDATA 'InsightAgent\pr165-trial'),
  [string]$SettingsSource = 'D:\code\insight\insight-agent-dev\.dsh-runtime'
)

$entry = Join-Path $PSScriptRoot 'start-insight-165.mjs'
$options = @('--port', [string]$Port, '--data-directory', $DataDirectory, '--settings-source', $SettingsSource)
if ($NoOpen) { $options += '--no-open' }
& node $entry @options
exit $LASTEXITCODE
