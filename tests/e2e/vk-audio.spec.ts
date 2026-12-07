import { test, expect, type ElectronApplication } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import {
  vkAudioPage,
  modernVKAudioPage,
  currentVKAudioPage,
  silentWav,
} from '../fixtures/vk-audio-page'
import { openLibrary } from './navigation'
import { cleanupTestProfile, createTestProfile, launchTestApp } from './support'

let directory: string
let app: ElectronApplication
test.beforeEach(async () => {
  directory = await createTestProfile('vkspot-audio-')
  app = await launchTestApp(directory)
  await app.firstWindow()
})
test.afterEach(async () => {
  await app?.close()
  await cleanupTestProfile(directory, 'vkspot-audio-', 'Unsafe audio test cleanup')
})

async function fixture(
  options: Parameters<typeof vkAudioPage>[0] = {},
  html = vkAudioPage(options),
  landingHtml = '<a data-testid="AudioCatalog_Tabs_Tab_all" href="https://vk.ru/audios42?section=all">Моя музыка</a><aside>Recommendations</aside>',
  holdPath?: string,
) {
  await app.evaluate(
    async ({ session }, { html, wav, landingHtml, holdPath }) => {
      Reflect.set(globalThis, '__vkAudioRequests', [])
      const gate = new Promise<void>((release) =>
        Reflect.set(globalThis, '__vkReleaseRequest', release),
      )
      const vkSession = session.fromPartition('persist:vkspot-vk')
      if (vkSession.protocol.isProtocolHandled('https')) vkSession.protocol.unhandle('https')
      await vkSession.protocol.handle('https', async (request) => {
        const url = new URL(request.url)
        Reflect.get(globalThis, '__vkAudioRequests').push(request.url)
        if (url.pathname === holdPath) await gate
        if (url.pathname === '/vkspot-fixture.wav')
          return new Response(new Uint8Array(wav), { headers: { 'content-type': 'audio/wav' } })
        return new Response(url.pathname === '/audio' ? landingHtml : html, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      })
    },
    { html, wav: Array.from(silentWav()), landingHtml, holdPath },
  )
}

async function waitForRequest(path: string) {
  await expect
    .poll(() =>
      app.evaluate(
        (_electron, path) =>
          (Reflect.get(globalThis, '__vkAudioRequests') as string[]).some(
            (url) => new URL(url).pathname === path,
          ),
        path,
      ),
    )
    .toBe(true)
}

test('an unfinished catalog image does not delay a synthetic ID-less track or connection status', async () => {
  const image = '<img src="https://vk.com/unfinished-cover.png">'
  await fixture(
    {},
    vkAudioPage() + image,
    image +
      '<a data-testid="AudioCatalog_Tabs_Tab_all" href="https://vk.ru/audios42?section=all">Моя музыка</a>',
    '/unfinished-cover.png',
  )
  const page = await app.firstWindow()
  await page.getByRole('button', { name: 'Подключения', exact: true }).click()
  await page.getByRole('button', { name: 'Открыть VK', exact: true }).click()
  await waitForRequest('/unfinished-cover.png')
  await expect(
    page.locator('.connections-grid > section').first().locator('.status-badge'),
  ).toHaveText('Подключён', { timeout: 5000 })

  const result = await page.evaluate(() =>
    window.vkspot.playVKTrack({
      artist: 'Synthetic Artist',
      title: 'Original (Live)',
      duration: 223,
    }),
  )
  expect(result).toMatchObject({ ok: true, value: { playing: true } })
  expect(await playback()).toMatchObject({
    clicked: [112],
    wrong: false,
    paused: false,
    readyState: 'interactive',
  })
})

test('an unfinished personal-library image does not delay a synthetic ID-less track', async () => {
  await fixture(
    {},
    vkAudioPage() + '<img src="https://vk.ru/unfinished-cover.png">',
    undefined,
    '/unfinished-cover.png',
  )
  const page = await app.firstWindow()
  const result = await page.evaluate(() =>
    window.vkspot.playVKTrack({
      artist: 'Synthetic Artist',
      title: 'Original (Live)',
      duration: 223,
    }),
  )
  expect(result).toMatchObject({ ok: true, value: { playing: true } })
  await waitForRequest('/unfinished-cover.png')
  expect(await playback()).toMatchObject({
    clicked: [112],
    wrong: false,
    paused: false,
    readyState: 'interactive',
  })
})

test('a pending login-page image keeps the visible sign-in badge and playback asks for VK login', async () => {
  const loginPage =
    '<!doctype html><meta charset="utf-8"><h1>Вход ВКонтакте</h1><form action="/login"><input type="password" aria-label="Пароль"></form><img src="https://vk.ru/unfinished-cover.png">'
  await fixture({}, loginPage, loginPage, '/unfinished-cover.png')
  const page = await app.firstWindow()
  await page.getByRole('button', { name: 'Подключения', exact: true }).click()
  await page.getByRole('button', { name: 'Открыть VK', exact: true }).click()
  await waitForRequest('/unfinished-cover.png')
  await expect(
    page.locator('.connections-grid > section').first().locator('.status-badge'),
  ).toHaveText('Требуется вход', { timeout: 5000 })

  await page.evaluate(() =>
    window.vkspot.importCollection({
      name: 'VK pending login fixture',
      origin: 'Synthetic',
      completeness: { expected: 1, status: 'verified-count', message: 'Test only' },
      tracks: [{ artist: 'Synthetic Artist', title: 'Original (Live)', duration: 223 }],
    } as never),
  )
  await openLibrary(page)
  await page.getByRole('row', { name: 'Запись 1: Original (Live)', exact: true }).click()
  const inspector = page.locator('.inspector')
  await inspector.getByRole('button', { name: 'Слушать оригинал VK', exact: true }).click()
  await expect(inspector.getByRole('alert')).toContainText('Войди в VK', { timeout: 10000 })
})

test('cancelling a delayed personal-library document allows a retry after it becomes available', async () => {
  await fixture({}, vkAudioPage(), undefined, '/audios42')
  const page = await app.firstWindow()
  await page.evaluate(() => {
    Reflect.set(
      window,
      '__delayedDocumentPlay',
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
      }),
    )
  })
  await waitForRequest('/audios42')
  expect(await page.evaluate(() => window.vkspot.pauseVKTrack())).toMatchObject({
    ok: true,
    value: { playing: false },
  })
  expect(await page.evaluate(() => Reflect.get(window, '__delayedDocumentPlay'))).toMatchObject({
    ok: true,
    value: { playing: false },
  })
  await app.evaluate(() => Reflect.get(globalThis, '__vkReleaseRequest')())
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })
  expect(await playback()).toMatchObject({ clicked: [112], wrong: false })
})

