import type { ViewState } from '../../../shared/sync'

export type StartupConnectionWarning = {
  key: string
  severity: 'error' | 'attention'
  message: string
  actionKind: 'connections' | 'vk'
  actionLabel: string
  targets: { vk: boolean; spotify: boolean }
}

export function buildStartupConnectionWarning(
  data: ViewState | null,
): StartupConnectionWarning | null {
  if (!data) return null
  const vk = data.vk
  const spotify = data.spotify

  const vkError = vk?.state === 'error' && vk.origin === 'startup'
  const vkExpired = vk?.state === 'sign-in' && vk.sessionExpired === true && vk.origin === 'startup'

  const spotifyWebError = spotify.web?.state === 'error' && spotify.web.origin === 'startup'
  const spotifyApiExpired = spotify.state === 'expired' && spotify.origin === 'startup'
  const spotifyApiError =
    Boolean(spotify.hasSession) && spotify.state === 'error' && spotify.origin === 'startup'

  const hasVK = vkError || vkExpired
  const hasSpotify = spotifyWebError || spotifyApiExpired || spotifyApiError
  if (!hasVK && !hasSpotify) return null

  const key = [
    vkError ? `vk-err:${vk?.checkedAt ?? ''}` : '',
    vkExpired ? `vk-exp:${vk?.checkedAt ?? ''}` : '',
    spotifyWebError ? `sp-web:${spotify.web?.checkedAt ?? ''}` : '',
    spotifyApiExpired ? `sp-exp:${spotify.checkedAt ?? ''}` : '',
    spotifyApiError ? `sp-api:${spotify.checkedAt ?? ''}` : '',
  ]
    .filter(Boolean)
    .join('|')

  const targets = { vk: hasVK, spotify: hasSpotify }

  if (hasVK && hasSpotify) {
    if (vkError && (spotifyWebError || spotifyApiError)) {
      return {
        key,
        severity: 'error',
        message: 'Нет связи с VK и Spotify. Проверь интернет или настройки прокси.',
        actionKind: 'connections',
        actionLabel: 'Открыть подключения',
        targets,
      }
    }
    if (vkExpired && spotifyApiExpired && !spotifyWebError && !spotifyApiError) {
      return {
        key,
        severity: 'attention',
        message: 'Сессии VK и Spotify истекли — потребуется повторный вход.',
        actionKind: 'connections',
        actionLabel: 'Открыть подключения',
        targets,
      }
    }
    const parts: string[] = []
    if (vkError) parts.push('VK не отвечает')
    else if (vkExpired) parts.push('сессия VK истекла')
    if (spotifyApiExpired) parts.push('сессия Spotify API истекла')
    else if (spotifyWebError || spotifyApiError) parts.push('Spotify не отвечает')
    return {
      key,
      severity: vkError || spotifyWebError || spotifyApiError ? 'error' : 'attention',
      message: `Проблема при проверке подключений: ${parts.join(', ')}.`,
      actionKind: 'connections',
      actionLabel: 'Открыть подключения',
      targets,
    }
  }

  if (vkExpired) {
    return {
      key,
      severity: 'attention',
      message: 'Сессия VK истекла — нужно войти снова.',
      actionKind: 'vk',
      actionLabel: 'Открыть VK',
      targets,
    }
  }

  if (vkError) {
    return {
      key,
      severity: 'error',
      message: `VK: ${vk?.message || 'не удалось подключиться. Проверь сеть или прокси.'}`,
      actionKind: 'connections',
      actionLabel: 'Открыть подключения',
      targets,
    }
  }

  if (spotifyApiExpired && !spotifyWebError) {
    return {
      key,
      severity: 'attention',
      message: 'Сессия Spotify API истекла. Подключись снова в разделе «Подключения».',
      actionKind: 'connections',
      actionLabel: 'Открыть подключения',
      targets,
    }
  }

  const spotifyReason =
    (spotifyWebError ? spotify.web?.message : undefined) ||
    (spotifyApiError ? spotify.message : undefined) ||
    'не удалось подключиться. Проверь сеть или настройки прокси.'
  return {
    key,
    severity: 'error',
    message: `Spotify: ${spotifyReason}`,
    actionKind: 'connections',
    actionLabel: 'Открыть подключения',
    targets,
  }
}
