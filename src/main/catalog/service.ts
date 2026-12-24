// 작품 데이터 관리: 검색 워커 연결, 새 데이터 확인·받기·가져오기, 파일 교체.
import fs from 'node:fs'
import path from 'node:path'
import type { Worker } from 'node:worker_threads'
import { cleanText, findCodes, parseCode, parseRange } from '@shared/codes'
import { errText } from '@shared/errText'
import type { HideOptions } from '@shared/hideRules'
import { watchSummaryText } from '@shared/watchText'
import type {
  CatalogJob,
  CatalogStatus,
  CoStars,
  DumpInfo,
  EntityInfo,
  FollowKind,
  FollowNews,
  NameOverrides,
  RankDetail,
  SearchRequest,
  SearchResult,
  SeriesMap,
  SimilarDated,
  SimilarMode,
  SimilarWork,
  SuggestResult,
  TasteResult,
  TasteScore,
  TermImpact,
  TermKind,
  WatchReport,
  WorkDetail,
  WorkRuntime,
  WorkSummary,
} from '@shared/types'
import { logError } from '../appLog'
import type { JsonStore } from '../jsonStore'
import { RestartLimit, WorkerClient, type WorkerExit } from '../workerClient'
import { afterCheckFailed, afterCheckOk, autoCheckDue, type CatalogState } from './checkSchedule'
import { checkLatest, downloadDump, dumpDateFromName } from './dumpSource'
import { importDoneText } from './importSummary'
import type { FollowTarget, FollowTargetRow } from './query/followTargets'
import type { TasteRequest } from './query/taste'
import type { CoverRow, Paged } from './query/sql'
import type { TitleSource } from './query/titles'
import type { WatchFollow } from './query/watch'
import type { WorkTags } from './query/works'
import { compareWatch, WATCH_FOLLOW_DAYS, WATCH_FOLLOW_MAX, watchTargets, type WatchSnapshot, type WatchState } from './watch'
import { SCHEMA_VERSION } from './schema'
import type { CatalogMethods } from './workerMethods'

const COVER_CACHE = 50_000

/** 관심 작품: 보관함(즐겨찾기·확인·메모)·내 영상의 품번과 팔로우 대상 (index.ts가 기록에서 만든다) */
export interface WatchInterest {
  library: string[]
  owned: string[]
  follows: WatchFollow[]
}

export class CatalogService {
  private searchAlerts: { capture(): Promise<void>; refresh(): Promise<void> } | null = null
  setSearchAlerts(alerts: { capture(): Promise<void>; refresh(): Promise<void> }): void {
    this.searchAlerts = alerts
  }
  matchingCodes(req: SearchRequest, exclude: string[], japanese: string | null): Promise<string[]> {
    if (!this.ready) return Promise.reject(new Error('작품 데이터가 준비되지 않았습니다'))
    return this.query.request('matchingCodes', req, exclude, japanese)
  }
  private query: WorkerClient<CatalogMethods>
  /** 검색 워커를 스스로 죽은 뒤 다시 띄운 때 (1분에 3번까지) */
  private restarts = new RestartLimit()
  /** close()가 시작됨: 이제부터 검색 워커가 끝나도 다시 띄우지 않는다 */
  private closing = false
  /** 마지막으로 건 한글 이름 (워커를 다시 띄우면 다시 건다. 건 적 없으면 null) */
  private names: NameOverrides | null = null
  private ready = false
  private meta: Record<string, string> = {}
  private job: CatalogJob | null = null
  private abort: AbortController | null = null
  private importer: WorkerClient<CatalogMethods> | null = null
  private coverRows = new Map<number, CoverRow>()

  /** titlesFile: 번역한 한국어 제목 파일 (검색 워커가 읽기 전용으로 붙인다) */
  constructor(
    private dir: string,
    private createWorker: () => Worker,
    private state: JsonStore<CatalogState>,
    private emit: (s: CatalogStatus) => void,
    private titlesFile: string | null = null,
  ) {
    fs.mkdirSync(path.join(dir, 'dumps'), { recursive: true })
    this.query = this.spawnQuery()
  }

