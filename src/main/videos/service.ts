// "내 영상": 등록한 영상 폴더를 훑어 품번으로 작품과 잇는다.
// 기록은 모두 data\videos에 둔다 (store.ts). 드라이브가 빠져 있어도 마지막 목록은 그대로 보여 주고, 다시 꽂으면 알아서 훑는다.
// 이 파일은 IPC와 앱이 쓰는 입구다. 일은 역할별 파일이 한다:
//   store 기록 · scanner 훑기·드라이브·새 영상 · media 영상 정보·썸네일 · roots 폴더 등록·규칙 · relink 품번 잇기·이름 바꾸기 · files 재생목록
//   rating 내 평점 (이름의 ㅁ) · trash 휴지통으로 (작품 탭에서 고른 것, 윈도우 휴지통만)
//   codeNames 품번 이름으로 바꾸기 (고른 폴더·모든 영상 폴더의 이름을 정식 품번으로, 새 이름은 codeName)
//   plays 재생 로그·재생 통계
//   potplayer PotPlayer에서 바로 연 재생 (PotPlayer 레지스트리 목록을 읽기만 한다. 앱이 연 재생 기록과 합쳐 보낸다)
//   subtitles 자막 만들기 (자막 없는 영상을 AutoSubtitle 창의 대기열로)
//   move 옮기기 (잘라내기, 등록한 영상 폴더 안으로. 역할별로 move/에 나눴다. 공용 파일 도구는 fileOps)
//   listing 화면에 보낼 목록 (영상 정보·썸네일·저장 폴더 표시를 붙인다)
import fs from 'node:fs'
import path from 'node:path'
import type { Worker } from 'node:worker_threads'
import type { StartupNotices } from '../startupNotices'
import {
  type DirInfo,
  type DirRule,
  type MediaInfoLite,
  type MoveDir,
  type MoveEntry,
  type MoveJournalInfo,
  type MovePlan,
  type MoveProgress,
  type MoveRequest,
  type MoveResult,
  type PlayEntry,
  type DedupeEntry,
  type DedupeRequest,
  type DedupeResult,
  type DriveSpace,
  type QbitInfo,
  type RatingResult,
  type AutoSubtitleInfo,
  type CodeNamePlan,
  type CodeNameProgress,
  type CodeNameRequest,
  type CodeNameResult,
  type CodeNameTarget,
  type CodeNameUndoResult,
  type SubtitleSendResult,
  type TrashRequest,
  type TrashResult,
  type PlayHistory,
  type PlayStats,
  type RenameEntry,
  type RenameResult,
  type VideoListing,
  type VideoOptions,
  type VideoRootInfo,
  type VideosAdded,
  type VideoStatus,
} from '@shared/videoTypes'
import { appendLog, VIDEOS_LOG_MAX } from '../appLog'
import { DATA, VIDEO_FILES } from '../dataFiles'
import { JsonStore } from '../jsonStore'
import { pendingWorkReason } from '../restore'
import { actorGroups, isOrganizeInbox, locations, planOrganize } from './organize'
import { moveOrganized } from './move'
import type { CatalogFile } from './catalogReader'
import { codeNamesBusy, discardCodeNamePending, planCodeNames, recoverCodeNames, runCodeNames, undoCodeNames, type CodeNameEnv } from './codeNames'
import type { VideoCtx } from './context'
import { playlistEntries } from './files'
import { capturePlayTarget, listedPlayTarget, resolveRecentPlay } from './playTarget'
import { listedFiles } from './listing'
import { VideoMedia } from './media'
import {
  cancelMove,
  cleanLeftovers,
  discardMoveJournal,
  reviveStranded,
  moveBusy,
  moveDirs,
  moveFiles,
  moveJournal,
  movePlan,
  pendingRoots,
  realMoveFs,
  recoverMove,
  removedMoveRootNotice,
  undoMove,
  type MoveEnv,
  type MoveFs,
} from './move'
import type { PlaylistEntry } from './playlist'
import { addPlay, addPlaylist, PlayLog, playHistory, playStats, recentPlays } from './plays'
import { recentWindow, type RecentWindow } from './interest'
import { appMoves, cleanPotState, EMPTY_POT, mergePlayed, mergePlayLog, ownedFinder, PotPlayerHistory } from './potplayer'
import { readQbitInfo, readQbitPaths, type QbitPaths } from './qbit'
import { driveSpaces } from './space'
import { dedupe, dedupeBusy, dedupeToken, discardDedupeJournal, pendingDedupeRoots, recoverDedupe, setNotDup, undoDedupe } from './dedupe'
import { setLengthOk } from './lengthReview'
import { RatingQueue, type RatingOperation } from './ratingQueue'
import { accept, assign, reject, undoRename } from './relink'
import { addRoot, listDirs, removeRoot, setRule } from './roots'
import { VideoScanner } from './scanner'
import { cleanOptions, VideoStore } from './store'
import { autoSubtitleInfo, makeSubtitles, type AutoSubtitleDeps } from './subtitles'
import { SubtitleHistory } from './subtitleHistory'
import { findFfmpeg } from './thumbs'
import { trashBusy, trashFiles, type TrashItem } from './trash'
import type { NetworkDriveCheck } from './drives'

