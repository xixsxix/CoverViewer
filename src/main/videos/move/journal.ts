// 끊긴 옮기기: 진행 기록(pendingMove) 확인·되찾기(recoverMove)·기록만 버리기·옮긴 기록 창에 보일 정보.
// 기록 모양(단계·경로·앱 임시 이름)을 확인한 뒤에만 파일에 손댄다. 원본을 지운 뒤의 하나뿐인 복사본은 지우지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import type { MoveEntry, MoveJournalInfo, PendingMove } from '@shared/videoTypes'
import type { VideoCtx } from '../context'
import { lstatIfPresent, pathExists, renameNoReplace, sameInode, subName } from '../fileOps'
import { volumeOf } from '../drives'
import { relDir } from '../scan'
import type { StrandedCopy } from '../store'
import { savePending } from '../pending'
import { copySub, DISCARD_HINT, errorText, realMoveFs, record, removeTemp, setPending, stemOf, movedSubtitleName, TEMP_RE, tempName } from './common'
import { checkSubFile, recoverSubtitles } from './subtitles'

/** 경로 조각 없는 파일 이름 */
const plainName = (n: unknown): n is string => typeof n === 'string' && n.length > 0 && n.length <= 255 && !/[\\/:]/.test(n) && n !== '.' && n !== '..'
/** 영상 폴더 안의 경로 (절대 경로·'..' 없음) */
const safeRel = (r: unknown): r is string => typeof r === 'string' && r.length > 0 && r.length <= 2000 && !path.isAbsolute(r) && !/:/.test(r) && r.split(/[\\/]/).every(plainName)
const rootPair = (v: unknown): v is [string, string] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && v[0].length > 0 && safeRel(v[1])

/** 진행 기록이 앱이 쓴 모양인지 (단계·경로·임시 이름이 옮길 곳 폴더 안의 앱 임시 이름인지). 아니면 그 까닭 */
function journalProblem(p: PendingMove): string | null {
  if (!p || typeof p !== 'object') return '기록 모양'
  if (p.step !== 'rename' && p.step !== 'copy' && p.step !== 'delete') return '단계'
  const e = p.entry as Partial<MoveEntry> | undefined
  if (!e || typeof e !== 'object' || !rootPair(e.from) || !rootPair(e.to)) return '원래 자리·옮길 곳'
  const name = path.basename(e.to[1])
  if (path.basename(e.from[1]) !== name && (e.renamed !== true || path.extname(e.from[1]).toLowerCase() !== path.extname(name).toLowerCase())) return '파일 이름'
  if (!Array.isArray(p.subs)) return '자막'
  if (p.visible !== undefined && (p.step !== 'delete' || !plainName(p.visible) || p.visible === p.temp)) return '되찾을 영상 이름'
  const tag = p.temp ? /\.cv-([0-9a-f]{6})\.tmp$/.exec(p.temp)?.[1] : null
  if (p.step === 'rename') {
    if (p.temp !== null) return '임시 이름'
  } else if (typeof p.temp !== 'string' || !TEMP_RE.test(p.temp) || p.temp !== tempName(name, tag ?? '')) return '임시 이름'
  for (const s of p.subs) {
    if (!Array.isArray(s) || !plainName(s[0]) || (s[2] !== undefined && typeof s[2] !== 'boolean')) return '자막 이름'
    let targetName: string
    try {
      targetName = movedSubtitleName(s[0], path.basename(e.from[1]), name)
    } catch {
      return '자막 이름'
    }
    if (!plainName(targetName) || (p.step === 'rename' ? s[1] !== null : s[1] !== tempName(targetName, tag ?? ''))) return '자막 임시 이름'
  }
  const identity = (v: unknown) =>
    !!v && typeof v === 'object' && ['dev', 'ino', 'birthtimeNs', 'mtimeNs'].every((k) => /^\d{1,40}$/.test(String((v as Record<string, unknown>)[k])))
  if (e.sourceIdentity !== undefined && !identity(e.sourceIdentity)) return '원본 파일 표시'
  if (p.renameIdentities !== undefined) {
    if (p.step !== 'rename' || !p.renameIdentities || typeof p.renameIdentities !== 'object' || Object.keys(p.renameIdentities).length !== p.subs.length) return '자막 파일 표시'
    for (const [n] of p.subs) {
      const i = p.renameIdentities[n]
      if (!i || !identity(i.identity) || !Number.isSafeInteger(i.size) || i.size < 0) return '자막 파일 표시'
    }
  }
  if (p.subStates !== undefined) {
    if (p.step !== 'delete' || !['delete', 'finish', 'done'].includes(p.videoStep ?? '') || !identity(p.videoIdentity)) return '영상 진행 단계'
    if (!p.subStates || typeof p.subStates !== 'object' || Object.keys(p.subStates).length !== p.subs.length) return '자막 진행 단계'
    for (const [name] of p.subs) {
      const s = p.subStates[name]
      if (!s || !['delete', 'finish', 'done', 'keep'].includes(s.step) || !Number.isSafeInteger(s.size) || s.size < 0 || !identity(s.source) || !identity(s.copy))
        return '자막 파일 표시'
    }
  }
  return null
}

const journalRoots = (p: PendingMove | null): string[] => {
  const e = p?.entry as Partial<MoveEntry> | undefined
  return [e?.from?.[0], e?.to?.[0]].filter((x): x is string => typeof x === 'string')
}

/** 진행 기록에 있는 임시 복사본 이름 (영상·자막, 옮길 곳 폴더 안) */
const journalTemps = (p: PendingMove): string[] =>
  [p.temp, ...(Array.isArray(p.subs) ? p.subs.map((s) => (Array.isArray(s) ? s[1] : null)) : [])].filter((t): t is string => typeof t === 'string')

function strandedNames(s: StrandedCopy): string[] {
  const names = [s.name, s.temp, ...(s.visible ? [s.visible] : [])]
  for (const [n, t] of s.subs) {
    names.push(n)
    if (t) names.push(t)
    if (s.visible) names.push(subName(n, stemOf(s.name), stemOf(s.visible)))
  }
  return names
}

