import { useState } from 'react'
import { OpenVKReportsButton } from '../../components/ui/OpenVKReportsButton'
import { ArrowRight, Download, FileAudio, FolderOpen, LoaderCircle } from 'lucide-react'
import { formatCount, formatRecordsGenitive, pluralize } from '../../../../shared/ru'
import type { Collection, Settings, VKExportProgress } from '../../../../shared/types'
import type { ViewState } from '../../../../shared/sync'
import { SpotifyIcon, VKIcon } from '../../components/brand/BrandIcons'
import { api } from '../../state/api'
import { SpotifySettings } from './SpotifySettings'
import { VKSettings } from './VKSettings'

interface ConnectionsViewProps {
  data: ViewState
  busy: string
  collection: Collection | undefined
  vkExpected: string
  onVKExpectedChange: (value: string) => void
  invalidVKCount: boolean
  vkExpectedCount: number | null
  vkProgress: VKExportProgress | null
  onOpenVK: () => void
  onExtractVK: () => void
  onClearVK: () => void
  onCancelVKExtraction: () => void
  onSaveVKSettings: (value: Settings) => void
  onOpenSpotifyPanel: () => void
  onSaveSpotifySettings: (value: Settings) => void
  onConnectSpotify: () => void
  onDisconnectSpotify: () => void
  onOpenSpotifyDev: () => void
  onOpenSpotifyDesktop: () => void
  onOpenLocalStage: () => void
}

