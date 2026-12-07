import { BrowserWindow } from 'electron'
import { humanizeNetworkError } from '../../../shared/ru'
import type { VKAudioStateEvent, VKPlayTrackRequest } from '../../../shared/types'
import {
  isExactVKLibraryURL,
  loadVKDocument,
  requestVKPage,
  vkLibraryURL,
  vkPagePreload,
  type VKPageActions,
} from './page-client'
import type { VKDiagnostics, VKDiagnosticReason, VKEvidence } from './diagnostics'
import { ensureVKSessionPolicy } from './vk-session-policy'

export type VKAudioTrack = VKPlayTrackRequest
export type VKAudioResult = { playing: boolean; error?: string }

export { isExactVKLibraryURL, vkLibraryURL } from './page-client'

const SIGN_IN = 'Войди в VK в разделе «Подключения» и открой «Моя музыка».'
const LIBRARY_TIMEOUT = 'Страница VK не загрузилась за 20 секунд. Проверь сеть или подключение VK.'

type PlaybackStatus = (state: 'connected' | 'sign-in' | 'error', libraryURL?: string) => void

export class VKAudioPlayer {
  private view: BrowserWindow | null = null
  private playing = false
  private currentKey: string | null = null
  private resolvedLibraryURL: string | null = null
  private revision = 0
  private pending: Promise<VKAudioResult> = Promise.resolve({ playing: false })
  private lastTrack: VKAudioTrack | undefined
  private lastDuration: number | null = null
  private startingRevision: number | undefined
  private cancellation: AbortController | undefined
  private monitorTimer: ReturnType<typeof setInterval> | undefined
  private volume = 80
  private attemptId?: string
  private readonly viewAbort = new WeakMap<BrowserWindow, AbortController>()

  constructor(
    private host: () => BrowserWindow,
    private personalLibrary: () => string | null = () => null,
    private progress: (message: string) => void = () => {},
    private onState: (state: VKAudioStateEvent) => void = () => {},
    private diagnostics?: VKDiagnostics,
    private reportStatus: PlaybackStatus = () => {},
  ) {}

  private log(event: Parameters<VKDiagnostics['record']>[1], evidence?: VKEvidence): void {
    if (this.attemptId) this.diagnostics?.record(this.attemptId, event, evidence)
  }

  private finish(
    reason: VKDiagnosticReason,
    actor: NonNullable<VKEvidence['actor']>,
    evidence?: VKEvidence,
  ): void {
    this.log('stopped', { ...evidence, actor, reason })
    this.attemptId = undefined
  }

  private stopMonitor(): void {
    if (this.monitorTimer !== undefined) {
      clearInterval(this.monitorTimer)
      this.monitorTimer = undefined
    }
  }

  private startMonitor(
    view: BrowserWindow,
    track: VKAudioTrack,
    key: string,
    revision: number,
  ): void {
    this.stopMonitor()
    let polling = false
    let nonPlayingStreak = 0
    const current = () =>
      this.playing &&
      this.revision === revision &&
      this.view === view &&
      !view.webContents.isDestroyed()
    const finishPlayback = async (reason: VKDiagnosticReason, state?: VKEvidence) => {
      if (!current()) return
      this.stopMonitor()
      this.playing = false
      this.finish(
        reason,
        reason === 'unknown' ? 'unknown' : reason === 'other-track' ? 'vkspot' : 'vk',
        state,
      )
      if (reason === 'other-track' || reason === 'unknown') {
        view.webContents.setAudioMuted(true)
        await this.stopPage(view)
      }
      if (this.revision !== revision || this.view !== view) return
      if (reason === 'unknown') {
        this.onState({
          status: 'error',
          trackKey: key,
          error: 'Воспроизведение VK прервалось. Причину можно уточнить в отчёте.',
        })
      } else {
        this.onState({
          status: reason === 'paused' ? 'paused' : 'ended',
          trackKey: key,
          elapsed: state?.elapsed,
          duration: track.duration ?? null,
        })
      }
    }
    this.monitorTimer = setInterval(async () => {
      if (polling || !current()) return
      polling = true
      try {
        const state = await this.execute(view, 'inspect', [track], { timeoutMs: 2500 })
        if (!state || !current()) return
        this.log('observation', state)
        if (state.status === 'other-track' || state.status === 'ended') {
          await finishPlayback(state.status === 'ended' ? 'natural-end' : 'other-track', state)
        } else if (state.status === 'playing' || state.status === 'advertising') {
          nonPlayingStreak = 0
          const duration = state.duration ?? this.lastDuration ?? track.duration ?? null
          if (duration != null) this.lastDuration = duration
          this.onState({
            status: 'playing',
            trackKey: key,
            elapsed: state.elapsed,
            duration,
            advertising: state.status === 'advertising',
          })
        } else {
          const audible = view.webContents.isCurrentlyAudible?.()
          nonPlayingStreak = audible ? 0 : nonPlayingStreak + 1
          if (nonPlayingStreak >= 3)
            await finishPlayback(state.status === 'paused' ? 'paused' : 'unknown', state)
        }
      } catch {
        if (current() && !view.webContents.isCurrentlyAudible?.() && ++nonPlayingStreak >= 3) {
          await finishPlayback('unknown', { status: 'unknown' })
        }
      } finally {
        polling = false
      }
    }, 1000)
  }