/** 등록을 빼면 자동 추적을 끝내므로 그 전에 전체 위치와 원문을 보관한다. 파일은 읽거나 바꾸지 않는다. */
export function removedMoveRootNotice(ctx: VideoCtx, rootId: string): string | null {
  const state = ctx.store.state.get()
  const root = state.roots.find((r) => r.id === rootId)
  if (!root) return null
  const leftovers = state.moveLeftovers.filter(([id]) => id === rootId)
  const stranded = state.moveStranded.filter((s) => s.root === rootId)
  if (!leftovers.length && !stranded.length) return null
  const base = ctx.store.current.get(rootId) ?? root.path
  const locations = new Set(leftovers.map(([, rel]) => path.join(base, rel)))
  for (const s of stranded) for (const name of strandedNames(s)) locations.add(path.join(base, s.dir, name))
  return `영상 폴더 등록을 빼며 자동 복구를 끝냅니다. 남은 파일은 그대로 두고 위치를 보관합니다: ${root.label} (${root.path})\n${[...locations].join('\n')}\n진행 기록 원문: ${JSON.stringify({ root: rootId, path: root.path, leftovers, stranded })}`
}

/** 진행 기록이 가리키는 영상 폴더 (그 폴더는 뺄 수 없다) */
export function pendingRoots(ctx: VideoCtx): string[] {
  return journalRoots(ctx.store.state.get().pendingMove)
}

/** 진행 기록을 정리할 수 없는 까닭 (기록 모양·등록 빠짐·드라이브 빠짐). 정리를 해 볼 수 있으면 null */
function blockedJournal(ctx: VideoCtx, p: PendingMove): string | null {
  const bad = journalProblem(p)
  if (bad) return `진행 기록이 올바르지 않습니다 (${bad}). 파일에는 손대지 않았습니다`
  const registered = new Set(ctx.store.state.get().roots.map((r) => r.id))
  if (!journalRoots(p).every((id) => registered.has(id))) return '그 영상 폴더의 등록이 빠져 정리할 수 없습니다'
  if (!journalRoots(p).every((id) => ctx.store.current.get(id))) return '드라이브가 연결돼 있지 않습니다. 연결하면 다음 옮기기 전에 정리합니다'
  return null
}

/**
 * 진행 기록의 임시 복사본이 있는 옮길 곳 폴더와 그 안의 임시 복사본·자막 경로 (기록이 올바르고 그 영상 폴더가 등록돼 연결돼 있을 때만, 아니면 null).
 * 진행 기록의 임시 이름은 앱 모양이고 옮길 곳 폴더 안이다 (journalProblem에서 확인했다)
 */
function journalPaths(ctx: VideoCtx, p: PendingMove): { destDir: string; temp: string | null; subs: { dest: string; temp: string | null }[] } | null {
  if (journalProblem(p)) return null
  const [toRoot, toRel] = p.entry.to
  const base = ctx.store.current.get(toRoot)
  if (!base) return null
  const destDir = path.join(base, relDir(toRel))
  return {
    destDir,
    temp: p.temp ? path.join(destDir, p.temp) : null,
    subs: p.subs.map(([n, t]) => ({
      dest: path.join(destDir, movedSubtitleName(n, path.basename(p.entry.from[1]), path.basename(toRel))),
      temp: t ? path.join(destDir, t) : null,
    })),
  }
}

const ABSENT_JOURNAL = '기록이 추적하는 모든 영상·자막·임시·되찾을 경로가 없음을 확인했습니다. 파일을 변경하지 않고 진행 기록을 해결했습니다'

/** 등록 드라이브·연결 경로를 확인한다. 하위 폴더가 없어도 파일의 ENOENT를 확인할 수 있다. */
function pathsAbsent(ctx: VideoCtx, files: [string, string][]): boolean {
  const bases = new Map<string, { dir: string; dev: number }>()
  for (const id of new Set(files.map(([id]) => id))) {
    const dir = ctx.store.current.get(id)
    if (!dir) throw new Error('추적 경로의 드라이브가 연결돼 있지 않습니다')
    const st = fs.lstatSync(dir)
    const volume = ctx.store.root(id).volume
    if (!st.isDirectory() || st.isSymbolicLink() || (volume != null && st.dev !== volume)) throw new Error('등록 폴더의 드라이브 또는 연결 경로를 확인할 수 없습니다')
    bases.set(id, { dir, dev: st.dev })
  }
  let absent = true
  for (const [root, rel] of files) {
    if (!safeRel(rel)) throw new Error('기록의 추적 경로가 올바르지 않습니다')
    const base = bases.get(root)!
    let dir = base.dir
    for (const part of rel.split(/[\\/]/).slice(0, -1)) {
      dir = path.join(dir, part)
      const st = lstatIfPresent(dir)
      if (!st) break // 등록 드라이브는 있지만 정리한 하위 폴더는 없을 수 있다
      if (!st.isDirectory() || st.isSymbolicLink() || st.dev !== base.dev) throw new Error('추적 경로의 폴더 또는 드라이브가 바뀌었습니다')
    }
    if (pathExists(path.join(base.dir, rel))) absent = false
  }
  return absent
}

/** 모든 추적 경로가 ENOENT인 때만 true. 실제 파일이 남거나 읽기 오류가 나면 부재로 단정하지 않는다. */
function allTrackedAbsent(ctx: VideoCtx, p: PendingMove): boolean {
  const blocked = blockedJournal(ctx, p)
  if (blocked) throw new Error(blocked)
  const [fromRoot, fromRel] = p.entry.from
  const [toRoot, toRel] = p.entry.to
  const fromDir = relDir(fromRel),
    toDir = relDir(toRel)
  const files: [string, string][] = [
    [fromRoot, fromRel],
    [toRoot, toRel],
  ]
  if (p.temp) files.push([toRoot, path.join(toDir, p.temp)])
  if (p.visible) files.push([toRoot, path.join(toDir, p.visible)])
  // 끝난 자막도 entry.subs에 남는다. 원래 이름과 visible에 맞춘 이름을 함께 확인한다
  if (!Array.isArray(p.entry.subs)) throw new Error('기록의 자막 목록을 확인할 수 없습니다')
  const subs = new Set([...p.entry.subs, ...p.subs.map(([n]) => n)])
  for (const n of subs) {
    if (!plainName(n)) throw new Error('기록의 자막 이름이 올바르지 않습니다')
    const destName = movedSubtitleName(n, path.basename(fromRel), path.basename(toRel))
    files.push([fromRoot, path.join(fromDir, n)], [toRoot, path.join(toDir, destName)])
    if (p.visible) files.push([toRoot, path.join(toDir, subName(destName, stemOf(path.basename(toRel)), stemOf(p.visible)))])
  }
  for (const [, temp] of p.subs) if (temp) files.push([toRoot, path.join(toDir, temp)])
  return pathsAbsent(ctx, files)
}

