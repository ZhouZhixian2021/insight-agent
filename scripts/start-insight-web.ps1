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
$dshArguments = @('dsh', 'web', '--host', '127.0.0.1', '--port', [string]$Port)
if ($Port -ne 0) {
  # The account callback accepts localhost, which has its own browser cookies.
  $dshArguments += @('--public-url', "http://localhost:$Port")
}
if ($NoOpen) {
  $dshArguments += '--no-open'
}

& pnpm @dshArguments
exit $LASTEXITCODE