export interface VideoServiceDeps {
  /** 경로를 잃은 손상 기록 등 앱을 켤 때 알릴 것 */
  startupNotices?: Pick<StartupNotices, 'add'>
  /** CoverViewer\data\videos */
  dir: string
  toolsDir: string
  catalog: CatalogFile
  nameOverrides?: () => import('@shared/types').NameOverrides
  createWorker: () => Worker
  emitListing: (l: VideoListing) => void
  emitStatus: (s: VideoStatus) => void
  emitThumb: (id: string, duration: number | null) => void
  /** 새로 읽은 영상 정보 (2초마다 모아서) */
  emitMedia?: (batch: Record<string, MediaInfoLite>) => void
  qbit?: () => QbitPaths
  /** ffmpeg 찾기 (검증에서는 끈다) */
  ffmpeg?: () => string | null
  /** 새로 들어온 영상 알림 */
  emitAdded?: (a: VideosAdded) => void
  /** 재생 기록이 바뀜 */
  emitPlayed?: (played: Record<string, PlayEntry>) => void
  /** qBittorrent 저장 폴더 지켜보기의 기다리는 시간 (검증에서 줄인다) */
  watchDelays?: { debounceMs: number; stableMs: number }
  /** 장면 썸네일 jpg → dHash (품번 없는 영상의 중복 찾기, 앱은 thumbHash.ts) */
  thumbHash?: (jpg: string) => string | null
  /** 자막 만들기: AutoSubtitle 폴더, 넣은 뒤 할 일(번역 서버 끄기). 시험에서는 가짜 spawn */
  autoSubtitle?: AutoSubtitleDeps
  /** 옮기는 중 (화면의 진행 막대) */
  emitMoveProgress?: (p: MoveProgress) => void
  /** 옮기기의 파일 작업 (시험에서 다른 드라이브·잠긴 파일·빈 공간을 흉내 낸다) */
  moveFs?: Partial<MoveFs>
  /** 폴더를 등록할 때 드라이브 이름 읽기 (앱은 drives.ts의 driveLabel. Windows에서 PowerShell을 띄우므로 시험에서는 끈다) */
  driveLabel?: (p: string) => Promise<string | null>
  /**
   * PotPlayer 재생 위치 기억 목록 읽기 (앱은 potplayer.ts의 readRememberFiles: 레지스트리를 읽기만 한다). tmpFile은 data\videos 안의 임시 파일.
   * 없으면 읽지 않는다 (시험은 가짜 글을 준다. 진짜 레지스트리를 읽지 않게)
   */
  potplayer?: (tmpFile: string) => Promise<string | null>
  /** 설정 "PotPlayer 재생 기록 읽기" (없으면 켬). 끄면 위의 읽기를 부르지 않는다 */
  potplayerOn?: () => boolean
  /** 설정의 qBittorrent 추가 확인 (없으면 켬). 화면의 생략 요청 대신 main 설정을 읽는다 */
  qbitConfirm?: () => boolean
  /** 중요한 작업 결과를 로그 화면에 남긴다 */
  reportOperation?: (entry: RatingOperation) => void
}

/**
 * 앱을 켤 때: 지난번 중복 정리·옮기기가 도중에 끊겼으면 원래대로 돌리거나 마저 한다. 알릴 글은 그때그때 log에 남기고 모아 돌려준다.
 * 기록만 버릴 때 드라이브가 빠져 못 지운 앱의 임시 복사본을 드라이브가 다시 연결돼 지웠으면 그것도 알린다 (소유자가 모르게 파일을 지우지 않는다).
 * 무엇이 잘못돼도 켜기는 멈추지 않는다 (옮기기 기록은 남겨 두고 옮긴 기록 창에서 보인다)
 */
function recoverInterrupted(ctx: VideoCtx, remove: (file: string) => void, log: (line: string) => void, startup?: Pick<StartupNotices, 'add'>): string[] {
  const notes: string[] = []
  // 순서는 예전 그대로: 중복 정리 되찾기 → 임시 복사본 정리 (예전에는 recoverMove 첫머리에서 했다) → 옮기기 되찾기
  // 지운 파일은 cleanLeftovers가 하나씩 log에 남기므로 요약은 화면 알림에만 넣는다
  const leftovers = (): null => {
    try {
      const cleaned = cleanLeftovers(ctx, log)
      if (cleaned) notes.push(`버린 옮기기 기록의 임시 복사본 ${cleaned}개를 정리했습니다 (드라이브가 다시 연결됐습니다)`)
    } catch {
      // 다음에 다시 지운다
    }
    // 드라이브가 빠진 채 버린 원본 지우기 기록의 임시 파일: 다시 연결됐으면 보이는 이름으로 (지우지 않는다). 글은 reviveStranded가 log에도 남긴다
    try {
      notes.push(...reviveStranded(ctx, log))
    } catch {
      // 다음에 다시 본다
    }
    return null
  }
  const recoverDup = () => {
    const result = recoverDedupe(ctx)
    if (result.quarantined && startup) {
      startup.add(result.note)
      if (result.note) log(result.note)
      return null
    }
    return result.note
  }
  for (const recover of [recoverDup, leftovers, () => recoverMove(ctx, remove, log).note, () => recoverCodeNames(ctx, log)]) {
    let note: string | null
    try {
      note = recover()
    } catch (e) {
      note = `지난번 작업을 정리하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`
    }
    if (!note) continue
    log(note)
    notes.push(note)
  }
  return notes
}

/** 옮기는 중일 때 파일을 건드리는 작업이 받는 글 */
const MOVING = '파일을 옮기는 중입니다. 끝난 뒤에 하세요'
/** 중복 정리 중일 때 파일을 건드리는 작업이 받는 글 */
const DEDUPING = '중복 정리 중입니다. 끝난 뒤에 하세요'
/** 휴지통으로 보내는 중일 때 파일을 건드리는 작업이 받는 글 */
const TRASHING = '휴지통으로 보내는 중입니다. 끝난 뒤에 하세요'
/** 품번 이름으로 바꾸는 중(또는 그 묶음을 되돌리는 중)일 때 파일을 건드리는 작업이 받는 글 */
const CODE_NAMING = '품번 이름으로 바꾸는 중입니다. 끝난 뒤에 하세요'

