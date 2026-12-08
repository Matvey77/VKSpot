import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFile } from 'music-metadata'
import { rewriteMp3Id3v23 } from '../../src/core/id3v2'
import { getAppState, importSyntheticCollection, makeSpotifyCandidate } from './mocks'
import { openLibrary } from './navigation'
import { withTestApp } from './support'

/** Minimal valid MPEG-1 Layer III CBR frames (~1.05s duration at 40 frames * 26.12ms). */
function makeValidMp3Frames(frameCount = 40): Uint8Array {
  const frameSize = 417
  const buf = new Uint8Array(frameSize * frameCount)
  for (let i = 0; i < frameCount; i++) {
    const offset = i * frameSize
    buf[offset] = 0xff
    buf[offset + 1] = 0xfb
    buf[offset + 2] = 0x90
    buf[offset + 3] = 0x04
  }
  return buf
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

test('full 4-stage flow: review -> local folder batch match -> verify collection -> mixed Spotify transfer', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'vkspot-local-e2e-'))
  const sourceAudioDir = join(tempRoot, 'source-audio')
  const preparedParentDir = join(tempRoot, 'prepared-out')
  await mkdir(sourceAudioDir, { recursive: true })
  await mkdir(preparedParentDir, { recursive: true })

  // Track 1 (tagged Cyrillic MP3) and Track 3 (untagged filename-only MP3)
  const taggedMp3 = rewriteMp3Id3v23(makeValidMp3Frames(40), {
    artist: 'Альянс',
    title: 'На заре',
    album: 'Original Album',
  })
  const untaggedMp3 = makeValidMp3Frames(40)
  const taggedPath = join(sourceAudioDir, 'Alyans - Na Zare.mp3')
  const untaggedPath = join(sourceAudioDir, 'Rare Artist - Rare Mix.mp3')
  await writeFile(taggedPath, taggedMp3)
  await writeFile(untaggedPath, untaggedMp3)
  const taggedOriginalHash = sha256(taggedMp3)
  const untaggedOriginalHash = sha256(untaggedMp3)

  try {
    await withTestApp('vkspot-local-transfer-e2e-', async ({ app }) => {
      const page = await app.firstWindow()

      // Install stateful mock Spotify API supporting playlist create, add, snapshot, list, and PUT reorder.
      await app.evaluate(async ({ session, shell }) => {
        Reflect.set(globalThis, '__mockPlaylistItems', [] as string[])
        Reflect.set(globalThis, '__mockSnapshot', 1)
        const network = session.fromPartition('vkspot-spotify-api')
        try {
          await network.protocol.unhandle('https')
        } catch {
          /* Ignore */
        }
        await network.protocol.handle('https', async (request) => {
          const url = new URL(request.url)
          if (url.hostname === 'accounts.spotify.com') {
            return Response.json({
              access_token: 'synthetic',
              refresh_token: 'synthetic',
              expires_in: 3600,
            })
          }
          if (url.pathname === '/v1/me') {
            return Response.json({ id: 'e2e-user', display_name: 'E2E User' })
          }
          if (url.pathname === '/v1/me/playlists' && request.method === 'POST') {
            return Response.json({
              id: 'PL12345678901234567890',
              name: 'E2E Mixed',
            })
          }
          if (url.pathname === '/v1/playlists/PL12345678901234567890' && request.method === 'GET') {
            return Response.json({
              snapshot_id: `snap-${Reflect.get(globalThis, '__mockSnapshot') as number}`,
            })
          }
          if (url.pathname === '/v1/playlists/PL12345678901234567890/items') {
            const list = Reflect.get(globalThis, '__mockPlaylistItems') as string[]
            if (request.method === 'GET') {
              const offset = Number(url.searchParams.get('offset') ?? '0')
              const limit = Number(url.searchParams.get('limit') ?? '100')
              const slice = list.slice(offset, offset + limit)
              return Response.json({
                items: slice.map((uri) => ({ item: { uri } })),
                next: offset + slice.length < list.length ? 'next' : null,
              })
            }
            if (request.method === 'POST') {
              const body = (await request.json()) as { uris?: string[] }
              list.push(...(body.uris ?? []))
              return Response.json({ snapshot_id: 'snap-add' })
            }
            if (request.method === 'PUT') {
              const body = (await request.json()) as {
                range_start: number
                insert_before: number
                range_length?: number
              }
              const len = body.range_length ?? 1
              const moved = list.splice(body.range_start, len)
              list.splice(body.insert_before, 0, ...moved)
              const nextSnap = (Reflect.get(globalThis, '__mockSnapshot') as number) + 1
              Reflect.set(globalThis, '__mockSnapshot', nextSnap)
              return Response.json({ snapshot_id: `snap-${nextSnap}` })
            }
          }
          return new Response('', { status: 404 })
        })
        shell.openExternal = async (address) => {
          if (address.startsWith('https://accounts.spotify.com/authorize')) {
            const url = new URL(address)
            await fetch(
              'http://127.0.0.1:43823/callback?' +
                new URLSearchParams({
                  code: 'synthetic',
                  state: url.searchParams.get('state')!,
                }),
            )
          }
        }
      })

      // Connect mock Spotify API.
      await page.evaluate(async () => {
        const state = await window.vkspot.state()
        if (!state.ok) throw new Error(state.error)
        const saved = await window.vkspot.saveSettings({
          ...state.value.settings,
          clientId: 'a'.repeat(32),
        })
        if (!saved.ok) throw new Error(saved.error)
        const connected = await window.vkspot.connectSpotify()
        if (!connected.ok) throw new Error(connected.error)
      })

      // Import a 5-track collection:
      // #1 Local (tagged Cyrillic)
      // #2 Spotify catalog
      // #3 Local (untagged filename-only)
      // #4 Local repeat of #1
      // #5 Excluded
      const collection = await importSyntheticCollection(page, {
        name: 'Смешанный E2E',
        tracks: [
          { id: '1', artist: 'Альянс', title: 'На заре', duration: 1 },
          { id: '2', artist: 'Daft Punk', title: 'Around the World', duration: 240 },
          { id: '3', artist: 'Rare Artist', title: 'Rare Mix', duration: 1 },
          { id: '4', artist: 'Альянс', title: 'На заре', duration: 1 },
          { id: '5', artist: 'Skip', title: 'Excluded Song', duration: 120 },
        ],
      })

      const spTrack = makeSpotifyCandidate({
        uri: 'spotify:track:' + 'b'.repeat(22),
        title: 'Around the World',
        artists: ['Daft Punk'],
        duration: 240,
      })

      // Stage 1: Finish review decisions via API patch (Spotify, local-pending, excluded).
      await page.evaluate(
        async ({ colId, rows, track }) => {
          await window.vkspot.patchRows(colId, [rows[1].id], {
            destination: 'spotify',
            spotify: track,
          })
          await window.vkspot.patchRows(colId, [rows[0].id, rows[2].id, rows[3].id], {
            destination: 'unresolved',
            localPending: true,
          })
          await window.vkspot.patchRows(colId, [rows[4].id], { excluded: true })
        },
        { colId: collection.id, rows: collection.rows, track: spTrack },
      )

      // Open collection and advance from Stage 1 to Stage 2 («Локальные файлы»).
      await openLibrary(page)
      await page.getByRole('button', { name: /Локальные файлы \(3\)/ }).click()

      // Stage 2: Verify honest third-party notice is shown.
      await expect(
        page.getByText('выкачка треков из VK осуществляется сторонними инструментами', {
          exact: false,
        }),
      ).toBeVisible()

      // Stub folder picker to return sourceAudioDir, then scan.
      await app.evaluate(({ dialog }, folder) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
      }, sourceAudioDir)

      await page.getByRole('button', { name: 'Выбрать папку с файлами', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Привязать выбранные (3)' })).toBeVisible()
      await mkdir('.local/evidence/e2e', { recursive: true })
      await page.screenshot({ path: '.local/evidence/e2e/stage2-local-files.png' })
      await page.getByRole('button', { name: 'Привязать выбранные (3)' }).click()
      await expect(page.getByText('Все локальные записи закрыты')).toBeVisible()

      // Verify Undo reverts batch link cleanly and re-link works.
      await page.getByRole('button', { name: 'Отменить последнюю правку (Ctrl+Z)' }).click()
      await expect(page.getByRole('button', { name: 'Выбрать папку с файлами' })).toBeEnabled()
      await page.getByRole('button', { name: 'Пересканировать папку', exact: true }).click()
      await page.getByRole('button', { name: 'Привязать выбранные (3)' }).click()
      await expect(page.getByText('Все локальные записи закрыты')).toBeVisible()

      // Verify local preview protocol issues a valid vkspot-local:// URL.
      const previewToken = await page.evaluate(
        (p) => window.vkspot.requestLocalPreview(p),
        taggedPath,
      )
      expect(previewToken.ok).toBe(true)
      if (previewToken.ok) {
        expect(previewToken.value.url.startsWith('vkspot-local://audio/')).toBe(true)
      }

      // Advance to Stage 3 («Проверка готовой коллекции»).
      await page.getByRole('button', { name: 'Перейти к проверке коллекции' }).click()
      await expect(page.getByRole('heading', { name: /Проверка готовой коллекции/ })).toBeVisible()
      await expect(page.getByText('Повтор').first()).toBeVisible()
      await expect(page.getByText('Excluded Song')).toHaveCount(0)
      await page.screenshot({ path: '.local/evidence/e2e/stage3-verify-collection.png' })

      // Pick prepared output folder and start transfer -> Stage 4.
      await app.evaluate(({ dialog }, folder) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
      }, preparedParentDir)
      await page.getByRole('button', { name: 'Выбрать папку', exact: true }).click()
      await page.getByLabel('Название нового плейлиста в Spotify').fill('E2E Смешанный плейлист')
      await page.getByRole('button', { name: 'Подготовить копии и перенести' }).click()

      // Stage 4: Wait until catalog transfer finishes and waits for local files.
      await expect(page.getByText('Добавление локальных файлов в настольном Spotify')).toBeVisible()

      // Verify prepared folder on disk has real ID3v2.3 tags and originals were NOT modified!
      const stateAfterCatalog = await getAppState(page)
      const transferJob = stateAfterCatalog.jobs.find(
        (j) => j.collectionId === collection.id && j.kind === 'transfer',
      )!
      expect(transferJob.localBundleFolder).toBeTruthy()
      const albumTag = transferJob.localAlbumTag!
      expect(albumTag).toBe(`VKSpot-${collection.id.slice(0, 8)}`)

      const outFiles = (await readdir(transferJob.localBundleFolder!)).filter((f) =>
        f.endsWith('.mp3'),
      )
      expect(outFiles).toHaveLength(3)
      const parsedMeta = await Promise.all(
        outFiles.sort().map((file) => parseFile(join(transferJob.localBundleFolder!, file))),
      )
      expect(parsedMeta.map((m) => [m.common.artist, m.common.title, m.common.album])).toEqual([
        ['Альянс', 'На заре', albumTag],
        ['Rare Artist', 'Rare Mix', albumTag],
        ['Альянс', 'На заре', `${albumTag} #2`],
      ])
      expect(sha256(await readFile(taggedPath))).toBe(taggedOriginalHash)
      expect(sha256(await readFile(untaggedPath))).toBe(untaggedOriginalHash)

      // Live diff before adding local files -> 0 of 3.
      await page.getByRole('button', { name: 'Проверить плейлист', exact: true }).click()
      await expect(page.getByText('0 из 3')).toBeVisible()
      await expect(page.getByText('Не хватает в плейлисте: 3 записи')).toBeVisible()

      // Simulate user Ctrl+A adding the 3 local tracks to the end of the playlist (in scrambled order!).
      const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, '+')
      const localUri1 = `spotify:local:${enc('Альянс')}:${enc(albumTag)}:${enc('На заре')}:1`
      const localUri3 = `spotify:local:${enc('Rare Artist')}:${enc(albumTag)}:${enc('Rare Mix')}:1`
      const localUri4 = `spotify:local:${enc('Альянс')}:${enc(`${albumTag} #2`)}:${enc('На заре')}:1`

      await app.evaluate(
        (_electron, uris) => {
          const list = Reflect.get(globalThis, '__mockPlaylistItems') as string[]
          list.push(...uris)
        },
        [localUri4, localUri3, localUri1],
      )

      // Check diff -> 3 of 3 ready!
      await page.getByRole('button', { name: 'Проверить плейлист', exact: true }).click()
      await expect(page.getByText('3 из 3')).toBeVisible()

      // Run reconcileMixed -> verify exact VK order in mock Spotify playlist!
      await page.getByRole('button', { name: 'Расставить в исходном порядке VK' }).click()
      await expect(page.getByText('Перенос завершён и сверен')).toBeVisible()

      const finalPlaylist = await app.evaluate(
        () => Reflect.get(globalThis, '__mockPlaylistItems') as string[],
      )
      expect(finalPlaylist).toEqual([localUri1, spTrack.uri, localUri3, localUri4])

      await mkdir('.local/evidence/e2e', { recursive: true })
      await page.screenshot({ path: '.local/evidence/e2e/local-transfer-complete.png' })
    })
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
})
