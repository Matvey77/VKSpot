import { app, BrowserWindow, dialog, shell } from 'electron'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { constants as fsConstants, createReadStream, promises as fs } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Store } from '../storage'
import type { WorkingPatchItem } from '../storage/collection-repository'
import { buildPreparedTagPlan, exportText, makePlan, parseImport } from '../../core/collection'
import { rewriteMp3Id3v23 } from '../../core/id3v2'
import { classifyLocalCompatibility } from '../../core/local-matching'
import {
  exportFormatSchema,
  type ImportPreview,
  type LocalFile,
  type LocalPreflightIssue,
  type LocalPreflightItem,
  type LocalPreflightReport,
  type PrepareLocalOptions,
  type PrepareLocalProgressEvent,
  type PreparedBundleResult,
  type PreparedLocalTag,
  type RepeatManualItem,
} from '../../shared/model'
import { detectFfmpeg, remuxM4aWithTags, transcodeToSpotifyMp3 } from './ffmpeg'

const uuid = z.string().uuid()
const MAX_IMPORT_BYTES = 100 * 1024 * 1024
const SPOTIFY_PLAYLIST_ID_RE = /^[A-Za-z0-9]{22}$/
const ALLOWED_EXTERNAL_HOSTS = new Set([
  'open.spotify.com',
  'developer.spotify.com',
  'support.spotify.com',
  'vk.com',
  'vk.ru',
  'accounts.spotify.com',
  'bandcamp.com',
  'soundcloud.com',
  'www.beatport.com',
])

async function writeFileAtomically(filePath: string, content: string | Uint8Array): Promise<void> {
  const tempPath = join(
    dirname(filePath),
    `.${basename(filePath)}.tmp-${process.pid}-${randomUUID()}`,
  )
  try {
    if (typeof content === 'string') {
      await fs.writeFile(tempPath, content, 'utf8')
    } else {
      await fs.writeFile(tempPath, content)
    }
    await fs.rename(tempPath, filePath)
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}

export async function computeFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

export const localExtensions = new Set([
  '.mp3',
  '.m4a',
  '.aac',
  '.flac',
  '.wav',
  '.ogg',
  '.opus',
  '.aiff',
  '.wma',
])

export function resolveResource(path: string): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'scripts', path)
    : join(app.getAppPath(), 'resources', 'scripts', path)
}

export function openExternalSafely(url: unknown): Promise<void> {
  const value = z.string().url().parse(url)
  const parsed = new URL(value)
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    !ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname)
  ) {
    throw new Error('Эта внешняя ссылка не разрешена.')
  }
  return shell.openExternal(parsed.href)
}

export async function openSpotifyDesktop(playlistId?: unknown): Promise<void> {
  const id = z.string().regex(SPOTIFY_PLAYLIST_ID_RE).optional().parse(playlistId)
  const target = id ? `spotify:playlist:${id}` : 'spotify:'
  try {
    await shell.openExternal(target)
  } catch (error) {
    throw new Error('Не удалось открыть настольный Spotify. Установи приложение Spotify.', {
      cause: error,
    })
  }
}

function rememberPreparedFolder(store: Store, folderPath: string): void {
  const normalized = resolve(folderPath)
  const previous = store.value<string[]>('preparedLocalFolders', [])
  const next = [normalized, ...previous.filter((item) => item !== normalized)].slice(0, 50)
  store.setValue('preparedLocalFolders', next)
}

export async function openPreparedFolder(store: Store, folderPath: unknown): Promise<void> {
  const raw = z.string().min(1).max(4096).parse(folderPath)
  const target = resolve(raw)
  const knownFolders = new Set<string>(
    store.value<string[]>('preparedLocalFolders', []).map((item) => resolve(item)),
  )
  for (const job of store.jobSummaries()) {
    if (job.localBundleFolder) knownFolders.add(resolve(job.localBundleFolder))
  }
  if (!knownFolders.has(target)) {
    throw new Error('Можно открыть только папку копий, созданную VKSpot.')
  }
  const stat = await fs.lstat(target).catch(() => null)
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('Подготовленная папка не найдена на диске.')
  }
  const errorMessage = await shell.openPath(target)
  if (errorMessage) {
    throw new Error('Не удалось открыть папку в проводнике.')
  }
}

