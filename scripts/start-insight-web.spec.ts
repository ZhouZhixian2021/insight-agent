import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { loginOrigin } from '../packages/credentials/deepseek-account-platform/src/protocol.ts'

it.runIf(process.platform === 'win32')('opens the Windows insight UI on an account origin isolated from old IP cookies', () => {
  const script = fileURLToPath(new URL('./start-insight-web.ps1', import.meta.url))
  const probe = `
    $ErrorActionPreference = 'Stop'
    function pnpm {
      $public = $args[[array]::IndexOf($args, '--public-url') + 1]
      $jar = New-Object System.Net.CookieContainer
      $old = [uri]'http://127.0.0.1:49001'
      1..8 | ForEach-Object { $jar.Add($old, [System.Net.Cookie]::new("old$_", ('a' * 3000))) }
      [pscustomobject]@{
        arguments = $args
        oldCookieBytes = $jar.GetCookieHeader($old).Length
        sentCookies = $jar.GetCookieHeader([uri]$public)
      } | ConvertTo-Json -Compress
    }
    & $env:DSH_LAUNCHER_TEST_SCRIPT
  `
  const result = JSON.parse(execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', probe],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, DSH_LAUNCHER_TEST_SCRIPT: script } })) as {
    arguments: string[]
    oldCookieBytes: number
    sentCookies: string
  }
  expect(result.arguments).toEqual(['dsh', 'web', '--host', '127.0.0.1', '--port', '3080', '--public-url', 'http://localhost:3080'])
  const origin = new URL(result.arguments[result.arguments.indexOf('--public-url') + 1]!).origin
  expect(loginOrigin(origin)).toBe(origin)
  expect(result.oldCookieBytes).toBeGreaterThan(16_384)
  expect(result.sentCookies).toBe('')
})
