// 파일을 옮겨도(중복 정리·폴더 정리) 사용자가 정한 품번을 잃지 않게 한다.
// 정한 품번은 "폴더|경로"로 기억하므로, 경로가 사라진 기록을 이름·크기가 같은 새 파일로 옮긴다 (드라이브를 건너 옮긴 것도).
// 앱이 직접 옮긴 것(옮기기·중복 정리)은 다시 훑기 전에 기록을 바로 맞춘다 (movedState·dedupedState: ctx 없이 기록만 받아 새 기록을 돌려준다).
import path from 'node:path'
import { splitExt, stripRating } from '@shared/rating'
import type { DedupeEntry, DedupeRequest, MoveEntry, RenameEntry, VideoFile } from '@shared/videoTypes'
import { assignedPart, fileId, fileKey, relDir } from './scan'
import type { VideoState } from './store'

/** 사용자가 정한 품번 하나. name·size는 파일을 옮겼을 때 다시 찾는 데 쓴다 (예전 기록에는 없을 수 있다). */
export interface AssignedEntry {
  /** null은 "품번 없음"으로 확정 */
  code: string | null
  /** 확인된 분할 번호 (예전 기록에는 없을 수 있다) */
  part?: number | null
  name?: string
  size?: number
}

export interface CarryResult {
  /** 바뀐 것이 없으면 받은 객체 그대로 */
  assigned: Record<string, AssignedEntry>
  /** 옮긴 기록 [예전 열쇠, 새 열쇠] */
  moved: [string, string][]
}

const rootOfKey = (key: string) => key.slice(0, key.indexOf('|'))
const identity = (name: string, size: number) => `${name.toLowerCase()}|${size}`

/** 목록의 파일을 영상 폴더 root 안의 경로 rel로 옮긴 모습 (번호·이름·폴더는 새 경로를 따르고 나머지 기록은 그대로) */
export function relocatedFile(file: VideoFile, root: string, rel: string): VideoFile {
  return { ...file, id: fileId(root, rel), root, rel, name: path.basename(rel), dir: relDir(rel) }
}

/**
 * scanned: 이번에 훑기에 성공한 폴더. 그 폴더의 기록 중 경로가 사라진 것만 옮긴다 (빠진 드라이브의 기록은 그대로 둔다).
 * files: 지금 목록 전체 (모든 폴더). 옮길 곳은 아직 정한 품번이 없는 파일 가운데 이름(대소문자 무시)·크기가 같은 것이다.
 * 옮길 곳이 없으면 기록을 그대로 둔다 (나중에 파일이 돌아오거나 다른 폴더를 훑으면 그때 옮긴다).
 */
export function carryAssigned(assigned: Record<string, AssignedEntry>, scanned: ReadonlySet<string>, files: readonly VideoFile[]): CarryResult {
  const byKey = new Map<string, VideoFile>()
  for (const f of files) byKey.set(fileKey(f.root, f.rel), f)

  let next = assigned
  const edit = () => (next === assigned ? (next = { ...assigned }) : next)

  // 예전 기록에 이름·크기를 채운다 (지금 그 경로에 파일이 있을 때)
  for (const [key, e] of Object.entries(assigned)) {
    const f = byKey.get(key)
    if (!f) continue
    const part = assignedPart(f.name, e.code, e.part)
    if (e.name === undefined || e.size === undefined || (e.part === undefined && part !== null))
      edit()[key] = { ...e, name: f.name, size: f.size, ...(part !== null ? { part } : {}) }
  }

  const gone = Object.entries(next).filter(([key, e]) => scanned.has(rootOfKey(key)) && !byKey.has(key) && e.name !== undefined && e.size !== undefined)
  const moved: [string, string][] = []
  if (!gone.length) return { assigned: next, moved }

  const free = new Map<string, VideoFile[]>()
  for (const [key, f] of byKey) {
    if (key in next) continue
    const id = identity(f.name, f.size)
    free.set(id, [...(free.get(id) ?? []), f])
  }
  for (const [key, e] of gone) {
    const list = free.get(identity(e.name!, e.size!))
    if (!list?.length) continue
    // 같은 폴더(영상 폴더) 안으로 옮긴 것을 먼저 고른다
    const i = Math.max(
      0,
      list.findIndex((f) => f.root === rootOfKey(key)),
    )
    const [target] = list.splice(i, 1)
    const to = fileKey(target.root, target.rel)
    const out = edit()
    delete out[key]
    out[to] = { ...e, name: target.name }
    moved.push([key, to])
  }
  return { assigned: next, moved }
}

