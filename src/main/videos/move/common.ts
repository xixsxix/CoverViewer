// 옮기기(move.ts)의 공용 조각: 파일 작업(MoveFs)·진행 기록 저장·앱 임시 이름·오류 글·옮긴 파일의 기록 맞추기.
// 옮기기 실행(move.ts)과 끊긴 옮기기 정리(move/journal.ts)가 함께 쓴다. 이 파일은 move/의 다른 파일을 가져오지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import type { MoveEntry, MoveProgress, PendingMove } from '@shared/videoTypes'
import { movedState, relocatedFile } from '../carry'
import type { VideoCtx } from '../context'
import { volumeOf } from '../drives'
import { copyVerifiedWatched, pathExists, renameNoReplace, type CopyWatch, type Rename } from '../fileOps'
import { savePending } from '../pending'
import type { QbitPaths } from '../qbit'
import { fileMark, renameError } from '../rename'
import { fileId } from '../scan'

/** 옮길 곳 드라이브에 남겨 둘 여유 (소유자가 정함: 10GB. 가득 채우지 않는다) */
export const RESERVE = 10 * 1024 ** 3

/** 옮긴 기록은 최근 이만큼 남긴다 (파일마다) */
const MAX_LOG = 2000

/** 앱이 만드는 임시 복사본 이름 (진행 기록의 이름이 이 모양이 아니면 손대지 않는다) */
export const TEMP_RE = /^[^\\/:]+\.cv-[0-9a-f]{6}\.tmp$/

export const DISCARD_HINT =
  '옮긴 기록 창에서 무엇이 남았는지 보고, 정리할 수 없으면 "기록만 버리기"로 기록을 지울 수 있습니다 (원본을 지운 뒤의 하나뿐인 복사본은 지우지 않고 보이는 이름으로 둡니다)'

/** 옮기기가 쓰는 파일 작업. 앱은 realMoveFs, 시험은 일부를 바꿔 다른 드라이브·잠긴 파일·비교 실패·드라이브 바뀜을 흉내 낸다 */
export interface MoveFs {
  /** 원본 → 새 자리 이름 바꾸기 (같은 드라이브, 덮어쓰지 않는다). 다른 드라이브면 EXDEV를 던진다 */
  rename: Rename
  /** 옮긴 원본 지우기 (복사본 비교가 끝나고 그대로인 것을 본 뒤에만 부른다) */
  remove: (file: string) => void
  /** 다른 드라이브로 복사하고 끝까지 비교 (없는 이름에 만든다. 실패하면 복사본을 지우고 예외) */
  copy: (src: string, dest: string, watch: CopyWatch) => Promise<void>
  /** 그 폴더가 있는 드라이브의 빈 공간 (모르면 null) */
  freeSpace: (dir: string) => number | null
  /** 두 경로가 같은 드라이브인지 (모르면 true: 이름 바꾸기를 해 보고 EXDEV면 건너뛴다) */
  sameDrive: (a: string, b: string) => boolean
  /** 드라이브 일련번호 (옮기는 도중 다른 드라이브로 바뀌었는지 본다) */
  volume: (p: string) => number | null
}

export const realMoveFs: MoveFs = {
  rename: renameNoReplace,
  remove: (file) => fs.unlinkSync(file),
  copy: copyVerifiedWatched,
  freeSpace: (dir) => {
    try {
      const s = fs.statfsSync(dir)
      return Number(s.bavail) * Number(s.bsize)
    } catch {
      return null
    }
  },
  sameDrive: (a, b) => {
    const va = volumeOf(a)
    const vb = volumeOf(b)
    return va === null || vb === null || va === vb
  },
  volume: volumeOf,
}

export interface MoveEnv {
  fs: MoveFs
  qbit: () => QbitPaths
  /** 진행 알림 (화면) */
  emit?: (p: MoveProgress) => void
  /** data\logs\videos.log에 한 줄 (원본을 지운 것·되찾은 것·기록만 버린 것) */
  log?: (line: string) => void
}

/** 임시 복사본 이름: 이름 전체를 남긴다 (영상 X.mp4와 자막 X.srt가 겹치지 않게). .tmp라 훑기·자막 짝 찾기가 읽지 않는다 */
export const tempName = (name: string, tag: string) => `${name}.cv-${tag}.tmp`

/** 멈춰야 하는 실패: 원본을 지운 뒤이거나, 복사본·드라이브가 이상하다 (나머지 파일은 하지 않는다) */
export class StopError extends Error {}

/** 옮기기 실패 까닭을 쉬운 말로 (파일 시스템 오류) */
export function moveError(e: unknown): string {
  if (e instanceof Error && (e as { friendly?: boolean }).friendly) return e.message
  const code = (e as NodeJS.ErrnoException)?.code
  if (code === 'ENOSPC') return '옮길 곳 드라이브의 빈 공간이 모자랍니다'
  if (code === 'EIO') return '드라이브를 읽거나 쓰지 못했습니다 (연결이 끊겼는지 확인)'
  return renameError(e)
}