test('a genuinely stalled VK document fails at the 20-second navigation deadline', async () => {
  test.setTimeout(30000)
  await fixture({}, vkAudioPage(), undefined, '/audios42')
  const page = await app.firstWindow()
  const result = await page.evaluate(async () => {
    const started = Date.now()
    const playback = await window.vkspot.playVKTrack({
      artist: 'Synthetic Artist',
      title: 'Original (Live)',
      duration: 223,
    })
    return { playback, elapsed: Date.now() - started }
  })
  expect(result.playback).toMatchObject({
    ok: true,
    value: { playing: false, error: expect.stringContaining('не загрузилась за 20 секунд') },
  })
  expect(result.elapsed).toBeGreaterThanOrEqual(19500)
  expect(result.elapsed).toBeLessThan(26000)
})

async function playback(): Promise<{
  clicked: number[]
  wrong: boolean
  paused: boolean
  time: number
  readyState: string
} | null> {
  return app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => !item.isDestroyed() && item.getURL().startsWith('https://vk.ru/audios42'))
    return view
      ? (view.mainFrame.executeJavaScript(
          '(() => { const audio = document.querySelector("audio"); return audio ? { clicked: window.__clicked, wrong: window.__wrong, paused: audio.paused, time: audio.currentTime, readyState: document.readyState } : null })()',
        ) as Promise<{
          clicked: number[]
          wrong: boolean
          paused: boolean
          time: number
          readyState: string
        } | null>)
      : null
  })
}