  private spawnQuery(): WorkerClient<CatalogMethods> {
    const client = new WorkerClient<CatalogMethods>(this.createWorker())
    client.onExit = (exit) => this.queryExited(client, exit)
    return client
  }

  /**
   * 검색 워커가 끝났다. 스스로 죽은 것이면 다시 띄우고 걸어 두었던 상태(한글 이름·내 영상 품번, 열려 있었으면 열기)를 다시 건다.
   * 다시 띄우는 동안 들어오는 요청은 새 워커로 간다 (워커는 요청을 받은 순서대로 처리하므로 위 상태 뒤에 처리된다).
   * 닫는 중이거나 terminate로 끈 것은 그대로 둔다. 한도에 걸리면 준비 전 기본값으로 돌아간다.
   */
  private queryExited(client: WorkerClient<CatalogMethods>, exit: WorkerExit): void {
    if (client !== this.query || exit.terminated || this.closing) return
    const fresh = this.restartQuery(exit.error)
    if (!fresh) {
      this.ready = false
      this.meta = {}
      this.changed()
    } else if (this.ready) void this.reopen(fresh)
  }

  /** 한도 안이면 검색 워커를 새로 띄워 이름·내 영상 품번을 건다. 띄우지 못하면 null (오류 기록). */
  private restartQuery(why: unknown): WorkerClient<CatalogMethods> | null {
    if (!this.restarts.take()) {
      logError('검색 워커를 더 띄우지 않습니다', why)
      return null
    }
    logError('검색 워커가 끝나 다시 띄웁니다', why)
    try {
      this.query = this.spawnQuery()
    } catch (e) {
      logError('검색 워커를 띄우지 못했습니다', e)
      return null
    }
    // 새 워커는 이것들을 모른다. 데이터 열기는 reopen이나 open()이 이어서 건다.
    if (this.names) void this.query.request('setNames', this.names).catch(() => {})
    if (this.ownedList.length) void this.query.request('setOwned', this.ownedList).catch(() => {})
    if (this.hide) void this.query.request('setHide', this.hide).catch(() => {})
    return this.query
  }

  /** 다시 띄운 워커에 데이터 열기를 다시 건다 (open()이 하는 워커 요청과 같다). 못 열면 준비 전 상태로 돌아간다. */
  private async reopen(client: WorkerClient<CatalogMethods>): Promise<void> {
    try {
      const meta = await client.request('open', this.dbFile, this.titlesFile)
      // 그새 또 죽어 다시 띄웠거나, 가져오기가 파일을 바꾸려고 닫았으면 그쪽이 이어 한다
      if (client !== this.query || !this.ready) return
      if (!usable(meta)) {
        await client.request('close')
        throw new Error('작품 데이터를 쓸 수 없는 상태입니다')
      }
      this.meta = meta
    } catch (e) {
      if (client !== this.query || !this.ready) return
      logError('작품 데이터를 다시 열지 못했습니다', e)
      this.ready = false
      this.meta = {}
      this.changed()
    }
  }

  get dbFile(): string {
    return path.join(this.dir, 'catalog.db')
  }

  get isReady(): boolean {
    return this.ready
  }

  get busy(): boolean {
    return !!this.job && !['done', 'error', 'canceled'].includes(this.job.phase)
  }

  status(): CatalogStatus {
    let dbBytes = 0
    try {
      dbBytes = fs.statSync(this.dbFile).size
    } catch {
      dbBytes = 0
    }
    const s = this.state.get()
    const dumpDate = this.meta.dump_date || null
    return {
      ready: this.ready,
      works: Number(this.meta.works ?? 0),
      actresses: Number(this.meta.actresses ?? 0),
      dumpDate,
      importedAt: this.meta.imported_at ? Number(this.meta.imported_at) : null,
      dbBytes,
      job: this.job,
      latest: s.latest,
      lastCheck: s.lastCheck,
      updateAvailable: !!(s.latest?.date && (!dumpDate || s.latest.date > dumpDate)),
    }
  }

