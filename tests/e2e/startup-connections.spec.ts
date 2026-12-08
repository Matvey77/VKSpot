import { expect, test, type ElectronApplication } from '@playwright/test'
import { access, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { modernVKPage } from '../fixtures/vk-pages'
import { connectMockSpotifyApi, getAppState, updateAppSettings } from './mocks'
import { setWindowContentSize, withTestApp } from './support'

async function mockSpotifyWeb(
  app: ElectronApplication,
  mode: 'ok' | 'offline' | 'geo',
): Promise<void> {
  await app.evaluate(async ({ session }, currentMode) => {
    const network = session.fromPartition('persist:vkspot-spotify-browser')
    if (network.protocol.isProtocolHandled('https')) await network.protocol.unhandle('https')
    await network.protocol.handle('https', (request) => {
      const url = new URL(request.url)
      if (url.hostname !== 'open.spotify.com') return new Response('', { status: 404 })
      if (currentMode === 'offline') return Response.error()
      if (currentMode === 'geo') return new Response('', { status: 403 })
      return new Response('<html><body>OK</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    })
  }, mode)
}

async function mockVK(
  app: ElectronApplication,
  mode: 'connected' | 'sign-in',
  libraryHtml: string,
): Promise<void> {
  await app.evaluate(
    async ({ session }, { currentMode, html }) => {
      const protocol = session.fromPartition('persist:vkspot-vk').protocol
      if (protocol.isProtocolHandled('https')) await protocol.unhandle('https')
      await protocol.handle('https', (request) => {
        const url = new URL(request.url)
        if (currentMode === 'sign-in' && url.hostname === 'vk.com') {
          return Response.redirect('https://id.vk.ru/login')
        }
        const body =
          currentMode === 'sign-in'
            ? '<!doctype html><form action="/login"><input type="password" /></form>'
            : url.hostname === 'vk.com'
              ? '<a href="https://vk.ru/audios42?section=all">Моя музыка</a>'
              : html
        return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      })
    },
    { currentMode: mode, html: libraryHtml },
  )
}

test('manual Spotify connection check reports reachable site, verified API, expired session and network errors', async () => {
  await withTestApp('vkspot-check-spotify-', async ({ app }) => {
    const page = await app.firstWindow()
    await mockSpotifyWeb(app, 'ok')
    await page.getByRole('button', { name: 'Подключения', exact: true }).click()

    const spotifySection = page
      .locator('.connection-section')
      .filter({ has: page.getByRole('heading', { name: 'Spotify', exact: true }) })
    const checkButton = spotifySection.getByRole('button', {
      name: 'Проверить подключение',
      exact: true,
    })

    await checkButton.click()
    await expect(spotifySection.locator('.status-badge')).toHaveText('Сайт доступен')
    await expect(spotifySection.locator('time')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Spotify: Через сайт', exact: true }),
    ).toBeVisible()
    await expect(page.locator('.startup-connection-warning')).toHaveCount(0)
    await mkdir(join(process.cwd(), '.local/evidence/e2e'), { recursive: true })
    await page.screenshot({
      path: '.local/evidence/e2e/connections-spotify-reachable.png',
      animations: 'disabled',
    })

    await mockSpotifyWeb(app, 'geo')
    await checkButton.click()
    await expect(spotifySection.locator('.status-badge')).toHaveText('Ошибка соединения')
    await expect(
      page.getByRole('button', { name: 'Spotify: Нет связи', exact: true }),
    ).toBeVisible()

    await mockSpotifyWeb(app, 'ok')
    await connectMockSpotifyApi(app, {
      userId: 'synthetic-check-user',
      displayName: 'Check Listener',
    })
    await checkButton.click()
    await expect(spotifySection.locator('.status-badge')).toHaveText('Подключён (Check Listener)')
    await expect(
      page.getByRole('button', { name: 'Spotify: Check Listener', exact: true }),
    ).toBeVisible()

    await app.evaluate(async ({ session }) => {
      const apiSession = session.fromPartition('vkspot-spotify-api')
      if (apiSession.protocol.isProtocolHandled('https'))
        await apiSession.protocol.unhandle('https')
      await apiSession.protocol.handle('https', () =>
        Response.json({ error: { status: 401, message: 'Invalid access token' } }, { status: 401 }),
      )
    })
    await checkButton.click()
    await expect(spotifySection.locator('.status-badge')).toHaveText('Сессия истекла')
    await expect(
      page.getByRole('button', { name: 'Spotify: Нужен вход', exact: true }),
    ).toBeVisible()
  })
})

test('startup connection checks surface broken proxy warning banner and can be disabled in Settings', async () => {
  test.setTimeout(45000)
  await withTestApp('vkspot-startup-checks-', async (ctx) => {
    let page = await ctx.app.firstWindow()
    await updateAppSettings(page, {
      spotifyProxy: 'http://127.0.0.1:1',
      useProxyForVK: true,
      vkProxy: 'http://127.0.0.1:1',
      checkConnectionsOnStartup: true,
    })

    const app = await ctx.relaunch({ VKSPOT_STARTUP_CHECKS: '1' })
    page = await app.firstWindow()

    await expect(page.getByRole('button', { name: 'Spotify: Нет связи', exact: true })).toBeVisible(
      {
        timeout: 15000,
      },
    )
    await expect(page.getByRole('button', { name: 'VK: Нет связи', exact: true })).toBeVisible({
      timeout: 15000,
    })

    const banner = page.locator('.startup-connection-warning')
    await expect(banner).toBeVisible()
    await expect(banner).toContainText('Нет связи с VK и Spotify')
    await mkdir(join(process.cwd(), '.local/evidence/e2e'), { recursive: true })
    await page.screenshot({
      path: '.local/evidence/e2e/startup-warning-desktop.png',
      animations: 'disabled',
    })

    await setWindowContentSize(app, 940, 640)
    await page.screenshot({
      path: '.local/evidence/e2e/startup-warning-compact.png',
      animations: 'disabled',
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)

    await banner.getByRole('button', { name: /Открыть подключения/ }).click()
    await expect(page.getByRole('heading', { name: 'Подключения', exact: true })).toBeVisible()
    await expect(
      banner.getByRole('button', { name: 'Повторить проверку', exact: true }),
    ).toBeVisible()

    // Automatic startup check must not write entries to VK playback diagnostics.
    const reportPath = join(ctx.directory, 'diagnostics', 'vk', 'latest-report.json')
    await expect(access(reportPath)).rejects.toThrow()

    await banner.getByRole('button', { name: 'Скрыть предупреждение', exact: true }).click()
    await expect(banner).toHaveCount(0)

    await page.getByRole('button', { name: 'Настройки', exact: true }).click()
    await page.getByRole('tab', { name: 'Запуск', exact: true }).click()
    await setWindowContentSize(app, 1440, 920)
    await page.screenshot({
      path: '.local/evidence/e2e/settings-startup.png',
      animations: 'disabled',
    })
    const toggle = page.getByRole('checkbox', {
      name: 'Проверять подключения VK и Spotify при запуске',
      exact: true,
    })
    await expect(toggle).toBeChecked()
    await toggle.uncheck()
    await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click()
    await expect(
      page.getByRole('button', { name: 'Сохранить настройки', exact: true }),
    ).toBeDisabled()

    const disabledApp = await ctx.relaunch({ VKSPOT_STARTUP_CHECKS: '1' })
    page = await disabledApp.firstWindow()
    await page.waitForTimeout(400)
    const state = await getAppState(page)
    expect(state.settings.checkConnectionsOnStartup).toBe(false)
    expect(state.vk?.state).toBe('unknown')
    expect(state.spotify.web?.state).toBe('unknown')
    await expect(page.locator('.startup-connection-warning')).toHaveCount(0)
  })
})

test('VK marks sign-in as an expired session only after a previously verified VK connection', async () => {
  test.setTimeout(45000)
  await withTestApp('vkspot-vk-expired-', async (ctx) => {
    let page = await ctx.app.firstWindow()
    const library = modernVKPage({ total: 3 })
    await mockVK(ctx.app, 'sign-in', library)

    const initialCheck = await page.evaluate(() => window.vkspot.checkVKConnection())
    expect(initialCheck.ok).toBe(true)
    if (initialCheck.ok) {
      expect(initialCheck.value.state).toBe('sign-in')
      expect(initialCheck.value.sessionExpired).toBeUndefined()
    }

    await mockVK(ctx.app, 'connected', library)
    const connectedCheck = await page.evaluate(() => window.vkspot.checkVKConnection())
    expect(connectedCheck.ok).toBe(true)
    if (connectedCheck.ok) {
      expect(connectedCheck.value.state).toBe('connected')
    }

    const restarted = await ctx.relaunch()
    page = await restarted.firstWindow()
    await mockVK(restarted, 'sign-in', library)
    const expiredCheck = await page.evaluate(() => window.vkspot.checkVKConnection())
    expect(expiredCheck.ok).toBe(true)
    if (expiredCheck.ok) {
      expect(expiredCheck.value.state).toBe('sign-in')
      expect(expiredCheck.value.sessionExpired).toBe(true)
      expect(expiredCheck.value.message).toContain('Сессия VK истекла')
    }

    await page.evaluate(() => window.vkspot.clearVK())
    const afterClear = await page.evaluate(() => window.vkspot.checkVKConnection())
    expect(afterClear.ok).toBe(true)
    if (afterClear.ok) {
      expect(afterClear.value.state).toBe('sign-in')
      expect(afterClear.value.sessionExpired).toBeUndefined()
    }
  })
})
