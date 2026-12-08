import { humanizeNetworkError } from '../../../shared/ru'
import type {
  ConnectionCheckOrigin,
  SpotifyApiCheckState,
  SpotifyConnectionStatus,
  SpotifyWebStatus,
} from '../../../shared/types'
import { SpotifyError } from './api'

const WEB_CHECK_URL = 'https://open.spotify.com'
const WEB_CHECK_TIMEOUT_MS = 10_000
const UNAVAILABLE_PATH_RE = /\/(?:unavailable|not-available)(?:[/?#]|$)/i

export type SpotifyApiClient = {
  connected(): boolean
  hasSession(): boolean
  profile(signal?: AbortSignal): Promise<string>
}

export type SpotifyConnectionCheckerOptions = {
  spotify: SpotifyApiClient
  fetchWeb: (url: string, init?: RequestInit) => Promise<Response>
  getProfileName: () => string
  setProfileName: (name: string) => void
  onChange: () => void
  onAfterApiCheck?: () => void
  webTimeoutMs?: number
}

function translateFetchError(error: unknown, timedOut: boolean): string {
  if (timedOut) {
    return humanizeNetworkError(
      'ERR_TIMED_OUT',
      'Страница Spotify не ответила вовремя. Проверь сеть или прокси.',
    )
  }
  const direct = humanizeNetworkError(error, '')
  if (direct) return direct
  const cause = error instanceof Error ? error.cause : undefined
  if (cause instanceof Error) {
    const code = (cause as NodeJS.ErrnoException).code
    const fromCause = humanizeNetworkError(code ? `${cause.message} ${code}` : cause, '')
    if (fromCause) return fromCause
  }
  if (error instanceof Error && error.name) {
    return humanizeNetworkError(
      error.name,
      'Не удалось подключиться к Spotify. Проверь интернет или настройки прокси.',
    )
  }
  return humanizeNetworkError(
    error,
    'Не удалось подключиться к Spotify. Проверь интернет или настройки прокси.',
  )
}

function classifyWebResponse(
  response: Response,
  latencyMs: number,
  origin: ConnectionCheckOrigin,
): SpotifyWebStatus {
  const checkedAt = new Date().toISOString()
  if (response.url && UNAVAILABLE_PATH_RE.test(response.url)) {
    return {
      state: 'error',
      reason: 'geo',
      message:
        'Spotify недоступен из страны этого подключения. Настрой прокси Spotify в «Подключениях».',
      checkedAt,
      origin,
    }
  }
  if (response.status === 403) {
    return {
      state: 'error',
      reason: 'geo',
      message:
        'Spotify ограничил доступ для этого подключения (403). Проверь прокси Spotify в «Подключениях».',
      checkedAt,
      origin,
    }
  }
  if (response.status === 429) {
    return {
      state: 'error',
      reason: 'rate-limit',
      message: 'Spotify временно ограничил частоту запросов (429). Повтори проверку позже.',
      checkedAt,
      origin,
    }
  }
  if (response.status >= 500) {
    return {
      state: 'error',
      reason: 'error',
      message: `Сервер Spotify временно недоступен (${response.status}). Повтори попытку позже.`,
      checkedAt,
      origin,
    }
  }
  if (response.status >= 200 && response.status < 400) {
    return {
      state: 'reachable',
      message: 'Страница Spotify доступна.',
      latencyMs,
      checkedAt,
      origin,
    }
  }
  return {
    state: 'error',
    reason: 'error',
    message: `Spotify вернул ошибку ${response.status}. Проверь подключение или прокси.`,
    checkedAt,
    origin,
  }
}

export class SpotifyConnectionChecker {
  private webStatus: SpotifyWebStatus = { state: 'unknown' }
  private apiState: SpotifyApiCheckState = 'disconnected'
  private apiMessage: string | undefined
  private apiCheckedAt: string | undefined
  private apiOrigin: ConnectionCheckOrigin | undefined
  private webRevision = 0
  private apiRevision = 0
  private inFlight?: {
    controller: AbortController
    origin: 'startup' | 'manual'
    result: Promise<SpotifyConnectionStatus>
  }

  constructor(private readonly options: SpotifyConnectionCheckerOptions) {}

  snapshot(): SpotifyConnectionStatus {
    const connected = this.options.spotify.connected()
    const hasSession = this.options.spotify.hasSession()
    const state: SpotifyApiCheckState =
      this.apiState === 'checking'
        ? 'checking'
        : connected
          ? 'connected'
          : !hasSession
            ? 'disconnected'
            : this.apiState === 'expired' || this.apiState === 'error'
              ? this.apiState
              : 'disconnected'
    return {
      connected,
      name: this.options.getProfileName(),
      hasSession,
      state,
      ...(this.apiMessage ? { message: this.apiMessage } : {}),
      ...(this.apiCheckedAt ? { checkedAt: this.apiCheckedAt } : {}),
      ...(this.apiOrigin ? { origin: this.apiOrigin } : {}),
      web: { ...this.webStatus },
    }
  }

  checkConnection(options?: { origin?: 'startup' | 'manual' }): Promise<SpotifyConnectionStatus> {
    const origin = options?.origin ?? 'manual'
    if (this.inFlight && !this.inFlight.controller.signal.aborted) {
      if (origin === 'manual') this.inFlight.origin = 'manual'
      return this.inFlight.result
    }
    const controller = new AbortController()
    const entry = {
      controller,
      origin,
      result: null as unknown as Promise<SpotifyConnectionStatus>,
    }
    entry.result = this.runConnectionCheck(controller.signal, () => entry.origin).finally(() => {
      if (this.inFlight === entry) this.inFlight = undefined
    })
    this.inFlight = entry
    return entry.result
  }

  private async runConnectionCheck(
    cancel: AbortSignal,
    getOrigin: () => 'startup' | 'manual',
  ): Promise<SpotifyConnectionStatus> {
    const tasks: Promise<unknown>[] = [this.checkWeb(cancel, getOrigin)]
    if (this.options.spotify.hasSession()) {
      tasks.push(
        this.verifyApiProfile({
          origin: getOrigin(),
          getOrigin,
          signal: cancel,
        }).catch(() => {}),
      )
    } else {
      this.apiState = 'disconnected'
      this.apiMessage = undefined
      this.apiCheckedAt = undefined
      this.apiOrigin = undefined
      this.options.onChange()
    }
    await Promise.all(tasks)
    return this.snapshot()
  }

  private async checkWeb(
    cancel: AbortSignal,
    getOrigin: () => 'startup' | 'manual',
  ): Promise<void> {
    const revision = ++this.webRevision
    const previousCheckedAt = this.webStatus.checkedAt
    this.webStatus = {
      state: 'checking',
      message: 'Проверяем доступность open.spotify.com…',
      ...(previousCheckedAt ? { checkedAt: previousCheckedAt } : {}),
    }
    this.options.onChange()

    const timeoutController = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      timeoutController.abort()
    }, this.options.webTimeoutMs ?? WEB_CHECK_TIMEOUT_MS)

    const start = Date.now()
    const signal = AbortSignal.any([cancel, timeoutController.signal])
    try {
      let response = await this.options.fetchWeb(WEB_CHECK_URL, {
        method: 'HEAD',
        redirect: 'follow',
        signal,
      })
      if (response.status === 405) {
        response = await this.options.fetchWeb(WEB_CHECK_URL, {
          method: 'GET',
          redirect: 'follow',
          signal,
        })
      }
      void response.body?.cancel?.().catch(() => {})
      if (cancel.aborted || revision !== this.webRevision) return
      const latencyMs = Math.max(0, Date.now() - start)
      this.webStatus = classifyWebResponse(response, latencyMs, getOrigin())
      this.options.onChange()
    } catch (error) {
      if ((cancel.aborted && !timedOut) || revision !== this.webRevision) return
      this.webStatus = {
        state: 'error',
        reason: 'network',
        message: translateFetchError(error, timedOut),
        checkedAt: new Date().toISOString(),
        origin: getOrigin(),
      }
      this.options.onChange()
    } finally {
      clearTimeout(timer)
    }
  }

  async verifyApiProfile(options?: {
    origin?: 'startup' | 'manual' | 'auth'
    getOrigin?: () => ConnectionCheckOrigin
    signal?: AbortSignal
  }): Promise<void> {
    const resolveOrigin = options?.getOrigin ?? (() => options?.origin ?? 'manual')
    const signal = options?.signal
    const revision = ++this.apiRevision
    this.apiState = 'checking'
    this.apiMessage = 'Проверяем сессию Spotify API…'
    this.apiOrigin = resolveOrigin()
    this.options.onChange()
    try {
      const name = await this.options.spotify.profile(signal)
      if (signal?.aborted || revision !== this.apiRevision) return
      this.options.setProfileName(name)
      this.apiState = 'connected'
      this.apiMessage = 'Профиль Spotify API подтверждён.'
      this.apiCheckedAt = new Date().toISOString()
      this.apiOrigin = resolveOrigin()
    } catch (error) {
      if (!signal?.aborted && revision === this.apiRevision) {
        this.options.setProfileName('')
        if (!this.options.spotify.hasSession()) {
          this.apiState = 'disconnected'
          this.apiMessage = undefined
          this.apiCheckedAt = undefined
          this.apiOrigin = undefined
        } else {
          this.apiState = error instanceof SpotifyError && error.authExpired ? 'expired' : 'error'
          this.apiMessage = humanizeNetworkError(
            error,
            'Не удалось проверить подключение Spotify API.',
          )
          this.apiCheckedAt = new Date().toISOString()
          this.apiOrigin = resolveOrigin()
        }
      }
      throw error
    } finally {
      this.options.onAfterApiCheck?.()
      this.options.onChange()
    }
  }

  onNetworkChange(): void {
    this.inFlight?.controller.abort()
    ++this.webRevision
    ++this.apiRevision
    this.webStatus = {
      state: 'unknown',
      message: 'Настройки прокси Spotify изменены. Проверь подключение.',
    }
    if (this.options.spotify.hasSession()) {
      this.apiState = 'disconnected'
      this.apiMessage = 'Настройки прокси Spotify изменены. Проверь подключение.'
      this.apiOrigin = undefined
    }
    this.options.onChange()
  }

  onDisconnect(): void {
    this.inFlight?.controller.abort()
    ++this.apiRevision
    this.apiState = 'disconnected'
    this.apiMessage = undefined
    this.apiCheckedAt = undefined
    this.apiOrigin = undefined
    this.options.setProfileName('')
    this.options.onChange()
  }

  reportWebReachable(): void {
    if (this.webStatus.state === 'checking' || this.webStatus.state === 'reachable') return
    ++this.webRevision
    this.webStatus = {
      state: 'reachable',
      message: 'Страница Spotify открылась.',
      checkedAt: new Date().toISOString(),
      origin: 'browser',
    }
    this.options.onChange()
  }

  dispose(): void {
    this.inFlight?.controller.abort()
  }
}
