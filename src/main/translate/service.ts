// 제목 번역 작업: 화면에 보이는 것만 번역한다 (미리 번역하지 않는다). 다만 "내 영상"에 파일이 있는 작품과 팔로우한 배우의
// 작품은 미리 번역해 둔다 (소유자 허용).
//   1. 뷰어에 연 작품 (다음 두 작품까지) → 2. 화면에 들어온 카드 (스크롤해서 새로 보이면 그것으로 바뀐다)
//   3. 화면 요청이 없을 때 "내 영상" 작품 (약 1,700편, 몇 분이면 끝난다)
//   4. 가장 나중에 팔로우한 배우의 작품 모두 (발매일 최신 순. 배우 한 명이 수천 편일 수 있어 원제는 차례가 오면 나눠 읽는다)
// 결과는 TitleStore에 쌓여 다시 볼 때는 바로 나온다. 같은 원제는 한 번만 번역한다.
// 한글 제목 검색어는 먼저 일본어로 한 번 번역한다 (소유자 허용). 검색 캐시·로그는 search.ts가 맡는다.
// 할 일이 없으면 몇 분 뒤 번역 서버를 꺼서 GPU 메모리를 비운다.
// 자막 만들기(AutoSubtitle)가 그래픽 카드를 쓰는 동안은 서버를 켜지 않고 쉰다 (화면 요청은 남겨 두었다가 끝나면 이어서 한다).
import { errText } from '@shared/errText'
import { cleanTranslation, kanaTitle, needsTranslation, prepareTitle, TERMS, titleHash, TRANSLATE_PROMPT } from '@shared/titleKo'
import type { Settings, TitleKo, TranslateStatus } from '@shared/types'
import { mergeTerms, type UserTerm } from '@shared/userTerms'
import { cleanJapaneseQuery, SEARCH_TRANSLATE_PROMPT } from '@shared/titleSearch'
import type { TitleSource } from '../catalog/query/titles'
import { findTools, killOrphan, LlamaServer, type ServerPaths } from './server'
import type { TitleHow, TitleStore } from './store'

export interface TitleCatalog {
  readonly isReady: boolean
  titleSources(codes: string[], all?: boolean): Promise<{ todo: TitleSource[]; done: TitleKo[] }>
}

export type TitlePriority = 'viewer' | 'visible'

/** 번역 서버에서 쓰는 것 (검증에서는 가짜 서버를 넣는다) */
export type ModelServer = Pick<LlamaServer, 'state' | 'error' | 'slots' | 'start' | 'stop' | 'complete'>

/** 미리 번역(화면 요청이 없을 때): 내 영상 작품, 그다음 팔로우한 배우의 작품 */
type Background = 'owned' | 'followed'

/** 미리 번역할 품번 중 번역할 것(T: 남길 모양)과, 제목이 있는 작품 수 */
interface Sources<T> {
  todo: T[]
  total: number
}

/** 미리 번역할 원제를 한 번에 읽는 수 (작품 데이터 워커에 한 번 묻는 양) */
const SOURCE_CHUNK = 300

interface Task {
  src: TitleSource
  from: TitlePriority | Background
  /** 다시 번역: 같은 원제의 예전 결과를 쓰지 않고 모델로 새로 (다른 난수로) */
  force?: boolean
}

interface Result {
  h: number
  ko: string | null
  how: TitleHow
}

interface SearchTask {
  text: string
  resolve(japanese: string | null): void
}

/** 자막 만들기 때문에 쉬는 동안의 상태 글 */
export const HOLD_MESSAGE = '자막 만드는 중이라 번역을 쉽니다 (AutoSubtitle 작업이 끝나면 이어서 합니다)'
/** 쉬는 동안(또는 서버가 켜져 있는 동안) 자막 만들기가 시작·끝났는지 다시 보는 간격 */
const HOLD_RECHECK_MS = 15_000

