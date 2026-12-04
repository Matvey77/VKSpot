import { MessageChannelMain, type WebContents } from 'electron'
import { once } from 'node:events'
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
    const [{ data }] = await once(port1, 'message', {
      signal: AbortSignal.any([signal, disconnected.signal]),
    })
    if (data?.ok !== true) throw new Error('Не удалось прочитать страницу VK.')
    return data.value
  } finally {
    port1.removeAllListeners()
    port1.close()
  }
}