test('original without ID at position 113 plays from the personal virtual library and pauses without restarting', async () => {
  await fixture()
  const page = await app.firstWindow()
  await page.evaluate(() =>
    window.vkspot.importCollection({
      name: 'VK playback fixture',
      origin: 'Synthetic',
      completeness: { expected: 113, status: 'verified-count', message: 'Test only' },
      tracks: Array.from({ length: 113 }, (_, index) => ({
        artist: index === 112 ? 'Synthetic Artist' : 'Fixture Artist',
        title: index === 112 ? 'Original (Live)' : `Song ${index}`,
        duration: 223,
      })),
    } as never),
  )
  await openLibrary(page)
  await page.getByLabel('Найти запись', { exact: true }).fill('Synthetic Artist Original')
  await page.getByRole('row', { name: 'Запись 113: Original (Live)', exact: true }).click()
  const inspector = page.locator('.inspector')
  await inspector.getByRole('button', { name: 'Слушать оригинал VK', exact: true }).click()
  await expect(inspector.getByRole('button', { name: 'Пауза VK', exact: true })).toBeVisible({
    timeout: 20000,
  })
  const playbackState = await playback()
  expect(playbackState).toMatchObject({ clicked: [112], wrong: false, paused: false })
  expect(playbackState?.time).toBeGreaterThan(0.15)
  expect(
    await app.evaluate(async ({ webContents }) => {
      const view = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
      return view.executeJavaScript('({width:innerWidth,height:innerHeight})')
    }),
  ).toEqual({ width: 1280, height: 800 })
  await inspector.getByRole('button', { name: 'Пауза VK', exact: true }).click()
  await expect(
    inspector.getByRole('button', { name: 'Слушать оригинал VK', exact: true }),
  ).toBeVisible()
  expect(await playback()).toMatchObject({ clicked: [112], paused: true })
  const requests = await app.evaluate(
    () => Reflect.get(globalThis, '__vkAudioRequests') as string[],
  )
  expect(requests).toContain('https://vk.ru/audios42?section=all')
  expect(requests.every((url) => !new URL(url).searchParams.has('q'))).toBe(true)
})

test('exact ID wins over changed descriptions and a stale source position', async () => {
  await fixture({ ids: true })
  const page = await app.firstWindow()
  const result = await page.evaluate(() =>
    window.vkspot.playVKTrack({
      id: '42_113',
      artist: 'Old description',
      title: 'Old title',
      duration: 223,
      position: 5,
    }),
  )
  expect(result).toMatchObject({ ok: true, value: { playing: true } })
  expect(await playback()).toMatchObject({ clicked: [112], wrong: false })
})

test('missing ID and position still scan virtual rows and never select a majority-word or recommendation match', async () => {
  await fixture({ noAria: true })
  const page = await app.firstWindow()
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })
  expect(await playback()).toMatchObject({ clicked: [112], wrong: false })
})

test('a missing version is not replaced by another artist or by recommendations', async () => {
  await fixture({ total: 25, missing: true })
  const page = await app.firstWindow()
  const result = await page.evaluate(() =>
    window.vkspot.playVKTrack({
      artist: 'Synthetic Artist',
      title: 'Original (Live)',
      duration: 223,
    }),
  )
  expect(result).toMatchObject({
    ok: true,
    value: { playing: false, error: expect.stringContaining('не найдена в личной медиатеке') },
  })
  expect(await playback()).toMatchObject({ clicked: [], wrong: false })
})

test('a blocked original is reported without trying a different recording', async () => {
  await fixture({ blocked: true })
  const page = await app.firstWindow()
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 113,
      }),
    ),
  ).toMatchObject({
    ok: true,
    value: { playing: false, error: expect.stringContaining('недоступную') },
  })
  expect(await playback()).toMatchObject({ clicked: [], wrong: false })
})

test('a pause icon stuck at zero is not accepted as successful playback', async () => {
  await fixture({ stalled: true })
  const page = await app.firstWindow()
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 113,
      }),
    ),
  ).toMatchObject({
    ok: true,
    value: { playing: false, error: expect.stringContaining('не начал воспроизведение') },
  })
  expect(await playback()).toMatchObject({ clicked: [112], wrong: false, paused: true, time: 0 })
})

test('WebAudio playback is confirmed by an advancing counter on the identified row', async () => {
  await fixture({ webAudio: true })
  const page = await app.firstWindow()
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 113,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })
  expect(await playback()).toMatchObject({ clicked: [112], wrong: false, paused: true, time: 0 })
  expect(await page.evaluate(() => window.vkspot.pauseVKTrack())).toMatchObject({
    ok: true,
    value: { playing: false },
  })
})