export function ConnectionsView({
  data,
  busy,
  collection,
  vkExpected,
  onVKExpectedChange,
  invalidVKCount,
  vkExpectedCount,
  vkProgress,
  onOpenVK,
  onExtractVK,
  onClearVK,
  onCancelVKExtraction,
  onSaveVKSettings,
  onOpenSpotifyPanel,
  onSaveSpotifySettings,
  onConnectSpotify,
  onDisconnectSpotify,
  onOpenSpotifyDev,
  onOpenSpotifyDesktop,
  onOpenLocalStage,
}: ConnectionsViewProps) {
  const [checkingVK, setCheckingVK] = useState(false)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [checkingSpotify, setCheckingSpotify] = useState(false)
  const [spotifyCheckError, setSpotifyCheckError] = useState<string | null>(null)

  const isVKChecking = checkingVK || data.vk?.state === 'checking'
  const spotifyWeb = data.spotify.web
  const isSpotifyChecking =
    checkingSpotify || data.spotify.state === 'checking' || spotifyWeb?.state === 'checking'
  const spotifyWebError = spotifyWeb?.state === 'error'
  const spotifyApiExpired = data.spotify.state === 'expired'
  const spotifyApiError = Boolean(data.spotify.hasSession) && data.spotify.state === 'error'
  const spotifyBadgeClass = isSpotifyChecking
    ? 'checking'
    : spotifyApiExpired
      ? 'attention'
      : spotifyWebError || spotifyApiError
        ? 'error'
        : data.spotify.connected || spotifyWeb?.state === 'reachable'
          ? 'connected'
          : 'unknown'
  const spotifyBadgeLabel = isSpotifyChecking
    ? 'Проверка связи…'
    : spotifyApiExpired
      ? 'Сессия истекла'
      : spotifyWebError || spotifyApiError
        ? 'Ошибка соединения'
        : data.spotify.connected
          ? `Подключён (${data.spotify.name || 'Официальный API'})`
          : spotifyWeb?.state === 'reachable'
            ? 'Сайт доступен'
            : 'Не подключён'
  const spotifyCheckedAt = [data.spotify.checkedAt, spotifyWeb?.checkedAt]
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1)
  const spotifyStatusParts: string[] = []
  if (spotifyWeb && spotifyWeb.state !== 'unknown') {
    if (spotifyWeb.state === 'checking') {
      spotifyStatusParts.push('Проверяем доступность open.spotify.com…')
    } else if (spotifyWeb.state === 'reachable') {
      spotifyStatusParts.push(
        spotifyWeb.latencyMs !== undefined
          ? `Сайт Spotify доступен (${spotifyWeb.latencyMs} мс).`
          : 'Сайт Spotify доступен.',
      )
    } else {
      spotifyStatusParts.push(spotifyWeb.message || 'Не удалось открыть сайт Spotify.')
    }
  } else if (spotifyWeb?.message) {
    spotifyStatusParts.push(spotifyWeb.message)
  }
  if (data.spotify.hasSession || data.spotify.connected) {
    if (data.spotify.state === 'checking') {
      spotifyStatusParts.push('Проверяем Spotify API…')
    } else if (data.spotify.connected) {
      spotifyStatusParts.push(
        `Spotify API подключён (${data.spotify.name || 'профиль подтверждён'}).`,
      )
    } else if (spotifyApiExpired) {
      spotifyStatusParts.push(
        data.spotify.message || 'Сессия Spotify API истекла. Подключись снова.',
      )
    } else if (data.spotify.message) {
      spotifyStatusParts.push(data.spotify.message)
    }
  }
  const spotifyStatusText = spotifyCheckError ?? spotifyStatusParts.join(' ')

  async function checkVK() {
    setCheckingVK(true)
    setCheckError(null)
    try {
      const result = await api.checkVKConnection()
      if (!result.ok) setCheckError(result.error)
    } catch {
      setCheckError('Не удалось проверить подключение к VK.')
    } finally {
      setCheckingVK(false)
    }
  }

  async function checkSpotify() {
    setCheckingSpotify(true)
    setSpotifyCheckError(null)
    try {
      const result = await api.checkSpotifyConnection()
      if (!result.ok) setSpotifyCheckError(result.error)
    } catch {
      setSpotifyCheckError('Не удалось проверить подключение к Spotify.')
    } finally {
      setCheckingSpotify(false)
    }
  }

  return (
    <div className="content-page connections-page">
      <h1>Подключения</h1>
      <p className="page-description">
        Аккаунты нужны только для работы с платформами. Локальная коллекция доступна отдельно.
      </p>
      <div className="connections-grid">
        <section className="connection-section">
          <div className="section-symbol vk-symbol">
            <VKIcon size={44} />
          </div>
          <div className="section-main">
            <div className="heading-with-status">
              <h2>VK Музыка</h2>
              <span
                className={`status-badge ${
                  data.vk?.state === 'connected'
                    ? 'connected'
                    : data.vk?.state === 'sign-in'
                      ? 'attention'
                      : data.vk?.state === 'error'
                        ? 'error'
                        : data.vk?.state === 'checking'
                          ? 'checking'
                          : 'unknown'
                }`}
              >
                <span className="status-dot" />
                {data.vk?.state === 'connected'
                  ? 'Подключён'
                  : data.vk?.state === 'sign-in'
                    ? 'Требуется вход'
                    : data.vk?.state === 'error'
                      ? 'Ошибка соединения'
                      : data.vk?.state === 'checking'
                        ? 'Проверка связи…'
                        : 'Не проверен'}
              </span>
            </div>
            <div className="button-row">
              <button type="button" disabled={isVKChecking} onClick={() => void checkVK()}>
                {isVKChecking ? 'Проверяем подключение…' : 'Проверить подключение'}
              </button>
              <OpenVKReportsButton />
            </div>
            {(data.vk?.message || checkError) && (
              <p className="helper-text" role="status">
                {checkError ?? data.vk?.message}
                {data.vk?.checkedAt && !checkError && (
                  <>
                    {' '}
                    Проверено{' '}
                    <time dateTime={data.vk.checkedAt}>
                      {new Date(data.vk.checkedAt).toLocaleString('ru-RU', {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </time>
                    .
                  </>
                )}
              </p>
            )}
            <p>
              Войди в отдельном окне и открой «Моя музыка». Сбор начнётся с первой записи и будет
              постепенно прокручивать список. Оставь окно VK открытым.
            </p>
            <label className="field vk-export-count">
              Число записей в VK, если известно
              <input
                type="number"
                min="1"
                max="1000000"
                step="1"
                placeholder="Необязательно"
                value={vkExpected}
                disabled={busy === 'extract'}
                aria-invalid={invalidVKCount}
                onChange={(event) => onVKExpectedChange(event.target.value)}
              />
            </label>
            {invalidVKCount && (
              <p className="inline-warning">
                Укажи целое число от 1 до 1 000 000 или оставь поле пустым.
              </p>
            )}
            <div className="button-row">
              <button className="primary" disabled={!!busy} onClick={onOpenVK}>
                Открыть VK
                <ArrowRight size={16} aria-hidden="true" />
              </button>
              <button disabled={!!busy || invalidVKCount} onClick={onExtractVK}>
                {busy === 'extract' ? (
                  <LoaderCircle className="spinning" size={16} aria-hidden="true" />
                ) : (
                  <Download size={16} aria-hidden="true" />
                )}
                Выгрузить мой список
              </button>
              <button disabled={!!busy} onClick={onClearVK}>
                Выйти из VK
              </button>
            </div>
            {busy === 'extract' && (
              <div className="vk-extraction">
                <div role="status" aria-live="polite">
                  <strong>
                    Собрано: {formatCount(vkProgress?.collected ?? 0)}
                    {(vkProgress?.expected ?? vkExpectedCount) !== null
                      ? ` из ${formatRecordsGenitive((vkProgress?.expected ?? vkExpectedCount)!)}`
                      : ` ${pluralize(vkProgress?.collected ?? 0, ['запись', 'записи', 'записей'])}`}
                  </strong>
                  <p>{vkProgress?.message ?? 'Возвращаемся к началу списка…'}</p>
                </div>
                <button onClick={onCancelVKExtraction}>Остановить сбор</button>
              </div>
            )}
            <p className="helper-text">
              После выгрузки сравни количество и крайние записи. Недоступные в VK треки сохраняются
              как записи списка; для переноса понадобится собственный аудиофайл.
            </p>
            <VKSettings settings={data.settings} busy={!!busy} save={onSaveVKSettings} />
          </div>
        </section>
        <section className="connection-section">
          <div className="section-symbol spotify-symbol">
            <SpotifyIcon size={44} />
          </div>
          <div className="section-main">
            <div className="heading-with-status">
              <h2>Spotify</h2>
              <span className={`status-badge ${spotifyBadgeClass}`}>
                <span className="status-dot" />
                {spotifyBadgeLabel}
              </span>
            </div>
            <div className="button-row">
              <button
                type="button"
                disabled={isSpotifyChecking}
                onClick={() => void checkSpotify()}
              >
                {isSpotifyChecking ? 'Проверяем подключение…' : 'Проверить подключение'}
              </button>
              <button type="button" onClick={onOpenSpotifyPanel}>
                Открыть страницу Spotify
              </button>
            </div>
            {spotifyStatusText && (
              <p className="helper-text" role="status">
                {spotifyStatusText}
                {spotifyCheckedAt && !spotifyCheckError && !isSpotifyChecking && (
                  <>
                    {' '}
                    Проверено{' '}
                    <time dateTime={spotifyCheckedAt}>
                      {new Date(spotifyCheckedAt).toLocaleString('ru-RU', {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </time>
                    .
                  </>
                )}
              </p>
            )}
            <p>
              Поиск через страницу Spotify работает внутри VKSpot. Если понадобится вход, он
              откроется здесь же.
            </p>
            <div className="spotify-api-block" style={{ marginTop: '20px' }}>
              <h3 style={{ fontSize: '15px', marginBottom: '8px', fontWeight: 600 }}>
                Spotify API — подключение для переноса
              </h3>
              <SpotifySettings
                settings={data.settings}
                busy={!!busy}
                connected={data.spotify.connected}
                save={onSaveSpotifySettings}
                connect={onConnectSpotify}
                disconnect={onDisconnectSpotify}
              />
              <button className="text-button" onClick={onOpenSpotifyDev}>
                Открыть Spotify Developer
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
        <section className="connection-section">
          <div className="section-symbol neutral-symbol">
            <FileAudio size={28} aria-hidden="true" />
          </div>
          <div className="section-main">
            <h2>Локальные файлы и настольный Spotify</h2>
            <p>
              Подбор локальных файлов из папки, проверка форматов, подготовка копий с тегами и
              перенос проходят по шагам внутри открытой коллекции.
            </p>
            <div className="button-row">
              {collection && (
                <button disabled={!!busy} onClick={onOpenLocalStage}>
                  <FolderOpen size={16} aria-hidden="true" />
                  Локальные файлы коллекции
                </button>
              )}
              <button disabled={!!busy} onClick={onOpenSpotifyDesktop}>
                Открыть Spotify
              </button>
            </div>
            <details className="advanced-options">
              <summary>Как работают локальные файлы</summary>
              <p className="helper-text">
                VKSpot не скачивает аудио из VK — файлы подбираются из твоих папок на диске.
                Подготовка создаёт копии с чистыми ID3-тегами и меткой коллекции (исходники не
                изменяются), а при наличии системного ffmpeg может перевести FLAC/OGG/OPUS/WAV в MP3
                для Spotify Local Files.
              </p>
            </details>
          </div>
        </section>
      </div>
    </div>
  )
}

export default ConnectionsView
