// "내 영상" 기록. 모두 data\videos에 둔다 (videos.json: 폴더·규칙·사용자가 정한 품번·이름 바꾼 기록·정리·옮긴 기록·설정,
// index.json: 마지막으로 훑은 목록, played.json: 재생 기록). 등록한 폴더의 지금 경로(드라이브 문자가 바뀌어도)도 여기서 찾는다.
import fs from 'node:fs'
import path from 'node:path'
import type { DedupeArchive, DedupeEntry, DirRule, MoveEntry, PendingDedupe, PendingMove, PlayEntry, RenameEntry, VideoFile, VideoOptions, VideoRootInfo } from '@shared/videoTypes'
import { DEFAULT_ORGANIZE, type OrganizeOptions } from '@shared/videoTypes'
import { VIDEO_FILES } from '../dataFiles'
import { JsonStore } from '../jsonStore'
import type { AssignedEntry } from './carry'
import { locate } from './drives'
import { isInside } from './qbit'
import { validRatingIdentity, type RatingIdentity } from './ratingIdentity'
import { fileId } from './scan'

export interface StoredRoot {
  id: string
  path: string
  volume: number | null
  label: string
  rules: Record<string, DirRule>
  addedAt: number
  lastScan: number | null
  error: string | null
}

export interface VideoState {
  roots: StoredRoot[]
  /** 사용자가 정한 품번 (열쇠는 fileKey). 파일을 옮기면 이름·크기로 찾아 열쇠를 바꾼다 */
  assigned: Record<string, AssignedEntry>
  renames: RenameEntry[]
  thumbsPaused: boolean
  options: VideoOptions
  /** 중복 정리 기록 (최근 것 먼저) */
  dedupes: DedupeEntry[]
  /** 중복 아님으로 둔 묶음 (dupSignature) */
  notDup: string[]
  /** 길이 검사에서 정상으로 확인한 묶음의 파일 정보 */
  lengthOk: string[]
  /** 진행 중인 중복 정리 (앱이 도중에 꺼졌으면 다음에 켤 때 되돌린다) */
  pendingDedupe: PendingDedupe | null
  /** 손상됐거나 사용자가 자동 복구를 해제한 기록. 원문·위치는 남기되 작업을 막지 않는다 */
  dedupeArchives?: DedupeArchive[]
  /** 옮긴 기록 (최근 것 먼저, 파일마다) */
  organizeHomes?: Record<string, string>
  organizeUndo?: string[]
  moves: MoveEntry[]
  /** 진행 중인 옮기기 한 파일 (앱이 도중에 꺼졌으면 다음에 켤 때 마저 하거나 되돌린다, move.ts) */
  pendingMove: PendingMove | null
  /** 기록만 버릴 때 드라이브가 빠져 못 지운 앱의 임시 복사본 [영상 폴더, 경로]. 다시 연결되면 지운다 */
  moveLeftovers: [string, string][]
  /** 옮길 곳 드라이브가 빠진 채 기록만 버린, 원본을 지우던 중(delete)의 임시 파일 (하나뿐인 복사본일 수 있다). 다시 연결되면 보이는 이름으로 둔다 (지우지 않는다) */
  moveStranded: StrandedCopy[]
  /** 다른 프로그램이 놓으면 다시 시도할 평점. 평점 자체는 성공한 파일 이름에만 있다 */
  ratingQueue: PendingRating[]
}

export interface PendingRating extends RatingIdentity {
  rating: number
  at: number
  /** 예약할 때 확인한 qBittorrent 보호 설정. 바뀌면 다시 확인받는다 */
  qbitSave: string | null
  qbitCategories?: string[]
  qbitTemp: string | null
  qbitConfirm: boolean
}

function cleanRatingQueue(value: unknown): PendingRating[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value
    .filter((entry): entry is PendingRating => {
      if (!validRatingIdentity(entry)) return false
      const x = entry as PendingRating
      if (
        !Number.isInteger(x.rating) ||
        x.rating < 0 ||
        x.rating > 4 ||
        !Number.isFinite(x.at) ||
        x.at < 0 ||
        (x.qbitSave !== null && typeof x.qbitSave !== 'string') ||
        (x.qbitCategories !== undefined && (!Array.isArray(x.qbitCategories) || x.qbitCategories.some((dir) => typeof dir !== 'string'))) ||
        (x.qbitTemp !== null && typeof x.qbitTemp !== 'string') ||
        typeof x.qbitConfirm !== 'boolean' ||
        seen.has(x.id)
      )
        return false
      seen.add(x.id)
      return true
    })
    .slice(0, 500)
}

