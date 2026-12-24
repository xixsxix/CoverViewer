// 옮기기 (잘라내기): 소유자가 고른 영상을 등록한 영상 폴더 안의 다른 폴더로 옮긴다. 같은 이름 자막도 함께 간다.
// 소유자의 영상을 잃지 않는 것이 먼저다:
//  - 옮길 곳은 등록한 영상 폴더 안만 된다 (앱이 계속 훑어 기록이 따라간다). 훑지 않는 폴더·받는 중 폴더·DVD 폴더(위 폴더 포함)·
//    연결(junction)·다른 드라이브 연결 지점을 지나는 경로는 안 된다.
//  - 이름 바꾸기는 언제나 덮어쓰지 않는다 (fileOps.renameNoReplace: 하드 링크 → 원래 이름 지우기, 다시 시도할 때마다 대상 확인).
//  - 같은 드라이브: 이름 바꾸기. 다른 드라이브: 새 자리 옆에 임시 이름(.tmp, 훑기가 읽지 않는다)으로 복사 → 디스크에 쓰고 끝까지
//    읽어 비교 → (복사본이 그대로인지 한 번 더) → 원본 지우기 → 최종 이름. 원본을 지우기 전에 무엇이든 실패하거나 취소하면 앱이 만든
//    복사본만 지우고 원본은 그대로 둔다. 원본 지우기는 소유자가 정한 예외다 (탐색기의 잘라내기처럼 공간을 바로 비운다).
//    다른 드라이브 옮기기(원본 지우기)는 화면에서 확인한 계획(MoveRequest.cross)에 있는 것만 한다.
//  - 파일마다 손대기 전에 진행 기록(pendingMove)을 바로 저장한다. 앱이 도중에 꺼지면 다음에 켤 때 recoverMove가 기록을 확인한 뒤
//    마저 하거나 되돌린다. 정리할 수 없는 기록은 소유자가 "기록만 버리기"로 지운다 (파일에는 손대지 않는다).
//  - 옮기는 동안 훑기를 멈춘다 (scanner.hold). 앱을 끄면 지금 복사는 그만두고(원본 그대로) 끝난 뒤에 꺼진다.
// 정한 품번·영상 정보·썸네일·처음 본 때는 새 자리로 따라간다. 옮긴 기록은 묶음마다 같은 길로 되돌린다.
// 역할별 파일: move/common 공용(파일 작업·진행 기록·임시 이름·오류 글·기록 맞추기) · move/target 옮길 곳 · move/plan 계획 · move/journal 끊긴 옮기기.
// 이 파일은 실행(run·moveOne·copyThenDelete)과 입구다. 바깥(service·ipc·시험)은 지금처럼 이 파일에서 가져온다.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { MAX_MOVE, type MoveEntry, type MoveProgress, type MoveRequest, type MoveResult, type PendingMove } from '@shared/videoTypes'
import type { VideoCtx } from './context'
import { dedupeBusy } from './dedupe'
import { assertNotOpen, CancelledError, companions, renameNoReplace, renameSafe, retry, sameFile } from './fileOps'
import { fileMark } from './rename'
import { fileId, relDir } from './scan'
import { isInside, saveChecker } from './qbit'
import { trashBusy } from './trash'
import { copySub, DISCARD_HINT, errorText, intact, moveError, record, removeTemp, RESERVE, setPending, StopError, tempName, type MoveEnv } from './move/common'
import { discardJournal, recoverMove } from './move/journal'
import { blankItem, newPass, planFile, type Item } from './move/plan'
import { resolveTarget, type Target } from './move/target'
import { checkSubFile, saveSubStep, subIdentity, subtitlesSettled } from './move/subtitles'

export { moveError, realMoveFs, RESERVE, type MoveEnv, type MoveFs } from './move/common'
export { cleanLeftovers, moveJournal, pendingRoots, recoverMove, reviveStranded, removedMoveRootNotice, STRANDED_NEEDS_CONFIRM, type Recovered } from './move/journal'
export { movePlan } from './move/plan'
export { cleanDir, moveDirs } from './move/target'

