import { z } from 'zod'
import { prepareLocalOptionsSchema, proxySchema, settingsSchema } from '../../../shared/model'
import { detectFfmpeg } from '../../platform/ffmpeg'
import {
  openExternalSafely,
  openPreparedFolder,
  openSpotifyDesktop,
  pickFolderDialog,
  prepareLocalBundle,
  prepareLocalDialog,
} from '../../platform/files'
import { configureSpotifyNetwork, configureVKNetwork, testProxy } from '../../platform/network'
import type { IpcHandler, IpcServices } from '../register'

export function registerPlatformIpc(handler: IpcHandler, services: IpcServices): void {
  const {
    main,
    store,
    spotify,
    spotifyConnection,
    spotifyPreview,
    vkAudio,
    vkSession,
    jobs,
    changed,
    onLocalPrepareProgress,
  } = services

  handler('saveSettings', async (settings) => {
    const parsed = settingsSchema.parse(settings)
    const previous = store.settings()
    const proxyChanged = parsed.spotifyProxy !== previous.spotifyProxy
    if (proxyChanged) {
      await configureSpotifyNetwork(parsed.spotifyProxy)
      spotify.invalidateAccess()
      spotifyPreview.clearCache()
      spotifyConnection.onNetworkChange()
    }
    const vkProxyChanged =
      parsed.useProxyForVK !== previous.useProxyForVK || parsed.vkProxy !== previous.vkProxy
    if (vkProxyChanged) {
      vkAudio.close()
      vkSession.applyNetworkChange()
      await configureVKNetwork(parsed.useProxyForVK, parsed.vkProxy)
    }
    store.setValue('preferences', parsed)
    changed()
    if (parsed.clientId !== previous.clientId && spotify.hasSession()) {
      jobs.pauseActive()
      spotify.disconnect()
      spotifyConnection.onDisconnect()
    } else if (proxyChanged && spotify.hasSession()) {
      await spotifyConnection.verifyApiProfile({ origin: 'manual' })
    }
    jobs.wake()
  })

  handler('openExternal', openExternalSafely)

  handler('testProxy', (proxyUrl, target) =>
    testProxy(proxySchema.parse(proxyUrl), z.enum(['spotify', 'vk']).optional().parse(target)),
  )

  handler('detectFfmpeg', (customPath) =>
    detectFfmpeg(z.string().max(4096).optional().parse(customPath) ?? store.settings().ffmpegPath),
  )

  handler('pickFolder', (title) => pickFolderDialog(main, title))

  handler('prepareLocal', (id) => prepareLocalDialog(main, store, id))

  handler('prepareLocalBundle', (id, options) =>
    prepareLocalBundle(
      main,
      store,
      id,
      prepareLocalOptionsSchema.parse(options) ?? {},
      onLocalPrepareProgress,
    ),
  )

  handler('openSpotifyDesktop', (playlistId) => openSpotifyDesktop(playlistId))
  handler('openPreparedFolder', (folderPath) => openPreparedFolder(store, folderPath))
}
