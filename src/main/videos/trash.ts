// 삭제: 작품 탭에서 고른 작품의 파일과 자막. 로컬은 윈도우 휴지통, 사용자가 확인한 NAS/네트워크 드라이브는 직접 삭제한다.
// 소유자의 영상을 잃지 않는 것이 먼저다:
//  - 로컬에서는 shell.trashItem만 쓴다. 휴지통 실패를 직접 삭제로 대체하지 않는다. 네트워크로 확인되고 명시적 승인된 파일만 unlink한다.
//  - 화면이 확인한 파일(req.ids)만 보낸다. 지금 목록에 있고, 드라이브가 연결돼 있고(일련번호도 같고), 크기·수정 시각이 목록과 같은 것만
//    (고를 때와 휴지통에 넣기 바로 전에 파일마다 다시 본다).
//    DVD 폴더·qBittorrent의 받는 중 폴더는 보내지 않는다. torrentOk는 추가 확인을 했거나 main이 설정 끔을 확인한 때만 허용한다.
//  - 다른 프로그램이 연 파일(재생 중인 PotPlayer 등)은 보내지 않고 그대로 둔다 (손대기 전에 혼자 열어 본다: fileOps.assertNotOpen).
//  - 자막은 이 영상의 것만 (fileOps.companions = ownSubtitles). 같은 폴더의 확장자만 다른 다른 영상(ABC.mp4·ABC.mkv)도 쓰는 자막은
//    그 영상들도 이번에 모두 휴지통으로 갔을 때만 보낸다. 영상을 보내지 못하면 그 자막도 보내지 않는다.
//  - 보낸 파일·못 보낸 파일의 원래 경로를 data\logs\videos.log에 한 줄씩 남긴다 (되살릴 때 어디 있었는지 알 수 있게).
//  - 보내는 동안 훑기를 멈춘다 (scanner.hold). 목록을 고치기 전에 store.touch, 영상 정보·썸네일 기록은 지운다(media.forget, 곧 저장).
//    기록 맞추기가 실패해도(썸네일 jpg가 잡혀 있음 등) 경고로 남기고, 훑기 멈춤과 "보내는 중" 표시는 반드시 푼다.
//  - 파일을 건드리는 다른 작업(옮기기·중복 정리·평점·이름 바꾸기·영상 폴더 빼기)과는 service.ts의 FILE_LOCKS로 서로 막는다.
import fs from 'node:fs'
import path from 'node:path'
import { VIDEO_EXT } from '@shared/videoNames'
import { MAX_TRASH, type TrashRequest, type TrashResult, type VideoFile } from '@shared/videoTypes'
import type { VideoCtx } from './context'
import { networkDriveChecker, type NetworkDriveCheck } from './drives'
import { assertNotOpen, companions, differsFromRecord, retry } from './fileOps'
import { isInside, saveChecker, type QbitPaths } from './qbit'
import { renameError } from './rename'

/** 휴지통으로 보내는 함수 (앱은 shell.trashItem, 시험은 가짜) */
export type TrashItem = (file: string) => Promise<void>

export interface TrashEnv {
  isNetwork?: NetworkDriveCheck
  qbit: QbitPaths
  /** 드라이브 일련번호 (move/common의 MoveFs.volume과 같다. 시험에서 바꾼다) */
  volume: (p: string) => number | null
  /** data\logs\videos.log에 한 줄 */
  log: (line: string) => void
}

let busy = false

/** 휴지통으로 보내는 중인지 (앱을 끌 때 기다린다. 그동안 옮기기·중복 정리·평점·이름 바꾸기·영상 폴더 빼기를 막는다) */
export function trashBusy(): boolean {
  return busy
}

/** 파일 번호의 모양 (scan.ts의 fileId: sha1 앞 12자리) */
const FILE_ID = /^[0-9a-f]{12}$/

/**
 * 화면이 보낸 요청을 다시 확인한다: MAX_TRASH개를 넘으면 자르지 않고 거절하고 (확인한 것과 다른 일을 하지 않게),
 * 파일 번호 모양(12자리 16진수)이 아닌 것은 버린다 (목록의 어떤 파일도 아니다)
 */
