import type { VKAudioTrack, VKAudioResult } from './audio'
import type { VKEvidence } from './diagnostics'

type VKPagePlaybackResult = VKAudioResult & {
  needsCleanReload?: boolean
  evidence?: VKEvidence
  failureReason?: 'sign-in' | 'not-found' | 'search-incomplete' | 'error'
  elapsed?: number | null
  duration?: number | null
}

type ConfirmedPlayback = {
  identity: { id: string; title: string; artist: string }
  readRow: () => { active: boolean; time: string; node?: HTMLElement } | undefined
  media?: HTMLMediaElement
  duration: number | null
  elapsed: number | null
  advancedAt: number
}

let confirmedPlayback: ConfirmedPlayback | undefined
let searchEvidence: VKEvidence = {}

export function readVKSearchEvidence(): VKEvidence {
  return searchEvidence
}

export type VKAudioVolumeResult = {
  mediaUpdated: boolean
  sliderUpdated: boolean
}

export type VKPlaybackInspection = {
  status: 'playing' | 'paused' | 'other-track' | 'advertising' | 'idle' | 'ended' | 'unknown'
  elapsed: number | null
  duration: number | null
  titleMatch?: boolean
  artistMatch?: boolean
  rowActive?: boolean
  clockAdvanced?: boolean
}

const trackRowSelector =
  '.audio_row, .audio_item, [data-testid="MusicTrackRow"], [class*="MusicTrackRow_root"], [class*="MusicTrackRow__root"], [data-testentitytag="audio"]'
const trackSelector = trackRowSelector + ', [data-audio-id], [data-full-id], [data-audio]'
const libraryScopes = [
  '[data-testid="AudioCatalog_SectionMyTracks"]',
  '#au_search_items',
  '.audio_page__audio_rows_list',
  '[data-testid="MusicTracksList"]',
  '[data-testid="MusicTrackList"]',
]

const isElementVisible = (node: Element): boolean => {
  const style = getComputedStyle(node)
  return (
    node.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden'
  )
}

function findMusicSearchInput(): HTMLInputElement | null {
  const candidates = [
    ...document.querySelectorAll<HTMLInputElement>(
      '[data-testid="MusicSearchInput"], input#audio_search, input.audio_search__input, input[type="search"], input[type="text"]',
    ),
  ]
  return (
    candidates.find((input) => {
      if (!isElementVisible(input) || input.disabled || input.readOnly) return false
      if (input.closest('header, #page_header_cont, [role="banner"]')) return false
      if (input.matches('[data-testid="MusicSearchInput"], #audio_search, .audio_search__input')) {
        return true
      }
      const hint = `${input.placeholder ?? ''} ${input.getAttribute('aria-label') ?? ''}`
      return /поиск музыки|поиск аудио|search music|search audio/i.test(hint)
    }) ?? null
  )
}

export function inspectVKLibraryPage() {
  return {
    link: readVKLibraryLink(),
    signIn: isVKSignInPage(),
    pageError: [
      ...document.querySelectorAll('.error_page, [data-testid*="error"], [role="alert"]'),
    ].some(
      (node) =>
        node.getClientRects().length > 0 &&
        /страница не найдена|ошибка загрузки|не удалось загрузить|page not found|something went wrong/i.test(
          node.textContent ?? '',
        ),
    ),
    personalContent: [
      ...document.querySelectorAll(
        trackSelector +
          ', [data-testid="AudioCatalog_Empty"], [data-testid="MusicTracksList_Empty"], .audio_page__empty',
      ),
    ].some(
      (node) =>
        node.getClientRects().length > 0 &&
        getComputedStyle(node).visibility !== 'hidden' &&
        !node.closest(
          'aside, [data-testid*="Recommendation"], [data-testid*="Recent"], [data-testid*="PlaylistSnippet"]',
        ),
    ),
    hasLibrary: !!document.querySelector(
      [trackSelector, ...libraryScopes, '[role="dialog"]', 'img[src*="captcha"]'].join(','),
    ),
    hasSearchInput: Boolean(findMusicSearchInput()),
  }
}

/** Public DOM only. Executed in an isolated world; no page globals or credentials are read. */
export function readVKLibraryLink(): string | null {
  const tab =
    document.querySelector<HTMLAnchorElement>('[data-testid="AudioCatalog_Tabs_Tab_all"]') ??
    [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/audios"]')].find((link) =>
      /^(?:моя музыка|мои аудиозаписи|my music|my audio)$/i.test(
        (link.textContent ?? '').replace(/\s+/g, ' ').trim(),
      ),
    ) ??
    [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/audios"]')].find((link) =>
      /моя музыка|мои аудиозаписи|my music|my audio/i.test(link.textContent ?? ''),
    ) ??
    [
      ...document.querySelectorAll<HTMLAnchorElement>('a[href*="/audios"][href*="section=all"]'),
    ].find((link) => !/[?&]block=/.test(link.href))
  return tab?.href ?? null
}

export function hasVisibleVKSignInForm(): boolean {
  const visible = (node: Element) => {
    const style = getComputedStyle(node)
    return (
      node.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden'
    )
  }
  return (
    [
      ...document.querySelectorAll(
        'input[type="password"], #login_mobile, .login_form, .vkc__AuthRoot__content, [data-test-id="login-form"], [data-testid="login-form"]',
      ),
    ].some(visible) ||
    [...document.querySelectorAll('form[action]')].some(
      (form) => visible(form) && /login|auth|sign.?in/i.test(form.getAttribute('action') ?? ''),
    )
  )
}

export function isVKSignInPage(): boolean {
  return (
    hasVisibleVKSignInForm() ||
    /^(?:login|id)\.vk\./.test(location.hostname) ||
    location.pathname.startsWith('/join')
  )
}

/** Cancels the scanner before pausing; never clicks a control that can start playback. */
export function stopVKAudioPage(): { stopped: boolean } {
  const world = globalThis as typeof globalThis & { __VKSPOT_AUDIO__?: { cancelled: boolean } }
  if (world.__VKSPOT_AUDIO__) world.__VKSPOT_AUDIO__.cancelled = true
  const visible = (node: Element) =>
    node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
  const clean = (value: string) =>
    value
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const isPauseIntent = (value: string) => {
    const text = clean(value)
    return (
      /(?:^|\s)(?:приостановить|поставить на паузу|пауза|паузу|pause)(?:\s|$)/i.test(text) &&
      !/(?:начать|воспроизвести|слушать|продолжить|play|resume)/i.test(text)
    )
  }
  const rowScope =
    '.audio_row, .audio_item, [data-testid="MusicTrackRow"], [data-audio-id], [data-testentitytag="audio"]'
  let clicked = false
  const top = [
    ...document.querySelectorAll<HTMLElement>('[data-testid="TopAudioPlayer_TogglePlayAction"]'),
  ].find(visible)
  if (top) {
    const label = `${top.textContent ?? ''} ${top.getAttribute('aria-label') ?? ''}`
    if (isPauseIntent(label)) {
      top.click()
      clicked = true
    }
  } else {
    const barPause = [...document.querySelectorAll<HTMLElement>('button, [role="button"]')].find(
      (node) => {
        if (!visible(node) || node.closest(rowScope)) return false
        const text = clean(node.textContent ?? '')
        const aria = clean(node.getAttribute('aria-label') ?? '')
        if (/звук|громкост|перемеш|повтор|mute|volume|shuffle|repeat/i.test(`${text} ${aria}`)) {
          return false
        }
        return isPauseIntent(text) || isPauseIntent(aria)
      },
    )
    if (barPause) {
      barPause.click()
      clicked = true
    } else {
      const rowPause =
        [
          ...document.querySelectorAll<HTMLElement>(
            '[data-testid="MusicTrackRow_Pause"], button[aria-label="Пауза"], button[aria-label="Pause"], .audio_row_playing .audio_row__play_btn',
          ),
        ].find(visible) ??
        [
          ...document.querySelectorAll<HTMLElement>(
            'button[aria-label], [role="button"][aria-label]',
          ),
        ].find((node) => visible(node) && isPauseIntent(node.getAttribute('aria-label') ?? ''))
      if (rowPause) {
        rowPause.click()
        clicked = true
      }
    }
  }
  let mediaStopped = false
  document.querySelectorAll<HTMLMediaElement>('audio, video').forEach((media) => {
    if (!media.paused) mediaStopped = true
    media.pause()
  })
  return { stopped: clicked || mediaStopped }
}

