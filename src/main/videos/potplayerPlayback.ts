// CoverViewer only: launch PotPlayer directly, never Windows file associations.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const EXE_NAMES = ['PotPlayerMini64.exe', 'PotPlayer64.exe', 'PotPlayerMini.exe', 'PotPlayer.exe']

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

/** Empty setting = detect standard install locations. A configured but invalid path must fail, not silently use another player. */
export function resolvePotPlayer(configured: string, env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = isFile): string {
  const manual = configured.trim().replace(/^"([^"]+)"$/, '$1')
  if (manual) {
    const file = path.win32.normalize(manual)
    const absolute = /^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+\\)/i.test(file)
    const named = EXE_NAMES.some((name) => name.toLowerCase() === path.win32.basename(file).toLowerCase())
    if (!absolute || !named || !exists(file)) {
      throw new Error('설정 → 내 영상 폴더에서 올바른 PotPlayer 실행 파일 경로를 지정하세요.')
    }
    return file
  }

  const drive = env.SystemDrive || 'C:'
  const roots = [...new Set([env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], drive + '\\Program Files', drive + '\\Program Files (x86)'])]
    .filter((root): root is string => !!root)
    .flatMap((root) => [path.win32.join(root, 'DAUM', 'PotPlayer'), path.win32.join(root, 'PotPlayer')])
  if (env.LOCALAPPDATA) {
    roots.push(path.win32.join(env.LOCALAPPDATA, 'Programs', 'DAUM', 'PotPlayer'), path.win32.join(env.LOCALAPPDATA, 'Programs', 'PotPlayer'))
  }
  for (const name of EXE_NAMES) {
    for (const root of roots) {
      const file = path.win32.join(root, name)
      if (exists(file)) return file
    }
  }
  throw new Error('PotPlayer를 찾지 못했습니다. 설치하거나 설정 → 내 영상 폴더에서 실행 파일 경로를 지정하세요.')
}

/** Wait for the OS to accept the launch; do not count a failed spawn as a play. The entire file path is one argument. */
export function launchPotPlayer(exe: string, file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [file], { detached: true, stdio: 'ignore', windowsHide: false, shell: false })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

export async function openInPotPlayer(file: string, configured: string): Promise<void> {
  const exe = resolvePotPlayer(configured)
  try {
    await launchPotPlayer(exe, file)
  } catch (err) {
    throw new Error(`PotPlayer 실행 실패: ${err instanceof Error ? err.message : String(err)}`)
  }
}