/** 기다리던 임시 복사본은 부모 폴더까지 없어져도 부재가 확인되면 해결로 본다. */
function cleanJournalTemp(ctx: VideoCtx, root: string, rel: string): boolean {
  try {
    return pathsAbsent(ctx, [[root, rel]]) || removeTemp(path.join(ctx.store.current.get(root)!, rel))
  } catch {
    return false
  }
}

/**
 * 기록만 버리기를 하면 무엇을 하는지, 해도 되는지 (화면과 discardMoveJournal이 함께 쓴다).
 * stranded: 원본을 지우던 중(delete)인데 옮길 곳 드라이브가 빠졌다 (그 영상 폴더는 등록돼 있다). 소유자 결정(2026-10-11)으로 두 번 확인한 뒤에만
 * 기록을 버린다: 하나뿐인 복사본일 수 있는 임시 파일은 그 드라이브에 그대로 두고 moveStranded에 적어, 다시 연결되면 보이는 이름으로 둔다 (지우지 않는다)
 */
function discardPlan(ctx: VideoCtx, p: PendingMove): { can: boolean; onlyOffline: boolean; stranded: boolean; note: string; absent?: boolean } {
  const bad = journalProblem(p)
  const registered = new Set(ctx.store.state.get().roots.map((r) => r.id))
  const roots = journalRoots(p)
  // 드라이브만 빠졌다: 다시 연결하면 앱이 알아서 정리한다
  const onlyOffline = !bad && roots.every((id) => registered.has(id)) && roots.some((id) => !ctx.store.current.get(id))
  const destDir = journalPaths(ctx, p)?.destDir ?? null
  const temps = journalTemps(p)
  const stranded = false
  if (!blockedJournal(ctx, p)) {
    try {
      if (allTrackedAbsent(ctx, p)) return { can: true, onlyOffline, stranded, absent: true, note: ABSENT_JOURNAL }
    } catch (e) {
      return { can: false, onlyOffline, stranded, note: `추적 파일을 확인하지 못해 기록을 유지합니다: ${errorText(e)}` }
    }
  }
  if (p.step === 'delete') {
    if (bad)
      return {
        can: false,
        onlyOffline,
        stranded,
        note: '원본을 지우던 중의 기록인데 기록이 올바르지 않아, 하나뿐인 복사본이 어디 있는지 알 수 없습니다. 그래서 기록을 버리지 않습니다',
      }
    if (!destDir && registered.has(p.entry.to[0])) {
      const keep = `${stemOf(path.basename(p.entry.to[1]))} (되찾음 ${journalTag(p)})${path.extname(p.entry.to[1])}`
      return {
        can: true,
        onlyOffline,
        stranded: true,
        note: `원본을 이미 지웠다면 옮길 곳 드라이브의 임시 파일(${temps.join(', ')})이 하나뿐인 복사본입니다. 드라이브를 연결하면 앱이 이름을 붙여 마저 옮기니, 그 드라이브를 다시 연결할 수 없을 때만 기록을 버리세요. 버려도 그 파일은 지우지 않고 드라이브에 그대로 두며, 나중에 그 드라이브가 다시 연결되면 "${keep}"처럼 보이는 이름으로 바꿔 둡니다 (원본이 남아 있었다면 중복으로 보입니다)`,
      }
    }
    if (!destDir)
      return {
        can: false,
        onlyOffline,
        stranded,
        note: `원본을 이미 지운 뒤라 옮길 곳의 임시 파일(${temps.join(', ')})이 하나뿐인 복사본입니다. 옮길 곳 영상 폴더의 등록이 빠져 그 파일을 찾을 수 없어 기록을 버리지 않습니다 (그 파일을 지우지 마세요)`,
      }
    try {
      const paths = journalPaths(ctx, p)!
      if (p.visible && !pathExists(paths.temp!) && !pathExists(path.join(destDir, p.visible)))
        return {
          can: false,
          onlyOffline,
          stranded,
          note: '되찾을 영상은 보이지 않지만 다른 추적 경로의 부재를 확인하지 못했습니다. 파일·드라이브를 확인한 뒤 다시 시도하세요 (기록 유지)',
        }
      if (!p.visible && !pathExists(paths.temp!) && paths.subs.some((s) => s.temp && pathExists(s.temp)))
        return { can: false, onlyOffline, stranded, note: '영상의 보이는 이름을 알 수 없어 자막과 진행 기록을 남겼습니다. 파일을 안전하게 확인한 뒤 다시 시도하세요' }
      const keep = p.visible ?? visibleName(destDir, path.basename(p.entry.to[1]), journalTag(p))
      return { can: true, onlyOffline, stranded, note: `원본을 이미 지운 뒤라 하나뿐인 복사본(${p.temp})을 "${keep}" 이름으로 보이게 두고 기록을 지웁니다` }
    } catch (e) {
      return { can: false, onlyOffline, stranded, note: `옮길 곳 파일을 확인하지 못해 기록을 버리지 않습니다: ${errorText(e)}` }
    }
  }
  if (p.step === 'copy' && !bad) {
    if (destDir) return { can: true, onlyOffline, stranded, note: `앱이 만든 임시 복사본(${temps.join(', ')})을 지우고 기록을 지웁니다. 원본은 그대로입니다` }
    if (registered.has(p.entry.to[0]))
      return {
        can: true,
        onlyOffline,
        stranded,
        note: `기록을 지웁니다. 임시 복사본(${temps.join(', ')})은 옮길 곳 드라이브가 다시 연결되면 앱이 지웁니다. 원본은 그대로입니다`,
      }
    return {
      can: true,
      onlyOffline,
      stranded,
      note: `기록을 지웁니다. 옮길 곳 영상 폴더의 등록이 빠져 임시 복사본(${temps.join(', ')})은 앱이 지울 수 없습니다 (원본은 그대로라 그 파일은 지워도 됩니다)`,
    }
  }
  return { can: true, onlyOffline, stranded, note: bad ? '기록이 올바르지 않아 파일은 건드리지 않고 기록만 지웁니다' : '파일은 건드리지 않고 기록만 지웁니다' }
}

