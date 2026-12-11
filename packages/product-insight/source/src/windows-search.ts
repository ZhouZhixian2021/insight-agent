/** Windows HTTP transport for approved public web searches. */
import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import { resolvePwshPath } from '@deepseek-ai/dsh-pwsh-local'
import type { WebSearchResult } from '@deepseek-ai/dsh-web'
import { parseDuckDuckGoLiteResults } from './free-search.ts'
import { parseSearchResults } from './multi-search.ts'

const MAXIMUM_HTML_BYTES = 2_000_000
const SEARCH_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$engine = [Console]::In.ReadLine()
$query = [Console]::In.ReadToEnd()
if ($engine -eq 'yahoo') { $url = 'https://search.yahoo.com/search?p=' + [uri]::EscapeDataString($query) }
elseif ($engine -eq 'duckduckgo') { $url = 'https://lite.duckduckgo.com/lite/?q=' + [uri]::EscapeDataString($query) }
else { throw 'Unsupported search engine' }
$agent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
try {
  $page = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 20 -MaximumRedirection 3 -UserAgent $agent
} catch {
  $cause = $_.Exception
  $failure = 'TRANSPORT'
  while ($null -ne $cause) {
    if ($cause.Response -and $cause.Response.StatusCode) { $failure = 'HTTP_' + [int]$cause.Response.StatusCode; break }
    if ($cause -is [Security.Authentication.AuthenticationException]) { $failure = 'TLS'; break }
    if ($cause -is [Net.WebException]) { $failure = $cause.Status.ToString() }
    if ($cause -is [OperationCanceledException]) { $failure = 'TIMEOUT'; break }
    $cause = $cause.InnerException
  }
  [Console]::Error.WriteLine("TECH_SEARCH $failure")
  exit 1
}
if ($page.StatusCode -ne 200) { [Console]::Error.WriteLine("TECH_SEARCH HTTP_$([int]$page.StatusCode)"); exit 1 }
[Console]::Out.Write($page.Content)
`

function readPublicSearchPage(engine: 'yahoo' | 'duckduckgo', query: string, signal?: AbortSignal): Promise<string> {
  const pwsh = resolvePwshPath()
  if (basename(pwsh).toLowerCase() === 'powershell.exe') {
    return Promise.reject(Object.assign(new Error('Technical web search requires PowerShell 7'), { code: 'PWSH_UNAVAILABLE' }))
  }
  return new Promise((resolve, reject) => {
    const child = spawn(pwsh, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(SEARCH_SCRIPT, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], signal })
    const parts: Buffer[] = []
    let size = 0
    let errorText = ''
    let tooLarge = false
    child.stdout.on('data', (part: Buffer) => {
      size += part.length
      if (size > MAXIMUM_HTML_BYTES) { tooLarge = true; child.kill(); return }
      parts.push(part)
    })
    child.stderr.on('data', (part: Buffer) => { errorText = (errorText + part.toString('utf8')).slice(-500) })
    child.on('error', reject)
    child.on('close', (code) => {
      if (tooLarge) reject(new Error('Technical search page exceeded the response limit'))
      else if (code !== 0) {
        const failure = errorText.match(/TECH_SEARCH ([A-Za-z0-9_]+)/u)?.[1] ?? 'TRANSPORT'
        reject(Object.assign(new Error(`Technical search transport failed: ${failure}`), { code: failure }))
      } else resolve(Buffer.concat(parts).toString('utf8'))
    })
    child.stdin.on('error', (error) => { if ((error as NodeJS.ErrnoException).code !== 'EPIPE') reject(error) })
    child.stdin.end(`${engine}\n${query}`, 'utf8')
  })
}

/**
 * Search the public DuckDuckGo Lite page for an approved technical query on Windows.
 * @param query - Search terms from the approved plan.
 * @param maximum - Maximum number of results to return.
 * @param signal - Optional cancellation signal for the request.
 * @returns Parsed results with DuckDuckGo source attribution.
 */
export async function searchTechnicalDuckDuckGo(query: string, maximum: number,
  signal?: AbortSignal): Promise<WebSearchResult> {
  if (process.platform !== 'win32') throw new Error('Windows search transport is unavailable on this platform')
  signal?.throwIfAborted()
  const html = await readPublicSearchPage('duckduckgo', query, signal)
  const url = new URL('https://lite.duckduckgo.com/lite/')
  url.searchParams.set('q', query)
  const parsed = parseDuckDuckGoLiteResults({ url: url.href, statusCode: 200,
    body: { kind: 'html', content: html }, truncated: false }, maximum)
  return { ...parsed, sources: parsed.sources.map(source => ({ ...source, engine: 'duckduckgo' })),
    content: `DuckDuckGo public lite HTML returned ${parsed.sources.length} technical search results.` }
}

/**
 * Search Yahoo's public results for an approved technical query on Windows.
 * @param query - Search terms from the approved plan.
 * @param maximum - Maximum number of results to return.
 * @param signal - Optional cancellation signal for the request.
 * @returns Parsed results with Yahoo source attribution.
 */
export async function searchTechnicalYahoo(query: string, maximum: number,
  signal?: AbortSignal): Promise<WebSearchResult> {
  if (process.platform !== 'win32') throw new Error('Windows search transport is unavailable on this platform')
  signal?.throwIfAborted()
  const html = await readPublicSearchPage('yahoo', query, signal)
  const url = new URL('https://search.yahoo.com/search')
  url.searchParams.set('p', query)
  const parsed = parseSearchResults('yahoo', { url: url.href, statusCode: 200,
    body: { kind: 'html', content: html }, truncated: false }, maximum)
  return { ...parsed, sources: parsed.sources.map(source => ({ ...source, engine: 'yahoo' })),
    content: `Yahoo public HTML returned ${parsed.sources.length} technical search results.` }
}

/**
 * Search the configured public endpoints in order for one approved product query.
 * @param engines - Alternative engines enabled in the free search provider.
 * @param query - Original approved query.
 * @param maximum - Maximum results from one successful endpoint.
 * @param signal - Shared cancellation and time limit across both endpoints.
 * @returns Observed links and bounded diagnostics from the attempted engines.
 */
export async function searchProductAlternatives(engines: readonly ('duckduckgo' | 'yahoo')[],
  query: string, maximum: number, signal: AbortSignal): Promise<WebSearchResult> {
  const status: string[] = []
  for (const engine of engines) {
    signal.throwIfAborted()
    try {
      const search = engine === 'duckduckgo' ? searchTechnicalDuckDuckGo : searchTechnicalYahoo
      const result = await search(query, maximum, signal)
      if (result.sources.length) return { ...result, content: [...status, `${engine}: ${result.sources.length}`].join('；') }
      status.push(`${engine}: EMPTY`)
    } catch (error) {
      signal.throwIfAborted()
      const code = error instanceof Error && 'code' in error ? String(error.code) : 'TRANSPORT'
      status.push(`${engine}: ${/^[A-Za-z0-9_]{1,60}$/u.test(code) ? code : 'TRANSPORT'}`)
      if (code === 'PWSH_UNAVAILABLE') break
    }
  }
  throw new Error(status.join('；'))
}
