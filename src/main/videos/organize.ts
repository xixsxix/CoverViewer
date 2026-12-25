// 배우 ID와 작품 DB를 이용한 정리 계획. 화면은 설정과 확인 토큰만 전달한다.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileRating, ratingParts, splitExt, stripRating } from '@shared/rating'
import { MAX_MOVE, type ActorGroup, type OrganizeOptions, type OrganizePreview, type VideoFile } from '@shared/videoTypes'
import { koreanFolderName } from './actorNames'
import { openCatalogReader } from './catalogReader'
import { codeName, midMark, nameParts, otherCodes, sameCodeAgain } from './codeName'
import type { VideoCtx } from './context'
import { assertNotOpen, sameFile } from './fileOps'
import { isInside, saveChecker } from './qbit'
import { RESERVE, type MoveEnv } from './move/common'
import { newPass, planFile, type Item } from './move/plan'
import { subIdentity, checkSubFile } from './move/subtitles'
import { resolveTarget } from './move/target'

const within = (p: string, base: string) => sameFile(p, base) || isInside(p, base)
const INBOX = 'incoming'
const UNCLASSIFIED = '미분류'
/** 같은 등록 폴더 아래 incoming -> 그 직속 상위 폴더. 다른 상위 폴더 이동은 여전히 금지한다. */
export function isOrganizeInbox(o: OrganizeOptions): boolean {
  const source = o.sourceDir
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase()
  const target = o.targetDir
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase()
  return !!o.sourceRoot && o.sourceRoot === o.targetRoot && source === (target ? target + '/' : '') + INBOX
}
class Unclassified extends Error {}
const safeName = (s: string) => {
  const n = s
    .normalize('NFC')
    .replace(/[<>:"/\\|?*]/g, '_')
    .split('')
    .map((c) => (c.charCodeAt(0) < 32 ? '_' : c))
    .join('')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!n || n.length > 120 || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n) || n.startsWith('.')) throw new Error('배우 이름을 안전한 폴더 이름으로 바꿀 수 없습니다')
  return n
}
export function organizedName(file: VideoFile, actor: string): string {
  const [base, ext] = splitExt(file.name)
  if (!file.code || midMark(base) || otherCodes(base, file.code)) throw new Error('품번 또는 평점 표시가 모호합니다')
  const parts = nameParts(base, file.code, file.part)
  if (parts.letter) throw new Error('A/B 분할 파일은 기존 품번 정리에서 먼저 확인하세요')
  const norm = splitExt(codeName(file.name, file.code, parts.part, parts.tags))[0]
  const r = ratingParts(norm)
  const core = stripRating(norm) + ' - ' + safeName(actor)
  const name = (r ? (r.side === 'start' ? r.marks + r.gap + core : core + r.gap + r.marks) : core) + ext
  if (name.length > 235 || !sameCodeAgain(name, file.code, parts.part) || otherCodes(name, file.code) || fileRating({ name }) !== fileRating(file))
    throw new Error('품번·분할·평점을 안전하게 보존할 수 없습니다')
  return name
}
export function actorGroups(ctx: VideoCtx): ActorGroup[] {
  if (ctx.catalog.busy) return []
  const reader = openCatalogReader(ctx.catalog)
  if (!reader) return []
  try {
    const groups = new Map<number, ActorGroup>()
    const overrides = ctx.nameOverrides?.() ?? {}
    const cache = new Map<string, ReturnType<typeof reader.people>>()
    for (const file of Object.values(ctx.store.index.get()).flat()) {
      if (file.kind !== 'catalog' || !file.code) continue
      let people = cache.get(file.code)
      if (!people) {
        const work = reader.work(file.code)
        people = work ? reader.people(work.id, overrides) : []
        cache.set(file.code, people)
      }
      for (const person of people) {
        const name = person.koreanName || person.originalName
        if (!name) continue
        let g = groups.get(person.id)
        if (!g) {
          g = { id: person.id, name, originalName: person.originalName, ids: [] }
          groups.set(person.id, g)
        }
        g.ids.push(file.id)
      }
    }
    return [...groups.values()].sort((a, b) => b.ids.length - a.ids.length || a.name.localeCompare(b.name, 'ko'))
  } finally {
    reader.close()
  }
}

export function locations(ctx: VideoCtx, o: OrganizeOptions, env: MoveEnv) {
  if (!o.sourceRoot || !o.targetRoot) throw new Error('원본 폴더와 정리 대상 폴더를 지정하세요')
  const q = env.qbit()
  const source = resolveTarget(ctx, o.sourceRoot, o.sourceDir, q.temp)
  const target = resolveTarget(ctx, o.targetRoot, o.targetDir, q.temp)
  if (source.create) throw new Error('원본 폴더가 없습니다')
  // 같은 폴더에서 직접 받은 영상만 배우 하위 폴더로 보낼 수 있다.
  // 원본의 상위 폴더는 여전히 거절 (기존 정리·미정리 폴더가 뒤섞이지 않도록).
  const sameFolder = sameFile(source.abs, target.abs)
  if (sameFolder && source.root.id !== target.root.id) throw new Error('같은 경로는 같은 등록 영상 폴더를 선택하세요')
  const inbox = isOrganizeInbox(o) && sameFile(path.dirname(source.abs), target.abs)
  if (!sameFolder && !inbox && within(source.abs, target.abs)) throw new Error('정리 대상은 원본의 상위 폴더일 수 없습니다')
  if (target.notes.some((n) => n.includes('품번 없는 폴더'))) throw new Error('품번 없는 폴더에는 정리하지 않습니다')
  return { source, target, q, sameFolder, inbox }
}

