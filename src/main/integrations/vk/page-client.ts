import { MessageChannelMain, type WebContents } from 'electron'
import { once as onceEvent } from 'node:events'
import { join } from 'node:path'
import type { VKPageActions } from '../../../preload/vk-page'

export const vkPagePreload = join(__dirname, '../preload/vk-page.js')
export type { VKPageActions }

// A reply port belongs to one frame and one request, including across redirects.
export async function requestVKPage<K extends keyof VKPageActions>(
  contents: WebContents,
  action: K,
  args: Parameters<VKPageActions[K]>,
  signal: AbortSignal,
): Promise<Awaited<ReturnType<VKPageActions[K]>>> {
  signal.throwIfAborted()
  const { port1, port2 } = new MessageChannelMain()
  const disconnected = new AbortController()
  port1.once('close', () => disconnected.abort())
  try {
    contents.mainFrame.postMessage('vkspot:page-action', [action, args], [port2])
    port1.start()
    const [{ data }] = await onceEvent(port1, 'message', {
      signal: AbortSignal.any([signal, disconnected.signal]),
    })
    if (data?.ok !== true) throw new Error('Не удалось прочитать страницу VK.')
    return data.value
  } finally {
    port1.removeAllListeners()
    port1.close()
  }
}

export function vkLibraryURL(address: string | null | undefined): string | null {
  try {
    const url = new URL(address ?? '')
    if (
      url.protocol !== 'https:' ||
      !['vk.com', 'vk.ru'].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.port
    )
      return null
    if (!/^\/audios-?\d+\/?$/.test(url.pathname)) return null
    const cleanPath = url.pathname.replace(/\/+$/, '')
    return `${url.origin}${cleanPath}?section=all`
  } catch {
    return null
  }
}

export function isExactVKLibraryURL(address: string | null | undefined): boolean {
  const canonical = vkLibraryURL(address)
  if (!canonical) return false
  try {
    const url = new URL(address ?? '')
    if (url.pathname.endsWith('/') && url.pathname.length > 1) return false
    return (
      url.searchParams.get('section') === 'all' &&
      !url.searchParams.has('q') &&
      !url.searchParams.has('block')
    )
  } catch {
    return false
  }
}

export async function loadVKDocument(
  contents: WebContents,
  address: string,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted()
  const listening = new AbortController()
  const options = { signal: AbortSignal.any([signal, listening.signal]) }
  // Wait for this navigation to commit before accepting its DOM. A new
  // BrowserWindow can still emit dom-ready for its initial blank document.
  const ready = onceEvent(contents, 'did-navigate', options).then(() =>
    onceEvent(contents, 'dom-ready', options),
  )
  try {
    await Promise.race([ready, contents.loadURL(address)])
  } finally {
    listening.abort()
  }
}
