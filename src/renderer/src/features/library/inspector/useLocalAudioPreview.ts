import { useCallback, useEffect, useRef, useState } from 'react'
import { stripIpcErrorPrefix } from '../../../../../shared/ru'
import { api } from '../../../state/api'

export type LocalAudioPreviewState = {
  activePath: string | null
  loading: boolean
  playing: boolean
  elapsed: number
  duration: number
  error: string | null
  toggle: (filePath: string) => Promise<void>
  seek: (seconds: number) => void
  stop: () => void
  isActive: (filePath: string) => boolean
}

export function useLocalAudioPreview(
  resetKey: string,
  onBeforePlay?: () => void,
): LocalAudioPreviewState {
  const [activePath, setActivePath] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [duration, setDuration] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const activePathRef = useRef<string | null>(null)
  activePathRef.current = activePath
  const requestIdRef = useRef(0)
  const beforePlayRef = useRef(onBeforePlay)
  beforePlayRef.current = onBeforePlay

  const resetAudio = useCallback(() => {
    const audio = audioRef.current
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
  }, [])

  const getAudio = useCallback((): HTMLAudioElement => {
    if (audioRef.current) return audioRef.current
    const audio = new Audio()
    audio.preload = 'metadata'
    audio.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration)
      }
    })
    audio.addEventListener('timeupdate', () => {
      setElapsed(Number.isFinite(audio.currentTime) ? audio.currentTime : 0)
    })
    audio.addEventListener('play', () => {
      setPlaying(true)
      setLoading(false)
    })
    audio.addEventListener('pause', () => {
      setPlaying(false)
    })
    audio.addEventListener('ended', () => {
      setPlaying(false)
      setElapsed(0)
    })
    audio.addEventListener('error', () => {
      if (!activePathRef.current) return
      setLoading(false)
      setPlaying(false)
      setError('Не удалось воспроизвести этот формат во встроенном плеере.')
    })
    audioRef.current = audio
    return audio
  }, [])

  const stop = useCallback(() => {
    ++requestIdRef.current
    resetAudio()
    setActivePath(null)
    setLoading(false)
    setPlaying(false)
    setElapsed(0)
    setDuration(0)
    setError(null)
  }, [resetAudio])

  useEffect(() => {
    stop()
  }, [resetKey, stop])

  useEffect(
    () => () => {
      ++requestIdRef.current
      resetAudio()
    },
    [resetAudio],
  )

  const toggle = useCallback(
    async (filePath: string) => {
      const audio = getAudio()
      if (activePathRef.current === filePath && audio.src) {
        if (audio.paused) {
          beforePlayRef.current?.()
          setError(null)
          await audio.play().catch(() => {
            setError('Не удалось продолжить воспроизведение файла.')
          })
        } else {
          audio.pause()
        }
        return
      }

      const reqId = ++requestIdRef.current
      beforePlayRef.current?.()
      resetAudio()
      setActivePath(filePath)
      setLoading(true)
      setPlaying(false)
      setElapsed(0)
      setDuration(0)
      setError(null)

      const res = await api.requestLocalPreview(filePath)
      if (requestIdRef.current !== reqId) return
      if (!res.ok) {
        setLoading(false)
        setError(stripIpcErrorPrefix(res.error) || 'Не удалось открыть локальный файл.')
        return
      }
      audio.src = res.value.url
      audio.load()
      try {
        await audio.play()
      } catch {
        if (requestIdRef.current !== reqId) return
        setLoading(false)
        setError('Не удалось воспроизвести этот аудиофайл во встроенном плеере.')
      }
    },
    [getAudio, resetAudio],
  )

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current
    if (!audio || !Number.isFinite(seconds)) return
    const max = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : seconds
    const clamped = Math.max(0, Math.min(max, seconds))
    audio.currentTime = clamped
    setElapsed(clamped)
  }, [])

  const isActive = useCallback((filePath: string) => activePath === filePath, [activePath])

  return {
    activePath,
    loading,
    playing,
    elapsed,
    duration,
    error,
    toggle,
    seek,
    stop,
    isActive,
  }
}
