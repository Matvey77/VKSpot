import { ipcRenderer } from 'electron'
import {
  createVKAudioHelpers,
  inspectVKPlaybackState,
  inspectVKLibraryPage,
  playVKLibraryTrack,
  readVKSearchEvidence,
  resumeVKAudioPage,
  seekVKAudioPage,
  setVKAudioVolume,
  stopVKAudioPage,
} from '../main/integrations/vk/audio-page'
import { readVKPageSignals } from '../main/integrations/vk/status'
import type { VKPlayTrackRequest } from '../shared/types'

// Only the main process can send this private channel. No API is exposed to VK.
const helpers = createVKAudioHelpers(setVKAudioVolume)
const actions = {
  library: inspectVKLibraryPage,
  status: readVKPageSignals,
  play: (track: VKPlayTrackRequest & { skipSearch?: boolean; searchDeadline?: number }) =>
    playVKLibraryTrack(track, helpers),
  stop: stopVKAudioPage,
  resume: (track: VKPlayTrackRequest) => resumeVKAudioPage(track, helpers),
  inspect: (track: VKPlayTrackRequest) => inspectVKPlaybackState(track, helpers),
  progress: () =>
    (globalThis as { __VKSPOT_AUDIO__?: { message?: string } }).__VKSPOT_AUDIO__?.message,
  observation: readVKSearchEvidence,
  volume: setVKAudioVolume,
  seek: (seconds: number, duration?: number | null) => seekVKAudioPage(seconds, helpers, duration),
}
export type VKPageActions = typeof actions

if (process.isMainFrame && /^https:\/\/(?:(?:id|login)\.)?vk\.(?:com|ru)$/.test(location.origin)) {
  ipcRenderer.on(
    'vkspot:page-action',
    async (event, [name, args]: [keyof VKPageActions, unknown[]]) => {
      const [reply] = event.ports
      if (!reply) return
      try {
        if (!Object.hasOwn(actions, name) || !Array.isArray(args)) throw new Error()
        const value = await Reflect.apply(actions[name], undefined, args)
        reply.postMessage({ ok: true, value })
      } catch {
        reply.postMessage({ ok: false })
      } finally {
        reply.close()
      }
    },
  )
}