/** 원본 지우기는 조금 더 기다려 본다 (장면 썸네일·백신이 잠깐 읽는 중일 수 있다) */
const REMOVE_TRIES = 8
/** 진행 알림 간격 */
const PROGRESS_MS = 150
/** 화면이 보내는 폴더 경로의 최대 길이 (넘으면 자르지 않고 거절한다) */
const MAX_DIR = 1000

/** 화면이 보낸 옮기기 요청을 다시 확인한다: 파일 수는 MAX_MOVE까지, 너무 긴 경로는 자르지 않고 거절한다 */
export function moveRequestFrom(raw: unknown): MoveRequest {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
  const ids = list(r.ids)
  const cross = list(r.cross)
  if (ids.length > MAX_MOVE || cross.length > MAX_MOVE) throw new Error(`한 번에 ${MAX_MOVE.toLocaleString()}개까지 옮길 수 있습니다`)
  return { ids, root: textArg(r.root, 100, '영상 폴더 번호'), dir: textArg(r.dir, MAX_DIR, '폴더 경로'), cross, torrentOk: r.torrentOk === true }
}

/** 화면이 보낸 글자 값 (너무 길면 거절) */
export function textArg(v: unknown, max: number, what: string): string {
  const s = String(v ?? '')
  if (s.length > max) throw new Error(`${what}가 너무 깁니다`)
  return s
}

// ---------- 실행 ----------

let busy = false
let controller: AbortController | null = null

/** 옮기는 중인지 (앱을 끌 때 기다린다. 그동안 이름 바꾸기·중복 정리·폴더 빼기를 막는다) */
export function moveBusy(): boolean {
  return busy
}

/** 취소: 복사하던 파일은 앱이 만든 복사본만 지우고 원본은 그대로 둔다. 원본을 지우기 시작한 파일은 끝까지 한다 */
export function cancelMove(): void {
  controller?.abort()
}

/**
 * 고른 파일들을 한 폴더로 옮긴다 (계획을 다시 만들어 확인한 뒤).
 * 다른 드라이브(원본을 지우는) 옮기기는 화면에서 확인한 req.cross에 있는 파일만 한다. qBittorrent 저장 폴더의 파일은 torrentOk일 때만.
 */
export function moveFiles(ctx: VideoCtx, req: MoveRequest, env: MoveEnv): Promise<MoveResult> {
  return run(ctx, env, false, () => {
    const target = resolveTarget(ctx, req.root, req.dir, env.qbit().temp)
    const pass = newPass()
    const confirmed = new Set(req.cross ?? [])
    const items = [...new Set(req.ids)].slice(0, MAX_MOVE).map((id) => planFile(ctx, id, target, env, pass, null))
    for (const i of items) {
      if (i.skip) continue
      if (i.cross && !confirmed.has(i.id)) i.skip = '다른 드라이브라 복사한 뒤 원본을 지우는데, 화면에서 확인한 계획에 없었습니다 (원본 그대로). 계획을 다시 보고 옮기세요'
      else if (i.torrent && !req.torrentOk) i.skip = 'qBittorrent 저장 폴더의 파일입니다 (옮기면 공유가 끊깁니다)'
    }
    return items
  })
}

/** 한 번에 옮긴 묶음을 원래 폴더로 되돌린다 (같은 길: 같은 드라이브는 이름 바꾸기, 다른 드라이브는 복사·비교·원본 지우기) */
export function moveOrganized(ctx: VideoCtx, env: MoveEnv, prepare: () => Item[]): Promise<MoveResult> {
  return run(ctx, env, false, prepare)
}
export function undoMove(ctx: VideoCtx, batch: string, env: MoveEnv): Promise<MoveResult> {
  return run(ctx, env, true, () => {
    const entries = ctx.store.state.get().moves.filter((e) => e.batch === batch && !e.undone)
    if (!entries.length) throw new Error('되돌릴 기록이 없습니다')
    const pass = newPass()
    return entries.map((e) => {
      let target: Target
      try {
        target = resolveTarget(ctx, e.from[0], relDir(e.from[1]), env.qbit().temp)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        return { ...blankItem(e.id, path.basename(e.to[1]), null, e), size: e.size, skip: reason }
      }
      const item = planFile(ctx, fileId(e.to[0], e.to[1]), target, env, pass, e)
      if (e.organized && !item.skip) {
        try {
          const identity = subIdentity(item.src)
          if (e.destinationIdentity) checkSubFile(ctx, e.to[0], e.to[1], e.destinationIdentity, e.size)
          item.strictIdentity = identity
          item.strictSubs = item.subs.map((s) => ({ src: s.src, size: fs.statSync(s.src).size, identity: subIdentity(s.src) }))
        } catch (err) {
          item.skip = errorText(err)
        }
      }
      return item
    })
  })
}