/** 옮긴 기록 창에 보일 진행 기록 (없으면 null) */
export function moveJournal(ctx: VideoCtx): MoveJournalInfo | null {
  const p = ctx.store.state.get().pendingMove
  if (!p) return null
  const e = p.entry as Partial<MoveEntry> | undefined
  const where = (v: unknown) => (rootPair(v) ? [ctx.store.state.get().roots.find((r) => r.id === v[0])?.label ?? v[0], ...v[1].split(/[\\/]/)].join(' › ') : '?')
  const plan = discardPlan(ctx, p)
  return {
    step: String(p.step),
    from: where(e?.from),
    to: where(rootPair(e?.to) && p.visible ? [e.to[0], path.join(relDir(e.to[1]), p.visible)] : e?.to),
    temps: journalTemps(p),
    settled: false,
    problem: blockedJournal(ctx, p) ?? '아직 정리하지 못했습니다 (다음 옮기기 전에 다시 해 봅니다)',
    onlyOffline: plan.onlyOffline,
    canDiscard: plan.can,
    discardNote: plan.note,
    ...(plan.stranded ? { stranded: true } : {}),
  }
}

/** 두 번 확인하지 않고 stranded 기록을 버리려 할 때 (화면이 두 번째 확인을 받은 뒤에만 allowStranded로 부른다) */
export const STRANDED_NEEDS_CONFIRM = '옮길 곳 드라이브가 빠진 채 원본을 지우던 중의 기록이라 두 번 확인한 뒤에만 버립니다'

/**
 * 기록만 버리기 (정리할 수 없는 기록이 옮기기를 막을 때). 숨은 임시 파일을 남기지 않는다:
 *  delete: 원본을 이미 지웠으니 하나뿐인 복사본을 보이는 이름으로 둔다. 옮길 곳 드라이브가 빠졌으면(그 영상 폴더는 등록돼 있음) 두 번 확인받은 뒤에만
 *          (allowStranded) 버리고, 그 임시 파일은 지우지 않고 moveStranded에 적어 다시 연결되면 보이는 이름으로 둔다 (reviveStranded).
 *          등록도 빠졌으면 찾을 수 없어 버리지 않는다 (예외).
 *  copy:   앱이 만든 임시 복사본을 지운다. 드라이브가 빠져 있으면 다시 연결될 때 지우도록 적어 둔다 (moveLeftovers).
 *  rename: 임시 파일이 없다. 기록만 지운다.
 * 한 일을 돌려주고 videos.log에도 남긴다. 옮기는 중·중복 정리 중인지는 move.ts의 discardMoveJournal이 먼저 본다.
 */
export function discardJournal(ctx: VideoCtx, log?: (line: string) => void, allowStranded = false): string {
  const p = ctx.store.state.get().pendingMove
  if (!p) return '버릴 기록이 없습니다'
  const plan = discardPlan(ctx, p)
  if (!plan.can) throw new Error(plan.note)
  if (plan.stranded && !allowStranded) throw new Error(STRANDED_NEEDS_CONFIRM)
  const info = moveJournal(ctx)!
  if (plan.absent) {
    // 확인 이후 다른 프로그램이 파일을 만들었거나 읽기 오류가 생겼으면 비우지 않는다
    if (!allTrackedAbsent(ctx, p)) throw new Error('확인한 추적 경로에 파일이 생겨 기록을 유지했습니다. 다시 확인하세요')
    setPending(ctx, null)
    const line = `${ABSENT_JOURNAL}: ${info.from} → ${info.to}`
    log?.(line)
    return line
  }
  let did = '파일은 건드리지 않았습니다'
  const paths = journalPaths(ctx, p)
  const destDir = paths?.destDir ?? null
  if (!journalProblem(p) && p.temp) {
    if (p.step === 'delete' && plan.stranded) {
      // 하나뿐인 복사본일 수 있는 임시 파일은 그 드라이브에 그대로 둔다. 다시 연결되면 보이는 이름으로 두도록 적는다 (기록을 지우는 같은 저장에 함께 쓴다)
      const toRoot = ctx.store.state.get().roots.find((r) => r.id === p.entry.to[0])
      const entry: StrandedCopy = {
        root: p.entry.to[0],
        // 영상 폴더 등록을 빼도 알림에 사람이 읽는 자리를 보이게 이름·경로를 함께 적는다
        ...(toRoot ? { label: toRoot.label, rootPath: toRoot.path } : {}),
        dir: relDir(p.entry.to[1]),
        name: path.basename(p.entry.to[1]),
        temp: p.temp,
        subs: p.subs.map(([n, t]): [string, string | null] => [movedSubtitleName(n, path.basename(p.entry.from[1]), path.basename(p.entry.to[1])), t]),
        at: Date.now(),
        ...(p.visible ? { visible: p.visible } : {}),
      }
      // 하나뿐인 복사본을 다시 찾는 기록이므로 개수 때문에 오래된 것을 버리지 않는다
      ctx.store.state.update((s) => ({ ...s, moveStranded: [...s.moveStranded, entry] }))
      did = `하나뿐인 복사본일 수 있는 임시 파일(${info.temps.join(', ')})은 빠진 드라이브에 그대로 두었습니다. 그 드라이브가 다시 연결되면 보이는 이름으로 바꿉니다`
    } else if (p.step === 'delete' && paths) {
      // 기록에 임시 이름(p.temp)이 있으니 그 경로도 있다
      const temp = paths.temp!
      if (p.visible || pathExists(temp)) did = `하나뿐인 복사본을 ${keepVisible(ctx, p)}(으)로 두었습니다`
      else {
        const left = paths.subs.filter((s) => s.temp && pathExists(s.temp))
        if (left.length) throw new Error(`영상의 보이는 이름을 알 수 없어 자막과 진행 기록을 남겼습니다: ${left.map((s) => s.temp).join(', ')}`)
        did = '임시 복사본이 이미 없었습니다'
      }
    } else if (p.step === 'copy') {
      const tempRels = [p.temp, ...p.subs.map(([, t]) => t)].filter((t): t is string => !!t).map((t) => path.join(relDir(p.entry.to[1]), t))
      const left = destDir ? tempRels.filter((rel) => !cleanJournalTemp(ctx, p.entry.to[0], rel)) : tempRels
      if (left.length && ctx.store.state.get().roots.some((r) => r.id === p.entry.to[0])) {
        ctx.store.state.update((s) => ({ ...s, moveLeftovers: [...s.moveLeftovers, ...left.map((rel): [string, string] => [p.entry.to[0], rel])] }))
        did = `임시 복사본 ${left.length}개는 드라이브가 다시 연결되면 지웁니다`
      } else did = left.length ? `임시 복사본(${left.join(', ')})은 지울 수 없었습니다 (원본은 그대로라 지워도 됩니다)` : '앱이 만든 임시 복사본을 지웠습니다'
    }
  }
  setPending(ctx, null)
  const line = `옮기기 진행 기록을 버렸습니다 (${did}): ${info.from} → ${info.to}, 단계 ${info.step}${info.temps.length ? `, 임시 이름 ${info.temps.join(', ')}` : ''}`
  log?.(line)
  return line
}

