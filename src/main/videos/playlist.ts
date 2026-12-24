// 이어서 재생: 재생목록(.m3u8, UTF-8)을 data\videos\playlists에 쓰고 같은 PotPlayer 실행 경로로 연다.
import fs from 'node:fs'
import path from 'node:path'

export interface PlaylistEntry {
  file: string
  title: string
  /** 초 (모르면 -1) */
  duration: number | null
}

/** 확장 M3U: 제목·길이를 붙인다 */
export function buildPlaylist(entries: PlaylistEntry[]): string {
  const lines = ['#EXTM3U']
  for (const e of entries) {
    lines.push(`#EXTINF:${e.duration ? Math.round(e.duration) : -1},${e.title.replace(/[\r\n]+/g, ' ')}`)
    lines.push(e.file)
  }
  return lines.join('\r\n') + '\r\n'
}

/** 파일 이름에 쓸 수 없는 글자를 뺀다 */
export function playlistName(name: string): string {
  const clean = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return clean || '재생목록'
}

/** 재생목록을 쓴다 (같은 이름은 덮어쓴다). 오래된 재생목록은 30개만 남긴다. */
export function writePlaylist(dir: string, name: string, entries: PlaylistEntry[], ext: '.m3u8' | '.m3u' = '.m3u8'): string {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, playlistName(name) + ext)
  // BOM: 메모장이나 일부 플레이어가 .m3u를 UTF-8로 읽게
  fs.writeFileSync(file, '\ufeff' + buildPlaylist(entries), 'utf8')
  prune(dir, 30)
  return file
}

function prune(dir: string, keep: number): void {
  try {
    const list = fs
      .readdirSync(dir)
      .filter((n) => /\.m3u8?$/i.test(n))
      .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const { n } of list.slice(keep)) fs.rmSync(path.join(dir, n), { force: true })
  } catch {
    // 정리는 다음에
  }
}

/** 단일 영상과 같은 플레이어 콜백으로 열고, 실행 실패는 호출자에게 전달한다. */
export async function openPlaylist(dir: string, name: string, entries: PlaylistEntry[], open: (p: string) => Promise<void>): Promise<string> {
  const file = writePlaylist(dir, name, entries)
  await open(file)
  return file
}
