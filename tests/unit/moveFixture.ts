// 옮기기 시험의 공용 도구: tests/.tmp에 가짜 영상(몇 바이트)과 영상 폴더 기록을 만들고 서비스를 켠다.
// 다른 드라이브는 EXDEV를 던지는 이름 바꾸기로, 잠긴 파일·비교 실패는 가짜 지우기·복사로 흉내 낸다 (move.test.ts·move.review.test.ts).
// 다른 프로그램이 연 파일(윈도우의 공유 잠금)은 holdOpen으로 흉내 낸다 (리눅스에서도 돈다).
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { vi } from 'vitest'
import type { DirRule, MoveProgress, VideosAdded } from '@shared/videoTypes'
import type { MoveFs } from '../../src/main/videos/move'
import { tmpDir } from './tmp'
import { makeService } from './videoFixture'

export { inlineWorker } from './videoFixture'

/** 가짜 영상의 수정 시각 (영상 정보는 크기·시각이 맞을 때만 쓴다) */
export const MTIME = new Date('2024-01-02T03:04:05Z')

export function touch(root: string, rel: string, size = 8, fill = 1): string {
  const p = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, Buffer.alloc(size, fill))
  fs.utimesSync(p, MTIME, MTIME)
  return p
}

export const R = (rel: string) => rel.split('/').join(path.sep)
export const ls = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])

/** 작품 데이터와 같은 표 구조의 작은 DB */
export function makeCatalog(dir: string): string {
  const file = path.join(dir, 'catalog.db')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE work (id INTEGER PRIMARY KEY, code TEXT, prefix TEXT, title_ja TEXT, num INTEGER, cid TEXT);
    CREATE TABLE actress (id INTEGER PRIMARY KEY, romaji TEXT, kanji TEXT, kana TEXT);
    CREATE TABLE work_actress (work_id INTEGER, actress_id INTEGER, ord INTEGER);`)
  ;['SSIS-001', 'SSIS-002', 'IPX-997', 'ABP-721'].forEach((code, i) =>
    db.prepare('INSERT INTO work VALUES (?, ?, ?, ?, ?, ?)').run(i + 1, code, code.split('-')[0], code, Number(code.split('-')[1]), code.toLowerCase()),
  )
  db.close()
  return file
}

export const exdev = () => {
  throw Object.assign(new Error('cross-device'), { code: 'EXDEV' })
}

/** fileOps.ts가 다른 프로그램이 연 파일인지 볼 때 여는 깃발 (libuv UV_FS_O_EXLOCK: 공유 없이 혼자 열기. 윈도우에서만 뜻이 있다) */
const EXLOCK = 0x10000000

/**
 * 재생 중인 PotPlayer처럼 다른 프로그램이 files를 열어 둔 것처럼 한다: 윈도우는 공유 없이 혼자 열기(EXLOCK)를 공유 위반(EBUSY)으로 막는다.
 * 리눅스에는 그 잠금이 없어 fs.openSync를 가로채 흉내 낸다 (보통 열기는 그대로 된다. 진짜 잠금은 각 시험의 윈도우 전용 시험이 본다).
 * 돌려준 함수를 부르면 놓는다 (afterEach의 vi.restoreAllMocks도 놓는다).
 */
export function holdOpen(...files: string[]): () => void {
  const held = new Set(files.map((f) => path.resolve(f)))
  const real = fs.openSync
  const spy = vi.spyOn(fs, 'openSync').mockImplementation((p, flags, mode) => {
    if (typeof flags === 'number' && (flags & EXLOCK) !== 0 && held.has(path.resolve(String(p)))) {
      throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${String(p)}'`), { code: 'EBUSY' })
    }
    return real(p, flags, mode)
  })
  return () => spy.mockRestore()
}

export interface SetupOpts {
  moveFs?: Partial<MoveFs>
  /** videos.json에 더 넣을 것 (정한 품번·진행 기록 등) */
  state?: Record<string, unknown>
  rules?: Record<string, Record<string, DirRule>>
  /** 영상 폴더의 드라이브 일련번호 (없으면 null) */
  volumes?: Record<string, number | null>
  /** 영상 정보·썸네일 기록 (파일 번호 → 값) */
  media?: Record<string, object>
  thumbs?: Record<string, object>
  qbit?: { save: string | null; temp: string | null; categories?: string[] }
  qbitConfirm?: () => boolean
  /** 두 번째 영상 폴더(lib2)를 등록하되 연결되지 않은 경로로 둔다 */
  lib2Offline?: boolean
}

