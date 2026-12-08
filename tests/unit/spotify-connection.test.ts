import { afterEach, describe, expect, it, vi } from 'vitest'
import { SpotifyError } from '../../src/main/integrations/spotify/api'
import {
  SpotifyConnectionChecker,
  type SpotifyApiClient,
} from '../../src/main/integrations/spotify/connection'
import { runStartupConnectionChecks, shouldRunStartupChecks } from '../../src/main/startup-checks'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function createChecker(options?: {
  hasSession?: boolean
  connected?: boolean
  profileImpl?: (signal?: AbortSignal) => Promise<string>
  fetchWeb?: (url: string, init?: RequestInit) => Promise<Response>
  webTimeoutMs?: number
}) {
  let connected = options?.connected ?? false
  let hasSession = options?.hasSession ?? false
  let profileName = connected ? 'Saved User' : ''
  const onChange = vi.fn()
  const onAfterApiCheck = vi.fn()
  const spotify: SpotifyApiClient = {
    connected: () => connected,
    hasSession: () => hasSession,
    profile: vi.fn(async (signal?: AbortSignal) => {
      if (options?.profileImpl) {
        try {
          const name = await options.profileImpl(signal)
          connected = true
          return name
        } catch (error) {
          if (!signal?.aborted) connected = false
          throw error
        }
      }
      connected = true
      return 'Listener'
    }),
  }
  const fetchWeb = vi.fn(options?.fetchWeb ?? (async () => new Response('', { status: 200 })))
  const checker = new SpotifyConnectionChecker({
    spotify,
    fetchWeb,
    getProfileName: () => profileName,
    setProfileName: (name) => {
      profileName = name
    },
    onChange,
    onAfterApiCheck,
    webTimeoutMs: options?.webTimeoutMs,
  })
  return {
    checker,
    spotify,
    fetchWeb,
    onChange,
    onAfterApiCheck,
    setHasSession: (value: boolean) => {
      hasSession = value
    },
    setConnected: (value: boolean) => {
      connected = value
    },
  }
}

