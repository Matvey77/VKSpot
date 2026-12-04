import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

const reason = z.enum([
  'paused',
  'natural-end',
  'other-track',
  'window-closed',
  'error',
  'unknown',
  'cancelled',
  'replaced',
  'sign-in',
  'not-found',
  'search-incomplete',
  'navigation-timeout',
  'connected',
  'window-opened',
])
const events = z.enum([
  'start',
  'opening-library',
  'library-ready',
  'searching',
  'selected',
  'playing',
  'observation',
  'stopped',
  'open-vk',
  'check-result',
])
const evidence = z.object({
  actor: z.enum(['user', 'vk', 'vkspot', 'unknown']).optional(),
  reason: reason.optional(),
  phase: z
    .enum([
      'loading-list',
      'searching',
      'scanning',
      'selected',
      'confirming',
      'playing',
      'complete-list',
      'unconfirmed-list',
      'blocked',
    ])
    .optional(),
  match: z.enum(['id', 'metadata-position', 'metadata']).optional(),
  status: z
    .enum(['playing', 'paused', 'other-track', 'ended', 'advertising', 'idle', 'unknown'])
    .optional(),
  network: z.enum(['online', 'offline', 'unknown']).optional(),
  visibleRows: z.number().int().nonnegative().optional(),
  seenPositions: z.number().int().nonnegative().optional(),
  total: z.number().int().nonnegative().optional(),
  elapsed: z.number().nonnegative().nullable().optional(),
  listBusy: z.boolean().optional(),
  titleMatch: z.boolean().optional(),
  artistMatch: z.boolean().optional(),
  rowActive: z.boolean().optional(),
  clockAdvanced: z.boolean().optional(),
})
const entry = z.object({
  at: z.iso.datetime(),
  afterMs: z.number().int().nonnegative(),
  event: events,
  evidence: evidence.optional(),
})
const attempt = z.object({
  id: z.uuid(),
  previousPlay: z.uuid().optional(),
  kind: z.enum(['play', 'check', 'open']),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/),
  events: z.array(entry).max(64),
})
const report = z.object({ schema: z.literal(1), attempts: z.array(attempt).max(40) })
export type VKEvidence = z.infer<typeof evidence>
export type VKDiagnosticReason = z.infer<typeof reason>

export class VKDiagnostics {
  readonly folder: string
  private readonly file: string
  private readonly attempts: z.infer<typeof attempt>[]

  constructor(
    profile: string,
    private readonly version: string,
  ) {
    this.folder = join(profile, 'diagnostics', 'vk')
    this.file = join(this.folder, 'latest-report.json')
    this.attempts = []
    try {
      const saved = report.safeParse(JSON.parse(readFileSync(this.file, 'utf8')))
      if (saved.success) this.attempts = saved.data.attempts
    } catch {
      // A fresh profile or damaged report does not affect playback.
    }
    for (const previous of this.attempts) {
      const end = previous.kind === 'play' ? 'stopped' : 'check-result'
      if (previous.kind !== 'open' && previous.events.at(-1)?.event !== end) {
        this.record(previous.id, end, { actor: 'unknown', reason: 'unknown' })
      }
    }
  }

  begin(kind: 'play' | 'check' | 'open'): string {
    const previousPlay = [...this.attempts].reverse().find((item) => item.kind === 'play')?.id
    const id = randomUUID()
    this.attempts.push({ id, previousPlay, kind, version: this.version, events: [] })
    const sameKind = this.attempts.filter((item) => (item.kind === 'open') === (kind === 'open'))
    if (sameKind.length > 20) {
      this.attempts.splice(this.attempts.indexOf(sameKind[0]), 1)
      for (const item of this.attempts) {
        if (item.previousPlay === sameKind[0].id) delete item.previousPlay
      }
    }
    this.record(id, kind === 'open' ? 'open-vk' : 'start')
    return id
  }

  record(id: string, event: z.infer<typeof events>, detail?: VKEvidence): void {
    const current = this.attempts.find((item) => item.id === id)
    if (!current) return
    const safeEvent = events.safeParse(event)
    const safe = evidence.safeParse(detail ?? {})
    if (!safeEvent.success || !safe.success) return
    const last = current.events.at(-1)
    if (last?.event === 'stopped' || last?.event === 'check-result') return
    const at = new Date().toISOString()
    if (last?.event === event) {
      const { elapsed: lastElapsed, ...previous } = last.evidence ?? {}
      const { elapsed, ...latest } = safe.data
      if (
        JSON.stringify(previous) === JSON.stringify(latest) &&
        (elapsed === lastElapsed ||
          (elapsed != null && lastElapsed != null && Math.abs(elapsed - lastElapsed) < 10))
      )
        return
    }
    if (current.events.length >= 64) {
      const observation = current.events.findIndex((item) => item.event === 'observation')
      current.events.splice(Math.max(1, observation), 1)
    }
    current.events.push({
      at,
      event,
      evidence: safe.data,
      afterMs: Math.max(0, Date.parse(at) - Date.parse(current.events[0]?.at ?? at)),
    })
    this.save()
  }

  private save(): void {
    try {
      mkdirSync(this.folder, { recursive: true })
      const temporary = this.file + '.tmp'
      writeFileSync(
        temporary,
        JSON.stringify({ schema: 1, attempts: this.attempts }, null, 2) + '\n',
        { mode: 0o600 },
      )
      renameSync(temporary, this.file)
    } catch {
      // Diagnostics are best effort when the profile cannot be written.
    }
  }
}