export class TranslateService {
  private server: ModelServer | null = null
  private tools: ServerPaths | null
  private urgent: Task[] = []
  private visible: Task[] = []
  /** "내 영상" 작품 중 아직 번역하지 않은 것 */
  private owned: Task[] = []
  private ownedCodes: string[] = []
  private ownedKey = ''
  private ownedTotal = 0
  /**
   * 팔로우한 배우의 작품 중 아직 번역하지 않은 것 (내 영상 다음). 수만 편일 수 있어 품번만 들고 있다가(followedTodo)
   * 차례가 오면 SOURCE_CHUNK편씩 원제를 읽어 followed에 채운다.
   */
  private followed: Task[] = []
  private followedTodo: string[] = []
  private followedCodes: string[] = []
  private followedKey = ''
  private followedTotal = 0
  /** 팔로우 목록을 다시 셀 때마다 늘린다 (그 전에 시작한 원제 읽기는 버린다) */
  private followedGen = 0
  /** 다음 몫의 원제를 읽는 중 */
  private followedFilling = false
  /** 원제를 읽지 못해 팔로우 미리 번역을 멈춤 (다시 셀 때·다시 시도에서 풀린다) */
  private followedFailed = false
  private inflight = new Map<string, Task>()
  /** 이번에 번역을 마친 품번 (내 영상 대기열에 남은 것을 건너뛰려고) */
  private doneCodes = new Set<string>()
  /** 같은 원제를 동시에 두 번 번역하지 않게 */
  private sameTitle = new Map<number, Promise<Result>>()
  /** 번역하는 동안 사용자가 직접 고친 품번 (끝난 번역으로 덮어쓰지 않는다) */
  private editedWhileRunning = new Set<string>()
  /** "다시 번역"을 누르고 결과를 기다리는 화면 */
  private waiters = new Map<string, { resolve(ko: string): void; reject(e: Error): void }[]>()
  private active = 0
  /** 검색어 번역은 화면에서 요청한 한 번의 일이다. 제목 번역과 같은 서버·동시 작업 한도를 쓴다. */
  private searchQueue: SearchTask[] = []
  private searchWaiters = new Set<SearchTask>()
  private idleTimer: NodeJS.Timeout | null = null
  /** 저장해 둔 번역 수 */
  private count = 0
  private finished: number[] = []
  private message = ''
  private failStreak = 0
  /** 연속으로 실패해 멈춤. 사용자가 다시 시도하거나 설정을 바꾸면 풀린다. */
  private halted = false
  /** "번역 서버 지금 끄기"를 누름: 미리 번역(내 영상·팔로우)은 앱을 다시 켤 때까지 쉰다 (화면 요청은 다시 서버를 켠다) */
  private ownedPaused = false
  /** 서버를 일부러 끈 횟수. 그때 진행 중이던 번역의 실패는 실패로 세지 않는다. */
  private stopEpoch = 0
  private out: TitleKo[] = []
  private outTimer: NodeJS.Timeout | null = null
  private statusTimer: NodeJS.Timeout | null = null
  private closed = false
  /** 자막 만들기(AutoSubtitle)가 그래픽 카드를 쓰는 중이라 쉼 */
  private held = false
  /** 자막 만들기로 보낸 뒤 AutoSubtitle이 작업 중 표시를 남길 때까지 쉬는 시각 */
  private holdUntil = 0
  private holdTimer: NodeJS.Timeout | null = null

  constructor(
    private deps: {
      store: TitleStore
      catalog: TitleCatalog
      settings: () => Settings
      /** 내 용어집 (고정 용어 표에 합쳐 모델에 보낼 원문에 바꿔 넣는다) */
      userTerms?: () => readonly UserTerm[]
      toolsDir: string
      /** Ollama 모델 폴더 (번역 모델을 다른 프로그램과 같이 쓴다). null이면 tools\models만 본다 */
      ollamaDir?: string | null
      cacheDir: string
      pidFile: string
      emitStatus(s: TranslateStatus): void
      emitTitles(list: TitleKo[]): void
      /** 검증용: 도구 위치와 번역 서버를 바꿔 넣는다 */
      tools?: ServerPaths
      createServer?: (slots: number, onState: () => void) => ModelServer
      /** 자막 만들기(AutoSubtitle)가 그래픽 카드를 쓰는 중이면 true (그동안 서버를 켜지 않는다) */
      gpuHold?: () => boolean
      /** 검증용: 쉬는 동안 다시 보는 간격 */
      holdRecheckMs?: number
    },
  ) {
    this.tools = deps.tools ?? findTools(deps.toolsDir, deps.ollamaDir ?? null)
    this.count = deps.store.count()
  }

  /** 앱을 켤 때: 지난번에 남은 서버가 있으면 끈다. */
  async init(): Promise<void> {
    await killOrphan(this.deps.pidFile)
    this.changed()
  }

