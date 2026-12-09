import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { searchTechnicalDuckDuckGo, searchTechnicalYahoo } from '../src/windows-search.ts'

it.skipIf(process.platform !== 'win32')('reports an unavailable PowerShell 7 before querying either engine with Windows PowerShell 5.1', async () => {
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  vi.stubEnv('PATH', system)
  vi.stubEnv('ProgramFiles', system)
  try {
    for (const search of [searchTechnicalDuckDuckGo, searchTechnicalYahoo]) {
      await expect(search('RISC-V formal verification', 4)).rejects.toMatchObject({ code: 'PWSH_UNAVAILABLE' })
    }
  } finally {
    vi.unstubAllEnvs()
  }
})
