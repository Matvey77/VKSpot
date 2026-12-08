import { app, BrowserWindow, dialog, protocol, session, shell } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { resolveResource } from './platform/files'
import { LOCAL_PREVIEW_SCHEME, LocalPreviewService } from './platform/local-preview'
import { registerIpc } from './ipc/register'
import { resolveDevRendererUrl } from './ipc/router'
import { Jobs } from './jobs/runner'
import { configureSpotifyNetwork, configureVKNetwork } from './platform/network'
import { proxySchema } from '../shared/model'
import { humanizeNetworkError } from '../shared/ru'
import type { PrepareLocalProgressEvent, SpotifyEmbedErrorEvent } from '../shared/types'
import { Spotify } from './integrations/spotify/api'
import { SpotifyBrowser } from './integrations/spotify/browser'
import { SpotifyConnectionChecker } from './integrations/spotify/connection'
import { SpotifyPreviewService } from './integrations/spotify/preview'
import { runStartupConnectionChecks } from './startup-checks'
import { Store } from './storage'
import { VKDiagnostics } from './integrations/vk/diagnostics'
import { VKAudioPlayer } from './integrations/vk/audio'
import { VKSessionManager } from './integrations/vk/session'

const SPOTIFY_EMBED_URL_RE = /^https:\/\/open\.spotify\.com\/embed\/track\/([A-Za-z0-9]{22})/i

let main: BrowserWindow
const backgroundTest =
  process.env.VKSPOT_BACKGROUND_TEST === '1' && Boolean(process.env.VKSPOT_DATA_DIR)
let store: Store
let spotify: Spotify
let spotifyConnection: SpotifyConnectionChecker
let jobs: Jobs
let spotifyBrowser: SpotifyBrowser
let spotifyPreview: SpotifyPreviewService
let vkAudio: VKAudioPlayer
let vkSession: VKSessionManager
let localPreview: LocalPreviewService

const changed = () => {
  if (main && !main.isDestroyed()) main.webContents.send('vkspot:change')
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: LOCAL_PREVIEW_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: false,
    },
  },
])

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