  private changed(): void {
    this.emit(this.status())
  }

  private setJob(job: CatalogJob | null): void {
    this.job = job
    this.changed()
  }

  async open(): Promise<void> {
    this.ready = false
    this.meta = {}
    this.coverRows.clear()
    // 한도에 걸려 멈춘 검색 워커는 데이터를 다시 열 때 (가져온 뒤 등) 한도가 허락하면 다시 띄운다
    if (this.query.exit && !this.query.exit.terminated && !this.closing) this.restartQuery(this.query.exit.error)
    // 지난번에 바꾸다 멈춘 파일 정리
    const next = path.join(this.dir, 'catalog.next.db')
    const old = path.join(this.dir, 'catalog.old.db')
    if (!fs.existsSync(this.dbFile) && fs.existsSync(old)) fs.renameSync(old, this.dbFile)
    for (const f of [next, `${next}.staging`, old]) fs.rmSync(f, { force: true })
    if (fs.existsSync(this.dbFile)) await this.openOnQuery()
    this.changed()
  }

  /**
   * 지금의 검색 워커에 데이터 열기를 건다. 기다리는 사이 그 워커가 스스로 죽어 queryExited가 새 워커로 바꿨으면 (열기는 아직
   * 준비 전이라 reopen이 하지 않는다) 새 워커로 다시 건다. 답이 온 직후 바뀐 것도 같다 (답은 죽은 워커가 연 것이라 쓸 수 없다).
   * 되풀이는 RestartLimit이 막는다: 한도에 걸려 못 띄우면 this.query는 죽은 그대로라 멈추고, 닫는 중이어도 멈춘다.
   */
  private async openOnQuery(): Promise<void> {
    for (;;) {
      const client = this.query
      try {
        const meta = await client.request('open', this.dbFile, this.titlesFile)
        if (client !== this.query) {
          if (this.closing) return
          continue
        }
        if (usable(meta)) {
          this.meta = meta
          this.ready = true
        } else await client.request('close')
        return
      } catch (e) {
        if (client !== this.query && !this.closing) continue
        logError('작품 데이터를 열지 못했습니다', e)
        return
      }
    }
  }

  // ---------- 검색 ----------

  private ownedKey = ''
  /** 마지막으로 보낸 내 영상 품번 (워커를 다시 띄우면 다시 보낸다) */
  private ownedList: string[] = []
  /** 내 영상의 품번 (가진 작품만·없는 작품만 검색, 머리말의 보유 수). 바뀌었을 때만 워커에 보낸다. */
  setOwned(codes: string[]): Promise<void> {
    const list = [...new Set(codes)].sort()
    const key = list.join(',')
    if (key === this.ownedKey) return Promise.resolve()
    this.ownedKey = key
    this.ownedList = list
    return this.query.request('setOwned', list)
  }

  /** 마지막으로 건 가리기 설정 (워커를 다시 띄우면 다시 건다) */
  private hide: HideOptions | null = null
  /** 가리기 설정 (설정에서 읽어 건다. 검색·추천·비슷한 작품·팔로우 소식에 쓰인다) */
  setHide(o: HideOptions): Promise<void> {
    this.hide = o
    return this.query.request('setHide', o)
  }
  private keepCovers(rows: CoverRow[]): void {
    for (const r of rows) {
      this.coverRows.delete(r[0])
      this.coverRows.set(r[0], r)
    }
    while (this.coverRows.size > COVER_CACHE) this.coverRows.delete(this.coverRows.keys().next().value as number)
  }

  /** 작품 데이터가 없으면 fallback(). 있으면 검색 워커에 묻고(ask) 함께 온 표지 주소를 기억해 둔다 (cover()가 다시 묻지 않게). */
  private async paged<T, F>(fallback: () => F, ask: () => Promise<Paged<T> | null>): Promise<T | F> {
    if (!this.ready) return fallback()
    const r = await ask()
    if (!r) return fallback()
    this.keepCovers(r.covers)
    return r.value
  }

