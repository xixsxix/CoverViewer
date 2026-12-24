// 옮기기 계획: 파일마다 옮길 수 있는지(같은 이름·DVD·받는 중·qBittorrent), 함께 갈 자막, 같은·다른 드라이브, 크기를 본다.
// 화면의 계획(movePlan), 옮기기 직전의 다시 계획과 되돌리기(move.ts)가 같은 planFile을 쓴다. 폴더마다 이름 목록은 한 번만 읽는다 (FolderIndex).
import fs from 'node:fs'
import path from 'node:path'
import { ownSubtitles, VIDEO_EXT } from '@shared/videoNames'
import { MAX_MOVE, type MoveEntry, type MovePlan, type MoveRequest, type VideoFile, type VideoIdentity } from '@shared/videoTypes'
import type { VideoCtx } from '../context'
import { differsFromRecord, sameFile } from '../fileOps'
import { isInside, saveChecker } from '../qbit'
import { RESERVE, stemOf, movedSubtitleName, type MoveEnv } from './common'
import { resolveTarget, type Target } from './target'

/** qBittorrent 저장 폴더에서 이보다 최근에 바뀐 파일은 아직 받는 중일 수 있어 옮기지 않는다 */
const RECENT_MS = 10 * 60_000

/** 함께 옮길 자막 하나 (이름은 그대로) */
interface SubPlan {
  src: string
  dest: string
  /** 같은 폴더의 다른 영상(확장자만 다른 ABC.mkv 등)도 쓰는 자막: 복사만 하고 원래 자리에 남긴다 */
  shared: boolean
}

/** 옮길 파일 하나 (계획과 실행이 함께 쓴다) */
export interface Item {
  id: string
  name: string
  size: number
  file: VideoFile | null
  /** 지금 경로 */
  src: string
  target: Target | null
  /** 새 경로 */
  dest: string
  subs: SubPlan[]
  /** 다른 드라이브로 보인다 (복사해 비교한 뒤 원본을 지운다) */
  cross: boolean
  /** 자막까지 합친 크기 */
  bytes: number
  torrent: boolean
  /** 옮기지 않는 까닭 */
  skip: string | null
  /** 되돌리기면 그 기록 */
  undo: MoveEntry | null
  organized?: boolean
  strictIdentity?: VideoIdentity
  strictSubs?: { src: string; size: number; identity: VideoIdentity }[]
}

/** 아직 아무것도 정하지 않은 계획 하나 (planFile이 채운다. 옮길 곳을 찾지 못한 되돌리기는 까닭만 붙여 건너뛴다) */
export function blankItem(id: string, name: string, target: Target | null, undo: MoveEntry | null): Item {
  return { id, name, size: 0, file: null, src: '', target, dest: '', subs: [], cross: false, bytes: 0, torrent: false, skip: null, undo }
}

/**
 * 한 번의 계획 동안 폴더마다 이름 목록을 한 번만 읽어 둔다. 자막 짝은 그 영상 이름으로 시작하는 이름만 보면 되고
 * (fileOps.companions·ownSubtitles와 같은 결과), 함께 쓰는 자막은 확장자를 뺀 이름이 같은 영상끼리만 생긴다.
 * (예전에는 파일마다 폴더를 다시 읽고 모든 영상을 비교해 영상 1000개 폴더의 계획이 2분 걸렸다)
 */
class FolderIndex {
  private dirs = new Map<string, { sorted: { lower: string; name: string }[]; stems: Map<string, number> }>()

  private load(dir: string) {
    const key = dir.toLowerCase()
    let d = this.dirs.get(key)
    if (d) return d
    let names: string[] = []
    try {
      names = fs.readdirSync(dir)
    } catch {
      // 못 읽는 폴더는 자막이 없는 것으로 본다
    }
    const sorted = names.map((name) => ({ lower: name.toLowerCase(), name })).sort((a, b) => (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0))
    const stems = new Map<string, number>()
    for (const n of names) {
      if (!VIDEO_EXT.test(n)) continue
      const s = stemOf(n).toLowerCase()
      stems.set(s, (stems.get(s) ?? 0) + 1)
    }
    d = { sorted, stems }
    this.dirs.set(key, d)
    return d
  }

  /** 이 영상의 같은 이름 자막 (전체 경로). 자막과 "이름이 더 긴 영상"은 모두 이 영상 이름으로 시작하므로 그 이름들만 넘긴다 */
  subtitles(abs: string): string[] {
    const dir = path.dirname(abs)
    const name = path.basename(abs)
    const { sorted } = this.load(dir)
    const prefix = stemOf(name).toLowerCase()
    let lo = 0
    let hi = sorted.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (sorted[mid].lower < prefix) lo = mid + 1
      else hi = mid
    }
    const near: string[] = []
    for (let i = lo; i < sorted.length && sorted[i].lower.startsWith(prefix); i++) near.push(sorted[i].name)
    return ownSubtitles(name, near).map((n) => path.join(dir, n))
  }

  /** 확장자만 다른 다른 영상(ABC.mp4·ABC.mkv)이 같은 폴더에 있는지: 있으면 이 영상의 자막을 그 영상도 쓴다 */
  hasTwin(abs: string): boolean {
    return (this.load(path.dirname(abs)).stems.get(stemOf(path.basename(abs)).toLowerCase()) ?? 0) > 1
  }
}

/** 한 번의 계획 (화면의 계획, 옮기기 직전의 다시 계획, 되돌리기) */
interface PlanPass {
  /** 이 묶음에서 쓰기로 한 새 경로 → 그 원본 (같은 이름 둘을 한 폴더로 옮기지 않게. 함께 쓰는 자막은 한 번만 복사한다) */
  seen: Map<string, string>
  folders: FolderIndex
}