/**
 * 바꾼 이름(to)이 지금 목록에 없는 기록은 "옮겨짐"으로 표시한다 (되돌리기 불가). 그 자리로 돌아오면 표시를 뗀다.
 * 이번에 훑은 폴더의 기록만 본다. 바뀐 것이 없으면 받은 배열 그대로.
 */
export function markMovedRenames(renames: RenameEntry[], scanned: ReadonlySet<string>, files: readonly VideoFile[]): RenameEntry[] {
  const keys = new Set(files.map((f) => fileKey(f.root, f.rel)))
  let changed = false
  const out = renames.map((r) => {
    if (r.undone || !scanned.has(r.root)) return r
    const moved = !keys.has(fileKey(r.root, r.to))
    if (moved === !!r.moved) return r
    changed = true
    return { ...r, moved }
  })
  return changed ? out : renames
}

/**
 * 훑은 목록에 "처음 본 때"를 붙인다.
 *  - 전에 본 파일(같은 번호)은 그때 값 (예전 기록에 없으면 0)
 *  - 폴더를 처음 훑으면 모두 0 (원래 있던 파일이라 새것으로 치지 않는다)
 *  - 이름·크기가 같은 파일이 전 목록 어디에든 있으면 옮기거나 복사한 것이라 그 값을 따른다
 *  - 나머지는 now: 새로 들어온 파일 (added로 돌려준다)
 */
export function stampFirstSeen(prev: Record<string, VideoFile[]>, rootId: string, files: VideoFile[], now: number): { files: VideoFile[]; added: VideoFile[] } {
  const before = prev[rootId]
  if (!before) return { files: files.map((f) => ({ ...f, firstSeen: 0 })), added: [] }
  const byId = new Map(before.map((f) => [f.id, f]))
  const known = new Map<string, number>()
  for (const list of Object.values(prev)) for (const f of list) known.set(identity(f.name, f.size), f.firstSeen ?? 0)
  const added: VideoFile[] = []
  const out = files.map((f) => {
    const old = byId.get(f.id)
    if (old) return { ...f, firstSeen: old.firstSeen ?? 0 }
    const moved = known.get(identity(f.name, f.size))
    if (moved !== undefined) return { ...f, firstSeen: moved }
    const next = { ...f, firstSeen: now }
    added.push(next)
    return next
  })
  return { files: out, added }
}

/**
 * 옮긴 파일 하나(entry)에 맞춘 기록 (move.ts의 record, 다시 훑기 전에). file은 옮기기 전 목록의 그 파일.
 * 정한 품번은 옛 열쇠를 지운 뒤 새 열쇠에 쓴다. 되돌리기(undo)면 그 옮긴 기록에 "되돌림"을 표시하고, 아니면 옮긴 기록에 남긴다
 * (같은 기록이 이미 있으면 그대로, 최근 maxLog개).
 * arrived: 옮긴 뒤 새 자리 파일의 표식 (크기·시각·파일 번호·드라이브). 되돌리기로 파일이 돌아온 자리에 이름 바꾼 기록이 있으면, 앱이 끝까지 비교해
 * 옮긴 같은 파일이므로 파일 번호·드라이브를 새것으로 고친다 (다른 드라이브를 오가면 번호가 바뀌어 이름 되돌리기가 막히지 않게).
 * 처음 옮길 때 원본의 번호·드라이브(MoveEntry.ino·dev)가 이름 바꾼 기록과 같고 크기·시각도 같을 때만 (그새 그 이름에 온 다른 파일을 옮겼다 되돌린 것이면 고치지 않는다).
 */