/** 앱이 만든 오류는 그 글 그대로 (fileOps의 쉬운 말 오류 포함), 파일 시스템 오류는 쉬운 말로 */
export const errorText = (e: unknown) => (e instanceof Error && !(e as NodeJS.ErrnoException).code ? e.message : moveError(e))

export const stemOf = (name: string) => name.replace(/\.[^.]+$/, '')
export const movedSubtitleName = (sub: string, from: string, to: string) => {
  const stem = stemOf(from)
  if (from === to) return sub
  if (!sub.toLowerCase().startsWith(stem.toLowerCase() + '.')) throw new Error('자막 이름이 영상과 맞지 않습니다')
  return stemOf(to) + sub.slice(stem.length)
}

/** 진행 기록을 바꾸고 곧바로 디스크에 쓴다 (못 쓰면 짧게 몇 번 다시, pending.ts). 끝내 못 쓰면 앞 기록으로 두고 예외: 다음 단계로 가지 않는다 */
export function setPending(ctx: VideoCtx, p: PendingMove | null): void {
  savePending(ctx, 'pendingMove', p, '진행 기록을 저장하지 못해 옮기지 않았습니다 (data 폴더를 확인하세요)')
}

/** 앱이 만든 임시 복사본을 지운다. 그 자리가 비었는지까지 확인되면 true (드라이브가 빠졌으면 false) */
export function removeTemp(p: string): boolean {
  try {
    if (pathExists(p)) fs.rmSync(p, { force: true, maxRetries: 5, retryDelay: 200 })
    return !pathExists(p) && fs.statSync(path.dirname(p)).isDirectory()
  } catch {
    return false
  }
}

/** 그 파일이 그 크기로 있는지 */
export const intact = (p: string, size: number) => {
  try {
    return fs.statSync(p).size === size
  } catch {
    return false
  }
}

/** 함께 쓰는 자막을 새 자리에 복사한다 (덮어쓰지 않는다). 원래 자리의 자막은 남는다 */
export function copySub(src: string, dest: string): void {
  fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL)
}

/**
 * 옮긴 파일 하나의 목록·기록을 새 자리에 맞춘다 (다시 훑기 전에: "새 영상"으로 알리지 않고 영상 정보·정한 품번을 잃지 않게).
 * 되돌리기면 그 기록에 "되돌림"을 표시하고, 아니면 옮긴 기록에 남긴다 (같은 기록이 이미 있으면 그대로).
 */
export function record(ctx: VideoCtx, entry: MoveEntry, undo: string | null, subs: number): void {
  const { store } = ctx
  const [fromRoot, fromRel] = entry.from
  const [toRoot, toRel] = entry.to
  const oldId = fileId(fromRoot, fromRel)
  const newId = fileId(toRoot, toRel)
  if (entry.organized) {
    const base = store.current.get(toRoot)
    if (!base) throw new StopError('새 자리 드라이브가 연결돼 있지 않습니다')
    const st = fs.lstatSync(path.join(base, toRel), { bigint: true })
    if (!st.isFile() || st.isSymbolicLink() || !st.ino || Number(st.size) !== entry.size) throw new StopError('새 자리의 실제 영상 표시를 확인할 수 없습니다')
    entry.destinationIdentity = { dev: st.dev.toString(), ino: st.ino.toString(), birthtimeNs: st.birthtimeNs.toString(), mtimeNs: st.mtimeNs.toString() }
  }
  store.touch(fromRoot, toRoot)
  // 영상 정보·썸네일은 파일 번호(영상 폴더+경로)로 남아 있다
  ctx.media.rename(oldId, newId)
  const file = (store.index.get()[fromRoot] ?? []).find((f) => f.id === oldId)
  store.index.update((idx) => {
    const next: typeof idx = {}
    for (const [rootId, files] of Object.entries(idx)) next[rootId] = files.filter((f) => f.id !== oldId && f.id !== newId)
    if (file) next[toRoot] = [...(next[toRoot] ?? []), { ...relocatedFile(file, toRoot, toRel), subs }]
    return next
  })
  // 정한 품번·이름 바꾼 기록·옮긴 기록 (carry.movedState). 되돌리기는 돌아온 파일의 표식으로 이름 바꾼 기록의 파일 번호를 고친다
  const base = undo ? store.current.get(toRoot) : undefined
  const arrived = base ? fileMark(path.join(base, toRel)) : undefined
  store.state.update((s) => movedState(s, entry, undo, file, MAX_LOG, arrived))
}
