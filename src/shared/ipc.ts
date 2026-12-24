// IPC 채널 표. main(처리기 등록·알림 보내기)과 preload(window.api 만들기)가 함께 쓰는 단 하나의 채널 목록이다.
// 모양은 window.api(Api)와 같다. call(채널, 인수 개수)은 화면 → main 요청, event(채널)는 main → 화면 알림(이름이 on…).
// Api에 메서드를 더하면 여기와 main 처리기(src/main/ipc)에도 더해야 타입 검사를 통과한다. 인수 개수가 어긋나도 걸린다.
import type { Api } from './api'

export interface CallSpec<N extends number = number> {
  readonly kind: 'call'
  readonly channel: string
  /** preload가 보내는 인수 개수 (화면이 더 넘겨도 이만큼만 보낸다) */
  readonly arity: N
}

export interface EventSpec<A extends unknown[] = unknown[]> {
  readonly kind: 'event'
  readonly channel: string
  /** 알림 인수의 타입 (값은 없다) */
  readonly args?: A
}

type Fn = (...args: any[]) => any
type Arity<F extends Fn> = Required<Parameters<F>>['length']
type EventArgs<F> = F extends (cb: (...args: infer A) => void) => unknown ? A : never

/** Api 모양의 채널 표 */
export type ChannelTable<T> = {
  [K in keyof T]: T[K] extends Fn ? (K extends `on${Capitalize<string>}` ? EventSpec<EventArgs<T[K]>> : CallSpec<Arity<T[K]>>) : ChannelTable<T[K]>
}

const call = <N extends number>(channel: string, arity: N): CallSpec<N> => ({ kind: 'call', channel, arity })
const event = <A extends unknown[]>(channel: string): EventSpec<A> => ({ kind: 'event', channel })

export const isCall = (v: unknown): v is CallSpec => !!v && typeof v === 'object' && (v as CallSpec).kind === 'call'
export const isEvent = (v: unknown): v is EventSpec => !!v && typeof v === 'object' && (v as EventSpec).kind === 'event'