/** 그 영상 폴더가 아직 같은 드라이브에 연결돼 있는지 (옮기는 도중 다른 외장하드로 바뀌면 드라이브 문자가 같아도 일련번호가 다르다) */
function checkDrive(ctx: VideoCtx, env: MoveEnv, rootId: string): void {
  const r = ctx.store.root(rootId)
  const base = ctx.store.current.get(rootId)
  if (!base || !fs.existsSync(base)) throw new StopError(`${r.label}이(가) 연결돼 있지 않습니다`)
  if (r.volume !== null && env.fs.volume(base) !== r.volume) throw new Error(`${r.label}의 드라이브가 바뀌었습니다 (일련번호가 다름). 그 드라이브를 다시 연결한 뒤 옮기세요`)
}

/** 옮기기·되돌리기의 공통 순서: 훑기 멈춤 → 남은 진행 기록 정리 → 계획 다시 확인 → 빈 공간 → 파일마다 옮기기 → 목록 다시 훑기 */
async function run(ctx: VideoCtx, env: MoveEnv, undo: boolean, prepare: () => Item[]): Promise<MoveResult> {
  if (busy) throw new Error('다른 파일을 옮기는 중입니다')
  busy = true
  const ac = new AbortController()
  controller = ac
  const roots = new Set<string>()
  const result: MoveResult = { moved: 0, copied: 0, failed: [], cancelled: 0, warnings: [], batch: null }
  const made: string[] = []
  let release: (() => void) | null = null
  try {
    // 옮기는 동안 훑기를 멈춘다 (읽는 중인 훑기는 끝낸 뒤). 중간 모습이 목록에 들어가지 않게
    release = await ctx.scanner.hold()
    // 지난번 옮기기가 한 파일 도중에 끊겼으면 먼저 마저 하거나 되돌린다 (못 하면 시작하지 않는다)
    const left = recoverMove(ctx, env.fs.remove, env.log)
    // 드라이브가 다시 연결돼 버린 기록의 파일에 "(되찾음 태그)" 이름을 붙였으면 옮기기 결과에도 알린다 (videos.log에는 이미 남겼다)
    result.warnings.push(...(left.revived ?? []))
    if (left.note) {
      env.log?.(left.note)
      result.warnings.push(left.note)
    }
    if (!left.settled) throw new Error(left.note ?? `지난번 옮기기를 아직 정리하지 못했습니다. ${DISCARD_HINT}`)

    const items = prepare()
    for (const i of items) if (i.skip) result.failed.push({ name: i.name, reason: i.skip })
    const todo = items.filter((i) => !i.skip)
    if (!todo.length) return result

    // 다른 드라이브로 복사할 만큼 빈 공간이 있는지 (옮길 곳 드라이브마다, 10GB 여유)
    const need = new Map<string, { base: string; label: string; bytes: number }>()
    for (const i of todo) {
      if (!i.cross || !i.target) continue
      const n = need.get(i.target.base) ?? { base: i.target.base, label: i.target.root.label, bytes: 0 }
      n.bytes += i.bytes
      need.set(i.target.base, n)
    }
    for (const n of need.values()) {
      const free = env.fs.freeSpace(n.base)
      if (free !== null && free < n.bytes + RESERVE) throw new Error(`${n.label}의 빈 공간이 모자랍니다 (필요 ${gb(n.bytes)} + 여유 ${gb(RESERVE)}, 남음 ${gb(free)})`)
    }

    const batch = undo ? null : randomBytes(6).toString('hex')
    const total = todo.reduce((a, i) => a + (i.cross ? i.size * 2 : 0), 0)
    let before = 0
    let last = 0
    let lastKey = ''
    for (let n = 0; n < todo.length; n++) {
      const it = todo[n]
      if (ac.signal.aborted) {
        result.cancelled += todo.length - n
        break
      }
      const report = (phase: MoveProgress['phase'], fileDone: number) => {
        const now = Date.now()
        const k = `${n}:${phase}`
        if (k === lastKey && now - last < PROGRESS_MS) return
        last = now
        lastKey = k
        env.emit?.({ index: n + 1, count: todo.length, name: it.name, phase, done: before + fileDone, total, undo, cancelling: ac.signal.aborted })
      }
      try {
        // 옮기는 도중 드라이브가 빠지거나 다른 드라이브로 바뀌지 않았는지 (파일마다)
        checkDrive(ctx, env, it.file!.root)
        checkDrive(ctx, env, it.target!.root.id)
        // 옮길 곳 폴더 (없으면 만든다. 되돌리기는 원래 폴더가 지워졌을 수 있다). 만든 폴더는 안쪽부터 적어 둔다
        if (it.organized) {
          const latest = resolveTarget(ctx, it.target!.root.id, it.target!.rel, env.qbit().temp)
          if (!sameFile(latest.abs, it.target!.abs) || latest.notes.some((n) => n.includes('품번 없는 폴더')) || saveChecker(env.qbit())(latest.abs))
            throw new Error('정리 대상이 바뀌었습니다')
        }
        const first = fs.mkdirSync(it.target!.abs, { recursive: true })
        for (let d = it.target!.abs; first; d = path.dirname(d)) {
          made.push(d)
          if (sameFile(d, first) || path.dirname(d) === d) break
        }
        const r = await moveOne(ctx, env, it, batch, ac.signal, report)
        result.moved++
        if (r.copied) result.copied++
        result.warnings.push(...r.warnings)
        roots.add(it.file!.root)
        roots.add(it.target!.root.id)
        if (ctx.store.state.get().pendingMove) {
          result.cancelled += todo.length - n - 1
          break
        }
      } catch (e) {
        // 취소를 누른 뒤의 실패(원본을 지우기 전)는 취소로 센다. 원본은 그대로다
        if (e instanceof CancelledError || (ac.signal.aborted && !(e instanceof StopError))) {
          result.cancelled += todo.length - n
          break
        }
        result.failed.push({ name: it.name, reason: errorText(e) })
        // 멈춰야 하는 실패: 나머지는 하지 않는다 (원본을 지운 뒤라면 진행 기록을 남겨 두고 다음에 켤 때 마저 한다)
        if (e instanceof StopError) {
          roots.add(it.file!.root)
          roots.add(it.target!.root.id)
          result.cancelled += todo.length - n - 1
          break
        }
      }
      if (it.cross) before += it.size * 2
    }
    if (batch && result.moved) result.batch = batch
    env.log?.(
      `${undo ? '옮기기 되돌림' : '옮김'}: ${result.moved}개 (다른 드라이브 ${result.copied}개)${result.failed.length ? `, 못 함 ${result.failed.length}개` : ''}${result.cancelled ? `, 취소 ${result.cancelled}개` : ''}`,
    )
    return result
  } finally {
    // 만들었는데 하나도 옮기지 못한 빈 폴더는 지운다 (안쪽부터, 비어 있을 때만)
    for (const d of made) {
      try {
        if (!fs.readdirSync(d).length) fs.rmdirSync(d)
      } catch {
        // 남겨 둔다
      }
    }
    release?.()
    busy = false
    controller = null
    if (roots.size) {
      ctx.store.touch(...roots)
      ctx.changed()
      ctx.media.updateTargets()
      void ctx.scanner.scan([...roots])
    }
  }
}