test('cancelling a pending lookup prevents late playback and a new request can play another original', async () => {
  await fixture({ total: 1000, target: 900 })
  const page = await app.firstWindow()
  await page.evaluate(() => {
    Reflect.set(
      window,
      '__pendingVKAudio',
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
      }),
    )
  })
  await expect.poll(() => playback()).not.toBeNull()
  expect(await page.evaluate(() => window.vkspot.pauseVKTrack())).toMatchObject({
    ok: true,
    value: { playing: false },
  })
  expect(await page.evaluate(() => Reflect.get(window, '__pendingVKAudio'))).toMatchObject({
    ok: true,
    value: { playing: false },
  })
  expect(await playback()).toBeNull()
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Another Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 1,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })
  expect(await playback()).toMatchObject({ clicked: [0], wrong: false })
})

test('current VK tap target and full WebAudio player work again after pausing with elapsed row duration', async () => {
  await fixture({}, modernVKAudioPage())
  const page = await app.firstWindow()
  const play = () =>
    page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 2,
      }),
    )
  expect(await play()).toMatchObject({ ok: true, value: { playing: true } })
  await page.evaluate(() => window.vkspot.pauseVKTrack())
  const state = () =>
    app.evaluate(async ({ webContents }) => {
      const view = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
      return view.executeJavaScript(
        '({taps:window.__tapClicks,covers:window.__coverClicks,button:[...document.querySelectorAll("[data-testid=TopAudioPlayer_TogglePlayAction]")].find(n=>n.getClientRects().length).textContent,time:[...document.querySelectorAll("[data-testid=AudioPlayerBlock_ProgressTimer]")].find(n=>n.getClientRects().length).textContent})',
      )
    })
  const paused = await state()
  expect(paused).toMatchObject({ taps: 1, covers: 0, button: 'Воспроизвести' })
  expect(await play()).toMatchObject({ ok: true, value: { playing: true } })
  await page.evaluate(() => window.vkspot.pauseVKTrack())
  expect(await state()).toMatchObject({ taps: 2, covers: 0, button: 'Воспроизвести' })
})

test('pre-roll advertising is reported, allowed to finish and never counted as the requested original', async () => {
  await fixture({}, modernVKAudioPage({ adMs: 2000 }))
  const page = await app.firstWindow()
  await page.evaluate(() => {
    Reflect.set(window, '__audioMessages', [])
    Reflect.set(window, '__audioDone', false)
    window.vkspot.onVKAudioProgress((message) =>
      Reflect.get(window, '__audioMessages').push(message),
    )
    Reflect.set(
      window,
      '__audioPending',
      window.vkspot
        .playVKTrack({
          artist: 'Synthetic Artist',
          title: 'Original (Live)',
          duration: 223,
          position: 2,
        })
        .then((result) => {
          Reflect.set(window, '__audioDone', true)
          return result
        }),
    )
  })
  await expect
    .poll(() =>
      page.evaluate(() =>
        Reflect.get(window, '__audioMessages').some((message: string) =>
          message.includes('рекламу'),
        ),
      ),
    )
    .toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, '__audioDone'))).toBe(false)
  expect(await page.evaluate(() => Reflect.get(window, '__audioPending'))).toMatchObject({
    ok: true,
    value: { playing: true },
  })
  await page.evaluate(() => window.vkspot.pauseVKTrack())
})

test('cancelling during a WebAudio advert destroys the playback document and prevents late sound', async () => {
  await fixture({}, modernVKAudioPage({ adMs: 20000 }))
  const page = await app.firstWindow()
  await page.evaluate(() => {
    Reflect.set(window, '__audioAdvert', false)
    window.vkspot.onVKAudioProgress((message) => {
      if (message.includes('рекламу')) Reflect.set(window, '__audioAdvert', true)
    })
    Reflect.set(
      window,
      '__audioPending',
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 2,
      }),
    )
  })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, '__audioAdvert'))).toBe(true)
  await page.evaluate(() => window.vkspot.pauseVKTrack())
  expect(await page.evaluate(() => Reflect.get(window, '__audioPending'))).toMatchObject({
    ok: true,
    value: { playing: false },
  })
  expect(await playback()).toBeNull()
})

