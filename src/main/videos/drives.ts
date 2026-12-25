// 영상 폴더가 있는 드라이브 찾기. 외장하드는 꽂을 때마다 드라이브 문자가 바뀔 수 있어서
// 드라이브 일련번호(Windows의 stat.dev)로 같은 하드인지 확인한다.
import { execFile } from 'node:child_process'
import fs from 'node:fs'

/** 드라이브 일련번호. 경로가 없으면 null */
export function volumeOf(p: string): number | null {
  try {
    return fs.statSync(p).dev
  } catch {
    return null
  }
}

/**
 * 등록한 영상 폴더의 지금 경로. 원래 경로에 없으면 다른 드라이브 문자에서 같은 일련번호·같은 폴더를 찾는다.
 * 연결 안 됨이면 null.
 */
export function locate(original: string, volume: number | null): string | null {
  const here = volumeOf(original)
  if (here !== null && (volume === null || here === volume)) return original
  if (volume === null || !/^[a-z]:[\\/]/i.test(original)) return null
  const own = original[0].toUpperCase()
  for (let c = 67; c <= 90; c++) {
    const letter = String.fromCharCode(c)
    if (letter === own) continue
    const candidate = letter + original.slice(1)
    if (volumeOf(candidate) === volume) return candidate
  }
  return null
}

/** 드라이브 이름 (예: "My Book"). 처음 등록할 때 한 번만 묻는다. */
export function driveLabel(p: string): Promise<string | null> {
  const m = /^([a-z]):/i.exec(p)
  if (!m || process.platform !== 'win32') return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-Volume -DriveLetter ${m[1]}).FileSystemLabel`],
      { timeout: 8000, windowsHide: true, encoding: 'utf8' },
      (err, out) => resolve(err ? null : out.trim() || null),
    )
  })
}

/** Windows가 네트워크 드라이브라고 확인한 경우에만 직접 삭제를 허용한다. */
export type NetworkDriveCheck = (p: string) => Promise<boolean>

function windowsDriveType(letter: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `([System.IO.DriveInfo]::new('${letter}:\\')).DriveType.ToString()`],
      { timeout: 8000, windowsHide: true, encoding: 'utf8' },
      (err, out) => resolve(err ? '' : out.trim()),
    )
  })
}

/** 작업마다 새 판정을 만들고, 같은 드라이브의 조회 결과만 작업 중 재사용한다. 오류나 알 수 없는 경로는 휴지통으로만 처리한다. */
export function networkDriveChecker(platform = process.platform, lookup = windowsDriveType): NetworkDriveCheck {
  const types = new Map<string, Promise<boolean>>()
  return async (p) => {
    if (platform !== 'win32') return false
    // UNC 및 확장 UNC 경로. 장치 경로(\\.\, \\?\C:\)는 제외한다.
    if (/^\\\\(?:\?\\UNC\\|(?=[^?.\\]))[^\\]+\\[^\\]+/i.test(p)) return true
    const letter = /^(?:\\\\\?\\)?([a-z]):[\\/]/i.exec(p)?.[1].toUpperCase()
    if (!letter) return false
    if (!types.has(letter))
      types.set(
        letter,
        lookup(letter).then(
          (t) => t === 'Network',
          () => false,
        ),
      )
    return types.get(letter)!
  }
}
