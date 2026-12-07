[CmdletBinding()]
param(
  [ValidateRange(1024, 65535)][int]$Port = 54513,
  [switch]$NoOpen,
  [string]$DataDirectory = (Join-Path $env:LOCALAPPDATA 'InsightAgent\pr165-trial'),
  [string]$SettingsSource = 'D:\code\insight\insight-agent-dev\.dsh-runtime'
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$workspace = Split-Path -Parent $repo
$cli = Join-Path $repo 'apps\cli\lib\bin.js'
$checks = @{
  'packages\academic\bundle\lib\index.js' = 'agent/prepare-step'
  'packages\core\agent-loop\lib\index.js' = 'agent/prepare-step'
  'packages\product-insight\workflow\lib\index.js' = 'read_insight_report'
}
foreach ($entry in $checks.GetEnumerator()) {
  $file = Join-Path $repo $entry.Key
  if (!(Test-Path -LiteralPath $file) -or !([IO.File]::ReadAllText($file).Contains($entry.Value))) {
    throw "The #165 build is missing in $repo ($($entry.Key))."
  }
}
foreach ($file in @($cli, (Join-Path $repo 'apps\web\dist\index.html'))) {
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing Web runtime file: $file" }
}
if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $Port) {
  throw "Port $Port is already in use. No service was stopped."
}

$data = [IO.Path]::GetFullPath($DataDirectory).TrimEnd('\')
$source = (Resolve-Path -LiteralPath $SettingsSource).Path.TrimEnd('\')
if ($source -eq $data) { throw 'The trial needs a separate data directory.' }
$sourceProfile = Join-Path $source 'profiles\web'
$profile = Join-Path $data 'profiles\web'
if (!(Test-Path -LiteralPath (Join-Path $sourceProfile 'package.json'))) { throw "Missing Web profile in $sourceProfile" }
[void][IO.Directory]::CreateDirectory($profile)

# Seed only the user's Web configuration and installed Web extensions. Sessions,
# mutable storage, and subsequent settings writes belong to this trial alone.
foreach ($relative in @('profiles\web\package.json','profiles\web\cordis.yml','profiles\web\cordis.patch.yml',
                         '.env','.credentials.yaml')) {
  $from = Join-Path $source $relative
  $to = Join-Path $data $relative
  if ((Test-Path -LiteralPath $from -PathType Leaf) -and !(Test-Path -LiteralPath $to)) {
    [IO.File]::Copy($from, $to, $false)
  }
}
$plugins = Join-Path $sourceProfile 'node_modules'
$installed = Join-Path $profile 'node_modules'
if ((Test-Path -LiteralPath $plugins -PathType Container) -and !(Test-Path -LiteralPath $installed)) {
  $staging = Join-Path $profile ('plugins-' + [guid]::NewGuid().ToString('N'))
  & node -e "require('node:fs').cpSync(process.argv[1],process.argv[2],{recursive:true})" $plugins $staging
  if ($LASTEXITCODE -ne 0) { throw 'Copying the installed Web extensions failed.' }
  [IO.Directory]::Move($staging, $installed)
}

$presetPath = Join-Path $repo 'packages\product-insight\bundle\presets\product.patch.yml'
$preset = [IO.File]::ReadAllText($presetPath)
$marker = '                  writingReferenceFile: m6-report.html'
if (!$preset.Contains($marker)) { throw "Missing investigation settings in $presetPath" }
$overlay = Join-Path $data 'trial-source-review.patch.yml'
[IO.File]::WriteAllText($overlay, $preset.Replace($marker, $marker + [Environment]::NewLine +
  '                  topicReviewEnabled: true'), [Text.UTF8Encoding]::new($false))

$priorHome = $env:DSH_HOME
$priorPath = $env:PATH
$priorTelemetry = $env:DSH_TELEMETRY_DISABLED
$priorShellTelemetry = $env:POWERSHELL_TELEMETRY_OPTOUT
Push-Location $workspace
try {
  $env:DSH_HOME = $data
  $env:DSH_TELEMETRY_DISABLED = '1'
  # Web searches can start PowerShell 7. It reads this switch at process start.
  $env:POWERSHELL_TELEMETRY_OPTOUT = '1'
  if (!(Get-Command pwsh.exe -ErrorAction SilentlyContinue)) {
    foreach ($exe in @((Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'),
                        (Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe'))) {
      if (Test-Path -LiteralPath $exe -PathType Leaf) { $env:PATH += ';' + (Split-Path -Parent $exe); break }
    }
  }
  Write-Host "PR #165 trial: $repo"
  Write-Host "Trial data:    $data"
  $cliArgs = @($cli, '--profile', 'web', '--patch', $overlay, '--host', '127.0.0.1', '--port', [string]$Port)
  if ($NoOpen) { $cliArgs += '--no-open' }
  & node @cliArgs
  if ($LASTEXITCODE -ne 0) { throw "Trial service exited with code $LASTEXITCODE." }
} finally {
  Pop-Location
  $env:DSH_HOME = $priorHome
  $env:DSH_TELEMETRY_DISABLED = $priorTelemetry
  $env:POWERSHELL_TELEMETRY_OPTOUT = $priorShellTelemetry
  $env:PATH = $priorPath
}
