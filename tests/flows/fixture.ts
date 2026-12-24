import fs from 'node:fs'
import path from 'node:path'
import type { Api } from '../../src/shared/api'
import type { LibraryEntry, Settings, WorkDetail, WorkSummary } from '../../src/shared/types'
import type { VideoListing } from '../../src/shared/videoTypes'
import type { SavedSearch } from '../../src/shared/savedSearches'
import type { SearchAlertStatus } from '../../src/shared/searchAlerts'
import { DATA } from '../../src/main/dataFiles'

type Mock<T> = { [K in keyof T]?: T[K] extends (...args: never[]) => unknown ? T[K] : Mock<T[K]> }

export function fixture(run: string, libraryChanged: (code: string, entry: LibraryEntry) => void) {
  const settings: Settings = {
    settingsVersion: 1,
    perPage: 24,
    hide: { set: false, group: false, image: false, groupCast: 10 },
    searchDefaults: { filters: { hideChecked: false, hideViewed: false, upcoming: false }, exclude: [] },
    cardSize: 'small',
    coverMode: 'front',
    titleLang: 'ja',
    genreKorean: true,
    nameKorean: true,
    translateEnabled: false,
    translateOwned: false,
    translateFollowed: false,
    translateSlots: 1,
    translateIdleMin: 3,
    blurThumbs: false,
    autoCheckData: false,
    clipboardWatch: false,
    codeUrls: [],
    probeConcurrency: 1,
    probeCandidates: 1,
    probeTimeout: 100,
    probeBudget: 100,
    cacheLimitGB: 1,
    saveDir: run,
    moveFavorites: [],
    hideShortcut: '',
    lockOnHide: false,
    lockAfterMin: 0,
    pinEnabled: false,
    proxy: '127.0.0.1:9',
    similarMode: 'all',
    similarOrder: 'score',
    similarPanel: false,
    similarPanelWidth: 300,
    tasteMuted: [],
    tasteHidden: [],
    tasteBoosted: [],
    tasteBoostFactors: {},
    torrentDir: '',
    torrentTaste: false,
    potplayerRead: false,
    potplayerPath: '',
    ratingAfterPlay: true,
    qbitConfirm: true,
    autoSubtitleDir: path.join(run, 'no-subtitle-tool'),
  }
  const works: WorkSummary[] = [1, 2].map((id) => ({
    id,
    code: `FLOW-00${id}`,
    cid: null,
    titleJa: `합성 시험 작품 ${id}`,
    titleEn: null,
    titleKo: null,
    date: '2025-01-01',
    actresses: [],
  }))
  const listing: VideoListing = {
    roots: ['source', 'target'].map((id) => ({
      id,
      path: path.join(run, id),
      current: path.join(run, id),
      label: id === 'source' ? '시험 원본 폴더' : '시험 대상 폴더',
      online: true,
      volume: 1,
      lastScan: 1,
      rules: {},
      files: id === 'source' ? 1 : 0,
      bytes: id === 'source' ? 32 : 0,
      error: null,
    })),
    files: [
      {
        id: '123456abcdef',
        root: 'source',
        rel: 'FLOW-001.mp4',
        name: 'FLOW-001.mp4',
        dir: '',
        size: 32,
        mtime: 1,
        kind: 'catalog',
        code: 'FLOW-001',
        how: 'name',
        part: null,
        subs: 0,
        dvd: false,
        review: null,
        duration: 600,
        width: 1920,
        height: 1080,
      },
    ],
    status: { scanning: false, message: '', thumbs: { ffmpeg: null, done: 0, total: 0, probed: 1, probeTotal: 1, running: false, paused: true } },
    options: { staleRescan: false, staleMinutes: 30 },
    notDup: [],
  }
  for (const root of listing.roots) fs.mkdirSync(root.path, { recursive: true })
  const fakeFile = path.join(run, 'source', 'FLOW-001.mp4')
  fs.writeFileSync(fakeFile, Buffer.alloc(32, 7))
  const library = new Map<string, LibraryEntry>()
  const state = {
    playFails: true,
    ratingFails: true,
    noteFails: true,
    library,
    listing,
    savedSearches: [] as SavedSearch[],
    alerts: [] as SearchAlertStatus[],
    subtitleFound: false,
    checkFails: false,
  }
  const mock = {
    settings: { get: async () => settings },
    app: {
      getTabState: async () => null,
      saveTabState: async () => {},
      savingTabState: async () => {},
      finishTabState: async () => {},
      setLocked: async () => {},
      takeNotices: async () => [],
      coolingHosts: async () => [],
      version: async () => '시험 빌드',
      paths: async () => ({ data: run, cache: run, catalog: run }),
      cacheStats: async () => ({ images: 0, imageBytes: 0 }),
      shortcutStatus: async () => ({ accelerator: '', ok: true }),
      backups: async () => [],
      restoreChoices: async () => ({
        sources: [{ from: '2026-11-10', files: [{ file: DATA.library, key: 'library', bytes: 2, mtime: 1 }] }],
        current: [],
        request: null,
        blocked: null,
      }),
      checkRestore: async (from, files) => ({
        from,
        at: 1,
        ok: !state.checkFails,
        blocked: null,
        files: files.map((file) => ({ file, key: 'library', bytes: 2, ok: !state.checkFails, error: state.checkFails ? '시험 백업 형식 오류' : null })),
      }),
    },
    library: {
      list: async () => [...library.values()],
      patch: async (code, patch) => {
        if (state.noteFails) throw new Error('시험 메모 저장 실패')
        const entry: LibraryEntry = { code, favorite: false, checked: false, note: '', title: '', page: null, addedAt: 1, updatedAt: 1, ...library.get(code), ...patch }
        library.set(code, entry)
        libraryChanged(code, entry)
        return entry
      },
    },
    history: { list: async () => [], add: async () => {} },
    catalog: {
      status: async () => ({ ready: true, works: 2, actresses: 0, dumpDate: null, importedAt: 1, dbBytes: 0, job: null, latest: null, lastCheck: null, updateAvailable: false }),
      watchReport: async () => null,
    },
    names: { list: async () => ({}) },
    terms: { list: async () => [] },
    titles: {
      bytes: async () => 0,
      status: async () => ({
        enabled: false,
        server: 'off' as const,
        count: 0,
        rate: 0,
        pending: 0,
        owned: { total: 0, left: 0, paused: true },
        followed: { total: 0, left: 0 },
        message: '',
        model: null,
      }),
      request: async () => {},
    },
    follows: { status: async () => ({ list: [], fresh: 0 }) },
    torrents: { status: async () => ({ folder: '', scannedAt: null, files: 0, unmatched: 0, entries: [], error: null, busy: false }) },
    operations: { list: async () => ({ entries: [], issues: [] }) },
    searches: { list: async () => [], add: async () => {} },
    savedSearches: {
      list: async () => state.savedSearches,
      save: async (entry) => {
        state.savedSearches = [entry]
        return state.savedSearches
      },
      alertStatus: async () => state.alerts,
      setAlert: async (name, enabled) => {
        state.alerts = enabled ? [{ name, fresh: [], at: 1, error: null }] : []
        return state.alerts
      },
      seenAlerts: async (name) => {
        state.alerts = state.alerts.map((a) => (a.name === name ? { ...a, fresh: [] } : a))
        return state.alerts
      },
    },
    lists: { list: async () => [] },
    suggest: async () => ({ items: [], best: -1 }),
    search: async (request) => ({
      mode: 'catalog' as const,
      items: works.filter((w) => !request.text || w.code.includes(request.text)),
      total: request.text === 'FLOW-001' ? 1 : 2,
      page: request.page,
      perPage: request.perPage,
      missing: 0,
      header: null,
      label: '',
      notice: null,
      catalogReady: true,
    }),
    byCodes: async (codes) => works.filter((w) => codes.includes(w.code)),
    detail: async (id): Promise<WorkDetail | null> => {
      const work = works.find((w) => w.id === id)
      return work
        ? {
            ...work,
            titleEnMachine: false,
            comment: null,
            runtime: 10,
            maker: null,
            label: null,
            series: null,
            people: [],
            actors: [],
            directors: [],
            genres: [],
            gallery: [],
            trailer: null,
            services: [],
            cids: [],
            cover: null,
            editionList: [],
          }
        : null
    },
    similar: async () => [],
    taste: async () => null,
    interestShift: async () => null,
    covers: { override: async () => null, info: async () => ({ url: 'https://example.invalid/cover.png', width: 400, height: 560, source: 'cache' as const }) },
    videos: {
      autoSubtitle: async () => ({ dir: run, found: false }),
      subtitleHistory: async () => [
        {
          id: 'subtitle-test',
          batch: 'batch-test',
          at: 1,
          code: 'FLOW-001',
          name: 'FLOW-001.mp4',
          place: '시험 원본 폴더',
          accepted: 1,
          requested: 1,
          status: state.subtitleFound ? ('found' as const) : ('waiting' as const),
          foundAt: state.subtitleFound ? 2 : null,
          detail: state.subtitleFound ? '자막 발견 1개' : '같은 이름 자막은 아직 발견하지 못했습니다',
        },
      ],
      list: async () => listing,
      played: async () => ({}),
      // 고프레임 도구가 없는 PC처럼 둔다 (mpv를 띄우지 않는다)
      hfrReady: async () => false,
      takeNotices: async () => [],
      takeAdded: async () => null,
      requestThumbs: async () => {},
      moves: async () => [],
      dedupes: async () => [],
      discardDedupeJournal: async (token) => {
        if (!listing.pendingDedupe || listing.dedupeToken !== token) throw new Error('확인한 정리 기록이 바뀌었습니다')
        const note = `중복 정리 진행 기록만 버렸습니다. 파일은 그대로 두었습니다.\n보관한 파일 위치: ${listing.pendingDedupe.staged}`
        listing.dedupeArchives = [...(listing.dedupeArchives ?? []), { id: 'discarded', token, kind: 'discarded', at: 1, record: listing.pendingDedupe, note }]
        listing.pendingDedupe = null
        listing.dedupeToken = null
        return note
      },
      moveJournal: async () => null,
      moveDirs: async () => [],
      codeNamePlan: async () => ({
        token: 'a'.repeat(20),
        label: '시험 원본 폴더',
        total: 3,
        count: 1,
        more: 1,
        torrent: 0,
        subs: 0,
        examples: [{ from: 'FLOW-001.mp4', to: 'FLOW-001 UC.mp4' }],
        skipped: [{ reason: 'nocode', count: 1, examples: ['clip.mp4'] }],
        rows: [
          { place: '시험 원본 폴더', from: 'FLOW-001.mp4', to: 'FLOW-001 UC.mp4', reason: null },
          { place: '시험 원본 폴더', from: 'flow002.mp4', to: 'FLOW-002.mp4', reason: null, later: true },
          { place: '시험 원본 폴더', from: 'clip.mp4', to: null, reason: 'nocode' },
        ],
      }),
      play: async () => {
        if (state.playFails) throw new Error('시험 재생 실패')
      },
      setRating: async () => (state.ratingFails ? { changed: 0, failed: [{ name: 'FLOW-001.mp4', reason: '시험 평점 잠금 실패' }] } : { changed: 1, failed: [] }),
      movePlan: async (request) => ({
        target: '시험 대상 폴더',
        create: false,
        count: request.ids.length,
        bytes: 32,
        items: request.ids.map((id) => ({ id, name: 'FLOW-001.mp4', size: 32, target: '시험 대상 폴더', cross: true, subs: 0, sharedSubs: 0, torrent: false, skip: null })),
        copyBytes: 32,
        free: 1e12,
        reserve: 1e10,
        short: false,
        notes: [],
      }),
    },
  } satisfies Mock<Api>
  return { mock, state, fakeFile }
}
