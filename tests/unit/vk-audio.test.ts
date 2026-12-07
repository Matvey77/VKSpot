import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const { mockWebContents, windowListeners, state, pageAction, windowOptions } = await vi.hoisted(
  async () => {
    const { EventEmitter } = await import('node:events')
    const pageAction =
      vi.fn<(contents: unknown, action: string, args: unknown[]) => Promise<unknown>>()
    const windowOptions = vi.fn()
    const state = {
      url: '',
      link: 'https://vk.ru/audios42?section=all',
      signIn: false,
      result: { playing: true } as { playing: boolean; error?: string },
    }
    const windowListeners = new Map<string, Array<(...args: unknown[]) => void>>()
    const mockSession = {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      on: vi.fn(),
    }
    const mockWebContents = Object.assign(new EventEmitter(), {
      session: mockSession,
      getUserAgent: vi.fn(() => 'Mozilla/5.0 Chrome/130 Electron/44'),
      setUserAgent: vi.fn(),
      isDestroyed: vi.fn(() => false),
      setAudioMuted: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      getURL: vi.fn(() => state.url),
      isLoadingMainFrame: vi.fn(() => false),
      stop: vi.fn(),
      loadURL: vi.fn(async (address: string) => {
        state.url = address
      }),
      close: vi.fn(),
    })
    return { mockWebContents, windowListeners, state, pageAction, windowOptions }
  },
)

vi.mock('electron', () => ({
  BrowserWindow: class {
    constructor(options: unknown) {
      windowOptions(options)
    }
    webContents = mockWebContents
    once = vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const list = windowListeners.get(event) ?? []
      list.push(listener)
      windowListeners.set(event, list)
    })
    isDestroyed = vi.fn(() => false)
    destroy = vi.fn(() => mockWebContents.close())
  },
}))

vi.mock('../../src/main/integrations/vk/page-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/integrations/vk/page-client')>()),
  vkPagePreload: 'vk-page.js',
  requestVKPage: pageAction,
}))

import {
  isExactVKLibraryURL,
  VKAudioPlayer,
  vkLibraryURL,
} from '../../src/main/integrations/vk/audio'
import { ensureVKSessionPolicy } from '../../src/main/integrations/vk/vk-session-policy'

const host = () =>
  ({ isDestroyed: () => false, once: vi.fn(), off: vi.fn() }) as unknown as BrowserWindow
beforeEach(() => {
  vi.clearAllMocks()
  mockWebContents.removeAllListeners()
  windowListeners.clear()
  state.url = ''
  state.link = 'https://vk.ru/audios42?section=all'
  state.signIn = false
  state.result = { playing: true }
  mockWebContents.loadURL.mockImplementation(async (address: string) => {
    state.url = address
  })
  pageAction.mockImplementation(async (_contents, action) => {
    if (action === 'library') {
      return { link: state.link, signIn: state.signIn }
    }
    if (action === 'play') return state.result
    return undefined
  })
})

