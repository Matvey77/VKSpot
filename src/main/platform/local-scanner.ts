import { BrowserWindow, dialog } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { z } from 'zod'
import { classifyLocalCompatibility, matchLocalFilesToRows } from '../../core/local-matching'
import type { LocalFolderMatchReport, ScannedLocalFile } from '../../shared/types'
import type { Store } from '../storage'
import type { WorkingPatchItem } from '../storage/collection-repository'
import { inspectLocalFile, localExtensions } from './files'
import type { LocalPreviewService } from './local-preview'

const uuid = z.string().uuid()
const MAX_SCAN_FILES = 20_000
const MAX_SCAN_DEPTH = 12
const PARSE_CONCURRENCY = 6

async function collectAudioPaths(
  inputPaths: readonly string[],
): Promise<{ files: string[]; skipped: number }> {
  const files: string[] = []
  const seen = new Set<string>()
  let skipped = 0

  const walk = async (target: string, depth: number): Promise<void> => {
    if (files.length >= MAX_SCAN_FILES || depth > MAX_SCAN_DEPTH) return
    let stat
    try {
      stat = await fs.lstat(target)
    } catch {
      skipped++
      return
    }
    if (stat.isSymbolicLink()) {
      skipped++
      return
    }
    if (stat.isFile()) {
      const ext = extname(target).toLowerCase()
      if (localExtensions.has(ext)) {
        const resolved = resolve(target)
        if (!seen.has(resolved)) {
          seen.add(resolved)
          files.push(resolved)
        }
      }
      return
    }
    if (!stat.isDirectory()) return
    let entries
    try {
      entries = await fs.readdir(target, { withFileTypes: true })
    } catch {
      skipped++
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_SCAN_FILES) break
      if (entry.isSymbolicLink()) {
        skipped++
        continue
      }
      const childPath = join(target, entry.name)
      if (entry.isDirectory()) {
        await walk(childPath, depth + 1)
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase()
        if (localExtensions.has(ext)) {
          const resolved = resolve(childPath)
          if (!seen.has(resolved)) {
            seen.add(resolved)
            files.push(resolved)
          }
        }
      }
    }
  }

  for (const input of inputPaths) {
    await walk(input, 0)
  }
  return { files, skipped }
}

async function scanAudioMetadata(
  filePaths: readonly string[],
): Promise<{ scanned: ScannedLocalFile[]; skipped: number }> {
  if (!filePaths.length) return { scanned: [], skipped: 0 }
  const { parseFile } = await import('music-metadata')
  const scanned: (ScannedLocalFile | null)[] = new Array(filePaths.length).fill(null)
  let skipped = 0
  let nextIndex = 0
  const workers = Math.min(PARSE_CONCURRENCY, filePaths.length)

  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (;;) {
        const index = nextIndex++
        if (index >= filePaths.length) return
        const filePath = filePaths[index]
        try {
          const stat = await fs.lstat(filePath)
          if (stat.isSymbolicLink() || !stat.isFile()) {
            skipped++
            continue
          }
          const ext = extname(filePath).toLowerCase()
          const meta = await parseFile(filePath, { skipCovers: true })
          const artist = meta.common.artist ?? ''
          const title = meta.common.title ?? ''
          const album = meta.common.album ?? ''
          const codec = meta.format.codec ?? meta.format.container ?? ''
          const container = meta.format.container ?? ''
          const lossless = Boolean(meta.format.lossless)
          scanned[index] = {
            path: filePath,
            fileName: basename(filePath),
            ext,
            artist,
            title,
            album,
            duration: meta.format.duration ?? null,
            codec,
            container,
            lossless,
            bitrate: meta.format.bitrate ?? null,
            size: stat.size,
            compatibility: classifyLocalCompatibility({ ext, codec, lossless, artist, title }),
          }
        } catch {
          skipped++
        }
      }
    }),
  )

  return {
    scanned: scanned.filter((item): item is ScannedLocalFile => item !== null),
    skipped,
  }
}

export async function scanLocalFolderDialog(
  main: BrowserWindow,
  store: Store,
  localPreview: LocalPreviewService,
  collectionId: unknown,
  options?: { folderPath?: string; paths?: string[]; includeUnresolved?: boolean },
): Promise<LocalFolderMatchReport | null> {
  const id = uuid.parse(collectionId)
  const collection = store.get(id)

  let scanInputs: string[]
  let displayFolder: string
  if (options?.paths?.length) {
    scanInputs = options.paths
    displayFolder =
      options.paths.length === 1 ? options.paths[0] : `${options.paths.length} выбранных объектов`
  } else if (options?.folderPath?.trim()) {
    const stat = await fs.lstat(options.folderPath).catch(() => null)
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('Выбранная папка недоступна. Укажи папку заново.')
    }
    scanInputs = [options.folderPath]
    displayFolder = options.folderPath
  } else {
    const picked = await dialog.showOpenDialog(main, {
      title: 'Папка с локальными аудиофайлами',
      properties: ['openDirectory'],
    })
    if (picked.canceled || !picked.filePaths[0]) return null
    scanInputs = [picked.filePaths[0]]
    displayFolder = picked.filePaths[0]
  }

  const targetRows = collection.rows.filter(
    (row) =>
      !row.working.excluded &&
      row.working.destination === 'unresolved' &&
      (options?.includeUnresolved ? true : row.working.localPending),
  )

  const { files, skipped: walkSkipped } = await collectAudioPaths(scanInputs)
  const { scanned, skipped: parseSkipped } = await scanAudioMetadata(files)
  localPreview.allowScannedPaths(scanned.map((item) => item.path))

  return matchLocalFilesToRows(
    targetRows,
    scanned,
    store.settings().matchingRules,
    displayFolder,
    walkSkipped + parseSkipped,
  )
}

export async function batchLinkLocalFiles(
  store: Store,
  collectionId: unknown,
  items: { rowId: string; path: string }[],
): Promise<number> {
  const id = uuid.parse(collectionId)
  const collection = store.get(id)
  const validRows = new Set(collection.rows.map((row) => row.id))
  for (const item of items) {
    if (!validRows.has(item.rowId)) {
      throw new Error('Одна из выбранных записей не найдена в коллекции.')
    }
  }

  const uniquePaths = [...new Set(items.map((item) => item.path))]
  const inspectedByPath = new Map<string, Awaited<ReturnType<typeof inspectLocalFile>>>()
  let nextIndex = 0
  const workers = Math.min(4, uniquePaths.length)

  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (;;) {
        const index = nextIndex++
        if (index >= uniquePaths.length) return
        const filePath = uniquePaths[index]
        inspectedByPath.set(filePath, await inspectLocalFile(filePath))
      }
    }),
  )

  const patches: WorkingPatchItem[] = items.map((item) => ({
    id: item.rowId,
    patch: {
      local: inspectedByPath.get(item.path)!,
      destination: 'local',
      localPending: false,
      reviewDeferred: false,
    },
  }))

  store.patchMany(id, patches, true)
  return patches.length
}