  private ensure(): BrowserWindow {
    if (this.view && !this.view.webContents.isDestroyed()) return this.view
    const main = this.host()
    const view = new BrowserWindow({
      title: 'VKSpot — аудио VK',
      show: false,
      useContentSize: true,
      width: 1280,
      height: 800,
      skipTaskbar: true,
      focusable: false,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        partition: 'persist:vkspot-vk',
        preload: vkPagePreload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    })
    this.view = view
    view.webContents.setUserAgent(
      view.webContents.getUserAgent().replace(/\s(?:Electron|VKSpot|vkspot)\/\S+/g, ''),
    )
    view.webContents.setAudioMuted(this.volume === 0)
    const allowed = (address: string) => {
      try {
        const url = new URL(address)
        return (
          url.href === 'about:blank' ||
          (url.protocol === 'https:' &&
            /(?:^|\.)(?:vk\.com|vk\.ru|userapi\.com|vkuseraudio\.net|mycdn\.me|mail\.ru|vk\.me|v-k\.me|vkuserlive\.com|vkcache\.com|vk-cdn\.net|vkuser\.net)$/i.test(
              url.hostname,
            ))
        )
      } catch {
        return false
      }
    }
    view.webContents.on('will-navigate', (event, address) => {
      if (!allowed(address)) event.preventDefault()
    })
    view.webContents.on('will-redirect', (event, address) => {
      if (!allowed(address)) event.preventDefault()
    })
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    ensureVKSessionPolicy(view.webContents.session)
    const life = new AbortController()
    this.viewAbort.set(view, life)
    const resetViewState = () => {
      if (this.view !== view) return false
      const wasActive = this.playing || this.startingRevision === this.revision
      this.finish('window-closed', 'vk')
      this.stopMonitor()
      ++this.revision
      this.cancellation?.abort()
      this.playing = false
      this.currentKey = null
      this.lastDuration = null
      this.view = null
      return wasActive
    }
    const teardown = () => {
      life.abort()
      main.off('closed', closeWithHost)
      return resetViewState()
    }
    const closeWithHost = () => this.close()
    main.once('closed', closeWithHost)
    const closed = () => {
      if (teardown())
        this.onState({
          status: 'error',
          error: 'Окно плеера VK закрыто. Нажми «Повторить».',
        })
    }
    view.once('closed', closed)
    view.webContents.on('destroyed', closed)
    view.webContents.on('render-process-gone', () => {
      this.resolvedLibraryURL = null
      if (this.view === view) this.finish('error', 'vk', { status: 'unknown' })
      const wasActive = teardown()
      if (!view.isDestroyed()) view.destroy()
      if (wasActive) {
        this.onState({
          status: 'error',
          error: 'Плеер VK перезапустился. Нажми «Слушать оригинал VK» ещё раз.',
        })
      }
    })
    return view
  }

  private destroyView(view: BrowserWindow | null): void {
    if (!view) return
    this.viewAbort.get(view)?.abort()
    if (!view.isDestroyed()) view.destroy()
  }

