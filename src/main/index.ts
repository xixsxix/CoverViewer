// 앱 시작: 데이터 폴더를 정하고, 기록·서비스를 만들고, IPC 처리기(src/main/ipc)를 걸고, 창을 띄운다.
import fs from 'node:fs'
import path from 'node:path'
import { app, dialog, globalShortcut, net, session, type BrowserWindow } from 'electron'
import type { Api } from '@shared/api'
import { IPC } from '@shared/ipc'
import type { VideosApi } from '@shared/videoApi'
import { appLogFile, appendLog, logError, setAppLogDir } from './appLog'
import { dailyBackup } from './backup'
import createCatalogWorker from './catalog/worker?nodeWorker'
import { CatalogService } from './catalog/service'
import { createCatalogListTransport, createCurlListFetch } from './catalog/curlList'
import { setDumpListTransport } from './catalog/dumpSource'
import { ClipboardWatch } from './clipboardWatch'
import { CoverResolver, DiskCache } from './covers'
import { DATA } from './dataFiles'
import { dataDirFor, moveOldData } from './dataDir'
import { FollowService } from './follows'
import { handleImageProtocol, registerImageScheme } from './imageProtocol'
import { appHandlers } from './ipc/app'
import { catalogHandlers } from './ipc/catalog'
import { coverHandlers } from './ipc/covers'
import { recordHandlers } from './ipc/records'
import { listHandlers } from './ipc/lists'
import { loggedOperation, loggedVideoHandlers, operationHandlers, recordOperation } from './ipc/operations'
import { registerHandlers, sendTo, type Send } from './ipc/register'
import { settingsHandlers } from './ipc/settings'
import { torrentHandlers } from './ipc/torrents'
import { TorrentLibrary } from './torrentLibrary'
import { titleHandlers } from './ipc/titles'
import { videoHandlers } from './ipc/videos'
import { setFetchImpl, type FetchImpl } from './net'
import { QuickHide } from './quickHide'
import { applyRestore, restoreNotice, RestoreSafetyError, type RestoreResult } from './restore'
import { StartupNotices, failedUpdateNotice, unreadableNotice } from './startupNotices'
import { openStores } from './stores'
import { TabStateQuit } from './tabStateQuit'
import { TranslateService } from './translate/service'
import { TitleSearch } from './translate/search'
import { SavedSearchAlerts } from './searchAlerts'
import { koreanSearchText } from '@shared/titleSearch'
import { TitleStore } from './translate/store'
import { listedCodes, ownedCodes } from './videos/listing'
import { readRememberFiles } from './videos/potplayer'
import { VideoService } from './videos/service'
import { thumbHash } from './videos/thumbHash'
import { autoSubtitleBusy, autoSubtitleDirFor } from './videos/subtitles'
import createVideoWorker from './videos/worker?nodeWorker'
import { applyAfterExit, failedUpdate, stagedUpdate } from './update'
import { FEATURES } from '@shared/edition'
import { createWindow, showWindow } from './window'

registerImageScheme()

// ---------- 데이터 폴더: 모두 CoverViewer 폴더 안 (다른 폴더에 기록을 남기지 않는다) ----------
// Chromium 캐시·세션·충돌 기록까지 이 폴더로 보내야 하므로 앱이 준비되기 전에 정한다.
// COVER_USERDATA는 검증용 임시 폴더.
const dataDir = process.env.COVER_USERDATA || dataDirFor(process.execPath, app.isPackaged, app.getAppPath())
// 배포판에서는 콘솔이 보이지 않으므로 시작 실패·처리하지 못한 오류는 data\logs\app.log에 남긴다
setAppLogDir(dataDir)
process.on('uncaughtException', (e) => logError('uncaughtException', e))
// 기다리지 않은 Promise의 실패는 기록만 하고 계속 돈다
process.on('unhandledRejection', (e) => logError('unhandledRejection', e))
if (!process.env.COVER_USERDATA) {
  try {
    // 처음 판(0.1.0)은 %APPDATA%\CoverViewer를 썼다. 남아 있으면 옮기고 지운다.
    moveOldData(path.join(app.getPath('appData'), app.isPackaged ? 'CoverViewer' : 'CoverViewer-dev'), dataDir)
  } catch (e) {
    logError('예전 데이터를 옮기지 못했습니다', e)
  }
}
fs.mkdirSync(dataDir, { recursive: true })
app.setPath('userData', dataDir)
app.setPath('sessionData', dataDir)
app.setPath('crashDumps', path.join(dataDir, 'Crashpad'))
app.setPath('logs', path.join(dataDir, 'logs'))

