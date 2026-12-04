import { BrowserWindow } from 'electron'
import { humanizeNetworkError } from '../../../shared/ru'
import type { VKAudioStateEvent } from '../../../shared/types'
import {
  createVKAudioHelpers,
  inspectVKPlaybackState,
  isVKSignInPage,
  playVKLibraryTrack,
  readVKLibraryLink,
  resumeVKAudioPage,
  seekVKAudioPage,
  setVKAudioVolume,
  stopVKAudioPage,
  type VKAudioHelpers,
  type VKAudioVolumeResult,
  type VKPlaybackInspection,
} from './audio-page'
import { ensureVKSessionPolicy } from './vk-session-policy'

export type VKAudioTrack = {
  id?: string
  artist: string
  title: string
  duration?: number | null
  position?: number
  volume?: number
}
export type VKAudioResult = { playing: boolean; error?: string }

export function vkLibraryURL(address: string | null | undefined): string | null {
  try {
    const url = new URL(address ?? '')
    if (
      url.protocol !== 'https:' ||
      !['vk.com', 'vk.ru'].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.port
    )
      return null
    if (!/^\/audios-?\d+\/?$/.test(url.pathname)) return null
    const cleanPath = url.pathname.replace(/\/+$/, '')
    return `${url.origin}${cleanPath}?section=all`
  } catch {
    return null
  }
}

export function isExactVKLibraryURL(address: string | null | undefined): boolean {
  const canonical = vkLibraryURL(address)
  if (!canonical) return false
  try {
    const url = new URL(address ?? '')
    if (url.pathname.endsWith('/') && url.pathname.length > 1) return false
    return (
      url.searchParams.get('section') === 'all' &&
      !url.searchParams.has('q') &&
      !url.searchParams.has('block')
    )
  } catch {
    return false
  }
}

export class VKAudioPlayer {
  private view: BrowserWindow | null = null
  private playing = false
  private currentKey: string | null = null
  private resolvedLibraryURL: string | null = null
  private revision = 0
  private pending: Promise<VKAudioResult> = Promise.resolve({ playing: false })
  private lastTrack: VKAudioTrack | undefined
  private startingRevision: number | undefined
  private cancellation: AbortController | undefined
  private monitorTimer: ReturnType<typeof setInterval> | undefined
  private volume = 80
  private readonly viewAbort = new WeakMap<BrowserWindow, AbortController>()
  private readonly world = 1003

  constructor(
    private host: () => BrowserWindow,
    private personalLibrary: () => string | null = () => null,
    private progress: (message: string) => void = () => {},
    private onState: (state: VKAudioStateEvent) => void = () => {},
  ) {}