/**
 * 기록을 버릴 때 드라이브가 빠져 못 지운 임시 복사본을, 그 드라이브가 다시 연결되면 지운다 (앱 임시 이름 모양일 때만). 지운 개수를 돌려준다.
 * 영상 폴더 등록이 빠졌거나 앱 임시 이름 모양이 아니어서 목록에서만 뺀 것은 세지 않는다.
 */
export function cleanLeftovers(ctx: VideoCtx, log?: (line: string) => void): number {
  const list = ctx.store.state.get().moveLeftovers
  if (!list.length) return 0
  let removed = 0
  const keep = list.filter(([rootId, rel]) => {
    // 영상 폴더 등록이 빠졌거나 앱 임시 이름 모양이 아니면 목록에서만 뺀다 (지우지 않는다)
    if (!ctx.store.state.get().roots.some((r) => r.id === rootId) || !safeRel(rel) || !TEMP_RE.test(path.basename(rel))) {
      log?.(`등록 또는 임시 이름을 확인하지 못해 자동 정리를 끝냅니다. 파일은 그대로 두고 기록을 보관합니다: ${JSON.stringify([rootId, rel])}`)
      return false
    }
    const base = ctx.store.current.get(rootId)
    if (!base) return true // 아직 연결 안 됨: 다음에 다시 본다
    const ok = cleanJournalTemp(ctx, rootId, rel)
    if (ok) {
      removed++
      log?.(`버린 옮기기 기록의 임시 복사본을 지웠습니다: ${path.join(base, rel)}`)
    }
    return !ok
  })
  if (keep.length !== list.length) ctx.store.state.update((s) => ({ ...s, moveLeftovers: keep }))
  return removed
}

/**
 * 드라이브가 빠진 채 기록만 버린 옮기기(moveStranded)의 임시 파일을, 그 드라이브가 다시 연결되면 보이는 이름("이름 (되찾음 태그).확장자")으로 바꾼다.
 * 하나뿐인 복사본일 수 있으니 지우지 않는다: 덮어쓰지 않는 이름 바꾸기만 하고, 앱 임시 이름 모양(이름.cv-태그.tmp)일 때만 손댄다.
 * 영상 폴더 등록이 빠졌으면 더는 찾을 수 없어 목록에서 빼고 그 경로를 알린다. 알릴 글(videos.log에도 남김)을 돌려준다.
 */