/** 드라이브가 빠진 채 기록만 버린 옮기기의 임시 파일 (move/journal.ts의 discardJournal·reviveStranded) */
export interface StrandedCopy {
  /** 옮길 곳 영상 폴더 */
  root: string
  /** 그 안의 옮길 곳 폴더 ('' = 맨 위) */
  dir: string
  /** 옮기려던 영상 이름 */
  name: string
  /** 영상의 임시 복사본 이름 ("이름.cv-태그.tmp") */
  temp: string
  /** 자막 [이름, 임시 복사본 이름] (영상에 이름을 붙인 뒤에는 못 바꾼 자막만) */
  subs: [string, string | null][]
  /** 기록을 버린 때 */
  at: number
  /** 버릴 때의 영상 폴더 이름·경로 (등록을 빼도 알림에 사람이 읽는 자리를 보인다) */
  label?: string
  rootPath?: string
  /** 영상에는 이미 붙인 보이는 이름 (자막만 남았을 때) */
  visible?: string
}

/** 창으로 돌아왔을 때 다시 훑을 폴더 (기본: 30분 넘게 지난 것) */
const DEFAULT_OPTIONS: VideoOptions = { staleRescan: true, staleMinutes: 30 }

export function cleanOrganize(raw: unknown): OrganizeOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<OrganizeOptions>
  const str = (v: unknown) => (typeof v === 'string' && v.length <= 1000 ? v : '')
  return {
    ...DEFAULT_ORGANIZE,
    sourceRoot: str(o.sourceRoot),
    sourceDir: str(o.sourceDir),
    targetRoot: str(o.targetRoot),
    targetDir: str(o.targetDir),
    enabled: o.enabled === true,
    rename: o.rename !== false,
    cross: o.cross === true,
    since: typeof o.since === 'number' && Number.isFinite(o.since) && o.since > 0 ? o.since : 0,
  }
}
export function cleanOptions(o: Partial<VideoOptions> | undefined): VideoOptions {
  const minutes = Number(o?.staleMinutes)
  return {
    ...(o?.organize ? { organize: cleanOrganize(o.organize) } : {}),
    staleRescan: typeof o?.staleRescan === 'boolean' ? o.staleRescan : DEFAULT_OPTIONS.staleRescan,
    staleMinutes: Number.isFinite(minutes) ? Math.min(24 * 60, Math.max(5, Math.round(minutes))) : DEFAULT_OPTIONS.staleMinutes,
  }
}