export async function pickFolderDialog(
  main: BrowserWindow,
  title?: unknown,
): Promise<string | null> {
  const safeTitle = z.string().max(200).optional().parse(title)
  const choice = await dialog.showOpenDialog(main, {
    title: safeTitle || 'Выбери папку',
    properties: ['openDirectory', 'createDirectory'],
  })
  if (choice.canceled || !choice.filePaths[0]) return null
  return choice.filePaths[0]
}

export async function previewImportDialog(main: BrowserWindow): Promise<ImportPreview | null> {
  const { canceled, filePaths } = await dialog.showOpenDialog(main, {
    title: 'Импортировать список или архив',
    properties: ['openFile'],
    filters: [{ name: 'Список музыки', extensions: ['json', 'csv', 'txt'] }],
  })
  if (canceled) return null
  const filePath = filePaths[0]
  const stat = await fs.stat(filePath)
  if (!stat.isFile()) {
    throw new Error('Выбери обычный файл для импорта.')
  }
  if (stat.size > MAX_IMPORT_BYTES) {
    throw new Error('Файл слишком большой для импорта (максимум 100 МБ).')
  }
  return parseImport(
    await fs.readFile(filePath, 'utf8'),
    extname(filePath),
    basename(filePath, extname(filePath)),
  )
}

export async function exportCollectionDialog(
  main: BrowserWindow,
  store: Store,
  id: unknown,
  format: unknown,
): Promise<string | null> {
  const collection = store.get(uuid.parse(id))
  const f = exportFormatSchema.parse(format)
  const text = exportText(collection, f)
  const extension =
    f === 'csv' || f === 'local-pending-csv'
      ? 'csv'
      : f === 'm3u8'
        ? 'm3u8'
        : f === 'local-pending-txt'
          ? 'txt'
          : 'json'
  const result = await dialog.showSaveDialog(main, {
    defaultPath: `${collection.name.replace(/[<>:"/\\|?*]/g, '_')}-${f}.${extension}`,
    filters: [{ name: 'VKSpot', extensions: [extension] }],
  })
  if (result.canceled || !result.filePath) return null
  await writeFileAtomically(result.filePath, text)
  return result.filePath
}

export async function inspectLocalFile(filePath: string): Promise<LocalFile> {
  const stat = await fs.lstat(filePath)
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('Выбери обычный аудиофайл, а не символическую ссылку или папку.')
  }
  const ext = extname(filePath).toLowerCase()
  if (!localExtensions.has(ext)) {
    throw new Error('Выбери аудиофайл поддерживаемого формата.')
  }
  const parseAudioMetadata = async () => {
    const { parseFile } = await import('music-metadata')
    return parseFile(filePath, { skipCovers: true })
  }
  const [metadata, sha256] = await Promise.all([parseAudioMetadata(), computeFileSha256(filePath)])
  const artist = metadata.common.artist ?? ''
  const title = metadata.common.title ?? ''
  const album = metadata.common.album ?? ''
  const codec = metadata.format.codec ?? metadata.format.container ?? ''
  const container = metadata.format.container ?? ''
  const lossless = Boolean(metadata.format.lossless)
  return {
    path: filePath,
    sha256,
    artist,
    title,
    album,
    duration: metadata.format.duration ?? null,
    codec,
    container,
    lossless,
    bitrate: metadata.format.bitrate ?? null,
    size: stat.size,
    compatibility: classifyLocalCompatibility({ ext, codec, lossless, artist, title }),
  }
}

export async function linkFileDialog(
  main: BrowserWindow,
  store: Store,
  id: unknown,
  rowId: unknown,
): Promise<void> {
  const collectionId = uuid.parse(id)
  const entryId = uuid.parse(rowId)
  try {
    store.row(collectionId, entryId)
  } catch {
    throw new Error('Запись не найдена.')
  }
  const result = await dialog.showOpenDialog(main, {
    properties: ['openFile'],
    filters: [{ name: 'Аудио', extensions: [...localExtensions].map((s) => s.slice(1)) }],
  })
  if (result.canceled) return
  const local = await inspectLocalFile(result.filePaths[0])
  store.patch(collectionId, [entryId], {
    local,
    destination: 'local',
    localPending: false,
    reviewDeferred: false,
  })
}