app
  .whenReady()
  .then(async () => {
    if (process.platform === 'linux' && app.commandLine.hasSwitch('no-sandbox')) {
      throw new Error(
        'Системная песочница Chromium недоступна. Включите пользовательские пространства имён или установите пакет DEB.',
      )
    }
    if (process.env.VKSPOT_DATA_DIR) app.setPath('userData', process.env.VKSPOT_DATA_DIR)
    const dataPath = app.getPath('userData')
    mkdirSync(dataPath, { recursive: true })
    store = new Store(join(dataPath, 'collection.db'))
    localPreview = new LocalPreviewService(store)
    localPreview.registerProtocol()

    const startupSettings = store.settings()
    const spotifyProxy = proxySchema.safeParse(startupSettings.spotifyProxy)
    const vkProxy = proxySchema.safeParse(startupSettings.vkProxy)
    await Promise.all([
      configureSpotifyNetwork(spotifyProxy.success ? spotifyProxy.data : '', {
        closeConnections: false,
      }),
      configureVKNetwork(
        startupSettings.useProxyForVK && vkProxy.success,
        vkProxy.success ? vkProxy.data : '',
        { closeConnections: false },
      ),
    ])

    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) =>
      callback(false),
    )
    session.defaultSession.setPermissionCheckHandler(() => false)
    session.defaultSession.on('will-download', (event) => event.preventDefault())

    spotify = new Spotify(join(dataPath, 'spotify.enc'), (url, init) =>
      session.fromPartition('vkspot-spotify-api').fetch(url, init),
    )
    spotifyConnection = new SpotifyConnectionChecker({
      spotify,
      fetchWeb: (url, init) =>
        session.fromPartition('persist:vkspot-spotify-browser').fetch(url, init),
      getProfileName: () => store.value('spotifyName', ''),
      setProfileName: (name) => store.setValue('spotifyName', name),
      onChange: changed,
      onAfterApiCheck: () => jobs?.wake(),
    })
    spotifyBrowser = new SpotifyBrowser(
      () => main,
      changed,
      () => spotifyConnection.reportWebReachable(),
    )
    spotifyPreview = new SpotifyPreviewService((url, init) =>
      session.fromPartition('vkspot-spotify-api').fetch(url, init),
    )
    const vkDiagnostics = new VKDiagnostics(dataPath, app.getVersion())
    vkAudio = new VKAudioPlayer(
      () => main,
      () => vkSession.libraryURL(),
      (message) => {
        if (main && !main.isDestroyed()) main.webContents.send('vkspot:vk-audio-progress', message)
      },
      (state) => {
        if (main && !main.isDestroyed()) main.webContents.send('vkspot:vk-audio-state', state)
      },
      vkDiagnostics,
      (state, libraryURL) => vkSession.reportPlaybackStatus(state, libraryURL),
    )

    vkSession = new VKSessionManager({
      backgroundTest,
      onChange: changed,
      onProgress: (progress) => {
        if (!main.isDestroyed()) main.webContents.send('vkspot:vk-progress', progress)
      },
      resolveResource,
      diagnostics: vkDiagnostics,
      wasPreviouslyConnected: () => store.value('vkPreviouslyConnected', false),
      onConnectedChange: (connected) => store.setValue('vkPreviouslyConnected', connected),
    })

    main = new BrowserWindow({
      width: 1440,
      height: 920,
      show: !backgroundTest,
      ...(backgroundTest
        ? {
            ...(process.platform === 'win32' ? { opacity: 0 } : {}),
            skipTaskbar: true,
            focusable: false,
          }
        : {}),
      minWidth: 940,
      minHeight: 640,
      title: 'VKSpot',
      icon: app.isPackaged
        ? join(process.resourcesPath, 'icon.png')
        : join(app.getAppPath(), 'resources/icon.png'),
      backgroundColor: '#f4f6f5',
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
      },
    })

    main.webContents.setUserAgent(
      main.webContents.getUserAgent().replace(/\s(?:Electron|VKSpot|vkspot)\/\S+/g, ''),
    )

    main.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const parsed = new URL(url)
        if (
          parsed.protocol === 'https:' &&
          !parsed.username &&
          !parsed.password &&
          (parsed.hostname === 'open.spotify.com' || parsed.hostname === 'spotify.com')
        ) {
          void shell.openExternal(parsed.href)
        }
      } catch {
        // Ignore invalid window.open URLs.
      }
      return { action: 'deny' }
    })

    jobs = new Jobs(store, spotify, changed, spotifyBrowser)

    if (backgroundTest) {
      main.setIgnoreMouseEvents(true)
      main.showInactive()
    }

    main.webContents.on('will-navigate', (event) => event.preventDefault())
    main.webContents.on('will-redirect', (event) => event.preventDefault())
    main.webContents.on('will-frame-navigate', (details) => {
      if (details.isMainFrame) {
        details.preventDefault()
        return
      }
      try {
        const parsed = new URL(details.url)
        if (
          parsed.protocol !== 'https:' ||
          parsed.hostname !== 'open.spotify.com' ||
          parsed.username ||
          parsed.password
        ) {
          details.preventDefault()
        }
      } catch {
        details.preventDefault()
      }
    })
    main.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (isMainFrame || errorCode === -3 || main.isDestroyed()) return
        const match = validatedURL.match(SPOTIFY_EMBED_URL_RE)
        if (!match) return
        const raw = errorDescription || String(errorCode)
        const isTimeout = /TIMED_OUT|TIMEOUT/i.test(raw) || errorCode === -7 || errorCode === -118
        const message = humanizeNetworkError(
          raw,
          'Не удалось загрузить виджет Spotify. Проверь интернет или прокси Spotify в «Подключениях».',
        )
        const payload: SpotifyEmbedErrorEvent = {
          trackId: match[1],
          errorKind: isTimeout ? 'timeout' : 'network',
          message,
        }
        main.webContents.send('vkspot:spotify-embed-error', payload)
      },
    )
    session.defaultSession.webRequest.onCompleted(
      { urls: ['https://open.spotify.com/embed/track/*'] },
      (details) => {
        if (details.statusCode < 400 || main.isDestroyed()) return
        const match = details.url.match(SPOTIFY_EMBED_URL_RE)
        if (!match) return
        let errorKind: SpotifyEmbedErrorEvent['errorKind'] = 'network'
        let message = `Spotify вернул ошибку ${details.statusCode} при загрузке виджета.`
        if (details.statusCode === 403) {
          errorKind = 'geo'
          message =
            'Spotify ограничил доступ к виджету для этого подключения. Проверь прокси Spotify в «Подключениях».'
        } else if (details.statusCode === 404) {
          errorKind = 'unavailable'
          message = 'Трек недоступен для встроенного прослушивания в Spotify.'
        } else if (details.statusCode === 429) {
          errorKind = 'rate-limit'
          message = 'Spotify временно ограничил частоту запросов виджета. Повтори позже.'
        } else if (details.statusCode >= 500) {
          message = 'Сервер Spotify временно недоступен. Повтори попытку позже.'
        }
        main.webContents.send('vkspot:spotify-embed-error', {
          trackId: match[1],
          errorKind,
          message,
        } satisfies SpotifyEmbedErrorEvent)
      },
    )
    main.webContents.on('before-input-event', (event, input) => {
      if (
        input.type === 'keyDown' &&
        input.key === 'Escape' &&
        !main.isDestroyed() &&
        main.webContents.focusedFrame &&
        main.webContents.focusedFrame !== main.webContents.mainFrame
      ) {
        event.preventDefault()
        main.webContents.focus()
        main.webContents.send('vkspot:inspector-escape')
      }
    })
    const rendererFilePath = join(__dirname, '../renderer/index.html')
    const devRendererUrl = resolveDevRendererUrl()
    registerIpc({
      main,
      store,
      spotify,
      spotifyConnection,
      jobs,
      spotifyBrowser,
      spotifyPreview,
      localPreview,
      vkAudio,
      vkSession,
      vkDiagnostics,
      dataPath,
      changed,
      onLocalPrepareProgress: (progress: PrepareLocalProgressEvent | null) => {
        if (main && !main.isDestroyed()) {
          main.webContents.send('vkspot:local-prepare-progress', progress)
        }
      },
      rendererFilePath,
      devRendererUrl,
    })

    main.webContents.once('did-finish-load', () => {
      void runStartupConnectionChecks(
        {
          enabled: store.settings().checkConnectionsOnStartup,
          backgroundTest,
          forceInTest: process.env.VKSPOT_STARTUP_CHECKS === '1',
        },
        {
          checkVK: () => vkSession.checkConnection({ origin: 'startup', recordDiagnostics: false }),
          checkSpotify: () => spotifyConnection.checkConnection({ origin: 'startup' }),
        },
      )
    })

    if (devRendererUrl) void main.loadURL(devRendererUrl)
    else void main.loadFile(rendererFilePath)

    app.on('before-quit', () => {
      jobs.shutdown()
      spotifyConnection.dispose()
      vkSession.dispose()
      spotifyBrowser.close()
      vkAudio.close()
      store.close()
    })
    app.on('window-all-closed', () => app.quit())
  })
  .catch((error) => {
    dialog.showErrorBox('VKSpot', String(error))
    app.quit()
  })