function cleanState(loaded: unknown, d: VideoState): VideoState {
  const r = (loaded && typeof loaded === 'object' ? loaded : {}) as Partial<VideoState>
  return {
    roots: Array.isArray(r.roots) ? r.roots.filter((x) => x && typeof x.id === 'string' && typeof x.path === 'string').map((x) => ({ ...x, rules: x.rules ?? {} })) : d.roots,
    assigned: cleanAssigned(r.assigned),
    renames: Array.isArray(r.renames) ? r.renames : [],
    thumbsPaused: r.thumbsPaused === true,
    options: cleanOptions(r.options),
    dedupes: Array.isArray(r.dedupes) ? r.dedupes.filter((e) => e && typeof e.id === 'string' && Array.isArray(e.from) && Array.isArray(e.to)) : [],
    notDup: Array.isArray(r.notDup) ? r.notDup.filter((s): s is string => typeof s === 'string') : [],
    lengthOk: Array.isArray(r.lengthOk) ? r.lengthOk.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 20_000).slice(0, 5000) : [],
    // 모양이 깨진 진행 기록도 먼저 보존한다. 복구가 확인하고 경로 없는 것은 별도 보관한 뒤 알린다
    pendingDedupe: r.pendingDedupe && typeof r.pendingDedupe === 'object' ? r.pendingDedupe : null,
    dedupeArchives: Array.isArray(r.dedupeArchives)
      ? r.dedupeArchives.filter(
          (e) => e && typeof e.id === 'string' && typeof e.token === 'string' && typeof e.note === 'string' && (e.kind === 'invalid' || e.kind === 'discarded'),
        )
      : [],
    ...(r.organizeHomes && typeof r.organizeHomes === 'object'
      ? { organizeHomes: Object.fromEntries(Object.entries(r.organizeHomes).filter(([k, v]) => k.length < 3000 && typeof v === 'string' && v.length <= 200)) }
      : {}),
    ...(Array.isArray(r.organizeUndo) ? { organizeUndo: r.organizeUndo.filter((x) => typeof x === 'string' && x.length < 100) } : {}),
    moves: Array.isArray(r.moves) ? r.moves.filter((e) => e && typeof e.id === 'string' && typeof e.batch === 'string' && Array.isArray(e.from) && Array.isArray(e.to)) : [],
    pendingMove: r.pendingMove && r.pendingMove.entry && Array.isArray(r.pendingMove.entry.from) && Array.isArray(r.pendingMove.subs) ? r.pendingMove : null,
    moveLeftovers: Array.isArray(r.moveLeftovers)
      ? r.moveLeftovers.filter((x): x is [string, string] => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && typeof x[1] === 'string')
      : [],
    // 모양만 거른다 (이름 모양은 손대기 직전에 reviveStranded가 다시 본다)
    moveStranded: Array.isArray(r.moveStranded)
      ? r.moveStranded.filter(
          (x): x is StrandedCopy =>
            !!x &&
            typeof x.root === 'string' &&
            typeof x.dir === 'string' &&
            typeof x.name === 'string' &&
            typeof x.temp === 'string' &&
            (x.label === undefined || typeof x.label === 'string') &&
            (x.rootPath === undefined || typeof x.rootPath === 'string') &&
            (x.visible === undefined || typeof x.visible === 'string') &&
            Array.isArray(x.subs) &&
            x.subs.every((s) => Array.isArray(s) && typeof s[0] === 'string' && (s[1] === null || typeof s[1] === 'string')),
        )
      : [],
    ratingQueue: cleanRatingQueue(r.ratingQueue),
  }
}

/** 예전 기록(열쇠 → 품번 글자)도 읽는다 */
function cleanAssigned(loaded: unknown): Record<string, AssignedEntry> {
  const out: Record<string, AssignedEntry> = {}
  if (!loaded || typeof loaded !== 'object') return out
  for (const [k, v] of Object.entries(loaded as Record<string, unknown>)) {
    if (v === null || typeof v === 'string') out[k] = { code: v }
    else if (v && typeof v === 'object' && 'code' in v) {
      const e = v as AssignedEntry
      out[k] = {
        code: typeof e.code === 'string' ? e.code : null,
        ...(e.part === null || (Number.isSafeInteger(e.part) && e.part! > 0) ? { part: e.part } : {}),
        ...(typeof e.name === 'string' ? { name: e.name } : {}),
        ...(typeof e.size === 'number' ? { size: e.size } : {}),
      }
    }
  }
  return out
}

export class VideoStore {
  readonly state: JsonStore<VideoState>
  readonly index: JsonStore<Record<string, VideoFile[]>>
  /** 재생 기록 (품번 → 마지막 재생·횟수) */
  readonly played: JsonStore<Record<string, PlayEntry>>
  /** 등록한 폴더의 지금 경로 (연결돼 있지 않으면 null) */
  readonly current = new Map<string, string | null>()
  /** 영상 폴더마다 앱이 목록을 직접 고친 횟수 (이름 바꾸기·휴지통·정리). 그동안 읽은 훑기 결과는 옛 모습이라 버린다 */
  private gens = new Map<string, number>()

  touch(...rootIds: string[]): void {
    for (const id of rootIds) this.gens.set(id, (this.gens.get(id) ?? 0) + 1)
  }

  gen(rootId: string): number {
    return this.gens.get(rootId) ?? 0
  }