export async function inspectLocalPreflight(
  store: Store,
  collectionId: unknown,
): Promise<LocalPreflightReport> {
  const collection = store.get(uuid.parse(collectionId))
  const localRows = collection.rows.filter(
    (r) => !r.working.excluded && r.working.destination === 'local' && r.working.local,
  )
  const ffmpeg = await detectFfmpeg(store.settings().ffmpegPath)
  const items = new Array<LocalPreflightItem>(localRows.length)
  const duplicateKeys = new Map<string, number>()

  for (const row of localRows) {
    const key = `${row.working.artist.trim().toLowerCase()}\u0000${row.working.title.trim().toLowerCase()}`
    duplicateKeys.set(key, (duplicateKeys.get(key) ?? 0) + 1)
  }

  let nextIndex = 0
  const concurrency = Math.min(4, Math.max(1, localRows.length))
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (;;) {
        const index = nextIndex++
        if (index >= localRows.length) return
        const row = localRows[index]
        const file = row.working.local!
        const ext = extname(file.path).toLowerCase()
        const compatibility =
          file.compatibility ??
          classifyLocalCompatibility({
            ext,
            codec: file.codec,
            lossless: file.lossless,
            artist: file.artist,
            title: file.title,
          })
        const issues: LocalPreflightIssue[] = []
        let message = 'Готов для Spotify.'
        try {
          const stat = await fs.lstat(file.path)
          if (stat.isSymbolicLink() || !stat.isFile()) {
            issues.push('not-regular-file')
            message = 'Файл является символической ссылкой или папкой. Привяжи обычный файл.'
          } else {
            const actualHash = await computeFileSha256(file.path)
            if (actualHash !== file.sha256) {
              issues.push('hash-changed')
              message = 'Файл изменился после привязки. Обнови хеш или привяжи файл заново.'
            }
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            issues.push('missing-file')
            message = 'Файл не найден по сохранённому пути. Привяжи его заново.'
          } else {
            issues.push('not-regular-file')
            message = 'Не удалось прочитать локальный файл.'
          }
        }

        if (compatibility === 'needs-transcode') {
          issues.push('unsupported-format')
          if (issues.length === 1) {
            message =
              'Spotify Local Files не поддерживает этот формат. Потребуется конвертация копии в MP3.'
          }
        } else if (compatibility === 'needs-tags') {
          issues.push('missing-tags')
          if (issues.length === 1) {
            message = 'В M4A не заполнены встроенные теги. Обновим их в копии при наличии ffmpeg.'
          }
        }

        items[index] = {
          rowId: row.id,
          position: row.position,
          artist: row.working.artist,
          title: row.working.title,
          version: row.working.version,
          path: file.path,
          ext,
          codec: file.codec,
          compatibility,
          issues,
          message,
        }
      }
    }),
  )

  let readyCount = 0
  let needsTranscodeCount = 0
  let needsTagsCount = 0
  let missingCount = 0
  let hashChangedCount = 0
  let blockingCount = 0

  for (const item of items) {
    const missing = item.issues.includes('missing-file') || item.issues.includes('not-regular-file')
    const hashChanged = item.issues.includes('hash-changed')
    if (missing) missingCount++
    if (hashChanged) hashChangedCount++
    if (missing || hashChanged) blockingCount++
    if (item.compatibility === 'needs-transcode') needsTranscodeCount++
    else if (item.compatibility === 'needs-tags') needsTagsCount++
    else if (!missing && !hashChanged) readyCount++
  }

  let duplicateCount = 0
  for (const count of duplicateKeys.values()) {
    if (count > 1) duplicateCount += count - 1
  }

  return {
    totalLocal: localRows.length,
    readyCount,
    needsTranscodeCount,
    needsTagsCount,
    missingCount,
    hashChangedCount,
    duplicateCount,
    ffmpeg,
    items,
    blockingCount,
  }
}

export async function refreshLocalHashes(
  store: Store,
  collectionId: unknown,
  rowIds: unknown,
): Promise<number> {
  const id = uuid.parse(collectionId)
  const ids = z.array(uuid).min(1).max(20_000).parse(rowIds)
  const patches: WorkingPatchItem[] = []
  for (const rowId of ids) {
    const row = store.row(id, rowId)
    if (row.working.destination !== 'local' || !row.working.local) continue
    const updated = await inspectLocalFile(row.working.local.path)
    patches.push({ id: rowId, patch: { local: updated } })
  }
  if (patches.length) {
    store.patchMany(id, patches, true)
  }
  return patches.length
}

