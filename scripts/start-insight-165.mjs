/** Start the local PR #165 Web trial with its own profile and sessions. */
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { delimiter, dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const repo = dirname(import.meta.dirname)
const workspace = dirname(repo)
const { values } = parseArgs({ options: {
  port: { type: 'string', default: '54513' },
  'no-open': { type: 'boolean' },
  'data-directory': { type: 'string' },
  'settings-source': { type: 'string' },
} })
const port = Number(values.port)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid trial port')
const data = resolve(values['data-directory'] ?? join(process.env.LOCALAPPDATA, 'InsightAgent', 'pr165-trial'))
const source = realpathSync(values['settings-source'] ?? join(workspace, 'insight-agent-dev', '.dsh-runtime'))
if (!relative(source, existsSync(data) ? realpathSync(data) : data)) throw new Error('Use a separate trial data directory')
const cli = join(repo, 'apps/cli/lib/bin.js')
const builds = [
  ['packages/academic/bundle/lib/index.js', 'agent/prepare-step'],
  ['packages/core/agent-loop/lib/index.js', 'agent/prepare-step'],
  ['packages/product-insight/workflow/lib/index.js', 'read_insight_report'],
]
for (const [file, text] of builds) {
  if (!readFileSync(join(repo, file), 'utf8').includes(text)) throw new Error('Missing #165 build in ' + file)
}
for (const file of [cli, join(repo, 'apps/web/dist/index.html'), join(source, 'profiles/web/package.json')]) {
  if (!existsSync(file)) throw new Error('Missing file: ' + file)
}
const probe = createServer()
await new Promise((accept, reject) => {
  probe.once('error', reject)
  probe.listen(port, '127.0.0.1', () => probe.close(accept))
})

const profile = join(data, 'profiles/web')
mkdirSync(profile, { recursive: true })
for (const name of ['profiles/web/package.json', 'profiles/web/cordis.yml', 'profiles/web/cordis.patch.yml', '.env', '.credentials.yaml']) {
  const from = join(source, name)
  const to = join(data, name)
  if (existsSync(from) && !existsSync(to)) copyFileSync(from, to, constants.COPYFILE_EXCL)
}
const plugins = join(source, 'profiles/web/node_modules')
const installed = join(profile, 'node_modules')
if (existsSync(plugins) && !existsSync(installed)) {
  const staging = mkdtempSync(join(profile, 'plugins-'))
  cpSync(plugins, staging, { recursive: true })
  renameSync(staging, installed)
}

const preset = readFileSync(join(repo, 'packages/product-insight/bundle/presets/product.patch.yml'), 'utf8')
const marker = '                  writingReferenceFile: m6-report.html'
if (!preset.includes(marker)) throw new Error('Missing source review setting in the trial preset')
const overlay = join(data, 'trial-source-review.patch.yml')
writeFileSync(overlay, preset.replace(marker, marker + '\n                  topicReviewEnabled: true'))

// Search workers inherit the PowerShell 7 location and the telemetry settings.
const env = { ...process.env, DSH_HOME: data, DSH_TELEMETRY_DISABLED: '1', POWERSHELL_TELEMETRY_OPTOUT: '1' }
const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'PATH'
const shellDirs = [join(process.env.ProgramFiles, 'PowerShell/7'),
  join(process.env.USERPROFILE, '.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell')]
env[pathKey] = [env[pathKey], ...shellDirs.filter(dir => existsSync(join(dir, 'pwsh.exe')))].filter(Boolean).join(delimiter)
console.log('PR #165 trial:', repo)
console.log('Trial data:', data)
const args = [cli, '--profile', 'web', '--patch', overlay, '--host', '127.0.0.1', '--port', String(port)]
if (values['no-open']) args.push('--no-open')
const child = spawnSync(process.execPath, args, { env, cwd: workspace, stdio: 'inherit' })
if (child.error) throw child.error
process.exitCode = child.status ?? 1