/** 무엇이 돌고 있으면 막는지와 그 글 */
interface Lock {
  busy: () => boolean
  message: string
}
const moving = (message = MOVING): Lock => ({ busy: () => moveBusy(), message })
const deduping = (message = DEDUPING): Lock => ({ busy: () => dedupeBusy(), message })
const trashing = (message = TRASHING): Lock => ({ busy: () => trashBusy(), message })
const codeNaming = (message = CODE_NAMING): Lock => ({ busy: () => codeNamesBusy(), message })

/**
 * 파일을 건드리는 작업끼리 막는 규칙 (여기 한곳에 둔다): 작업마다 무엇이 돌고 있으면 막는지와 그 글 (앞의 것부터 본다).
 * 옮기는 동안에는 옮기는 파일을 건드리지 않게 이름 바꾸기·평점·중복 정리·영상 폴더 빼기·휴지통을, 중복 정리 중에는 정리하는 파일을
 * 건드리지 않게 이름 바꾸기·평점·영상 폴더 빼기·옮기기·되돌리기·휴지통을, 휴지통으로 보내는 중에는 이름 바꾸기·평점·중복 정리·
 * 영상 폴더 빼기·옮기기·되돌리기를, 품번 이름으로 바꾸는 중에는 이름 바꾸기·평점·중복 정리·영상 폴더 빼기·옮기기·되돌리기·휴지통을 막는다.
 * 그 밖의 막기는 그 작업 안에 있다: 다른 옮기기·기록만 버리기는 move.ts (정리 중·휴지통 중인지도), 다른 정리·정리 되돌리기는 dedupe.ts, 다른 휴지통은 trash.ts,
 * 다른 품번 이름으로 바꾸기·그 묶음 되돌리기는 codeNames.ts.
 */
const FILE_LOCKS = {
  /** 품번 이름 바꾸기(assign·accept의 rename)·이름 바꾸기 되돌리기 */
  rename: [moving(), deduping(), trashing(), codeNaming()],
  rating: [moving(), deduping(), trashing(), codeNaming()],
  /** 중복 정리·정리 되돌리기 */
  dedupe: [moving(), trashing(), codeNaming()],
  /** 동기 작업이며 파일은 바꾸지 않는다. 실행 중인 작업의 진행 기록을 건드리지 않게 막는다 */
  discardDedupe: [moving(), deduping(), trashing(), codeNaming()],
  removeRoot: [
    moving('파일을 옮기는 중입니다. 끝난 뒤에 빼세요'),
    deduping('중복 정리 중입니다. 끝난 뒤에 빼세요'),
    trashing('휴지통으로 보내는 중입니다. 끝난 뒤에 빼세요'),
    codeNaming('품번 이름으로 바꾸는 중입니다. 끝난 뒤에 빼세요'),
  ],
  move: [
    deduping('중복 정리 중입니다. 끝난 뒤에 옮기세요'),
    trashing('휴지통으로 보내는 중입니다. 끝난 뒤에 옮기세요'),
    codeNaming('품번 이름으로 바꾸는 중입니다. 끝난 뒤에 옮기세요'),
  ],
  undoMove: [
    deduping('중복 정리 중입니다. 끝난 뒤에 되돌리세요'),
    trashing('휴지통으로 보내는 중입니다. 끝난 뒤에 되돌리세요'),
    codeNaming('품번 이름으로 바꾸는 중입니다. 끝난 뒤에 되돌리세요'),
  ],
  /** 휴지통으로 (작품 탭에서 고른 것) */
  trash: [moving(), deduping(), codeNaming()],
  /** 품번 정하기(검수 승인·직접 지정·틀림, 이름을 바꾸지 않아도): 품번 이름으로 바꾸는 중이면 뒤 파일이 낡은 품번으로 바뀌지 않게 */
  relink: [codeNaming()],
  /** 품번 이름으로 바꾸기와 그 묶음 되돌리기 (고른 폴더·모든 영상 폴더) */
  codeNames: [moving(), deduping(), trashing()],
} satisfies Record<string, Lock[]>

/** 그 작업을 지금 해도 되는지. 막히면 예외 (async 메서드 안에서 부르면 거절된 Promise가 된다) */
function assertFilesFree(job: keyof typeof FILE_LOCKS): void {
  for (const lock of FILE_LOCKS[job]) if (lock.busy()) throw new Error(lock.message)
}

export class VideoService {
  private submissions: SubtitleHistory
  private store: VideoStore
  private media: VideoMedia
  private scanner: VideoScanner
  private ctx: VideoCtx
  private ratingQueue: RatingQueue
  /** 재생 로그 (plays.jsonl) */
  private plays: PlayLog
  /** PotPlayer에서 바로 연 재생 (potplayer.json). 화면·통계에는 앱이 연 재생 기록과 합쳐 보낸다 */
  private pot: PotPlayerHistory
  private statusTimer: NodeJS.Timeout | null = null
  /** 켤 때 정리한 것(끊긴 중복 정리·옮기기)의 알림. 화면이 takeNotices로 한 번 가져간다 */
  private notices: string[] = []
  private organizeTimer: NodeJS.Timeout | null = null
  private autoOrganizing = false
  private closing = false

