import { expect, test, type ElectronApplication } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { silentWav, vkAudioPage } from '../fixtures/vk-audio-page'
import { withTestApp } from './support'

const original = {
  artist: 'Synthetic Artist',
  title: 'Original (Live)',
  duration: 223,
  position: 3,
}

async function serveVK(app: ElectronApplication, html: string, mode = 'library') {
  await app.evaluate(
    ({ session }, { html, wav, mode }) => {
      const protocol = session.fromPartition('persist:vkspot-vk').protocol
      if (protocol.isProtocolHandled('https')) protocol.unhandle('https')
      return protocol.handle('https', (request) => {
        const url = new URL(request.url)
        if (mode === 'offline') return Response.error()
        if (mode === 'login' && url.hostname === 'vk.com') {
          return Response.redirect('https://id.vk.ru/login')
        }
        if (url.pathname === '/vkspot-fixture.wav') {
          return new Response(new Uint8Array(wav), { headers: { 'content-type': 'audio/wav' } })
        }
        const body =
          mode === 'login'
            ? '<form action="/login"><input type="password" aria-label="Пароль"></form>'
            : url.hostname === 'vk.com'
              ? '<a href="https://vk.ru/audios42?section=all">Моя музыка</a>'
              : html
        return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      })
    },
    { html, wav: Array.from(silentWav()), mode },
  )
}

async function readPlayer(app: ElectronApplication): Promise<{ time: number; paused: boolean }> {
  return app.evaluate(({ BrowserWindow }) => {
    const player = BrowserWindow.getAllWindows().find((win) => win.title === 'VKSpot — аудио VK')!
    return player.webContents.mainFrame.executeJavaScript(
      '({ time: document.querySelector("audio").currentTime, paused: document.querySelector("audio").paused })',
    ) as Promise<{ time: number; paused: boolean }>
  })
}

test('a late personal list can play on the first attempt through a partial player panel', async () => {
  await withTestApp('vkspot-late-library-', async ({ app }) => {
    const html = vkAudioPage({ total: 6, target: 2, missing: true })
      .replace('height:600px', 'height:140px')
      .replace(
        '</script>',
        `
      list.setAttribute('aria-busy','true');
      setTimeout(() => {
        const replacement = viewport.cloneNode(false);
        viewport.replaceWith(replacement);
        replacement.append(list);
        list.style.position = 'relative';
        config.missing = false;
        render();
        list.setAttribute('aria-busy','false');
      }, 10000);
      </script>
      <span data-testid="AudioPlayerBlock_AudioTitle">Original (Live)</span>
      <button id="transport" data-testid="TopAudioPlayer_TogglePlayAction">Play</button>
      <script>
      audio.addEventListener('play', () => { document.querySelector('#transport').textContent = 'Pause'; });
      audio.addEventListener('pause', () => { document.querySelector('#transport').textContent = 'Play'; });
      </script>`,
      )
    await serveVK(app, html)
    const page = await app.firstWindow()
    const result = await page.evaluate((track) => window.vkspot.playVKTrack(track), original)
    expect(result).toMatchObject({ ok: true, value: { playing: true } })
    await expect
      .poll(async () => (await readPlayer(app)).time, { timeout: 8000 })
      .toBeGreaterThan(5)
    expect(await readPlayer(app)).toMatchObject({ paused: false })
    expect(await page.evaluate(() => window.vkspot.state())).toMatchObject({
      ok: true,
      value: { vk: { state: 'connected' } },
    })
    expect(await page.evaluate(() => window.vkspot.checkVKConnection())).toMatchObject({
      ok: true,
      value: { state: 'connected' },
    })
    expect(await readPlayer(app)).toMatchObject({ paused: false })
    await page.evaluate(() => window.vkspot.pauseVKTrack())
    expect(await readPlayer(app)).toMatchObject({ paused: true })
  })
})

test('a VK report retains the failed search, opening VK, retry, and natural end after restart', async () => {
  await withTestApp('vkspot-report-', async ({ app, directory, relaunch }) => {
    const html = vkAudioPage({ total: 6, target: 2, missing: true }).replace(
      '</script>',
      `
      window.revealFixtureTrack = () => { config.missing = false; render(); };
      </script>`,
    )
    await serveVK(app, html)
    const page = await app.firstWindow()
    const play = () => page.evaluate((track) => window.vkspot.playVKTrack(track), original)
    expect(await play()).toMatchObject({
      ok: true,
      value: { playing: false, error: expect.stringContaining('не найдена') },
    })
    await page.evaluate(() => window.vkspot.openVK())
    await app.evaluate(({ BrowserWindow }) => {
      const player = BrowserWindow.getAllWindows().find((win) => win.title === 'VKSpot — аудио VK')!
      return player.webContents.mainFrame.executeJavaScript('window.revealFixtureTrack()')
    })
    expect(await play()).toMatchObject({ ok: true, value: { playing: true } })
    await app.evaluate(({ BrowserWindow }) => {
      const player = BrowserWindow.getAllWindows().find((win) => win.title === 'VKSpot — аудио VK')!
      return player.webContents.mainFrame.executeJavaScript(
        'document.querySelector("audio").playbackRate = 8',
      )
    })
    const readReport = () =>
      readFile(join(directory, 'diagnostics', 'vk', 'latest-report.json'), 'utf8')
    await expect.poll(readReport, { timeout: 10000 }).toContain('natural-end')
    const restarted = await relaunch()
    await restarted.firstWindow()
    const raw = await readReport()
    expect(raw).not.toContain('Synthetic Artist')
    expect(raw).not.toContain('Original (Live)')
    expect(raw).not.toContain('https://')
    const [first, opened, retry] = JSON.parse(raw).attempts
    expect(first.events.at(-1)).toMatchObject({
      event: 'stopped',
      evidence: { reason: 'not-found' },
    })
    expect(opened).toMatchObject({ previousPlay: first.id, events: [{ event: 'open-vk' }] })
    expect(retry).toMatchObject({
      previousPlay: first.id,
      events: expect.arrayContaining([
        expect.objectContaining({
          event: 'selected',
          evidence: expect.objectContaining({ match: 'metadata-position' }),
        }),
        expect.objectContaining({
          event: 'stopped',
          evidence: expect.objectContaining({ reason: 'natural-end', actor: 'vk' }),
        }),
      ]),
    })
  })
})

test('the VK connection action distinguishes sign-in from a network failure', async () => {
  await withTestApp('vkspot-check-vk-', async ({ app }) => {
    await serveVK(app, '', 'login')
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Подключения', exact: true }).click()
    const vk = page
      .locator('.connection-section')
      .filter({ has: page.getByRole('heading', { name: 'VK Музыка', exact: true }) })
    const check = vk.getByRole('button', { name: 'Проверить подключение', exact: true })
    await expect(
      vk.getByRole('button', { name: 'Открыть папку отчётов', exact: true }),
    ).toBeVisible()
    await check.click()
    await expect(vk.locator('.status-badge')).toHaveText('Требуется вход')
    await expect(vk.locator('time')).toBeVisible()
    await serveVK(app, '', 'offline')
    await check.click()
    await expect(vk.locator('.status-badge')).toHaveText('Ошибка соединения')
  })
})