test('an advancing global player for a different title and artist cannot confirm the original', async () => {
  await fixture({}, modernVKAudioPage({ wrongPlayer: true }))
  const page = await app.firstWindow()
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 2,
      }),
    ),
  ).toMatchObject({
    ok: true,
    value: { playing: false, error: expect.stringContaining('не начал воспроизведение') },
  })
})

test('the identified full player confirms playback after virtual rows disappear', async () => {
  await fixture({}, modernVKAudioPage({ dropRow: true }))
  const page = await app.firstWindow()
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 2,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })
  await page.evaluate(() => window.vkspot.pauseVKTrack())
})

test('2026 data-testid-less VK plays a deep track without ID via "Мои треки" search without touching "Все треки"', async () => {
  const html = currentVKAudioPage({ total: 800, targetIndex: 705 })
  const landing = '<a role="tab" href="https://vk.ru/audios42?section=all">Моя музыка</a>'
  await fixture({}, html, landing)
  const page = await app.firstWindow()
  const play = () =>
    page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 706,
      }),
    )
  expect(await play()).toMatchObject({ ok: true, value: { playing: true } })

  const inspectView = () =>
    app.evaluate(async ({ webContents }) => {
      const view = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
      return view.executeJavaScript(
        '({ personal: window.__personalClicked, global: window.__globalClicked, recent: window.__recentClicked, headerSearch: window.__headerSearchTouched, miniBtn: document.querySelector("#mini-toggle")?.textContent, barBtn: document.querySelector("#bar-toggle")?.textContent })',
      )
    })

  expect(await inspectView()).toMatchObject({
    personal: ['42_706'],
    global: 0,
    recent: 0,
    headerSearch: false,
    miniBtn: 'Приостановить',
    barBtn: 'Пауза',
  })

  await page.evaluate(() => window.vkspot.pauseVKTrack())
  expect(await inspectView()).toMatchObject({
    personal: ['42_706'],
    global: 0,
    miniBtn: 'Воспроизвести',
    barBtn: 'Слушать',
  })

  expect(await play()).toMatchObject({ ok: true, value: { playing: true } })
  // Second play() fast-resumes the paused track on ?q= without reloading the SPA.
  expect(await inspectView()).toMatchObject({
    personal: ['42_706'],
    global: 0,
    recent: 0,
    headerSearch: false,
    miniBtn: 'Приостановить',
    barBtn: 'Пауза',
  })
  const tokenBeforeSwitch = await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    return view.executeJavaScript('({ token: window.__pageToken, resumed: window.__resumedCount })')
  })
  expect(tokenBeforeSwitch.resumed).toBe(1)

  // Switching to a different deep track reuses the warm ?q= search page without full reload.
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Fixture Artist',
        title: 'Song 650',
        duration: 223,
        position: 651,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })
  const tokenAfterSwitch = await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    return view.executeJavaScript(
      '({ token: window.__pageToken, personal: window.__personalClicked })',
    )
  })
  expect(tokenAfterSwitch.token).toBe(tokenBeforeSwitch.token)
  expect(tokenAfterSwitch.personal).toEqual(['42_706', '42_651'])
  await page.evaluate(() => window.vkspot.pauseVKTrack())
})

test('2026 data-testid-less VK never falls back to "Все треки" when the track is missing from personal library', async () => {
  const html = currentVKAudioPage({ total: 120, missing: true })
  const landing = '<a role="tab" href="https://vk.ru/audios42?section=all">Моя музыка</a>'
  await fixture({}, html, landing)
  const page = await app.firstWindow()
  const result = await page.evaluate(() =>
    window.vkspot.playVKTrack({
      artist: 'Synthetic Artist',
      title: 'Original (Live)',
      duration: 223,
    }),
  )
  const state = await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    return view.executeJavaScript(
      '({ personal: window.__personalClicked, global: window.__globalClicked, recent: window.__recentClicked })',
    )
  })
  expect(state).toEqual({ personal: [], global: 0, recent: 0 })
  expect(result).toMatchObject({
    ok: true,
    value: { playing: false, error: expect.stringContaining('не найдена в личной медиатеке') },
  })
})