  constructor(private deps: VideoServiceDeps) {
    this.store = new VideoStore(deps.dir)
    this.submissions = new SubtitleHistory(path.join(deps.dir, VIDEO_FILES.subtitleHistory), this.store)
    this.media = new VideoMedia(this.store, path.join(deps.dir, VIDEO_FILES.thumbsDir), {
      findFfmpeg: () => (deps.ffmpeg ? deps.ffmpeg() : findFfmpeg(deps.toolsDir)),
      onProgress: () => this.statusSoon(),
      onThumb: (id, duration) => deps.emitThumb(id, duration),
      onMedia: (batch) => deps.emitMedia?.(batch),
      hash: deps.thumbHash,
      onHashes: () => this.changed(),
    })
    this.scanner = new VideoScanner({
      store: this.store,
      media: this.media,
      catalog: deps.catalog,
      createWorker: deps.createWorker,
      qbit: () => this.qbit(),
      changed: () => this.changed(),
      emitStatus: () => deps.emitStatus(this.status()),
      emitAdded: deps.emitAdded,
      watchDelays: deps.watchDelays,
    })
    this.ctx = {
      store: this.store,
      media: this.media,
      scanner: this.scanner,
      catalog: deps.catalog,
      nameOverrides: () => deps.nameOverrides?.() ?? {},
      changed: () => this.changed(),
    }
    this.ratingQueue = new RatingQueue(this.ctx, {
      assertFree: () => assertFilesFree('rating'),
      qbit: () => this.qbit(),
      qbitConfirm: () => deps.qbitConfirm?.() !== false,
      report: (entry) => {
        this.log(`[평점 ${entry.level}] ${entry.message}`)
        try {
          deps.reportOperation?.(entry)
        } catch {
          // 화면 로그를 남기지 못해도 파일 작업 결과와 예약은 바꾸지 않는다.
        }
      },
    })
    this.plays = new PlayLog(path.join(deps.dir, VIDEO_FILES.plays))
    const readPot = deps.potplayer
    this.pot = new PotPlayerHistory(
      new JsonStore(path.join(deps.dir, VIDEO_FILES.potplayer), EMPTY_POT, cleanPotState),
      readPot ? () => readPot(path.join(deps.dir, VIDEO_FILES.potplayerRead)) : null,
      () => deps.potplayerOn?.() ?? true,
    )
  }

  /** 앱을 켤 때: 드라이브를 찾고 모든 폴더를 훑는다. 그 뒤로는 15초마다 드라이브가 꽂혔는지 본다. */
  init(): void {
    this.store.locateAll()
    // 지난번 중복 정리·옮기기가 도중에 끊겼으면 원래대로 돌리거나 마저 한다. 알릴 글은 data\logs\videos.log와 화면(takeNotices)에
    this.notices.push(...recoverInterrupted(this.ctx, this.moveEnv().fs.remove, (line) => this.log(line), this.deps.startupNotices))
    this.media.updateTargets()
    this.scanner.updateWatcher()
    // 첫 훑기가 끝나면 PotPlayer에서 바로 연 재생을 읽는다 (그새 받은 파일도 목록에 들어온 뒤에)
    void this.scanner.scan().finally(() => {
      void this.syncPotPlayer(true)
      const o = this.store.state.get().options.organize
      if (o?.enabled && isOrganizeInbox(o)) void this.organizeTick()
    })
    this.scanner.startDriveTimer()
    this.ratingQueue.start()
    this.armOrganizer()
  }

  // ---------- 상태 ----------

  private qbit(): QbitPaths {
    return (this.deps.qbit ?? readQbitPaths)()
  }

  /** qBittorrent 설정을 읽은 결과 (설정 화면용. 읽기만 한다) */
  qbitInfo(): QbitInfo {
    return this.deps.qbit ? { state: 'read', file: null, ...this.deps.qbit(), error: null } : readQbitInfo()
  }

  /** 연결된 영상 폴더의 드라이브 남은 공간 (폴더 관리·통계가 열릴 때 잰다) */
  driveSpace(): DriveSpace[] {
    return driveSpaces(this.store.state.get().roots.map((r) => this.store.rootInfo(r)))
  }

  status(): VideoStatus {
    return { scanning: this.scanner.scanning, message: this.scanner.message, thumbs: this.media.status() }
  }