export const newPass = (): PlanPass => ({ seen: new Map(), folders: new FolderIndex() })

/** 파일 하나를 target으로 옮길 수 있는지 본다 */
export function planFile(ctx: VideoCtx, id: string, target: Target, env: MoveEnv, pass: PlanPass, undo: MoveEntry | null, newName?: string): Item {
  const { seen } = pass
  const item = blankItem(id, undo ? path.basename(undo.to[1]) : id, target, undo)
  const skip = (reason: string): Item => ({ ...item, skip: reason })
  let found: ReturnType<VideoCtx['store']['find']>
  try {
    found = ctx.store.find(id)
  } catch {
    return skip(undo ? '옮긴 뒤 이름을 바꿨거나 다시 옮겨서 그 자리에 없습니다' : '목록에 없는 파일입니다 (다시 훑어 보세요)')
  }
  const { file, root, abs } = found
  item.file = file
  item.name = file.name
  item.size = file.size
  if (file.dvd) return skip('DVD 폴더는 옮기지 않습니다 (탐색기에서 폴더째 옮기세요)')
  if (!abs) return skip(`${root.label}이(가) 연결돼 있지 않습니다`)
  item.src = abs
  const destName = newName ?? (undo?.renamed ? path.basename(undo.from[1]) : file.name)
  if (sameFile(abs, path.join(target.abs, destName))) return skip('이미 이 폴더에 있습니다')
  let st: fs.Stats
  try {
    st = fs.statSync(abs)
  } catch {
    return skip('파일이 없습니다 (다시 훑은 뒤 하세요)')
  }
  if (st.size !== file.size) return skip('파일이 바뀌었습니다 (다시 훑은 뒤 하세요)')
  // 되돌리기: 그 자리의 파일이 옮긴 그 파일인지 크기와 수정 시각으로 본다
  if (undo && differsFromRecord(st, undo.size, undo.mtime)) return skip('그 자리의 파일이 옮긴 파일이 아닙니다 (크기나 수정 시각이 다름)')
  const qbit = env.qbit()
  const { temp } = qbit
  if (temp && isInside(abs, temp)) return skip('qBittorrent의 받는 중 폴더에 있는 파일입니다')
  item.torrent = saveChecker(qbit)(abs)
  if (item.torrent && Date.now() - st.mtimeMs < RECENT_MS) return skip('방금 바뀐 qBittorrent 파일이라 아직 받는 중일 수 있습니다 (10분 뒤에 다시)')

  // 새 자리와 자막 자리: 이미 있으면 덮어쓰지 않고 건너뛴다 (자막만 떼어 놓지도 않는다)
  const dest = path.join(target.abs, destName)
  const key = (p: string) => path.resolve(p).toLowerCase()
  if (seen.has(key(dest))) return skip('같은 이름의 파일을 함께 옮깁니다 (하나만 고르세요)')
  if (fs.existsSync(dest)) return skip('옮길 곳에 같은 이름의 파일이 있습니다 (덮어쓰지 않습니다)')
  const shared = pass.folders.hasTwin(abs)
  const subs: SubPlan[] = []
  for (const s of pass.folders.subtitles(abs)) {
    const d = path.join(target.abs, movedSubtitleName(path.basename(s), file.name, destName))
    if (destName !== file.name && (shared || path.basename(d).length > 235)) return skip('공유 자막 또는 너무 긴 자막 이름은 자동으로 바꾸지 않습니다')
    // 이 묶음의 다른 영상이 같은 자막을 이미 복사한다 (함께 쓰는 자막)
    if (seen.get(key(d)) === key(s)) continue
    if (seen.has(key(d)) || fs.existsSync(d)) return skip(`옮길 곳에 같은 이름의 자막(${path.basename(d)})이 있습니다 (덮어쓰지 않습니다)`)
    subs.push({ src: s, dest: d, shared })
  }
  seen.set(key(dest), key(abs))
  for (const s of subs) seen.set(key(s.dest), key(s.src))

  let bytes = st.size
  for (const s of subs) {
    try {
      bytes += fs.statSync(s.src).size
    } catch {
      // 그새 없어진 자막은 옮길 때 건너뛴다
    }
  }
  // 옮길 곳 폴더가 아직 없으면 영상 폴더로 드라이브를 본다
  const cross = !env.fs.sameDrive(abs, target.create ? target.base : target.abs)
  return { ...item, dest, subs, cross, bytes }
}

/** 화면에 보일 계획 */
export function movePlan(ctx: VideoCtx, req: MoveRequest, env: MoveEnv): MovePlan {
  const target = resolveTarget(ctx, req.root, req.dir, env.qbit().temp)
  const pass = newPass()
  const items = [...new Set(req.ids)].slice(0, MAX_MOVE).map((id) => planFile(ctx, id, target, env, pass, null))
  const ok = items.filter((i) => !i.skip)
  const copyBytes = ok.filter((i) => i.cross).reduce((a, i) => a + i.bytes, 0)
  const free = env.fs.freeSpace(target.base)
  return {
    target: target.abs,
    create: target.create,
    items: items.map((i) => ({
      id: i.id,
      name: i.name,
      size: i.size,
      subs: i.subs.length,
      sharedSubs: i.subs.filter((s) => s.shared).length,
      cross: i.cross,
      torrent: i.torrent,
      skip: i.skip,
    })),
    count: ok.length,
    bytes: ok.reduce((a, i) => a + i.bytes, 0),
    copyBytes,
    free,
    reserve: RESERVE,
    short: free !== null && copyBytes > 0 && free < copyBytes + RESERVE,
    notes: target.notes,
  }
}
