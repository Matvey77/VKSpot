import { BrowserWindow, WebContentsView, session } from 'electron'
import { readFileSync } from 'node:fs'
import { classifyVKPage } from './status'
import {
  isExactVKLibraryURL,
  loadVKDocument,
  requestVKPage,
  vkLibraryURL,
  vkPagePreload,
} from './page-client'
import { humanizeNetworkError } from '../../../shared/ru'
import type { VKDiagnostics, VKDiagnosticReason } from './diagnostics'
import { ensureVKSessionPolicy } from './vk-session-policy'
import { vkExportOptionsSchema, vkImportPreview, vkProgressSchema } from '../../../core/vk-import'
import type { ImportPreview, VKStatus } from '../../../shared/model'

function isVKPageURL(address: string): boolean {
  try {
    const url = new URL(address)
    return (
      /^https:\/\/(?:(?:login|id)\.)?vk\.(?:com|ru)$/.test(url.origin) &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

function restrictVKPage(contents: Electron.WebContents): void {
  contents.on('will-navigate', (event) => {
    if (!isVKPageURL(event.url)) event.preventDefault()
  })
  contents.on('will-redirect', (event) => {
    if (event.isMainFrame && !isVKPageURL(event.url)) event.preventDefault()
  })
  ensureVKSessionPolicy(contents.session)
}

interface VKSessionOptions {
  backgroundTest: boolean
  onChange: () => void
  onProgress: (progress: unknown) => void
  resolveResource: (path: string) => string
  diagnostics?: VKDiagnostics
  wasPreviouslyConnected?: () => boolean
  onConnectedChange?: (connected: boolean) => void
}

export class VKSessionManager {
  private personalAudioURL: string | null = null
  private vkWindow: BrowserWindow | null = null
  private vkView: WebContentsView | null = null
  private vkExtracting = false
  private vkExtractionCancelled = false
  private readonly vkWorld = 1001
  private vkStatus: VKStatus = { state: 'unknown' }
  private vkLastChecked: VKStatus = { state: 'unknown' }
  private vkCheckRevision = 0
  private vkNavigationURL: string | null = null
  private manualCheck?: {
    controller: AbortController
    origin: 'startup' | 'manual'
    result: Promise<VKStatus>
  }

  constructor(private readonly options: VKSessionOptions) {}

  public getStatus(): VKStatus {
    return { ...this.vkStatus }
  }

  public libraryURL(): string | null {
    return this.personalAudioURL
  }

  applyNetworkChange(): void {
    this.manualCheck?.controller.abort()
    this.resetVKStatus('Сетевые настройки VK изменены. Проверь подключение.')
  }

  reportPlaybackStatus(state: 'connected' | 'sign-in' | 'error', libraryURL?: string): void {
    this.manualCheck?.controller.abort()
    if (state === 'connected') {
      this.personalAudioURL = vkLibraryURL(libraryURL) ?? this.personalAudioURL
      if (this.vkStatus.state === 'connected') return
      this.finishVKCheck({ state, message: 'Личная медиатека VK открылась.', origin: 'playback' })
    } else if (state === 'sign-in') {
      this.personalAudioURL = null
      const expired = Boolean(this.options.wasPreviouslyConnected?.())
      this.finishVKCheck({
        state,
        ...(expired ? { sessionExpired: true } : {}),
        message: expired
          ? 'Сессия VK истекла. Нажми «Открыть VK», чтобы войти снова.'
          : 'VK просит войти в аккаунт.',
        origin: 'playback',
      })
    } else {
      this.finishVKCheck({
        state,
        message: 'Плеер не смог открыть VK. Проверь подключение.',
        origin: 'playback',
      })
    }
  }

  checkConnection(options?: {
    origin?: 'startup' | 'manual'
    recordDiagnostics?: boolean
  }): Promise<VKStatus> {
    const origin = options?.origin ?? 'manual'
    const recordDiagnostics = options?.recordDiagnostics ?? true
    if (this.manualCheck && !this.manualCheck.controller.signal.aborted) {
      if (origin === 'manual') this.manualCheck.origin = 'manual'
      return this.manualCheck.result
    }
    const controller = new AbortController()
    const entry = {
      controller,
      origin,
      result: null as unknown as Promise<VKStatus>,
    }
    entry.result = this.runConnectionCheck(
      controller.signal,
      () => entry.origin,
      recordDiagnostics,
    ).finally(() => {
      if (this.manualCheck === entry) this.manualCheck = undefined
    })
    this.manualCheck = entry
    return entry.result
  }

  public dispose(): void {
    this.manualCheck?.controller.abort()
  }

  private async runConnectionCheck(
    cancel: AbortSignal,
    getOrigin: () => 'startup' | 'manual',
    recordDiagnostics: boolean,
  ): Promise<VKStatus> {
    const id = recordDiagnostics ? this.options.diagnostics?.begin('check') : undefined
    const revision = ++this.vkCheckRevision
    this.beginVKCheck()
    let checkWindow: BrowserWindow | undefined
    let network: 'online' | 'offline' | 'unknown' = 'unknown'
    let reason: VKDiagnosticReason = 'unknown'
    let result: Pick<VKStatus, 'state' | 'message' | 'sessionExpired'> = {
      state: 'unknown',
      message: 'VK ответил. Личная медиатека ещё не подтвердилась.',
    }
    try {
      checkWindow = new BrowserWindow({
        title: 'VKSpot — проверка подключения VK',
        show: false,
        focusable: false,
        skipTaskbar: true,
        width: 1100,
        height: 800,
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
      const contents = checkWindow.webContents
      restrictVKPage(contents)
      contents.setAudioMuted(true)
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      const signal = AbortSignal.any([cancel, AbortSignal.timeout(20000)])
      await loadVKDocument(contents, 'https://vk.com/audio', signal)
      network = 'online'
      let followed: string | null = null
      while (!signal.aborted) {
        const probe = await requestVKPage(contents, 'library', [], signal)
        if (probe.signIn) {
          this.personalAudioURL = null
          reason = 'sign-in'
          const expired = Boolean(this.options.wasPreviouslyConnected?.())
          result = {
            state: 'sign-in',
            ...(expired ? { sessionExpired: true } : {}),
            message: expired
              ? 'Сессия VK истекла. Нажми «Открыть VK», чтобы войти снова.'
              : 'VK просит войти. Нажми «Открыть VK».',
          }
          break
        }
        if (probe.pageError) {
          reason = 'error'
          result = {
            state: 'error',
            message: 'VK показал ошибку страницы. Открой VK или повтори проверку.',
          }
          break
        }
        const current = contents.getURL()
        if (isExactVKLibraryURL(current) && probe.personalContent) {
          this.personalAudioURL = vkLibraryURL(current)
          reason = 'connected'
          result = { state: 'connected', message: 'Личная медиатека VK открылась.' }
          break
        }
        const target = vkLibraryURL(probe.link) ?? vkLibraryURL(current)
        if (target && followed !== target && !isExactVKLibraryURL(current)) {
          followed = target
          await loadVKDocument(contents, target, signal)
        } else {
          await new Promise<void>((resolve) => setTimeout(resolve, 200))
        }
      }
      signal.throwIfAborted()
    } catch (error) {
      reason = cancel.aborted ? 'cancelled' : 'error'
      if (!cancel.aborted && network !== 'online') {
        network = /ERR_[A-Z_]+/.test(error instanceof Error ? error.message : '')
          ? 'offline'
          : 'unknown'
        result = {
          state: 'error',
          message: humanizeNetworkError(
            error,
            'Страница VK не ответила вовремя. Проверь сеть или прокси.',
          ),
        }
      } else if (!cancel.aborted) {
        result = {
          state: 'unknown',
          message: 'VK ответил. Открой «Мою музыку» и повтори проверку.',
        }
      }
    } finally {
      if (checkWindow && !checkWindow.isDestroyed()) checkWindow.destroy()
      if (id)
        this.options.diagnostics?.record(id, 'check-result', { actor: 'vkspot', reason, network })
    }
    if (!cancel.aborted && revision === this.vkCheckRevision) {
      this.finishVKCheck({ ...result, origin: getOrigin() })
    }
    return this.getStatus()
  }

  private beginVKCheck(): void {
    if (this.vkStatus.state === 'checking') return
    this.vkStatus = {
      state: 'checking',
      message: 'Проверяем видимое содержимое VK…',
      ...(this.vkLastChecked.checkedAt ? { checkedAt: this.vkLastChecked.checkedAt } : {}),
    }
    this.options.onChange()
  }

  private finishVKCheck(
    result: Pick<VKStatus, 'state' | 'message' | 'sessionExpired' | 'origin'>,
  ): void {
    ++this.vkCheckRevision
    if (result.state === 'connected') this.options.onConnectedChange?.(true)
    const completed: VKStatus = {
      state: result.state,
      ...(result.message !== undefined ? { message: result.message } : {}),
      ...(result.sessionExpired ? { sessionExpired: true } : {}),
      ...(result.origin ? { origin: result.origin } : {}),
      checkedAt: new Date().toISOString(),
    }
    this.vkStatus = completed
    this.vkLastChecked = completed
    this.options.onChange()
  }

  private resetVKStatus(message: string): void {
    this.personalAudioURL = null
    ++this.vkCheckRevision
    this.vkStatus = { state: 'unknown', message }
    this.vkLastChecked = { ...this.vkStatus }
    this.options.onChange()
  }

  private async checkVKPage(contents: Electron.WebContents): Promise<void> {
    if (
      this.vkExtracting ||
      contents.isDestroyed() ||
      (contents === this.vkView?.webContents && this.vkNavigationURL !== null)
    ) {
      return
    }
    const revision = ++this.vkCheckRevision
    this.beginVKCheck()
    try {
      const signals = await requestVKPage(contents, 'status', [], AbortSignal.timeout(12000))
      if (
        revision !== this.vkCheckRevision ||
        contents.isDestroyed() ||
        contents !== this.vkView?.webContents
      ) {
        return
      }
      if (
        !signals ||
        typeof signals.personalLibrary !== 'boolean' ||
        typeof signals.signInForm !== 'boolean' ||
        typeof signals.pageError !== 'boolean'
      ) {
        this.finishVKCheck({ state: 'unknown', message: 'Статус не подтверждён по странице VK.' })
        return
      }
      if (signals.signInForm) this.personalAudioURL = null
      if (signals.personalLibrary && !signals.signInForm) {
        const url = new URL(contents.getURL())
        if (
          url.protocol === 'https:' &&
          ['vk.com', 'vk.ru'].includes(url.hostname) &&
          /^\/audios-?\d+\/?$/.test(url.pathname)
        )
          this.personalAudioURL = `${url.origin}${url.pathname}?section=all`
      }
      const classified = classifyVKPage(signals)
      const expired =
        classified.state === 'sign-in' && Boolean(this.options.wasPreviouslyConnected?.())
      this.finishVKCheck({
        ...classified,
        ...(expired
          ? {
              sessionExpired: true,
              message: 'Сессия VK истекла. Войди в аккаунт в окне VK.',
            }
          : {}),
        origin: 'window',
      })
    } catch {
      if (
        revision === this.vkCheckRevision &&
        !contents.isDestroyed() &&
        contents === this.vkView?.webContents
      ) {
        this.finishVKCheck({
          state: 'error',
          message: 'Не удалось проверить страницу VK.',
          origin: 'window',
        })
      }
    }
  }

  private failVKLoad(contents: Electron.WebContents, failedURL?: string): void {
    if (contents.isDestroyed() || contents !== this.vkView?.webContents) return
    if (failedURL && failedURL !== this.vkNavigationURL) return
    this.vkNavigationURL = null
    ++this.vkCheckRevision
    this.finishVKCheck({
      state: 'error',
      message: 'Не удалось загрузить страницу VK.',
      origin: 'window',
    })
  }

  private restoreVKStatusOnClose(): void {
    ++this.vkCheckRevision
    this.vkNavigationURL = null
    if (this.vkStatus.state === 'checking') this.vkStatus = { ...this.vkLastChecked }
    this.options.onChange()
  }

  public openVK(): void {
    this.manualCheck?.controller.abort()
    this.options.diagnostics?.begin('open')
    if (this.vkWindow && !this.vkWindow.isDestroyed()) {
      this.vkWindow.focus()
      if (this.vkView && this.vkNavigationURL === null && this.vkView.webContents.getURL()) {
        void this.checkVKPage(this.vkView.webContents)
      }
      return
    }
    this.vkWindow = new BrowserWindow({
      width: 1100,
      height: 800,
      show: !this.options.backgroundTest,
      ...(this.options.backgroundTest
        ? {
            ...(process.platform === 'win32' ? { opacity: 0 } : {}),
            skipTaskbar: true,
            focusable: false,
          }
        : {}),
      title: 'VKSpot — VK Музыка',
      autoHideMenuBar: true,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
    })
    this.vkView = new WebContentsView({
      webPreferences: {
        partition: 'persist:vkspot-vk',
        preload: vkPagePreload,
        backgroundThrottling: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    const contents = this.vkView.webContents
    contents.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
      if (mainFrame && contents === this.vkView?.webContents && !contents.isDestroyed()) {
        this.vkNavigationURL = inPlace ? null : url
        ++this.vkCheckRevision
        if (!this.vkExtracting) this.beginVKCheck()
      }
    })
    contents.on('dom-ready', () => {
      if (contents !== this.vkView?.webContents || contents.isDestroyed()) return
      this.vkNavigationURL = null
      void this.checkVKPage(contents)
    })
    contents.on('did-navigate-in-page', (_event, _url, mainFrame) => {
      if (mainFrame) void this.checkVKPage(contents)
    })
    contents.on('did-fail-load', (_event, errorCode, _description, url, mainFrame) => {
      if (mainFrame && errorCode !== -3) this.failVKLoad(contents, url)
    })
    this.vkWindow.contentView.addChildView(this.vkView)
    const resize = () => {
      if (this.vkWindow && this.vkView) {
        const [width, height] = this.vkWindow.getContentSize()
        this.vkView.setBounds({ x: 0, y: 0, width, height })
      }
    }
    resize()
    if (this.options.backgroundTest) {
      this.vkWindow.setIgnoreMouseEvents(true)
      this.vkWindow.showInactive()
    }
    this.vkWindow.on('resize', resize)
    restrictVKPage(contents)
    this.vkView.webContents.setWindowOpenHandler(({ url }) => {
      if (isVKPageURL(url)) void this.vkView?.webContents.loadURL(url).catch(() => {})
      return { action: 'deny' }
    })
    const ownedWindow = this.vkWindow
    const ownedView = this.vkView
    this.vkWindow.on('closed', () => {
      if (this.vkWindow !== ownedWindow) return
      this.restoreVKStatusOnClose()
      ownedView?.webContents.close()
      this.vkWindow = null
      this.vkView = null
    })
    void contents
      .loadURL('https://vk.com/audio')
      .catch(() => this.failVKLoad(contents, 'https://vk.com/audio'))
  }

  public async extractVK(options: unknown): Promise<ImportPreview> {
    if (this.vkExtracting) throw new Error('Сбор VK уже выполняется.')
    const parsedOptions = vkExportOptionsSchema.parse(options ?? {})
    const { expectedCount, rangeFrom, rangeTo, limit } = parsedOptions
    const targetExpected = rangeTo && rangeFrom ? rangeTo - rangeFrom + 1 : (limit ?? expectedCount)
    if (!this.vkView || this.vkView.webContents.isDestroyed()) {
      this.openVK()
      throw new Error(
        'Сначала открой VK. Авторизуйся и перейди в раздел «Моя музыка», затем запусти выгрузку.',
      )
    }
    const parsed = new URL(this.vkView.webContents.getURL())
    if (
      !['vk.com', 'vk.ru'].includes(parsed.hostname) ||
      !/^\/(audio|music)/.test(parsed.pathname)
    ) {
      if (this.vkWindow && !this.vkWindow.isDestroyed()) this.vkWindow.focus()
      throw new Error('В окне VK перейди в раздел «Моя музыка» перед запуском выгрузки.')
    }
    const contents = this.vkView.webContents
    this.vkExtracting = true
    this.vkExtractionCancelled = false
    let active = true
    let polling = false
    let lastCollected = 0
    let lastProgressAt = Date.now()
    let allowExpectedNavigation = false
    let releaseWatch = () => {}
    const poll = setInterval(async () => {
      if (polling || contents.isDestroyed()) return
      polling = true
      try {
        const value = await contents.executeJavaScriptInIsolatedWorld(this.vkWorld, [
          {
            code: 'globalThis.__VKSPOT_EXPORT__ ? ({collected: globalThis.__VKSPOT_EXPORT__.collected, expected: globalThis.__VKSPOT_EXPORT__.expected, message: globalThis.__VKSPOT_EXPORT__.message}) : null',
          },
        ])
        const progress = vkProgressSchema.safeParse(value)
        if (progress.success && progress.data.collected > lastCollected) {
          lastCollected = progress.data.collected
          lastProgressAt = Date.now()
        }
        if (active && progress.success) {
          this.options.onProgress({
            ...progress.data,
            expected: targetExpected ?? progress.data.expected,
          })
        }
      } catch {
        /* The page may close or navigate while a snapshot is pending. */
      } finally {
        polling = false
      }
    }, 800)

    try {
      const interrupted = new Promise<never>((_resolve, reject) => {
        const destroyed = () => reject(new Error('Окно VK закрыто. Список не сохранён.'))
        const navigating = (
          _event: Electron.Event,
          _url: string,
          inPlace: boolean,
          mainFrame: boolean,
        ) => {
          if (mainFrame && !inPlace && !allowExpectedNavigation) {
            reject(
              new Error(
                'Чтение VK прервано сменой страницы. Открой раздел «Моя музыка» и повтори сбор.',
              ),
            )
          }
        }
        const deadline = setInterval(() => {
          if (Date.now() - lastProgressAt < 3 * 60 * 1000) return
          if (!contents.isDestroyed()) {
            void contents
              .executeJavaScriptInIsolatedWorld(this.vkWorld, [
                {
                  code: 'if (globalThis.__VKSPOT_EXPORT__) globalThis.__VKSPOT_EXPORT__.cancelled = true; undefined',
                },
              ])
              .catch(() => {})
          }
          reject(new Error('VK не сообщает о новых записях уже 3 минуты. Повтори выгрузку.'))
        }, 5000)
        contents.once('destroyed', destroyed)
        contents.on('did-start-navigation', navigating)
        releaseWatch = () => {
          clearInterval(deadline)
          contents.removeListener('destroyed', destroyed)
          contents.removeListener('did-start-navigation', navigating)
        }
      })

      const myMusicProbe = contents.executeJavaScriptInIsolatedWorld(this.vkWorld, [
        {
          code: `(() => {
            const tab =
              document.querySelector('[data-testid="AudioCatalog_Tabs_Tab_all"]') ||
              [...document.querySelectorAll('a[href*="/audios"]')].find((link) =>
                /^(?:моя музыка|мои аудиозаписи|my music|my audio)$/i.test((link.textContent || '').trim()),
              ) ||
              [...document.querySelectorAll('a[role="tab"][href*="/audios"]')].find(
                (link) => /[?&]section=all(?:&|$)/.test(link.href) && !/[?&]block=/.test(link.href),
              )
            return tab && tab.getAttribute('aria-selected') !== 'true' ? tab.href : null
          })()`,
        },
      ])
      myMusicProbe.catch(() => {})
      const myMusicURL: unknown = await Promise.race([myMusicProbe, interrupted])
      if (typeof myMusicURL === 'string') {
        const target = new URL(myMusicURL)
        if (
          target.protocol !== 'https:' ||
          !['vk.com', 'vk.ru'].includes(target.hostname) ||
          !/^\/(audio|music)/.test(target.pathname)
        ) {
          throw new Error(
            'VK вернул неподдерживаемую ссылку «Моя музыка». Открой этот раздел вручную.',
          )
        }
        this.options.onProgress({
          collected: 0,
          expected: expectedCount,
          message: 'Открываем «Моя музыка»…',
        })
        allowExpectedNavigation = true
        let loadTimer: ReturnType<typeof setTimeout> | undefined
        try {
          const loadPromise = contents.loadURL(target.href)
          loadPromise.catch(() => {})
          await Promise.race([
            loadPromise,
            new Promise<never>((_resolve, reject) => {
              loadTimer = setTimeout(() => {
                if (!contents.isDestroyed()) contents.stop()
                reject(new Error('Страница «Моя музыка» VK не загрузилась за 30 секунд.'))
              }, 30000)
            }),
            interrupted,
          ])
        } finally {
          clearTimeout(loadTimer)
          allowExpectedNavigation = false
          lastProgressAt = Date.now()
        }
      }

      if (this.vkExtractionCancelled) {
        throw new Error('Сбор остановлен пользователем.')
      }

      const configCode = `globalThis.__VKSPOT_EXPORT_CONFIG__ = ${JSON.stringify({
        expectedCount,
        rangeFrom,
        rangeTo,
        limit,
      })};`
      const exportScript = readFileSync(this.options.resolveResource('vk-export.js'), 'utf8')
      const execPromise = contents.executeJavaScriptInIsolatedWorld(
        this.vkWorld,
        [{ code: `${configCode}\n${exportScript}` }],
        true,
      )
      execPromise.catch(() => {})
      const data: unknown = await Promise.race([execPromise, interrupted])
      if (!data || typeof data !== 'object') {
        throw new Error(
          'Скрипт VK не вернул данные. Убедись, что окно VK открыто на странице «Моя музыка» и список записей загружен.',
        )
      }
      const payload = data as { ok?: boolean; error?: string; result?: unknown }
      if (payload.ok === false) {
        throw new Error(payload.error || 'Ошибка при выгрузке из VK.')
      }
      const exportResult = payload.result ?? data
      const preview = vkImportPreview(exportResult, parsedOptions)
      this.finishVKCheck({
        state: 'connected',
        message: 'Успешно прочитана медиатека VK.',
        origin: 'window',
      })
      return preview
    } catch (error) {
      if (contents.isDestroyed()) {
        throw new Error('Окно VK закрыто. Список не сохранён. Открой VK и повтори сбор.', {
          cause: error,
        })
      }
      if (
        error instanceof Error &&
        /context was destroyed|frame was disposed|object has been destroyed/i.test(error.message)
      ) {
        throw new Error(
          'Чтение VK прервано сменой страницы. Открой раздел «Моя музыка» и повтори сбор.',
          { cause: error },
        )
      }
      throw error
    } finally {
      releaseWatch()
      active = false
      clearInterval(poll)
      this.vkExtracting = false
      this.vkExtractionCancelled = false
      this.options.onProgress(null)
    }
  }

  public async cancelVKExtraction(): Promise<void> {
    if (!this.vkExtracting) return
    this.vkExtractionCancelled = true
    if (!this.vkView || this.vkView.webContents.isDestroyed()) return
    await this.vkView.webContents
      .executeJavaScriptInIsolatedWorld(this.vkWorld, [
        {
          code: 'if (globalThis.__VKSPOT_EXPORT__) globalThis.__VKSPOT_EXPORT__.cancelled = true; undefined',
        },
      ])
      .catch(() => {})
  }

  public async clearVK(): Promise<void> {
    if (this.vkExtracting) {
      throw new Error('Останови сбор списка VK перед выходом из аккаунта.')
    }
    this.manualCheck?.controller.abort()
    this.options.onConnectedChange?.(false)
    const vkSession =
      this.vkView && !this.vkView.webContents.isDestroyed()
        ? this.vkView.webContents.session
        : session.fromPartition('persist:vkspot-vk')
    ensureVKSessionPolicy(vkSession)
    this.resetVKStatus('Сессия VK очищается; статус не подтверждён.')
    await vkSession.clearStorageData()
    this.resetVKStatus('Сессия VK очищена; статус ещё не проверен.')
    if (this.vkView && !this.vkView.webContents.isDestroyed()) {
      await this.vkView.webContents.loadURL('https://vk.com/audio')
    }
  }
}
