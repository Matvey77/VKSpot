import { describe, expect, it } from 'vitest'
import { parseBuffer } from 'music-metadata'
import { buildId3v23Tag, rewriteMp3Id3v23, stripExistingId3v2 } from '../../src/core/id3v2'

/** Builds minimal valid MPEG-1 Layer III 128 kbps 44.1 kHz CBR silent frames (417 bytes each). */
function makeSyntheticMpegFrames(frameCount = 4): Uint8Array {
  const frameSize = 417
  const buf = new Uint8Array(frameSize * frameCount)
  for (let i = 0; i < frameCount; i++) {
    const offset = i * frameSize
    // Sync word (0xFFE), MPEG1 (11), Layer III (01), no CRC (1) -> 0xFF 0xFB
    // Bitrate index 9 (128 kbps), Sample rate 0 (44100 Hz), no padding, private 0 -> 0x90
    // Stereo, mode ext 0, copyright 0, original 1, emphasis 0 -> 0x04
    buf[offset] = 0xff
    buf[offset + 1] = 0xfb
    buf[offset + 2] = 0x90
    buf[offset + 3] = 0x04
  }
  return buf
}

describe('ID3v2.3 writer', () => {
  it('writes valid UTF-16LE ID3v2.3 tags readable by music-metadata including Cyrillic and Unicode', async () => {
    const frames = makeSyntheticMpegFrames(10)
    const tagged = rewriteMp3Id3v23(frames, {
      artist: 'Кино & Альянс',
      title: 'На заре (Slowed ✨)',
      album: 'VKSpot-12345678 #2',
    })

    const parsed = await parseBuffer(tagged, { mimeType: 'audio/mpeg' })
    expect(parsed.common.artist).toBe('Кино & Альянс')
    expect(parsed.common.title).toBe('На заре (Slowed ✨)')
    expect(parsed.common.album).toBe('VKSpot-12345678 #2')
    expect(parsed.format.codec).toMatch(/MPEG/i)
    expect(parsed.format.duration).toBeGreaterThan(0)
    expect(stripExistingId3v2(tagged)).toEqual(frames)
  })

  it('replaces existing stacked ID3v2.3 and ID3v2.4 (with footer) headers without corrupting audio frames', async () => {
    const frames = makeSyntheticMpegFrames(4)
    const firstTag = buildId3v23Tag({ artist: 'Old', title: 'Old Title', album: 'Old Album' })
    // Synthetic ID3v2.4 header with footer flag (0x10) and 0-byte payload -> 10 header + 10 footer bytes.
    const v24WithFooter = new Uint8Array(20)
    v24WithFooter.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00], 0)
    v24WithFooter.set([0x33, 0x44, 0x49, 0x04, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00], 10)

    const stacked = new Uint8Array(firstTag.length + v24WithFooter.length + frames.length)
    stacked.set(firstTag, 0)
    stacked.set(v24WithFooter, firstTag.length)
    stacked.set(frames, firstTag.length + v24WithFooter.length)

    const rewritten = rewriteMp3Id3v23(stacked, {
      artist: 'Fresh Artist',
      title: 'Fresh Title',
      album: 'VKSpot-abcdef12',
    })

    expect(stripExistingId3v2(rewritten)).toEqual(frames)
    const parsed = await parseBuffer(rewritten, { mimeType: 'audio/mpeg' })
    expect(parsed.common.artist).toBe('Fresh Artist')
    expect(parsed.common.title).toBe('Fresh Title')
    expect(parsed.common.album).toBe('VKSpot-abcdef12')
  })
})