describe('VK audio personal-library navigation', () => {
  it('follows the public library tab on vk.ru and executes metadata-only playback in an isolated world', async () => {
    const player = new VKAudioPlayer(host)
    const track = { artist: 'Synthetic Artist', title: 'Original', duration: 223, position: 113 }
    expect(await player.play(track)).toEqual({ playing: true })
    expect(mockWebContents.loadURL.mock.calls.map(([address]) => address)).toEqual([
      'https://vk.com/audio',
      'https://vk.ru/audios42?section=all',
    ])
    expect(windowOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        webPreferences: expect.objectContaining({
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          preload: 'vk-page.js',
        }),
      }),
    )
    expect(pageAction).toHaveBeenCalledWith(
      mockWebContents,
      'play',
      [{ ...track, volume: 80, searchDeadline: expect.any(Number) }],
      expect.any(AbortSignal),
    )
    expect(await player.pause()).toEqual({ playing: false })
    expect(await player.resume()).toEqual({ playing: true })
    player.close()
    expect(mockWebContents.close).toHaveBeenCalledOnce()
  })

  it('uses the connected personal-library URL without opening catalogue home or searching globally', async () => {
    const player = new VKAudioPlayer(host, () => 'https://vk.ru/audios42?q=old-search')
    expect(await player.play({ id: '42_113', artist: '', title: '' })).toEqual({ playing: true })
    expect(mockWebContents.loadURL).toHaveBeenCalledExactlyOnceWith(
      'https://vk.ru/audios42?section=all',
    )
  })

  it('preserves a specific page failure and cannot resume an unconfirmed recording', async () => {
    state.result = { playing: false, error: 'Found but not playing' }
    const player = new VKAudioPlayer(host)
    expect(await player.play({ artist: 'Artist', title: 'Title' })).toEqual(state.result)
    expect(await player.resume()).toEqual({ playing: false })
    expect(pageAction.mock.lastCall?.[1]).toBe('stop')
  })

  it('a newer request cancels the older result and serializes page navigation', async () => {
    let finish!: (result: { playing: boolean }) => void
    let calls = 0
    pageAction.mockImplementation(async (_contents, action) => {
      if (action === 'library') return { link: state.link, signIn: false }
      if (action === 'play') {
        if (++calls === 1)
          return new Promise((resolve) => {
            finish = resolve
          })
        return { playing: true }
      }
      return undefined
    })
    const player = new VKAudioPlayer(host)
    const first = player.play({ artist: 'Artist', title: 'First' })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    const second = player.play({ artist: 'Artist', title: 'Second' })
    finish({ playing: true })
    expect(await first).toEqual({ playing: false })
    expect(await second).toEqual({ playing: true })
    expect(calls).toBe(2)
    player.close()
  })

  it.each(['https://vk.ru/audios42', 'https://vk.com/audios-123?section=all&q=old'])(
    'accepts a personal music URL: %s',
    (address) => {
      expect(vkLibraryURL(address)).toMatch(/^https:\/\/vk\.(?:ru|com)\/audios-?\d+\?section=all$/)
    },
  )
  it.each([
    'https://example.com/audios42',
    'https://vk.ru.evil.test/audios42',
    'http://vk.ru/audios42',
    'https://vk.ru/audio',
    'https://vk.ru/audio42_113',
    'https://user@vk.ru/audios42',
  ])('rejects unrelated or untrusted personal-library addresses: %s', (address) => {
    expect(vkLibraryURL(address)).toBeNull()
  })

  it('configures VK session policy once per session', () => {
    const fakeSession = {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      on: vi.fn(),
    } as unknown as Electron.Session
    ensureVKSessionPolicy(fakeSession)
    ensureVKSessionPolicy(fakeSession)
    expect(fakeSession.setPermissionRequestHandler).toHaveBeenCalledOnce()
    expect(fakeSession.setPermissionCheckHandler).toHaveBeenCalledOnce()
    expect(fakeSession.on).toHaveBeenCalledExactlyOnceWith('will-download', expect.any(Function))
  })

  it('exits library wait loop immediately when sign-in gate is detected', async () => {
    state.link = ''
    state.signIn = true
    const player = new VKAudioPlayer(host)
    const result = await player.play({ artist: 'Artist', title: 'Song' })
    expect(result).toEqual({
      playing: false,
      error: 'Войди в VK в разделе «Подключения» и открой «Моя музыка».',
    })
    expect(pageAction).toHaveBeenCalledTimes(1)
  })

  it('resets playing and currentKey on render-process-gone so the same track can play again', async () => {
    const player = new VKAudioPlayer(host)
    const track = { artist: 'Artist', title: 'Track', duration: 180, position: 1 }
    expect(await player.play(track)).toEqual({ playing: true })

    state.url = ''
    mockWebContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
    expect(mockWebContents.close).toHaveBeenCalledOnce()

    // If playing/currentKey had not been cleared, calling play(track) again would call pause() instead.
    expect(await player.play(track)).toEqual({ playing: true })
    const playCalls = pageAction.mock.calls.filter(([, action]) => action === 'play')
    expect(playCalls).toHaveLength(2)
    expect(mockWebContents.loadURL).toHaveBeenCalledTimes(4)
    player.close()
  })

  it('translates Chromium network errors during playback without leaking raw ERR_* codes', async () => {
    mockWebContents.loadURL.mockRejectedValueOnce(new Error('net::ERR_PROXY_CONNECTION_FAILED'))
    const player = new VKAudioPlayer(host)
    const proxyResult = await player.play({ artist: 'Artist', title: 'Track' })
    expect(proxyResult.playing).toBe(false)
    expect(proxyResult.error).toContain('прокси')
    expect(proxyResult.error).not.toContain('ERR_')

    mockWebContents.loadURL.mockRejectedValueOnce(new Error('net::ERR_TIMED_OUT'))
    const timeoutResult = await player.play({ artist: 'Artist', title: 'Track' })
    expect(timeoutResult.playing).toBe(false)
    expect(timeoutResult.error).toContain('вовремя')
    expect(timeoutResult.error).not.toContain('ERR_')
    player.close()
  })

  it('settles immediately and avoids deadlock when pause destroys the window during stopPage', async () => {
    let hung = false
    pageAction.mockImplementation(async (_contents, action) => {
      if (action === 'library') {
        return { link: state.link, signIn: state.signIn }
      }
      if (action === 'stop') {
        if (!hung) {
          hung = true
          return new Promise(() => {})
        }
        return undefined
      }
      if (action === 'play') return state.result
      return undefined
    })
    const player = new VKAudioPlayer(host)
    const first = player.play({ artist: 'Artist', title: 'First' })
    await vi.waitFor(() => expect(hung).toBe(true))
    expect(await player.pause()).toEqual({ playing: false })
    expect(await first).toEqual({ playing: false })

    state.url = ''
    expect(await player.play({ artist: 'Artist', title: 'Second' })).toEqual({ playing: true })
    player.close()
  })

  it('settles immediately when pause interrupts a hanging loadURL navigation', async () => {
    let hung = false
    mockWebContents.loadURL.mockImplementation(async (address: string) => {
      if (address === state.link && !hung) {
        hung = true
        return new Promise<void>(() => {})
      }
      state.url = address
    })
    const player = new VKAudioPlayer(host)
    const first = player.play({ artist: 'Artist', title: 'First' })
    await vi.waitFor(() => expect(hung).toBe(true))
    expect(await player.pause()).toEqual({ playing: false })
    expect(await first).toEqual({ playing: false })
    expect(mockWebContents.stop).toHaveBeenCalled()

    state.url = ''
    expect(await player.play({ artist: 'Artist', title: 'Second' })).toEqual({ playing: true })
    player.close()
  })

  it('settles immediately when pause interrupts a hanging library probe', async () => {
    let hung = false
    pageAction.mockImplementation(async (_contents, action) => {
      if (action === 'library') {
        if (!hung) {
          hung = true
          return new Promise(() => {})
        }
        return { link: state.link, signIn: state.signIn }
      }
      if (action === 'play') return state.result
      return undefined
    })
    const player = new VKAudioPlayer(host)
    const first = player.play({ artist: 'Artist', title: 'First' })
    await vi.waitFor(() => expect(hung).toBe(true))
    expect(await player.pause()).toEqual({ playing: false })
    expect(await first).toEqual({ playing: false })

    state.url = ''
    expect(await player.play({ artist: 'Artist', title: 'Second' })).toEqual({ playing: true })
    player.close()
  })

  it('reloads the clean personal-library URL when the hidden view still has an active search query', async () => {
    const player = new VKAudioPlayer(host, () => 'https://vk.ru/audios42?section=all')
    expect(await player.play({ artist: 'Artist', title: 'First' })).toEqual({ playing: true })
    state.url = 'https://vk.ru/audios42?q=First&section=all'
    expect(await player.play({ artist: 'Artist', title: 'Second' })).toEqual({ playing: true })
    expect(mockWebContents.loadURL).toHaveBeenCalledTimes(2)
    expect(mockWebContents.loadURL).toHaveBeenLastCalledWith('https://vk.ru/audios42?section=all')
    player.close()
  })

  it('clamps volume, applies DOM volume in the isolated VK preload, and respects mute and pause state', async () => {
    const player = new VKAudioPlayer(host)
    expect(await player.setVolume(140)).toEqual({ volume: 100 })
    expect(mockWebContents.setAudioMuted).not.toHaveBeenCalled()

    expect(await player.play({ artist: 'Artist', title: 'Track', volume: 0 })).toEqual({
      playing: true,
    })
    expect(mockWebContents.setAudioMuted).toHaveBeenCalledWith(true)
    expect(mockWebContents.setAudioMuted).not.toHaveBeenCalledWith(false)

    expect(await player.setVolume(42)).toEqual({ volume: 42 })
    expect(mockWebContents.setAudioMuted).toHaveBeenLastCalledWith(false)
    const volumes = pageAction.mock.calls.filter(([, action]) => action === 'volume')
    expect(volumes.length).toBeGreaterThanOrEqual(2)
    expect(volumes.at(-1)?.[2]).toEqual([42])

    expect(await player.pause()).toEqual({ playing: false })
    mockWebContents.setAudioMuted.mockClear()
    expect(await player.setVolume(65)).toEqual({ volume: 65 })
    expect(mockWebContents.setAudioMuted).not.toHaveBeenCalled()

    expect(await player.setVolume(-10)).toEqual({ volume: 0 })
    expect(await player.resume()).toEqual({ playing: true })
    expect(mockWebContents.setAudioMuted).toHaveBeenLastCalledWith(true)
    player.close()
  })

  it('normalizes trailing slashes and rejects incomplete personal-library URLs in isExactVKLibraryURL', () => {
    expect(vkLibraryURL('https://vk.ru/audios42/')).toBe('https://vk.ru/audios42?section=all')
    expect(isExactVKLibraryURL('https://vk.ru/audios42?section=all')).toBe(true)
    expect(isExactVKLibraryURL('https://vk.ru/audios42')).toBe(false)
    expect(isExactVKLibraryURL('https://vk.ru/audios42/?section=all')).toBe(false)
    expect(isExactVKLibraryURL('https://vk.ru/audios42?q=test&section=all')).toBe(false)
    expect(isExactVKLibraryURL('https://vk.ru/audios42?section=all&block=my_audios')).toBe(false)
  })

  it('forces navigation to ?section=all when VK redirects to /audios42 without section=all', async () => {
    mockWebContents.loadURL.mockImplementationOnce(async () => {
      state.url = 'https://vk.ru/audios42'
    })
    state.link = 'https://vk.ru/audios42?section=all'
    const player = new VKAudioPlayer(host)
    expect(await player.play({ artist: 'Artist', title: 'Track' })).toEqual({ playing: true })
    expect(mockWebContents.loadURL.mock.calls.map(([u]) => u)).toEqual([
      'https://vk.com/audio',
      'https://vk.ru/audios42?section=all',
    ])
    player.close()
  })

  it('reopens the canonical address when a saved personal library redirects to the default tab', async () => {
    const player = new VKAudioPlayer(host, () => state.link)
    mockWebContents.loadURL.mockImplementationOnce(async () => {
      state.url = 'https://vk.ru/audios42'
    })
    expect(await player.play({ artist: 'Artist', title: 'Track' })).toEqual({ playing: true })
    expect(mockWebContents.loadURL.mock.calls.map(([url]) => url)).toEqual([state.link, state.link])
    player.close()
  })

  it('waits for hydrated library cues and never starts playback on a blank personal URL', async () => {
    vi.useFakeTimers()
    const personal = state.link
    const player = new VKAudioPlayer(host, () => personal)
    try {
      state.link = ''
      const blank = player.play({ artist: 'Artist', title: 'Blank' })
      await vi.advanceTimersByTimeAsync(20000)
      expect(await blank).toMatchObject({
        playing: false,
        error: expect.stringContaining('20 секунд'),
      })
      expect(pageAction.mock.calls.some(([, action]) => action === 'play')).toBe(false)
      const retry = player.play({ artist: 'Artist', title: 'Hydrated' })
      await vi.advanceTimersByTimeAsync(7000)
      state.link = personal
      await vi.advanceTimersByTimeAsync(150)
      expect(await retry).toEqual({ playing: true })
    } finally {
      player.close()
      vi.useRealTimers()
    }
  })

  it('monitors active playback and auto-stops when VK advances to another track', async () => {
    vi.useFakeTimers()
    try {
      const states: unknown[] = []
      let inspectPhase: 'playing' | 'other-track' = 'playing'
      pageAction.mockImplementation(async (_contents, action) => {
        if (action === 'library') return { link: state.link, signIn: false }
        if (action === 'play') return { playing: true }
        if (action === 'inspect') {
          return inspectPhase === 'playing'
            ? { status: 'playing', elapsed: 12, duration: 180 }
            : { status: 'other-track', elapsed: null, duration: null }
        }
        return undefined
      })
      const player = new VKAudioPlayer(
        host,
        () => null,
        () => {},
        (s) => states.push(s),
      )
      expect(await player.play({ artist: 'Artist', title: 'Track', duration: 180 })).toEqual({
        playing: true,
      })

      await vi.advanceTimersByTimeAsync(1000)
      expect(states).toContainEqual(
        expect.objectContaining({ status: 'playing', elapsed: 12, duration: 180 }),
      )

      inspectPhase = 'other-track'
      await vi.advanceTimersByTimeAsync(1000)
      expect(states).toContainEqual(expect.objectContaining({ status: 'ended' }))
      expect(mockWebContents.setAudioMuted).toHaveBeenLastCalledWith(true)
      const stopCalls = pageAction.mock.calls.filter(([, action]) => action === 'stop')
      expect(stopCalls.length).toBeGreaterThanOrEqual(2)
      player.close()
      expect(states[states.length - 1]).toEqual({ status: 'idle' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('fast-resumes the same paused track without full reload and falls back when bar does not match', async () => {
    let allowFastResume = true
    pageAction.mockImplementation(async (_contents, action) => {
      if (action === 'library') return { link: state.link, signIn: false }
      if (action === 'play') return { playing: true }
      if (action === 'resume') return { playing: allowFastResume }
      if (action === 'seek') return { ok: true }
      return undefined
    })
    const player = new VKAudioPlayer(host)
    const track = { artist: 'Artist', title: 'Track', duration: 180, position: 5 }
    expect(await player.play(track)).toEqual({ playing: true })
    expect(await player.seek(45)).toEqual({ ok: true })
    expect(pageAction).toHaveBeenCalledWith(
      mockWebContents,
      'seek',
      [45, 180],
      expect.any(AbortSignal),
    )
    await player.pause()

    const loadsBeforeResume = mockWebContents.loadURL.mock.calls.length
    expect(await player.play(track)).toEqual({ playing: true })
    expect(mockWebContents.loadURL).toHaveBeenCalledTimes(loadsBeforeResume)
    const resumeCalls = pageAction.mock.calls.filter(([, action]) => action === 'resume')
    expect(resumeCalls).toHaveLength(1)

    await player.pause()
    allowFastResume = false
    expect(await player.play(track)).toEqual({ playing: true })
    const fullCalls = pageAction.mock.calls.filter(([, action]) => action === 'play')
    expect(fullCalls).toHaveLength(2)
    player.close()
  })

  it('reuses a warm personal-library view with ?q= when a search input is mounted and fast-resumes on ?q=', async () => {
    const states: unknown[] = []
    pageAction.mockImplementation(async (_contents, action) => {
      if (action === 'library') {
        return { link: state.link, signIn: false, hasSearchInput: true, personalContent: true }
      }
      if (action === 'play') return { playing: true, elapsed: 1, duration: 195 }
      if (action === 'resume') return { playing: true, elapsed: 24, duration: 195 }
      if (action === 'seek') return { ok: true, elapsed: 90 }
      return undefined
    })
    const player = new VKAudioPlayer(
      host,
      () => 'https://vk.ru/audios42?section=all',
      () => {},
      (s) => states.push(s),
    )
    const first = { artist: 'Artist', title: 'First', duration: 195, position: 10 }
    expect(await player.play(first)).toEqual({ playing: true })
    expect(mockWebContents.loadURL).toHaveBeenCalledTimes(1)

    // Simulate VK updating the URL with ?q= during search, then pausing and resuming the same track.
    state.url = 'https://vk.ru/audios42?q=First&section=all'
    expect(await player.seek(90)).toEqual({ ok: true, elapsed: 90 })
    expect(states).toContainEqual(
      expect.objectContaining({ status: 'playing', elapsed: 90, duration: 195 }),
    )
    await player.pause()
    expect(await player.play(first)).toEqual({ playing: true })
    expect(mockWebContents.loadURL).toHaveBeenCalledTimes(1)
    expect(pageAction.mock.calls.filter(([, action]) => action === 'resume')).toHaveLength(1)

    // Switching to another track reuses the warm hydrated SPA without another loadURL.
    expect(await player.play({ artist: 'Artist', title: 'Second', duration: 210 })).toEqual({
      playing: true,
    })
    expect(mockWebContents.loadURL).toHaveBeenCalledTimes(1)
    expect(pageAction.mock.calls.filter(([, action]) => action === 'play')).toHaveLength(2)
    player.close()
  })
})
