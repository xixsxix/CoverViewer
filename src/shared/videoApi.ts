// "내 영상" 화면이 쓰는 window.api.videos. 채널은 @shared/ipc의 표(IPC.videos)에 있다.
import type {
  AutoSubtitleInfo,
  CodeNamePlan,
  CodeNameProgress,
  CodeNameRequest,
  CodeNameResult,
  CodeNameTarget,
  CodeNameUndoResult,
  DedupeEntry,
  DedupeRequest,
  DedupeResult,
  DirInfo,
  DirRule,
  DriveSpace,
  MediaInfoLite,
  MoveDir,
  MoveEntry,
  MoveJournalInfo,
  MovePlan,
  MoveProgress,
  MoveRequest,
  MoveResult,
  PlayEntry,
  PlayHistory,
  PlayStats,
  QbitInfo,
  RatingResult,
  RecentPlay,
  RenameEntry,
  RenameResult,
  SubtitleSendResult,
  TrashRequest,
  TrashResult,
  VideoListing,
  VideoOptions,
  VideoRootInfo,
  VideosAdded,
  VideoStatus,
} from './videoTypes'

type Off = () => void

export interface VideosApi {
  list(): Promise<VideoListing>
  /** 폴더를 다시 훑는다 (없으면 전부) */
  rescan(rootId?: string): Promise<void>
  /** 폴더 고르기 창을 띄워 영상 폴더를 추가한다 */
  addRoot(): Promise<VideoRootInfo | null>
  removeRoot(rootId: string): Promise<void>
  dirs(rootId: string): Promise<DirInfo[]>
  /** 연결된 영상 폴더의 드라이브 남은 공간 (연결 안 된 폴더는 재지 않는다) */
  driveSpace(): Promise<DriveSpace[]>
  /** qBittorrent 설정을 읽은 결과 (읽기만 한다) */
  qbitInfo(): Promise<QbitInfo>
  setRule(rootId: string, rel: string, rule: DirRule | null): Promise<void>
  /** 기본 플레이어로 재생 */
  play(fileId: string): Promise<void>
  /** 고프레임 재생 도구(CoverViewer\tools\hfr)가 다 있는지 */
  hfrReady(): Promise<boolean>
  /** 고프레임 재생: tools\hfr의 mpv로 프레임을 2배로 만들어 연다 (DVD는 안 됨) */
  playHfr(fileId: string): Promise<void>
  /** 기록 당시 파일만 재확인해 연다 (연결을 모르면 거절) */
  playRecent(record: RecentPlay): Promise<void>
  revealRecent(record: RecentPlay): Promise<void>
  /** 재생 기록 (열쇠는 playKey: 품번, 품번 없는 파일은 이름·크기) */
  played(): Promise<Record<string, PlayEntry>>
  onPlayed(cb: (played: Record<string, PlayEntry>) => void): Off
  /** 이어서 재생: 고른 순서대로 재생목록을 만들어 기본 플레이어로 연다 (연결 안 된 파일은 뺀다) */
  playlist(fileIds: string[], name: string): Promise<{ count: number; skipped: number; file: string }>
  /** 탐색기에서 파일 위치 열기 */
  reveal(fileId: string): Promise<void>
  /** 품번을 정한다 (null: 품번 없음으로 확정). rename이면 파일 이름도 품번으로 */
  assign(fileIds: string[], code: string | null, rename: boolean): Promise<RenameResult>
  /** 검수 후보를 승인 */
  accept(fileIds: string[], rename: boolean): Promise<RenameResult>
  /** 검수 후보가 틀림 (품번 없음으로) */
  reject(fileIds: string[]): Promise<void>
  renames(): Promise<RenameEntry[]>
  undoRename(entryId: string): Promise<void>
  /** 품번 이름으로 바꾸기 미리 보기: 대상 폴더(하위 폴더 포함, root null은 모든 영상 폴더)에서 바꿀 수·건너뛸 까닭·예 (파일은 건드리지 않는다) */
  codeNamePlan(target: CodeNameTarget): Promise<CodeNamePlan>
  /** 품번 이름으로 바꾸기: main이 계획을 다시 계산해 미리 본 것(token)과 같을 때만 바꾼다. 진행은 onCodeNameProgress */
  codeNames(req: CodeNameRequest): Promise<CodeNameResult>
  onCodeNameProgress(cb: (p: CodeNameProgress) => void): Off
  /** 품번 이름으로 한 번에 바꾼 묶음(RenameEntry.batch)을 되돌린다 */
  undoCodeNames(batch: string): Promise<CodeNameUndoResult>
  /** 끊긴 품번 이름으로 바꾸기에서 켤 때 판단하지 못해 남은 진행 기록(RenameEntry.pending)을 기록만 버린다. 파일은 건드리지 않는다 */
  discardCodeNamePending(entryId: string): Promise<void>
  /** 내 평점(0~4): 파일 이름의 ㅁ 부분만 고친다 (같은 이름 자막도 함께, 이름 바꾼 기록에 남는다) */
  setRating(fileIds: string[], rating: number): Promise<RatingResult>
  /** 휴지통으로 (작품 탭에서 고른 파일): 같은 이름 자막도 함께 윈도우 휴지통으로 (영구 삭제 없음). 휴지통에 넣지 못하는 파일·재생 중인 파일은 그대로 두고 알린다 */
  trash(req: TrashRequest): Promise<TrashResult>
  /** 중복 정리 한 묶음: 남길 파일을 고른 자리에 두고 나머지는 윈도우 휴지통으로 (실패하면 남길 파일을 되돌린다) */
  dedupe(req: DedupeRequest): Promise<DedupeResult>
  /** 중복 정리 기록 (최근 것 먼저) */
  dedupes(): Promise<DedupeEntry[]>
  /** 확인한 미해결 정리 기록만 버린다. 파일은 그대로 두고 위치와 원문은 보관한다 */
  discardDedupeJournal(token: string): Promise<string>
  /** 같은 드라이브 안에서 옮긴 정리를 되돌린다 (휴지통으로 간 것은 윈도우 휴지통에서) */
  undoDedupe(entryId: string): Promise<void>
  /** 중복 아님 표시 (dupSignature) */
  setNotDup(signature: string, on: boolean): Promise<void>
  /** 길이 검사에서 확인한 정상 표시만 저장한다 (영상 파일은 바꾸지 않는다) */
  setLengthOk(signature: string, on: boolean): Promise<void>
  /** 화면에 보이는 영상의 썸네일을 먼저 만든다 */
  requestThumbs(fileIds: string[]): Promise<void>
  pauseThumbs(paused: boolean): Promise<void>
  retryThumbs(): Promise<void>
  /** 대표 장면 바꾸기: 길이의 fraction(0.1·0.3·0.5·0.7·0.9) 지점 장면으로 썸네일만 바꾼다. 중복 찾기 값은 그대로. 못 만들면 false */
  pickThumb(fileId: string, fraction: number): Promise<boolean>
  /** 내 영상 설정 (창으로 돌아올 때 오래된 폴더 다시 훑기) */
  setOptions(patch: Partial<VideoOptions>): Promise<VideoOptions>
  onListing(cb: (l: VideoListing) => void): Off
  onStatus(cb: (s: VideoStatus) => void): Off
  onThumb(cb: (fileId: string, duration: number | null) => void): Off
  /** 새로 읽은 영상 정보 (파일 번호 → 해상도·길이) */
  onMedia(cb: (batch: Record<string, MediaInfoLite>) => void): Off
  /** 새로 들어온 영상이 생김 (내용은 takeAdded로 가져간다) */
  onAdded(cb: (a: VideosAdded) => void): Off
  /** 아직 보이지 않은 새 영상 알림을 가져간다 (없으면 null) */
  takeAdded(): Promise<VideosAdded | null>
  /** 재생 통계 (main이 재생 로그를 모아 보낸다) */
  playStats(): Promise<PlayStats>
  /** 한 작품의 재생 날짜 (열쇠는 playKey: 품번, 품번 없는 파일은 이름·크기) */
  playHistory(key: string): Promise<PlayHistory>
  /** 최근 재생: 날짜 있는 것은 최신순, 날짜 모르는 것은 끝에 (앱·PotPlayer 출처 유지) */
  recentPlays(): Promise<RecentPlay[]>
  /** 자막 만들기: 자막 없는 영상을 고른 순서대로 AutoSubtitle 창의 대기열로 보낸다 (AutoSubtitle이 쉬고 있으면 바로 시작, 넣으면 번역은 쉰다, 한 번에 MAX_SUBTITLE_SEND개까지) */
  makeSubtitles(fileIds: string[]): Promise<SubtitleSendResult>
  /** 자막 만들기에 쓰는 AutoSubtitle 폴더와 찾았는지 */
  autoSubtitle(): Promise<AutoSubtitleInfo>
  subtitleHistory(): Promise<SubtitleHistoryRow[]>
  /** 옮기기 계획: 옮길 곳(등록한 영상 폴더 안)과 파일마다 같은·다른 드라이브, 건너뛸 까닭, 빈 공간 */
  actorGroups(): Promise<import('./videoTypes').ActorGroup[]>
  organizePreview(): Promise<import('./videoTypes').OrganizePreview>
  organizeRun(token: string): Promise<MoveResult>
  movePlan(req: MoveRequest): Promise<MovePlan>
  /** 옮기기 (잘라내기): 같은 드라이브는 이름 바꾸기, 다른 드라이브는 복사해 끝까지 비교한 뒤 원본을 지운다. 진행은 onMoveProgress */
  move(req: MoveRequest): Promise<MoveResult>
  /** 옮기기·되돌리기 취소: 복사하던 파일은 앱이 만든 복사본만 지우고 원본은 그대로 둔다 */
  cancelMove(): Promise<void>
  onMoveProgress(cb: (p: MoveProgress) => void): Off
  /** 옮긴 기록 (최근 것 먼저) */
  moves(): Promise<MoveEntry[]>
  /** 한 번에 옮긴 묶음을 같은 길로 원래 폴더에 되돌린다 */
  undoMove(batch: string): Promise<MoveResult>
  /** 옮길 곳 고르기: 영상 폴더 안 한 폴더의 하위 폴더 (디스크에서 읽는다) */
  moveDirs(rootId: string, rel: string): Promise<MoveDir[]>
  /** 끝나지 않은 옮기기 진행 기록 (없으면 null) */
  moveJournal(): Promise<MoveJournalInfo | null>
  /**
   * 기록만 버리기: 숨은 임시 파일을 남기지 않고 끝나지 않은 진행 기록을 지운다 (원본을 지운 뒤의 하나뿐인 복사본은 보이는 이름으로). 한 일을 돌려준다.
   * 옮길 곳 드라이브가 빠진 원본 지우기 기록(MoveJournalInfo.stranded)은 allowStranded가 true일 때만 버린다 (화면이 두 번 확인받은 뒤. 그 파일은 그대로 두고 다시 연결되면 보이는 이름으로)
   */
  discardMoveJournal(allowStranded: boolean): Promise<string>
  /** 켤 때 정리한 것(끊긴 중복 정리·옮기기)의 알림을 가져간다 (한 번만) */
  takeNotices(): Promise<string[]>
}
import type { SubtitleHistoryRow } from './subtitleHistory'