export const IPC: ChannelTable<Api> = {
  operations: {
    list: call('operations:list', 0),
    onChanged: event('operations:changed'),
  },
  search: call('search', 1),
  suggest: call('suggest', 1),
  detail: call('detail', 1),
  similar: call('similar', 2),
  similarDated: call('similarDated', 4),
  entity: call('entity', 2),
  seriesMap: call('seriesMap', 1),
  coStars: call('coStars', 1),
  rankDetail: call('rankDetail', 1),
  byCodes: call('byCodes', 1),
  runtimes: call('runtimes', 1),
  taste: call('taste', 1),
  tasteScore: call('taste:score', 1),
  tasteSeen: call('tasteSeen', 0),
  interestShift: call('interestShift', 0),

  torrents: {
    status: call('torrents:status', 0),
    related: call('torrents:related', 0),
    chooseFolder: call('torrents:chooseFolder', 0),
    refresh: call('torrents:refresh', 0),
    clearFolder: call('torrents:clearFolder', 0),
    onChanged: event('torrents:changed'),
  },

  savedSearches: {
    list: call('savedSearches:list', 0),
    save: call('savedSearches:save', 1),
    remove: call('savedSearches:remove', 1),
    alertStatus: call('savedSearches:alertStatus', 0),
    setAlert: call('savedSearches:setAlert', 2),
    seenAlerts: call('savedSearches:seenAlerts', 1),
    onChanged: event('savedSearches:changed'),
  },
  lists: {
    list: call('lists:list', 0),
    create: call('lists:create', 1),
    rename: call('lists:rename', 2),
    remove: call('lists:remove', 1),
    add: call('lists:add', 2),
    removeCodes: call('lists:removeCodes', 2),
    reorder: call('lists:reorder', 2),
  },
  searches: {
    list: call('searches:list', 0),
    add: call('searches:add', 1),
    remove: call('searches:remove', 1),
    clear: call('searches:clear', 0),
  },

  library: {
    list: call('lib:list', 0),
    patch: call('lib:patch', 2),
    remove: call('lib:remove', 1),
    importCsv: call('lib:importCsv', 0),
    exportCsv: call('lib:exportCsv', 1),
    exportTxt: call('lib:exportTxt', 1),
    onChanged: event('lib:changed'),
    onReload: event('lib:reload'),
  },

  history: {
    list: call('hist:list', 0),
    add: call('hist:add', 2),
    remove: call('hist:remove', 1),
    clear: call('hist:clear', 0),
    onChanged: event('hist:changed'),
  },

  follows: {
    status: call('follows:status', 0),
    follow: call('follows:follow', 3),
    unfollow: call('follows:unfollow', 2),
    seen: call('follows:seen', 1),
    news: call('follows:news', 1),
    onChanged: event('follows:changed'),
  },

  covers: {
    info: call('covers:info', 1),
    failure: call('covers:failure', 1),
    save: call('covers:save', 1),
    saveMany: call('covers:saveMany', 1),
    setOverride: call('covers:setOverride', 2),
    override: call('covers:override', 1),
    onSaveProgress: event('covers:saveProgress'),
  },

  catalog: {
    status: call('catalog:status', 0),
    check: call('catalog:check', 0),
    update: call('catalog:update', 1),
    importFile: call('catalog:importFile', 0),
    cancel: call('catalog:cancel', 0),
    watchReport: call('catalog:watchReport', 0),
    watchSeen: call('catalog:watchSeen', 0),
    onStatus: event('catalog:status'),
  },

  terms: {
    list: call('terms:list', 0),
    set: call('terms:set', 1),
    impact: call('terms:impact', 1),
  },

  names: {
    list: call('names:list', 0),
    set: call('names:set', 3),
    onChanged: event('names:changed'),
  },

  titles: {
    status: call('titles:status', 0),
    request: call('titles:request', 2),
    retry: call('titles:retry', 0),
    stopNow: call('titles:stopNow', 0),
    startNow: call('titles:startNow', 0),
    retranslate: call('titles:retranslate', 1),
    edit: call('titles:edit', 2),
    info: call('titles:info', 1),
    clear: call('titles:clear', 0),
    bytes: call('titles:bytes', 0),
    onStatus: event('titles:status'),
    onDone: event('titles:done'),
  },

  settings: {
    get: call('settings:get', 0),
    set: call('settings:set', 1),
    onChanged: event('settings:changed'),
  },

  pin: {
    set: call('pin:set', 2),
    clear: call('pin:clear', 1),
    verify: call('pin:verify', 1),
  },

  videos: {
    list: call('videos:list', 0),
    rescan: call('videos:rescan', 1),
    addRoot: call('videos:addRoot', 0),
    removeRoot: call('videos:removeRoot', 1),
    dirs: call('videos:dirs', 1),
    driveSpace: call('videos:driveSpace', 0),
    qbitInfo: call('videos:qbitInfo', 0),
    setRule: call('videos:setRule', 3),
    play: call('videos:play', 1),
    hfrReady: call('videos:hfrReady', 0),
    playHfr: call('videos:playHfr', 1),
    playRecent: call('videos:playRecent', 1),
    revealRecent: call('videos:revealRecent', 1),
    played: call('videos:played', 0),
    onPlayed: event('videos:played'),
    playlist: call('videos:playlist', 2),
    reveal: call('videos:reveal', 1),
    assign: call('videos:assign', 3),
    accept: call('videos:accept', 2),
    reject: call('videos:reject', 1),
    renames: call('videos:renames', 0),
    undoRename: call('videos:undoRename', 1),
    codeNamePlan: call('videos:codeNamePlan', 1),
    codeNames: call('videos:codeNames', 1),
    onCodeNameProgress: event('videos:codeNameProgress'),
    undoCodeNames: call('videos:undoCodeNames', 1),
    discardCodeNamePending: call('videos:discardCodeNamePending', 1),
    setRating: call('videos:setRating', 2),
    trash: call('videos:trash', 1),
    dedupe: call('videos:dedupe', 1),
    dedupes: call('videos:dedupes', 0),
    discardDedupeJournal: call('videos:discardDedupeJournal', 1),
    undoDedupe: call('videos:undoDedupe', 1),
    setNotDup: call('videos:setNotDup', 2),
    setLengthOk: call('videos:setLengthOk', 2),
    requestThumbs: call('videos:requestThumbs', 1),
    pauseThumbs: call('videos:pauseThumbs', 1),
    retryThumbs: call('videos:retryThumbs', 0),
    pickThumb: call('videos:pickThumb', 2),
    setOptions: call('videos:setOptions', 1),
    onListing: event('videos:listing'),
    onStatus: event('videos:status'),
    onThumb: event('videos:thumb'),
    onMedia: event('videos:media'),
    onAdded: event('videos:added'),
    takeAdded: call('videos:takeAdded', 0),
    playStats: call('videos:playStats', 0),
    playHistory: call('videos:playHistory', 1),
    recentPlays: call('videos:recentPlays', 0),
    makeSubtitles: call('videos:makeSubtitles', 1),
    autoSubtitle: call('videos:autoSubtitle', 0),
    subtitleHistory: call('videos:subtitleHistory', 0),
    actorGroups: call('videos:actorGroups', 0),
    organizePreview: call('videos:organizePreview', 0),
    organizeRun: call('videos:organizeRun', 1),
    movePlan: call('videos:movePlan', 1),
    move: call('videos:move', 1),
    cancelMove: call('videos:cancelMove', 0),
    onMoveProgress: event('videos:moveProgress'),
    moves: call('videos:moves', 0),
    undoMove: call('videos:undoMove', 1),
    moveDirs: call('videos:moveDirs', 2),
    moveJournal: call('videos:moveJournal', 0),
    discardMoveJournal: call('videos:discardMoveJournal', 1),
    takeNotices: call('videos:takeNotices', 0),
  },

  app: {
    getTabState: call('app:getTabState', 0),
    saveTabState: call('app:saveTabState', 1),
    savingTabState: call('app:savingTabState', 0),
    finishTabState: call('app:finishTabState', 2),
    onSaveTabState: event('app:saveTabStateRequested'),
    openExternal: call('app:openExternal', 1),
    openCodeUrl: call('app:openCodeUrl', 2),
    copy: call('app:copy', 1),
    hide: call('app:hide', 0),
    setLocked: call('app:setLocked', 1),
    shortcutStatus: call('app:shortcutStatus', 0),
    cacheStats: call('app:cacheStats', 0),
    clearCache: call('app:clearCache', 0),
    clearFailures: call('app:clearFailures', 0),
    coolingHosts: call('app:coolingHosts', 0),
    paths: call('app:paths', 0),
    openFolder: call('app:openFolder', 1),
    backups: call('app:backups', 0),
    backupNow: call('app:backupNow', 0),
    deleteBackups: call('app:deleteBackups', 1),
    restoreChoices: call('app:restoreChoices', 0),
    scheduleRestore: call('app:scheduleRestore', 2),
    cancelRestore: call('app:cancelRestore', 0),
    checkRestore: call('app:checkRestore', 2),
    version: call('app:version', 0),
    takeNotices: call('app:takeNotices', 0),
    onLock: event('app:lock'),
    onClipboardCodes: event('clipboard:codes'),
    onFullscreen: event('app:fullscreen'),
  },
}