  async search(req: SearchRequest, exclude: string[], japanese: string | null = null, taste?: TasteRequest): Promise<SearchResult> {
    return this.paged(
      () => codesOnly(req),
      () => this.query.request('search', req, exclude, japanese, taste),
    )
  }

  async suggest(text: string): Promise<SuggestResult> {
    if (!this.ready) {
      const t = cleanText(text).trim()
      const code = /\d/.test(t) ? parseCode(t) : null
      const items: SuggestResult['items'] = code ? [{ kind: 'code', label: code.code, sub: '표지 찾기', value: code.code }] : []
      return { items, best: items.length ? 0 : -1 }
    }
    return this.query.request('suggest', text)
  }

  async detail(id: number): Promise<WorkDetail | null> {
    return this.paged(
      () => null,
      () => this.query.request('detail', id),
    )
  }

  /** 뷰어 아래의 비슷한 작품 (작품 데이터가 없으면 빈 목록) */
  async similar(id: number, mode: SimilarMode): Promise<SimilarWork[]> {
    return this.paged(
      () => [],
      () => this.query.request('similar', id, mode),
    )
  }

  /** 비슷한 작품의 한 기준을 발매일순으로 (작품 데이터가 없으면 빈 목록) */
  async similarDated(id: number, mode: SimilarMode, order: 'new' | 'old', offset?: number): Promise<SimilarDated> {
    return this.paged(
      () => ({ total: 0, index: -1, offset: 0, items: [] }),
      () => this.query.request('similarDated', id, mode, order, offset),
    )
  }

  /** 시리즈 수집 지도 (작품 데이터가 없으면 null) */
  async seriesMap(seriesId: number): Promise<SeriesMap | null> {
    return this.ready ? this.query.request('seriesMap', seriesId) : null
  }

  /** 제작 규모 점수 내역 (작품 데이터가 없으면 null) */
  async rankDetail(id: number): Promise<RankDetail | null> {
    return this.ready ? this.query.request('rankDetail', id) : null
  }

  /** 같이 나온 배우 (작품 데이터가 없으면 null) */
  async coStars(actressId: number): Promise<CoStars | null> {
    return this.ready ? this.query.request('coStars', actressId) : null
  }

  /** 내 취향 추천 (작품 데이터가 없으면 null) */
  async taste(req: TasteRequest): Promise<TasteResult | null> {
    return this.paged(
      () => null,
      () => this.query.request('taste', req),
    )
  }

  async tasteScore(req: TasteRequest, id: number): Promise<TasteScore | null> {
    return this.ready ? this.query.request('tasteScore', req, id) : null
  }

  /** 오늘 뒤에 발매될 작품의 품번 (새 작품을 봤다고 남길 때, 작품 데이터가 없으면 null) */
  async upcomingCodes(today: string): Promise<string[] | null> {
    return this.ready ? this.query.request('upcomingCodes', today) : null
  }

  // ---------- 팔로우 (작품 데이터가 없으면 null·빈 목록) ----------

  async followState(list: FollowTarget[]): Promise<FollowTargetRow[] | null> {
    return this.ready ? this.query.request('followState', list) : null
  }

  async followNews(list: FollowTarget[]): Promise<FollowNews[]> {
    if (this.ready && !list.length) return []
    return this.paged(
      () => [],
      () => this.query.request('followNews', list),
    )
  }

  async followSeen(ids: number[], today: string, kind?: FollowKind): Promise<FollowTarget[] | null> {
    return this.ready ? this.query.request('followSeen', ids, today, kind) : null
  }

  /** 팔로우한 배우들의 작품 모두의 품번, 발매일 최신 순 (제목 미리 번역, 작품 데이터가 없으면 빈 목록) */
  async followActressCodes(ids: number[]): Promise<string[]> {
    return this.ready && ids.length ? this.query.request('followActressCodes', ids) : []
  }