/** Public DOM only. Executed in an isolated world; sets VK player and media volume (0-100). */
export function setVKAudioVolume(volume: number): VKAudioVolumeResult {
  const pct = Math.max(0, Math.min(100, Math.round(Number(volume))))
  const ratio = pct / 100
  let mediaUpdated = false
  for (const media of document.querySelectorAll<HTMLMediaElement>('audio, video')) {
    media.volume = ratio
    media.muted = pct === 0
    mediaUpdated = true
  }
  const visible = (node: Element) => {
    const style = getComputedStyle(node)
    return (
      node.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden'
    )
  }
  const clean = (value: string) =>
    value
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const isProgressOrSeekSlider = (el: HTMLElement): boolean => {
    const meta = [
      el.getAttribute('aria-label') ?? '',
      el.getAttribute('data-testid') ?? '',
      el.className ?? '',
      el.id ?? '',
    ].join(' ')
    if (/progress|seek|timeline|duration|перемот|прогресс|позиц|время/i.test(meta)) return true
    if (/volume|громкост|звук/i.test(meta)) return false
    const maxAttr = Number(el.getAttribute('aria-valuemax'))
    if (Number.isFinite(maxAttr) && maxAttr > 100) return true
    const rect = el.getBoundingClientRect()
    if (rect.width > 180) return true
    return false
  }
  const muteBtn =
    [...document.querySelectorAll<HTMLElement>('button, [role="button"]')].find((el) => {
      if (!visible(el)) return false
      const label = clean(`${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''}`)
      return /выключить звук|включить звук|без звука|mute|unmute/i.test(label)
    }) ?? null

  const findVolumeSlider = (): HTMLElement | null => {
    const explicit = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid*="Volume" i] [role="slider"], [data-testid*="Volume" i] input[type="range"], [role="slider"][aria-label*="громкост" i], [role="slider"][aria-label*="звук" i], [role="slider"][aria-label*="volume" i], input[type="range"][aria-label*="громкост" i], input[type="range"][aria-label*="volume" i], .audio_page_player_volume_slider, .top_audio_player_volume_slider',
      ),
    ].find((el) => visible(el) && !isProgressOrSeekSlider(el))
    if (explicit) return explicit

    let wrap = muteBtn?.parentElement ?? null
    for (let depth = 0; depth < 2 && wrap; depth++) {
      const candidate = [
        ...wrap.querySelectorAll<HTMLElement>('[role="slider"], input[type="range"]'),
      ].find((el) => {
        if (!visible(el) || isProgressOrSeekSlider(el)) return false
        const rect = el.getBoundingClientRect()
        return rect.width >= 20 && rect.width <= 180
      })
      if (candidate) return candidate
      wrap = wrap.parentElement
    }
    return null
  }

  let slider = findVolumeSlider()
  if (!slider && muteBtn) {
    muteBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    muteBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    muteBtn.parentElement?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    slider = findVolumeSlider()
  }

  let sliderUpdated = false
  if (slider) {
    if (muteBtn && pct > 0) {
      const label = clean(
        `${muteBtn.textContent ?? ''} ${muteBtn.getAttribute('aria-label') ?? ''}`,
      )
      if (/включить звук|unmute/i.test(label)) muteBtn.click()
    }
    if (slider.tagName === 'INPUT' && (slider as HTMLInputElement).type === 'range') {
      const input = slider as HTMLInputElement
      const min = Number.isFinite(Number(input.min)) && input.min !== '' ? Number(input.min) : 0
      const max = Number.isFinite(Number(input.max)) && input.max !== '' ? Number(input.max) : 1
      const target = min + (max - min) * ratio
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      if (setter) setter.call(input, String(target))
      else input.value = String(target)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
      sliderUpdated = true
    } else {
      const rect = slider.getBoundingClientRect()
      if (rect.width > 0) {
        const x = rect.left + rect.width * ratio
        const y = rect.top + rect.height / 2
        const downOpts = {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          button: 0,
          buttons: 1,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
        }
        const upOpts = { ...downOpts, buttons: 0 }
        slider.dispatchEvent(new PointerEvent('pointerdown', downOpts))
        slider.dispatchEvent(new MouseEvent('mousedown', downOpts))
        slider.dispatchEvent(new PointerEvent('pointermove', downOpts))
        slider.dispatchEvent(new MouseEvent('mousemove', downOpts))
        slider.dispatchEvent(new PointerEvent('pointerup', upOpts))
        slider.dispatchEvent(new MouseEvent('mouseup', upOpts))
        slider.dispatchEvent(new MouseEvent('click', upOpts))
        sliderUpdated = true
      }
    }
  }
  return { mediaUpdated, sliderUpdated }
}

/** DOM helpers shared by the isolated VK playback controls. */
export function createVKAudioHelpers(applyVolumeFn: typeof setVKAudioVolume) {
  const durationPattern = /^\d+(?::\d{2}){1,2}$/
  const clockPattern = /^[−-]?\d+(?::\d{2}){1,2}$/

  const visible = (node: Element) => {
    const style = getComputedStyle(node)
    return (
      node.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden'
    )
  }
  const firstVisible = (sel: string) =>
    [...document.querySelectorAll<HTMLElement>(sel)].find(visible)
  const cleanSpaces = (text: string) =>
    text
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const normal = (text: string) =>
    text
      .normalize('NFKC')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\u00a0/g, ' ')
      .replace(/[—–−]/g, '-')
      .replace(/[’‘`]/g, "'")
      .replace(/[«»“”]/g, '"')
      .toLocaleLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' ')
      .trim()

  const looseArtist = (text: string) =>
    normal(text)
      .replace(/\s*(?:,|&|feat\.?|ft\.?|x|×)\s*/gi, ', ')
      .replace(/\s+/g, ' ')
      .trim()

  const looseTitle = (text: string) =>
    normal(text)
      .replace(/\(\s+/g, '(')
      .replace(/\s+\)/g, ')')
      .replace(/\[\s+/g, '[')
      .replace(/\s+\]/g, ']')

  const matchesMeta = (
    actualTitle: string,
    actualArtist: string,
    expectedTitle: string,
    expectedArtist: string,
  ): boolean => {
    const normTitle = normal(actualTitle)
    const normArtist = normal(actualArtist)
    if (normTitle === expectedTitle && normArtist === expectedArtist) return true
    if (!expectedTitle && !expectedArtist) return false
    const lActualTitle = looseTitle(actualTitle)
    const lExpectedTitle = looseTitle(expectedTitle)
    const titleOk =
      !expectedTitle ||
      lActualTitle === lExpectedTitle ||
      (lActualTitle.length >= 3 &&
        (lExpectedTitle.startsWith(`${lActualTitle} (`) ||
          lExpectedTitle.startsWith(`${lActualTitle} -`) ||
          lExpectedTitle.startsWith(`${lActualTitle} [`)))
    const lActualArtist = looseArtist(actualArtist)
    const lExpectedArtist = looseArtist(expectedArtist)
    const actualTokens = lActualArtist
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
    const expectedTokens = lExpectedArtist
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
    const artistOk =
      !expectedArtist ||
      lActualArtist === lExpectedArtist ||
      (actualTokens.length > 0 &&
        expectedTokens.length > 0 &&
        (actualTokens.every((t) => expectedTokens.includes(t)) ||
          expectedTokens.every((t) => actualTokens.includes(t))))
    return titleOk && artistOk
  }

  const parseClock = (raw: string): { seconds: number; countdown: boolean } | null => {
    const trimmed = cleanSpaces(raw)
    if (!clockPattern.test(trimmed)) return null
    const countdown = trimmed.startsWith('-') || trimmed.startsWith('−')
    const parts = trimmed.replace(/^[−-]/, '').split(':').map(Number)
    if (parts.some((n) => !Number.isFinite(n))) return null
    const seconds = parts.reduce((total, part) => total * 60 + part, 0)
    if (seconds < 0 || (countdown && seconds === 0)) return null
    return { seconds, countdown }
  }

  const readSpacedText = (root: Element | null | undefined): string => {
    if (!root) return ''
    let out = ''
    const append = (chunk: string) => {
      if (!chunk) return
      if (/^\s+$/.test(chunk)) {
        if (out && !/[\s([«]$/.test(out)) out += ' '
        return
      }
      if (out && !/[\s([«]$/.test(out) && !/^[\s,;.!?)\]»]/.test(chunk)) out += ' '
      out += chunk
    }
    const visit = (node: Node) => {
      if (node.nodeType === 3) {
        append(node.textContent ?? '')
        return
      }
      if (node.nodeType !== 1) return
      const el = node as Element
      if (el.tagName.toLowerCase() === 'svg' || el.getAttribute('aria-hidden') === 'true') return
      for (const child of el.childNodes) visit(child)
    }
    visit(root)
    return out.replace(/\s+/g, ' ').trim()
  }

  const isPlayButtonLabel = (label: string) =>
    /^(?:воспроизвести|слушать|начать прослушивание|продолжить|play|resume)$/i.test(
      cleanSpaces(label),
    )

  const isPauseButtonLabel = (label: string) => {
    const text = cleanSpaces(label)
    return (
      /(?:^|\s)(?:приостановить|поставить на паузу|пауза|паузу|pause)(?:\s|$)/i.test(text) &&
      !/(?:начать|воспроизвести|слушать|продолжить|play|resume)/i.test(text)
    )
  }

  const findPlayerBar = (): HTMLElement | null => {
    const legacyAnchor =
      firstVisible('[data-testid="AudioPlayerBlock_LayoutGroups"]') ??
      firstVisible('[data-testid="TopAudioPlayer_TogglePlayAction"]') ??
      firstVisible('[data-testid="AudioPlayerBlock_AudioTitle"]')
    if (legacyAnchor) {
      let box: HTMLElement | null = legacyAnchor
      let best: HTMLElement | null = legacyAnchor.parentElement ?? legacyAnchor
      for (let depth = 0; depth < 6 && box; depth++) {
        const rect = box.getBoundingClientRect()
        if (rect.height > 180) break
        if (rect.width >= 300) best = box
        box = box.parentElement
      }
      if (best) return best
    }

    const classic = firstVisible(
      '.audio_page_player, .top_audio_player, [data-testid="AudioPlayerBlock"]',
    )
    if (classic) return classic

    for (const nav of document.querySelectorAll<HTMLElement>('button, [role="button"]')) {
      if (!visible(nav) || nav.closest('[aria-label="Аудиоплеер"]')) continue
      const label = cleanSpaces(`${nav.textContent ?? ''} ${nav.getAttribute('aria-label') ?? ''}`)
      if (!/^(?:предыдущая аудиозапись|следующая аудиозапись|previous|next)/i.test(label)) continue
      let box: HTMLElement | null = nav.parentElement
      for (let depth = 0; depth < 8 && box; depth++) {
        const rect = box.getBoundingClientRect()
        if (rect.height > 160) break
        if (rect.width >= 360) {
          const hasToggle = [...box.querySelectorAll<HTMLElement>('button, [role="button"]')].some(
            (btn) => {
              if (!visible(btn)) return false
              const text = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`
              return isPauseButtonLabel(text) || isPlayButtonLabel(text)
            },
          )
          const hasPlayerCues =
            [...box.querySelectorAll('span, div')].some(
              (el) =>
                el.children.length === 0 && clockPattern.test(cleanSpaces(el.textContent ?? '')),
            ) ||
            box.querySelector('a') !== null ||
            [...box.querySelectorAll<HTMLElement>('button, [role="button"]')].some((btn) =>
              /повторять|перемешку|выключить звук|repeat|shuffle|mute/i.test(
                `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`,
              ),
            )
          if (hasToggle && hasPlayerCues) return box
        }
        box = box.parentElement
      }
    }
    return null
  }

  const readPlayerBar = (expected: { title: string; artist: string }) => {
    const legacyAdvert =
      firstVisible('[data-testid="AudioPlayerBlock_Advertising_Title"]') ??
      firstVisible('[data-testid*="Advert" i]')
    const legacyTitleEl = firstVisible('[data-testid="AudioPlayerBlock_AudioTitle"]')
    const legacyArtistEl =
      firstVisible('[data-testid="audioplayeraudioinfo-extra"]') ??
      firstVisible('[data-testid="AudioPlayerBlock_Authors"]')
    const legacyToggleEl = firstVisible('[data-testid="TopAudioPlayer_TogglePlayAction"]')
    const legacyTimerEl = firstVisible('[data-testid="AudioPlayerBlock_ProgressTimer"]')
    if (legacyTitleEl || legacyToggleEl || legacyAdvert) {
      const advertising = !!legacyAdvert && visible(legacyAdvert)
      const toggleLabel = `${legacyToggleEl?.textContent ?? ''} ${legacyToggleEl?.getAttribute('aria-label') ?? ''}`
      const running = isPauseButtonLabel(toggleLabel)
      const legacyTitle = legacyTitleEl?.textContent ?? ''
      const legacyArtist = legacyArtistEl?.textContent ?? ''
      const matches = matchesMeta(legacyTitle, legacyArtist, expected.title, expected.artist)
      const playerRunning = running && matches && !advertising
      const playerTimer = playerRunning ? legacyTimerEl?.textContent?.trim() : undefined
      const titleKnown = Boolean(normal(legacyTitle))
      const artistKnown = Boolean(normal(legacyArtist))
      const hasOtherTrackPlaying = running && !advertising && titleKnown && artistKnown && !matches
      return {
        advertising,
        playerRunning,
        playerTimer,
        running,
        clockText: legacyTimerEl?.textContent?.trim(),
        titleMatch: titleKnown ? matchesMeta(legacyTitle, '', expected.title, '') : undefined,
        artistMatch: artistKnown ? matchesMeta('', legacyArtist, '', expected.artist) : undefined,
        hasOtherTrackPlaying,
        barFound: true,
        barMatches: matches,
        toggleButton: legacyToggleEl ?? null,
        bar: findPlayerBar(),
      }
    }

    const bar = findPlayerBar()

    const headerMini = firstVisible('[aria-label="Аудиоплеер"]')
    const headerContainer = headerMini?.closest('li, div') ?? headerMini?.parentElement ?? null
    const headerToggle = headerContainer
      ? ([...headerContainer.querySelectorAll<HTMLElement>('button, [role="button"]')].find(
          (btn) => {
            if (!visible(btn)) return false
            const text = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`
            return isPauseButtonLabel(text) || isPlayButtonLabel(text)
          },
        ) ?? null)
      : null
    const headerRunning = Boolean(
      headerToggle &&
      isPauseButtonLabel(
        `${headerToggle.textContent ?? ''} ${headerToggle.getAttribute('aria-label') ?? ''}`,
      ),
    )
    const headerRaw = cleanSpaces(headerMini?.textContent ?? '')
    const headerParts = headerRaw.split(/\s+[—–-]\s+/)
    const headerMatches =
      Boolean(expected.title || expected.artist) &&
      (normal(headerRaw) === normal(`${expected.artist} - ${expected.title}`) ||
        (headerParts.length >= 2 &&
          matchesMeta(
            headerParts.slice(1).join(' - '),
            headerParts[0],
            expected.title,
            expected.artist,
          )))

    let barRunning = false
    let barMatches = false
    let barTimer: string | undefined
    let advertising = false
    let barToggle: HTMLElement | null = null
    let barTitle = ''
    let barArtist = ''

    if (bar) {
      barToggle =
        [...bar.querySelectorAll<HTMLElement>('button, [role="button"]')].find((btn) => {
          if (!visible(btn)) return false
          const text = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`
          return isPauseButtonLabel(text) || isPlayButtonLabel(text)
        }) ?? null
      barRunning = Boolean(
        barToggle &&
        isPauseButtonLabel(
          `${barToggle.textContent ?? ''} ${barToggle.getAttribute('aria-label') ?? ''}`,
        ),
      )
      const clockEls = [...bar.querySelectorAll('span, div')].filter(
        (el) =>
          el.children.length === 0 &&
          visible(el) &&
          clockPattern.test(cleanSpaces(el.textContent ?? '')),
      )
      barTimer = clockEls[0]?.textContent?.trim()
      const barLinks = [...bar.querySelectorAll<HTMLAnchorElement>('a')].filter(
        (a) => visible(a) && Boolean(readSpacedText(a)),
      )
      const isArtistHref = (href: string) =>
        /^\/artist\//i.test(href) || /[?&]performer=/i.test(href)
      const isLibraryNavHref = (href: string) => /^\/audios(?:-?\d+|\b)/i.test(href)
      const titleLink =
        barLinks.find((a) => {
          const href = a.getAttribute('href') ?? ''
          return /^\/audio(?:-?\d+|[a-f0-9]+)/i.test(href) && !/[?&]performer=/i.test(href)
        }) ??
        barLinks.find((a) => {
          const href = a.getAttribute('href') ?? ''
          return !isArtistHref(href) && !isLibraryNavHref(href)
        }) ??
        barLinks[0]
      const explicitArtistLinks = barLinks.filter(
        (a) => a !== titleLink && isArtistHref(a.getAttribute('href') ?? ''),
      )
      const artistLinks =
        explicitArtistLinks.length > 0
          ? explicitArtistLinks
          : barLinks.filter(
              (a) => a !== titleLink && !isLibraryNavHref(a.getAttribute('href') ?? ''),
            )
      barTitle = readSpacedText(titleLink)
      if (artistLinks.length === 1) {
        barArtist = readSpacedText(artistLinks[0])
      } else if (artistLinks.length > 1) {
        let artistContainer: HTMLElement | null = artistLinks[0].parentElement
        while (artistContainer && !artistLinks.every((a) => artistContainer!.contains(a))) {
          artistContainer = artistContainer.parentElement
        }
        barArtist =
          artistContainer && (!titleLink || !artistContainer.contains(titleLink))
            ? readSpacedText(artistContainer)
            : artistLinks
                .map((a) => readSpacedText(a))
                .filter(Boolean)
                .join(', ')
      }
      if (!barTitle || !barArtist) {
        const nonControlTexts = [...bar.querySelectorAll('span, div, a')]
          .filter(
            (el) =>
              visible(el) &&
              !el.closest('button, [role="button"]') &&
              !el.querySelector('button, [role="button"]') &&
              !clockPattern.test(cleanSpaces(el.textContent ?? '')),
          )
          .map((el) => readSpacedText(el))
          .filter((text) => text && !clockPattern.test(text))
        if (!barTitle && expected.title) {
          const matchedTitle = nonControlTexts.find((text) =>
            matchesMeta(text, '', expected.title, ''),
          )
          if (matchedTitle) barTitle = matchedTitle
        }
        if (!barArtist && expected.artist) {
          const matchedArtist = nonControlTexts.find((text) =>
            matchesMeta('', text, '', expected.artist),
          )
          if (matchedArtist) barArtist = matchedArtist
        }
      }
      barMatches = matchesMeta(barTitle, barArtist, expected.title, expected.artist)
      if (barRunning && !barMatches) {
        advertising =
          Boolean(bar.querySelector('[data-testid*="Advert" i], [class*="AudioAd" i]')) ||
          [...bar.querySelectorAll('span, div, a')].some(
            (el) =>
              el.children.length === 0 &&
              visible(el) &&
              /(?:^|\s)(?:реклама|аудиореклама|отключить рекламу|без рекламы|advertising)(?:\s|·|$)/i.test(
                cleanSpaces(el.textContent ?? ''),
              ),
          )
      }
    }

    const playerRunning = bar
      ? barRunning && barMatches && !advertising
      : headerRunning && headerMatches
    const title = bar ? barTitle : headerParts.slice(1).join(' - ')
    const artist = bar ? barArtist : headerParts.length >= 2 ? headerParts[0] : ''
    const hasOtherTrackPlaying =
      (bar ? barRunning : headerRunning) &&
      !advertising &&
      Boolean(normal(title) && normal(artist)) &&
      !(bar ? barMatches : headerMatches)

    return {
      advertising,
      playerRunning,
      playerTimer: playerRunning ? barTimer : undefined,
      running: bar ? barRunning : headerRunning,
      clockText: barTimer,
      titleMatch: title ? matchesMeta(title, '', expected.title, '') : undefined,
      artistMatch: artist ? matchesMeta('', artist, '', expected.artist) : undefined,
      hasOtherTrackPlaying,
      barFound: Boolean(bar || headerMini),
      barMatches: bar ? barMatches : headerMatches,
      toggleButton: bar ? barToggle : headerToggle,
      bar,
    }
  }

  return {
    durationPattern,
    clockPattern,
    visible,
    firstVisible,
    cleanSpaces,
    normal,
    looseTitle,
    looseArtist,
    matchesMeta,
    parseClock,
    readSpacedText,
    findPlayerBar,
    readPlayerBar,
    applyVolume: applyVolumeFn,
  }
}

