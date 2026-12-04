import { humanizeNetworkError } from '../../../shared/ru'
import type { SpotifyPreviewResult } from '../../../shared/types'

const TRACK_ID_RE = /^[A-Za-z0-9]{22}$/
const MAX_HTML_BYTES = 2 * 1024 * 1024
const MAX_AUDIO_BYTES = 5 * 1024 * 1024
const MAX_CACHE_ENTRIES = 15
const CACHE_TTL_MS = 30 * 60 * 1000
const PREVIEW_TIMEOUT_MS = 10000

const ALLOWED_AUDIO_HOST_RE = /^(?:[a-z0-9-]+\.)*(?:scdn\.co|spotifycdn\.com)$/i

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export function isValidSpotifyTrackId(trackId: string): boolean {
  return TRACK_ID_RE.test(trackId)
}

export function isAllowedSpotifyPreviewAudioUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
    return ALLOWED_AUDIO_HOST_RE.test(url.hostname)
  } catch {
    return false
  }
}

function unescapeJsonUrl(raw: string): string {
  return raw
    .replace(/\\\//g, '/')
    .replace(/\\u002[fF]/g, '/')
    .replace(/\\u0026/g, '&')
}

function findAudioPreviewInObject(root: unknown): string | null {
  if (!root || typeof root !== 'object') return null
  const fast = root as {
    props?: {
      pageProps?: { state?: { data?: { entity?: { audioPreview?: { url?: unknown } } } } }
    }
    audioPreview?: { url?: unknown }
  }
  const direct =
    fast.props?.pageProps?.state?.data?.entity?.audioPreview?.url ?? fast.audioPreview?.url
  if (typeof direct === 'string' && isAllowedSpotifyPreviewAudioUrl(direct)) {
    return direct
  }

  const queue: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }]
  let visited = 0
  while (queue.length > 0 && visited < 2000) {
    const current = queue.shift()!
    visited += 1
    const val = current.value
    if (!val || typeof val !== 'object') continue
    const record = val as Record<string, unknown>
    if (
      record.audioPreview &&
      typeof record.audioPreview === 'object' &&
      typeof (record.audioPreview as { url?: unknown }).url === 'string'
    ) {
      const candidate = (record.audioPreview as { url: string }).url
      if (isAllowedSpotifyPreviewAudioUrl(candidate)) return candidate
    }
    if (current.depth >= 12) continue
    const children = Array.isArray(val) ? val : Object.values(record)
    for (const child of children) {
      if (child && typeof child === 'object') {
        queue.push({ value: child, depth: current.depth + 1 })
      }
    }
  }
  return null
}

