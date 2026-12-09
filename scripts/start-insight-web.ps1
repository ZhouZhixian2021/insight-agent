[CmdletBinding()]
param(
  [ValidateRange(0, 65535)]
  [int]$Port = 3080,
  [switch]$NoOpen,
  [string]$RuntimeHome
)

$ErrorActionPreference = 'Stop'
if (-not $RuntimeHome) {
  $RuntimeHome = Join-Path (Split-Path -Parent $PSScriptRoot) '.dsh-runtime'
}
$env:DSH_HOME = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($RuntimeHome)
# Use one loopback origin so repeated launches reuse the browser's login cookie.
$dshArguments = @('dsh', 'web', '--host', '127.0.0.2', '--port', [string]$Port)
if ($NoOpen) {
  $dshArguments += '--no-open'
}

& pnpm @dshArguments
exit $LASTEXITCODE