export type VKAudioHelpers = ReturnType<typeof createVKAudioHelpers>

export async function playVKLibraryTrack(
  track: VKAudioTrack & { skipSearch?: boolean; searchDeadline?: number },
  helpers: VKAudioHelpers,
): Promise<VKPagePlaybackResult> {
  const world = globalThis as typeof globalThis & {
    __VKSPOT_AUDIO__?: { cancelled: boolean; message?: string }
  }
  if (world.__VKSPOT_AUDIO__) world.__VKSPOT_AUDIO__.cancelled = true
  const operation = { cancelled: false, message: 'Ищем запись в «Моей музыке» VK…' }
  world.__VKSPOT_AUDIO__ = operation
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const cancelled = () => operation.cancelled || world.__VKSPOT_AUDIO__ !== operation
  confirmedPlayback = undefined
  searchEvidence = { phase: 'loading-list' }
  const fail = (
    error: string,
    failureReason: VKPagePlaybackResult['failureReason'] = 'error',
  ): VKPagePlaybackResult => ({
    playing: false,
    error,
    failureReason,
    evidence: { ...searchEvidence },
  })
  const signIn = () => fail('Войди в VK в разделе «Подключения» и открой «Мою музыку».', 'sign-in')
  const missing = () =>
    fail(
      'Запись не найдена в личной медиатеке VK. Проверь аккаунт, «Мою музыку» и актуальность исходного списка.',
      'not-found',
    )

  const {
    durationPattern,
    visible,
    cleanSpaces,
    normal,
    looseTitle,
    matchesMeta,
    parseClock,
    readSpacedText,
    readPlayerBar,
    applyVolume,
  } = helpers

  const decode = (value: unknown) => {
    const template = document.createElement('template')
    template.innerHTML = typeof value === 'string' ? value : ''
    return template.content.textContent?.trim() ?? ''
  }

  const excluded =
    'aside, .audioPlaylistSnippet, [data-testid*="PlaylistSnippet"], [data-testid*="Recommendation"], [data-testid*="Recent"], [data-testid*="History"], [data-testid*="Friends"], [data-testid*="Curator"]'

  const isNodePlaying = (node: HTMLElement) =>
    node.matches('[data-playing="1"], .audio_row_playing') ||
    Boolean(node.querySelector('[data-testid="MusicTrackRow_Pause"]')) ||
    [...node.querySelectorAll<HTMLElement>('button[aria-label], [role="button"][aria-label]')].some(
      (btn) => {
        const label = cleanSpaces(btn.getAttribute('aria-label') ?? '')
        return (
          /(?:^|\s)(?:паузу|пауза|приостановить|поставить на паузу|pause)(?:\s|$)/i.test(label) &&
          !/начать|воспроизвести|слушать|play/i.test(label)
        )
      },
    )

  const rowStructure = (node: HTMLElement) => {
    const disabledHost = node.matches('[aria-disabled]')
      ? node
      : ([...node.querySelectorAll<HTMLElement>('[aria-disabled]')].find(
          (el) => el.children.length >= 2,
        ) ?? null)
    let titleBlock: Element | null = null
    let artistBlock: Element | null = null
    let durationCol: Element | null = null
    if (disabledHost && disabledHost.children.length >= 2) {
      const cols = [...disabledHost.children]
      const hasOnlyDuration = (col: Element) => durationPattern.test(col.textContent?.trim() ?? '')
      const hasOnlyMedia = (col: Element) =>
        Boolean(col.querySelector('img')) && !(col.textContent?.trim() ?? '')
      const metaCol =
        cols.find(
          (col) => !hasOnlyMedia(col) && !hasOnlyDuration(col) && col.textContent?.trim(),
        ) ?? cols[1]
      durationCol =
        cols.find((col) => col !== metaCol && hasOnlyDuration(col)) ??
        (cols.length >= 3 ? cols[cols.length - 1] : null)
      if (metaCol) {
        let inner: Element = metaCol
        while (inner.children.length === 1 && inner.firstElementChild?.tagName === 'DIV') {
          inner = inner.firstElementChild
        }
        if (inner.children.length >= 2) {
          titleBlock = inner.children[0]
          const second = inner.children[1]
          if (readSpacedText(second) || !second.querySelector('svg')) {
            artistBlock = second
          }
        } else {
          titleBlock = inner
        }
      }
    }
    return { disabledHost, titleBlock, artistBlock, durationCol }
  }

  const readRowTime = (node: HTMLElement, parts?: ReturnType<typeof rowStructure>): string => {
    const legacy =
      node
        .querySelector(
          '[data-testid="MusicTrackRow_Duration"], .audio_row__duration, .audio_item__duration',
        )
        ?.textContent?.trim() ?? ''
    if (helpers.clockPattern.test(cleanSpaces(legacy))) return cleanSpaces(legacy)
    const { titleBlock, artistBlock, durationCol } = parts ?? rowStructure(node)
    if (durationCol) {
      if (durationCol.children.length === 0) {
        const direct = cleanSpaces(durationCol.textContent ?? '')
        if (helpers.clockPattern.test(direct)) return direct
      }
      const inCol = [...durationCol.querySelectorAll('span, div')].find(
        (el) =>
          el.children.length === 0 && helpers.clockPattern.test(cleanSpaces(el.textContent ?? '')),
      )
      if (inCol) return cleanSpaces(inCol.textContent!)
    }
    const leaves = [...node.querySelectorAll('span, div')].filter((el) => {
      if (el.children.length !== 0) return false
      if (el.closest('a')) return false
      if (titleBlock?.contains(el) || artistBlock?.contains(el)) return false
      return helpers.clockPattern.test(cleanSpaces(el.textContent ?? ''))
    })
    return cleanSpaces(leaves[leaves.length - 1]?.textContent ?? '')
  }

  const read = (node: HTMLElement) => {
    let payload: unknown
    try {
      payload = JSON.parse(node.getAttribute('data-audio') ?? 'null')
    } catch {
      /* Visible fields remain usable. */
    }
    const tuple = Array.isArray(payload) ? payload : null
    const object = payload && !tuple ? (payload as Record<string, unknown>) : {}
    const text = (selectors: string) => node.querySelector(selectors)?.textContent?.trim() ?? ''
    let title =
      text(
        '[data-testid="MusicTrackRow_Title"], .audio_row__title, .audio_item__title, [class*="MusicTrackRow__title"]',
      ) || decode(tuple?.[3] ?? object.title)
    const subtitle = text(
      '[data-testid="MusicTrackRow_Subtitle"], .audio_row__subtitle, .audio_item__subtitle',
    )
    if (subtitle && !title.includes(subtitle)) title += ' ' + subtitle
    const authors = [...node.querySelectorAll('[data-testid="MusicTrackRow_Authors"]')]
    const group = authors[0]?.parentElement
    let artist =
      (authors.length > 1 &&
      group &&
      authors.every((author) => author.parentElement === group) &&
      !group.querySelector('[data-testid="MusicTrackRow_Title"]')
        ? group.textContent?.trim()
        : authors
            .map((author) => author.textContent?.trim())
            .filter(Boolean)
            .join(', ')) ||
      text(
        '.audio_row__performers, .audio_row__performer, .audio_item__performer, [class*="MusicTrackRow__authors"]',
      ) ||
      decode(
        tuple?.[4] ??
          object.artist ??
          object.performer ??
          (Array.isArray(object.main_artists)
            ? object.main_artists.map((item: { name?: string }) => item.name ?? '').join(', ')
            : ''),
      )
    const parts = rowStructure(node)
    if (!title) {
      const titleScope = parts.titleBlock ?? node
      const titleLink = [...titleScope.querySelectorAll<HTMLAnchorElement>('a[href]')].find((a) => {
        const href = a.getAttribute('href') ?? ''
        return /^\/audio(?:-?\d+|[a-f0-9]+)/i.test(href) && !/[?&]performer=/.test(href)
      })
      if (titleLink) {
        title = readSpacedText(titleLink)
      } else if (parts.titleBlock) {
        const candidate = readSpacedText(parts.titleBlock)
        if (candidate && !durationPattern.test(candidate)) title = candidate
      }
    }
    if (!artist) {
      if (parts.artistBlock) {
        const candidate = readSpacedText(parts.artistBlock)
        if (candidate && !durationPattern.test(candidate)) artist = candidate
      }
      if (!artist) {
        const artistLinks = [
          ...(parts.artistBlock ?? node).querySelectorAll<HTMLAnchorElement>(
            'a[href^="/artist/"], a[href*="performer="]',
          ),
        ]
        if (artistLinks.length) {
          const parent = artistLinks[0].parentElement
          if (
            artistLinks.length > 1 &&
            parent &&
            artistLinks.every((a) => a.parentElement === parent) &&
            !parent.querySelector('a[href^="/audio"]:not([href*="performer="])')
          ) {
            artist = readSpacedText(parent)
          } else {
            artist = artistLinks
              .map((a) => readSpacedText(a))
              .filter(Boolean)
              .join(', ')
          }
        }
      }
    }
    const time = readRowTime(node, parts)
    const rawDuration = tuple?.[5] ?? object.duration
    const parsedDuration =
      rawDuration !== undefined &&
      rawDuration !== null &&
      (typeof rawDuration !== 'string' || rawDuration.trim() !== '')
        ? Number(rawDuration)
        : NaN
    const duration = durationPattern.test(time)
      ? time.split(':').reduce((total, part) => total * 60 + Number(part), 0)
      : Number.isFinite(parsedDuration) && parsedDuration >= 0
        ? parsedDuration
        : null
    const id =
      node.getAttribute('data-full-id') ||
      node.getAttribute('data-audio-id') ||
      (tuple?.[0] != null && tuple?.[1] != null
        ? `${tuple[1]}_${tuple[0]}`
        : object.id != null
          ? `${object.owner_id ?? ''}_${object.id}`
          : '')
    const position =
      Number((node.closest('[aria-posinset]') ?? node).getAttribute('aria-posinset')) || null
    const claimedSelector =
      '.audio_row__claimed, .audio_row_claimed, [data-testid*="Blocked"], [data-testid*="Claimed"]'
    const blocked =
      /blocked|unavailable|restricted|deleted|audio_claimed|audio_row_claimed|audio_row__claimed|audio_item_disabled/i.test(
        node.className,
      ) ||
      node.getAttribute('aria-disabled') === 'true' ||
      parts.disabledHost?.getAttribute('aria-disabled') === 'true' ||
      object.is_restricted === true ||
      object.is_deleted === true ||
      node.matches(claimedSelector) ||
      !!node.querySelector(claimedSelector)
    // VK replaces this cell's total duration with elapsed playback time for
    // the current recording, including when it is paused.
    const hasElapsedOverlay =
      Boolean(
        node.querySelector(
          '[data-testid="MusicTrackRow_PlayerProgressBar"], [data-testid="MusicTrackCell_FrequencyBars"], [role="slider"], [role="progressbar"]',
        ),
      ) || isNodePlaying(node)
    return {
      node,
      id: String(id),
      title: normal(title),
      artist: normal(artist ?? ''),
      duration: hasElapsedOverlay ? null : duration,
      position,
      blocked,
    }
  }

  const sectionHeadingText = (section: Element): string => {
    const heading = section.querySelector('h1, h2, h3, [role="heading"]')
    if (!heading || !visible(heading)) return ''
    const clone = heading.cloneNode(true) as Element
    clone.querySelectorAll('a, button').forEach((node) => node.remove())
    return (clone.textContent ?? '')
      .replace(/показать\s+все|show\s+all/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
  }

  const shuffleButton = () => {
    for (const el of document.querySelectorAll<HTMLElement>('button, a, [role="button"]')) {
      if (
        !el.closest(excluded) &&
        !el.closest(trackRowSelector) &&
        visible(el) &&
        /перемешать|shuffle/i.test(el.textContent ?? '')
      ) {
        return el
      }
    }
    return null
  }

  const rows = (customScope?: Element) => {
    const nodes = new Set<HTMLElement>()
    let scope: Element | Document = customScope ?? document
    if (!customScope) {
      for (const candidateSelector of libraryScopes) {
        const candidate = document.querySelector(candidateSelector)
        if (candidate && candidate.querySelector(trackSelector)) {
          scope = candidate
          break
        }
      }
    }
    const shuffleBtn = !customScope && scope === document ? shuffleButton() : null
    for (const element of scope.querySelectorAll<HTMLElement>(trackSelector)) {
      const node = element.closest<HTMLElement>(trackRowSelector) ?? element
      if (node.closest(excluded) || !visible(node)) continue
      const sec = node.closest('section')
      if (
        sec &&
        /^(?:все треки|все плейлисты|all tracks|all playlists|недавно прослушанные|recently played)$/i.test(
          sectionHeadingText(sec),
        )
      )
        continue
      if (
        shuffleBtn &&
        node.compareDocumentPosition(shuffleBtn) & Node.DOCUMENT_POSITION_FOLLOWING
      ) {
        continue
      }
      nodes.add(node)
    }
    const containers = new Set<HTMLElement>()
    for (const node of nodes) {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (nodes.has(parent)) containers.add(parent)
      }
    }
    return [...nodes].filter((node) => !containers.has(node)).map(read)
  }

  const targetId = /^-?\d+_\d+$/.test(track.id ?? '') ? track.id : ''
  const targetTitle = normal(track.title)
  const targetArtist = normal(track.artist)

  const choose = (items: ReturnType<typeof rows>, playback = false) => {
    if (targetId) {
      const exact = items.find((item) => item.id === targetId)
      if (exact) return exact
    }
    const durationCompatible = (item: ReturnType<typeof rows>[number]) =>
      playback ||
      !(track.duration && item.duration) ||
      Math.abs(track.duration - item.duration) <= 2
    const exactMatches = items.filter(
      (item) =>
        (!targetId || !item.id) &&
        targetTitle &&
        targetArtist &&
        item.title === targetTitle &&
        item.artist === targetArtist &&
        durationCompatible(item),
    )
    const matches =
      exactMatches.length > 0
        ? exactMatches
        : items.filter(
            (item) =>
              (!targetId || !item.id) &&
              targetTitle &&
              targetArtist &&
              looseTitle(item.title) === looseTitle(targetTitle) &&
              matchesMeta(item.title, item.artist, targetTitle, targetArtist) &&
              durationCompatible(item),
          )
    if (matches.length === 1) return matches[0]
    const byPos = matches.find((item) => track.position && item.position === track.position)
    if (byPos) return byPos
    if (playback && matches.length > 1) {
      const playingMatch = matches.find((item) => isNodePlaying(item.node))
      if (playingMatch) return playingMatch
    }
    if (matches.length > 1) {
      const nonEmptyIds = matches.map((item) => item.id).filter(Boolean)
      const sameId =
        nonEmptyIds.length === matches.length && nonEmptyIds.every((id) => id === nonEmptyIds[0])
      const durations = matches
        .map((item) => item.duration)
        .filter((value): value is number => value !== null)
      const consistentDuration =
        durations.length <= 1 || Math.max(...durations) - Math.min(...durations) <= 2
      if (sameId || consistentDuration) {
        if (track.position) {
          const sorted = [...matches].sort((a, b) => {
            if (a.blocked !== b.blocked) return a.blocked ? 1 : -1
            const da = Math.abs((a.position ?? track.position!) - track.position!)
            const db = Math.abs((b.position ?? track.position!) - track.position!)
            return da - db
          })
          return sorted[0]
        }
        return matches.find((item) => !item.blocked) ?? matches[0]
      }
    }
    return undefined
  }

  const detectBlockingGate = (): string | null => {
    const captcha = [
      ...document.querySelectorAll('img[src*="captcha"], [class*="captcha" i]'),
    ].some(visible)
    if (captcha) {
      return 'VK запросил проверку (капчу). Открой «Подключения → VK», пройди проверку и повтори прослушивание.'
    }
    const paywall = [
      ...document.querySelectorAll('[role="dialog"], [role="alertdialog"], .box_layout'),
    ]
      .filter(visible)
      .some((el) => /по подписке|оформите подписку|подписку vk музык/i.test(el.textContent ?? ''))
    if (paywall) {
      return 'VK ограничил эту запись: для воспроизведения требуется подписка VK Музыка.'
    }
    return null
  }

  const scrollerFor = (node?: HTMLElement): HTMLElement => {
    for (
      let parent = node?.parentElement;
      parent && parent !== document.body && parent !== document.documentElement;
      parent = parent.parentElement
    ) {
      if (
        parent.clientHeight > 0 &&
        parent.scrollHeight > parent.clientHeight + 8 &&
        /auto|scroll/.test(getComputedStyle(parent).overflowY)
      )
        return parent
    }
    return (document.scrollingElement ?? document.documentElement) as HTMLElement
  }

  const findControlNearSearch = (input: HTMLInputElement, pattern: RegExp): HTMLElement | null => {
    let ancestor: HTMLElement | null = input.parentElement
    for (let depth = 0; depth < 6 && ancestor; depth++) {
      if (ancestor.getBoundingClientRect().height > 120) break
      const btn = [...ancestor.querySelectorAll<HTMLElement>('button, [role="button"]')].find(
        (el) => {
          if (!visible(el)) return false
          const label = `${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''}`.trim()
          return pattern.test(label)
        },
      )
      if (btn) return btn
      ancestor = ancestor.parentElement
    }
    const inputRect = input.getBoundingClientRect()
    return (
      [...document.querySelectorAll<HTMLElement>('button, [role="button"]')].find((el) => {
        if (!visible(el) || el.closest('header, #page_header_cont, [role="banner"]')) return false
        const rect = el.getBoundingClientRect()
        if (Math.abs(rect.top - inputRect.top) > 48) return false
        const label = `${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''}`.trim()
        return pattern.test(label)
      }) ?? null
    )
  }

  const setSearchInputValue = (input: HTMLInputElement, value: string) => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (setter) setter.call(input, value)
    else input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }

  const findMyTracksSearchSection = (): Element | null =>
    [...document.querySelectorAll('section')].find(
      (section) =>
        visible(section) &&
        /^(?:мои треки|мои аудиозаписи|my tracks|my audio)$/i.test(sectionHeadingText(section)),
    ) ?? null

  const hasGlobalSearchSection = (): boolean =>
    [...document.querySelectorAll('section')].some(
      (section) =>
        visible(section) &&
        /^(?:все треки|все плейлисты|all tracks|all playlists)$/i.test(sectionHeadingText(section)),
    )

  const startPlayback = async (
    found: ReturnType<typeof read>,
    activeScope?: Element,
  ): Promise<VKPagePlaybackResult | null> => {
    if (found.blocked)
      return fail('VK пометил эту запись как недоступную. Проверь её в «Моей музыке».')
    found.node.scrollIntoView({ block: 'nearest' })
    await sleep(50)
    if (cancelled()) return fail('Поиск оригинала VK отменён.')
    const current = choose(rows(activeScope))
    if (!current || !current.node.isConnected) return null
    if (current.blocked)
      return fail('VK пометил эту запись как недоступную. Проверь её в «Моей музыке».')
    // The real VK tap target wraps PlaybackControls. Clicking that decorative
    // child does not activate the player in the current VK interface.
    const button =
      current.node.querySelector<HTMLElement>('[data-testid="audiorow-tappable"]') ??
      current.node.querySelector<HTMLElement>(
        '.audio_row__play_btn, .audio_row__cover_back, [data-testid="MusicTrackRow_Play"], button[aria-label*="прослушивание" i], [role="button"][aria-label*="прослушивание" i], button[aria-label*="Воспроизвести" i], [role="button"][aria-label*="Воспроизвести" i], button[aria-label*="Продолжить" i], [role="button"][aria-label*="Продолжить" i], button[aria-label*="Слушать" i], [role="button"][aria-label*="Слушать" i], button[aria-label*="Play" i], [role="button"][aria-label*="Play" i], .audio_play',
      )
    const match =
      targetId && targetId === current.id
        ? 'id'
        : track.position && track.position === current.position
          ? 'metadata-position'
          : 'metadata'
    searchEvidence = { ...searchEvidence, phase: 'selected', match }
    const selected = (item: ReturnType<typeof read>) =>
      current.id
        ? item.id === current.id
        : item.title === current.title &&
          item.artist === current.artist &&
          (!current.position || !item.position || current.position === item.position)
    const activeRow = () => {
      const row = rows(activeScope?.isConnected ? activeScope : undefined).find(
        (item) => selected(item) && isNodePlaying(item.node),
      )
      return row && { active: true, time: readRowTime(row.node), node: row.node }
    }
    const confirm = (elapsed: number | null, media?: HTMLMediaElement): VKPagePlaybackResult => {
      const resolvedDuration =
        media && Number.isFinite(media.duration) && media.duration > 0
          ? Math.round(media.duration)
          : (found.duration ?? current.duration ?? track.duration ?? null)
      const safeElapsed = elapsed === null ? null : Math.floor(elapsed)
      confirmedPlayback = {
        identity: { id: current.id, title: current.title, artist: current.artist },
        readRow: activeRow,
        media,
        duration: resolvedDuration,
        elapsed,
        advancedAt: Date.now(),
      }
      searchEvidence = { ...searchEvidence, phase: 'playing', clockAdvanced: true }
      return {
        playing: true,
        elapsed: safeElapsed,
        duration: resolvedDuration,
        evidence: { ...searchEvidence },
      }
    }
    const alreadyPlayingRow = isNodePlaying(current.node)
    if (!alreadyPlayingRow) {
      document.querySelectorAll<HTMLMediaElement>('audio, video').forEach((media) => media.pause())
    }
    const hasInitialVolume = typeof track.volume === 'number' && Number.isFinite(track.volume)
    let sliderVolumeApplied = hasInitialVolume ? applyVolume(track.volume!).sliderUpdated : true
    const baseline = new Map<HTMLMediaElement, number>()
    if (!alreadyPlayingRow) (button ?? current.node).click()
    let until = Date.now() + 15000
    const absoluteDeadline = Date.now() + 120000
    operation.message = 'Запись найдена. Ожидаем запуск плеера VK…'
    let firstElapsed: number | undefined
    let firstCountdown: boolean | undefined
    let advertising = false
    while (Date.now() < until && Date.now() < absoluteDeadline) {
      if (cancelled()) return fail('Поиск оригинала VK отменён.')
      const gateError = detectBlockingGate()
      if (gateError) return fail(gateError)
      if (hasInitialVolume && !sliderVolumeApplied) {
        sliderVolumeApplied = applyVolume(track.volume!).sliderUpdated
      }
      const playerState = readPlayerBar(current)
      advertising = playerState.advertising
      if (advertising) {
        operation.message = 'VK воспроизводит рекламу перед треком. Ожидаем оригинал…'
        firstElapsed = undefined
        firstCountdown = undefined
        baseline.clear()
        until = Date.now() + 15000
        await sleep(200)
        continue
      }
      operation.message = 'Запись найдена. Ожидаем начало воспроизведения VK…'
      const active = activeRow()
      const counter = playerState.playerRunning || Boolean(active)
      searchEvidence = {
        ...searchEvidence,
        phase: 'confirming',
        titleMatch: playerState.titleMatch,
        artistMatch: playerState.artistMatch,
        rowActive: !!active,
      }
      for (const media of document.querySelectorAll<HTMLMediaElement>('audio')) {
        const start = baseline.get(media)
        if (start === undefined || media.currentTime < start) baseline.set(media, media.currentTime)
        else if (
          counter &&
          !media.paused &&
          !media.ended &&
          media.readyState >= 2 &&
          media.currentTime > start + 0.15
        )
          return confirm(media.currentTime, media)
      }
      const time =
        playerState.playerRunning && playerState.playerTimer
          ? playerState.playerTimer
          : active?.time
      const parsedClock = time ? parseClock(time) : null
      if ((active || playerState.playerRunning) && parsedClock) {
        if (firstCountdown !== undefined && parsedClock.countdown !== firstCountdown) {
          firstElapsed = undefined
        }
        firstCountdown = parsedClock.countdown
        if (counter && firstElapsed !== undefined) {
          const delta = parsedClock.countdown
            ? firstElapsed - parsedClock.seconds
            : parsedClock.seconds - firstElapsed
          if (delta > 0 && delta < 5) {
            const elapsed =
              parsedClock.countdown && track.duration != null
                ? Math.max(0, track.duration - parsedClock.seconds)
                : parsedClock.seconds
            return confirm(elapsed)
          }
        }
        if (counter) {
          if (
            firstElapsed === undefined ||
            (parsedClock.countdown
              ? parsedClock.seconds > firstElapsed
              : parsedClock.seconds < firstElapsed)
          ) {
            firstElapsed = parsedClock.seconds
          }
        }
      }
      await sleep(100)
    }
    document.querySelectorAll<HTMLMediaElement>('audio, video').forEach((media) => media.pause())
    if (advertising)
      return fail(
        'VK не завершил рекламу за две минуты. Повтори прослушивание позже или открой плеер VK.',
      )
    return fail(
      'Запись найдена в «Моей музыке», но VK не начал воспроизведение. Проверь доступность записи и плеер в окне VK.',
    )
  }

  const deadline = track.searchDeadline ?? Date.now() + 45000
  let sawRows = false
  const readyDeadline = Math.min(deadline, Date.now() + 12000)
  while (Date.now() < readyDeadline) {
    if (cancelled()) return fail('Поиск оригинала VK отменён.')
    if (isVKSignInPage()) return signIn()
    const initialItems = rows()
    if (initialItems.length > 0) {
      sawRows = true
      break
    }
    if (findMusicSearchInput()) break
    await sleep(100)
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const immediate = choose(rows())
    if (!immediate) break
    const played = await startPlayback(immediate)
    if (played) return played
  }

  const captureSearchSnapshot = () => {
    const mySec = findMyTracksSearchSection()
    const mySig = mySec
      ? rows(mySec)
          .slice(0, 5)
          .map((item) => `${item.id}|${item.title}|${item.artist}`)
          .join(';')
      : ''
    const globalSig = [...document.querySelectorAll('section')]
      .filter(
        (section) =>
          visible(section) &&
          /^(?:все треки|все плейлисты|all tracks|all playlists)$/i.test(
            sectionHeadingText(section),
          ),
      )
      .map((section) => cleanSpaces(section.textContent ?? '').slice(0, 180))
      .join('|')
    return `${location.search}::${mySig}::${globalSig}`
  }

  const hasEmptySearchNotice = () =>
    [...document.querySelectorAll('section, div, p, span')].some((el) => {
      if (el.children.length > 0 || !visible(el) || el.closest(excluded)) return false
      return /(?:ничего не найдено|аудиозаписей не найдено|треков не найдено|nothing found|no tracks found)/i.test(
        cleanSpaces(el.textContent ?? ''),
      )
    })

  let searchAttempted = false
  const runSearch = async (searchInput: HTMLInputElement): Promise<VKPagePlaybackResult | null> => {
    searchAttempted = true
    searchEvidence = { ...searchEvidence, phase: 'searching' }
    const qFull = [track.artist.trim(), track.title.trim()].filter(Boolean).join(' ')
    const qSimplified = qFull
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const qTitle = track.title.trim()
    const queries = [...new Set([qFull, qSimplified, qTitle].filter((item) => item.length > 0))]
    const searchEnd = Math.min(deadline, Date.now() + 18000)
    let searchTouched = false
    for (const query of queries) {
      if (Date.now() >= searchEnd) break
      if (cancelled()) return fail('Поиск оригинала VK отменён.')
      if (isVKSignInPage()) return signIn()
      const beforeSnapshot = captureSearchSnapshot()
      searchTouched = true
      setSearchInputValue(searchInput, query)
      await sleep(50)
      if (cancelled()) return fail('Поиск оригинала VK отменён.')
      const submitBtn =
        findControlNearSearch(searchInput, /^(?:найти|поиск|search)$/i) ??
        findControlNearSearch(searchInput, /поиск музыки|поиск аудио|search/i)
      if (submitBtn) {
        submitBtn.click()
      } else {
        for (const eventType of ['keydown', 'keypress', 'keyup'] as const) {
          searchInput.dispatchEvent(
            new KeyboardEvent(eventType, {
              key: 'Enter',
              code: 'Enter',
              keyCode: 13,
              which: 13,
              bubbles: true,
            }),
          )
        }
        try {
          searchInput.form?.requestSubmit?.()
        } catch {
          /* Form submission fallback is optional. */
        }
      }
      const submittedAt = Date.now()
      await sleep(120)
      const queryDeadline = Math.min(searchEnd, Date.now() + 6000)
      let globalSeenAt = 0
      let emptySeenAt = 0
      let expandedMyTracks = false
      while (Date.now() < queryDeadline && Date.now() < deadline) {
        if (cancelled()) return fail('Поиск оригинала VK отменён.')
        if (isVKSignInPage()) return signIn()
        const mySec = findMyTracksSearchSection()
        const isPersonalExpandedView =
          expandedMyTracks &&
          (/[?&]block=my_audio/i.test(location.search) || (!mySec && !hasGlobalSearchSection()))
        const searchScope = mySec ?? undefined
        if (searchScope || isPersonalExpandedView) {
          sawRows = true
          const myItems = rows(searchScope)
          for (let attempt = 0; attempt < 3; attempt++) {
            const hit = choose(rows(searchScope))
            if (!hit) break
            const played = await startPlayback(hit, searchScope)
            if (played) return played
          }
          if (mySec && !expandedMyTracks && myItems.length > 0) {
            const showAll = [
              ...mySec.querySelectorAll<HTMLElement>('a, button, [role="button"]'),
            ].find(
              (el) =>
                visible(el) && /^(?:показать все|show all)$/i.test((el.textContent ?? '').trim()),
            )
            if (showAll) {
              expandedMyTracks = true
              showAll.click()
              await sleep(200)
              continue
            }
          }
        }
        const searchUpdated =
          captureSearchSnapshot() !== beforeSnapshot || Date.now() - submittedAt >= 1800
        if (searchUpdated && hasGlobalSearchSection()) {
          sawRows = true
          globalSeenAt ||= Date.now()
          const myItems = mySec ? rows(mySec) : []
          const hasShowAll = Boolean(
            mySec &&
            [...mySec.querySelectorAll<HTMLElement>('a, button, [role="button"]')].some(
              (el) =>
                visible(el) && /^(?:показать все|show all)$/i.test((el.textContent ?? '').trim()),
            ),
          )
          if (
            Date.now() - globalSeenAt >= 900 &&
            (!mySec || (myItems.length > 0 && (!hasShowAll || expandedMyTracks)))
          ) {
            break
          }
        } else if (searchUpdated && !mySec && hasEmptySearchNotice()) {
          emptySeenAt ||= Date.now()
          if (Date.now() - emptySeenAt >= 400) break
        }
        await sleep(100)
      }
    }
    if (searchTouched) {
      const clearBtn = findControlNearSearch(searchInput, /очистить|clear/i)
      if (clearBtn) {
        clearBtn.click()
      } else {
        setSearchInputValue(searchInput, '')
        searchInput.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            keyCode: 27,
            which: 27,
            bubbles: true,
          }),
        )
      }
      const hasSearchUrlState = () => /[?&](?:q|block)=/i.test(location.search)
      const clearDeadline = Math.min(deadline, Date.now() + 2000)
      while (Date.now() < clearDeadline && (hasGlobalSearchSection() || hasSearchUrlState())) {
        if (cancelled()) return fail('Поиск оригинала VK отменён.')
        await sleep(100)
      }
      if (hasGlobalSearchSection() || hasSearchUrlState()) {
        return {
          playing: false,
          needsCleanReload: true,
          evidence: { ...searchEvidence },
        }
      }
    }
    return null
  }

  const searchInput = !track.skipSearch ? findMusicSearchInput() : null
  if (searchInput && (track.title.trim() || track.artist.trim())) {
    const searchResult = await runSearch(searchInput)
    if (searchResult) return searchResult
  }

  let scroller: HTMLElement | undefined
  let hintTried = false
  let previousScope: Element | undefined
  let scannedTop = false
  let endAt = 0
  let signature = ''
  let total = 0
  const positions = new Set<number>()
  while (Date.now() < deadline) {
    if (cancelled()) return fail('Поиск оригинала VK отменён.')
    if (isVKSignInPage()) return signIn()
    if (!track.skipSearch && !searchAttempted && (track.title.trim() || track.artist.trim())) {
      const lateSearch = findMusicSearchInput()
      if (lateSearch) {
        const searchResult = await runSearch(lateSearch)
        if (searchResult) return searchResult
      }
    }
    const items = rows()
    const first = items[0]
    const currentScroller = first ? scrollerFor(first.node) : undefined
    const scope = first?.node.closest(libraryScopes.join(',')) ?? currentScroller
    if (scroller !== currentScroller || previousScope !== scope) {
      previousScope = scope
      scroller = currentScroller
      scannedTop = false
      signature = ''
      endAt = 0
      total = 0
      positions.clear()
    }
    const listBusy =
      document.body?.getAttribute('aria-busy') === 'true' ||
      !!scope?.closest('[aria-busy="true"]') ||
      [...(scope?.querySelectorAll('[aria-busy="true"], [role="progressbar"]') ?? [])].some(
        (node) => !node.closest(trackSelector) && visible(node),
      )
    const empty = [
      ...document.querySelectorAll(
        '[data-testid="AudioCatalog_Empty"], [data-testid="MusicTracksList_Empty"], .audio_page__empty',
      ),
    ].some((node) => visible(node) && !node.closest(excluded))
    for (const item of items) {
      const numbered = item.node.closest('[aria-posinset]') ?? item.node
      const size = Number(
        numbered.getAttribute('aria-setsize') ??
          item.node.closest('[aria-setsize]')?.getAttribute('aria-setsize'),
      )
      if (Number.isSafeInteger(size) && size > 0 && size !== total) {
        total = size
        positions.clear()
      }
      if (total && item.position && item.position <= total) positions.add(item.position)
    }
    searchEvidence = {
      phase: items.length ? 'scanning' : 'loading-list',
      visibleRows: items.length,
      listBusy,
      total: total || undefined,
      seenPositions: positions.size,
    }
    if (!listBusy && empty && !items.length) {
      searchEvidence.phase = 'complete-list'
      return missing()
    }
    if (!first || !scroller) {
      await sleep(200)
      continue
    }
    sawRows = true
    const found = choose(items)
    if (found) {
      const played = await startPlayback(found)
      if (played) return played
      continue
    }
    if (!hintTried && track.position && track.position > 1) {
      hintTried = true
      const height = first.node.getBoundingClientRect().height || 48
      scroller.scrollTop += (track.position - (first.position ?? 1)) * height
      await sleep(250)
      continue
    }
    if (!scannedTop) {
      scannedTop = true
      scroller.scrollTop = 0
      await sleep(200)
      continue
    }
    const nextSignature = JSON.stringify([
      items.map((item) => [item.id, item.title, item.artist, item.position]),
      scroller.scrollHeight,
      scroller.scrollTop,
    ])
    if (nextSignature !== signature || listBusy) {
      signature = nextSignature
      endAt = 0
    }
    const before = scroller.scrollTop
    scroller.scrollTop += Math.max(100, scroller.clientHeight * 0.7)
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    if (
      scroller === document.scrollingElement ||
      scroller === document.documentElement ||
      scroller === document.body
    )
      window.dispatchEvent(new Event('scroll'))
    if (
      Math.abs(scroller.scrollTop - before) < 1 &&
      !listBusy &&
      total > 0 &&
      positions.size === total
    ) {
      endAt ||= Date.now()
      if (Date.now() - endAt >= 1000) {
        searchEvidence.phase = 'complete-list'
        return missing()
      }
    } else {
      endAt = 0
    }
    await sleep(150)
  }
  searchEvidence = { ...searchEvidence, phase: 'unconfirmed-list' }
  return fail(
    sawRows
      ? 'Поиск в личной медиатеке VK не завершился за 45 секунд. Повтори попытку или открой «Мою музыку» в разделе «Подключения».'
      : 'VK не показал список личной музыки. Открой «Подключения → VK», войди и перейди в «Мою музыку».',
    'search-incomplete',
  )
}