export function extractSpotifyAudioPreviewUrl(html: string): string | null {
  const nextMatch = html.match(/<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i)
  if (nextMatch?.[1]) {
    try {
      const parsed: unknown = JSON.parse(nextMatch[1])
      const found = findAudioPreviewInObject(parsed)
      if (found) return found
    } catch {
      /* Continue to fallback extractors. */
    }
  }

  const initialMatch = html.match(
    /<script\b[^>]*id=["']initial-state["'][^>]*>([\s\S]*?)<\/script>/i,
  )
  if (initialMatch?.[1]) {
    try {
      const decoded = Buffer.from(initialMatch[1].trim(), 'base64').toString('utf8')
      const parsed: unknown = JSON.parse(decoded)
      const found = findAudioPreviewInObject(parsed)
      if (found) return found
    } catch {
      /* Continue to regex fallback. */
    }
  }

  const regexMatch = html.match(/"audioPreview"\s*:\s*\{\s*"url"\s*:\s*"(https:[^"]+)"/)
  if (regexMatch?.[1]) {
    const unescaped = unescapeJsonUrl(regexMatch[1])
    if (isAllowedSpotifyPreviewAudioUrl(unescaped)) return unescaped
  }

  return null
}

function classifyEmbedHttpError(status: number): Extract<SpotifyPreviewResult, { kind: 'error' }> {
  if (status === 403) {
    return {
      kind: 'error',
      errorKind: 'geo',
      message:
        'Spotify ограничил доступ к превью для этого подключения. Проверь прокси Spotify в «Подключениях».',
    }
  }
  if (status === 404) {
    return {
      kind: 'error',
      errorKind: 'unavailable',
      message: 'Трек недоступен в каталоге Spotify.',
    }
  }
  if (status === 429) {
    return {
      kind: 'error',
      errorKind: 'rate-limit',
      message: 'Spotify временно ограничил частоту запросов превью. Подожди немного и повтори.',
    }
  }
  return {
    kind: 'error',
    errorKind: 'network',
    message:
      status >= 500
        ? 'Сервер Spotify временно недоступен. Повтори попытку позже.'
        : `Spotify вернул ошибку ${status} при загрузке превью.`,
  }
}

type CacheEntry = {
  mimeType: string
  bytes: Uint8Array
  storedAt: number
}

export class SpotifyPreviewService {
  private readonly cache = new Map<string, CacheEntry>()
  private readonly inflight = new Map<string, Promise<SpotifyPreviewResult>>()

  constructor(private readonly fetchImplementation: FetchLike = fetch) {}

  clearCache(): void {
    this.cache.clear()
  }

  private readCache(trackId: string): CacheEntry | null {
    const entry = this.cache.get(trackId)
    if (!entry) return null
    if (Date.now() - entry.storedAt > CACHE_TTL_MS) {
      this.cache.delete(trackId)
      return null
    }
    this.cache.delete(trackId)
    this.cache.set(trackId, entry)
    return entry
  }

  private writeCache(trackId: string, mimeType: string, bytes: Uint8Array): void {
    if (this.cache.has(trackId)) this.cache.delete(trackId)
    while (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value
      if (oldestKey === undefined) break
      this.cache.delete(oldestKey)
    }
    this.cache.set(trackId, { mimeType, bytes, storedAt: Date.now() })
  }

  async load(trackId: string): Promise<SpotifyPreviewResult> {
    if (!isValidSpotifyTrackId(trackId)) {
      return {
        kind: 'error',
        errorKind: 'unavailable',
        message: 'Некорректный идентификатор трека Spotify.',
      }
    }

    const cached = this.readCache(trackId)
    if (cached) {
      return { kind: 'audio', mimeType: cached.mimeType, bytes: cached.bytes }
    }

    const existing = this.inflight.get(trackId)
    if (existing) return existing

    const promise = this.fetchPreview(trackId).finally(() => {
      if (this.inflight.get(trackId) === promise) {
        this.inflight.delete(trackId)
      }
    })
    this.inflight.set(trackId, promise)
    return promise
  }

  private async fetchPreview(trackId: string): Promise<SpotifyPreviewResult> {
    try {
      const embedUrl = `https://open.spotify.com/embed/track/${trackId}`
      const embedRes = await this.fetchImplementation(embedUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
        },
        signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
      })

      if (!embedRes.ok) {
        return classifyEmbedHttpError(embedRes.status)
      }

      const contentLength = Number(embedRes.headers.get('content-length'))
      if (Number.isFinite(contentLength) && contentLength > MAX_HTML_BYTES) {
        return {
          kind: 'embed-only',
          reason: 'Открываем встроенный виджет Spotify для этого трека.',
        }
      }

      const htmlBytes = new Uint8Array(await embedRes.arrayBuffer())
      if (htmlBytes.byteLength > MAX_HTML_BYTES) {
        return {
          kind: 'embed-only',
          reason: 'Открываем встроенный виджет Spotify для этого трека.',
        }
      }
      const html = Buffer.from(htmlBytes).toString('utf8')
      const audioUrl = extractSpotifyAudioPreviewUrl(html)
      if (!audioUrl) {
        return {
          kind: 'embed-only',
          reason:
            'Для этого трека Spotify не отдаёт прямое 30-секундное превью — открываем встроенный виджет.',
        }
      }

      const audioRes = await this.fetchImplementation(audioUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
      })
      if (audioRes.url && !isAllowedSpotifyPreviewAudioUrl(audioRes.url)) {
        return {
          kind: 'embed-only',
          reason: 'Открываем встроенный виджет Spotify для этого трека.',
        }
      }
      if (audioRes.status === 403) {
        return classifyEmbedHttpError(403)
      }
      if (!audioRes.ok) {
        return {
          kind: 'embed-only',
          reason: 'Аудиопревью недоступно напрямую — открываем встроенный виджет Spotify.',
        }
      }

      const rawType = (audioRes.headers.get('content-type') ?? '')
        .split(';')[0]
        ?.trim()
        .toLowerCase()
      if (
        rawType &&
        !/^(?:audio\/(?:mpeg|mp3|mp4|aac|ogg|wav|x-wav|webm)|application\/octet-stream)$/.test(
          rawType,
        )
      ) {
        return {
          kind: 'embed-only',
          reason: 'Открываем встроенный виджет Spotify для этого трека.',
        }
      }
      const audioLen = Number(audioRes.headers.get('content-length'))
      if (Number.isFinite(audioLen) && audioLen > MAX_AUDIO_BYTES) {
        return {
          kind: 'embed-only',
          reason: 'Открываем встроенный виджет Spotify для этого трека.',
        }
      }

      const bytes = new Uint8Array(await audioRes.arrayBuffer())
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_AUDIO_BYTES) {
        return {
          kind: 'embed-only',
          reason: 'Открываем встроенный виджет Spotify для этого трека.',
        }
      }

      const mimeType = rawType && rawType.startsWith('audio/') ? rawType : 'audio/mpeg'
      this.writeCache(trackId, mimeType, bytes)
      return { kind: 'audio', mimeType, bytes }
    } catch (error) {
      const raw = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '')
      const isTimeout =
        /TimeoutError|ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT|ETIMEDOUT|timed out|aborted due to timeout/i.test(
          raw,
        )
      return {
        kind: 'error',
        errorKind: isTimeout ? 'timeout' : 'network',
        message: humanizeNetworkError(
          error,
          'Не удалось загрузить превью Spotify. Проверь интернет или прокси Spotify в «Подключениях».',
        ),
      }
    }
  }
}