export function reviveStranded(ctx: VideoCtx, log?: (line: string) => void, volume: (p: string) => number | null = volumeOf): string[] {
  const list = ctx.store.state.get().moveStranded
  if (!list.length) return []
  const notes: string[] = []
  const note = (line: string) => {
    log?.(line)
    notes.push(line)
  }
  const touched = new Set<string>()
  const next: StrandedCopy[] = []
  const saveEntry = (old: StrandedCopy, updated: StrandedCopy) =>
    savePending(
      ctx,
      'moveStranded',
      ctx.store.state.get().moveStranded.map((e) => (e === old ? updated : e)),
      '되찾을 이름과 남은 자막을 저장하지 못했습니다 (파일 작업을 멈췄습니다)',
    )
  for (let s of list) {
    const tag = /\.cv-([0-9a-f]{6})\.tmp$/.exec(s.temp)?.[1]
    const shaped = plainName(s.name) && (s.dir === '' || safeRel(s.dir)) && !!tag && s.temp === tempName(s.name, tag) && (s.visible === undefined || plainName(s.visible))
    // 사람이 읽는 자리: 버릴 때 적어 둔 영상 폴더 이름과 경로 (등록이 빠져도 알 수 있게)
    const where = `${s.label ?? s.root}${s.rootPath ? ` (${s.rootPath})` : ''} › ${s.dir ? `${s.dir}\\` : ''}${s.visible ?? s.temp}`
    const root = ctx.store.state.get().roots.find((r) => r.id === s.root)
    if (!root || !shaped || !tag) {
      note(
        `버린 옮기기 기록의 하나뿐인 복사본일 수 있는 파일을 더는 찾지 않습니다 (${root ? '기록 모양이 이상함' : '영상 폴더 등록이 빠짐'}): ${where}\n보관한 진행 기록: ${JSON.stringify(s)}`,
      )
      continue
    }
    const base = ctx.store.current.get(s.root)
    // 일련번호를 모르면 경로만으로 같은 드라이브라고 보지 않는다. 다른 드라이브·읽기 실패도 손대지 않고 다음에 다시 본다
    const sameDrive = (dir: string) => typeof root.volume === 'number' && Number.isFinite(root.volume) && volume(dir) === root.volume
    if (!base || !sameDrive(base)) {
      next.push(s)
      continue
    }
    const destDir = path.join(base, s.dir)
    // 하위 폴더가 다른 드라이브의 연결 지점일 수도 있으므로 실제 임시 파일이 있는 폴더도 확인한다
    if (!sameDrive(destDir)) {
      try {
        if (!pathExists(destDir)) {
          if (
            pathsAbsent(
              ctx,
              strandedNames(s).map((n) => [s.root, path.join(s.dir, n)]),
            )
          ) {
            note(`버린 옮기기 기록의 하위 폴더와 모든 추적 파일이 이미 없습니다: ${destDir}`)
            continue
          }
        }
      } catch {
        // 오류를 부재로 보지 않는다. 원래 위치를 남겨 다음에 다시 확인한다
      }
      next.push(s)
      continue
    }
    const temp = path.join(destDir, s.temp)
    try {
      let visible = s.visible
      if (!visible) {
        if (!pathExists(temp)) {
          // 영상 이름을 붙인 뒤 기록 저장이 끊겼을 수 있다. 자막이 남았으면 영상 상태를 추측하지 않고 기록을 보존한다
          const hasSubTemp = s.subs.some(([n, t]) => t && plainName(n) && t === tempName(n, tag) && pathExists(path.join(destDir, t)))
          if (hasSubTemp) {
            note(`버린 옮기기 기록의 영상 임시 파일은 없지만 자막 임시 파일이 남아 있어 기록을 그대로 둡니다. 파일을 확인하세요: ${temp}`)
            next.push(s)
            continue
          }
          // 폴더가 있고 같은 드라이브일 때만 "이미 없음"으로 뺀다 (안 보이기만 하면 남겨 둔다: cleanLeftovers의 removeTemp와 같다)
          if (pathExists(destDir) && sameDrive(destDir)) {
            note(`버린 옮기기 기록의 임시 파일이 이미 없습니다 (드라이브가 다시 연결됐습니다): ${temp}`)
          } else next.push(s)
          continue
        }
        visible = visibleName(destDir, s.name, tag)
        const planned = { ...s, visible }
        saveEntry(s, planned)
        s = planned
      }
      let videoChanged = false
      const video = path.join(destDir, visible)
      if (pathExists(temp)) {
        if (pathExists(video)) {
          if (!sameInode(temp, video)) throw new Error(`되찾을 영상 이름에 다른 파일이 있습니다: ${video}`)
          fs.unlinkSync(temp)
        } else renameNoReplace(temp, video)
        videoChanged = true
        touched.add(s.root)
      } else if (!pathExists(video)) {
        if (s.subs.some(([, t]) => t && pathExists(path.join(destDir, t)))) throw new Error(`되찾을 영상이 보이지 않아 자막과 기록을 남겼습니다: ${video}`)
        note(`버린 옮기기 기록의 영상과 자막 임시 파일이 이미 없습니다: ${video}`)
        continue
      }
      // 자막: 같은 보이는 이름을 쓰고, 다른 파일과 겹치면 임시 파일과 기록을 남긴다
      for (const [n, t] of s.subs) {
        const subTemp = t ? path.join(destDir, t) : null
        try {
          if (subTemp && plainName(n) && t === tempName(n, tag) && pathExists(subTemp)) {
            const target = path.join(destDir, subName(path.join(destDir, n), stemOf(s.name), stemOf(visible)))
            if (pathExists(target)) {
              if (!sameInode(subTemp, target)) throw new Error(`되찾을 자막 이름에 다른 파일이 있습니다: ${target}`)
              fs.unlinkSync(subTemp)
            } else renameNoReplace(subTemp, target)
            touched.add(s.root)
          }
        } catch (e) {
          log?.(`버린 옮기기 기록의 자막 임시 파일(${subTemp})에 이름을 붙이지 못했습니다 (다음에 다시 합니다): ${errorText(e)}`)
          continue
        }
        // 실제 부재·완료도 목록 변경이다. 다음 파일에 손대기 전에 줄어든 목록을 저장한다
        const updated = { ...s, subs: s.subs.filter(([name, temp]) => name !== n || temp !== t) }
        saveEntry(s, updated)
        s = updated
      }
      if (videoChanged)
        note(
          `버린 옮기기 기록의 하나뿐인 복사본일 수 있는 파일을 ${path.join(destDir, visible)}(으)로 두었습니다 (드라이브가 다시 연결됐습니다. 원본이 남아 있었다면 중복으로 보입니다)`,
        )
      if (s.subs.length) next.push(s)
    } catch (e) {
      log?.(`버린 옮기기 기록의 임시 파일(${temp})에 이름을 붙이지 못했습니다 (다음에 다시 합니다): ${errorText(e)}`)
      next.push(s)
    }
  }
  const current = ctx.store.state.get().moveStranded
  if (next.length !== current.length || next.some((s, i) => s !== current[i])) {
    try {
      savePending(ctx, 'moveStranded', next, '되찾은 파일의 기록 정리를 저장하지 못했습니다')
    } catch (e) {
      log?.(errorText(e))
    }
  }
  // 이름을 붙인 파일이 목록에 보이게 그 영상 폴더를 다시 훑는다
  if (touched.size) {
    ctx.store.touch(...touched)
    void ctx.scanner.scan([...touched]).catch(() => {})
  }
  return notes
}

export interface Recovered {
  note: string | null
  /** 정리했거나 정리할 것이 없다. false면 기록을 남겨 두었다 (옮기기를 시작하지 않는다) */
  settled: boolean
  /** 드라이브가 다시 연결돼 버린 기록의 파일에 보이는 이름을 붙인 것 (reviveStranded의 알림. 옮기기 결과에도 보인다) */
  revived?: string[]
}

/**
 * 앱을 켤 때와 새로 옮기기 전에: 지난번 옮기기가 한 파일 도중에 끊겼으면, 기록을 확인한 뒤 마저 하거나 되돌린다. 예외를 던지지 않는다.
 *  rename: 이름 바꾸기는 한 번에 되거나 안 된다. 새 자리에 있으면 남은 자막을 옮기고 기록을 남긴다.
 *  copy:   원본은 그대로다. 앱이 만든 임시 복사본만 지운다 (원본이 없으면 아무것도 지우지 않는다).
 *  delete: 비교가 끝난 복사본이 있다. 원본이 아직 있으면 복사본을 지워 되돌리고 (원본 그대로), 원본을 이미 지웠으면 복사본에 최종 이름을 붙여
 *          마저 옮긴다. 그 이름에 다른 파일이 있으면 덮어쓰지도 기록하지도 않고, 복사본을 보이는 이름("… (되찾음 태그)")으로 둔다.
 * 기록이 이상하거나(파일에 손대지 않는다), 영상 폴더 등록이 빠졌거나, 드라이브가 빠졌거나, 복사본을 못 지웠으면 기록을 남겨 둔다 (settled: false).
 */
export function recoverMove(ctx: VideoCtx, remove: (file: string) => void = realMoveFs.remove, log?: (line: string) => void): Recovered {
  try {
    cleanLeftovers(ctx, log)
  } catch {
    // 다음에 다시 지운다
  }
  let revived: string[] = []
  try {
    revived = reviveStranded(ctx, log)
  } catch {
    // 다음에 다시 본다
  }
  const out = recoverJournal(ctx, remove)
  return revived.length ? { ...out, revived } : out
}