/** Public DOM only. Inspects active playback state in VK without starting playback. */
export function inspectVKPlaybackState(
  expected: { artist: string; title: string; duration?: number | null },
  helpers: VKAudioHelpers,
): VKPlaybackInspection {
  const { normal, parseClock, readPlayerBar } = helpers
  const confirmed = confirmedPlayback
  const state = readPlayerBar(
    confirmed?.identity ?? {
      title: normal(expected.title),
      artist: normal(expected.artist),
    },
  )
  const row = confirmed?.readRow()
  const media = confirmed?.media
  const mediaPlaying = media?.isConnected && !media.paused && !media.ended && media.readyState >= 2
  const duration =
    media && Number.isFinite(media.duration) && media.duration > 0
      ? Math.round(media.duration)
      : (confirmed?.duration ?? expected.duration ?? null)
  const consistentPartialBar =
    state.running && state.titleMatch === true && state.artistMatch !== false
  const timer =
    state.playerTimer || row?.time || (consistentPartialBar ? state.clockText : undefined)
  const clock = timer ? parseClock(timer) : null
  const elapsed = mediaPlaying
    ? media.currentTime
    : clock && (!clock.countdown || duration)
      ? clock.countdown
        ? Math.max(0, duration! - clock.seconds)
        : clock.seconds
      : null
  const changed =
    elapsed !== null &&
    confirmed?.elapsed != null &&
    Math.abs(elapsed - confirmed.elapsed) > 0.08 &&
    (!state.hasOtherTrackPlaying || row?.active)
  if (confirmed && elapsed !== null) {
    if (changed) {
      confirmed.advancedAt = Date.now()
    }
    confirmed.elapsed = elapsed
  }
  const clockAdvanced = !!confirmed && Date.now() - confirmed.advancedAt < 2400
  const snapshot = (status: VKPlaybackInspection['status']): VKPlaybackInspection => ({
    status,
    elapsed: elapsed === null ? null : Math.floor(elapsed),
    duration,
    titleMatch: state.titleMatch,
    artistMatch: state.artistMatch,
    rowActive: !!row?.active,
    clockAdvanced,
  })
  if (state.advertising) return snapshot('advertising')
  if (state.hasOtherTrackPlaying && !(row?.active && changed)) return snapshot('other-track')
  if (media?.ended && !state.playerRunning) return snapshot('ended')
  if (
    mediaPlaying ||
    state.playerRunning ||
    (clockAdvanced && (row?.active || consistentPartialBar))
  )
    return snapshot('playing')
  if (media?.paused || state.barMatches) {
    if (duration && confirmed?.elapsed != null && confirmed.elapsed >= duration - 1)
      return snapshot('ended')
    return snapshot(media?.paused ? 'paused' : 'unknown')
  }
  return snapshot(confirmed ? 'unknown' : 'idle')
}

