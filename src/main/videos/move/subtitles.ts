// 다른 드라이브 옮기기의 자막별 진행 기록. 원본 삭제 뒤에는 임시 복사본을 버리지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import type { PendingMove, PendingMoveSubtitle, VideoIdentity } from '@shared/videoTypes'
import type { VideoCtx } from '../context'
import { assertRatingLocation } from '../ratingIdentity'
import { pathExists, renameNoReplace, sameInode } from '../fileOps'
import { movedSubtitleName, removeTemp, setPending } from './common'

export const subIdentity = (file: string): VideoIdentity => {
  const st = fs.lstatSync(file, { bigint: true })
  if (!st.isFile() || st.isSymbolicLink() || st.ino === 0n) throw new Error('실제 파일 번호를 확인할 수 없습니다')
  return { dev: st.dev.toString(), ino: st.ino.toString(), birthtimeNs: st.birthtimeNs.toString(), mtimeNs: st.mtimeNs.toString() }
}

/** 기록한 파일과 그 부모 경로·드라이브가 그대로인지. 같은 크기의 교체 파일도 거절한다. */
export function checkSubFile(ctx: VideoCtx, rootId: string, rel: string, expected: VideoIdentity, size: number): void {
  const root = ctx.store.root(rootId)
  const base = ctx.store.current.get(rootId)
  if (!base) throw new Error('자막의 드라이브가 연결돼 있지 않습니다')
  const abs = path.join(base, rel)
  assertRatingLocation(rel, abs)
  const dev = fs.statSync(base, { bigint: true }).dev.toString()
  if (dev !== expected.dev || (root.volume !== null && Number(dev) !== root.volume)) throw new Error('자막의 드라이브가 바뀌었습니다')
  let dir = path.dirname(abs)
  for (let i = 0; i < rel.split(/[\\/]/).length; i++) {
    if (fs.statSync(dir, { bigint: true }).dev.toString() !== dev) throw new Error('자막의 폴더가 다른 드라이브로 바뀌었습니다')
    dir = path.dirname(dir)
  }
  const actual = subIdentity(abs)
  if (fs.statSync(abs).size !== size || Object.keys(actual).some((k) => actual[k as keyof VideoIdentity] !== expected[k as keyof VideoIdentity]))
    throw new Error('자막 파일이 바뀌었습니다 (원본과 복사본을 그대로 두었습니다)')
}

export function saveSubStep(ctx: VideoCtx, name: string, patch: Partial<PendingMoveSubtitle>): void {
  const p = ctx.store.state.get().pendingMove!
  const old = p.subStates![name]
  setPending(ctx, { ...p, subStates: { ...p.subStates, [name]: { ...old, ...patch } } })
}

export const subtitlesSettled = (p: PendingMove) => !p.subStates || Object.values(p.subStates).every((s) => s.step === 'done')

/** 영상이 새 자리에 있을 때 미완료 자막만 이어 한다. 실패하면 예외, 기록은 남는다. */
export function recoverSubtitles(ctx: VideoCtx, p: PendingMove, remove: (file: string) => void): void {
  for (const [name, temp, shared] of p.subs) {
    const s = ctx.store.state.get().pendingMove!.subStates![name]
    if (s.step === 'done') continue
    const fromBase = ctx.store.current.get(p.entry.from[0])!
    const toBase = ctx.store.current.get(p.entry.to[0])!
    const sourceRel = path.join(path.dirname(p.entry.from[1]), name)
    const tempRel = path.join(path.dirname(p.entry.to[1]), temp!)
    const destRel = path.join(path.dirname(p.entry.to[1]), movedSubtitleName(name, path.basename(p.entry.from[1]), path.basename(p.entry.to[1])))
    const src = path.join(fromBase, sourceRel),
      copy = path.join(toBase, tempRel),
      dest = path.join(toBase, destRel)
    const checkCopy = () => checkSubFile(ctx, p.entry.to[0], tempRel, s.copy, s.size)
    if (s.step === 'keep') {
      checkSubFile(ctx, p.entry.from[0], sourceRel, s.source, s.size)
      if (pathExists(copy)) {
        checkCopy()
        if (!removeTemp(copy)) throw new Error(`자막 임시 복사본 ${copy}을(를) 정리하지 못했습니다`)
      }
      saveSubStep(ctx, name, { step: 'done', kept: true })
      continue
    }
    if (!pathExists(copy)) {
      // 최종 이름을 붙인 뒤 기록 저장 전에 끊겼다. 원본 경로는 다시 손대지 않는다
      checkSubFile(ctx, p.entry.to[0], destRel, s.copy, s.size)
      saveSubStep(ctx, name, { step: 'done' })
      continue
    }
    checkCopy()
    if (s.step === 'delete' && !shared && pathExists(src)) {
      checkSubFile(ctx, p.entry.from[0], sourceRel, s.source, s.size)
      remove(src)
    }
    saveSubStep(ctx, name, { step: 'finish' })
    if (pathExists(dest) && sameInode(copy, dest)) fs.unlinkSync(copy)
    else renameNoReplace(copy, dest)
    saveSubStep(ctx, name, { step: 'done' })
  }
}