export async function prepareLocalBundle(
  main: BrowserWindow,
  store: Store,
  id: unknown,
  options: PrepareLocalOptions = {},
  onProgress?: (progress: PrepareLocalProgressEvent | null) => void,
): Promise<PreparedBundleResult | null> {
  const collection = store.get(uuid.parse(id))
  const plan = makePlan(collection)
  const local = plan.filter((p) => p.destination === 'local' && p.local)
  if (!local.length) throw new Error('В плане нет локальных файлов.')

  let parentDir = options.targetParentDir?.trim() || ''
  if (!parentDir) {
    const choice = await dialog.showOpenDialog(main, {
      title: 'Папка для копии локальных файлов',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (choice.canceled || !choice.filePaths[0]) return null
    parentDir = choice.filePaths[0]
  } else {
    const stat = await fs.lstat(parentDir).catch(() => null)
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('Выбранная папка для копий недоступна. Выбери другую папку.')
    }
  }

  const writeTags = options.writeTags !== false
  const transcodeUnsupported = Boolean(options.transcodeUnsupported)
  const { albumTag, tagsByRowId } = buildPreparedTagPlan(local, collection.id)

  const needsFfmpegCheck = local.some((item) => {
    const ext = extname(item.local!.path).toLowerCase()
    const compatibility =
      item.local!.compatibility ??
      classifyLocalCompatibility({
        ext,
        codec: item.local!.codec,
        lossless: item.local!.lossless,
        artist: item.local!.artist,
        title: item.local!.title,
      })
    return compatibility !== 'ready' || (ext === '.m4a' && writeTags)
  })
  const ffmpeg = needsFfmpegCheck ? await detectFfmpeg(store.settings().ffmpegPath) : null

  const folder = join(parentDir, `VKSpot-${collection.id.slice(0, 8)}`)
  await fs.mkdir(folder, { recursive: true })

  const manifest = new Array<
    (typeof local)[number] & { preparedPath: string; prepared: PreparedLocalTag }
  >(local.length)
  const preparedByRowId: Record<string, PreparedLocalTag> = {}
  const untouchedM4aCounts = new Map<
    string,
    { position: number; artist: string; title: string; count: number }
  >()
  let processed = 0
  let transcodedCount = 0

  const emitProgress = (currentFile: string, phase: PrepareLocalProgressEvent['phase']) => {
    onProgress?.({ processed, total: local.length, currentFile, phase })
  }

  try {
    const prepareItem = async (item: (typeof local)[number]) => {
      const file = item.local!
      const extension = extname(file.path).toLowerCase()
      if (!localExtensions.has(extension)) {
        throw new Error('В архиве указан неподдерживаемый локальный файл.')
      }
      let stat
      try {
        stat = await fs.lstat(file.path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new Error(`Файл записи №${item.position} не найден. Привяжи его заново.`, {
            cause: error,
          })
        }
        throw error
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error(
          `Файл записи №${item.position} недоступен или является символической ссылкой. Привяжи его заново.`,
        )
      }
      const actualHash = await computeFileSha256(file.path)
      if (actualHash !== file.sha256) {
        throw new Error(`Файл записи №${item.position} изменился. Обнови хеш или привяжи заново.`)
      }

      const compatibility =
        file.compatibility ??
        classifyLocalCompatibility({
          ext: extension,
          codec: file.codec,
          lossless: file.lossless,
          artist: file.artist,
          title: file.title,
        })
      const targetTag = tagsByRowId[item.rowId]
      const baseName = `${String(item.position).padStart(6, '0')}-${item.rowId.slice(0, 8)}`
      let target: string
      let prepared: PreparedLocalTag

      if (compatibility === 'needs-transcode') {
        if (!transcodeUnsupported) {
          throw new Error(
            `Файл записи №${item.position} (${extension}) не поддерживается Spotify Local Files. Включи конвертацию копий в MP3 или привяжи MP3/M4A.`,
          )
        }
        if (!ffmpeg?.available || !ffmpeg.hasMp3Encoder) {
          throw new Error(
            ffmpeg?.error ||
              'Для конвертации копий в MP3 требуется установленный ffmpeg с кодеком libmp3lame.',
          )
        }
        const filename = `${baseName}.mp3`
        target = join(folder, filename)
        emitProgress(basename(file.path), 'transcode')
        await transcodeToSpotifyMp3(ffmpeg.path, file.path, target, targetTag)
        const { parseFile } = await import('music-metadata')
        const transcodedMeta = await parseFile(target, { skipCovers: true }).catch(() => null)
        transcodedCount++
        prepared = {
          artist: targetTag.artist,
          title: targetTag.title,
          album: targetTag.album,
          duration: transcodedMeta?.format.duration ?? file.duration,
          filename,
          transcoded: true,
        }
      } else if (extension === '.mp3' && writeTags) {
        const filename = `${baseName}.mp3`
        target = join(folder, filename)
        emitProgress(basename(file.path), 'tag')
        const raw = await fs.readFile(file.path)
        const tagged = rewriteMp3Id3v23(raw, targetTag)
        await writeFileAtomically(target, tagged)
        prepared = {
          artist: targetTag.artist,
          title: targetTag.title,
          album: targetTag.album,
          duration: file.duration,
          filename,
          transcoded: false,
        }
      } else if (extension === '.m4a' && writeTags && ffmpeg?.available) {
        const filename = `${baseName}.m4a`
        target = join(folder, filename)
        emitProgress(basename(file.path), 'tag')
        await remuxM4aWithTags(ffmpeg.path, file.path, target, targetTag)
        prepared = {
          artist: targetTag.artist,
          title: targetTag.title,
          album: targetTag.album,
          duration: file.duration,
          filename,
          transcoded: false,
        }
      } else {
        if (compatibility === 'needs-tags') {
          throw new Error(
            `В файле M4A записи №${item.position} отсутствуют встроенные теги исполнителя и названия. Установи ffmpeg для их заполнения в копии или привяжи MP3.`,
          )
        }
        const filename = `${baseName}${extension}`
        target = join(folder, filename)
        emitProgress(basename(file.path), 'copy')
        try {
          await fs.copyFile(file.path, target, fsConstants.COPYFILE_EXCL)
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
          if ((await computeFileSha256(target)) !== file.sha256) {
            throw new Error('В папке уже есть другой файл с этим именем. Выбери новую папку.', {
              cause: e,
            })
          }
        }
        const actualArtist = file.artist.trim() || item.artist.trim()
        const actualTitle = file.title.trim() || item.title.trim()
        const actualAlbum = file.album?.trim() || ''
        if (extension === '.m4a') {
          const dupKey = `${actualArtist.toLowerCase()}\u0000${actualTitle.toLowerCase()}`
          const prev = untouchedM4aCounts.get(dupKey)
          if (prev) prev.count++
          else
            untouchedM4aCounts.set(dupKey, {
              position: item.position,
              artist: actualArtist,
              title: actualTitle,
              count: 1,
            })
        }
        prepared = {
          artist: actualArtist,
          title: actualTitle,
          album: actualAlbum,
          duration: file.duration,
          filename,
          transcoded: false,
        }
      }

      processed++
      emitProgress(basename(target), 'copy')
      preparedByRowId[item.rowId] = prepared
      return { ...item, preparedPath: target, prepared }
    }

    const concurrency = transcodeUnsupported ? Math.min(2, local.length) : Math.min(4, local.length)
    let nextIndex = 0
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        for (;;) {
          const index = nextIndex++
          if (index >= local.length) return
          manifest[index] = await prepareItem(local[index])
        }
      }),
    )

    emitProgress('transfer-plan.json', 'manifest')
    const enrichedPlan = plan.map((item) =>
      preparedByRowId[item.rowId] ? { ...item, prepared: preparedByRowId[item.rowId] } : item,
    )
    await writeFileAtomically(
      join(folder, 'transfer-plan.json'),
      JSON.stringify(
        {
          format: 'vkspot-local-bundle',
          version: 2,
          albumTag,
          sourceHash: collection.sourceHash,
          fullPlan: enrichedPlan,
          local: manifest,
        },
        null,
        2,
      ),
    )
    await writeFileAtomically(
      join(folder, 'local.m3u8'),
      '#EXTM3U\n' +
        manifest
          .map((p) => {
            const duration = p.prepared.duration != null ? Math.round(p.prepared.duration) : -1
            return `#EXTINF:${duration},${p.prepared.artist.replace(/[\r\n]/g, ' ')} - ${p.prepared.title.replace(/[\r\n]/g, ' ')}\n${basename(p.preparedPath)}`
          })
          .join('\n') +
        '\n',
    )
    await writeFileAtomically(
      join(folder, 'READ_ME.txt'),
      `VKSpot: подготовленные копии для Spotify Local Files. Исходные файлы на компьютере не изменены.\n` +
        `1. Подключи эту папку в настольном Spotify: Настройки → Локальные файлы → Добавить источник.\n` +
        `2. Открой раздел «Локальные файлы» и введи в поиск: ${albumTag}\n` +
        `3. Нажми Ctrl+A → ПКМ → «Добавить в плейлист» и выбери созданный плейлист VKSpot.\n` +
        `4. Вернись в VKSpot для автоматической проверки состава и расстановки исходного порядка.\n` +
        `transfer-plan.json содержит полный смешанный порядок.\n`,
    )
    rememberPreparedFolder(store, folder)

    const repeatManualItems: RepeatManualItem[] = [...untouchedM4aCounts.values()].filter(
      (entry) => entry.count > 1,
    )

    return {
      folderPath: folder,
      albumTag,
      preparedCount: manifest.length,
      transcodedCount,
      preparedByRowId,
      repeatManualItems,
    }
  } finally {
    onProgress?.(null)
  }
}