/** Public DOM only. Attempts fast same-track resume from the VK player bar. */
export async function resumeVKAudioPage(
  expected: { artist: string; title: string; duration?: number | null; volume?: number },
  helpers: VKAudioHelpers,
): Promise<{ playing: boolean; elapsed?: number | null; duration?: number | null }> {
  const { normal, parseClock, readPlayerBar, applyVolume } = helpers
  const target = confirmedPlayback?.identity ?? {
    title: normal(expected.title),
    artist: normal(expected.artist),
  }
  const resolvedDuration = confirmedPlayback?.duration ?? expected.duration ?? null
  const initial = readPlayerBar(target)
  if (initial.playerRunning) {
    return {
      playing: true,
      elapsed: confirmedPlayback?.elapsed ?? null,
      duration: resolvedDuration,
    }
  }
  if (!initial.barMatches || !initial.toggleButton) return { playing: false }

  if (typeof expected.volume === 'number' && Number.isFinite(expected.volume)) {
    applyVolume(expected.volume)
  }
  const baseline = new Map<HTMLMediaElement, number>()
  for (const media of document.querySelectorAll<HTMLMediaElement>('audio')) {
    baseline.set(media, media.currentTime)
  }
  initial.toggleButton.click()

  const deadline = Date.now() + 3000
  let firstElapsed: number | undefined
  let firstCountdown: boolean | undefined
  while (Date.now() < deadline) {
    const current = readPlayerBar(target)
    if (current.advertising) return { playing: false }
    if (current.playerRunning) {
      for (const media of document.querySelectorAll<HTMLMediaElement>('audio')) {
        const start = baseline.get(media) ?? 0
        if (
          !media.paused &&
          !media.ended &&
          media.readyState >= 2 &&
          media.currentTime > start + 0.08
        ) {
          const elapsed = Math.floor(media.currentTime)
          if (confirmedPlayback) {
            confirmedPlayback.elapsed = media.currentTime
            confirmedPlayback.advancedAt = Date.now()
          }
          return {
            playing: true,
            elapsed,
            duration:
              Number.isFinite(media.duration) && media.duration > 0
                ? Math.round(media.duration)
                : resolvedDuration,
          }
        }
      }
      const parsed = current.playerTimer ? parseClock(current.playerTimer) : null
      if (parsed) {
        if (firstCountdown !== undefined && parsed.countdown !== firstCountdown) {
          firstElapsed = undefined
        }
        firstCountdown = parsed.countdown
        if (firstElapsed !== undefined) {
          const delta = parsed.countdown
            ? firstElapsed - parsed.seconds
            : parsed.seconds - firstElapsed
          if (delta > 0 && delta < 5) {
            const elapsed =
              parsed.countdown && resolvedDuration != null
                ? Math.max(0, resolvedDuration - parsed.seconds)
                : parsed.seconds
            if (confirmedPlayback) {
              confirmedPlayback.elapsed = elapsed
              confirmedPlayback.advancedAt = Date.now()
            }
            return { playing: true, elapsed, duration: resolvedDuration }
          }
        } else {
          firstElapsed = parsed.seconds
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return { playing: false }
}

/** Public DOM only. Seeks the active VK playback position without touching volume sliders. */
export function seekVKAudioPage(
  seconds: number,
  helpers: VKAudioHelpers,
  expectedDuration?: number | null,
): { ok: boolean; elapsed?: number | null } {
  const targetSec = Math.max(0, Number(seconds) || 0)
  for (const media of document.querySelectorAll<HTMLMediaElement>('audio')) {
    if (Number.isFinite(media.duration) && media.duration > 0) {
      const clamped = Math.min(Math.max(0, media.duration - 0.5), targetSec)
      media.currentTime = clamped
      if (confirmedPlayback) {
        confirmedPlayback.elapsed = clamped
        confirmedPlayback.advancedAt = Date.now()
      }
      return { ok: true, elapsed: Math.round(clamped) }
    }
  }

  const { visible, cleanSpaces, parseClock, findPlayerBar } = helpers
  const elementMeta = (el: Element): string =>
    [
      el.getAttribute('aria-label') ?? '',
      el.getAttribute('data-testid') ?? '',
      typeof (el as HTMLElement).className === 'string' ? (el as HTMLElement).className : '',
      el.id ?? '',
    ].join(' ')

  const isVolumeControl = (el: HTMLElement): boolean => {
    const meta = elementMeta(el)
    if (/volume|громкост|звук/i.test(meta)) return true
    if (/progress|seek|timeline|duration|перемот|прогресс|позиц|время/i.test(meta)) return false
    if (el.closest('[data-testid*="Volume" i], [class*="volume" i]')) return true
    let parent = el.parentElement
    for (let depth = 0; depth < 2 && parent; depth++) {
      const rect = parent.getBoundingClientRect()
      if (rect.width > 0 && rect.width <= 260) {
        const hasMute = [...parent.querySelectorAll<HTMLElement>('button, [role="button"]')].some(
          (btn) =>
            /выключить звук|включить звук|без звука|mute|unmute/i.test(
              cleanSpaces(`${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`),
            ),
        )
        if (hasMute) return true
      }
      parent = parent.parentElement
    }
    return false
  }

  type SeekTarget = {
    track: HTMLElement
    rangeInput: HTMLInputElement | null
    ariaNode: HTMLElement
  }

  const resolveSeekTarget = (el: HTMLElement): SeekTarget | null => {
    if (isVolumeControl(el)) return null
    if (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'range') {
      const input = el as HTMLInputElement
      const rect = input.getBoundingClientRect()
      if (visible(input) && rect.width >= 60) {
        return { track: input, rangeInput: input, ariaNode: input }
      }
      // Visually hidden native input inside a custom VKUI Slider.
      let ancestor = input.parentElement
      for (let depth = 0; depth < 4 && ancestor; depth++) {
        if (isVolumeControl(ancestor)) return null
        const ancRect = ancestor.getBoundingClientRect()
        if (visible(ancestor) && ancRect.width >= 80 && ancRect.height <= 48) {
          return { track: ancestor, rangeInput: input, ariaNode: input }
        }
        ancestor = ancestor.parentElement
      }
      return visible(input) ? { track: input, rangeInput: input, ariaNode: input } : null
    }

    if (!visible(el)) return null
    let track = el
    const rect = el.getBoundingClientRect()
    // VKUI Slider puts role="slider" on the narrow thumb; climb to its interactive track.
    if (rect.width > 0 && rect.width < 80) {
      let ancestor = el.parentElement
      for (let depth = 0; depth < 4 && ancestor; depth++) {
        if (isVolumeControl(ancestor)) break
        const ancRect = ancestor.getBoundingClientRect()
        if (ancRect.height > 48 || ancRect.width >= window.innerWidth * 0.95) break
        if (ancRect.width >= 100 && ancRect.width > rect.width * 2) {
          track = ancestor
        }
        ancestor = ancestor.parentElement
      }
    }
    const nestedRange =
      track.querySelector<HTMLInputElement>('input[type="range"]') ??
      el.querySelector<HTMLInputElement>('input[type="range"]')
    return {
      track,
      rangeInput: nestedRange && !isVolumeControl(nestedRange) ? nestedRange : null,
      ariaNode: el,
    }
  }

  const pickWidest = (targets: SeekTarget[]): SeekTarget | null => {
    if (!targets.length) return null
    return targets.sort((a, b) => {
      const aExplicit = /progress|seek|timeline|duration|перемот|прогресс|позиц|время/i.test(
        `${elementMeta(a.ariaNode)} ${elementMeta(a.track)}`,
      )
      const bExplicit = /progress|seek|timeline|duration|перемот|прогресс|позиц|время/i.test(
        `${elementMeta(b.ariaNode)} ${elementMeta(b.track)}`,
      )
      if (aExplicit !== bExplicit) return aExplicit ? -1 : 1
      return b.track.getBoundingClientRect().width - a.track.getBoundingClientRect().width
    })[0]
  }

  const findSeekInContainer = (
    container: HTMLElement,
    allowStructural: boolean,
  ): SeekTarget | null => {
    const ariaCandidates = [
      ...container.querySelectorAll<HTMLElement>(
        '[role="slider"], input[type="range"], [role="progressbar"]',
      ),
    ]
      .map(resolveSeekTarget)
      .filter((t): t is SeekTarget => {
        if (!t) return false
        const rect = t.track.getBoundingClientRect()
        return rect.width >= 40 && rect.height > 0
      })
    const pickedAria = pickWidest(ariaCandidates)
    if (pickedAria) return pickedAria

    const namedTracks = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-testid*="Progress" i], [data-testid*="Seek" i], [data-testid*="Timeline" i], .audio_page_player_progress_slider, .top_audio_player_progress, [class*="progress" i], [class*="timeline" i], [class*="slider" i]',
      ),
    ]
      .filter((el) => {
        if (!visible(el) || isVolumeControl(el)) return false
        if (el.closest('button, a') || el.querySelector('button, a')) return false
        const rect = el.getBoundingClientRect()
        return rect.width >= 100 && rect.height >= 2 && rect.height <= 44
      })
      .map(resolveSeekTarget)
      .filter((t): t is SeekTarget => Boolean(t))
    const pickedNamed = pickWidest(namedTracks)
    if (pickedNamed) return pickedNamed

    if (allowStructural) {
      const structural = [...container.querySelectorAll<HTMLElement>('div, span')]
        .filter((el) => {
          if (!visible(el) || isVolumeControl(el)) return false
          if (el.closest('button, a') || el.querySelector('button, a')) return false
          if (cleanSpaces(el.textContent ?? '')) return false
          const rect = el.getBoundingClientRect()
          if (rect.width < 140 || rect.height < 2 || rect.height > 32) return false
          if (getComputedStyle(el).cursor === 'pointer') return true
          return [...el.querySelectorAll<HTMLElement>('div, span')].some((child) => {
            const style = child.getAttribute('style') ?? ''
            return /width\s*:\s*\d|scaleX|translateX/i.test(style)
          })
        })
        .map(resolveSeekTarget)
        .filter((t): t is SeekTarget => Boolean(t))
      const pickedStructural = pickWidest(structural)
      if (pickedStructural) return pickedStructural
    }
    return null
  }

  const bar = findPlayerBar()
  let target: SeekTarget | null = null
  if (bar) {
    target = findSeekInContainer(bar, true)
    if (!target) {
      bar.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
      bar.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      target = findSeekInContainer(bar, true)
    }
  }
  if (!target) {
    const activeNode = confirmedPlayback?.readRow()?.node
    if (activeNode && activeNode.isConnected) {
      target = findSeekInContainer(activeNode, false)
      if (!target) {
        activeNode.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
        activeNode.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        target = findSeekInContainer(activeNode, false)
      }
    }
  }
  if (!target) {
    const docCandidates = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="slider"], input[type="range"], [role="progressbar"]',
      ),
    ]
      .map(resolveSeekTarget)
      .filter((t): t is SeekTarget => {
        if (!t) return false
        const meta = `${elementMeta(t.ariaNode)} ${elementMeta(t.track)}`
        if (/progress|seek|timeline|duration|перемот|прогресс|позиц|время/i.test(meta)) return true
        const maxAttr = Number(t.ariaNode.getAttribute('aria-valuemax'))
        if (Number.isFinite(maxAttr) && maxAttr > 100) return true
        return t.track.getBoundingClientRect().width > 180
      })
    target = pickWidest(docCandidates)
  }
  if (!target) return { ok: false }

  const knownDuration =
    expectedDuration && Number.isFinite(expectedDuration) && expectedDuration > 0
      ? expectedDuration
      : confirmedPlayback?.duration && confirmedPlayback.duration > 0
        ? confirmedPlayback.duration
        : null
  let effectiveDuration = knownDuration
  if (!effectiveDuration) {
    const ariaMax = Number(
      target.ariaNode.getAttribute('aria-valuemax') ??
        target.track.getAttribute('aria-valuemax') ??
        '',
    )
    if (Number.isFinite(ariaMax) && ariaMax > 100) {
      effectiveDuration = ariaMax
    } else {
      const clockScope =
        bar ??
        target.track.closest('[class*="player" i], [data-testid*="Player" i]') ??
        target.track.parentElement
      const clocks = clockScope
        ? [...clockScope.querySelectorAll('span, div')]
            .filter((el) => el.children.length === 0 && visible(el))
            .map((el) => parseClock(cleanSpaces(el.textContent ?? '')))
            .filter((c): c is { seconds: number; countdown: boolean } =>
              Boolean(c && !c.countdown && c.seconds > 0),
            )
        : []
      if (clocks.length >= 2) {
        effectiveDuration = Math.max(...clocks.map((c) => c.seconds))
      } else if (Number.isFinite(ariaMax) && ariaMax > 1) {
        effectiveDuration = ariaMax
      } else if (clocks.length === 1) {
        effectiveDuration = clocks[0].seconds
      }
    }
  }
  if (!effectiveDuration || !Number.isFinite(effectiveDuration) || effectiveDuration <= 0) {
    return { ok: false }
  }

  const maxSeekable = Math.max(0, effectiveDuration - 0.5)
  const clampedTarget = Math.min(maxSeekable, targetSec)
  const ratio =
    clampedTarget <= 0 ? 0 : Math.max(0, Math.min(0.995, clampedTarget / effectiveDuration))

  const applyRangeInput = (input: HTMLInputElement, r: number) => {
    const min = Number.isFinite(Number(input.min)) && input.min !== '' ? Number(input.min) : 0
    const max =
      Number.isFinite(Number(input.max)) && input.max !== ''
        ? Number(input.max)
        : effectiveDuration!
    const value = min + (max - min) * r
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (setter) setter.call(input, String(value))
    else input.value = String(value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }

  if (target.track.tagName === 'INPUT' && (target.track as HTMLInputElement).type === 'range') {
    applyRangeInput(target.track as HTMLInputElement, ratio)
  } else {
    let rect = target.track.getBoundingClientRect()
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      target.track.scrollIntoView({ block: 'nearest' })
      rect = target.track.getBoundingClientRect()
    }
    if (rect.width <= 0) {
      if (!target.rangeInput) return { ok: false }
      applyRangeInput(target.rangeInput, ratio)
    } else {
      const x = Math.round(rect.left + Math.max(1, Math.min(rect.width - 1, rect.width * ratio)))
      const y = Math.round(rect.top + rect.height / 2)
      const prevRangeVal = target.rangeInput?.value
      const hoverOpts = {
        view: window,
        cancelable: true,
        clientX: x,
        clientY: y,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
      }
      const downOpts = {
        ...hoverOpts,
        bubbles: true,
        button: 0,
        buttons: 1,
      }
      const upOpts = { ...downOpts, buttons: 0 }
      target.track.dispatchEvent(new PointerEvent('pointerenter', { ...hoverOpts, bubbles: false }))
      target.track.dispatchEvent(new MouseEvent('mouseenter', { ...hoverOpts, bubbles: false }))
      target.track.dispatchEvent(new PointerEvent('pointerover', { ...hoverOpts, bubbles: true }))
      target.track.dispatchEvent(new MouseEvent('mouseover', { ...hoverOpts, bubbles: true }))
      target.track.dispatchEvent(new PointerEvent('pointerdown', downOpts))
      target.track.dispatchEvent(new MouseEvent('mousedown', downOpts))
      target.track.dispatchEvent(new PointerEvent('pointermove', downOpts))
      target.track.dispatchEvent(new MouseEvent('mousemove', downOpts))
      target.track.dispatchEvent(new PointerEvent('pointerup', upOpts))
      target.track.dispatchEvent(new MouseEvent('mouseup', upOpts))
      target.track.dispatchEvent(new MouseEvent('click', upOpts))
      if (target.rangeInput && target.rangeInput.value === prevRangeVal) {
        applyRangeInput(target.rangeInput, ratio)
      }
    }
  }

  const appliedSec = Math.round(clampedTarget)
  if (confirmedPlayback) {
    confirmedPlayback.elapsed = appliedSec
    confirmedPlayback.advancedAt = Date.now()
  }
  return { ok: true, elapsed: appliedSec }
}