  async entity(kind: TermKind, id: number): Promise<EntityInfo | null> {
    return this.ready ? this.query.request('entity', kind, id) : null
  }

  /** 품번 목록의 요약. 데이터에 없는 품번도 자리를 채운다. */
  async byCodes(codes: string[]): Promise<WorkSummary[]> {
    const found = this.ready ? await this.query.request('byCodes', codes) : { value: [], covers: [] }
    this.keepCovers(found.covers)
    const map = new Map(found.value.map((s) => [s.code, s]))
    return codes.map((code) => map.get(code) ?? { id: null, code, cid: null, titleJa: null, titleEn: null, titleKo: null, date: null, actresses: [] })
  }

  async relatedCodes(codes: string[]): Promise<Record<string, string[]>> {
    return this.ready && codes.length ? this.query.request('relatedCodes', codes) : Object.fromEntries(codes.map((c) => [c, [c]]))
  }

  /** 품번 목록의 수록 시간 (내 영상의 길이 검사, 읽기만). 데이터를 열기 전이면 null (화면이 "없음"으로 기억하지 않게) */
  async runtimes(codes: string[]): Promise<WorkRuntime[] | null> {
    return this.ready ? this.query.request('runtimes', codes) : null
  }

  /** 품번 목록의 배우·장르 (재생 통계의 최근 관심 변화, 읽기만). 데이터를 열기 전이면 null */
  async workTags(codes: string[]): Promise<WorkTags | null> {
    return this.ready ? this.query.request('workTags', codes) : null
  }

  async cover(id: number): Promise<CoverRow | null> {
    const hit = this.coverRows.get(id)
    if (hit) return hit
    if (!this.ready) return null
    const rows = await this.query.request('covers', [id])
    this.keepCovers(rows)
    return rows[0] ?? null
  }

  async prefixSamples(prefix: string): Promise<{ num: number; urls: string[] }[]> {
    return this.ready ? this.query.request('prefixSamples', prefix) : []
  }

  async idByCode(code: string): Promise<number | null> {
    return this.ready ? this.query.request('idByCode', code) : null
  }

  /** 사용자가 고친 한글 이름 (검색에 쓴다) */
  async setNames(map: NameOverrides): Promise<void> {
    this.names = map
    await this.query.request('setNames', map).catch(() => {})
  }

  // ---------- 제목 번역 ----------

  async titleSources(codes: string[], all = false): Promise<{ todo: TitleSource[]; done: { code: string; ko: string | null }[] }> {
    return this.ready ? this.query.request('titleSources', codes, all) : { todo: [], done: [] }
  }

  /** 용어 변경 영향: 원문마다 이미 번역해 둔 작품 (읽기만). 데이터·번역 제목 파일이 없으면 null */
  async termImpact(sources: string[], limit: number): Promise<TermImpact[] | null> {
    return this.ready && sources.length ? this.query.request('termImpact', sources, limit) : null
  }

  // ---------- 새 데이터 ----------

  /**
   * 목록 페이지를 한 번 읽어 최신 덤프를 확인한다. quiet는 켤 때의 자동 확인(autoCheck) 하나뿐이다: 화면에 진행·오류를 띄우지 않는다.
   * 성공하면 그때부터 다시 한 달, 실패하면 하루 뒤 켤 때 한 번 다시 묻는다 (때는 checkSchedule.ts).
   */
  async check(quiet = false): Promise<DumpInfo> {
    if (!quiet) this.setJob({ phase: 'check', bytes: 0, total: 0, message: '새 데이터 확인 중', startedAt: Date.now() })
    try {
      const latest = await checkLatest()
      this.state.set(afterCheckOk(this.state.get(), latest, Date.now()))
      if (!quiet) this.setJob(null)
      else this.changed()
      return latest
    } catch (e) {
      logError('작품 데이터 목록 확인 실패', e)
      this.state.set(afterCheckFailed(this.state.get(), Date.now(), quiet))
      if (!quiet) this.setJob({ phase: 'error', bytes: 0, total: 0, message: `확인하지 못했습니다: ${errText(e)}`, startedAt: Date.now() })
      throw e
    }
  }

