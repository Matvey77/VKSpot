import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../../state/api'

export type SpotifyPreviewSlot = {
  slot: 'chosen' | 'candidate' | 'manual'
  trackId: string
}

export type SpotifyPreviewMode = 'idle' | 'loading' | 'audio' | 'embed' | 'error'

export type SpotifyPreviewError = {
  kind: 'network' | 'geo' | 'rate-limit' | 'unavailable' | 'timeout'
  message: string
}

const VOLUME_KEY = 'vkspot_spotify_volume'
const LAST_VOLUME_KEY = 'vkspot_spotify_last_volume'
const DEFAULT_VOLUME = 80

const clampVolume = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : DEFAULT_VOLUME

function readStoredVolume(key: string, fallback: number, min = 0): number {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return fallback
    return Math.max(min, Math.min(100, Math.round(parsed)))
  } catch {
    return fallback
  }
}

function saveStoredVolume(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value))
  } catch {
    /* Optional preference. */
  }
}

export function useSpotifyPreview(rowId: string, onBeforePlay?: () => void) {
  const [active, setActive] = useState<SpotifyPreviewSlot | null>(null)
  const [mode, setMode] = useState<SpotifyPreviewMode>('idle')
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [error, setError] = useState<SpotifyPreviewError | null>(null)
  const [embedNotice, setEmbedNotice] = useState<string | null>(null)
  const [embedRetryKey, setEmbedRetryKey] = useState(0)
  const [volume, setVolumeState] = useState(() => readStoredVolume(VOLUME_KEY, DEFAULT_VOLUME, 0))

  const requestIdRef = useRef(0)
  const activeRef = useRef<SpotifyPreviewSlot | null>(null)
  activeRef.current = active
  const modeRef = useRef<SpotifyPreviewMode>(mode)
  modeRef.current = mode
  const volumeRef = useRef(volume)
  volumeRef.current = volume
  const lastNonZeroRef = useRef(
    volume > 0 ? volume : readStoredVolume(LAST_VOLUME_KEY, DEFAULT_VOLUME, 1),
  )
  const beforePlayRef = useRef(onBeforePlay)
  beforePlayRef.current = onBeforePlay

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const blobUrlRef = useRef<string | null>(null)

  const revokeBlob = useCallback(() => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current)
      blobUrlRef.current = null
    }
  }, [])

  const resetAudioElement = useCallback(() => {
    const audio = audioRef.current
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    revokeBlob()
  }, [revokeBlob])

  const getAudioElement = useCallback((): HTMLAudioElement => {
    if (audioRef.current) return audioRef.current
    const audio = new Audio()
    audio.preload = 'auto'
    audio.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration)
      }
    })
    audio.addEventListener('timeupdate', () => {
      setCurrentTime(Number.isFinite(audio.currentTime) ? audio.currentTime : 0)
    })
    audio.addEventListener('play', () => setPlaying(true))
    audio.addEventListener('pause', () => setPlaying(false))
    audio.addEventListener('ended', () => {
      setPlaying(false)
      setCurrentTime(0)
    })
    audio.addEventListener('error', () => {
      if (!blobUrlRef.current || modeRef.current !== 'audio') return
      resetAudioElement()
      setPlaying(false)
      setMode('embed')
      setEmbedNotice('Не удалось декодировать аудиопревью — открываем встроенный виджет Spotify.')
    })
    audioRef.current = audio
    return audio
  }, [resetAudioElement])

  const stop = useCallback(() => {
    ++requestIdRef.current
    resetAudioElement()
    setActive(null)
    setMode('idle')
    setPlaying(false)
    setCurrentTime(0)
    setDuration(0)
    setError(null)
    setEmbedNotice(null)
  }, [resetAudioElement])

  useEffect(() => {
    stop()
  }, [rowId, stop])

  useEffect(
    () => () => {
      ++requestIdRef.current
      resetAudioElement()
    },
    [resetAudioElement],
  )

  useEffect(
    () =>
      api.onInspectorEscape(() => {
        if (activeRef.current) stop()
      }),
    [stop],
  )

  const applyVolume = useCallback((next: number) => {
    const clamped = clampVolume(next)
    volumeRef.current = clamped
    setVolumeState(clamped)
    saveStoredVolume(VOLUME_KEY, clamped)
    if (clamped > 0) {
      lastNonZeroRef.current = clamped
      saveStoredVolume(LAST_VOLUME_KEY, clamped)
    }
    const audio = audioRef.current
    if (audio) {
      audio.volume = clamped / 100
      audio.muted = clamped === 0
    }
  }, [])

  const toggleMute = useCallback(() => {
    if (volumeRef.current === 0) {
      const restored = lastNonZeroRef.current > 0 ? lastNonZeroRef.current : DEFAULT_VOLUME
      applyVolume(restored)
    } else {
      lastNonZeroRef.current = volumeRef.current
      saveStoredVolume(LAST_VOLUME_KEY, volumeRef.current)
      applyVolume(0)
    }
  }, [applyVolume])

  const loadSlot = useCallback(
    async (slot: SpotifyPreviewSlot) => {
      const reqId = ++requestIdRef.current
      beforePlayRef.current?.()
      resetAudioElement()
      setActive(slot)
      setMode('loading')
      setPlaying(false)
      setCurrentTime(0)
      setDuration(0)
      setError(null)
      setEmbedNotice(null)

      try {
        const res = await api.loadSpotifyPreview(slot.trackId)
        if (reqId !== requestIdRef.current) return
        if (!res.ok) {
          setMode('error')
          setError({ kind: 'network', message: res.error })
          return
        }
        const payload = res.value
        if (payload.kind === 'error') {
          setMode('error')
          setError({ kind: payload.errorKind, message: payload.message })
          return
        }
        if (payload.kind === 'embed-only') {
          setMode('embed')
          setEmbedNotice(payload.reason)
          return
        }

        const copy = new Uint8Array(payload.bytes.byteLength)
        copy.set(payload.bytes)
        const blob = new Blob([copy.buffer], { type: payload.mimeType || 'audio/mpeg' })
        const url = URL.createObjectURL(blob)
        blobUrlRef.current = url
        const audio = getAudioElement()
        audio.src = url
        audio.volume = volumeRef.current / 100
        audio.muted = volumeRef.current === 0
        setMode('audio')
        try {
          await audio.play()
          if (reqId !== requestIdRef.current) {
            resetAudioElement()
            return
          }
          setPlaying(true)
        } catch (playErr) {
          if (reqId !== requestIdRef.current) return
          const isAbort = playErr instanceof DOMException && playErr.name === 'AbortError'
          if (isAbort) return
          resetAudioElement()
          setPlaying(false)
          setMode('embed')
          setEmbedNotice('Аудио не запустилось напрямую — открываем встроенный виджет Spotify.')
        }
      } catch {
        if (reqId !== requestIdRef.current) return
        setMode('error')
        setError({
          kind: 'network',
          message: 'Не удалось загрузить превью Spotify. Проверь подключение и повтори попытку.',
        })
      }
    },
    [getAudioElement, resetAudioElement],
  )

  const toggle = useCallback(
    (slot: SpotifyPreviewSlot) => {
      const current = activeRef.current
      if (current && current.slot === slot.slot && current.trackId === slot.trackId) {
        stop()
        return
      }
      void loadSlot(slot)
    },
    [loadSlot, stop],
  )

  const toggleAudioPlayback = useCallback(() => {
    const audio = audioRef.current
    if (!audio || modeRef.current !== 'audio') return
    if (audio.paused) {
      beforePlayRef.current?.()
      void audio.play().catch(() => {})
    } else {
      audio.pause()
    }
  }, [])

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current
    if (!audio || modeRef.current !== 'audio') return
    const limit = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 30
    const next = Math.max(0, Math.min(limit, seconds))
    audio.currentTime = next
    setCurrentTime(next)
  }, [])

  const switchToEmbed = useCallback(() => {
    if (!activeRef.current) return
    ++requestIdRef.current
    resetAudioElement()
    setPlaying(false)
    setError(null)
    setEmbedNotice(null)
    setMode('embed')
    setEmbedRetryKey((n) => n + 1)
  }, [resetAudioElement])

  const retry = useCallback(() => {
    const current = activeRef.current
    if (!current) return
    if (modeRef.current === 'embed') {
      setEmbedRetryKey((n) => n + 1)
      return
    }
    void loadSlot(current)
  }, [loadSlot])

  const handleEmbedPlaybackState = useCallback((isPlaying: boolean) => {
    if (modeRef.current !== 'embed') return
    if (isPlaying) beforePlayRef.current?.()
    setPlaying(isPlaying)
  }, [])

  const isActive = useCallback(
    (slot: SpotifyPreviewSlot['slot'], trackId: string | null | undefined) =>
      Boolean(trackId && active && active.slot === slot && active.trackId === trackId),
    [active],
  )

  return {
    active,
    mode,
    playing,
    currentTime,
    duration,
    error,
    embedNotice,
    embedRetryKey,
    volume,
    setVolume: applyVolume,
    toggleMute,
    toggle,
    toggleAudioPlayback,
    seek,
    stop,
    switchToEmbed,
    retry,
    handleEmbedPlaybackState,
    isActive,
  }
}

export type SpotifyPreviewController = ReturnType<typeof useSpotifyPreview>