export type Setup = Awaited<ReturnType<typeof start>>

/** 영상 폴더 lib(r1)·lib2(r2, 있으면)를 등록한 기록으로 서비스를 켠다 (앱을 켠 것과 같다: 되찾기 → 훑기) */
export async function setup(name: string, build: (lib: string, lib2: string) => void, opts: SetupOpts = {}) {
  const dir = tmpDir(`move-${name}-`)
  const lib = path.join(dir, 'lib')
  const lib2 = path.join(dir, 'lib2')
  fs.mkdirSync(lib, { recursive: true })
  build(lib, lib2)
  const videosDir = path.join(dir, 'data', 'videos')
  fs.mkdirSync(path.join(videosDir, 'thumbs'), { recursive: true })
  const root = (id: string, p: string) => ({ id, path: p, volume: opts.volumes?.[id] ?? null, label: id, rules: opts.rules?.[id] ?? {}, addedAt: 1, lastScan: null, error: null })
  const roots = [root('r1', lib), ...(fs.existsSync(lib2) || opts.lib2Offline ? [root('r2', opts.lib2Offline ? path.join(dir, 'gone') : lib2)] : [])]
  fs.writeFileSync(path.join(videosDir, 'videos.json'), JSON.stringify({ roots, ...opts.state }))
  if (opts.media) fs.writeFileSync(path.join(videosDir, 'media.json'), JSON.stringify(opts.media))
  if (opts.thumbs) {
    fs.writeFileSync(path.join(videosDir, 'thumbs.json'), JSON.stringify(opts.thumbs))
    for (const id of Object.keys(opts.thumbs)) fs.writeFileSync(path.join(videosDir, 'thumbs', `${id}.jpg`), 'jpg')
  }
  return start({ dir, lib, lib2, videosDir, catalogFile: makeCatalog(dir) }, opts)
}

/** 같은 기록 폴더로 서비스를 다시 켠다 (앱을 다시 켠 것과 같다: 되찾기 → 훑기). videos.json은 그대로 둔다 */
export function reopen(t: Setup, opts: SetupOpts = {}) {
  return start({ dir: t.dir, lib: t.lib, lib2: t.lib2, videosDir: t.videosDir, catalogFile: path.join(t.dir, 'catalog.db') }, opts)
}

async function start(where: { dir: string; lib: string; lib2: string; videosDir: string; catalogFile: string }, opts: SetupOpts) {
  const { dir, lib, lib2, videosDir } = where
  const progress: MoveProgress[] = []
  const added: VideosAdded[] = []
  // 기록 폴더는 dir\data\videos (videosDir)
  const svc = makeService(dir, {
    catalog: { isReady: true, busy: false, dbFile: where.catalogFile },
    emitAdded: (a) => added.push(a),
    emitMoveProgress: (p) => progress.push(p),
    qbit: () => opts.qbit ?? { save: null, temp: null },
    qbitConfirm: opts.qbitConfirm,
    moveFs: { freeSpace: () => 1e12, ...opts.moveFs },
  })
  svc.init()
  await svc.scan()
  const files = () => svc.listing().files
  const at = (rel: string, rootId = 'r1') => {
    const f = files().find((x) => x.root === rootId && x.rel === R(rel))
    if (!f) throw new Error(`목록에 없음: ${rel}`)
    return f
  }
  const saved = () => JSON.parse(fs.readFileSync(path.join(videosDir, 'videos.json'), 'utf8'))
  const close = async () => {
    await svc.scan().catch(() => 0)
    await svc.close()
  }
  return { dir, lib, lib2, videosDir, svc, progress, added, files, at, saved, close }
}

/** data\logs\videos.log */
export const videosLog = (t: { dir: string }) => {
  try {
    return fs.readFileSync(path.join(t.dir, 'data', 'logs', 'videos.log'), 'utf8')
  } catch {
    return ''
  }
}