  private serializeWithHelpers<A>(
    fn: (arg: A, helpers: VKAudioHelpers) => unknown,
    arg: A,
  ): string {
    return `(${fn.toString()})(${JSON.stringify(arg)}, (${createVKAudioHelpers.toString()})(${setVKAudioVolume.toString()}))`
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
    this.monitorTimer = setInterval(async () => {
      if (
        polling ||
        !this.playing ||
        this.revision !== revision ||
        this.view !== view ||
        view.webContents.isDestroyed()
      ) {
        return
      }
      polling = true
      try {
        const state = await this.execute<VKPlaybackInspection | undefined>(
          view,
          this.serializeWithHelpers(inspectVKPlaybackState, {
            artist: track.artist,
            title: track.title,
            duration: track.duration,
          }),
          { timeoutMs: 2500 },
        )
        if (!state || !this.playing || this.revision !== revision || this.view !== view) return
        if (state.status === 'other-track') {
          this.stopMonitor()
          this.playing = false
          if (!view.webContents.isDestroyed()) view.webContents.setAudioMuted(true)
          await this.stopPage(view)
          this.onState({ status: 'ended', trackKey: key })
          return
        }
        if (state.status === 'playing') {
          nonPlayingStreak = 0
          this.onState({
            status: 'playing',
            trackKey: key,
            elapsed: state.elapsed,
            duration: state.duration ?? track.duration ?? null,
          })
          return
        }
        if (state.status === 'advertising') {
          nonPlayingStreak = 0
          this.onState({ status: 'playing', trackKey: key, advertising: true })
          return
        }
        if (state.status === 'paused' || state.status === 'idle') {
          nonPlayingStreak += 1
          const stillAudible =
            typeof view.webContents.isCurrentlyAudible === 'function' &&
            view.webContents.isCurrentlyAudible()
          if (nonPlayingStreak >= 2 && !stillAudible) {
            this.stopMonitor()
            this.playing = false
            this.onState({
              status: 'paused',
              trackKey: key,
              elapsed: state.elapsed,
              duration: state.duration ?? track.duration ?? null,
            })
          }
        }
      } catch {
        /* Navigation or world teardown ends monitoring naturally. */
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
      const wasActive = this.playing || this.startingRevision !== undefined
      this.stopMonitor()
      ++this.revision
      this.cancellation?.abort()
      this.playing = false
      this.currentKey = null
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
    view.once('closed', teardown)
    view.webContents.on('destroyed', teardown)
    view.webContents.on('render-process-gone', () => {
      this.resolvedLibraryURL = null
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
    start: () => Promise<T>,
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
    let promise: Promise<T>
    try {
      promise = start()
    } catch (error) {
      return Promise.reject(error)
    }
    return new Promise<T>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = () => {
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

  private async execute<T>(
    view: BrowserWindow,
    code: string,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    return this.raceWithLifecycle(
      view,
      () => view.webContents.executeJavaScriptInIsolatedWorld(this.world, [{ code }]) as Promise<T>,
      options,
    )
  }

  private async load(view: BrowserWindow, address: string, signal?: AbortSignal): Promise<void> {
    return this.raceWithLifecycle(view, () => view.webContents.loadURL(address), {
      signal,
      timeoutMs: 20000,
      timeoutError: 'Страница VK не загрузилась за 20 секунд. Проверь сеть или подключение VK.',
      onAbort: () => {
        if (!view.webContents.isDestroyed()) view.webContents.stop()
      },
    })
  }

  private async stopPage(
    targetView: BrowserWindow | null = this.view,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const view = targetView
    if (!view || view.webContents.isDestroyed()) return true
    if (view.webContents.isLoadingMainFrame()) view.webContents.stop()
    try {
      const res = await this.execute<{ stopped?: boolean } | undefined>(
        view,
        `(${stopVKAudioPage.toString()})()`,
        {
          signal,
          timeoutMs: 3000,
        },
      )
      return res?.stopped ?? true
    } catch {
      return false
    }
  }

  private async applyVolume(view: BrowserWindow, signal?: AbortSignal): Promise<void> {
    if (view.webContents.isDestroyed()) return
    try {
      await this.execute<VKAudioVolumeResult | boolean>(
        view,
        `(${setVKAudioVolume.toString()})(${this.volume})`,
        {
          signal,
          timeoutMs: 2000,
        },
      )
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

    const canFastResume =
      this.currentKey === key &&
      !this.playing &&
      Boolean(
        this.view &&
        !this.view.webContents.isDestroyed() &&
        isExactVKLibraryURL(this.view.webContents.getURL()),
      )

    this.stopMonitor()
    const revision = ++this.revision
    this.cancellation?.abort()
    const cancellation = new AbortController()
    this.cancellation = cancellation
    this.startingRevision = revision
    this.playing = false
    if (!canFastResume) {
      this.currentKey = null
      this.lastTrack = undefined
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
      const view = this.ensure()
      let watch: ReturnType<typeof setInterval> | undefined
      try {
        if (canFastResume && !view.webContents.isDestroyed()) {
          this.progress('Продолжаем воспроизведение VK…')
          view.webContents.setAudioMuted(this.volume === 0)
          try {
            const resumed = await this.execute<{ playing?: boolean } | undefined>(
              view,
              this.serializeWithHelpers(resumeVKAudioPage, {
                artist: track.artist,
                title: track.title,
                duration: track.duration,
                volume: this.volume,
              }),
              { signal: cancellation.signal, timeoutMs: 5000 },
            )
            if (cancelled()) return { playing: false }
            if (resumed?.playing) {
              this.playing = true
              this.currentKey = key
              this.lastTrack = track
              view.webContents.setAudioMuted(this.volume === 0)
              await this.applyVolume(view, cancellation.signal)
              this.onState({
                status: 'playing',
                trackKey: key,
                duration: track.duration ?? null,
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
        const personal = vkLibraryURL(this.personalLibrary())
        const currentUrl = view.webContents.getURL()
        const canonicalCurrent = vkLibraryURL(currentUrl)
        if (!isExactVKLibraryURL(currentUrl) || (personal && personal !== canonicalCurrent)) {
          await this.load(
            view,
            personal ?? canonicalCurrent ?? this.resolvedLibraryURL ?? 'https://vk.com/audio',
            cancellation.signal,
          )
        }
        if (cancelled()) return { playing: false }

        // Catalogue home is not the user's list. Follow the same public tab as
        // the export adapter, including vk.com -> vk.ru redirects and hydration.
        for (let attempt = 0; attempt < 40; attempt++) {
          if (cancelled() || view.webContents.isDestroyed()) return { playing: false }
          const probe = await this.execute<
            string | { link: string | null; signIn: boolean } | null
          >(
            view,
            `(() => { const readVKLibraryLink = ${readVKLibraryLink.toString()}; const isVKSignInPage = ${isVKSignInPage.toString()}; return { link: readVKLibraryLink(), signIn: isVKSignInPage() }; })()`,
            { signal: cancellation.signal, timeoutMs: 5000 },
          )
          if (typeof probe === 'object' && probe !== null && probe.signIn === true) {
            this.resolvedLibraryURL = null
            return {
              playing: false,
              error: 'Войди в VK в разделе «Подключения» и открой «Моя музыка».',
            }
          }
          const currentPageUrl = view.webContents.getURL()
          const link =
            vkLibraryURL(typeof probe === 'string' ? probe : (probe?.link ?? null)) ??
            vkLibraryURL(currentPageUrl)
          if (link && !isExactVKLibraryURL(currentPageUrl)) {
            await this.load(view, link, cancellation.signal)
            this.resolvedLibraryURL = link
            break
          }
          if (isExactVKLibraryURL(currentPageUrl)) {
            this.resolvedLibraryURL = vkLibraryURL(currentPageUrl)
            break
          }
          await this.delay(150, cancellation.signal)
        }
        if (cancelled()) return { playing: false }
        if (!isExactVKLibraryURL(view.webContents.getURL()))
          return {
            playing: false,
            error:
              'VK не открыл личную медиатеку. Открой «Подключения → VK» и перейди в «Мою музыку», затем повтори прослушивание.',
          }
        await this.stopPage(view, cancellation.signal)
        if (cancelled()) return { playing: false }
        view.webContents.setAudioMuted(this.volume === 0)
        await this.applyVolume(view, cancellation.signal)
        if (cancelled()) return { playing: false }
        let polling = false
        let lastProgress = ''
        watch = setInterval(async () => {
          if (polling || cancelled() || view.webContents.isDestroyed()) return
          polling = true
          try {
            const message = await this.execute<unknown>(
              view,
              'globalThis.__VKSPOT_AUDIO__?.message ?? null',
              { signal: cancellation.signal, timeoutMs: 2000 },
            )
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
        const trackWithVolume: VKAudioTrack & { skipSearch?: boolean } = {
          ...track,
          volume: this.volume,
        }
        let result = await this.execute<VKAudioResult & { needsCleanReload?: boolean }>(
          view,
          this.serializeWithHelpers(playVKLibraryTrack, trackWithVolume),
          { signal: cancellation.signal, timeoutMs: 150000 },
        )
        if (!cancelled() && !result.playing && result.needsCleanReload) {
          const cleanUrl = this.resolvedLibraryURL ?? personal ?? 'https://vk.com/audio'
          await this.load(view, cleanUrl, cancellation.signal)
          if (!cancelled()) {
            result = await this.execute<VKAudioResult & { needsCleanReload?: boolean }>(
              view,
              this.serializeWithHelpers(playVKLibraryTrack, {
                ...trackWithVolume,
                skipSearch: true,
              }),
              { signal: cancellation.signal, timeoutMs: 150000 },
            )
          }
        }
        if (cancelled()) return { playing: false }
        if (result.playing) {
          this.playing = true
          this.currentKey = key
          this.lastTrack = track
          if (!view.webContents.isDestroyed()) view.webContents.setAudioMuted(this.volume === 0)
          await this.applyVolume(view, cancellation.signal)
          this.onState({
            status: 'playing',
            trackKey: key,
            elapsed: 0,
            duration: track.duration ?? null,
          })
          this.startMonitor(view, track, key, revision)
        } else {
          await this.stopPage(view, cancellation.signal)
          if (!view.webContents.isDestroyed()) view.webContents.setAudioMuted(true)
          this.onState({ status: 'error', error: result.error })
        }
        return result.needsCleanReload
          ? { playing: result.playing, ...(result.error ? { error: result.error } : {}) }
          : result
      } catch (error) {
        if (cancelled()) return { playing: false }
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
    ++this.revision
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
    if (view && !view.webContents.isDestroyed() && this.view === view) {
      await this.delay(150)
      if (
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
    this.onState({ status: 'paused', trackKey: this.currentKey })
    return { playing: false }
  }

  async resume(): Promise<VKAudioResult> {
    return this.lastTrack
      ? this.play({ ...this.lastTrack, volume: this.volume })
      : { playing: false }
  }

  async seek(seconds: number): Promise<{ ok: boolean }> {
    const view = this.view
    if (!view || view.webContents.isDestroyed() || (!this.playing && !this.currentKey)) {
      return { ok: false }
    }
    try {
      const res = await this.execute<{ ok?: boolean } | undefined>(
        view,
        this.serializeWithHelpers(seekVKAudioPage, seconds),
        { timeoutMs: 3000 },
      )
      return { ok: Boolean(res?.ok) }
    } catch {
      return { ok: false }
    }
  }

  stop(): void {
    void this.pause()
    this.currentKey = null
  }

  close(): void {
    this.stopMonitor()
    ++this.revision
    this.cancellation?.abort()
    this.playing = false
    this.currentKey = null
    this.lastTrack = undefined
    this.resolvedLibraryURL = null
    const view = this.view
    this.view = null
    this.destroyView(view)
    this.onState({ status: 'idle' })
  }
}