test('2026 data-testid-less scroll fallback skips rows above shuffle and detects aria-disabled blocked tracks', async () => {
  const blockedHtml = currentVKAudioPage({
    total: 160,
    targetIndex: 112,
    blocked: true,
    hideSearch: true,
  })
  await fixture({}, blockedHtml)
  const page = await app.firstWindow()
  const blockedResult = await page.evaluate(() =>
    window.vkspot.playVKTrack({
      artist: 'Synthetic Artist',
      title: 'Original (Live)',
      duration: 223,
      position: 113,
    }),
  )
  expect(blockedResult).toMatchObject({
    ok: true,
    value: { playing: false, error: expect.stringContaining('недоступную') },
  })
  const state = await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    return view.executeJavaScript(
      '({ personal: window.__personalClicked, recent: window.__recentClicked })',
    )
  })
  expect(state).toEqual({ personal: [], recent: 0 })

  const playableHtml = currentVKAudioPage({
    total: 160,
    targetIndex: 112,
    blocked: false,
    hideSearch: true,
  })
  await fixture({}, playableHtml)
  await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    await view.loadURL('https://vk.ru/audios42?section=all')
  })
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 113,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })
  await page.evaluate(() => window.vkspot.pauseVKTrack())
})

test('inspector VK volume slider persists across tracks, updates VK DOM volume, and mutes cleanly', async () => {
  await mkdir('.local/evidence/e2e', { recursive: true })
  const html = currentVKAudioPage({ total: 20, targetIndex: 5 })
  const landing = '<a role="tab" href="https://vk.ru/audios42?section=all">Моя музыка</a>'
  await fixture({}, html, landing)
  const page = await app.firstWindow()
  await page.evaluate(() =>
    window.vkspot.importCollection({
      name: 'VK volume fixture',
      origin: 'Synthetic',
      completeness: { expected: 2, status: 'verified-count', message: 'Test only' },
      tracks: [
        { artist: 'Synthetic Artist', title: 'Original (Live)', duration: 223 },
        { artist: 'Fixture Artist', title: 'Song 1', duration: 223 },
      ],
    } as never),
  )
  await openLibrary(page)
  await page.getByRole('row', { name: 'Запись 1: Original (Live)', exact: true }).click()

  const inspector = page.locator('.inspector')
  const slider = inspector.getByLabel('Громкость VK', { exact: true })
  const muteBtn = inspector.getByRole('button', { name: 'Выключить звук VK', exact: true })
  await expect(slider).toBeVisible()
  await expect(slider).toHaveValue('80')
  await expect(muteBtn).toBeVisible()

  await slider.fill('35')
  await expect(slider).toHaveValue('35')
  await expect(inspector.locator('.audio-volume-value')).toHaveText('35%')

  await inspector.getByRole('button', { name: 'Слушать оригинал VK', exact: true }).click()
  await expect(inspector.getByRole('button', { name: 'Пауза VK', exact: true })).toBeVisible({
    timeout: 20000,
  })

  const viewState = () =>
    app.evaluate(async ({ webContents }) => {
      const view = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
      return {
        muted: view.isAudioMuted(),
        vkVolume: await view.executeJavaScript('window.__vkVolume'),
      }
    })

  await expect
    .poll(async () => {
      const state = await viewState()
      return state.muted === false && Math.abs(state.vkVolume - 35) <= 1
    })
    .toBe(true)

  await muteBtn.click()
  await expect(slider).toHaveValue('0')
  await expect(inspector.locator('.audio-volume-value')).toHaveText('0%')
  const unmuteBtn = inspector.getByRole('button', { name: 'Включить звук VK', exact: true })
  await expect(unmuteBtn).toBeVisible()
  await expect.poll(viewState).toEqual({ muted: true, vkVolume: 0 })

  await unmuteBtn.click()
  await expect(slider).toHaveValue('35')
  await expect(inspector.locator('.audio-volume-value')).toHaveText('35%')
  await expect
    .poll(async () => {
      const state = await viewState()
      return state.muted === false && Math.abs(state.vkVolume - 35) <= 1
    })
    .toBe(true)

  await inspector.screenshot({ path: '.local/evidence/e2e/vk-volume-light.png' })
  await page.evaluate(async () => {
    const res = await window.vkspot.state()
    if (res.ok) await window.vkspot.saveSettings({ ...res.value.settings, theme: 'dark' })
  })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await inspector.screenshot({
    path: '.local/evidence/e2e/vk-volume-dark.png',
    animations: 'disabled',
  })

  await page.getByRole('row', { name: 'Запись 2: Song 1', exact: true }).click()
  await expect(slider).toHaveValue('35')
  await expect(inspector.locator('.audio-volume-value')).toHaveText('35%')
})

