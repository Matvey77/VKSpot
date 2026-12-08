const ID3_HEADER_SIZE = 10
const ID3_FOOTER_FLAG = 0x10

function sanitizeTagText(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    const isUnsafeControl =
      (code >= 0 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127
    out += isUnsafeControl ? ' ' : value[i]
  }
  return out.trim()
}

function encodeSyncsafe32(value: number): [number, number, number, number] {
  return [(value >>> 21) & 0x7f, (value >>> 14) & 0x7f, (value >>> 7) & 0x7f, value & 0x7f]
}

function decodeSyncsafe32(data: Uint8Array, offset: number): number | null {
  const b0 = data[offset]
  const b1 = data[offset + 1]
  const b2 = data[offset + 2]
  const b3 = data[offset + 3]
  if ((b0 | b1 | b2 | b3) & 0x80) return null
  return (b0 << 21) | (b1 << 14) | (b2 << 7) | b3
}

function encodeUtf16LeWithBom(text: string): Uint8Array {
  const bytes = new Uint8Array(2 + text.length * 2)
  bytes[0] = 0xff
  bytes[1] = 0xfe
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    bytes[2 + i * 2] = code & 0xff
    bytes[2 + i * 2 + 1] = (code >>> 8) & 0xff
  }
  return bytes
}

function encodeTextFrame(frameId: 'TPE1' | 'TIT2' | 'TALB', rawValue: string): Uint8Array | null {
  const value = sanitizeTagText(rawValue)
  if (!value) return null
  const textBytes = encodeUtf16LeWithBom(value)
  const payloadSize = 1 + textBytes.length
  const frame = new Uint8Array(10 + payloadSize)
  for (let i = 0; i < 4; i++) {
    frame[i] = frameId.charCodeAt(i)
  }
  // ID3v2.3 frame sizes are standard big-endian uint32 (not syncsafe).
  frame[4] = (payloadSize >>> 24) & 0xff
  frame[5] = (payloadSize >>> 16) & 0xff
  frame[6] = (payloadSize >>> 8) & 0xff
  frame[7] = payloadSize & 0xff
  frame[8] = 0
  frame[9] = 0
  // 0x01 = UTF-16 with BOM.
  frame[10] = 0x01
  frame.set(textBytes, 11)
  return frame
}

/** Strips one or more leading ID3v2 headers while leaving MPEG audio frames untouched. */
export function stripExistingId3v2(data: Uint8Array): Uint8Array {
  let offset = 0
  while (offset + ID3_HEADER_SIZE <= data.length) {
    if (
      data[offset] !== 0x49 || // 'I'
      data[offset + 1] !== 0x44 || // 'D'
      data[offset + 2] !== 0x33 // '3'
    ) {
      break
    }
    const major = data[offset + 3]
    const minor = data[offset + 4]
    if (major === 0xff || minor === 0xff) break
    const tagSize = decodeSyncsafe32(data, offset + 6)
    if (tagSize === null) break
    const hasFooter = major >= 4 && (data[offset + 5] & ID3_FOOTER_FLAG) !== 0
    const nextOffset = offset + ID3_HEADER_SIZE + tagSize + (hasFooter ? ID3_HEADER_SIZE : 0)
    if (nextOffset > data.length) break
    offset = nextOffset
  }
  return offset === 0 ? data : data.subarray(offset)
}

/** Builds a valid ID3v2.3 tag block with UTF-16LE + BOM frames for Spotify Local Files. */
export function buildId3v23Tag(tags: { artist: string; title: string; album: string }): Uint8Array {
  const frames = [
    encodeTextFrame('TPE1', tags.artist),
    encodeTextFrame('TIT2', tags.title),
    encodeTextFrame('TALB', tags.album),
  ].filter((frame): frame is Uint8Array => frame !== null)

  const payloadSize = frames.reduce((sum, frame) => sum + frame.length, 0)
  const result = new Uint8Array(ID3_HEADER_SIZE + payloadSize)
  result[0] = 0x49 // 'I'
  result[1] = 0x44 // 'D'
  result[2] = 0x33 // '3'
  result[3] = 0x03 // v2.3
  result[4] = 0x00
  result[5] = 0x00
  const [s0, s1, s2, s3] = encodeSyncsafe32(payloadSize)
  result[6] = s0
  result[7] = s1
  result[8] = s2
  result[9] = s3
  let cursor = ID3_HEADER_SIZE
  for (const frame of frames) {
    result.set(frame, cursor)
    cursor += frame.length
  }
  return result
}

/** Replaces leading ID3v2 metadata on an MP3 byte buffer without touching MPEG audio frames. */
export function rewriteMp3Id3v23(
  data: Uint8Array,
  tags: { artist: string; title: string; album: string },
): Uint8Array {
  const audioPayload = stripExistingId3v2(data)
  const tag = buildId3v23Tag(tags)
  const output = new Uint8Array(tag.length + audioPayload.length)
  output.set(tag, 0)
  output.set(audioPayload, tag.length)
  return output
}