  private raceWithLifecycle<T>(
    view: BrowserWindow,
    start: (signal: AbortSignal) => Promise<T>,
    options: {
      signal?: AbortSignal
      timeoutMs?: number
      timeoutError?: string
      onAbort?: () => void
    } = {},
  ): Promise<T> {
    const life = this.viewAbort.get(view)?.signal
    if (view.webContents.isDestroyed() || life?.aborted) {
      return Promise.reject(new Error('Окно аудио VK закрыто.'))
    }
    if (options.signal?.aborted) {
      options.onAbort?.()
      return Promise.reject(new Error('Поиск оригинала VK отменён.'))
    }
    const operation = new AbortController()
    let promise: Promise<T>
    try {
      promise = start(operation.signal)
    } catch (error) {
      return Promise.reject(error)
    }
    return new Promise<T>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = () => {
        operation.abort()
        if (timer !== undefined) clearTimeout(timer)
        life?.removeEventListener('abort', onLifeAbort)
        options.signal?.removeEventListener('abort', onSignalAbort)
      }
      const finish = (action: () => void) => {
        if (settled) return
        settled = true
        cleanup()
        action()
      }
      const onLifeAbort = () => finish(() => reject(new Error('Окно аудио VK закрыто.')))
      const onSignalAbort = () =>
        finish(() => {
          options.onAbort?.()
          reject(new Error('Поиск оригинала VK отменён.'))
        })
      life?.addEventListener('abort', onLifeAbort, { once: true })
      options.signal?.addEventListener('abort', onSignalAbort, { once: true })
      if (options.timeoutMs !== undefined) {
        timer = setTimeout(() => {
          finish(() => {
            options.onAbort?.()
            reject(new Error(options.timeoutError ?? 'Операция аудио VK превысила время ожидания.'))
          })
        }, options.timeoutMs)
      }
      promise.then(
        (value) => finish(() => resolve(value)),
        (error) => finish(() => reject(error)),
      )
    })
  }

  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  private execute<K extends keyof VKPageActions>(
    view: BrowserWindow,
    action: K,
    args: Parameters<VKPageActions[K]>,
    options: { signal?: AbortSignal; timeoutMs?: number },
  ) {
    return this.raceWithLifecycle(
      view,
      (signal) => requestVKPage(view.webContents, action, args, signal),
      options,
    )
  }

  private openLibrary(
    view: BrowserWindow,
    address: string | null,
    signal: AbortSignal,
  ): Promise<boolean> {
    const contents = view.webContents
    return this.raceWithLifecycle(
      view,
      async (attempt) => {
        let next = address
        let followed: string | null = null
        while (!attempt.aborted) {
          if (next) {
            await loadVKDocument(contents, next, attempt)
            next = null
          }
          attempt.throwIfAborted()
          const frame = contents.mainFrame
          const current = contents.getURL()
          let probe: ReturnType<VKPageActions['library']>
          try {
            probe = await requestVKPage(contents, 'library', [], attempt)
          } catch (error) {
            attempt.throwIfAborted()
            if (frame !== contents.mainFrame || current !== contents.getURL()) continue
            throw error
          }
          attempt.throwIfAborted()
          if (frame !== contents.mainFrame || current !== contents.getURL()) continue
          if (probe.signIn) {
            this.resolvedLibraryURL = null
            throw new Error('Войди в VK в разделе «Подключения» и открой «Моя музыка».')
          }
          const link = vkLibraryURL(probe.link)
          if (isExactVKLibraryURL(current) && (link || probe.hasLibrary)) {
            this.resolvedLibraryURL = vkLibraryURL(current)
            return !!probe.personalContent
          }
          const target = link ?? vkLibraryURL(current)
          if (target && target !== followed && !isExactVKLibraryURL(current)) {
            followed = target
            next = target
          } else {
            await this.delay(150, attempt)
          }
        }
        return false
      },
      {
        signal,
        timeoutMs: 20000,
        timeoutError: LIBRARY_TIMEOUT,
        onAbort: () => {
          if (!contents.isDestroyed()) contents.stop()
        },
      },
    )
  }

  private async stopPage(
    targetView: BrowserWindow | null = this.view,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const view = targetView
    if (!view || view.webContents.isDestroyed()) return true
    const url = view.webContents.getURL()
    if (!url || url === 'about:blank') return true
    try {
      const res = await this.execute(view, 'stop', [], { signal, timeoutMs: 3000 })
      return res?.stopped ?? true
    } catch {
      return false
    }
  }

  private async applyVolume(view: BrowserWindow, signal?: AbortSignal): Promise<void> {
    if (view.webContents.isDestroyed()) return
    try {
      await this.execute(view, 'volume', [this.volume], { signal, timeoutMs: 2000 })
    } catch {
      /* Page navigation, cancellation, or closing can reject isolated execution. */
    }
  }

  async setVolume(volume: number): Promise<{ volume: number }> {
    const next = Math.max(0, Math.min(100, Math.round(volume)))
    this.volume = next
    const view = this.view
    if (view && !view.webContents.isDestroyed()) {
      if (this.playing) view.webContents.setAudioMuted(next === 0)
      await this.applyVolume(view)
    }
    return { volume: next }
  }

  async play(track: VKAudioTrack): Promise<VKAudioResult> {
    if (typeof track.volume === 'number' && Number.isFinite(track.volume)) {
      this.volume = Math.max(0, Math.min(100, Math.round(track.volume)))
    }
    const key = JSON.stringify([
      track.id,
      track.artist,
      track.title,
      track.duration,
      track.position,
    ])
    if (this.currentKey === key && this.playing) return this.pause()

    const replacingStart = this.startingRevision === this.revision
    const canFastResume =
      !replacingStart &&
      this.currentKey === key &&
      !this.playing &&
      Boolean(
        this.view &&
        !this.view.webContents.isDestroyed() &&
        vkLibraryURL(this.view.webContents.getURL()) !== null,
      )

    this.stopMonitor()
    this.finish('replaced', 'user')
    this.attemptId = this.diagnostics?.begin('play')
    const revision = ++this.revision
    this.cancellation?.abort()
    if (replacingStart) {
      const previousView = this.view
      this.view = null
      this.destroyView(previousView)
    }
    const cancellation = new AbortController()
    this.cancellation = cancellation
    this.startingRevision = revision
    this.playing = false
    if (!canFastResume && this.view && !this.view.webContents.isDestroyed()) {
      this.view.webContents.setAudioMuted(true)
    }
    if (!canFastResume) {
      this.currentKey = null
      this.lastTrack = undefined
      this.lastDuration = null
    }
    const stopped = canFastResume
      ? Promise.resolve(true)
      : this.stopPage(this.view, cancellation.signal)
    const previous = this.pending
    const task = (async (): Promise<VKAudioResult> => {
      await stopped
      await previous.catch(() => undefined)
      const cancelled = () => revision !== this.revision
      if (cancelled()) return { playing: false }
      let view: BrowserWindow | undefined
      let watch: ReturnType<typeof setInterval> | undefined
      try {
        const playbackView = this.ensure()
        view = playbackView
        if (canFastResume && !view.webContents.isDestroyed()) {
          this.progress('Продолжаем воспроизведение VK…')
          view.webContents.setAudioMuted(this.volume === 0)
          try {
            const resumed = await this.execute(
              view,
              'resume',
              [{ ...track, volume: this.volume }],
              {
                signal: cancellation.signal,
                timeoutMs: 5000,
              },
            )
            if (cancelled()) return { playing: false }
            if (resumed?.playing) {
              this.playing = true
              this.currentKey = key
              this.lastTrack = track
              const duration = resumed.duration ?? this.lastDuration ?? track.duration ?? null
              this.lastDuration = duration
              view.webContents.setAudioMuted(this.volume === 0)
              await this.applyVolume(view, cancellation.signal)
              if (cancelled()) return { playing: false }
              this.log('playing', { phase: 'playing' })
              this.onState({
                status: 'playing',
                trackKey: key,
                ...(resumed.elapsed !== undefined ? { elapsed: resumed.elapsed } : {}),
                duration,
              })
              this.startMonitor(view, track, key, revision)
              return { playing: true }
            }
          } catch {
            /* Fall back to full lookup when fast resume is unavailable. */
          }
          if (cancelled()) return { playing: false }
          await this.stopPage(view, cancellation.signal)
          this.currentKey = null
          this.lastTrack = undefined
        }

        this.progress('Открываем личную медиатеку VK…')
        this.log('opening-library')
        const personal = vkLibraryURL(this.personalLibrary())
        const currentUrl = view.webContents.getURL()
        const canonicalCurrent = vkLibraryURL(currentUrl)
        const sameLibrary = Boolean(
          canonicalCurrent && (!personal || personal === canonicalCurrent),
        )
        const exactReuse = sameLibrary && isExactVKLibraryURL(currentUrl)
        let reuseWarmSearch = false
        let hasPersonalContent = false
        if (exactReuse) {
          hasPersonalContent = await this.openLibrary(view, null, cancellation.signal)
        } else if (sameLibrary) {
          try {
            const probe = await this.execute(view, 'library', [], {
              signal: cancellation.signal,
              timeoutMs: 2500,
            })
            if (
              !cancelled() &&
              probe &&
              !probe.signIn &&
              !probe.pageError &&
              probe.hasSearchInput
            ) {
              this.resolvedLibraryURL = canonicalCurrent
              hasPersonalContent = !!probe.personalContent
              reuseWarmSearch = true
            }
          } catch {
            /* Fall back to clean personal-library navigation below. */
          }
        }
        if (!exactReuse && !reuseWarmSearch) {
          hasPersonalContent = await this.openLibrary(
            view,
            personal ?? canonicalCurrent ?? this.resolvedLibraryURL ?? 'https://vk.com/audio',
            cancellation.signal,
          )
        }
        if (cancelled()) return { playing: false }
        this.log('library-ready', { network: 'online' })
        const library = this.resolvedLibraryURL
        if (library && hasPersonalContent) this.reportStatus('connected', library)
        await this.stopPage(view, cancellation.signal)
        if (cancelled()) return { playing: false }
        view.webContents.setAudioMuted(this.volume === 0)
        await this.applyVolume(view, cancellation.signal)
        if (cancelled()) return { playing: false }
        let polling = false
        let lastProgress = ''
        let lastPhase: VKEvidence['phase']
        this.log('searching')
        watch = setInterval(async () => {
          if (polling || cancelled() || playbackView.webContents.isDestroyed()) return
          polling = true
          try {
            const options = { signal: cancellation.signal, timeoutMs: 2000 }
            const [message, evidence] = await Promise.all([
              this.execute(playbackView, 'progress', [], options),
              ...(this.attemptId ? [this.execute(playbackView, 'observation', [], options)] : []),
            ] as const)
            if (!cancelled() && evidence) {
              if (library && !hasPersonalContent && evidence.visibleRows)
                this.reportStatus('connected', library)
              const event =
                evidence.phase === 'selected' || evidence.phase === 'confirming'
                  ? 'selected'
                  : 'observation'
              if (lastPhase !== evidence.phase || event === 'observation') this.log(event, evidence)
              lastPhase = evidence.phase
            }
            if (!cancelled() && typeof message === 'string' && message !== lastProgress) {
              lastProgress = message
              this.progress(message)
            }
          } catch {
            /* Cancellation or navigation can destroy this world. */
          } finally {
            polling = false
          }
        }, 350)
        const trackWithVolume = {
          searchDeadline: Date.now() + 45000,
          ...track,
          volume: this.volume,
        }
        const playOptions = { signal: cancellation.signal, timeoutMs: 150000 }
        let result = await this.execute(view, 'play', [trackWithVolume], playOptions)
        if (!cancelled() && !result.playing && result.needsCleanReload) {
          this.log('observation', result.evidence)
          this.log('opening-library')
          const cleanUrl = this.resolvedLibraryURL ?? personal ?? 'https://vk.com/audio'
          await this.openLibrary(view, cleanUrl, cancellation.signal)
          if (!cancelled()) {
            this.log('library-ready')
            this.log('searching')
            result = await this.execute(
              view,
              'play',
              [{ ...trackWithVolume, skipSearch: true }],
              playOptions,
            )
          }
        }
        if (cancelled()) return { playing: false }
        if (result.playing) {
          if (library) this.reportStatus('connected', library)
          this.playing = true
          this.currentKey = key
          this.lastTrack = track
          const duration = result.duration ?? track.duration ?? null
          this.lastDuration = duration
          if (!view.webContents.isDestroyed()) view.webContents.setAudioMuted(this.volume === 0)
          await this.applyVolume(view, cancellation.signal)
          if (cancelled()) return { playing: false }
          if (result.evidence?.match && lastPhase !== 'selected' && lastPhase !== 'confirming') {
            this.log('selected', { ...result.evidence, phase: 'selected' })
          }
          this.log('playing', result.evidence)
          this.onState({
            status: 'playing',
            trackKey: key,
            elapsed: result.elapsed ?? 0,
            duration,
          })
          this.startMonitor(view, track, key, revision)
        } else {
          if (result.failureReason === 'sign-in') this.reportStatus('sign-in')
          this.finish(result.failureReason ?? 'error', 'vkspot', result.evidence)
          await this.stopPage(view, cancellation.signal)
          if (cancelled()) return { playing: false }
          if (!view.webContents.isDestroyed()) view.webContents.setAudioMuted(true)
          this.onState({ status: 'error', error: result.error })
        }
        return { playing: result.playing, ...(result.error ? { error: result.error } : {}) }
      } catch (error) {
        if (cancelled()) return { playing: false }
        // A timed-out page command may still be running in its document.
        this.view = null
        this.destroyView(view ?? null)
        const detail = error instanceof Error ? error.message : ''
        const reason =
          detail === SIGN_IN
            ? 'sign-in'
            : detail === LIBRARY_TIMEOUT
              ? 'navigation-timeout'
              : 'error'
        const network =
          /ERR_(?:DNS|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|PROXY|CONNECTION|TIMED_OUT)/.test(
            detail,
          )
        if (reason === 'sign-in') this.reportStatus('sign-in')
        else if (network || reason === 'navigation-timeout') this.reportStatus('error')
        this.finish(reason, 'vkspot', { network: network ? 'offline' : 'unknown' })
        const message = humanizeNetworkError(
          error,
          'Не удалось воспроизвести запись из VK. Проверь сеть и повтори попытку.',
        )
        this.onState({ status: 'error', error: message })
        return {
          playing: false,
          error: message,
        }
      } finally {
        clearInterval(watch)
        if (this.startingRevision === revision) this.startingRevision = undefined
      }
    })()
    this.pending = task
    return task
  }

  async pause(): Promise<VKAudioResult> {
    this.stopMonitor()
    const starting = this.startingRevision === this.revision
    this.finish(starting ? 'cancelled' : 'paused', 'user')
    const revision = ++this.revision
    this.cancellation?.abort()
    this.playing = false
    const view = this.view
    if (view && !view.webContents.isDestroyed()) view.webContents.setAudioMuted(true)
    if (starting) {
      this.view = null
      this.currentKey = null
      this.destroyView(view)
      this.onState({ status: 'paused', trackKey: null })
      return { playing: false }
    }
    await this.stopPage(view)
    if (this.revision !== revision) return { playing: false }
    if (view && !view.webContents.isDestroyed() && this.view === view) {
      await this.delay(150)
      if (
        this.revision === revision &&
        this.view === view &&
        !this.playing &&
        !view.webContents.isDestroyed() &&
        typeof view.webContents.isCurrentlyAudible === 'function' &&
        view.webContents.isCurrentlyAudible()
      ) {
        this.view = null
        this.currentKey = null
        this.destroyView(view)
      }
    }
    if (this.revision === revision) this.onState({ status: 'paused', trackKey: this.currentKey })
    return { playing: false }
  }

  async resume(): Promise<VKAudioResult> {
    return this.lastTrack
      ? this.play({ ...this.lastTrack, volume: this.volume })
      : { playing: false }
  }

  async seek(seconds: number): Promise<{ ok: boolean; elapsed?: number | null }> {
    const view = this.view
    if (!view || view.webContents.isDestroyed() || (!this.playing && !this.currentKey)) {
      return { ok: false }
    }
    try {
      const duration = this.lastDuration ?? this.lastTrack?.duration ?? null
      const res = await this.execute(view, 'seek', [seconds, duration], { timeoutMs: 3000 })
      if (res?.ok && this.playing && this.currentKey) {
        this.onState({
          status: 'playing',
          trackKey: this.currentKey,
          elapsed: res.elapsed ?? Math.round(seconds),
          duration,
        })
      }
      return {
        ok: Boolean(res?.ok),
        ...(res?.elapsed !== undefined ? { elapsed: res.elapsed } : {}),
      }
    } catch {
      return { ok: false }
    }
  }

  stop(): void {
    void this.pause()
    this.currentKey = null
  }

  close(): void {
    this.finish('window-closed', 'vkspot')
    this.stopMonitor()
    ++this.revision
    this.cancellation?.abort()
    this.playing = false
    this.currentKey = null
    this.lastTrack = undefined
    this.lastDuration = null
    this.resolvedLibraryURL = null
    const view = this.view
    this.view = null
    this.destroyView(view)
    this.onState({ status: 'idle' })
  }
}