  /** 앱을 켤 때: 지난 확인에서 한 달이 지났거나, 실패한 확인을 다시 물을 때(하루 뒤)가 되었으면 조용히 한 번 확인 */
  async autoCheck(): Promise<void> {
    if (this.busy || !autoCheckDue(this.state.get(), Date.now())) return
    await this.check(true).catch(() => {})
  }

  /** 최신 덤프를 받아 가져온다. 이미 최신이면 아무것도 하지 않는다 (force면 다시). */
  async update(force = false): Promise<void> {
    if (this.busy) throw new Error('이미 작업 중입니다')
    const latest = await this.check()
    const current = this.meta.dump_date || null
    if (!force && this.ready && latest.date && current && latest.date <= current) {
      this.setJob({ phase: 'done', bytes: 0, total: 0, message: `이미 최신 데이터입니다 (${current})`, startedAt: Date.now() })
      return
    }
    this.abort = new AbortController()
    const started = Date.now()
    const name = latest.date ? `r18dotdev_dump_${latest.date}.sql.gz` : 'r18dotdev_dump_latest.sql.gz'
    const file = path.join(this.dir, 'dumps', name)
    try {
      if (!fs.existsSync(file)) {
        this.setJob({ phase: 'download', bytes: 0, total: 0, message: '작품 데이터 받는 중', startedAt: started })
        await downloadDump(
          latest.url,
          file,
          (bytes, total) => this.setJob({ phase: 'download', bytes, total, message: '작품 데이터 받는 중', startedAt: started }),
          this.abort.signal,
        )
      }
      await this.runImport(file, latest.date ?? dumpDateFromName(name), started)
      // 예전 덤프 파일은 지운다 (최신 하나만 남겨 다시 가져올 때 쓴다).
      for (const f of fs.readdirSync(path.join(this.dir, 'dumps'))) {
        if (f !== name && f !== `${name}.part`) fs.rmSync(path.join(this.dir, 'dumps', f), { force: true })
      }
    } catch (e) {
      this.finishWithError(e, started)
    } finally {
      this.abort = null
    }
  }

  /** 이미 받은 덤프 파일에서 가져오기 */
  async importFile(file: string): Promise<void> {
    if (this.busy) throw new Error('이미 작업 중입니다')
    const started = Date.now()
    this.abort = new AbortController()
    try {
      // 파일 이름에 날짜가 없으면 덤프 안의 기록 시각으로 정한다 (importer).
      await this.runImport(file, dumpDateFromName(path.basename(file)), started)
    } catch (e) {
      this.finishWithError(e, started)
    } finally {
      this.abort = null
    }
  }

  private finishWithError(e: unknown, started: number): void {
    const canceled = (e as { canceled?: boolean }).canceled || this.abort?.signal.aborted
    if (!canceled) logError(`작품 데이터 작업 실패 (${this.job?.phase ?? 'unknown'})`, e)
    this.setJob({ phase: canceled ? 'canceled' : 'error', bytes: 0, total: 0, message: canceled ? '취소했습니다' : errText(e), startedAt: started })
  }