export function movedState(
  s: VideoState,
  entry: MoveEntry,
  undo: string | null,
  file: VideoFile | undefined,
  maxLog: number,
  arrived?: { size?: number; mtime?: number; ino?: string; dev?: string },
): VideoState {
  const [fromRoot, fromRel] = entry.from
  const [toRoot, toRel] = entry.to
  const oldKey = fileKey(fromRoot, fromRel)
  const newKey = fileKey(toRoot, toRel)
  const assigned = { ...s.assigned }
  const had = assigned[oldKey]
  delete assigned[oldKey]
  // 정한 품번은 새 자리로. 위 폴더 이름으로 정한 품번은 옮기면 잃으므로 고정해 둔다
  if (had) assigned[newKey] = { ...had, ...(file?.part != null ? { part: file.part } : {}), name: path.basename(toRel), size: entry.size }
  else if (file?.how === 'folder' && file.code)
    assigned[newKey] = { code: file.code, ...(file.part !== null ? { part: file.part } : {}), name: path.basename(toRel), size: entry.size }
  // 이 파일의 이름 바꾼 기록은 이제 되돌릴 수 없다 (옮겼다). 제자리로 돌아오면 훑기가 표시를 뗀다
  const back = undo ? s.moves.find((e) => e.id === undo) : undefined
  const homeKey = back ? fileKey(back.from[0], back.from[1]) : null
  const same = (r: RenameEntry) =>
    r.size !== undefined &&
    r.mtime !== undefined &&
    arrived?.size === r.size &&
    arrived.mtime !== undefined &&
    Math.abs(arrived.mtime - r.mtime) <= 2000 &&
    back?.dev !== undefined &&
    back.dev === r.dev &&
    (back.ino ?? null) === (r.ino ?? null)
  const renames = s.renames.map((r) => {
    if (r.undone) return r
    const key = fileKey(r.root, r.to)
    if (key === oldKey) return { ...r, moved: true }
    // 되돌리기로 원래 자리(그 옮긴 기록의 출발지)에 돌아온 파일: 번호만 새것으로 (훑기가 옮겨짐 표시를 뗀다)
    if (key === newKey && key === homeKey && same(r) && (arrived!.ino !== r.ino || arrived!.dev !== r.dev)) {
      const next: RenameEntry = { ...r, dev: arrived!.dev }
      if (arrived!.ino) next.ino = arrived!.ino
      else delete next.ino
      return next
    }
    return r
  })
  let moves = s.moves
  const oldMove = s.moves.find((e) => e.id === entry.id)
  if (undo) moves = s.moves.map((e) => (e.id === undo ? { ...e, undone: true } : e))
  else if (!oldMove) moves = [entry, ...s.moves].slice(0, maxLog)
  else if (oldMove.subs.length !== entry.subs.length || oldMove.subs.some((n, i) => n !== entry.subs[i]))
    moves = s.moves.map((e) => (e.id === entry.id ? { ...e, subs: entry.subs } : e))
  return { ...s, assigned, renames, moves, ...(back?.organized ? { organizeUndo: [...new Set([...(s.organizeUndo ?? []), fileId(toRoot, toRel)])] } : {}) }
}

/** 중복 정리 한 번 (dedupe.ts의 bookkeeping이 넘긴다) */
export interface DedupeDone {
  /** 남긴 파일 (정리 전 목록의 모습) */
  keep: VideoFile
  /** 자리 파일 (남긴 파일이 들어간 폴더의 파일. 남긴 파일 자신일 수 있다) */
  place: VideoFile
  /** 휴지통으로 보낸 묶음 파일 */
  gone: VideoFile[]
  /** 남긴 파일의 새 경로 (자리 파일의 영상 폴더 안) */
  newRel: string
  /** 남는 이름을 어느 파일 것으로 했나 */
  name: DedupeRequest['name']
  entry: DedupeEntry
  /** 다른 드라이브에서 원본을 휴지통으로 못 보내 원래 자리에 남았다 */
  originalLeft: boolean
}