export async function prepareLocalDialog(
  main: BrowserWindow,
  store: Store,
  id: unknown,
): Promise<string | null> {
  const collection = store.get(uuid.parse(id))
  const plan = collection.rows
    .filter((r) => !r.working.excluded)
    .map((r) => ({
      rowId: r.id,
      position: r.position,
      artist: r.working.artist,
      title: r.working.title,
      version: r.working.version,
      destination: r.working.destination,
      uri: r.working.destination === 'spotify' ? (r.working.spotify?.uri ?? null) : null,
      local: r.working.destination === 'local' ? r.working.local : null,
    }))
  const local = plan.filter((p) => p.destination === 'local' && p.local)
  if (!local.length) throw new Error('В плане нет локальных файлов.')
  const choice = await dialog.showOpenDialog(main, {
    title: 'Папка для копии локальных файлов',
    properties: ['openDirectory', 'createDirectory'],
  })
  if (choice.canceled || !choice.filePaths[0]) return null
  const folder = join(choice.filePaths[0], `VKSpot-${collection.id.slice(0, 8)}`)
  await fs.mkdir(folder, { recursive: true })
  const manifest = new Array<(typeof local)[number] & { preparedPath: string }>(local.length)
  const prepareItem = async (item: (typeof local)[number]) => {
    const file = item.local!
    const extension = extname(file.path).toLowerCase()
    if (!localExtensions.has(extension)) {
      throw new Error('В архиве указан неподдерживаемый локальный файл.')
    }
    let stat
    try {
      stat = await fs.lstat(file.path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`Файл записи №${item.position} не найден. Привяжи его заново.`, {
          cause: error,
        })
      }
      throw error
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(
        `Файл записи №${item.position} недоступен или является символической ссылкой. Привяжи его заново.`,
      )
    }
    if ((await computeFileSha256(file.path)) !== file.sha256) {
      throw new Error(`Файл записи №${item.position} изменился. Привяжи его заново.`)
    }
    const filename = `${String(item.position).padStart(6, '0')}-${item.rowId.slice(0, 8)}${extension}`
    const target = join(folder, filename)
    try {
      await fs.copyFile(file.path, target, fsConstants.COPYFILE_EXCL)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      if ((await computeFileSha256(target)) !== file.sha256) {
        throw new Error('В папке уже есть другой файл с этим именем. Выбери новую папку.', {
          cause: e,
        })
      }
    }
    return { ...item, preparedPath: target }
  }
  const concurrency = Math.min(4, local.length)
  let nextIndex = 0
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (;;) {
        const index = nextIndex++
        if (index >= local.length) return
        manifest[index] = await prepareItem(local[index])
      }
    }),
  )
  await writeFileAtomically(
    join(folder, 'transfer-plan.json'),
    JSON.stringify(
      {
        format: 'vkspot-local-bundle',
        version: 1,
        sourceHash: collection.sourceHash,
        fullPlan: plan,
        local: manifest,
      },
      null,
      2,
    ),
  )
  await writeFileAtomically(
    join(folder, 'local.m3u8'),
    '#EXTM3U\n' +
      manifest
        .map((p) => {
          const duration = p.local?.duration != null ? Math.round(p.local.duration) : -1
          return `#EXTINF:${duration},${p.artist.replace(/[\r\n]/g, ' ')} - ${p.title.replace(/[\r\n]/g, ' ')}\n${basename(p.preparedPath)}`
        })
        .join('\n') +
      '\n',
  )
  await writeFileAtomically(
    join(folder, 'READ_ME.txt'),
    'VKSpot: файлы скопированы без перекодирования. Исходные файлы не изменены.\nПодключи эту папку в настройках Spotify → Локальные файлы. Добавь записи в плейлист. transfer-plan.json содержит полный смешанный порядок.\nИмена файлов обозначают позиции; они не заменяют встроенные теги. Мобильное устройство требует отдельной копии файлов.\n',
  )
  rememberPreparedFolder(store, folder)
  return folder
}