/** 진행 기록(pendingMove) 되찾기 (recoverMove의 본체) */
function recoverJournal(ctx: VideoCtx, remove: (file: string) => void): Recovered {
  const p = ctx.store.state.get().pendingMove
  if (!p) return { note: null, settled: true }
  const e = p.entry as Partial<MoveEntry> | undefined
  const head = `지난번 옮기기(${rootPair(e?.from) ? path.basename(e.from[1]) : '?'})가 도중에 끊겼습니다`
  const hint = () => {
    const plan = discardPlan(ctx, p)
    return plan.can ? DISCARD_HINT : plan.note
  }
  try {
    const blocked = blockedJournal(ctx, p)
    if (blocked) return { note: `${head}. ${blocked}. ${hint()}`, settled: false }
    if (allTrackedAbsent(ctx, p)) {
      setPending(ctx, null)
      return { note: `${head}. ${ABSENT_JOURNAL}`, settled: true }
    }
    return recoverPending(ctx, p, remove, head)
  } catch (err) {
    return { note: `${head}. 정리하지 못했습니다 (다음에 다시 봅니다): ${errorText(err)}. ${hint()}`, settled: false }
  }
}

/** 보이는 이름: "SSIS-001 (되찾음 abc123).mp4" (있으면 뒤에 번호) */
function visibleName(dir: string, name: string, tag: string): string {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let n = 1; ; n++) {
    const candidate = `${stem} (되찾음 ${tag}${n > 1 ? ` ${n}` : ''})${ext}`
    if (!pathExists(path.join(dir, candidate))) return candidate
  }
}

/**
 * 비교가 끝난 복사본(원본을 지운 뒤라 하나뿐인 사본)을 숨은 임시 이름에서 보이는 이름("… (되찾음 태그)")으로 바꾼다.
 * 자막 복사본도 그 이름에 맞춘다. 훑기가 읽어 목록에 보이므로 소유자가 지우지 않는다. 붙인 영상 이름을 돌려준다.
 */
function keepVisible(ctx: VideoCtx, p: PendingMove): string {
  const { destDir, temp, subs: subTemps } = journalPaths(ctx, p)!
  const name = path.basename(p.entry.to[1])
  const keep = p.visible ?? visibleName(destDir, name, journalTag(p))
  // 영상에 손대기 전에 새 이름과 남은 자막을 같은 저장에 남긴다. 저장 실패면 이름도 바꾸지 않는다
  if (!p.visible) setPending(ctx, { ...p, visible: keep })
  const dest = path.join(destDir, keep)
  if (temp && pathExists(temp)) {
    if (pathExists(dest)) {
      if (!sameInode(temp, dest)) throw new Error(`되찾을 영상 이름에 다른 파일이 있습니다: ${dest}`)
      fs.unlinkSync(temp)
    } else renameNoReplace(temp, dest)
  } else if (!pathExists(dest)) throw new Error(`되찾을 영상을 확인할 수 없어 기록을 남겼습니다: ${dest}`)
  const stem = stemOf(name)
  const keepStem = stemOf(keep)
  for (const s of subTemps) {
    if (s.temp && pathExists(s.temp)) {
      const target = path.join(destDir, subName(s.dest, stem, keepStem))
      if (pathExists(target)) {
        if (!sameInode(s.temp, target)) throw new Error(`되찾을 자막 이름에 다른 파일이 있습니다: ${target}`)
        fs.unlinkSync(s.temp)
      } else renameNoReplace(s.temp, target)
    }
    // 다음 자막에 손대기 전에 끝난 자막을 뺀다. 같은 임시 이름에 새 파일이 생겨도 다시 잇지 않는다
    const current = ctx.store.state.get().pendingMove!
    const sub = current.subs.find(([n]) => movedSubtitleName(n, path.basename(p.entry.from[1]), name) === path.basename(s.dest))?.[0]
    setPending(ctx, {
      ...current,
      subs: current.subs.filter(([n]) => n !== sub),
      ...(current.subStates ? { subStates: Object.fromEntries(Object.entries(current.subStates).filter(([n]) => n !== sub)) } : {}),
    })
  }
  return keep
}