/**
 * 중복 정리 한 번에 맞춘 기록 (dedupe.ts의 bookkeeping, 다시 훑기 전에, "새 영상" 알림이 뜨지 않게).
 * 남긴 파일·휴지통으로 간 파일의 정한 품번을 지운 뒤 새 자리에 고정하고 (열쇠가 같으면 남는다), 그 파일들의 이름 바꾼 기록은 "옮겨짐"으로,
 * 정리 기록을 앞에 더한다 (최근 maxLog개). 원본이 남았으면(originalLeft) 원본의 기록은 그대로 둔다.
 */
export function dedupedState(s: VideoState, d: DedupeDone, maxLog: number): VideoState {
  const { keep, place, gone, newRel, entry, originalLeft } = d
  const toRoot = place.root
  const assigned = { ...s.assigned }
  const keepKey = fileKey(keep.root, keep.rel)
  const had = assigned[keepKey]
  if (!originalLeft) delete assigned[keepKey]
  for (const g of gone) delete assigned[fileKey(g.root, g.rel)]
  // 정한 품번은 새 자리로. 위 폴더 이름으로 정한 품번이나 자리 파일의 정한 품번이 새 이름에 걸리면 고정해 둔다 (옮기면 잃는다)
  const pin = had || keep.how === 'folder' || (d.name === 'place' && place.how === 'assigned')
  if (pin) assigned[fileKey(toRoot, newRel)] = { ...had, code: keep.code, ...(keep.part !== null ? { part: keep.part } : {}), name: path.basename(newRel), size: keep.size }
  const stale = new Set([...(originalLeft ? [] : [keepKey]), ...gone.map((g) => fileKey(g.root, g.rel))])
  const renames = s.renames.map((r) => (!r.undone && stale.has(fileKey(r.root, r.to)) ? { ...r, moved: true } : r))
  return { ...s, assigned, renames, dedupes: [entry, ...s.dedupes].slice(0, maxLog) }
}

/**
 * 같은 폴더에서 이름만 바꾼 파일(root 안 fromRel → toRel, 크기 size)의 중복 아님(notDup)·길이 확인(lengthOk) 표시를 새 이름으로 고친다
 * (품번 이름으로 바꾸기와 이름 바꾸기 되돌리기). 고치지 않으면 접어 둔 중복 묶음이 다시 나타나고 "모두 정리"에 들 수 있다.
 * notDup은 dupSignature(평점 뺀 이름|크기, 줄마다 정렬), lengthOk는 화면의 lengthSignature(품번·수록 시간·[파일 번호, 크기, 시각, 길이] 번호 순)와 같은 모양으로 만든다.
 * 바뀐 것이 없으면 받은 배열 그대로.
 */
export function renamedSignatures(s: Pick<VideoState, 'notDup' | 'lengthOk'>, root: string, fromRel: string, toRel: string, size: number): Pick<VideoState, 'notDup' | 'lengthOk'> {
  const line = (rel: string) => {
    const [base, ext] = splitExt(path.basename(rel))
    return `${(stripRating(base) + ext).toLowerCase()}|${size}`
  }
  const oldLine = line(fromRel)
  const newLine = line(toRel)
  let notDup = s.notDup
  if (oldLine !== newLine) {
    let changed = false
    const next = s.notDup.map((sig) => {
      const lines = sig.split('\n')
      const at = lines.indexOf(oldLine)
      if (at < 0) return sig
      changed = true
      lines[at] = newLine
      return lines.sort().join('\n')
    })
    if (changed) notDup = next
  }
  const oldId = fileId(root, fromRel)
  const newId = fileId(root, toRel)
  let lengthOk = s.lengthOk
  if (oldId !== newId) {
    let changed = false
    const next = s.lengthOk.map((sig) => {
      if (!sig.includes(oldId)) return sig
      try {
        const v = JSON.parse(sig) as unknown
        if (!Array.isArray(v) || v.length !== 3 || !Array.isArray(v[2])) return sig
        const files = (v[2] as unknown[][]).map((f) => (Array.isArray(f) && f[0] === oldId ? [newId, ...f.slice(1)] : f))
        files.sort((a, b) => String(a[0]).localeCompare(String(b[0])))
        changed = true
        return JSON.stringify([v[0], v[1], files])
      } catch {
        return sig
      }
    })
    if (changed) lengthOk = next
  }
  return { notDup, lengthOk }
}