export function planOrganize(ctx: VideoCtx, o: OrganizeOptions, env: MoveEnv, automatic = false): { preview: OrganizePreview; items: Item[]; homes: Record<string, string> } {
  const { source, target, q, sameFolder, inbox } = locations(ctx, o, env)
  if (inbox && source.root.error) throw new Error('대기 폴더 훑기에 오류가 있어 이동하지 않습니다')
  if (ctx.catalog.busy) throw new Error('작품 데이터를 갱신 중입니다')
  const reader = openCatalogReader(ctx.catalog)
  if (!reader) throw new Error('작품 데이터를 먼저 받아 주세요')
  const pass = newPass(),
    rows: OrganizePreview['rows'] = [],
    items: Item[] = []
  const homes = { ...ctx.store.state.get().organizeHomes }
  const overrides = ctx.nameOverrides?.() ?? {}
  const cache = new Map<string, ReturnType<typeof reader.people>>()
  let remaining = 0
  try {
    const undone = new Set(
      ctx.store.state
        .get()
        .moves.filter((m) => m.organized && m.undone)
        .map((m) => m.from.join('|').toLowerCase()),
    )
    const saved = saveChecker(q)
    const files = (ctx.store.index.get()[o.sourceRoot] ?? []).filter((f) => {
      const abs = path.join(source.base, f.rel)
      // 같은 경로: 바로 아래 파일만. 이미 만들어 둔 배우 폴더/다른 하위 폴더는 일절 건드리지 않는다.
      return sameFolder ? sameFile(path.dirname(abs), source.abs) : within(abs, source.abs) && (inbox || !within(abs, target.abs))
    })
    for (const f of files) {
      if (
        automatic &&
        ((!inbox && !(f.firstSeen && f.firstSeen >= o.since)) || undone.has([f.root, f.rel].join('|').toLowerCase()) || ctx.store.state.get().organizeUndo?.includes(f.id))
      )
        continue
      if (items.length >= MAX_MOVE) {
        remaining++
        continue
      }
      const row: OrganizePreview['rows'][number] = { id: f.id, from: path.join(source.base, f.rel), to: '', reason: null, cross: false }
      const reject = (reason: string) => {
        row.reason = reason
        if (rows.length < MAX_MOVE * 2) rows.push(row)
        else remaining++
      }
      try {
        const abs = row.from
        if (f.dvd) throw new Error('DVD 폴더는 자동으로 이동하지 않습니다')
        if (saved(abs) || (q.temp && within(abs, q.temp))) throw new Error('qBittorrent 저장/다운로드 폴더')
        const st = fs.statSync(abs)
        if (!st.isFile() || st.size !== f.size || Math.abs(st.mtimeMs - f.mtime) > 2000 || Date.now() - st.mtimeMs < 90_000) throw new Error('아직 파일이 안정되지 않았습니다')
        if (fs.existsSync(path.join(path.dirname(abs), splitExt(f.name)[0] + '.info.json'))) throw new Error('별도 정보 파일이 있는 영상은 건너뜁니다')
        const identity = subIdentity(abs)
        if (f.identity && Object.keys(identity).some((k) => identity[k as keyof typeof identity] !== f.identity![k as keyof typeof identity]))
          throw new Error('파일이 다시 훑기 전 바뀌었습니다')
        checkSubFile(ctx, f.root, f.rel, identity, f.size)
        let folder: string
        let name: string
        let homeKey: string | undefined
        let note: string | undefined
        try {
          if (!f.code || f.kind !== 'catalog' || f.review) throw new Unclassified('DB에서 확인된 단일 품번이 아닙니다')
          let people = cache.get(f.code)
          if (!people) {
            const work = reader.work(f.code)
            people = work ? reader.people(work.id, overrides) : []
            cache.set(f.code, people)
          }
          const actors = [...new Map(people.map((p) => [p.id, p])).values()]
          if (!actors.length || actors.some((p) => !p.originalName && !p.koreanName)) throw new Unclassified('출연자 DB 정보 없음')
          if (actors.some((p) => !p.koreanName)) throw new Unclassified('한글 배우 이름을 확인할 수 없습니다 (배우 이름 수정 후 다시 계획하세요)')
          folder = '다수 출연 작품'
          let singleName = actors[0].koreanName!
          if (actors.length === 1) {
            homeKey = JSON.stringify([o.targetRoot, target.rel, actors[0].id])
            const previous = homes[homeKey]
            // 항상 ID를 붙인다. 이전 ID 폴더는 이름 수정 후에도 같은 ID의 집으로 유지한다.
            folder = safeName(safeName(singleName) + ' [' + actors[0].id + ']')
            if (previous) {
              if (previous !== safeName(previous)) throw new Error('저장된 배우 폴더 이름이 올바르지 않습니다')
              const oldName = koreanFolderName(previous.replace(/ \[\d+\]$/, ''))
              if (oldName) {
                singleName = oldName
                folder = safeName(oldName + ' [' + actors[0].id + ']')
              } else {
                const old = path.join(target.abs, previous)
                const st = fs.lstatSync(old, { throwIfNoEntry: false })
                if (st && (!st.isDirectory() || st.isSymbolicLink() || fs.readdirSync(old).length))
                  throw new Unclassified('기존 일본어 배우 폴더가 있어 보류합니다 (옮긴 기록을 되돌린 뒤 다시 정리하세요)')
              }
            }
            const occupied = Object.entries(homes).some(
              ([k, v]) => k !== homeKey && k.startsWith(JSON.stringify([o.targetRoot, target.rel]).slice(0, -1) + ',') && v.toLowerCase() === folder.toLowerCase(),
            )
            if (occupied) throw new Unclassified('배우 폴더 ID 충돌')
          }
          const label =
            actors
              .slice(0, 2)
              .map((p) => p.koreanName!)
              .join(' & ') + (actors.length > 2 ? ' 외 ' + (actors.length - 2) + '명' : '')
          try {
            name = o.rename ? organizedName(f, actors.length === 1 ? singleName : label) : f.name
          } catch (e) {
            throw new Unclassified(e instanceof Error ? e.message : String(e))
          }
        } catch (e) {
          if (!inbox || !(e instanceof Unclassified)) throw e
          // 데이터가 실제로 없거나 이름을 확정할 수 없는 경우만 격리. IO/DB 예외는 계속 원본 보존.
          folder = UNCLASSIFIED
          name = f.name
          homeKey = undefined
          note = e.message
        }
        const resolvePlace = (dir: string) => {
          const place = resolveTarget(ctx, o.targetRoot, path.join(target.rel, dir), q.temp)
          if ((inbox && within(place.abs, source.abs)) || place.notes.some((n) => n.includes('품번 없는 폴더')) || saved(place.abs))
            throw new Error('정리 대상 폴더가 보호되어 있습니다')
          return place
        }
        let place = resolvePlace(folder)
        let ownPass = { ...pass, seen: new Map(pass.seen) }
        let item = planFile(ctx, f.id, place, env, ownPass, null, name)
        // 동일 이름 충돌은 기존 파일을 덮어쓰지 않고 미분류의 별도 폴더에 원래 이름으로 보관한다.
        const collision = (reason: string | null) => !!reason && /같은 이름.*(옮깁니다|있습니다)/.test(reason)
        if (inbox && collision(item.skip)) {
          note = note ?? '정리 대상 이름 충돌'
          folder = UNCLASSIFIED
          name = f.name
          homeKey = undefined
          for (let n = 1; n <= 100; n++) {
            place = resolvePlace(n === 1 ? folder : path.join(folder, '중복 ' + n))
            ownPass = { ...pass, seen: new Map(pass.seen) }
            item = planFile(ctx, f.id, place, env, ownPass, null, name)
            if (!collision(item.skip)) break
          }
        }
        row.to = path.join(place.abs, name)
        row.cross = item.cross
        if (item.skip) throw new Error(item.skip)
        if (item.torrent || item.subs.some((s) => s.shared)) throw new Error('토렌트 또는 공유 자막 파일')
        if (item.cross && (!o.cross || env.fs.freeSpace(place.base) === null)) throw new Error('다른 드라이브 이동이 꺼져 있거나 여유 공간을 확인할 수 없습니다')
        if (item.cross && env.fs.freeSpace(place.base)! < item.bytes + RESERVE) throw new Error('대상 드라이브 공간 부족')
        const strictSubs = item.subs.map((s) => {
          const size = fs.statSync(s.src).size
          const identity = subIdentity(s.src)
          checkSubFile(ctx, f.root, path.relative(source.base, s.src), identity, size)
          return { src: s.src, size, identity }
        })
        assertNotOpen(abs)
        if (homeKey) homes[homeKey] = folder
        if (note) row.note = note
        pass.seen = ownPass.seen
        items.push({ ...item, organized: true, strictIdentity: identity, strictSubs })
        rows.push(row)
      } catch (e) {
        reject(e instanceof Error ? e.message : String(e))
      }
    }
  } finally {
    reader.close()
  }
  const token = createHash('sha256')
    .update(JSON.stringify([o, rows, items.map((i) => [i.strictIdentity, i.strictSubs, i.cross, i.dest])]))
    .digest('hex')
  return { preview: { token, rows, count: items.length, remaining }, items, homes }
}