describe('SpotifyConnectionChecker', () => {
  it('verifies open.spotify.com without an API session and falls back from 405 HEAD to GET', async () => {
    const methods: string[] = []
    const { checker, spotify } = createChecker({
      hasSession: false,
      fetchWeb: async (_url, init) => {
        methods.push(init?.method ?? 'GET')
        if (methods.length === 1) return new Response('', { status: 405 })
        return new Response('<html></html>', { status: 200 })
      },
    })

    const status = await checker.checkConnection({ origin: 'startup' })
    expect(methods).toEqual(['HEAD', 'GET'])
    expect(spotify.profile).not.toHaveBeenCalled()
    expect(status.connected).toBe(false)
    expect(status.hasSession).toBe(false)
    expect(status.state).toBe('disconnected')
    expect(status.web).toMatchObject({
      state: 'reachable',
      origin: 'startup',
      message: 'Страница Spotify доступна.',
    })
    expect(status.web?.checkedAt).toBeTruthy()
    expect(status.web?.latencyMs).toBeGreaterThanOrEqual(0)
  })

  it('classifies geo-block, unavailable redirect, rate-limit, 5xx, network and timeout errors', async () => {
    const geo = createChecker({
      fetchWeb: async () => new Response('', { status: 403 }),
    })
    expect((await geo.checker.checkConnection({ origin: 'startup' })).web).toMatchObject({
      state: 'error',
      reason: 'geo',
      origin: 'startup',
    })

    const unavailableResponse = new Response('', { status: 200 })
    Object.defineProperty(unavailableResponse, 'url', {
      value: 'https://open.spotify.com/unavailable',
    })
    const unavailable = createChecker({
      fetchWeb: async () => unavailableResponse,
    })
    expect((await unavailable.checker.checkConnection({ origin: 'startup' })).web).toMatchObject({
      state: 'error',
      reason: 'geo',
    })

    const limited = createChecker({
      fetchWeb: async () => new Response('', { status: 429 }),
    })
    expect((await limited.checker.checkConnection({ origin: 'manual' })).web).toMatchObject({
      state: 'error',
      reason: 'rate-limit',
      origin: 'manual',
    })

    const serverErr = createChecker({
      fetchWeb: async () => new Response('', { status: 503 }),
    })
    expect((await serverErr.checker.checkConnection()).web).toMatchObject({
      state: 'error',
      reason: 'error',
    })

    const proxyErr = createChecker({
      fetchWeb: async () => {
        throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
      },
    })
    const proxyRes = await proxyErr.checker.checkConnection({ origin: 'startup' })
    expect(proxyRes.web?.state).toBe('error')
    expect(proxyRes.web?.reason).toBe('network')
    expect(proxyRes.web?.message).toContain('прокси')
    expect(proxyRes.web?.message).not.toContain('ERR_')

    const causeErr = createChecker({
      fetchWeb: async () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' }),
        })
      },
    })
    const causeRes = await causeErr.checker.checkConnection()
    expect(causeRes.web?.message).toContain('отклонил соединение')

    vi.useFakeTimers()
    const timedOut = createChecker({
      webTimeoutMs: 500,
      fetchWeb: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    })
    const pending = timedOut.checker.checkConnection({ origin: 'startup' })
    await vi.advanceTimersByTimeAsync(500)
    const timeoutRes = await pending
    expect(timeoutRes.web).toMatchObject({
      state: 'error',
      reason: 'network',
      origin: 'startup',
    })
    expect(timeoutRes.web?.message).toContain('вовремя')
  })

  it('checks both open.spotify.com and saved Spotify API profile, distinguishing expired vs network error', async () => {
    const ok = createChecker({
      hasSession: true,
      profileImpl: async () => 'Alex',
    })
    const okStatus = await ok.checker.checkConnection({ origin: 'startup' })
    expect(okStatus).toMatchObject({
      connected: true,
      name: 'Alex',
      hasSession: true,
      state: 'connected',
      origin: 'startup',
      web: { state: 'reachable', origin: 'startup' },
    })
    expect(ok.onAfterApiCheck).toHaveBeenCalledTimes(1)

    const expired = createChecker({
      hasSession: true,
      profileImpl: async () => {
        throw new SpotifyError(
          'Сессия Spotify истекла. Подключись снова.',
          0,
          false,
          undefined,
          true,
        )
      },
    })
    const expiredStatus = await expired.checker.checkConnection({ origin: 'startup' })
    expect(expiredStatus).toMatchObject({
      connected: false,
      name: '',
      hasSession: true,
      state: 'expired',
      origin: 'startup',
      web: { state: 'reachable' },
    })

    const offline = createChecker({
      hasSession: true,
      profileImpl: async () => {
        throw new SpotifyError('Нет подключения к интернету. Проверь сеть и повтори попытку.')
      },
    })
    const offlineStatus = await offline.checker.checkConnection({ origin: 'startup' })
    expect(offlineStatus).toMatchObject({
      connected: false,
      hasSession: true,
      state: 'error',
      origin: 'startup',
    })
  })

  it('deduplicates concurrent checks and upgrades origin when manual check joins startup check', async () => {
    let releaseWeb!: () => void
    const { checker, fetchWeb } = createChecker({
      fetchWeb: () =>
        new Promise((resolve) => {
          releaseWeb = () => resolve(new Response('', { status: 200 }))
        }),
    })

    const first = checker.checkConnection({ origin: 'startup' })
    const second = checker.checkConnection({ origin: 'manual' })
    expect(fetchWeb).toHaveBeenCalledTimes(1)
    expect(checker.snapshot().web?.state).toBe('checking')

    releaseWeb()
    const [a, b] = await Promise.all([first, second])
    expect(a.web?.origin).toBe('manual')
    expect(b.web?.origin).toBe('manual')
  })

  it('clears stale web errors on reportWebReachable and resets on network change or disconnect', async () => {
    const { checker, onChange, setHasSession, setConnected } = createChecker({
      hasSession: true,
      fetchWeb: async () => {
        throw new Error('net::ERR_INTERNET_DISCONNECTED')
      },
      profileImpl: async () => 'Alex',
    })

    await checker.checkConnection({ origin: 'startup' })
    expect(checker.snapshot().web?.state).toBe('error')

    onChange.mockClear()
    checker.reportWebReachable()
    expect(checker.snapshot().web).toMatchObject({ state: 'reachable', origin: 'browser' })
    expect(onChange).toHaveBeenCalledTimes(1)

    // Calling reportWebReachable again while already reachable is a no-op.
    checker.reportWebReachable()
    expect(onChange).toHaveBeenCalledTimes(1)

    checker.onNetworkChange()
    expect(checker.snapshot().web?.state).toBe('unknown')

    setHasSession(false)
    setConnected(false)
    checker.onDisconnect()
    expect(checker.snapshot()).toMatchObject({
      connected: false,
      name: '',
      hasSession: false,
      state: 'disconnected',
    })
  })
})

describe('startup connection check policy', () => {
  it('respects settings toggle and E2E backgroundTest isolation', () => {
    expect(shouldRunStartupChecks({ enabled: false, backgroundTest: false })).toBe(false)
    expect(shouldRunStartupChecks({ enabled: true, backgroundTest: false })).toBe(true)
    expect(shouldRunStartupChecks({ enabled: true, backgroundTest: true })).toBe(false)
    expect(shouldRunStartupChecks({ enabled: true, backgroundTest: true, forceInTest: true })).toBe(
      true,
    )
    expect(
      shouldRunStartupChecks({ enabled: false, backgroundTest: true, forceInTest: true }),
    ).toBe(false)
  })

  it('runs both checks in parallel when allowed and swallows failures', async () => {
    const checkVK = vi.fn(async () => {
      throw new Error('offline')
    })
    const checkSpotify = vi.fn(async () => 'ok')

    expect(
      await runStartupConnectionChecks(
        { enabled: false, backgroundTest: false },
        { checkVK, checkSpotify },
      ),
    ).toBe(false)
    expect(checkVK).not.toHaveBeenCalled()
    expect(checkSpotify).not.toHaveBeenCalled()

    expect(
      await runStartupConnectionChecks(
        { enabled: true, backgroundTest: false },
        { checkVK, checkSpotify },
      ),
    ).toBe(true)
    expect(checkVK).toHaveBeenCalledTimes(1)
    expect(checkSpotify).toHaveBeenCalledTimes(1)
  })
})
