import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { cleanupTestProfile, createTestProfile, launchTestApp } from './support'

test('desktop integration opens Spotify app and playlist URIs through the system', async () => {
  const directory = await createTestProfile('vkspot-platform-')
  const app = await launchTestApp(directory)
  try {
    const page = await app.firstWindow()
    const platform = await app.evaluate(() => process.platform)
    if (platform === 'linux') {
      expect(await app.evaluate(({ app }) => app.commandLine.hasSwitch('no-sandbox'))).toBe(false)
    }
    await page.getByRole('button', { name: 'Подключения', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Открыть Spotify', exact: true })).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Проверить окно Spotify', exact: true }),
    ).toHaveCount(0)
    await mkdir('.local/evidence/e2e', { recursive: true })
    await page.screenshot({ path: `.local/evidence/e2e/platform-${platform}.png` })

    const openedUrls: string[] = []
    await app.evaluate(({ shell }) => {
      Reflect.set(globalThis, '__openedSpotifyUrls', [])
      shell.openExternal = async (url: string) => {
        ;(Reflect.get(globalThis, '__openedSpotifyUrls') as string[]).push(url)
      }
    })
    const appResult = await page.evaluate(() => window.vkspot.openSpotifyDesktop())
    expect(appResult.ok).toBe(true)
    const playlistId = 'a'.repeat(22)
    const playlistResult = await page.evaluate(
      (id) => window.vkspot.openSpotifyDesktop(id),
      playlistId,
    )
    expect(playlistResult.ok).toBe(true)
    openedUrls.push(
      ...(await app.evaluate(() => Reflect.get(globalThis, '__openedSpotifyUrls') as string[])),
    )
    expect(openedUrls).toEqual(['spotify:', `spotify:playlist:${playlistId}`])
  } finally {
    await app.close()
    await cleanupTestProfile(directory, 'vkspot-platform-')
  }
})
