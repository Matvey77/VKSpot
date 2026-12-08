import { describe, expect, it } from 'vitest'
import { createCollection, parseImport } from '../../src/core/collection'
import {
  classifyLocalCompatibility,
  matchLocalFilesToRows,
  parseAudioFilename,
} from '../../src/core/local-matching'
import { buildLocalSearchLinks } from '../../src/core/search-links'
import { defaultMatchingRules } from '../../src/shared/defaults'
import type { ScannedLocalFile } from '../../src/shared/types'

function makeScannedFile(overrides: Partial<ScannedLocalFile> = {}): ScannedLocalFile {
  const file: ScannedLocalFile = {
    path: 'D:/Music/Artist - Song.mp3',
    fileName: 'Artist - Song.mp3',
    ext: '.mp3',
    artist: 'Artist',
    title: 'Song',
    album: '',
    duration: 200,
    codec: 'MPEG 1 Layer 3',
    container: 'MPEG',
    lossless: false,
    bitrate: 320000,
    size: 5_000_000,
    compatibility: 'ready',
    ...overrides,
  }
  file.compatibility =
    overrides.compatibility ??
    classifyLocalCompatibility({
      ext: file.ext,
      codec: file.codec,
      lossless: file.lossless,
      artist: file.artist,
      title: file.title,
    })
  return file
}

describe('local file compatibility and filename parsing', () => {
  it('classifies Spotify Local Files compatibility accurately', () => {
    expect(
      classifyLocalCompatibility({ ext: '.mp3', codec: 'MPEG 1 Layer 3', artist: '', title: '' }),
    ).toBe('ready')
    expect(
      classifyLocalCompatibility({
        ext: '.m4a',
        codec: 'AAC',
        lossless: false,
        artist: 'A',
        title: 'B',
      }),
    ).toBe('ready')
    expect(
      classifyLocalCompatibility({
        ext: '.m4a',
        codec: 'AAC',
        lossless: false,
        artist: '',
        title: '',
      }),
    ).toBe('needs-tags')
    expect(
      classifyLocalCompatibility({
        ext: '.m4a',
        codec: 'ALAC',
        lossless: true,
        artist: 'A',
        title: 'B',
      }),
    ).toBe('needs-transcode')
    for (const ext of ['.flac', '.ogg', '.opus', '.wav', '.wma']) {
      expect(
        classifyLocalCompatibility({
          ext,
          codec: ext.slice(1).toUpperCase(),
          artist: 'A',
          title: 'B',
        }),
      ).toBe('needs-transcode')
    }
  })

  it('parses audio filenames while protecting numeric artist names and version brackets', () => {
    expect(parseAudioFilename('01. Кино - Группа крови (Live).mp3')).toEqual({
      artist: 'Кино',
      title: 'Группа крови (Live)',
    })
    expect(parseAudioFilename('50 Cent - In Da Club [320kbps].mp3')).toEqual({
      artist: '50 Cent',
      title: 'In Da Club',
    })
    expect(parseAudioFilename('02 - Daft Punk — Harder Better (Slowed) (vk.com).flac')).toEqual({
      artist: 'Daft Punk',
      title: 'Harder Better (Slowed)',
    })
    expect(parseAudioFilename('OnlyTitleTrack.mp3')).toEqual({
      artist: '',
      title: 'OnlyTitleTrack',
    })
  })

  it('builds safe external search links for legal catalogs', () => {
    const links = buildLocalSearchLinks({ artist: 'Кино', title: 'Перемен', version: 'Live' })
    expect(links.map((item) => item.id)).toEqual(['bandcamp', 'soundcloud', 'beatport'])
    expect(links[0].url).toContain('https://bandcamp.com/search?q=')
    expect(buildLocalSearchLinks({ artist: '', title: '' })).toEqual([])
  })
})

describe('matchLocalFilesToRows', () => {
  it('matches exact by tags, exact by filename with duration, flags review cases, and preserves repeats', () => {
    const preview = parseImport(
      JSON.stringify({
        expectedCount: 5,
        tracks: [
          { id: '1', artist: 'Альянс', title: 'На заре', duration: 344 },
          { id: '2', artist: 'Альянс', title: 'На заре', duration: 344 },
          { id: '3', artist: 'Daft Punk', title: 'Aerodynamic', duration: 207 },
          { id: '4', artist: 'Rare Artist', title: 'Rare Track (Slowed)', duration: 180 },
          { id: '5', artist: 'Missing Artist', title: 'Nowhere', duration: 150 },
        ],
      }),
      '.json',
      'LocalTest',
    )
    const collection = createCollection(preview)

    const files: ScannedLocalFile[] = [
      // Exact tag match (matches both repeat rows 1 & 2!)
      makeScannedFile({
        path: 'D:/Downloads/Alyans - Na Zare.mp3',
        fileName: 'Alyans - Na Zare.mp3',
        artist: 'Альянс',
        title: 'На заре',
        duration: 345,
      }),
      // Filename-only match WITH matching duration -> exact
      makeScannedFile({
        path: 'D:/Downloads/Daft Punk - Aerodynamic.mp3',
        fileName: 'Daft Punk - Aerodynamic.mp3',
        artist: '',
        title: '',
        duration: 206,
      }),
      // Duration mismatch + missing version token -> review
      makeScannedFile({
        path: 'D:/Downloads/Rare Artist - Rare Track.flac',
        fileName: 'Rare Artist - Rare Track.flac',
        ext: '.flac',
        codec: 'FLAC',
        lossless: true,
        artist: 'Rare Artist',
        title: 'Rare Track',
        duration: 215,
      }),
    ]

    const report = matchLocalFilesToRows(
      collection.rows,
      files,
      defaultMatchingRules,
      'D:/Downloads',
    )
    expect(report.exact.map((item) => item.position)).toEqual([1, 2, 3])
    expect(report.exact[0].best?.file.path).toBe('D:/Downloads/Alyans - Na Zare.mp3')
    expect(report.exact[1].best?.file.path).toBe('D:/Downloads/Alyans - Na Zare.mp3')
    expect(report.exact[2].best?.matchedBy).toBe('filename')
    expect(report.review.map((item) => item.position)).toEqual([4])
    expect(report.review[0].reason).toBe('version')
    expect(report.unmatched.map((item) => item.position)).toEqual([5])
  })
})