function recoverPending(ctx: VideoCtx, p: PendingMove, remove: (file: string) => void, head: string): Recovered {
  const [fromRoot, fromRel] = p.entry.from
  const [toRoot, toRel] = p.entry.to
  const fromBase = ctx.store.current.get(fromRoot)!
  const toBase = ctx.store.current.get(toRoot)!
  const name = path.basename(fromRel)
  const srcDir = path.join(fromBase, relDir(fromRel))
  // 기록이 올바르고 두 영상 폴더가 연결돼 있는 것은 blockedJournal에서 확인했다
  const { destDir, temp, subs: inDest } = journalPaths(ctx, p)!
  const src = path.join(fromBase, fromRel)
  const dest = path.join(toBase, toRel)
  const subs = p.subs.map(([n, , shared], i) => ({ src: path.join(srcDir, n), ...inDest[i], shared: shared === true }))
  const has = pathExists
  const unfinished = (note: string): Recovered | null => {
    const left = journalTemps(ctx.store.state.get().pendingMove ?? p)
      .map((n) => path.join(destDir, n))
      .filter(has)
    return left.length ? { note: `${note}. 임시 파일이 남아 있어 진행 기록을 유지합니다: ${left.join(', ')}`, settled: false } : null
  }
  const done = (note: string): Recovered => {
    const left = unfinished(note)
    if (left) return left
    setPending(ctx, null)
    return { note, settled: true }
  }
  /** 영상이 새 자리에 있으면 기록을 남긴다 (자막은 지금 새 자리에 있는 것) */
  const finish = (note: string): Recovered => {
    const left = unfinished(note)
    if (left) return left
    const states = ctx.store.state.get().pendingMove?.subStates
    const arrived = subs.filter((s) => {
      if (!has(s.dest)) return false
      if (!states) return true
      const state = states[path.basename(s.src)]
      if (!state || state.step !== 'done' || state.kept) return false
      try {
        checkSubFile(ctx, toRoot, path.relative(toBase, s.dest), state.copy, state.size)
        return true
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code && (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
        // 끝난 자막이 사라졌거나 교체됐으면 그 파일을 옮긴 기록에 새로 잇지 않는다
        return false
      }
    })
    const entry = { ...p.entry, copied: p.step !== 'rename', subs: arrived.map((s) => path.basename(s.src)) }
    record(ctx, entry, p.undo, entry.subs.length)
    return done(note)
  }
  /** 새 자리의 파일이 옮긴 그 파일인지 (크기) */
  const isOurs = () => fs.statSync(dest).size === p.entry.size

  if (p.visible) return done(`${head}. ${keepVisible(ctx, p)} 이름과 남은 자막을 맞췄습니다 (옮긴 기록은 남기지 않았습니다)`)

  if (p.subStates && (p.videoStep === 'done' || p.videoStep === 'finish' || (!has(src) && p.videoStep === 'delete'))) {
    // 영상 완료 뒤에는 원래 영상 이름에 새 파일이 생겨도 자막 복사본을 지우지 않는다
    if (temp && has(temp)) {
      checkSubFile(ctx, toRoot, path.relative(toBase, temp), p.videoIdentity!, p.entry.size)
      if (has(dest) && sameInode(temp, dest)) fs.unlinkSync(temp)
      else renameNoReplace(temp, dest)
    }
    checkSubFile(ctx, toRoot, toRel, p.videoIdentity!, p.entry.size)
    setPending(ctx, { ...ctx.store.state.get().pendingMove!, videoStep: 'done' })
    recoverSubtitles(ctx, p, remove)
    return finish(`${head}. 영상은 새 자리에 두고 미완료 자막을 맞춰 기록했습니다`)
  }

  if (p.step === 'rename') {
    if (p.entry.sourceIdentity) {
      if (has(src)) checkSubFile(ctx, fromRoot, fromRel, p.entry.sourceIdentity, p.entry.size)
      if (has(dest)) checkSubFile(ctx, toRoot, toRel, p.entry.sourceIdentity, p.entry.size)
      for (const s of subs) {
        const id = p.renameIdentities?.[path.basename(s.src)]
        if (!id) throw new Error('자막 파일의 원래 표시를 확인할 수 없습니다')
        if (has(s.src)) checkSubFile(ctx, fromRoot, path.relative(fromBase, s.src), id.identity, id.size)
        if (has(s.dest)) checkSubFile(ctx, toRoot, path.relative(toBase, s.dest), id.identity, id.size)
      }
    }
    // 덮어쓰지 않는 이름 바꾸기 도중(하드 링크를 만들고 원래 이름을 지우기 전): 같은 파일의 두 이름이라 원래 이름만 지운다
    if (has(src) && has(dest) && sameInode(src, dest)) fs.unlinkSync(src)
    if (!has(src) && has(dest) && isOurs()) {
      for (const s of subs) {
        // 자막도 링크까지 만들고 끊겼으면 원래 이름만 지운다 (함께 쓰는 자막은 복사라 링크가 아니다)
        if (!s.shared && has(s.src) && has(s.dest) && sameInode(s.src, s.dest)) {
          fs.unlinkSync(s.src)
          continue
        }
        if (!has(s.src) || has(s.dest)) continue
        if (s.shared) copySub(s.src, s.dest)
        else renameNoReplace(s.src, s.dest)
      }
      return finish(`${head}. ${name}은(는) 새 자리로 옮겨져 있어 자막을 맞추고 기록했습니다`)
    }
    if (has(src) && !has(dest)) return done(`${head}. 옮기기 전이라 그대로 두었습니다`)
    return done(`${head}. ${src}와 ${dest}를 확인하세요 (손대지 않았습니다)`)
  }

  const temps = [temp, ...subs.map((s) => s.temp)].filter((t): t is string => !!t)
  if (p.entry.sourceIdentity && has(src)) {
    checkSubFile(ctx, fromRoot, fromRel, p.entry.sourceIdentity, p.entry.size)
  }
  if (p.step === 'copy' || has(src)) {
    // 원본이 그대로다 (복사 중이었거나 원본을 지우기 전): 앱이 만든 복사본만 지운다
    if (!has(src)) return done(`${head}. 원본이 없어 임시 복사본(${temp})을 지우지 않았습니다. 확인하세요`)
    const left = temps.filter((t) => !cleanJournalTemp(ctx, toRoot, path.relative(toBase, t)))
    if (left.length) return { note: `${head}. 임시 복사본 ${left.join(', ')}을(를) 아직 지우지 못했습니다 (원본은 그대로)`, settled: false }
    return done(`${head}. 앱이 만든 복사본을 지웠습니다. 원본은 그대로입니다`)
  }

  // step === 'delete', 원본을 이미 지웠다: 비교가 끝난 복사본이 남은 하나다. 지우지 않는다
  if (temp && has(temp)) {
    // 최종 이름의 하드 링크까지 만들고 임시 이름을 지우기 전에 끊겼다: 같은 파일의 두 이름이라 임시 이름만 지우고 마저 한다
    if (has(dest) && sameInode(temp, dest)) fs.unlinkSync(temp)
    else if (has(dest)) {
      // 새 자리에 다른 파일이 있다: 덮어쓰지도 기록하지도 않는다. 복사본은 보이는 이름으로 두어 목록에 보이게 한다 (자막도 그 이름에 맞춰)
      const keep = keepVisible(ctx, p)
      return done(`${head}. 원본을 지운 뒤였는데 새 자리(${dest})에 다른 파일이 있어, 덮어쓰지 않고 비교가 끝난 복사본을 ${keep}(으)로 두었습니다. 확인하세요`)
    } else renameNoReplace(temp, dest)
  } else if (!has(dest)) return done(`${head}. ${name}의 복사본(${temp})도 새 자리의 파일도 없습니다. 확인하세요`)
  else if (!isOurs()) return done(`${head}. 새 자리(${dest})의 파일이 옮긴 파일과 크기가 달라 기록하지 않았습니다. 확인하세요`)
  for (const s of subs) {
    if (!s.temp || !has(s.temp)) continue
    if (has(s.src) && !s.shared) remove(s.src)
    // 자막도 최종 이름의 링크까지 만들고 끊겼으면 임시 이름만 지운다. 그 이름에 다른 자막이 있으면 덮어쓰지 않고 보이는 이름으로 둔다
    if (has(s.dest) && sameInode(s.temp, s.dest)) fs.unlinkSync(s.temp)
    else if (!has(s.dest)) renameNoReplace(s.temp, s.dest)
    else throw new Error(`새 자막 이름에 다른 파일이 있어 임시 파일과 기록을 남겼습니다: ${s.temp}`)
  }
  return finish(`${head}. 원본을 지운 뒤였으므로 비교가 끝난 복사본에 이름을 붙여 마저 옮겼습니다`)
}

/** 진행 기록의 임시 이름 태그 (abc123) */
const journalTag = (p: PendingMove) => /\.cv-([0-9a-f]{6})\.tmp$/.exec(p.temp ?? '')?.[1] ?? 'tmp'