  // ---------- 상태 ----------

  status(): TranslateStatus {
    const s = this.deps.settings()
    const now = Date.now()
    this.finished = this.finished.filter((t) => now - t < 60_000)
    const since = this.finished.length ? Math.max(5, (now - this.finished[0]) / 1000) : 60
    let message = this.message
    if (!this.tools) message = '번역 도구가 없습니다: CoverViewer\\tools\\llama\\llama-server.exe와 로컬 번역 모델(tools\\models\\*.gguf)이 필요합니다'
    else if (this.server?.state === 'error' && !message) message = this.server.error
    return {
      enabled: s.translateEnabled,
      server: this.server?.state ?? 'off',
      count: this.count,
      rate: this.finished.length / since,
      pending: this.searchWaiters.size + this.urgent.length + this.visible.length + [...this.inflight.values()].filter((t) => t.from !== 'owned' && t.from !== 'followed').length,
      owned: { total: this.ownedTotal, left: this.ownedLeft(), paused: this.ownedPaused },
      followed: { total: this.followedTotal, left: this.followedTodo.length + this.followed.length + this.running('followed') },
      message,
      model: this.tools ? this.tools.name : null,
      held: this.held,
    }
  }

  private changed(): void {
    if (this.statusTimer || this.closed) return
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null
      this.deps.emitStatus(this.status())
    }, 500)
  }

  private emit(list: TitleKo[]): void {
    this.out.push(...list)
    if (!this.outTimer)
      this.outTimer = setTimeout(() => {
        this.outTimer = null
        this.deps.emitTitles(this.out.splice(0))
      }, 250)
  }

  private ownedLeft(): number {
    return this.owned.length + this.running('owned')
  }

  /** 지금 번역 중인 미리 번역 수 */
  private running(from: Background): number {
    let n = 0
    for (const t of this.inflight.values()) if (t.from === from) n++
    return n
  }

  // ---------- 내 영상 ----------

  /**
   * "내 영상"에 파일이 있는 작품의 품번. 영상 목록은 훑거나 품번을 고칠 때마다 통째로 오므로
   * 품번 모음이 바뀌었을 때만 다시 계산한다.
   */
  setOwned(codes: string[]): void {
    const uniq = [...new Set(codes)].sort()
    const key = uniq.join(',')
    if (key === this.ownedKey) return
    this.ownedKey = key
    this.ownedCodes = uniq
    void this.loadOwned()
  }

  /** 작품 데이터를 새로 넣었을 때 (원제가 바뀐 작품이 있을 수 있다). 팔로우 미리 번역도 다시 센다 */
  refreshOwned(): void {
    void this.loadOwned()
    void this.loadFollowed()
  }

  /**
   * 미리 번역할 품번의 원제를 SOURCE_CHUNK개씩 읽어 번역할 것을 keep 모양으로 남긴다.
   * 그사이 새 목록이 왔으면(stale) null: 그쪽에 맡긴다
   */
  private async readSources<T>(codes: string[], stale: () => boolean, keep: (s: TitleSource) => T): Promise<Sources<T> | null> {
    this.deps.store.flush()
    const todo: T[] = []
    let total = 0
    for (let i = 0; i < codes.length; i += SOURCE_CHUNK) {
      const r = await this.deps.catalog.titleSources(codes.slice(i, i + SOURCE_CHUNK))
      if (stale()) return null
      total += r.todo.length + r.done.length
      for (const s of r.todo) todo.push(keep(s))
    }
    return { todo, total }
  }

  private async loadOwned(): Promise<void> {
    const s = this.deps.settings()
    const key = this.ownedKey
    if (!s.translateEnabled || !s.translateOwned || !this.deps.catalog.isReady || !this.ownedCodes.length) {
      this.owned = []
      this.changed()
      return
    }
    let r: Sources<TitleSource> | null
    try {
      r = await this.readSources(
        this.ownedCodes,
        () => key !== this.ownedKey,
        (src) => src,
      )
    } catch (e) {
      this.message = `내 영상 제목을 가져오지 못했습니다: ${errText(e)}`
      this.changed()
      return
    }
    if (!r) return
    this.ownedTotal = r.total
    this.owned = r.todo.filter((t) => !this.inflight.has(t.code)).map((src): Task => ({ src, from: 'owned' }))
    this.pump()
    this.changed()
  }

  // ---------- 팔로우한 배우 ----------

  /**
   * 팔로우한 배우의 작품 품번 (발매일 최신 순, main이 팔로우가 바뀌거나 작품 데이터를 새로 넣을 때 보낸다).
   * 품번 모음이 바뀌었을 때만 다시 센다.
   */
  setFollowed(codes: string[]): void {
    const uniq = [...new Set(codes)]
    const key = uniq.join(',')
    if (key === this.followedKey) return
    this.followedKey = key
    this.followedCodes = uniq
    void this.loadFollowed()
  }

  /** 팔로우 대기열을 비운다 (그 전에 시작한 원제 읽기도 버린다) */
  private resetFollowed(): void {
    this.followedGen++
    this.followed = []
    this.followedTodo = []
    this.followedFailed = false
  }

  /** 번역할 것을 센다: 원제는 SOURCE_CHUNK편씩 읽고 품번만 남긴다 (원제는 차례가 오면 fillFollowed가 다시 읽는다) */
  private async loadFollowed(): Promise<void> {
    const s = this.deps.settings()
    const key = this.followedKey
    if (!s.translateEnabled || !s.translateFollowed || !this.deps.catalog.isReady || !this.followedCodes.length) {
      this.resetFollowed()
      if (!this.followedCodes.length) this.followedTotal = 0
      this.changed()
      return
    }
    let r: Sources<string> | null
    try {
      r = await this.readSources(
        this.followedCodes,
        () => key !== this.followedKey,
        (src) => src.code,
      )
    } catch (e) {
      this.message = `팔로우한 배우의 제목을 가져오지 못했습니다: ${errText(e)}`
      this.changed()
      return
    }
    if (!r) return
    this.resetFollowed()
    this.followedTotal = r.total
    this.followedTodo = r.todo.filter((code) => !this.inflight.has(code))
    this.pump()
    this.changed()
  }

  /** 다음 몫(SOURCE_CHUNK편)의 원제를 읽어 대기열에 채운다. 그사이 다시 셌으면 버린다 */
  private async fillFollowed(): Promise<void> {
    if (this.followedFilling || this.followedFailed || !this.followedTodo.length) return
    const gen = this.followedGen
    const codes = this.followedTodo.slice(0, SOURCE_CHUNK)
    this.followedFilling = true
    try {
      this.deps.store.flush()
      const r = await this.deps.catalog.titleSources(codes)
      if (gen !== this.followedGen) return
      this.followedTodo.splice(0, codes.length)
      for (const src of r.todo) if (!this.inflight.has(src.code)) this.followed.push({ src, from: 'followed' })
    } catch (e) {
      if (gen !== this.followedGen) return
      this.followedFailed = true
      this.message = `팔로우한 배우의 제목을 가져오지 못했습니다: ${errText(e)}`
    } finally {
      this.followedFilling = false
      this.pump()
    }
  }

  /** 팔로우 차례의 다음 일. 읽어 둔 몫을 다 쓰면 다음 몫을 읽기 시작한다 (읽으면 다시 나눈다) */
  private nextFollowed(): Task | undefined {
    const task = this.followed.shift()
    if (!this.followed.length) void this.fillFollowed()
    return task
  }

  /** 팔로우 미리 번역을 지금 할 수 있음: 설정이 켜져 있고, "지금 끄기"로 쉬는 중이 아니고, 남은 것이 있음 */
  private followedOpen(s: Settings): boolean {
    return s.translateFollowed && !this.ownedPaused && (this.followed.length > 0 || (this.followedTodo.length > 0 && !this.followedFailed))
  }

  // ---------- 요청 ----------

  /** 수동으로 껐거나 자막 만드는 중이면 검색으로 서버를 다시 켜지 않는다. 자동으로 쉬며 꺼진 서버는 켤 수 있다. */
  canSearchQuery(): boolean {
    return !this.closed && this.deps.settings().translateEnabled && !!this.tools && !this.halted && !this.ownedPaused && this.deps.catalog.isReady && !this.checkHold()
  }

  /** 한글 검색어 → 일본어. 실패·끄기·자막 만들기는 null로 끝내 기존 한글 제목 검색을 계속한다. */
  searchQuery(text: string): Promise<string | null> {
    if (!this.canSearchQuery()) return Promise.resolve(null)
    return new Promise((resolve) => {
      const task: SearchTask = { text, resolve }
      this.searchWaiters.add(task)
      this.searchQueue.push(task)
      this.pump()
    })
  }

  private settleSearch(task: SearchTask, japanese: string | null): void {
    if (this.searchWaiters.delete(task)) task.resolve(japanese)
  }

  private cancelSearch(): void {
    this.searchQueue = []
    for (const task of this.searchWaiters) this.settleSearch(task, null)
  }

  /** 화면에서 번역을 요청한다. 보이는 카드 요청은 예전 요청을 대신한다 (스크롤해서 지나간 카드는 번역하지 않는다). */
  async request(codes: string[], prio: TitlePriority): Promise<void> {
    const s = this.deps.settings()
    if (!s.translateEnabled || !this.deps.catalog.isReady || !codes.length) return
    this.deps.store.flush()
    const { todo, done } = await this.deps.catalog.titleSources(codes.filter((c) => !this.inflight.has(c)).slice(0, 200))
    if (done.length) this.emit(done)
    const tasks = todo.map((src): Task => ({ src, from: prio }))
    if (prio === 'viewer') {
      const codesNow = new Set(todo.map((t) => t.code))
      this.urgent = [...tasks, ...this.urgent.filter((t) => !codesNow.has(t.src.code))].slice(0, 10)
    } else this.visible = tasks
    this.pump()
  }

  /** 뷰어의 "다시 번역": 같은 원제의 예전 결과를 쓰지 않고 모델로 새로 번역한다. 사용자가 고친 제목도 바꾼다. */
  async retranslate(code: string): Promise<string> {
    if (!this.deps.settings().translateEnabled) throw new Error('제목 번역이 꺼져 있습니다 (설정 → 화면)')
    if (!this.tools) throw new Error('번역 도구가 없습니다')
    const done = new Promise<string>((resolve, reject) => this.waiters.set(code, [...(this.waiters.get(code) ?? []), { resolve, reject }]))
    if (!this.inflight.get(code)?.force) {
      const { todo } = await this.deps.catalog.titleSources([code], true)
      if (!todo.length) {
        this.settle(code, new Error('번역할 원제가 없습니다'))
        return done
      }
      this.urgent = [{ src: todo[0], from: 'viewer', force: true }, ...this.urgent.filter((t) => t.src.code !== code)]
      // 사용자가 직접 누른 것이니 멈춰 있었으면 다시 해 본다
      this.resetFailures(false)
      this.pump()
    }
    return done
  }

  private failWaiters(message: string): void {
    for (const code of [...this.waiters.keys()]) this.settle(code, new Error(message))
  }

  /** 다시 번역을 기다리는 화면에 결과(새 제목 또는 실패)를 알린다 */
  private settle(code: string, result: string | Error): void {
    const list = this.waiters.get(code)
    if (!list) return
    this.waiters.delete(code)
    for (const w of list) {
      if (typeof result === 'string') w.resolve(result)
      else w.reject(result)
    }
  }

  /** 뷰어의 "직접 고치기": 사용자가 쓴 제목을 남긴다 (how 4). 원제가 바뀌면 다시 번역한다. */
  async setManual(code: string, ko: string): Promise<void> {
    const text = ko.replace(/\s+/g, ' ').trim().slice(0, 500)
    if (!text) throw new Error('제목을 입력하세요')
    const { todo } = await this.deps.catalog.titleSources([code], true)
    if (!todo.length) throw new Error('작품 데이터에 없는 품번입니다')
    const had = !!this.deps.store.get(code)
    this.deps.store.put({ code, h: titleHash(todo[0].title), ko: text, how: 4 })
    this.deps.store.flush()
    if (!had) this.count++
    if (this.inflight.has(code)) this.editedWhileRunning.add(code)
    this.urgent = this.urgent.filter((t) => t.src.code !== code)
    this.visible = this.visible.filter((t) => t.src.code !== code)
    this.emit([{ code, ko: text }])
    this.changed()
  }

  /** 품번 하나의 번역과 방법 (뷰어의 "직접 고침" 표시) */
  info(code: string): { ko: string | null; how: TitleHow } | null {
    const r = this.deps.store.get(code)
    return r ? { ko: r.ko, how: r.how } : null
  }

  /** 사이드바의 "번역 서버 지금 끄기": 서버를 꺼서 그래픽 메모리를 비운다. 기다리던 화면 요청은 버리고 미리 번역(내 영상·팔로우)은 서버를 다시 켜거나(startNow) 앱을 다시 켤 때까지 쉰다. */
  stopNow(): void {
    this.ownedPaused = true
    this.urgent = []
    this.visible = []
    this.stopEpoch++
    this.cancelIdle()
    this.server?.stop()
    this.server = null
    this.failWaiters('번역 서버를 껐습니다')
    this.cancelSearch()
    this.changed()
  }

  /**
   * 사이드바·설정의 "번역 서버 켜기": 서버를 미리 띄우고, 쉬던 미리 번역(내 영상·팔로우)을 이어서 한다.
   * 할 일이 없으면 설정한 쉬는 시간 뒤에 다시 꺼진다.
   */
  startNow(): void {
    const s = this.deps.settings()
    if (!s.translateEnabled) throw new Error('제목 번역이 꺼져 있습니다 (설정 → 화면)')
    if (!this.tools) throw new Error('번역 도구가 없습니다')
    if (this.checkHold()) {
      this.applyHold()
      throw new Error(HOLD_MESSAGE)
    }
    this.ownedPaused = false
    this.resetFailures(true)
    if (this.hasWork()) {
      this.pump()
      return
    }
    // 할 일이 없어도 서버를 띄워 둔다 (다음 화면 번역이 기다리지 않고 바로 시작되게)
    const server = this.ensureServer(s.translateSlots)
    if (server.state !== 'ready' && server.state !== 'starting') this.startServer(server, false)
    this.changed()
  }

  /**
   * 자막 만들기로 AutoSubtitle 대기열에 넣었을 때: 서버를 끄고 쉰다. AutoSubtitle이 작업 중 표시(gpu_busy.json)를 남길 때까지
   * 잠깐(ms) 쉬고, 그 뒤로는 그 표시를 보고 쉰다. "지금 끄기"와 달리 끝나면 내 영상 미리 번역도 이어서 한다.
   */
  holdForSubtitles(ms = 60_000): void {
    this.holdUntil = Date.now() + ms
    this.pump()
  }

  /** 지금 쉬어야 하는지 (자막 만들기가 그래픽 카드를 쓰는 중) */
  private checkHold(): boolean {
    const was = this.held
    this.held = Date.now() < this.holdUntil || !!this.deps.gpuHold?.()
    if (was && !this.held && this.message === HOLD_MESSAGE) this.message = ''
    return this.held
  }

  /** 쉬는 동안: 서버를 끄고(진행 중이던 화면 요청은 다시 넣는다), 잠시 뒤 다시 본다 */
  private applyHold(): void {
    this.cancelIdle()
    if (this.server) {
      this.stopEpoch++
      this.server.stop()
      this.server = null
    }
    this.failWaiters(HOLD_MESSAGE)
    this.cancelSearch()
    this.message = HOLD_MESSAGE
    this.recheckHold()
    this.changed()
  }

  /** 쉬는 동안이나 서버가 켜져 있는 동안: 자막 만들기가 끝났는지·시작했는지 잠시 뒤 다시 본다 */
  private recheckHold(): void {
    if (this.holdTimer || this.closed || (!this.deps.gpuHold && !this.holdUntil)) return
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null
      this.pump()
    }, this.deps.holdRecheckMs ?? HOLD_RECHECK_MS)
  }

  /** 멈춘 뒤 다시 시도 */
  retry(): void {
    this.resetFailures(true)
    this.pump()
    this.changed()
  }

  /** 번역을 지운다. 직접 고친 제목은 남으므로 센 수도 그만큼 남는다. */
  clear(): void {
    this.deps.store.clear()
    this.doneCodes.clear()
    this.count = this.deps.store.count()
    this.changed()
    void this.loadOwned()
    void this.loadFollowed()
  }

  settingsChanged(prev: Settings, next: Settings): void {
    if (!next.translateEnabled) {
      this.failWaiters('제목 번역을 껐습니다')
      this.cancelSearch()
      this.urgent = []
      this.visible = []
      this.owned = []
      this.resetFollowed()
      this.server?.stop()
      this.changed()
      return
    }
    if (prev.translateSlots !== next.translateSlots && this.server) {
      // 동시 번역 수가 바뀌면 서버를 다시 띄운다 (진행 중인 번역은 다시 넣는다).
      this.server.stop()
      this.server = null
      this.cancelSearch()
    }
    if (prev.translateEnabled !== next.translateEnabled) this.resetFailures(true)
    if (prev.translateEnabled !== next.translateEnabled || prev.translateOwned !== next.translateOwned) void this.loadOwned()
    if (prev.translateEnabled !== next.translateEnabled || prev.translateFollowed !== next.translateFollowed) void this.loadFollowed()
    this.pump()
    this.changed()
  }

  // ---------- 일 나누기 ----------

  private hasWork(): boolean {
    const s = this.deps.settings()
    return !!(this.searchQueue.length || this.urgent.length || this.visible.length || (s.translateOwned && !this.ownedPaused && this.owned.length) || this.followedOpen(s))
  }

  private ensureServer(slots: number): ModelServer {
    if (!this.server)
      this.server = this.deps.createServer
        ? this.deps.createServer(slots, () => this.changed())
        : new LlamaServer(this.tools!, slots, this.deps.cacheDir, this.deps.pidFile, () => this.changed())
    return this.server
  }

  private pump(): void {
    const s = this.deps.settings()
    if (this.closed || !s.translateEnabled || this.halted || !this.tools || !this.deps.catalog.isReady) return
    if (this.checkHold()) {
      this.applyHold()
      return
    }
    // 서버가 켜져 있는 동안 자막 만들기가 시작되면 끌 수 있게 가끔 다시 본다
    if (this.server && this.server.state !== 'off') this.recheckHold()
    if (!this.hasWork()) {
      if (!this.active) this.scheduleIdle()
      this.changed()
      return
    }
    this.cancelIdle()
    const server = this.ensureServer(s.translateSlots)
    if (server.state !== 'ready') {
      if (server.state !== 'starting') this.startServer(server, true)
      this.changed()
      return
    }
    // 화면 요청이 늘 먼저, 미리 번역은 내 영상 → 팔로우한 배우 순
    while (this.active < server.slots) {
      const search = this.searchQueue.shift()
      if (search) {
        void this.runSearch(search, server)
        continue
      }
      const task =
        this.urgent.shift() ??
        this.visible.shift() ??
        (s.translateOwned && !this.ownedPaused ? this.owned.shift() : undefined) ??
        (this.followedOpen(s) ? this.nextFollowed() : undefined)
      if (!task) break
      if (this.inflight.has(task.src.code) || (!task.force && (task.from === 'owned' || task.from === 'followed') && this.doneCodes.has(task.src.code))) continue
      void this.run(task, server)
    }
    this.changed()
  }

  /**
   * 서버를 켠다. 뜨면 일을 나누고, 뜨지 않으면(그래픽 메모리 부족 등) 다시 시도할 때까지 멈춘다.
   * failWaiters: 그때 "다시 번역"을 기다리는 화면에도 실패를 알린다.
   */
  private startServer(server: ModelServer, failWaiters: boolean): void {
    server.start().then(
      () => this.pump(),
      (e) => {
        this.halted = true
        this.message = `번역 서버를 켜지 못했습니다: ${errText(e)}`
        if (failWaiters) this.failWaiters(this.message)
        this.cancelSearch()
        this.changed()
      },
    )
  }

  /** 연속 실패로 멈춘 것을 푼다 (clearMessage: 상태 글도 지운다) */
  private resetFailures(clearMessage: boolean): void {
    this.halted = false
    this.failStreak = 0
    this.followedFailed = false
    if (clearMessage) this.message = ''
  }

  private scheduleIdle(): void {
    if (this.idleTimer || !this.server || this.server.state === 'off') return
    const min = Math.max(1, this.deps.settings().translateIdleMin)
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!this.active && !this.hasWork()) {
        this.server?.stop()
        this.changed()
      }
    }, min * 60_000)
  }

  private cancelIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  // ---------- 번역 ----------

  private async runSearch(task: SearchTask, server: ModelServer): Promise<void> {
    const epoch = this.stopEpoch
    this.active++
    try {
      const r = await server.complete(`${SEARCH_TRANSLATE_PROMPT}\n\n${task.text}`, Math.min(512, [...task.text].length * 3 + 64))
      const japanese = epoch === this.stopEpoch && this.canSearchQuery() ? cleanJapaneseQuery(r.text, r.cut) : null
      this.settleSearch(task, japanese)
    } catch {
      this.settleSearch(task, null)
    } finally {
      this.active--
      this.pump()
    }
  }

  private async run(task: Task, server: ModelServer): Promise<void> {
    const { src } = task
    const epoch = this.stopEpoch
    this.active++
    this.inflight.set(src.code, task)
    try {
      const r = await this.translate(src, server, !!task.force)
      if (this.editedWhileRunning.delete(src.code)) {
        this.settle(src.code, new Error('그사이 직접 고친 제목이 있어 번역 결과는 버렸습니다'))
        return
      }
      // 다시 번역했는데 한글이 안 나오면 있던 제목을 그대로 둔다
      if (task.force && !r.ko) {
        this.settle(src.code, new Error('다시 번역하지 못했습니다 (결과에 한글이 없음)'))
        return
      }
      if (task.force) this.settle(src.code, r.ko!)
      const had = !!this.deps.store.get(src.code)
      this.deps.store.put({ code: src.code, h: r.h, ko: r.ko, how: r.how })
      this.doneCodes.add(src.code)
      if (!had) this.count++
      this.finished.push(Date.now())
      this.emit([{ code: src.code, ko: r.ko }])
      this.failStreak = 0
      if (this.message && server.state === 'ready') this.message = ''
    } catch (e) {
      // 일부러 서버를 껐으면 실패로 세지 않는다 (미리 번역할 작품은 다음에 켤 때 다시 센다).
      // 자막 만들기 때문에 쉬는 것이면 화면 요청도 다시 넣어 두었다가 끝나면 이어서 한다
      if (epoch !== this.stopEpoch) {
        if (task.from === 'owned' || task.from === 'followed' || this.held) this.requeue(task)
        return
      }
      // 서버 문제는 작품 탓이 아니므로 다시 넣는다.
      this.requeue(task)
      this.failStreak++
      this.message = errText(e)
      if (this.failStreak >= 5) {
        this.halted = true
        this.message = `번역을 멈췄습니다: ${errText(e)}`
        this.server?.stop()
        this.failWaiters(this.message)
        this.cancelSearch()
      }
    } finally {
      this.active--
      this.inflight.delete(src.code)
      this.pump()
    }
  }

  private requeue(task: Task): void {
    if (task.from === 'viewer') this.urgent.unshift(task)
    else if (task.from === 'owned') this.owned.unshift(task)
    else if (task.from === 'followed') this.followed.unshift(task)
    else this.visible.unshift(task)
  }

  private async translate(t: TitleSource, server: ModelServer, force: boolean): Promise<Result> {
    const h = titleHash(t.title)
    if (!needsTranslation(t.title)) return { h, ko: null, how: 3 }
    if (force) return this.model(t, h, server, true)
    const kana = kanaTitle(t.title)
    if (kana) return { h, ko: kana, how: 2 }
    const same = this.deps.store.byHash(h)
    if (same) return { h, ko: same.ko, how: same.how }
    let p = this.sameTitle.get(h)
    if (!p) {
      p = this.model(t, h, server)
      this.sameTitle.set(h, p)
      p.finally(() => this.sameTitle.delete(h)).catch(() => {})
    }
    return p
  }

  private async model(t: TitleSource, h: number, server: ModelServer, force = false): Promise<Result> {
    const src = prepareTitle(t.title, t.names, mergeTerms(this.deps.userTerms?.() ?? [], TERMS))
    const content = `${TRANSLATE_PROMPT}\n\n${src}`
    const max = Math.min(512, [...src].length * 3 + 64)
    // 다시 번역은 예전과 다른 결과가 나오게 난수를 바꾼다
    const a = await server.complete(content, max, force ? Math.floor(Math.random() * 1e9) : undefined)
    const first = cleanTranslation(t.title, a.text, a.cut)
    if (!first.retry) return { h, ko: first.text, how: 1 }
    // 가나가 남았거나 한글이 없으면 한 번 더 (다른 난수로)
    const b = await server.complete(content, max, Math.floor(Math.random() * 1e9))
    const second = cleanTranslation(t.title, b.text, b.cut)
    const ko = second.text && !second.retry ? second.text : (first.text ?? second.text)
    return ko ? { h, ko, how: 1 } : { h, ko: null, how: 9 }
  }

  close(): void {
    this.failWaiters('앱을 닫습니다')
    this.cancelSearch()
    this.closed = true
    this.cancelIdle()
    if (this.holdTimer) clearTimeout(this.holdTimer)
    this.holdTimer = null
    this.server?.stop()
    this.deps.store.flush()
  }
}
