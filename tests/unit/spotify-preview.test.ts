import { describe, expect, it, vi } from 'vitest'
import {
  extractSpotifyAudioPreviewUrl,
  isAllowedSpotifyPreviewAudioUrl,
  isValidSpotifyTrackId,
  SpotifyPreviewService,
} from '../../src/main/integrations/spotify/preview'

const VALID_ID = '4cOdK2wGLETKBW3PvgPWqT'
const OTHER_ID = '1111111111111111111111'

describe('SpotifyPreviewService and URL helpers', () => {
  it('validates 22-character track IDs and allowed Spotify audio CDN URLs', () => {
    expect(isValidSpotifyTrackId(VALID_ID)).toBe(true)
    expect(isValidSpotifyTrackId('short')).toBe(false)
    expect(isValidSpotifyTrackId('4cOdK2wGLETKBW3PvgPWq!')).toBe(false)

    expect(isAllowedSpotifyPreviewAudioUrl('https://p.scdn.co/mp3-preview/abc123?cid=def')).toBe(
      true,
    )
    expect(isAllowedSpotifyPreviewAudioUrl('https://audio-ak.spotifycdn.com/sample.mp3')).toBe(true)
    expect(isAllowedSpotifyPreviewAudioUrl('http://p.scdn.co/mp3-preview/abc')).toBe(false)
    expect(isAllowedSpotifyPreviewAudioUrl('https://user@p.scdn.co/mp3-preview/abc')).toBe(false)
    expect(isAllowedSpotifyPreviewAudioUrl('https://p.scdn.co:8443/mp3-preview/abc')).toBe(false)
    expect(isAllowedSpotifyPreviewAudioUrl('https://p.scdn.co.evil.test/mp3-preview/abc')).toBe(
      false,
    )
  })

  it('extracts audioPreview.url from __NEXT_DATA__, base64 initial-state, and regex fallback', () => {
    const nextHtml = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          state: {
            data: {
              entity: {
                audioPreview: { url: 'https://p.scdn.co/mp3-preview/nextdata123' },
              },
            },
          },
        },
      },
    })}</script></html>`
    expect(extractSpotifyAudioPreviewUrl(nextHtml)).toBe(
      'https://p.scdn.co/mp3-preview/nextdata123',
    )

    const initialPayload = Buffer.from(
      JSON.stringify({ audioPreview: { url: 'https://p.scdn.co/mp3-preview/initial123' } }),
    ).toString('base64')
    const initialHtml = `<html><script id="initial-state">${initialPayload}</script></html>`
    expect(extractSpotifyAudioPreviewUrl(initialHtml)).toBe(
      'https://p.scdn.co/mp3-preview/initial123',
    )

    const escapedHtml =
      '<html><script>window.__DATA={"audioPreview":{"url":"https:\\/\\/p.scdn.co\\/mp3-preview\\/escaped\\u0026x=1"}}</script></html>'
    expect(extractSpotifyAudioPreviewUrl(escapedHtml)).toBe(
      'https://p.scdn.co/mp3-preview/escaped&x=1',
    )

    expect(extractSpotifyAudioPreviewUrl('<html><body>No preview</body></html>')).toBeNull()
    expect(
      extractSpotifyAudioPreviewUrl(
        '<html><script id="__NEXT_DATA__">{"audioPreview":{"url":"https://evil.example/x.mp3"}}</script></html>',
      ),
    ).toBeNull()
  })

  it('fetches MP3 preview, caches in LRU, and clears cache on demand', async () => {
    const html =
      '<html><script id="__NEXT_DATA__" type="application/json">{"audioPreview":{"url":"https://p.scdn.co/mp3-preview/sample"}}</script></html>'
    const audioBytes = new Uint8Array([1, 2, 3, 4])
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith('https://open.spotify.com/embed/track/')) {
        return new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      }
      return new Response(audioBytes, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      })
    })

    const service = new SpotifyPreviewService(fetchMock)
    const first = await service.load(VALID_ID)
    expect(first).toEqual({ kind: 'audio', mimeType: 'audio/mpeg', bytes: audioBytes })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const second = await service.load(VALID_ID)
    expect(second).toEqual({ kind: 'audio', mimeType: 'audio/mpeg', bytes: audioBytes })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    service.clearCache()
    await service.load(VALID_ID)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('falls back to embed-only when preview URL is absent, redirected off-host, or non-audio', async () => {
    const noPreviewFetch = vi.fn(async () => new Response('<html></html>', { status: 200 }))
    const service1 = new SpotifyPreviewService(noPreviewFetch)
    expect(await service1.load(VALID_ID)).toMatchObject({ kind: 'embed-only' })

    const nonAudioFetch = vi.fn(async (url: string) => {
      if (url.includes('open.spotify.com')) {
        return new Response(
          '<script id="__NEXT_DATA__">{"audioPreview":{"url":"https://p.scdn.co/mp3-preview/x"}}</script>',
          { status: 200 },
        )
      }
      return new Response('<html>blocked</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })
    })
    const service2 = new SpotifyPreviewService(nonAudioFetch)
    expect(await service2.load(VALID_ID)).toMatchObject({ kind: 'embed-only' })

    const redirectResponse = {
      ok: true,
      status: 200,
      url: 'https://evil.example/redirect.mp3',
      headers: new Headers({ 'content-type': 'audio/mpeg' }),
      arrayBuffer: async () => new Uint8Array([1, 2]).buffer,
    } as Response
    const evilRedirectFetch = vi.fn(async (url: string) =>
      url.includes('open.spotify.com')
        ? new Response(
            '<script id="__NEXT_DATA__">{"audioPreview":{"url":"https://p.scdn.co/mp3-preview/x"}}</script>',
            { status: 200 },
          )
        : redirectResponse,
    )
    const service3 = new SpotifyPreviewService(evilRedirectFetch)
    expect(await service3.load(OTHER_ID)).toMatchObject({ kind: 'embed-only' })
  })

  it('classifies 403 geo, 404 unavailable, 429 rate-limit, timeout, and network errors', async () => {
    const service403 = new SpotifyPreviewService(async () => new Response('', { status: 403 }))
    expect(await service403.load(VALID_ID)).toMatchObject({ kind: 'error', errorKind: 'geo' })

    const service404 = new SpotifyPreviewService(async () => new Response('', { status: 404 }))
    expect(await service404.load(VALID_ID)).toMatchObject({
      kind: 'error',
      errorKind: 'unavailable',
    })

    const service429 = new SpotifyPreviewService(async () => new Response('', { status: 429 }))
    expect(await service429.load(VALID_ID)).toMatchObject({
      kind: 'error',
      errorKind: 'rate-limit',
    })

    const serviceTimeout = new SpotifyPreviewService(async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError')
    })
    expect(await serviceTimeout.load(VALID_ID)).toMatchObject({
      kind: 'error',
      errorKind: 'timeout',
    })

    const serviceProxyErr = new SpotifyPreviewService(async () => {
      throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
    })
    const proxyRes = await serviceProxyErr.load(VALID_ID)
    expect(proxyRes).toMatchObject({ kind: 'error', errorKind: 'network' })
    if (proxyRes.kind === 'error') {
      expect(proxyRes.message).toContain('прокси')
      expect(proxyRes.message).not.toContain('ERR_')
    }
  })
})