test('countdown timer, hour-long duration, and adjacent seek bar protection for volume work reliably', async () => {
  await fixture(
    {},
    currentVKAudioPage({ total: 20, targetIndex: 5, countdown: true, seekSlider: true }),
  )
  const page = await app.firstWindow()
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 6,
        volume: 40,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })

  const state = await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    return view.executeJavaScript('({ vol: window.__vkVolume, seekTouched: window.__seekTouched })')
  })
  expect(state.seekTouched).toBe(false)
  expect(Math.abs(state.vol - 40)).toBeLessThanOrEqual(1)
  await page.evaluate(() => window.vkspot.pauseVKTrack())

  await fixture({}, currentVKAudioPage({ total: 20, targetIndex: 5, hourLong: true }))
  await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    await view.loadURL('https://vk.ru/audios42?section=all')
  })
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 3735,
        position: 6,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })
  await page.evaluate(() => window.vkspot.pauseVKTrack())
})

test('non-standard ad banner text waits out pre-roll and "Показать все" block=my_audios resolves deep track', async () => {
  await fixture(
    {},
    currentVKAudioPage({ total: 20, targetIndex: 5, adBannerText: 'Реклама · 0:15', adMs: 1200 }),
  )
  const page = await app.firstWindow()
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 6,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })
  await page.evaluate(() => window.vkspot.pauseVKTrack())

  const showAllHtml = currentVKAudioPage({ total: 800, targetIndex: 705, showAllBlock: true })
  await fixture({}, showAllHtml)
  await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    await view.loadURL('https://vk.ru/audios42?section=all')
  })
  expect(
    await page.evaluate(() =>
      window.vkspot.playVKTrack({
        artist: 'Synthetic Artist',
        title: 'Original (Live)',
        duration: 223,
        position: 706,
      }),
    ),
  ).toMatchObject({ ok: true, value: { playing: true } })
  const viewStats = await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    return view.executeJavaScript(
      '({ personal: window.__personalClicked, global: window.__globalClicked })',
    )
  })
  expect(viewStats).toEqual({ personal: ['42_706'], global: 0 })
  await page.evaluate(() => window.vkspot.pauseVKTrack())
})

test('fast same-track resume avoids re-search and playlist auto-advance stops VK and resets inspector UI', async () => {
  const html = currentVKAudioPage({ total: 20, targetIndex: 5, autoAdvanceMs: 1200 })
  const landing = '<a role="tab" href="https://vk.ru/audios42?section=all">Моя музыка</a>'
  await fixture({}, html, landing)
  const page = await app.firstWindow()
  await page.evaluate(() =>
    window.vkspot.importCollection({
      name: 'VK monitor fixture',
      origin: 'Synthetic',
      completeness: { expected: 1, status: 'verified-count', message: 'Test only' },
      tracks: [{ artist: 'Synthetic Artist', title: 'Original (Live)', duration: 223 }],
    } as never),
  )
  await openLibrary(page)
  await page.getByRole('row', { name: 'Запись 1: Original (Live)', exact: true }).click()
  const inspector = page.locator('.inspector')

  await inspector.getByRole('button', { name: 'Слушать оригинал VK', exact: true }).click()
  await expect(inspector.getByRole('button', { name: 'Пауза VK', exact: true })).toBeVisible({
    timeout: 20000,
  })
  // After autoAdvanceMs, the monitor detects VK switched to Song 0 and automatically pauses & resets UI.
  await expect(
    inspector.getByRole('button', { name: 'Слушать оригинал VK', exact: true }),
  ).toBeVisible({ timeout: 10000 })

  // Now test fast resume without autoAdvance.
  await fixture({}, currentVKAudioPage({ total: 20, targetIndex: 5 }))
  await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    await view.loadURL('https://vk.ru/audios42?section=all')
  })
  await inspector.getByRole('button', { name: 'Слушать оригинал VK', exact: true }).click()
  await expect(inspector.getByRole('button', { name: 'Пауза VK', exact: true })).toBeVisible({
    timeout: 20000,
  })
  await inspector.getByRole('button', { name: 'Пауза VK', exact: true }).click()
  await expect(
    inspector.getByRole('button', { name: 'Слушать оригинал VK', exact: true }),
  ).toBeVisible()
  await inspector.getByRole('button', { name: 'Слушать оригинал VK', exact: true }).click()
  await expect(inspector.getByRole('button', { name: 'Пауза VK', exact: true })).toBeVisible({
    timeout: 20000,
  })
  const resumeState = await app.evaluate(async ({ webContents }) => {
    const view = webContents
      .getAllWebContents()
      .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
    return view.executeJavaScript(
      '({ resumed: window.__resumedCount, clicks: window.__personalClicked.length })',
    )
  })
  expect(resumeState).toEqual({ resumed: 1, clicks: 1 })
  await inspector.getByRole('button', { name: 'Пауза VK', exact: true }).click()
})