export function trashRequestFrom(raw: unknown): TrashRequest {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const list = Array.isArray(r.ids) ? r.ids : []
  if (list.length > MAX_TRASH) throw new Error(`한 번에 ${MAX_TRASH.toLocaleString()}개까지 휴지통으로 보낼 수 있습니다`)
  return { ids: list.map(String).filter((id) => FILE_ID.test(id)), torrentOk: r.torrentOk === true, ...(r.networkDeleteOk === true ? { networkDeleteOk: true } : {}) }
}

interface Target {
  file: VideoFile
  abs: string
  rootId: string
}

/** 경로 비교 열쇠 (윈도우처럼 대소문자 무시) */
const key = (p: string) => path.resolve(p).toLowerCase()
const stem = (name: string) => name.replace(/\.[^.]+$/, '').toLowerCase()

/**
 * 그 파일이 목록의 그 파일 그대로인지: 영상 폴더가 연결돼 있고, 드라이브 일련번호가 같고(같은 드라이브 문자에 다른 외장하드가 꽂히면
 * 같은 이름의 다른 파일일 수 있다), 크기·수정 시각이 목록과 같다 (differsFromRecord). 아니면 그 까닭.
 * 고를 때(check)와 휴지통에 넣기 바로 전에 파일마다 다시 본다 (그사이 드라이브가 바뀌거나 파일이 바뀔 수 있다)
 */
function changedReason(ctx: VideoCtx, t: Target, env: TrashEnv): string | null {
  let root: ReturnType<VideoCtx['store']['root']>
  try {
    root = ctx.store.root(t.rootId)
  } catch {
    return '등록한 영상 폴더가 아닙니다 (다시 훑어 보세요)'
  }
  const base = ctx.store.current.get(root.id)
  if (!base) return `${root.label}이(가) 연결돼 있지 않습니다`
  if (root.volume !== null && env.volume(base) !== root.volume) return `${root.label}의 드라이브가 바뀌었습니다 (일련번호가 다름). 다시 훑은 뒤 하세요`
  let st: fs.Stats
  try {
    st = fs.statSync(t.abs)
  } catch {
    return '파일이 없습니다 (다시 훑은 뒤 하세요)'
  }
  if (!st.isFile() || differsFromRecord(st, t.file.size, t.file.mtime)) return '파일이 바뀌었습니다 (다시 훑은 뒤 하세요)'
  return null
}

/** 보낼 수 있는지 본다. 안 되면 그 까닭 (파일에는 손대지 않는다) */
function check(ctx: VideoCtx, id: string, req: TrashRequest, env: TrashEnv): Target | { name: string; reason: string } {
  let found: ReturnType<VideoCtx['store']['find']>
  try {
    found = ctx.store.find(id)
  } catch {
    return { name: id, reason: '목록에 없는 파일입니다 (다시 훑어 보세요)' }
  }
  const { file, root, abs } = found
  const no = (reason: string) => ({ name: file.name, reason })
  if (file.dvd) return no('DVD 폴더는 휴지통으로 보내지 않습니다 (탐색기에서 폴더째 지우세요)')
  if (!abs) return no(`${root.label}이(가) 연결돼 있지 않습니다`)
  const t = { file, abs, rootId: root.id }
  const changed = changedReason(ctx, t, env)
  if (changed) return no(changed)
  const { temp } = env.qbit
  if (temp && isInside(abs, temp)) return no('qBittorrent의 받는 중 폴더에 있는 파일입니다')
  if (!req.torrentOk && saveChecker(env.qbit)(abs)) return no('qBittorrent 저장 폴더의 파일입니다 (보내면 공유가 끊깁니다. 화면에서 함께 보내기로 한 때만 보냅니다)')
  return t
}

/** 같은 폴더에서 확장자만 다른 다른 영상 (그 영상도 이 영상의 자막을 쓴다) */
function twinVideos(abs: string): string[] {
  const dir = path.dirname(abs)
  const own = path.basename(abs)
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => n !== own && VIDEO_EXT.test(n) && stem(n) === stem(own))
      .map((n) => path.join(dir, n))
  } catch {
    return []
  }
}

/**
 * 고른 파일을 같은 이름 자막과 함께 윈도우 휴지통으로 보낸다. 못 보낸 파일은 그대로 두고 까닭을 돌려준다.
 * 끝나면 목록에서 빼고 영상 정보·썸네일 기록을 지운 뒤 그 영상 폴더를 다시 훑는다.
 */
