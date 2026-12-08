export type LocalSearchLink = {
  id: 'bandcamp' | 'soundcloud' | 'beatport'
  label: string
  url: string
}

/** Builds read-only legal store/catalog search URLs for a track that needs a local file. */
export function buildLocalSearchLinks(track: {
  artist: string
  title: string
  version?: string
}): LocalSearchLink[] {
  const query = [track.artist, track.title, track.version]
    .map((part) => (part ?? '').trim())
    .filter(Boolean)
    .join(' ')
  if (!query) return []
  const encoded = encodeURIComponent(query)
  return [
    {
      id: 'bandcamp',
      label: 'Bandcamp',
      url: `https://bandcamp.com/search?q=${encoded}&item_type=t`,
    },
    {
      id: 'soundcloud',
      label: 'SoundCloud',
      url: `https://soundcloud.com/search/sounds?q=${encoded}`,
    },
    {
      id: 'beatport',
      label: 'Beatport',
      url: `https://www.beatport.com/search?q=${encoded}`,
    },
  ]
}