  /** dir: CoverViewer\data\videos */
  constructor(private readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true })
    this.state = new JsonStore<VideoState>(
      path.join(dir, VIDEO_FILES.state),
      {
        roots: [],
        assigned: {},
        renames: [],
        thumbsPaused: false,
        options: DEFAULT_OPTIONS,
        dedupes: [],
        notDup: [],
        lengthOk: [],
        pendingDedupe: null,
        moves: [],
        pendingMove: null,
        moveLeftovers: [],
        moveStranded: [],
        ratingQueue: [],
      },
      cleanState,
    )
    this.index = new JsonStore<Record<string, VideoFile[]>>(path.join(dir, VIDEO_FILES.index), {}, (l) => (l && typeof l === 'object' ? (l as Record<string, VideoFile[]>) : {}))
    this.played = new JsonStore<Record<string, PlayEntry>>(path.join(dir, VIDEO_FILES.played), {}, (l) => (l && typeof l === 'object' ? (l as Record<string, PlayEntry>) : {}))
  }

  /**
   * 파일이 있는데 읽지 못해 기본값으로 시작한 기록 (data 기준 이름: videos\videos.json …). 진짜 기록을 덮어쓰지 않도록
   * 그 저장소는 끝까지 파일을 쓰지 않는다 (JsonStore). 켤 때 화면 알림에 쓴다.
   */
  readFailures(): string[] {
    return [this.state, this.index, this.played].filter((s) => s.readFailed).map((s) => path.join(path.basename(this.dir), path.basename(s.path)))
  }

  rootInfo(r: StoredRoot): VideoRootInfo {
    const files = this.index.get()[r.id] ?? []
    const current = this.current.get(r.id) ?? null
    return {
      id: r.id,
      path: r.path,
      label: r.label,
      online: !!current,
      current,
      volume: r.volume,
      lastScan: r.lastScan,
      rules: r.rules,
      files: files.length,
      bytes: files.reduce((a, f) => a + f.size, 0),
      error: r.error,
    }
  }

  /** 등록한 폴더의 지금 경로를 찾는다. 새로 연결된 폴더 번호를 돌려준다. */
  locateAll(): { changed: boolean; arrived: string[] } {
    let changed = false
    const arrived: string[] = []
    for (const r of this.state.get().roots) {
      const p = locate(r.path, r.volume)
      const before = this.current.get(r.id)
      if (p !== before) {
        changed = true
        if (p && !before) arrived.push(r.id)
      }
      this.current.set(r.id, p)
    }
    return { changed, arrived }
  }

  /** dir을 품은 (연결된) 영상 폴더 */
  rootsContaining(dir: string): string[] {
    const abs = path.resolve(dir).toLowerCase()
    return this.state
      .get()
      .roots.filter((r) => {
        const base = this.current.get(r.id)
        return !!base && (path.resolve(base).toLowerCase() === abs || isInside(dir, base))
      })
      .map((r) => r.id)
  }

  root(id: string): StoredRoot {
    const r = this.state.get().roots.find((x) => x.id === id)
    if (!r) throw new Error('등록하지 않은 폴더입니다')
    return r
  }

  find(id: string): { file: VideoFile; root: StoredRoot; abs: string | null } {
    for (const [rootId, files] of Object.entries(this.index.get())) {
      const file = files.find((f) => f.id === id)
      if (file) {
        const root = this.root(rootId)
        const base = this.current.get(rootId)
        return { file, root, abs: base ? path.join(base, file.rel) : null }
      }
    }
    throw new Error('목록에 없는 파일입니다 (다시 훑어 보세요)')
  }

  /** 재생·폴더 열기에 쓸 전체 경로. 드라이브가 빠져 있으면 예외. */
  pathOf(id: string): string {
    const { root, abs } = this.find(id)
    if (!abs) throw new Error(`${root.label}이(가) 연결돼 있지 않습니다`)
    if (!fs.existsSync(abs)) throw new Error('파일이 없습니다 (옮겨졌으면 다시 훑어 보세요)')
    return abs
  }

  /** 목록의 파일 하나를 바꾼다 (경로가 바뀌면 번호도 바뀐다) */
  patchFile(rootId: string, oldId: string, patch: Partial<VideoFile>): void {
    this.touch(rootId)
    this.index.update((idx) => {
      const list = idx[rootId] ?? []
      return {
        ...idx,
        [rootId]: list.map((f) => {
          if (f.id !== oldId) return f
          const next = { ...f, ...patch }
          if (patch.rel) {
            next.id = fileId(rootId, patch.rel)
            next.name = path.basename(patch.rel)
          }
          return next
        }),
      }
    })
  }

  flush(): void {
    this.state.flush()
    this.index.flush()
    this.played.flush()
  }
}