export async function trashFiles(ctx: VideoCtx, req: TrashRequest, trashItem: TrashItem, env: TrashEnv): Promise<TrashResult> {
  if (busy) throw new Error('다른 파일을 휴지통으로 보내는 중입니다')
  busy = true
  const result: TrashResult = { trashed: 0, subs: 0, failed: [], warnings: [] }
  const isNetwork = env.isNetwork ?? networkDriveChecker()
  /** 다시 훑을 영상 폴더 */
  const roots = new Set<string>()
  /** 휴지통으로 간 영상 (목록에서 뺀다) */
  const gone: VideoFile[] = []
  let release: (() => void) | null = null
  try {
    // 보내는 동안 훑기를 멈춘다 (읽는 중인 훑기는 끝낸 뒤). 중간 모습이 목록에 들어가지 않게
    release = await ctx.scanner.hold()
    const todo: Target[] = []
    for (const id of [...new Set(req.ids)].slice(0, MAX_TRASH)) {
      const t = check(ctx, id, req, env)
      if ('abs' in t) todo.push(t)
      else result.failed.push(t)
    }

    const sent = new Set<string>()
    /** 확장자만 다른 다른 영상도 쓰는 자막: 그 영상들이 모두 휴지통으로 갔을 때만 보낸다 (자막 경로 → 그 영상들) */
    const shared = new Map<string, { sub: string; twins: string[]; direct: boolean }>()
    const trashSub = async (s: string, direct: boolean) => {
      try {
        if (direct) {
          assertNotOpen(s)
          fs.unlinkSync(s)
          result.deletedSubs = (result.deletedSubs ?? 0) + 1
        } else await trashItem(s)
        result.subs++
        env.log(`${direct ? '네트워크 직접 삭제' : '휴지통으로'} (자막): ${s}`)
      } catch (e) {
        result.warnings.push(`자막 ${path.basename(s)}을(를) ${direct ? '직접 삭제하지 못해' : '휴지통에 넣지 못해'} 그대로 두었습니다: ${renameError(e)}`)
        env.log(`${direct ? '네트워크 삭제 실패' : '휴지통에 넣지 못함'} (자막, 그대로 둠): ${s} — ${renameError(e)}`)
      }
    }

    for (const t of todo) {
      const subs = companions(t.abs)
      const twins = twinVideos(t.abs)
      const direct = req.networkDeleteOk === true && (await isNetwork(t.abs))
      // 재생 중이거나 다른 프로그램이 쓰는 파일은 보내지 않는다 (장면 썸네일을 읽는 중일 수 있어 잠깐 기다려 본다)
      try {
        await retry(() => assertNotOpen(t.abs), 3)
      } catch (e) {
        result.failed.push({ name: t.file.name, reason: renameError(e) })
        continue
      }
      // 넣기 바로 전에 한 번 더: 드라이브 일련번호·크기·수정 시각이 목록 그대로인지 (고른 뒤 기다리는 사이 바뀔 수 있다)
      const changed = changedReason(ctx, t, env)
      if (changed) {
        result.failed.push({ name: t.file.name, reason: changed })
        continue
      }
      try {
        if (direct) fs.unlinkSync(t.abs)
        else await trashItem(t.abs)
      } catch (e) {
        // Electron 44의 trashItem은 휴지통에 넣지 못하면 지우지 않고 실패로 돌려준다 (휴지통보다 큰 파일·휴지통이 없는 드라이브)
        const left = fs.existsSync(t.abs)
        result.failed.push({
          name: t.file.name,
          reason: direct
            ? `네트워크 직접 삭제 실패 (${left ? '그대로 둠' : '그 자리에 없음'}): ${renameError(e)}`
            : left
              ? `휴지통에 넣지 못해 그대로 두었습니다 (휴지통보다 큰 파일이거나 휴지통이 없는 드라이브일 수 있습니다): ${renameError(e)}`
              : `휴지통에 넣지 못했다는 답을 받았는데 그 자리에 파일이 없습니다. 윈도우 휴지통을 확인하세요: ${renameError(e)}`,
        })
        env.log(`${direct ? '네트워크 삭제 실패' : '휴지통에 넣지 못함'} (${left ? '그대로 둠' : '그 자리에 없음'}): ${t.abs} — ${renameError(e)}`)
        // 파일이 없어졌으면 다시 훑어 목록을 맞춘다
        if (!left) roots.add(t.rootId)
        continue
      }
      sent.add(key(t.abs))
      gone.push(t.file)
      roots.add(t.rootId)
      result.trashed++
      if (direct) result.deleted = (result.deleted ?? 0) + 1
      env.log(`${direct ? '네트워크 직접 삭제' : '휴지통으로'}: ${t.abs}`)
      for (const s of subs) {
        if (twins.length) shared.set(key(s), { sub: s, twins, direct })
        else await trashSub(s, direct)
      }
    }
    for (const { sub, twins, direct } of shared.values()) {
      if (!fs.existsSync(sub)) continue
      if (twins.every((v) => sent.has(key(v)))) await trashSub(sub, direct)
      else result.warnings.push(`자막 ${path.basename(sub)}은(는) 같은 이름의 다른 영상(확장자만 다름)도 써서 남겼습니다`)
    }
    if (result.trashed || result.failed.length)
      env.log(
        `${result.deleted ? '삭제 처리 (직접 삭제 영상 ' + result.deleted + '개, 자막 ' + (result.deletedSubs ?? 0) + '개)' : '휴지통으로 보냄'}: 영상 ${result.trashed}개, 자막 ${result.subs}개${result.failed.length ? `, 못 보냄 ${result.failed.length}개 (그대로 둠)` : ''}`,
      )
    return result
  } finally {
    // 이미 휴지통으로 간 파일이 있으므로 기록 맞추기가 실패해도 결과는 그대로 돌려주고(경고로 알림), 훑기 멈춤·보내는 중 표시는 반드시 푼다
    // (안 풀면 훑기가 멈춘 채로, 다른 파일 작업이 모두 막히고, 앱 끄기가 끝없이 기다린다)
    const warn = (what: string, e: unknown) => {
      const line = `${what}: ${renameError(e)}`
      result.warnings.push(line)
      env.log(line)
    }
    try {
      settle(ctx, roots, gone, warn, !!result.deleted)
    } finally {
      release?.()
      busy = false
    }
    if (roots.size) {
      try {
        ctx.changed()
        ctx.media.updateTargets()
        void ctx.scanner.scan([...roots]).catch(() => {})
      } catch (e) {
        warn('목록을 화면에 다시 보내지 못했습니다 (다시 훑으면 맞춰집니다)', e)
      }
    }
  }
}

