import { memo } from 'react'
import { ArrowRight, History, House, Library, Link2, Music2, Settings2, Upload } from 'lucide-react'
import { formatCount } from '../../../shared/ru'
import type { ViewState } from '../../../shared/sync'
import { ProjectIcon, SpotifyIcon, VKIcon } from '../components/brand/BrandIcons'
import SidebarStatus from '../components/sidebar/SidebarStatus'
import { findPausedBrowserJobId } from './browser-job'
import type { View } from './useNavigationState'

export interface AppSidebarProps {
  view: View
  openedCollectionId: string | null
  inert: boolean
  busy: boolean
  data: ViewState | null
  onGoHome: () => void
  onOpenCollectionsOverview: () => void
  onOpenCollection: (id: string) => void
  onSetView: (view: View) => void
  onImportFile: () => void
  onOpenSpotifyPanel: (jobId?: string) => void
  onOpenVK: () => void
}

export const AppSidebar = memo(function AppSidebar({
  view,
  openedCollectionId,
  inert,
  busy,
  data,
  onGoHome,
  onOpenCollectionsOverview,
  onOpenCollection,
  onSetView,
  onImportFile,
  onOpenSpotifyPanel,
  onOpenVK,
}: AppSidebarProps) {
  const runningJobsCount = data?.jobs.filter((j) => j.state === 'running').length ?? 0

  return (
    <aside className="sidebar" inert={inert}>
      <button
        type="button"
        className="brand brand-link"
        onClick={onGoHome}
        aria-label="VKSpot — добро пожаловать"
      >
        <span className="brand-mark">
          <ProjectIcon size={44} />
        </span>
        <span>
          VK<span className="brand-light">Spot</span>
        </span>
      </button>
      <div className="connection-line">
        <span>
          <VKIcon size={18} />
          VK
        </span>
        <span className="line" />
        <ArrowRight size={14} aria-hidden="true" />
        <span>
          <SpotifyIcon size={18} />
          Spotify
        </span>
      </div>
      <nav aria-label="Разделы">
        {(
          [
            { id: 'welcome', title: 'Обзор', icon: House },
            { id: 'library', title: 'Коллекции', icon: Library },
            { id: 'connections', title: 'Подключения', icon: Link2 },
            { id: 'jobs', title: 'Задания', icon: History },
            { id: 'settings', title: 'Настройки', icon: Settings2 },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            className={`nav-button ${view === item.id ? 'active' : ''}`}
            aria-current={view === item.id ? 'page' : undefined}
            onClick={() => {
              if (item.id === 'library') {
                onOpenCollectionsOverview()
                return
              }
              if (item.id === 'welcome') {
                onGoHome()
                return
              }
              onSetView(item.id)
            }}
          >
            <item.icon size={18} aria-hidden="true" />
            <span>{item.title}</span>
            {item.id === 'jobs' && runningJobsCount > 0 && <span className="nav-dot" />}
          </button>
        ))}
      </nav>
      <div className="collection-nav">
        <div className="sidebar-label">
          Мои коллекции <span>{data?.collections.length ?? 0}</span>
        </div>
        {data?.collections.map((c) => (
          <button
            key={c.id}
            className={view === 'library' && c.id === openedCollectionId ? 'current' : ''}
            onClick={() => onOpenCollection(c.id)}
          >
            <Music2 size={15} aria-hidden="true" />
            <span>{c.name}</span>
            <small>{formatCount(c.rows.length)}</small>
          </button>
        ))}
        <button className="add-collection" onClick={onImportFile} disabled={busy}>
          <Upload size={15} aria-hidden="true" />
          Импортировать список
        </button>
      </div>
      <SidebarStatus
        data={data}
        onSpotify={() => {
          const spotifyIssue =
            data?.spotify.web?.state === 'error' ||
            data?.spotify.state === 'expired' ||
            (Boolean(data?.spotify.hasSession) && data?.spotify.state === 'error')
          if (data?.spotifyBrowser?.state === 'attention') {
            onOpenSpotifyPanel(findPausedBrowserJobId(data.jobs))
          } else if (spotifyIssue) {
            onSetView('connections')
          } else if (data?.settings.searchProvider === 'browser' && !data.spotify.connected) {
            onOpenSpotifyPanel()
          } else {
            onSetView('connections')
          }
        }}
        onVK={onOpenVK}
        onJobs={() => onSetView('jobs')}
      />
    </aside>
  )
})
