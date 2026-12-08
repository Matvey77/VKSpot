import { randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { extname, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import type { Store } from '../storage'

export const LOCAL_PREVIEW_SCHEME = 'vkspot-local'

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.aiff': 'audio/aiff',
  '.wma': 'audio/x-ms-wma',
}

export function mimeTypeForAudioExtension(ext: string): string {
  return AUDIO_MIME_BY_EXT[ext.toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Serves explicitly authorized local audio files over `vkspot-local://audio/<token>`
 * with HTTP Range support for instant seeking in `<audio>` without loading whole files into RAM.
 */
export class LocalPreviewService {
  private allowedPaths = new Set<string>()
  private tokenByPath = new Map<string, string>()
  private pathByToken = new Map<string, string>()
  private registered = false

  constructor(private store: Store) {}

  allowScannedPaths(paths: readonly string[]): void {
    this.allowedPaths.clear()
    for (const filePath of paths) {
      this.allowedPaths.add(resolve(filePath))
    }
  }

  private isAuthorized(resolvedPath: string): boolean {
    if (this.allowedPaths.has(resolvedPath)) return true
    for (const collection of this.store.all()) {
      for (const row of collection.rows) {
        if (row.working.local?.path && resolve(row.working.local.path) === resolvedPath) {
          return true
        }
      }
    }
    return false
  }

  async issuePreview(filePath: string): Promise<{ url: string; mimeType: string }> {
    const resolvedPath = resolve(filePath)
    if (!this.isAuthorized(resolvedPath)) {
      throw new Error('Файл не относится к текущей коллекции или результатам сканирования.')
    }
    const ext = extname(resolvedPath).toLowerCase()
    if (!AUDIO_MIME_BY_EXT[ext]) {
      throw new Error('Неподдерживаемый формат аудиофайла для прослушивания.')
    }
    const stat = await fs.lstat(resolvedPath).catch(() => null)
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error('Локальный аудиофайл недоступен или перемещён.')
    }
    let token = this.tokenByPath.get(resolvedPath)
    if (!token) {
      token = randomUUID()
      this.tokenByPath.set(resolvedPath, token)
      this.pathByToken.set(token, resolvedPath)
    }
    return {
      url: `${LOCAL_PREVIEW_SCHEME}://audio/${token}`,
      mimeType: mimeTypeForAudioExtension(ext),
    }
  }

  registerProtocol(): void {
    if (this.registered) return
    this.registered = true
    protocol.handle(LOCAL_PREVIEW_SCHEME, async (request) => {
      try {
        const parsed = new URL(request.url)
        if (parsed.hostname !== 'audio') {
          return new Response('Not Found', { status: 404 })
        }
        const token = parsed.pathname.replace(/^\/+/, '')
        const filePath = this.pathByToken.get(token)
        if (!filePath || !this.isAuthorized(filePath)) {
          return new Response('Forbidden', { status: 403 })
        }
        const stat = await fs.lstat(filePath).catch(() => null)
        if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
          return new Response('Not Found', { status: 404 })
        }
        const fileSize = stat.size
        const contentType = mimeTypeForAudioExtension(extname(filePath))
        const rangeHeader = request.headers.get('range')

        if (rangeHeader) {
          const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
          if (!match) {
            return new Response('Range Not Satisfiable', {
              status: 416,
              headers: { 'Content-Range': `bytes */${fileSize}` },
            })
          }
          let start = match[1] ? Number.parseInt(match[1], 10) : 0
          let end = match[2] ? Number.parseInt(match[2], 10) : fileSize - 1
          if (!match[1] && match[2]) {
            const suffix = Number.parseInt(match[2], 10)
            start = Math.max(0, fileSize - suffix)
            end = fileSize - 1
          }
          if (
            !Number.isFinite(start) ||
            !Number.isFinite(end) ||
            start < 0 ||
            end >= fileSize ||
            start > end
          ) {
            return new Response('Range Not Satisfiable', {
              status: 416,
              headers: { 'Content-Range': `bytes */${fileSize}` },
            })
          }
          const chunkSize = end - start + 1
          const stream = Readable.toWeb(
            createReadStream(filePath, { start, end }),
          ) as unknown as ReadableStream
          return new Response(stream, {
            status: 206,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(chunkSize),
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-store',
            },
          })
        }

        const stream = Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream
        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(fileSize),
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store',
          },
        })
      } catch {
        return new Response('Internal Server Error', { status: 500 })
      }
    })
  }
}
