import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { FfmpegStatus } from '../../shared/types'

const execFileAsync = promisify(execFile)

function resolveCandidateCommand(customPath?: string): string {
  const trimmed = (customPath ?? '').trim()
  return trimmed || 'ffmpeg'
}

export async function detectFfmpeg(customPath?: string): Promise<FfmpegStatus> {
  const command = resolveCandidateCommand(customPath)
  try {
    const versionOut = await execFileAsync(command, ['-version'], {
      timeout: 5000,
      windowsHide: true,
      maxBuffer: 512 * 1024,
    })
    const firstLine =
      (versionOut.stdout || versionOut.stderr || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean) ?? ''
    const versionMatch = firstLine.match(/ffmpeg version\s+(\S+)/i)
    const version = versionMatch?.[1] ?? (firstLine || 'установлен')
    let hasMp3Encoder = /--enable-libmp3lame/i.test(versionOut.stdout || '')
    if (!hasMp3Encoder) {
      const encodersOut = await execFileAsync(command, ['-hide_banner', '-encoders'], {
        timeout: 5000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      }).catch(() => ({ stdout: '' }))
      hasMp3Encoder = /\blibmp3lame\b/i.test(encodersOut.stdout || '')
    }
    return {
      available: true,
      path: command,
      version,
      hasMp3Encoder,
      ...(!hasMp3Encoder
        ? { error: 'В найденной сборке ffmpeg нет кодека libmp3lame для записи MP3.' }
        : {}),
    }
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    const message =
      err?.code === 'ENOENT'
        ? customPath?.trim()
          ? 'По указанному пути ffmpeg не найден.'
          : 'ffmpeg не найден в системе (PATH).'
        : 'Не удалось запустить ffmpeg. Проверь путь и права запуска.'
    return {
      available: false,
      path: command,
      version: '',
      hasMp3Encoder: false,
      error: message,
    }
  }
}

export async function transcodeToSpotifyMp3(
  ffmpegPath: string,
  srcPath: string,
  dstPath: string,
  tags: { artist: string; title: string; album: string },
): Promise<void> {
  const tempPath = join(
    dirname(dstPath),
    `.${basename(dstPath)}.tmp-${process.pid}-${randomUUID()}.mp3`,
  )
  try {
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-v',
        'error',
        '-i',
        srcPath,
        '-vn',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '320k',
        '-id3v2_version',
        '3',
        '-map_metadata',
        '-1',
        '-metadata',
        `artist=${tags.artist}`,
        '-metadata',
        `title=${tags.title}`,
        '-metadata',
        `album=${tags.album}`,
        tempPath,
      ],
      { timeout: 180_000, windowsHide: true, maxBuffer: 1024 * 1024 },
    )
    await fs.rename(tempPath, dstPath)
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {})
    throw new Error(`Не удалось конвертировать файл «${basename(srcPath)}» через ffmpeg.`, {
      cause: error,
    })
  }
}

export async function remuxM4aWithTags(
  ffmpegPath: string,
  srcPath: string,
  dstPath: string,
  tags: { artist: string; title: string; album: string },
): Promise<void> {
  const tempPath = join(
    dirname(dstPath),
    `.${basename(dstPath)}.tmp-${process.pid}-${randomUUID()}.m4a`,
  )
  try {
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-v',
        'error',
        '-i',
        srcPath,
        '-vn',
        '-c:a',
        'copy',
        '-map_metadata',
        '-1',
        '-metadata',
        `artist=${tags.artist}`,
        '-metadata',
        `title=${tags.title}`,
        '-metadata',
        `album=${tags.album}`,
        '-movflags',
        '+faststart',
        tempPath,
      ],
      { timeout: 60_000, windowsHide: true, maxBuffer: 1024 * 1024 },
    )
    await fs.rename(tempPath, dstPath)
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {})
    throw new Error(`Не удалось обновить теги M4A для «${basename(srcPath)}» через ffmpeg.`, {
      cause: error,
    })
  }
}
