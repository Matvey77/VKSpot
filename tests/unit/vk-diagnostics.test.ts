import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { VKDiagnostics } from '../../src/main/integrations/vk/diagnostics'

describe('local VK diagnostics', () => {
  it('retains the last 20 attempts across restart, marks interrupted work and strips extra data', () => {
    const profile = mkdtempSync(join(tmpdir(), 'vkspot-diagnostics-'))
    try {
      const journal = new VKDiagnostics(profile, '0.7.0')
      const evicted = journal.begin('play')
      for (let index = 0; index < 19; index++) {
        const id = journal.begin('check')
        journal.record(id, 'check-result', { reason: 'connected', network: 'online' })
      }
      const interrupted = journal.begin('play')
      const privateInput = {
        status: 'playing' as const,
        title: 'Private title',
        url: 'https://vk.ru/audios42',
      }
      journal.record(interrupted, 'observation', privateInput)
      journal.record(interrupted, 'observation', privateInput)
      new VKDiagnostics(profile, '0.7.0')
      const raw = readFileSync(join(journal.folder, 'latest-report.json'), 'utf8')
      expect(raw).not.toContain('Private title')
      expect(raw).not.toContain('https://')
      expect(raw).not.toContain(evicted)
      const { attempts } = JSON.parse(raw)
      expect(attempts).toHaveLength(20)
      expect(attempts.at(-1)).toMatchObject({
        id: interrupted,
        events: [
          { event: 'start' },
          { event: 'observation', evidence: { status: 'playing' } },
          { event: 'stopped', evidence: { actor: 'unknown', reason: 'unknown' } },
        ],
      })
    } finally {
      rmSync(profile, { force: true, recursive: true })
    }
  })

  it('keeps logging failures local when the profile cannot be written', () => {
    const profile = mkdtempSync(join(tmpdir(), 'vkspot-diagnostics-'))
    try {
      writeFileSync(join(profile, 'diagnostics'), 'unwritable directory')
      const journal = new VKDiagnostics(profile, '0.7.0')
      expect(() =>
        journal.record(journal.begin('play'), 'stopped', { reason: 'error' }),
      ).not.toThrow()
    } finally {
      rmSync(profile, { force: true, recursive: true })
    }
  })
})