  private async runImport(source: string, date: string | null, started: number): Promise<void> {
    const total = fs.statSync(source).size
    const next = path.join(this.dir, 'catalog.next.db')
    this.setJob({ phase: 'import', bytes: 0, total, message: '데이터 읽는 중', startedAt: started })
    this.importer = new WorkerClient<CatalogMethods>(this.createWorker())
    this.importer.onProgress = (p) => {
      const pr = p as { phase: 'import' | 'index'; bytes: number; total: number; message: string }
      this.setJob({ phase: pr.phase, bytes: pr.phase === 'index' ? pr.bytes : pr.bytes, total: pr.phase === 'index' ? 18 : pr.total, message: pr.message, startedAt: started })
    }
    const onAbort = () => void this.importer?.request('cancelImport').catch(() => {})
    this.abort?.signal.addEventListener('abort', onAbort, { once: true })
    try {
      await this.importer.request('import', source, next, date)
    } finally {
      this.abort?.signal.removeEventListener('abort', onAbort)
      await this.importer.terminate().catch(() => 0)
      this.importer = null
    }
    // 검색 워커가 파일을 놓아야 이름을 바꿀 수 있다. 바꾸는 동안은 품번 검색만 된다.
    this.setJob({ phase: 'swap', bytes: 0, total: 0, message: '새 데이터로 바꾸는 중', startedAt: started })
    // 바꾸기 전의 관심 작품 사본 (지금 데이터가 열려 있을 때만. 못 떠도 업데이트는 한다)
    const watched = await this.watchBefore()
    await this.searchAlerts?.capture().catch((e) => logError('검색 알림 기준 확인 실패', e))
    // 바꾸기 전의 작품 수 (끝난 글에서 얼마나 늘었는지 보인다. 열려 있던 데이터가 없었으면 0)
    const before = this.ready ? Number(this.meta.works ?? 0) : 0
    this.ready = false
    await this.query.request('close').catch(() => {})
    let report: WatchReport | null = null
    try {
      const old = path.join(this.dir, 'catalog.old.db')
      if (fs.existsSync(this.dbFile)) fs.renameSync(this.dbFile, old)
      fs.renameSync(next, this.dbFile)
      fs.rmSync(old, { force: true })
    } finally {
      // 이름을 못 바꿨어도 (백신이 파일을 잡고 있는 등) 원래 데이터를 다시 연다.
      await this.open()
      // 바꿨으면 같은 품번을 새 데이터에서 견준다 (못 바꿨으면 데이터가 그대로라 사본만 버리고 결과는 그대로 둔다)
      if (watched) report = await this.watchAfter(watched)
      await this.searchAlerts?.refresh().catch((e) => logError('검색 알림 확인 실패', e))
    }
    const secs = Math.round((Date.now() - started) / 1000)
    // 팔로우의 새 작품과 따로 알린다: "관심 작품 정보 변경: 발매일 변경 2 · 배우 정보 보완 1"
    const changed = report?.works.length ? ` 관심 작품 정보 변경: ${watchSummaryText(report.works)} (보관함 › 정보 변경).` : ''
    this.setJob({
      phase: 'done',
      bytes: 0,
      total: 0,
      message: importDoneText({ works: Number(this.meta.works ?? 0), before, dumpDate: this.meta.dump_date || null, secs }) + changed,
      startedAt: started,
    })
  }

  // ---------- 관심 작품 정보 변경 ----------

  /** 사본·결과 기록과 관심 작품 고르기 (index.ts가 건다. 걸지 않으면 하지 않는다) */
  private watch: { store: JsonStore<WatchState>; interest: () => WatchInterest } | null = null

  setWatch(store: JsonStore<WatchState>, interest: () => WatchInterest): void {
    this.watch = { store, interest }
  }

  /** 마지막 업데이트에서 바뀐 관심 작품 (견준 적 없으면 null) */
  watchReport(): WatchReport | null {
    return this.watch?.store.get().report ?? null
  }

  /** 소유자가 확인함 */
  markWatchSeen(): WatchReport | null {
    const w = this.watch
    const report = w?.store.get().report
    if (!w || !report) return null
    if (!report.seen) w.store.set({ ...w.store.get(), report: { ...report, seen: true } })
    return w.store.get().report
  }