// 두 번째로 실행하면 새 창을 띄우지 않고 기존 창을 보여준다 (저장 파일이 꼬이지 않게).
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else if (applyStaged(true)) {
  // 지난번에 바꿔 끼우지 못한 새 판이 있다: 바꾸고 새 판을 다시 켠다
  app.quit()
} else {
  main()
}

/** 다시 빌드한 판(dist-next)이 기다리고 있으면 이 프로세스가 끝난 뒤 바꿔 끼운다. 띄웠으면 true. */
function applyStaged(relaunch: boolean): boolean {
  // 공개 배포판에는 바꿔 끼우기가 없다 (개발 PC의 npm run dist용 장치)
  if (!FEATURES.selfUpdate) return false
  const u = stagedUpdate(process.execPath, app.isPackaged)
  if (!u) return false
  try {
    applyAfterExit(u, { pid: process.pid, exeName: path.basename(process.execPath), dataDir, relaunch })
    return true
  } catch (e) {
    logError('새 판으로 바꾸지 못했습니다', e)
    return false
  }
}

function main(): void {
  let win: BrowserWindow | null = null
  const getWin = () => win

  const send: Send = sendTo(getWin)

  app.on('second-instance', () => showWindow(win))

  // 켜는 순서는 docs/ARCHITECTURE.md 2절. 도중에 예외가 나면 startupFailed가 알리고 끝낸다.
  const start = async (): Promise<void> => {
    const userData = app.getPath('userData')

    // 예약한 백업 되살리기를 기록을 열기 전에 적용한다 (지금 파일은 backup\before-restore에 보관). 하루 백업보다 먼저 해야
    // 고른 날짜의 백업이 하루 백업의 정리(최근 7일)로 지워지기 전에 쓴다. 결과는 아래에서 켤 때 알림으로 보낸다.
    let restored: RestoreResult | null = null
    try {
      restored = applyRestore(userData)
      if (restored) logError('백업 되살리기', restoreNotice(restored, userData))
    } catch (e) {
      logError('백업을 되살리지 못했습니다', e)
      if (e instanceof RestoreSafetyError) throw e
    }

    // 손으로 쌓은 기록(보관함·이름·내 영상 설정 등)을 하루 한 번 data\backup에 남긴다. 읽기 전에 해야 어제 상태가 남는다.
    let backupError: string | null = null
    let backupCreated: string | null = null
    try {
      backupCreated = dailyBackup(userData)
    } catch (e) {
      logError('기록을 백업하지 못했습니다', e)
      backupError = e instanceof Error ? e.message : String(e)
    }

    // ---------- 네트워크: Electron 네트워크를 써서 Windows 프록시·VPN 설정을 따른다 ----------
    const electronFetch: FetchImpl = (url, init) => net.fetch(url, { ...init, cache: 'no-store' } as RequestInit)
    setFetchImpl(electronFetch)
    // 앱 이름이 붙은 User-Agent는 일부 서버가 막는다. 일반 Chrome과 같게 맞춘다.
    session.defaultSession.setUserAgent(session.defaultSession.getUserAgent().replace(/ (Electron|CoverViewer[\w-]*)\/\S+/g, ''))

    // 저장한 표지·내보낸 CSV도 기본으로 CoverViewer 폴더 안에 둔다. 도구(llama.cpp·ffmpeg)는 CoverViewer\tools (COVER_TOOLS는 검증용).
    const saveRoot = path.join(path.dirname(userData), '저장한 파일')
    const toolsDir = process.env.COVER_TOOLS || path.join(path.dirname(userData), 'tools')

    // ---------- 기록 (파일 이름: dataFiles.ts, 끌 때 내리기: stores.flushAll) ----------
    const stores = openStores(userData, saveRoot)
    const operations = stores.operations
    operations.setChanged(() => send(IPC.operations.onChanged))
    operations.watchStores(userData)
    if (backupError) operations.issue('backup', { source: '일일 백업', message: `오늘 기록을 백업하지 못했습니다. 다음에 앱을 켤 때 다시 시도합니다.\n${backupError}` })
    else if (backupCreated) operations.add({ level: 'success', source: '일일 백업', message: `기록을 백업했습니다: ${backupCreated}`, target: 'settings' })
    const tabStateQuit = new TabStateQuit()
    const { settings, pin, searches, overrides, found, catalogState, library, picks, windowState, names, terms } = stores
    // 켜는 동안 모은 소유자에게 알릴 것 (화면이 뜨면 app:takeNotices로 한 번 가져간다)
    const notices = new StartupNotices()
    if (backupError) notices.add('오늘 기록을 백업하지 못했습니다. 로그 탭에서 이유를 확인하세요.')
    // 지난번에 새 판으로 바꾸지 못했으면(dist-next\failed.json) 알린다. 조용히 옛 판으로 켜지면 "dist 했는데 안 바뀌었다"를 앱도 소유자도 모른다
    const failed = FEATURES.selfUpdate ? failedUpdate(process.execPath, app.isPackaged) : null
    if (failed) notices.add(failedUpdateNotice(failed.build))
    notices.add(restoreNotice(restored, userData))
    if (settings.get().pinEnabled !== pin.enabled) settings.set({ ...settings.get(), pinEnabled: pin.enabled })

    const applyProxy = (proxy: string) =>
      session.defaultSession.setProxy(proxy ? { proxyRules: proxy } : { mode: 'system' }).catch(() => {
        // 프록시 값에는 인증 정보가 있을 수 있으므로 로그에 남기지 않는다.
        logError('네트워크 설정', new Error('프록시 설정을 적용하지 못했습니다'))
      })
    await applyProxy(settings.get().proxy)

    // 공개 목록만 Windows 기본 HTTP 도구를 사용한다. 프록시가 있는 경우 Electron을 유지한다.
    const curlExe = process.platform === 'win32' && process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'curl.exe') : null
    const curlFetch = curlExe && fs.existsSync(curlExe) ? createCurlListFetch(curlExe) : null
    setDumpListTransport(
      createCatalogListTransport(electronFetch, (url) => session.defaultSession.resolveProxy(url), curlFetch, (mode) => {
        const log = appLogFile()
        if (log) appendLog(log, `${new Date().toISOString()} [catalog] list transport=${mode}`)
      }),
    )

    // ---------- 한글 제목 ----------
    // 번역한 한국어 제목. 작품 데이터와 따로 두어 매주 데이터를 바꿔도 남는다.
    const translateDir = path.join(userData, DATA.translateDir)
    const titleStore = new TitleStore(path.join(translateDir, 'titles.db'), path.join(userData, DATA.manualTitles))

    let lastImport: number | null = null
    let translate: TranslateService | null = null
    let videos: VideoService | null = null
    const catalog = new CatalogService(
      path.join(userData, DATA.catalogDir),
      () => createCatalogWorker({}),
      catalogState,
      (s) => {
        send(IPC.catalog.onStatus, s)
        if (s.ready && s.importedAt !== lastImport) {
          lastImport = s.importedAt
          // 새 작품이 들어왔으니 품번을 다시 맞춘다
          void videos?.scan()
          // 원제가 바뀐 내 영상 작품이 있으면 다시 번역한다
          translate?.refreshOwned()
          // 팔로우한 배우의 새 작품을 다시 센다
          void follows.refresh().catch(() => {})
        }
      },
      titleStore.file,
    )
    // 팔로우 (새 작품은 작품 데이터만 보고 센다). 팔로우가 바뀌거나 새 데이터를 넣으면 팔로우한 배우의 작품 제목을 미리 번역할 목록도 맞춘다
    const syncFollowedTitles = () =>
      void catalog.followActressCodes(follows.actressIds()).then(
        (codes) => translate?.setFollowed(codes),
        () => {},
      )
    const follows = stores.keep(
      new FollowService(path.join(userData, DATA.follows), catalog, (s) => {
        send(IPC.follows.onChanged, s)
        syncFollowedTitles()
      }),
    )
    // 관심 작품 정보 변경: 업데이트 직전에 보관함·내 영상·팔로우 대상 작품의 작은 사본을 떠 두고 바꾼 뒤 견준다
    catalog.setWatch(stores.catalogWatch, () => ({
      library: library.list().map((e) => e.code),
      owned: videos ? ownedCodes(videos.listing()) : [],
      follows: follows.entries().map((e) => ({ kind: e.kind, id: e.id })),
    }))

    // Chromium이 쓰는 Cache 폴더와 겹치지 않게 (Windows는 cache와 Cache를 같은 폴더로 본다)
    const cache = new DiskCache(path.join(userData, DATA.coversDir))
    const resolver = new CoverResolver(cache, () => settings.get(), catalog, overrides, found)
    handleImageProtocol(resolver, (id) => videos?.thumbData(id))

    // ---------- 빠른 숨기기 (전역 단축키) ----------
    const quickHide = new QuickHide(
      getWin,
      () => settings.get().hideShortcut,
      () => {
        if (settings.get().lockOnHide && pin.enabled) send(IPC.app.onLock)
      },
    )
    quickHide.register(settings.get().hideShortcut)

    // ---------- 클립보드의 품번 감지 ----------
    const clipboardWatch = new ClipboardWatch(
      () => settings.get().clipboardWatch,
      (codes) => send(IPC.app.onClipboardCodes, codes),
    )

    // ---------- IPC (채널 표: src/shared/ipc.ts, 처리기: src/main/ipc) ----------
    // 내 영상 처리기는 VideoService를 만든 뒤에 건다.
    const { videos: videoChannels, ...channels } = IPC
    const titleSearch = new TitleSearch({ cache: stores.searchTranslations, translate: () => translate, catalog, logFile: path.join(userData, DATA.searchLog) })
    const searchAlerts = new SavedSearchAlerts({
      store: stores.searchAlerts,
      searches: () => stores.savedSearches.get(),
      revision: () => (catalog.isReady ? `${catalog.status().importedAt}:${catalog.status().dumpDate}` : null),
      query: (entry) => {
        const exclude = new Set<string>()
        if (entry.filters.hideChecked) for (const e of library.list()) if (e.checked) exclude.add(e.code)
        if (entry.filters.hideViewed) for (const e of library.historyList()) exclude.add(e.code)
        const request = { ...entry, page: 1, perPage: 1 }
        const ko = koreanSearchText(request)
        // 자동 알림 때문에 번역 서버를 켜지 않는다. 저장된 검색어 번역만 함께 찾는다.
        const japanese = ko && settings.get().translateEnabled ? (stores.searchTranslations.get()[ko] ?? null) : null
        return catalog.matchingCodes(request, [...exclude], japanese)
      },
      emit: () => send(IPC.savedSearches.onChanged),
    })
    catalog.setSearchAlerts(searchAlerts)
    const torrents = new TorrentLibrary({
      store: stores.torrents,
      folder: () => settings.get().torrentDir,
      saveFolder: (torrentDir) => {
        const next = { ...settings.get(), torrentDir }
        settings.set(next)
        send(IPC.settings.onChanged, next)
      },
      emit: (s) => send(IPC.torrents.onChanged, s),
    })
    const torrentStart = await torrents.refresh()
    if (torrentStart.error) notices.add(torrentStart.error)
    const handlers = {
      ...operationHandlers(operations),
      ...catalogHandlers({ catalog, titleSearch, follows, library, videos: () => videos, settings, picks, torrents, win: getWin }),
      ...torrentHandlers(torrents, catalog, getWin),
      ...recordHandlers({ searches, savedSearches: stores.savedSearches, alerts: searchAlerts, library, settings, win: getWin, send }),
      ...listHandlers(stores.workLists),
      ...coverHandlers({ resolver, settings, win: getWin, send }),
      ...titleHandlers({ names, terms, catalog, titleStore, translate: () => translate, send }),
      ...settingsHandlers({
        settings,
        pin,
        cache,
        quickHide,
        applyProxy,
        translate: () => translate,
        // 가리기가 바뀌면 검색 워커에 걸고 팔로우 새 작품 수를 다시 센다 (가린 작품은 세지 않는다)
        hideChanged: (hide) =>
          void catalog
            .setHide(hide)
            .then(() => follows.refresh())
            .catch(() => {}),
        send,
      }),
      ...appHandlers({
        userData,
        cache,
        resolver,
        quickHide,
        clipboard: clipboardWatch,
        notices,
        settings,
        tabState: stores.tabState,
        tabStateSaving: () => tabStateQuit.saving(),
        tabStateSaved: (saved) => tabStateQuit.saved(saved),
        videos: () => videos,
      }),
    }
    // 화면의 짧은 알림이 사라져도 저장 결과와 실패 이유를 다시 볼 수 있게 한다.
    handlers.covers.save = loggedOperation(operations, '표지 저장', 'settings', handlers.covers.save, (file) =>
      file ? { level: 'success', message: `저장했습니다: ${file}` } : null,
    )
    handlers.covers.saveMany = loggedOperation(operations, '표지 일괄 저장', 'settings', handlers.covers.saveMany, (r) =>
      r ? { level: r.failed ? 'error' : 'success', message: `표지 저장 ${r.saved}개 · 실패 ${r.failed}개\n${r.dir}` } : null,
    )
    handlers.library.patch = loggedOperation(operations, '보관함 저장', 'library', handlers.library.patch)
    handlers.library.exportCsv = loggedOperation(operations, '보관함 CSV 저장', 'library', handlers.library.exportCsv, (file) =>
      file ? { level: 'success', message: `저장했습니다: ${file}` } : null,
    )
    handlers.library.exportTxt = loggedOperation(operations, '품번 TXT 저장', 'library', handlers.library.exportTxt, (file) =>
      file ? { level: 'success', message: `저장했습니다: ${file}` } : null,
    )
    handlers.library.importCsv = loggedOperation(operations, '보관함 CSV 가져오기', 'library', handlers.library.importCsv)
    handlers.settings.set = loggedOperation(operations, '설정 저장', 'settings', handlers.settings.set)
    handlers.titles.edit = loggedOperation(operations, '번역 제목 저장', 'settings', handlers.titles.edit)
    handlers.app.backupNow = loggedOperation(operations, '지금 기록 보관', 'settings', handlers.app.backupNow, (dir) =>
      dir ? { level: 'success', message: `지금 기록을 보관했습니다: ${dir}` } : { level: 'info', message: '보관할 기록이 없습니다.' },
    )
    handlers.app.deleteBackups = loggedOperation(operations, '백업 정리', 'settings', handlers.app.deleteBackups, (r) => ({
      level: r.failed.length ? 'error' : 'success',
      message: `백업 ${r.deleted.length}개 삭제${r.deleted.length ? `: ${r.deleted.join(', ')}` : ''}${r.failed.length ? ` · 실패 ${r.failed.length}개: ${r.failed.map((f) => `${f.day} (${f.error})`).join(', ')}` : ''}`,
    }))
    handlers.app.scheduleRestore = loggedOperation(operations, '백업 되살리기 예약', 'settings', handlers.app.scheduleRestore, () => ({
      level: 'success',
      message: '다음에 앱을 켤 때 백업을 되살리도록 예약했습니다.',
    }))
    registerHandlers<Omit<Api, 'videos'>>(channels, handlers)

    // 가리기 설정은 데이터를 열기 전에 건다 (첫 검색부터 가린다)
    void catalog.setHide(settings.get().hide).catch(() => {})
    // 작품 데이터를 먼저 열어야 첫 화면에 "데이터 받기" 안내가 잠깐 비치지 않는다 (여는 데 0.1초 안쪽).
    await catalog.open()
    // 지난번 업데이트가 바꾸는 도중 꺼져 사본만 남았으면 지금 데이터와 견준다
    await catalog.recoverWatch()
    await catalog.setNames(names.get())
    translate = new TranslateService({
      store: titleStore,
      catalog,
      settings: () => settings.get(),
      userTerms: () => terms.get(),
      // 번역 도구(llama.cpp, 모델)는 CoverViewer\tools에 둔다
      toolsDir,
      // 독립 포크에서는 다른 프로그램의 모델 폴더를 읽지 않는다.
      ollamaDir: null,
      cacheDir: path.join(translateDir, 'cuda-cache'),
      pidFile: path.join(translateDir, 'server.pid'),
      emitStatus: (s) => send(IPC.titles.onStatus, s),
      emitTitles: (list) => send(IPC.titles.onDone, list),
      // 자막 만들기(AutoSubtitle)가 작업 중이면(logs\gpu_busy.json) 서버를 켜지 않는다 (Whisper와 그래픽 메모리가 겹치지 않게)
      gpuHold: () => FEATURES.subtitles && autoSubtitleBusy(autoSubtitleDirFor(settings.get().autoSubtitleDir, userData)),
    })
    void translate.init()
    syncFollowedTitles()

    // ---------- 내 영상 (PC·외장하드의 영상 파일과 작품 잇기) ----------
    videos = new VideoService({
      dir: path.join(userData, DATA.videosDir),
      toolsDir,
      catalog,
      nameOverrides: () => names.get(),
      createWorker: () => createVideoWorker({}),
      emitListing: (l) => {
        // 검색 워커가 먼저 알아야 화면이 목록을 받고 다시 검색할 때 맞는 결과가 나온다
        void catalog.setOwned(listedCodes(l)).catch(() => {})
        send(IPC.videos.onListing, l)
        // 내 영상에 파일이 있는 작품의 제목은 미리 번역해 둔다 (품번 모음이 바뀌었을 때만 다시 센다)
        translate?.setOwned(ownedCodes(l))
      },
      emitStatus: (s) => send(IPC.videos.onStatus, s),
      emitThumb: (id, duration) => send(IPC.videos.onThumb, id, duration),
      emitMedia: (batch) => send(IPC.videos.onMedia, batch),
      emitAdded: (a) => send(IPC.videos.onAdded, a),
      emitPlayed: (p) => send(IPC.videos.onPlayed, p),
      emitMoveProgress: (p) => send(IPC.videos.onMoveProgress, p),
      thumbHash,
      // 자막 만들기: AutoSubtitle 폴더(설정이 비면 CoverViewer 폴더 옆 AutoSubtitle_v3). 대기열에 넣으면 번역 서버를 끄고 쉰다 (작업이 끝나면 이어서)
      autoSubtitle: FEATURES.subtitles
        ? { dir: () => autoSubtitleDirFor(settings.get().autoSubtitleDir, userData), onQueued: () => translate?.holdForSubtitles() }
        : undefined,
      // PotPlayer에서 바로 연 재생: PotPlayer의 재생 위치 기억 목록(레지스트리)을 읽기만 한다 (소유자 허용 2026-10-12)
      potplayer: readRememberFiles,
      startupNotices: notices,
      // 설정에서 끄면 읽지 않는다 (이미 가져온 기록은 그대로)
      potplayerOn: () => settings.get().potplayerRead,
      qbitConfirm: () => settings.get().qbitConfirm,
      reportOperation: (entry) => recordOperation(operations, { ...entry, target: 'works' }),
    })
    registerHandlers<VideosApi>(
      videoChannels,
      loggedVideoHandlers(videoHandlers(videos, getWin, path.join(userData, DATA.playlistsDir), path.join(toolsDir, 'hfr'), () => settings.get().potplayerPath), operations),
    )
    videos.init()
    // 읽지 못한 기록(데이터 폴더 + 직접 고친 번역 제목의 사본 + 내 영상)은 기본값으로 돌고 그 파일은 쓰지 않는다 (진짜 기록을 덮어쓰지 않게). 로그와 화면 알림 둘 다에 남긴다.
    // 팔로우·내 영상까지 다 열린 뒤에 모은다 (일찍 모으면 나중에 여는 기록의 실패를 놓친다)
    const unreadable = [...stores.readFailures(), ...titleStore.readFailures(), ...videos.readFailures()]
    if (unreadable.length) logError('기록 읽기 실패', unreadable.join(', '))
    notices.add(unreadableNotice(unreadable))
    // 마지막으로 훑은 목록으로 바로 시작한다 (훑기가 끝나면 위에서 다시 맞춘다)
    const firstListing = videos.listing()
    translate.setOwned(ownedCodes(firstListing))
    await catalog.setOwned(listedCodes(firstListing)).catch(() => {})
    void searchAlerts.refresh().catch((e) => logError('저장 검색 알림 열기', e))

    win = createWindow(windowState)
    // 창을 닫으면 window-all-closed보다 먼저 화면이 사라진다. 살아 있을 때 마지막 스크롤까지 받는다.
    win.on('close', (e) => {
      if (tabStateQuit.ready) {
        videos?.stopRatingQueue()
        return
      }
      e.preventDefault()
      void tabStateQuit
        .request(() => send(IPC.app.onSaveTabState))
        .then((saved) => {
          if (saved && win && !win.isDestroyed()) win.close()
        })
    })
    // 저장 대기 중 화면이 죽으면 메모 응답을 더 기다릴 수 없다.
    win.webContents.on('render-process-gone', () => tabStateQuit.saved())
    win.on('focus', () => void clipboardWatch.check())
    // 창으로 돌아오면 외장하드가 꽂혔는지 보고, 오래전에 훑은 폴더는 다시 훑는다
    win.on('focus', () => void videos?.checkDrives(true))
    // 창으로 돌아오면 그새 PotPlayer에서 바로 연 영상을 재생 기록에 더한다 (2분에 한 번까지)
    win.on('focus', () => void videos?.syncPotPlayer())

    // 표지 캐시 정리(캐시 폴더를 훑는다)는 창이 뜬 뒤로 미룬다: 화면이 읽힌 3초 뒤, 안 읽혀도 20초 뒤에 한 번. 끄는 중이면 하지 않는다
    let quitting = false
    app.once('before-quit', () => (quitting = true))
    let trimmed = false
    const trimCache = () => {
      if (trimmed || quitting) return
      trimmed = true
      cache.trim(settings.get().cacheLimitGB * 1024 ** 3).catch(() => {})
    }
    win.webContents.once('did-finish-load', () => setTimeout(trimCache, 3000))
    setTimeout(trimCache, 20_000)

    // 개발·검증용: 켜자마자 덤프 파일을 가져온다.
    const devImport = app.isPackaged ? undefined : process.env.COVER_IMPORT
    if (devImport) void catalog.importFile(devImport)
    else if (settings.get().autoCheckData && catalog.isReady) setTimeout(() => void catalog.autoCheck(), 30_000)

    app.on('before-quit', (e) => {
      // app.quit()도 창이 살아 있는 동안 마지막 탭 상태를 받고, 그 뒤에 아래 저장소를 내린다.
      if (!tabStateQuit.ready && win && !win.isDestroyed()) {
        e.preventDefault()
        void tabStateQuit
          .request(() => send(IPC.app.onSaveTabState))
          .then((saved) => {
            if (saved) app.quit()
          })
        return
      }
      videos?.stopRatingQueue()
      // 중복 정리·옮기기가 파일을 옮기는 중이거나 휴지통으로 보내는 중이면 끝난 뒤에 끈다 (도중에 끊기면 다음에 켤 때 되돌리긴 한다).
      // 옮기기는 지금 복사를 그만두게 한다 (앱이 만든 복사본만 지우고 원본은 그대로. 원본을 지우기 시작한 파일은 끝까지 한다)
      if (videos?.cleaning()) {
        e.preventDefault()
        videos.cancelMove()
        const wait = () => (videos?.cleaning() ? setTimeout(wait, 500) : app.quit())
        wait()
        return
      }
      // 번역 서비스가 제목 저장소를 먼저 내린 뒤에 닫는다 (순서를 바꾸지 않는다)
      translate?.close()
      searchAlerts.close()
      torrents.close()
      titleStore.close()
      stores.flushAll()
      void videos?.close()
      operations.close()
      void catalog.close()
    })
    app.on('will-quit', () => {
      globalShortcut.unregisterAll()
      // 켜 둔 동안 npm run dist로 만든 새 판이 있으면, 앱이 끝난 뒤 바꿔 끼운다 (다음 실행부터 새 판)
      applyStaged(false)
    })
  }
  app.whenReady().then(start).catch(startupFailed)

  app.on('window-all-closed', () => app.quit())
}

/**
 * 켜는 도중 예외가 나면 알리고 끝낸다. 그대로 두면 창 없이 프로세스만 남아 단일 실행 잠금을 쥐고 있어,
 * 다시 실행해도 아무것도 뜨지 않는 "안 켜지는 앱"이 된다.
 */
function startupFailed(e: unknown): void {
  logError('시작 실패', e)
  try {
    const msg = e instanceof Error ? e.message : String(e)
    dialog.showErrorBox('CoverViewer를 켜지 못했습니다', `${msg}\n\n자세한 기록: ${appLogFile() ?? path.join(dataDir, DATA.logsDir)}`)
  } catch (err) {
    logError('시작 실패 알림', err)
  }
  app.quit()
  // 무엇이 끄기를 붙잡아도 잠금은 놓는다
  setTimeout(() => app.exit(1), 5000).unref()
}