/**
 * 목록·기록 맞추기 (다시 훑기 전에): 휴지통으로 간 파일을 목록에서 빼고 영상 정보·썸네일 기록을 지운다 (같은 번호를 새 파일이 이어받을 수 있다).
 * 하나가 실패해도(썸네일 jpg를 다른 프로그램이 잡고 있음 등) 나머지는 하고 경고로 남긴다. 목록을 고치기 전에 store.touch (그동안 읽은 훑기 결과는 버린다)
 */
function settle(ctx: VideoCtx, roots: Set<string>, gone: VideoFile[], warn: (what: string, e: unknown) => void, direct = false): void {
  if (!roots.size) return
  ctx.store.touch(...roots)
  const goneIds = new Set(gone.map((f) => f.id))
  if (!goneIds.size) return
  try {
    ctx.store.index.update((idx) => {
      const next = { ...idx }
      for (const r of roots) next[r] = (idx[r] ?? []).filter((f) => !goneIds.has(f.id))
      return next
    })
  } catch (e) {
    warn(`${direct ? '삭제한' : '휴지통으로 보낸'} 파일을 목록에서 바로 빼지 못했습니다 (다시 훑으면 맞춰집니다)`, e)
  }
  let failed = 0
  let first: unknown = null
  for (const id of goneIds) {
    try {
      ctx.media.forget(id)
    } catch (e) {
      failed++
      first ??= e
    }
  }
  if (failed)
    warn(
      `${direct ? '삭제한' : '휴지통으로 보낸'} 영상의 영상 정보·썸네일 기록 ${failed}개를 지우지 못했습니다 (${direct ? '영상은 원래 자리에 없습니다' : '영상은 휴지통에 있습니다'})`,
      first,
    )
}
