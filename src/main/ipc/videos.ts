// "내 영상" IPC. 일반 재생은 Windows 연결 프로그램과 무관하게 PotPlayer로 연다.
import { dialog, shell, type BrowserWindow } from 'electron'
import { FEATURES } from '@shared/edition'
import { IPC } from '@shared/ipc'
import type { VideosApi } from '@shared/videoApi'
import type { DedupeRequest } from '@shared/videoTypes'
import { codeNameRequestFrom, codeNameTargetFrom } from '../videos/codeNames'
import { findHfr, playHfr } from '../videos/hfr'
import { moveRequestFrom, textArg } from '../videos/move'
import { openPlaylist } from '../videos/playlist'
import { openInPotPlayer } from '../videos/potplayerPlayback'
import { THUMB_PICKS } from '../videos/thumbs'
import type { VideoService } from '../videos/service'
import { trashRequestFrom } from '../videos/trash'
import { strList } from './args'
import { sendTo, type Handlers } from './register'

/** playlistDir: CoverViewer\data\videos\playlists, hfrDir: CoverViewer\tools\hfr (고프레임 재생 도구) */
export function videoHandlers(svc: VideoService, win: () => BrowserWindow | null, playlistDir: string, hfrDir: string, potplayerPath: () => string): Handlers<VideosApi> {
  const send = sendTo(win)
  const openVideo = (file: string) => openInPotPlayer(file, potplayerPath())
  return {
    list: () => svc.listing(),
    rescan: (rootId) => svc.scan(rootId ? [String(rootId)] : undefined),
    addRoot: async () => {
      const w = win()
      const opts = { title: '영상 폴더 추가', properties: ['openDirectory'] as 'openDirectory'[] }
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
      if (r.canceled || !r.filePaths[0]) return null
      return svc.addRoot(r.filePaths[0])
    },
    removeRoot: (rootId) => svc.removeRoot(String(rootId)),
    dirs: (rootId) => svc.dirs(String(rootId)),
    driveSpace: () => svc.driveSpace(),
    qbitInfo: () => svc.qbitInfo(),
    setRule: (rootId, rel, rule) => svc.setRule(String(rootId), String(rel), rule === 'nocode' || rule === 'skip' ? rule : null),
    play: async (fileId) => {
      await openVideo(svc.pathOf(String(fileId)))
      svc.recordPlay(String(fileId))
    },
    // 도구는 나중에 넣거나 뺄 수 있어 부를 때마다 본다
    hfrReady: () => FEATURES.hfr && findHfr(hfrDir) !== null,
    playHfr: async (fileId) => {
      const tools = FEATURES.hfr ? findHfr(hfrDir) : null
      if (!tools) throw new Error('고프레임 재생 도구가 없습니다 (CoverViewer\\tools\\hfr)')
      const file = svc.pathOf(String(fileId))
      if (/\.ifo$/i.test(file)) throw new Error('DVD는 고프레임으로 재생할 수 없습니다')
      await playHfr(tools, file)
      svc.recordPlay(String(fileId))
    },
    playRecent: async (record) => {
      const target = svc.recentFile(record)
      await openVideo(target.path)
      svc.recordPlay(target.file.id)
    },
    revealRecent: (record) => shell.showItemInFolder(svc.recentFile(record).path),
    played: () => svc.playedMap(),
    // 이어서 재생: 재생목록을 써서 PotPlayer로 연다 (연결된 드라이브의 파일만)
    playlist: async (fileIds, name) => {
      const { entries, skipped } = svc.playlistEntries(strList(fileIds, 5000))
      if (!entries.length) throw new Error('재생할 수 있는 파일이 없습니다 (드라이브가 연결돼 있는지 확인)')
      const file = await openPlaylist(playlistDir, String(name ?? '재생목록'), entries, openVideo)
      svc.recordPlaylist(String(name ?? '재생목록').slice(0, 200), entries.length)
      return { count: entries.length, skipped, file }
    },
    reveal: (fileId) => shell.showItemInFolder(svc.pathOf(String(fileId))),
    assign: (fileIds, code, rename) => svc.assign(strList(fileIds, 5000), code === null || code === undefined ? null : String(code), rename === true),
    accept: (fileIds, rename) => svc.accept(strList(fileIds, 5000), rename === true),
    reject: (fileIds) => svc.reject(strList(fileIds, 5000)),
    renames: () => svc.renames(),
    undoRename: (entryId) => svc.undoRename(String(entryId)),
    // 품번 이름으로 바꾸기: 화면은 대상 폴더와 미리 본 계획의 표시만 보낸다. 바꿀 파일과 새 이름은 main이 다시 계산하고 다르면 하지 않는다
    codeNamePlan: (target) => svc.codeNamePlan(codeNameTargetFrom(target)),
    codeNames: (req) => svc.codeNames(codeNameRequestFrom(req), (p) => send(IPC.videos.onCodeNameProgress, p)),
    undoCodeNames: (batch) => svc.undoCodeNames(textArg(batch, 100, '기록 번호')),
    discardCodeNamePending: (entryId) => svc.discardCodeNamePending(textArg(entryId, 100, '기록 번호')),
    setRating: (fileIds, rating) => {
      const n = Number(rating)
      if (!Number.isInteger(n) || n < 0 || n > 4) throw new Error('평점은 0~4입니다')
      return svc.setRating(strList(fileIds, 500), n)
    },
    // 휴지통으로 (작품 탭에서 고른 것): 화면에서 확인 글을 보이고 한 번 더 물은 뒤에만 부른다. 로컬 휴지통 또는 확인된 네트워크 직접 삭제.
    // 화면이 보낸 요청은 trashRequestFrom이 다시 확인한다 (파일 번호는 글자로, 개수를 넘으면 자르지 않고 거절)
    trash: (req) => svc.trash(trashRequestFrom(req), (p) => shell.trashItem(p)),
    // 중복 정리: 화면에서 계획을 보여 주고 한 번 더 물은 뒤에만 부른다. 지우는 것은 윈도우 휴지통으로만.
    dedupe: (req) => {
      const r = (req && typeof req === 'object' ? req : {}) as Partial<DedupeRequest>
      return svc.dedupe(
        {
          files: strList(r.files, 20),
          keep: String(r.keep ?? ''),
          place: String(r.place ?? ''),
          name: r.name === 'place' ? 'place' : 'keep',
          rating: Number(r.rating) || 0,
          adoptSubs: r.adoptSubs === true,
          nocode: r.nocode === true,
        },
        (p) => shell.trashItem(p),
      )
    },
    dedupes: () => svc.dedupes(),
    discardDedupeJournal: (token) => svc.discardDedupeJournal(String(token ?? '')),
    undoDedupe: (entryId) => svc.undoDedupe(String(entryId)),
    setNotDup: (signature, on) => svc.setNotDup(String(signature).slice(0, 20_000), on === true),
    setLengthOk: (signature, on) => svc.setLengthOk(String(signature), on === true),
    requestThumbs: (fileIds) => svc.requestThumbs(strList(fileIds, 300)),
    pauseThumbs: (paused) => svc.setThumbsPaused(paused === true),
    retryThumbs: () => svc.retryThumbs(),
    // 대표 장면: 정해 둔 위치만 받는다 (화면이 보낸 숫자를 그대로 쓰지 않는다)
    pickThumb: (fileId, fraction) => {
      const at = THUMB_PICKS.find((p) => p === Number(fraction))
      if (at === undefined) throw new Error('고를 수 없는 장면 위치입니다')
      return svc.pickThumb(textArg(fileId, 40, '파일 번호'), at)
    },
    setOptions: (patch) => svc.setOptions(patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {}),
    takeAdded: () => svc.takeAdded(),
    playStats: () => svc.playStats(),
    playHistory: (key) => svc.playHistory(String(key).slice(0, 1000)),
    recentPlays: () => svc.recentPlays(),
    // 자막 만들기: 목록에 있고 자막이 없는 파일만 AutoSubtitle 창의 대기열로 (넣으면 번역 서버를 끈다)
    makeSubtitles: (fileIds) => {
      // 공개 배포판에는 자막 만들기가 없다 (AutoSubtitle은 소유자 PC에만 있다)
      if (!FEATURES.subtitles) throw new Error('이 판에는 자막 만들기가 없습니다')
      return svc.makeSubtitles(strList(fileIds, 1000))
    },
    autoSubtitle: () => svc.autoSubtitle(),
    subtitleHistory: () => svc.subtitleHistory(),
    // 옮기기: 화면에서 계획을 보여 주고 한 번 더 물은 뒤에만 부른다. 옮길 곳은 등록한 영상 폴더 안만 (main이 다시 확인한다)
    // 화면이 보낸 요청은 moveRequestFrom이 다시 확인한다 (파일 수, 너무 긴 경로는 자르지 않고 거절)
    actorGroups: () => svc.actorGroups(),
    organizePreview: () => svc.organizePreview(),
    organizeRun: (token) => svc.organizeRun(textArg(token, 64, '계획 번호')),
    movePlan: (req) => svc.movePlan(moveRequestFrom(req)),
    move: (req) => svc.move(moveRequestFrom(req)),
    cancelMove: () => svc.cancelMove(),
    moves: () => svc.moves(),
    undoMove: (batch) => svc.undoMove(textArg(batch, 100, '기록 번호')),
    moveDirs: (rootId, rel) => svc.moveDirs(textArg(rootId, 100, '영상 폴더 번호'), textArg(rel, 1000, '폴더 경로')),
    moveJournal: () => svc.moveJournal(),
    // 드라이브가 빠진 원본 지우기 기록은 화면이 두 번 확인받고 true를 보낼 때만 버린다 (true가 아닌 값은 모두 false)
    discardMoveJournal: (allowStranded) => svc.discardMoveJournal(allowStranded === true),
    takeNotices: () => svc.takeNotices(),
  }
}