test('VK seek works across VKUI thumb, percent slider with countdown, custom progress bar, and cover-art bar', async () => {
  const html = currentVKAudioPage({
    total: 20,
    targetIndex: 5,
    seekSlider: 'vkui-thumb',
    coverLink: true,
  })
  const landing = '<a role="tab" href="https://vk.ru/audios42?section=all">Моя музыка</a>'
  await fixture({}, html, landing)
  const page = await app.firstWindow()
  await page.evaluate(() =>
    window.vkspot.importCollection({
      name: 'VK seek fixture',
      origin: 'Synthetic',
      completeness: { expected: 1, status: 'verified-count', message: 'Test only' },
      tracks: [{ artist: 'Synthetic Artist', title: 'Original (Live)', duration: 223 }],
    } as never),
  )
  await openLibrary(page)
  await page.getByRole('row', { name: 'Запись 1: Original (Live)', exact: true }).click()
  const inspector = page.locator('.inspector')

  await inspector.getByRole('button', { name: 'Слушать оригинал VK', exact: true }).click()
  await expect(inspector.getByRole('button', { name: 'Пауза VK', exact: true })).toBeVisible({
    timeout: 20000,
  })

  const progressSlider = inspector.getByLabel('Позиция воспроизведения VK', { exact: true })
  await expect(progressSlider).toBeVisible()
  await progressSlider.fill('110')

  const readSeek = () =>
    app.evaluate(async ({ webContents }) => {
      const view = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
      return view.executeJavaScript(
        '({ touched: window.__seekTouched, target: window.__seekTargetSec })',
      )
    })

  await expect.poll(async () => (await readSeek()).touched).toBe(true)
  const vkuiSeek = await readSeek()
  expect(vkuiSeek.target).toBeGreaterThanOrEqual(105)
  expect(vkuiSeek.target).toBeLessThanOrEqual(115)
  // Monitor ticks must keep elapsed forward of the seeked position rather than snapping back to 0.
  await page.waitForTimeout(1200)
  expect(Number(await progressSlider.inputValue())).toBeGreaterThanOrEqual(108)
  await inspector.getByRole('button', { name: 'Пауза VK', exact: true }).click()

  // Percent slider (aria-valuemax="100") + countdown timer + custom non-ARIA progress bar.
  for (const variant of ['percent', 'custom-bar'] as const) {
    await fixture(
      {},
      currentVKAudioPage({
        total: 20,
        targetIndex: 5,
        countdown: variant === 'percent',
        seekSlider: variant,
        coverLink: true,
      }),
    )
    await app.evaluate(async ({ webContents }) => {
      const view = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('https://vk.ru/audios42'))!
      await view.loadURL('https://vk.ru/audios42?section=all')
    })
    expect(
      await page.evaluate(() =>
        window.vkspot.playVKTrack({
          artist: 'Synthetic Artist',
          title: 'Original (Live)',
          duration: 223,
          position: 6,
        }),
      ),
    ).toMatchObject({ ok: true, value: { playing: true } })
    const res = await page.evaluate(() => window.vkspot.seekVKTrack(90))
    expect(res).toMatchObject({ ok: true, value: { ok: true, elapsed: 90 } })
    const seekInfo = await readSeek()
    expect(seekInfo.touched).toBe(true)
    expect(seekInfo.target).toBeGreaterThanOrEqual(85)
    expect(seekInfo.target).toBeLessThanOrEqual(95)
    await page.evaluate(() => window.vkspot.pauseVKTrack())
  }
})