  /** 지금 데이터에서 관심 작품의 사본을 떠 파일에도 둔다 (바꾸다 꺼져도 다음에 켤 때 견주게). 못 뜨면 null */
  private async watchBefore(): Promise<WatchSnapshot | null> {
    const w = this.watch
    if (!w || !this.ready) return null
    try {
      const interest = w.interest()
      const since = new Date(Date.now() - WATCH_FOLLOW_DAYS * 24 * 3600_000).toISOString().slice(0, 10)
      const follow = interest.follows.length ? await this.query.request('watchFollowCodes', interest.follows, since, WATCH_FOLLOW_MAX) : []
      const targets = watchTargets({ library: interest.library, owned: interest.owned, follow })
      const items = targets.size ? await this.query.request('watchSnapshot', [...targets.keys()]) : []
      const snapshot: WatchSnapshot = {
        importedAt: this.meta.imported_at ?? null,
        dumpDate: this.meta.dump_date || null,
        items,
        why: Object.fromEntries(items.map((i) => [i.code, targets.get(i.code) ?? []])),
      }
      w.store.set({ ...w.store.get(), before: snapshot })
      w.store.flush()
      return snapshot
    } catch (e) {
      logError('관심 작품 정보의 사본을 뜨지 못했습니다 (업데이트는 그대로 합니다)', e)
      return null
    }
  }

  /**
   * 바꾼 뒤 같은 품번의 사본과 견주어 결과를 남긴다. 지금 데이터가 사본을 뜬 데이터 그대로면(바꾸지 못함) 사본만 버리고 결과는 그대로 둔다.
   * 데이터를 열지 못했거나 견주다 실패하면 사본을 남겨 다음에 켤 때(recoverWatch) 다시 견준다. 절대 예외를 던지지 않는다.
   */
  private async watchAfter(before: WatchSnapshot): Promise<WatchReport | null> {
    const w = this.watch
    if (!w || !this.ready) return null
    try {
      if ((this.meta.imported_at ?? null) === before.importedAt) {
        w.store.set({ ...w.store.get(), before: null })
        return null
      }
      const after = await this.query.request(
        'watchSnapshot',
        before.items.map((i) => i.code),
      )
      const report = compareWatch(before, after, Date.now(), this.meta.dump_date || null)
      w.store.set({ before: null, report })
      return report
    } catch (e) {
      logError('관심 작품 정보를 견주지 못했습니다', e)
      return null
    }
  }

  /** 켤 때: 바꾸다 꺼져 사본만 남았으면 지금 데이터와 견준다 (데이터가 그대로면 사본만 버린다) */
  async recoverWatch(): Promise<void> {
    const before = this.watch?.store.get().before
    if (before) await this.watchAfter(before)
  }

  cancel(): void {
    this.abort?.abort()
  }

  async close(): Promise<void> {
    this.closing = true
    this.abort?.abort()
    await this.importer?.terminate().catch(() => 0)
    await this.query.request('close').catch(() => {})
    await this.query.terminate().catch(() => 0)
  }
}

/** 워커가 연 데이터가 지금 앱이 쓸 수 있는 모양인지 (판이 맞고 작품이 있음) */
function usable(meta: Record<string, string>): boolean {
  return Number(meta.schema_version) === SCHEMA_VERSION && Number(meta.works) > 0
}

/** 작품 데이터가 없을 때: 품번·범위만 표지로 보여준다. */
export function codesOnly(req: SearchRequest): SearchResult {
  const text = cleanText(req.text).trim()
  const range = parseRange(text)
  let codes = range ? range.codes : findCodes(text)
  if (!codes.length) {
    const one = /\d/.test(text) && !/\s/.test(text) ? parseCode(text) : null
    if (one) codes = [one.code]
  }
  if (range && (req.sort === 'date' || req.sort === 'code-desc')) codes = [...codes].reverse()
  const perPage = Math.max(1, req.perPage)
  const page = Math.max(1, req.page)
  const items: WorkSummary[] = codes
    .slice((page - 1) * perPage, page * perPage)
    .map((code) => ({ id: null, code, cid: null, titleJa: null, titleEn: null, titleKo: null, date: null, actresses: [] }))
  return {
    mode: range ? 'range' : 'codes',
    items,
    total: codes.length,
    page,
    perPage,
    missing: codes.length,
    header: null,
    label: range ? `${range.prefix} ${range.from}~${range.to}` : codes.length === 1 ? codes[0] : codes.length ? `품번 ${codes.length}개` : '',
    notice: null,
    catalogReady: false,
  }
}