  private statusSoon(): void {
    if (this.statusTimer) return
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null
      this.deps.emitStatus(this.status())
    }, 500)
  }

  listing(): VideoListing {
    // 훑은 목록에 영상 정보·썸네일·저장 폴더 표시를 붙인다 (listing.ts)
    const files = listedFiles(this.store, this.media, this.qbit())
    return {
      roots: this.store.state.get().roots.map((r) => this.store.rootInfo(r)),
      files,
      status: this.status(),
      options: this.store.state.get().options,
      notDup: this.store.state.get().notDup,
      lengthOk: this.store.state.get().lengthOk,
      pendingDedupe: this.store.state.get().pendingDedupe,
      dedupeToken: dedupeToken(this.store.state.get().pendingDedupe),
      dedupeArchives: this.store.state.get().dedupeArchives ?? [],
    }
  }

  private changed(): void {
    this.deps.emitListing(this.listing())
  }

  // ---------- 훑기·드라이브·새 영상 (scanner) ----------

  /** 드라이브 확인. focus면(창으로 돌아옴) 오래전에 훑은 폴더도 다시 훑는다. */
  checkDrives(focus: boolean): Promise<void> {
    return this.scanner.checkDrives(focus)
  }

  /** 폴더를 훑는다 (없으면 전부). 이미 훑는 중이면 끝난 뒤에 이어서 한다. */
  scan(ids?: string[]): Promise<void> {
    return this.scanner.scan(ids)
  }

  /** 새 영상 알림을 가져간다 (화면이 알림을 받거나 처음 뜰 때). 같은 알림을 두 번 보이지 않게 비운다. */
  takeAdded(): VideosAdded | null {
    return this.scanner.takeAdded()
  }

  /** 내 영상 설정 (창으로 돌아올 때 다시 훑기) */
  setOptions(patch: Partial<VideoOptions>): VideoOptions {
    const options = cleanOptions({ ...this.store.state.get().options, ...patch })
    if (patch.organize && options.organize) {
      const old = this.store.state.get().options.organize
      const next = options.organize
      if (
        next.enabled ||
        (next.sourceRoot &&
          next.targetRoot &&
          (next.sourceRoot !== old?.sourceRoot || next.sourceDir !== old?.sourceDir || next.targetRoot !== old?.targetRoot || next.targetDir !== old?.targetDir))
      )
        locations(this.ctx, next, this.moveEnv())
      if (next.enabled && (!next.sourceRoot || !next.targetRoot)) throw new Error('정리 폴더를 먼저 지정하세요')
      const same =
        old &&
        old.enabled &&
        next.enabled &&
        old.sourceRoot === next.sourceRoot &&
        old.sourceDir === next.sourceDir &&
        old.targetRoot === next.targetRoot &&
        old.targetDir === next.targetDir &&
        old.rename === next.rename &&
        old.cross === next.cross
      next.since = next.enabled ? (same ? old.since : Date.now()) : 0
      if (this.autoOrganizing) cancelMove()
    }
    this.store.state.update((s) => ({ ...s, options }))
    if (patch.organize) this.armOrganizer()
    this.changed()
    return options
  }

  // ---------- 폴더 등록·규칙 (roots) ----------

  addRoot(dir: string): Promise<VideoRootInfo> {
    return addRoot(this.ctx, dir, this.deps.driveLabel)
  }

  /** 영상 폴더 빼기: 옮기는 중이거나 끝나지 않은 옮기기 기록이 그 폴더를 가리키면 막는다 (기록을 정리할 수 없게 된다) */
  removeRoot(id: string): void {
    assertFilesFree('removeRoot')
    if (pendingDedupeRoots(this.store).includes(id))
      throw new Error('끝나지 않은 중복 정리 기록이 이 영상 폴더를 가리킵니다. 내 영상 › 정리 기록에서 대상을 확인하고 복구한 뒤 빼세요')
    if (pendingRoots(this.ctx).includes(id))
      throw new Error('끝나지 않은 옮기기 기록이 이 영상 폴더를 가리킵니다. 내 영상 › 폴더별 › 옮긴 기록에서 정리하거나 "기록만 버리기"를 누른 뒤 빼세요')
    const notice = removedMoveRootNotice(this.ctx, id)
    if (notice && !this.log(notice)) throw new Error('남은 임시 파일 위치를 보관하지 못해 영상 폴더 등록을 빼지 않았습니다 (로그 폴더를 확인하세요)')
    removeRoot(this.ctx, id)
  }

  setRule(id: string, rel: string, rule: DirRule | null): Promise<void> {
    return setRule(this.ctx, id, rel, rule)
  }

  /** 영상 폴더 안의 폴더 두 단계 (규칙 정하기 화면) */
  dirs(id: string): DirInfo[] {
    return listDirs(this.store, id)
  }

  // ---------- 파일 (files) ----------

  /** 이어서 재생할 파일 (고른 순서대로). 드라이브가 빠졌거나 없는 파일은 뺀다. */
  playlistEntries(ids: string[]): { entries: PlaylistEntry[]; skipped: number } {
    return playlistEntries(this.store, this.media, ids)
  }

  /** 재생·폴더 열기에 쓸 전체 경로. 드라이브가 빠져 있으면 예외. */
  pathOf(id: string): string {
    return this.store.pathOf(id)
  }

  // ---------- 재생 기록 ----------

  /** 앱에서 재생한 것을 남긴다 (품번 없는 파일은 이름·크기로). 재생 로그에도 한 줄 */
  recordPlay(id: string): void {
    addPlay(this.store.played, this.plays, this.store.find(id).file, Date.now(), capturePlayTarget(this.store, id))
    this.deps.emitPlayed?.(this.playedMap())
  }

  /** 재생 기록: 앱에서 연 것(played.json) + PotPlayer에서 바로 연 것 (potplayer.json) */
  playedMap(): Record<string, PlayEntry> {
    return mergePlayed(this.store.played.get(), this.pot.played())
  }

  /** 재생 로그: 앱에서 연 것 + PotPlayer에서 알아챈 것 (시각 순) */
  private playLog() {
    return mergePlayLog(this.plays.entries(), this.pot.log())
  }

  /**
   * PotPlayer 재생 위치 기억 목록(레지스트리, 읽기만)을 읽어 그새 PotPlayer에서 바로 연 내 영상을 재생 기록에 더한다.
   * 켤 때 첫 훑기 뒤(force)와 창으로 돌아올 때 (2분에 한 번까지). 재생 기록이 바뀌면 화면에 보낸다. 바뀌었으면 true
   */
  async syncPotPlayer(force = false): Promise<boolean> {
    const changed = await this.pot.sync(
      () => ({
        finder: () =>
          ownedFinder(
            this.store.state.get().roots.map((r) => ({ id: r.id, path: r.path, current: this.store.current.get(r.id) ?? null })),
            this.store.index.get(),
            // PotPlayer 목록에 남은 옛 경로 → 앱이 옮긴 지금 파일
            appMoves(this.store.state.get()),
          ),
        appPlayed: this.store.played.get(),
        appLog: this.plays.entries(),
        target: (file) => capturePlayTarget(this.store, file.id),
      }),
      force,
    )
    if (changed) this.deps.emitPlayed?.(this.playedMap())
    return changed
  }

  /** 이어서 재생으로 연 재생목록 (무엇을 실제로 봤는지 몰라 작품 재생으로 세지 않는다) */
  recordPlaylist(name: string, count: number): void {
    addPlaylist(this.plays, name, count)
  }

  /** 내 영상 → 통계의 "재생" */
  playStats(): PlayStats {
    return playStats(this.playLog(), this.playedMap())
  }

  /** 통계 › 재생의 최근 관심 변화: 최근 재생을 품번마다 센 것과 날짜 모르는 재생 (출처별로 따로 센다) */
  recentWindow(now = Date.now()): RecentWindow {
    return recentWindow(this.plays.entries(), this.store.played.get(), this.pot.log(), this.pot.played(), now)
  }

  /** 한 작품(열쇠는 playKey)의 재생 날짜 */
  playHistory(key: string): PlayHistory {
    return playHistory(this.playLog(), this.playedMap(), key)
  }

  /** 최근 재생 목록. 날짜를 모르는 횟수도 출처별로 남기므로 합치기 전 기록을 넘긴다 */
  recentFile(request: unknown) {
    return resolveRecentPlay(this.store, this.plays.entries(), this.pot.log(), request)
  }

  recentPlays() {
    const files = new Map(Object.values(this.store.index.get()).flatMap((list) => list.map((f) => [f.id, f] as const)))
    return recentPlays(this.plays.entries(), this.store.played.get(), this.pot.log(), this.pot.played(), (entry) => listedPlayTarget(this.store, entry.target, files)?.id)
  }

  // ---------- 품번 잇기·이름 바꾸기 (relink) ----------

  /** 품번을 정한다 (null: 품번 없음으로 확정). rename이면 파일 이름 속 품번 부분만 고친다. */
  assign(ids: string[], code: string | null, rename: boolean): RenameResult {
    assertFilesFree('relink')
    if (rename) assertFilesFree('rename')
    return assign(this.ctx, ids, code, rename)
  }

  /** 검수 목록에서 고른 것을 후보 품번으로 잇는다 */
  accept(ids: string[], rename: boolean): RenameResult {
    assertFilesFree('relink')
    if (rename) assertFilesFree('rename')
    return accept(this.ctx, ids, rename)
  }

  reject(ids: string[]): void {
    assertFilesFree('relink')
    reject(this.ctx, ids)
  }

  renames(): RenameEntry[] {
    return this.store.state.get().renames
  }

  undoRename(entryId: string): void {
    assertFilesFree('rename')
    undoRename(this.ctx, entryId)
  }

  // ---------- 품번 이름으로 바꾸기 (codeNames) ----------

  private codeNameEnv(): CodeNameEnv {
    const env = this.moveEnv()
    return { qbit: env.qbit(), volume: env.fs.volume, qbitConfirm: this.deps.qbitConfirm?.() !== false, log: (line) => this.log(line) }
  }

  /** 미리 보기: 대상 폴더에서 바꿀 영상 수·건너뛸 까닭·예 (파일은 건드리지 않는다) */
  codeNamePlan(target: CodeNameTarget): CodeNamePlan {
    return planCodeNames(this.ctx, target, this.codeNameEnv()).plan
  }

  /** 미리 본 계획(token) 그대로일 때만 대상 폴더의 영상 이름을 정식 품번으로 바꾼다. 못 바꾼 파일은 그대로 두고 까닭을 돌려준다 */
  async codeNames(req: CodeNameRequest, progress?: (p: CodeNameProgress) => void): Promise<CodeNameResult> {
    assertFilesFree('codeNames')
    return runCodeNames(this.ctx, req, this.codeNameEnv(), progress)
  }

  /** 품번 이름으로 한 번에 바꾼 묶음을 되돌린다 (하나씩 되돌리기와 같은 길) */
  async undoCodeNames(batch: string): Promise<CodeNameUndoResult> {
    assertFilesFree('codeNames')
    return undoCodeNames(this.ctx, batch, (line) => this.log(line))
  }

  /** 끊긴 품번 이름으로 바꾸기의 판단 못 한 진행 기록을 기록만 버린다 (파일은 그대로) */
  discardCodeNamePending(entryId: string): void {
    assertFilesFree('codeNames')
    discardCodeNamePending(this.ctx, entryId, (line) => this.log(line))
  }

  // ---------- 내 평점 (rating) ----------

  /** 평점(0~4)을 파일 이름의 ㅁ 부분에 쓴다 */
  setRating(ids: string[], rating: number): RatingResult {
    assertFilesFree('rating')
    return this.ratingQueue.request(ids, rating)
  }

  /** 종료 대기(탭 상태 저장·파일 작업 마무리)에 들어가기 전에 평점 예약 실행과 알림을 마친다. */
  stopRatingQueue(): void {
    this.ratingQueue.stop()
  }

  // ---------- 휴지통으로 (trash) ----------

  /** 작품 탭에서 고른 파일을 같은 이름 자막과 함께 삭제 (로컬 휴지통, 확인된 네트워크는 직접 삭제). 못 보낸 파일은 그대로 두고 까닭을 돌려준다 */
  async trash(req: TrashRequest, trashItem: TrashItem, isNetwork?: NetworkDriveCheck): Promise<TrashResult> {
    assertFilesFree('trash')
    const env = this.moveEnv()
    const confirmed = this.deps.qbitConfirm?.() === false ? { ...req, torrentOk: true } : req
    return trashFiles(this.ctx, confirmed, trashItem, { qbit: env.qbit(), volume: env.fs.volume, log: (line) => this.log(line), isNetwork })
  }

  // ---------- 중복 정리 (dedupe) ----------

  /** 한 묶음: 남길 파일을 고른 자리에 두고 나머지는 휴지통으로 (rename은 시험용) */
  async dedupe(req: DedupeRequest, trashItem: (file: string) => Promise<void>, rename?: (from: string, to: string) => void): Promise<DedupeResult> {
    assertFilesFree('dedupe')
    return dedupe(this.ctx, req, trashItem, rename)
  }

  /** 확인한 미해결 정리 기록만 보관하고 해제한다. 파일·이름은 그대로 둔다 */
  discardDedupeJournal(token: string): string {
    assertFilesFree('discardDedupe')
    const note = discardDedupeJournal(this.ctx, token)
    this.log(note)
    this.changed()
    return note
  }

  /** 중복 정리나 옮기기가 파일을 옮기는 중이거나 휴지통으로 보내는 중, 품번 이름으로 바꾸는 중 (앱을 끌 때 기다린다) */
  cleaning(): boolean {
    return dedupeBusy() || moveBusy() || trashBusy() || codeNamesBusy()
  }

  /**
   * 백업 되살리기(restore.ts)를 지금 예약하면 안 되는 까닭: 옮기기·중복 정리·휴지통으로 보내기가 도는 중이거나 끊긴 기록이 있으면.
   * withVideos(videos.json도 되살림)면 기록만 버린 옮기기가 남긴 것(지울 임시 복사본·이름을 붙일 파일)이 있어도
   */
  restoreBlock(withVideos = true): string | null {
    if (moveBusy()) return MOVING
    if (dedupeBusy()) return DEDUPING
    if (trashBusy()) return TRASHING
    if (codeNamesBusy()) return CODE_NAMING
    return pendingWorkReason(this.store.state.get(), withVideos)
  }

  /** data\logs\videos.log에 한 줄 남긴다 (app.log·update.log의 100MB와 달리 500MB를 넘어야 videos.log.1로 돌린다: 원본을 지운 기록이 사라지지 않게. 기록을 못 남겨도 앱은 돈다) */
  private log(line: string): boolean {
    console.error(`[videos] ${line}`)
    return appendLog(path.join(this.deps.dir, '..', DATA.videosLog), `${new Date().toISOString()} ${line}`, VIDEOS_LOG_MAX)
  }

  dedupes(): DedupeEntry[] {
    return this.store.state.get().dedupes
  }

  undoDedupe(entryId: string): void {
    assertFilesFree('dedupe')
    undoDedupe(this.ctx, entryId)
  }

  setNotDup(signature: string, on: boolean): void {
    setNotDup(this.ctx, signature, on)
  }

  setLengthOk(signature: string, on: boolean): void {
    setLengthOk(this.ctx, signature, on)
  }

  // ---------- 자막 만들기 (subtitles) ----------

  /** 자막 없는 영상을 AutoSubtitle 창의 대기열로 보낸다 (고른 순서대로, 한 번에 MAX_SUBTITLE_SEND개까지) */
  makeSubtitles(ids: string[]): Promise<SubtitleSendResult> {
    const captured = this.submissions.capture(ids)
    return makeSubtitles(this.store, ids, this.deps.autoSubtitle, path.join(this.deps.dir, VIDEO_FILES.autoSubtitleDir), (paths, result) =>
      this.submissions.record(paths, captured, result),
    )
  }

  subtitleHistory() {
    return this.submissions.list()
  }

  /** 자막 만들기에 쓰는 AutoSubtitle 폴더와 찾았는지 (설정 화면) */
  autoSubtitle(): AutoSubtitleInfo {
    return autoSubtitleInfo(this.deps.autoSubtitle?.dir() ?? '')
  }

  // ---------- 옮기기 (move) ----------

  private moveEnv(): MoveEnv {
    return {
      fs: { ...realMoveFs, ...this.deps.moveFs },
      qbit: () => this.qbit(),
      emit: (p) => this.deps.emitMoveProgress?.(p),
      log: (line) => this.log(line),
    }
  }

  actorGroups() {
    return actorGroups(this.ctx)
  }
  private checkOrganizerQbit() {
    const q = this.qbitInfo()
    if (q.state === 'error' || q.categoryError || q.state === 'noappdata') throw new Error('qBittorrent 보호 설정을 읽지 못했습니다. 영상은 그대로 둡니다')
  }
  organizePreview() {
    this.checkOrganizerQbit()
    const o = this.store.state.get().options.organize
    if (!o) throw new Error('정리 설정을 저장하세요')
    return planOrganize(this.ctx, o, this.moveEnv()).preview
  }
  async organizeRun(token: string) {
    assertFilesFree('move')
    this.checkOrganizerQbit()
    const o = this.store.state.get().options.organize
    if (!o) throw new Error('정리 설정을 저장하세요')
    const env = this.moveEnv()
    return moveOrganized(this.ctx, env, () => {
      this.checkOrganizerQbit()
      const p = planOrganize(this.ctx, o, env)
      if (p.preview.token !== token) throw new Error('파일이나 설정이 바뀌었습니다. 다시 미리 보세요')
      if (this.store.state.get().options.organize !== o) throw new Error('설정이 바뀌었습니다')
      this.store.state.update((s) => ({ ...s, organizeHomes: p.homes }))
      if (!this.store.state.flush()) throw new Error('정리 기록을 저장하지 못했습니다')
      return p.items
    })
  }
  private armOrganizer() {
    if (this.organizeTimer) clearInterval(this.organizeTimer)
    this.organizeTimer = null
    if (this.store.state.get().options.organize?.enabled) {
      this.organizeTimer = setInterval(() => void this.organizeTick(true), 60_000)
      this.organizeTimer.unref()
    }
  }
  private async organizeTick(refreshInbox = false) {
    const o = this.store.state.get().options.organize
    if (!o?.enabled || !o.since || this.closing || this.autoOrganizing || this.scanner.scanning) return
    this.autoOrganizing = true
    try {
      assertFilesFree('move')
      this.checkOrganizerQbit()
      const env = this.moveEnv()
      if (refreshInbox && isOrganizeInbox(o)) {
        // NAS에서 받은 파일은 qBittorrent 감시 대상이 아니다. 대기 폴더가 비어 있지 않을 때만 다시 훑는다.
        const { source } = locations(this.ctx, o, env)
        if (!fs.readdirSync(source.abs).length) return
        await this.scanner.scan([o.sourceRoot])
        if (this.closing || this.store.state.get().options.organize !== o) return
        assertFilesFree('move')
        this.checkOrganizerQbit()
      }
      if (!planOrganize(this.ctx, o, env, true).items.length) return
      const result = await moveOrganized(this.ctx, env, () => {
        if (this.store.state.get().options.organize !== o) return []
        this.checkOrganizerQbit()
        const p = planOrganize(this.ctx, o, env, true)
        this.store.state.update((s) => ({ ...s, organizeHomes: p.homes }))
        if (!this.store.state.flush()) throw new Error('정리 기록을 저장하지 못했습니다')
        return p.items
      })
      this.log('배우별 자동 정리: ' + result.moved + '개 이동 · ' + result.failed.length + '개 실패')
      if (result.cancelled && this.store.state.get().options.organize === o) this.setOptions({ organize: { ...o, enabled: false } })
    } catch (e) {
      this.log('배우별 자동 정리 보류: ' + String(e))
    } finally {
      this.autoOrganizing = false
    }
  }
  /** 옮기기 계획 (옮길 곳 확인, 파일마다 같은·다른 드라이브와 건너뛸 까닭, 빈 공간) */
  movePlan(req: MoveRequest): MovePlan {
    return movePlan(this.ctx, req, this.moveEnv())
  }

  /** 고른 파일을 등록한 영상 폴더 안의 한 폴더로 옮긴다 (같은 드라이브는 이름 바꾸기, 다른 드라이브는 복사·비교한 뒤 원본 지우기) */
  async move(req: MoveRequest): Promise<MoveResult> {
    assertFilesFree('move')
    const confirmed = this.deps.qbitConfirm?.() === false ? { ...req, torrentOk: true } : req
    return moveFiles(this.ctx, confirmed, this.moveEnv())
  }

  /** 옮기기 취소 (복사하던 파일은 복사본만 지우고 원본은 그대로) */
  cancelMove(): void {
    cancelMove()
  }

  moves(): MoveEntry[] {
    return this.store.state.get().moves
  }

  /** 한 번에 옮긴 묶음을 같은 길로 되돌린다 */
  async undoMove(batch: string): Promise<MoveResult> {
    assertFilesFree('undoMove')
    return undoMove(this.ctx, batch, this.moveEnv())
  }

  /** 옮길 곳 고르기: 영상 폴더 안 한 폴더의 하위 폴더 */
  moveDirs(rootId: string, rel: string): MoveDir[] {
    return moveDirs(this.ctx, rootId, rel, this.qbit().temp)
  }

  /** 끝나지 않은 옮기기 진행 기록 (옮긴 기록 창) */
  moveJournal(): MoveJournalInfo | null {
    return moveJournal(this.ctx)
  }

  /**
   * 기록만 버리기: 숨은 임시 파일을 남기지 않고 진행 기록을 지운다 (원본을 지운 뒤의 하나뿐인 복사본은 보이는 이름으로). 한 일을 돌려준다.
   * allowStranded: 옮길 곳 드라이브가 빠진 원본 지우기 기록도 버린다 (화면이 두 번 확인받은 뒤. 그 파일은 다시 연결되면 보이는 이름으로)
   */
  discardMoveJournal(allowStranded = false): string {
    return discardMoveJournal(this.ctx, (line) => this.log(line), allowStranded)
  }

  /** 켤 때 정리한 것의 알림 (화면이 한 번 가져간다) */
  takeNotices(): string[] {
    return this.notices.splice(0)
  }

  /** 읽지 못해 기본값으로 시작한 내 영상 기록 파일 (data 기준 이름: videos\videos.json …). 그 파일은 쓰지 않는다. 켤 때 알림에 쓴다 */
  readFailures(): string[] {
    const pot = this.pot.store.readFailed ? [path.join(path.basename(this.deps.dir), VIDEO_FILES.potplayer)] : []
    return [...this.store.readFailures(), ...pot, ...(this.submissions.records.readFailed ? [path.join(DATA.videosDir, VIDEO_FILES.subtitleHistory)] : [])]
  }

  // ---------- 썸네일 (media) ----------

  requestThumbs(ids: string[]): void {
    this.media.request(ids)
  }

  setThumbsPaused(paused: boolean): void {
    this.media.setPaused(paused)
  }

  retryThumbs(): void {
    this.media.retry()
  }

  /** 대표 장면 바꾸기 (영상 파일은 읽기만 한다). 드라이브가 빠졌으면 pathOf가 예외 */
  pickThumb(id: string, fraction: number): Promise<boolean> {
    const file = this.store.pathOf(id)
    if (/\.(ifo|vob)$/i.test(file)) throw new Error('DVD는 대표 장면을 바꿀 수 없습니다')
    return this.media.pickThumb(id, file, fraction)
  }

  /** 썸네일 jpg (없으면 null) */
  thumbData(id: string): Promise<Buffer | null> {
    return this.media.thumbData(id)
  }

  flush(): void {
    this.submissions.records.flush()
    this.store.flush()
    this.media.flush()
    this.pot.store.flush()
  }

  async close(): Promise<void> {
    this.closing = true
    if (this.organizeTimer) clearInterval(this.organizeTimer)
    this.organizeTimer = null
    if (this.autoOrganizing) cancelMove()
    this.stopRatingQueue()
    this.scanner.stop()
    this.media.stop()
    this.flush()
    await this.scanner.terminate().catch(() => 0)
  }
}