const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)}GB`

/** 임시 복사본을 모두 지우고 진행 기록을 비운다. 못 지운 것이 있으면 기록을 남긴 채 멈춘다 (다음에 앱을 켤 때 다시 지운다) */
function discard(ctx: VideoCtx, temps: string[], why: unknown): never {
  const left = temps.filter((t) => !removeTemp(t))
  if (left.length) throw new StopError(`${errorText(why)}. 임시 복사본 ${left.join(', ')}을(를) 지우지 못했습니다 (원본은 그대로, 다음에 앱을 켤 때 다시 지웁니다)`)
  setPending(ctx, null)
  throw why
}

const sharedNote = (name: string, subs: string[]) => `${name}: 자막 ${subs.join(', ')}은(는) 같은 이름의 다른 영상도 쓰고 있어 복사했습니다 (원래 자리에도 남아 있습니다)`

/** 파일 하나를 옮긴다. 실패하면 원본을 그대로 두고 예외 (앱이 만든 임시 복사본은 지운다) */
async function moveOne(
  ctx: VideoCtx,
  env: MoveEnv,
  it: Item,
  batch: string | null,
  signal: AbortSignal,
  report: (phase: MoveProgress['phase'], done: number) => void,
): Promise<{ copied: boolean; warnings: string[] }> {
  const file = it.file!
  const target = it.target!
  if (ctx.store.state.get().pendingMove) throw new StopError(`지난번 옮기기의 진행 기록이 남아 있습니다. ${DISCARD_HINT}`)
  // 계획한 뒤에 바뀌지 않았는지 한 번 더 (덮어쓰지 않는다)
  if (fs.existsSync(it.dest) || it.subs.some((s) => fs.existsSync(s.dest))) throw new Error('옮길 곳에 같은 이름의 파일이 생겼습니다 (덮어쓰지 않습니다)')
  const st = fs.statSync(it.src)
  if (st.size !== file.size) throw new Error('파일이 바뀌었습니다 (다시 훑은 뒤 하세요)')
  if (it.strictIdentity) {
    if (saveChecker(env.qbit())(it.src) || isInside(it.src, env.qbit().temp)) throw new Error('토렌트 보호 폴더로 바뀌었습니다')
    checkSubFile(ctx, file.root, file.rel, it.strictIdentity, file.size)
    assertNotOpen(it.src)
    for (const s of it.strictSubs ?? []) checkSubFile(ctx, file.root, path.relative(ctx.store.current.get(file.root)!, s.src), s.identity, s.size)
    resolveTarget(ctx, target.root.id, target.rel, env.qbit().temp)
  }
  const destName = path.basename(it.dest)
  const toRel = target.rel ? path.join(target.rel, destName) : destName
  const { ino, dev } = fileMark(it.src)
  const entry: MoveEntry = {
    id: randomBytes(6).toString('hex'),
    batch: batch ?? it.undo?.batch ?? '',
    at: Date.now(),
    code: file.kind === 'none' ? null : file.code,
    from: [file.root, file.rel],
    to: [target.root.id, toRel],
    subs: it.subs.map((s) => path.basename(s.src)),
    copied: it.cross,
    ...(destName !== file.name ? { renamed: true } : {}),
    ...(it.organized ? { organized: true } : {}),
    ...(it.strictIdentity ? { sourceIdentity: it.strictIdentity } : {}),
    size: st.size,
    mtime: Math.round(st.mtimeMs),
    ...(ino ? { ino } : {}),
    ...(dev !== undefined ? { dev } : {}),
    undone: false,
  }
  const pendingBase = { entry, undo: it.undo?.id ?? null, at: Date.now() }
  const warnings: string[] = []
  let renameUnsettled = false
  const shared = it.subs.filter((s) => s.shared).map((s) => path.basename(s.src))
  if (shared.length) warnings.push(sharedNote(file.name, shared))

  if (!it.cross) {
    // ---- 같은 드라이브: 덮어쓰지 않는 이름 바꾸기 (한 번에 되거나 안 된다) ----
    setPending(ctx, {
      ...pendingBase,
      step: 'rename',
      temp: null,
      subs: it.subs.map((s) => [path.basename(s.src), null, s.shared]),
      ...(it.strictSubs ? { renameIdentities: Object.fromEntries(it.strictSubs.map((s) => [path.basename(s.src), { size: s.size, identity: s.identity }])) } : {}),
    })
    report('rename', 0)
    try {
      await renameSafe(it.src, it.dest, env.fs.rename)
    } catch (e) {
      setPending(ctx, null)
      // 같은 드라이브로 계획했는데 다른 드라이브였다 (EXDEV): 원본을 지우는 옮기기는 화면에서 확인한 것만 하므로 건너뛴다
      if ((e as NodeJS.ErrnoException).code === 'EXDEV')
        throw new Error('같은 드라이브로 계획했는데 다른 드라이브입니다. 원본을 지우는 옮기기는 계획에서 확인한 것만 하므로 건너뛰었습니다 (원본 그대로)')
      throw e
    }
    const moved: string[] = []
    for (const s of it.subs) {
      try {
        const before = it.strictSubs?.find((x) => x.src === s.src)
        if (before) checkSubFile(ctx, file.root, path.relative(ctx.store.current.get(file.root)!, s.src), before.identity, before.size)
        if (s.shared) copySub(s.src, s.dest)
        else await renameSafe(s.src, s.dest, env.fs.rename)
        moved.push(path.basename(s.src))
      } catch (e) {
        if (it.strictSubs) renameUnsettled = true
        warnings.push(`자막 ${path.basename(s.src)}을(를) 옮기지 못해 원래 자리에 두었습니다: ${errorText(e)}`)
      }
    }
    entry.subs = moved
  } else entry.subs = await copyThenDelete(ctx, env, it, pendingBase, signal, report, warnings)

  record(ctx, entry, it.undo?.id ?? null, companions(it.dest).length)
  if (!renameUnsettled && subtitlesSettled(ctx.store.state.get().pendingMove!)) setPending(ctx, null)
  if (it.cross) env.log?.(`옮김 (복사·비교 뒤 원본 지움): ${it.src} → ${it.dest}`)
  return { copied: it.cross, warnings }
}

/**
 * 다른 드라이브: 임시 이름으로 복사·비교 → 복사본이 그대로인지 확인 → 원본 지우기 → 최종 이름. 자막도 같다 (함께 쓰는 자막은 복사만). 옮긴 자막 이름을 돌려준다.
 * 원본을 지우기 전의 실패·취소는 복사본만 지우고 예외. 원본을 지운 뒤 최종 이름을 못 붙이면 StopError (진행 기록이 남는다).
 */
async function copyThenDelete(
  ctx: VideoCtx,
  env: MoveEnv,
  it: Item,
  base: Pick<PendingMove, 'entry' | 'undo' | 'at'>,
  signal: AbortSignal,
  report: (phase: MoveProgress['phase'], done: number) => void,
  warnings: string[],
): Promise<string[]> {
  const dir = path.dirname(it.dest)
  const tag = randomBytes(3).toString('hex')
  const temp = path.join(dir, tempName(path.basename(it.dest), tag))
  const subs = it.subs.map((s) => ({ ...s, temp: path.join(dir, tempName(path.basename(s.dest), tag)), size: fs.statSync(s.src).size, source: subIdentity(s.src) }))
  const temps = [temp, ...subs.map((s) => s.temp)]
  const pending: PendingMove = {
    ...base,
    entry: { ...base.entry },
    step: 'copy',
    temp: path.basename(temp),
    subs: subs.map((s) => [path.basename(s.src), path.basename(s.temp), s.shared]),
  }

  // ---- 1. 임시 이름으로 복사하고 끝까지 비교 (원본은 그대로) ----
  setPending(ctx, pending)
  try {
    const free = env.fs.freeSpace(dir)
    if (free !== null && free < it.bytes + RESERVE) throw new Error(`옮길 곳 드라이브의 빈 공간이 모자랍니다 (여유 ${gb(RESERVE)}를 남기면 ${gb(Math.max(0, free - RESERVE))}뿐)`)
    report('copy', 0)
    await env.fs.copy(it.src, temp, { signal, onBytes: (phase, n) => report(phase, phase === 'copy' ? n : it.size + n) })
    for (const s of subs) {
      await env.fs.copy(s.src, s.temp, { signal })
      checkSubFile(ctx, it.file!.root, path.relative(ctx.store.current.get(it.file!.root)!, s.src), s.source, s.size)
    }
    if (signal.aborted) throw new CancelledError()
    // 복사하는 동안 원본이 바뀌었거나(받는 중·다른 프로그램이 씀) 옮길 곳에 그 이름이 생겼으면 그만둔다
    const now = fs.statSync(it.src)
    if (now.size !== base.entry.size || Math.round(now.mtimeMs) !== base.entry.mtime) throw new Error('복사하는 동안 원본이 바뀌었습니다 (원본은 그대로 두었습니다)')
    if (fs.existsSync(it.dest) || subs.some((s) => fs.existsSync(s.dest))) throw new Error('옮길 곳에 같은 이름의 파일이 생겼습니다 (덮어쓰지 않습니다)')
  } catch (e) {
    discard(ctx, temps, e)
  }

  // ---- 2. 원본 지우기: 진행 기록을 먼저 남기고, 비교가 끝난 복사본이 그대로 있을 때만 (백신 격리·다른 프로그램이 지웠을 수 있다) ----
  if (!intact(temp, base.entry.size) || subs.some((s) => !intact(s.temp, s.size)))
    discard(ctx, temps, new StopError('비교가 끝난 복사본이 없어졌거나 크기가 바뀌어 원본을 지우지 않았습니다 (원본은 그대로)'))
  try {
    setPending(ctx, {
      ...pending,
      step: 'delete',
      videoStep: 'delete',
      videoIdentity: subIdentity(temp),
      subStates: Object.fromEntries(subs.map((s) => [path.basename(s.src), { step: s.shared ? 'finish' : 'delete', size: s.size, source: s.source, copy: subIdentity(s.temp) }])),
    })
  } catch (e) {
    discard(ctx, temps, e)
  }
  report('finish', it.size * 2)
  if (!intact(temp, base.entry.size) || subs.some((s) => !intact(s.temp, s.size)))
    discard(
      ctx,
      temps,
      new StopError('비교가 끝난 복사본이 원본을 지우기 전에 없어졌거나 크기가 바뀌어 원본을 지우지 않았습니다 (원본은 그대로). 옮길 곳 드라이브와 백신을 확인하세요'),
    )
  try {
    await retry(() => {
      if (it.strictIdentity) {
        try {
          checkSubFile(ctx, it.file!.root, it.file!.rel, it.strictIdentity, it.size)
        } catch (e) {
          throw new StopError('원본이 바뀌어 원본과 복사본 및 진행 기록을 유지했습니다: ' + errorText(e))
        }
        if (saveChecker(env.qbit())(it.src) || isInside(it.src, env.qbit().temp)) throw new Error('토렌트 보호 폴더로 바뀌었습니다')
        assertNotOpen(it.src)
      }
      env.fs.remove(it.src)
    }, REMOVE_TRIES)
  } catch (e) {
    // 재생 중이거나 다른 프로그램이 쓰는 중: 복사본을 지우고 원본은 그대로 둔다.
    // 그새 원본이 없어졌으면(ENOENT) 비교가 끝난 복사본이 남은 하나이므로 지우지 않고 이어서 이름을 붙인다
    if (e instanceof StopError) throw e
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') discard(ctx, temps, new Error(`원본을 지우지 못해 옮기지 않았습니다 (원본은 그대로): ${moveError(e)}`))
  }
  try {
    setPending(ctx, { ...ctx.store.state.get().pendingMove!, videoStep: 'finish' })
  } catch (e) {
    throw new StopError(`원본을 지운 뒤 진행 기록을 저장하지 못했습니다. 복사본과 기록은 남겼습니다: ${errorText(e)}`)
  }

  // ---- 3. 최종 이름 (같은 폴더 안, 덮어쓰지 않는다). 원본은 이미 지웠으니 실패하면 복사본을 그대로 두고 멈춘다 ----
  try {
    await renameSafe(temp, it.dest)
    setPending(ctx, { ...ctx.store.state.get().pendingMove!, videoStep: 'done' })
  } catch (e) {
    throw new StopError(`${it.name}을(를) ${temp} 이름으로 옮겨 두었습니다. 최종 이름을 붙이지 못했습니다 (${errorText(e)}). 다음에 앱을 켤 때 다시 붙입니다`)
  }

  // ---- 4. 자막: 원본을 지우고 새 이름 (함께 쓰는 자막은 원본을 남긴다). 원본을 못 지우면 복사본을 지우고 원래 자리에 둔다 ----
  const moved: string[] = []
  for (const s of subs) {
    const name = path.basename(s.src)
    const toRel = path.relative(targetBase(ctx, it), s.temp)
    const state = () => ctx.store.state.get().pendingMove!.subStates![name]
    if (!s.shared) {
      try {
        checkSubFile(ctx, it.target!.root.id, toRel, state().copy, s.size)
        await retry(() => {
          checkSubFile(ctx, it.file!.root, path.relative(ctx.store.current.get(it.file!.root)!, s.src), s.source, s.size)
          env.fs.remove(s.src)
        }, REMOVE_TRIES)
      } catch (e) {
        // 자막 원본이 그새 없어졌으면 복사본을 그대로 새 이름으로 (지우면 자막을 잃는다)
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
          // 실제 파일이 바뀌었으면 추측하지 않는다. 원본·복사본과 진행 기록을 모두 보존한다
          if (!(e as NodeJS.ErrnoException).code) {
            warnings.push(`자막 ${name}을(를) 그대로 두고 진행 기록을 남겼습니다: ${errorText(e)}`)
            continue
          }
          try {
            checkSubFile(ctx, it.file!.root, path.relative(ctx.store.current.get(it.file!.root)!, s.src), s.source, s.size)
            checkSubFile(ctx, it.target!.root.id, toRel, state().copy, s.size)
            saveSubStep(ctx, name, { step: 'keep', kept: true })
            if (removeTemp(s.temp)) saveSubStep(ctx, name, { step: 'done' })
          } catch (err) {
            warnings.push(`자막 ${name}의 원본과 복사본을 확인할 수 없어 진행 기록을 남겼습니다: ${errorText(err)}`)
            continue
          }
          warnings.push(`자막 ${name}은(는) 원래 자리에 남았습니다: ${moveError(e)}`)
          continue
        }
      }
    }
    try {
      saveSubStep(ctx, name, { step: 'finish' })
      await renameSafe(s.temp, s.dest, (from, to) => {
        checkSubFile(ctx, it.target!.root.id, toRel, state().copy, s.size)
        renameNoReplace(from, to)
      })
      saveSubStep(ctx, name, { step: 'done' })
      moved.push(path.basename(s.src))
    } catch (e) {
      warnings.push(`자막 ${path.basename(s.dest)}이(가) ${s.temp} 이름으로 남았습니다: ${errorText(e)}`)
    }
  }
  return moved
}

const targetBase = (ctx: VideoCtx, it: Item) => ctx.store.current.get(it.target!.root.id)!

/**
 * 기록만 버리기 (move/journal.ts의 discardJournal). 옮기는 중·중복 정리 중·휴지통으로 보내는 중에는 하지 않는다 (임시 파일을 지우거나 이름을 바꾼다).
 * allowStranded: 옮길 곳 드라이브가 빠진 원본 지우기(delete) 기록을 버려도 된다고 화면이 두 번 확인받았다
 */
export function discardMoveJournal(ctx: VideoCtx, log?: (line: string) => void, allowStranded = false): string {
  if (busy) throw new Error('파일을 옮기는 중입니다. 끝난 뒤에 하세요')
  if (dedupeBusy()) throw new Error('중복 정리 중입니다. 끝난 뒤에 하세요')
  if (trashBusy()) throw new Error('휴지통으로 보내는 중입니다. 끝난 뒤에 하세요')
  return discardJournal(ctx, log, allowStranded)
}
