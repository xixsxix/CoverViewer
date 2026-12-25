// 내 PC의 영상 파일과 작품 연결 ("내 영상"). 영상 파일은 읽기만 하고, 이름 바꾸기는 사용자가 검수에서 고른 것만 한다.
import { splitExt, stripRating } from './rating'

/** catalog: 작품 데이터에 있는 품번, outside: 데이터 밖 품번 (FC2·무수정 등), none: 품번 없음 */
export type VideoKind = 'catalog' | 'outside' | 'none'

/**
 * 품번을 정한 방법.
 *  name: 파일 이름, folder: 위 폴더 이름, assigned: 사용자가 정함 (검수 승인·직접 지정),
 *  nocode: "품번 없는 폴더"라 찾지 않음
 */
export type VideoHow = 'name' | 'folder' | 'assigned' | 'nocode'

/** 검수가 필요한 이름 모양. plain: 하이픈 없음 (ssis001), dotted: 글자 사이 점 (I.P.X-997) */
export type ReviewHow = 'plain' | 'dotted'

export interface VideoReview {
  code: string
  how: ReviewHow
  workId: number | null
  title: string | null
  /** 그 작품의 배우 (로마자·한자) */
  actresses: string[]
  /** 파일 이름에 그 작품 배우 이름이 들어 있음 */
  actressMatch: boolean
}

/** 훑을 때 읽은 실제 파일 표시. 같은 이름·크기·날짜로 교체된 파일도 구별한다. */
export interface VideoIdentity {
  dev: string
  ino: string
  birthtimeNs: string
  mtimeNs: string
}

export interface VideoFile {
  /** 폴더+경로로 만든 짧은 번호 (썸네일 파일 이름에도 쓴다) */
  id: string
  /** 영상 폴더 번호 */
  root: string
  /** 영상 폴더 안의 경로 (\ 구분) */
  rel: string
  name: string
  /** 영상 폴더 안의 폴더 경로 ('' = 맨 위) */
  dir: string
  size: number
  mtime: number
  /** 예전 목록에는 없을 수 있다. 파일 정리 전 다시 훑어 확인한다 */
  identity?: VideoIdentity
  kind: VideoKind
  /** catalog·outside의 품번 (outside는 FC2-PPV-1234567 같은 표기) */
  code: string | null
  how: VideoHow
  /** 분할 파일 번호 (cd1 → 1) */
  part: number | null
  /** 같은 이름 자막 파일 수 */
  subs: number
  /** DVD 폴더 (VIDEO_TS) 하나를 한 항목으로 묶은 것 */
  dvd: boolean
  /** 검수 대기 중인 품번 후보 (승인 전에는 kind가 none) */
  review: VideoReview | null
  /** 처음 본 때 (ms). 0은 기록하기 전부터 있던 파일 (폴더를 처음 훑을 때, 옮기거나 복사한 파일은 원래 것을 따른다) */
  firstSeen?: number
  /** 영상 옆의 정보 파일(이름.info.json: VideoCatcher·yt-dlp가 쓴다)에서 읽은 것. 훑을 때 다시 읽는 캐시 */
  info?: VideoSideInfo
  // ---- 목록을 보낼 때 채우는 값 ----
  /** 장면 썸네일이 있음 */
  thumb?: boolean
  /** 영상 길이 (초, 영상 정보를 읽은 뒤) */
  duration?: number | null
  /** 해상도 (영상 정보를 읽은 뒤) */
  width?: number | null
  height?: number | null
  /** 영상 코덱 (h264, hevc …) */
  codec?: string | null
  /** qBittorrent 저장 폴더 안 (공유 중일 수 있어 이름 바꾸기를 조심한다) */
  torrent?: boolean
  /** 장면 썸네일의 dHash (품번 없는 영상의 중복 찾기, @shared/nocodeDups) */
  phash?: string | null
}

/** 영상 옆 정보 파일의 내용 중 화면에 쓰는 것만 (sideInfo.ts가 길이·개수를 자른다) */
export interface VideoSideInfo {
  title: string | null
  /** 올린 사람·채널 */
  channel: string | null
  /** 출연자 */
  cast: string[]
  /** 태그·분류 */
  tags: string[]
}

/** 폴더별 규칙. nocode: 품번을 찾지 않고 "품번 없는 영상"에 넣는다, skip: 아예 훑지 않는다 */
export type DirRule = 'nocode' | 'skip'

export interface VideoRootInfo {
  id: string
  /** 처음 등록한 경로 */
  path: string
  /** 화면에 보일 이름 (드라이브 이름 포함) */
  label: string
  online: boolean
  /** 지금 찾은 경로 (드라이브 문자가 바뀌었으면 새 경로). 연결 안 됨이면 null */
  current: string | null
  /** 드라이브 일련번호 (드라이브 문자가 바뀌어도 같은 하드를 알아본다) */
  volume: number | null
  lastScan: number | null
  rules: Record<string, DirRule>
  files: number
  bytes: number
  error: string | null
}

/** 영상 폴더가 있는 드라이브의 남은 공간 (연결된 폴더만 잰다) */
export interface DriveSpace {
  root: string
  label: string
  /** 남은 공간(바이트), 연결 안 됨·못 읽음이면 null */
  free: number | null
  /** 드라이브 전체 크기 (모르면 null) */
  total: number | null
  /** 옮기기가 옮길 곳 드라이브에 남기는 여유 (옮기기의 10GB 규칙과 같은 값) */
  reserve: number
}

/** qBittorrent 설정(APPDATA 폴더의 qBittorrent 폴더 안 qBittorrent.ini)을 읽은 결과. 못 읽으면 "토렌트 폴더" 경고·받는 중 폴더 건너뛰기가 꺼진다 */
export interface QbitInfo {
  /** read 읽음 · nosave 읽었지만 저장 폴더가 없음 · missing 설정 파일 없음 · error 읽지 못함 · noappdata APPDATA를 모름 */
  state: 'read' | 'nosave' | 'missing' | 'error' | 'noappdata'
  /** 읽으려던 설정 파일 */
  file: string | null
  save: string | null
  temp: string | null
  /** categories.json에서 읽은 분류별 저장 폴더 */
  categories?: string[]
  /** 분류 설정만 읽지 못한 이유 (기본 저장·받는 중 폴더 보호는 유지) */
  categoryError?: string | null
  /** state가 error일 때 시스템 오류 글 */
  error: string | null
}

export interface VideoStatus {
  scanning: boolean
  message: string
  thumbs: {
    /** ffmpeg 위치 (없으면 null) */
    ffmpeg: string | null
    /** 장면 썸네일 (품번 없는 영상) */
    done: number
    total: number
    /** 영상 정보 (길이·해상도, 모든 영상) */
    probed: number
    probeTotal: number
    running: boolean
    paused: boolean
  }
}

/** 새로 읽은 영상 정보 (화면에 2초마다 모아서 보낸다) */
export interface MediaInfoLite {
  w: number | null
  h: number | null
  d: number | null
  v: string | null
}

/** 내 영상 설정 (videos.json에 남는다) */
export interface OrganizeOptions {
  sourceRoot: string
  sourceDir: string
  targetRoot: string
  targetDir: string
  enabled: boolean
  rename: boolean
  cross: boolean
  since: number
}
export const DEFAULT_ORGANIZE: OrganizeOptions = { sourceRoot: '', sourceDir: '', targetRoot: '', targetDir: '', enabled: false, rename: true, cross: false, since: 0 }
export interface OrganizeRow {
  id: string
  from: string
  to: string
  reason: string | null
  /** 이동 가능하지만 미분류로 보내는 이유 */
  note?: string
  cross: boolean
}
export interface OrganizePreview {
  token: string
  rows: OrganizeRow[]
  count: number
  remaining: number
}
export interface ActorGroup {
  id: number
  name: string
  originalName?: string
  ids: string[]
}
export interface VideoOptions {
  organize?: OrganizeOptions
  /** 창으로 돌아올 때 오래전에 훑은 폴더를 다시 훑는다 (끄면 잠든 외장하드를 깨우지 않는다) */
  staleRescan: boolean
  /** 이보다 오래전(분)에 훑은 폴더를 다시 훑는다 */
  staleMinutes: number
}

export interface VideoListing {
  roots: VideoRootInfo[]
  files: VideoFile[]
  status: VideoStatus
  options: VideoOptions
  /** 중복 아님으로 둔 묶음의 표시 (dupSignature). 묶음 파일이 바뀌면 다시 보인다 */
  notDup: string[]
  /** 길이 검사에서 정상으로 확인한 파일 묶음 (크기·수정 시각이 바뀌면 다시 검사) */
  lengthOk?: string[]
  /** 복구하지 못한 중복 정리. 정리 기록 화면에서 다음 실행에도 확인한다 */
  pendingDedupe?: PendingDedupe | null
  /** 확인 뒤 기록이 바뀌었으면 이전 확인으로 버리지 않는다 */
  dedupeToken?: string | null
  /** 파일 위치와 원문을 보관하고 자동 복구·차단에서 뺀 기록 */
  dedupeArchives?: DedupeArchive[]
}

/** 중복 묶음을 알아보는 글자: 파일마다 평점을 뺀 이름·크기 (평점을 바꿔도 같고, 파일이 늘거나 바뀌면 달라진다) */
export function dupSignature(files: Pick<VideoFile, 'name' | 'size'>[]): string {
  return files
    .map((f) => {
      const [base, ext] = splitExt(f.name)
      return `${(stripRating(base) + ext).toLowerCase()}|${f.size}`
    })
    .sort()
    .join('\n')
}

/** 영상 폴더 안의 폴더 (규칙 정하기 화면) */
export interface DirInfo {
  rel: string
  depth: number
  videos: number
  rule: DirRule | null
  /** 위 폴더의 규칙을 따름 */
  inherited: DirRule | null
}

export interface RenameEntry {
  id: string
  root: string
  /** 영상 폴더 안의 경로 */
  from: string
  to: string
  /** 함께 바꾼 자막 [전, 후] */
  subs: [string, string][]
  at: number
  undone: boolean
  /** 바꾼 파일이 그 자리에 없음 (옮겼거나 이름을 또 바꿈). 되돌릴 수 없다. */
  moved?: boolean
  /** 무엇을 바꿨나: 없으면 품번 부분, rating이면 평점 표시(ㅁ) */
  kind?: 'rating'
  /** 품번 이름으로 바꾸기(codeNames.ts)로 한 번에 바꾼 묶음 번호. 묶음째 되돌릴 때 쓴다 (하나씩도 된다) */
  batch?: string
  /**
   * 바꾼 뒤 그 파일의 크기·수정 시각(ms)·파일 번호 (2026-10-17부터의 기록). 되돌리기는 그 자리의 파일이 이것과 같을 때만 한다
   * (옮겨짐 표시가 다시 풀려도 그새 그 이름에 온 다른 파일의 이름을 바꾸지 않게). 옛 기록에는 없다
   */
  size?: number
  mtime?: number
  ino?: string
  /** 파일 시스템의 드라이브 번호 (파일 번호와 함께 비교) */
  dev?: string
  /** 이름을 바꾸기 전에 먼저 적은 기록 (품번 이름으로 바꾸기). 바꾼 뒤 지운다. 남아 있으면 끊긴 것이라 켤 때 실제 파일을 보고 확정하거나 버린다 */
  pending?: boolean
}

export interface RenameResult {
  linked: number
  renamed: number
  /** 이름을 그대로 둔 수 (이름에 그 품번이 없거나 이미 바른 모양) */
  kept: number
  failed: { name: string; reason: string }[]
}

/**
 * 중복 정리 한 묶음 (화면에서 고른 것). 남길 파일 하나를 "둘 자리"(묶음 파일 하나가 있던 폴더)에 두고 나머지는 윈도우 휴지통으로.
 * 다른 드라이브로 옮길 때는 임시 이름으로 복사해 끝까지 비교한 뒤 원본을 휴지통으로 보낸다.
 */
export interface DedupeRequest {
  /** 묶음의 파일 전부 (남길 것 포함) */
  files: string[]
  /** 남길 파일 */
  keep: string
  /** 둘 자리: 이 파일이 있던 폴더 (keep이면 제자리) */
  place: string
  /** 남는 이름: keep = 남길 파일의 이름, place = 자리 파일의 이름 (확장자는 남길 파일 것) */
  name: 'keep' | 'place'
  /** 남는 이름의 평점 (0~4, 이름의 ㅁ 부분) */
  rating: number
  /** 남길 파일에 자막이 없으면 자리 파일의 자막을 새 이름으로 데려온다 */
  adoptSubs: boolean
  /** 품번 없는 영상 묶음 (main이 크기·길이·장면 썸네일로 다시 확인한다) */
  nocode?: boolean
}

export interface DedupeResult {
  /** 남은 파일의 이름 */
  name: string
  /** 휴지통으로 보낸 파일 수 (자막 포함) */
  trashed: number
  /** 다른 폴더로 옮김 */
  moved: boolean
  /** 다른 드라이브로 복사함 */
  copied: boolean
  /** 끝까지 하긴 했지만 알릴 것 (자막 하나를 못 옮김 등) */
  warnings: string[]
}

/** 중복 정리 기록 (videos.json). 같은 드라이브 안에서 옮긴 것은 되돌릴 수 있다. */
export interface DedupeEntry {
  id: string
  at: number
  code: string | null
  /** 남긴 파일: [영상 폴더, 경로] 전 → 후 */
  from: [string, string]
  to: [string, string]
  /** 함께 옮기거나 이름을 바꾼 자막: 전체 경로 [전, 후] */
  subs: [string, string][]
  /** 휴지통으로 보낸 것 (전체 경로, 자막 포함) */
  trashed: string[]
  /** 다른 드라이브로 복사했다 (되돌리기 없음) */
  copied: boolean
  /** 남긴 파일의 크기·수정 시각 (되돌릴 때 그 자리의 파일이 남긴 파일인지 본다. 휴지통에서 복원한 자리 파일일 수 있다) */
  size?: number
  mtime?: number
  undone: boolean
}

/** 진행 중인 중복 정리 (videos.json). 앱이 도중에 꺼지면 다음에 켤 때 남길 파일을 원래대로 돌린다 */
export interface PendingDedupe {
  /** 남길 파일의 원래 경로 */
  keep: string
  /** 임시 이름 (.tmp) */
  staged: string
  /** 다른 드라이브로 복사 중 (원본은 그대로 있다) */
  copied: boolean
  at: number
  /** 남길 파일의 최종 이름 (최종 이름의 하드 링크까지 만들고 끊겼는지 볼 때. 예전 기록에는 없다) */
  target?: string
  /** 지금 드라이브 문자에 맞춰 다시 찾을 [영상 폴더, 상대 경로]. 예전 기록에는 없다 */
  from?: [string, string]
  to?: [string, string]
  /** 정리 전 원본과 복사·이름 바꾸기 뒤 임시 파일의 표시 */
  source?: { size: number; identity: VideoIdentity }
  stagedIdentity?: VideoIdentity
}

/** 자동 복구 대상에서 뺀 정리 기록. 원문과 파일 위치를 보존하며 파일 작업에는 사용하지 않는다. */
export interface DedupeArchive {
  id: string
  token: string
  at: number
  kind: 'invalid' | 'discarded'
  record: unknown
  note: string
}

/** 평점 바꾸기 결과 (파일 이름의 ㅁ 부분만 고친다) */
export interface RatingResult {
  changed: number
  /** 다른 프로그램이 파일을 놓으면 자동으로 바꿀 수 (디스크에 예약을 저장한 것만) */
  queued?: number
  failed: { name: string; reason: string }[]
}

/** 한 번에 휴지통으로 보낼 수 있는 영상 수 */
export const MAX_TRASH = 500

/**
 * 휴지통으로 보내기 (작품 탭에서 고른 작품의 파일). 화면이 확인 글을 보이고 한 번 더 물은 뒤에만 보낸다.
 * 로컬은 윈도우 휴지통, 확인한 네트워크 드라이브는 직접 삭제한다. 같은 이름 자막도 함께 처리한다.
 */
export interface TrashRequest {
  /** 네트워크 드라이브의 직접 삭제를 명시적으로 확인했다. */
  networkDeleteOk?: boolean
  /** 화면에서 확인한 파일 (그 밖의 파일은 보내지 않는다) */
  ids: string[]
  /** qBittorrent 저장 폴더의 파일도 보낸다 (추가 확인한 때. 설정 끔의 생략은 main이 직접 판단) */
  torrentOk?: boolean
}

export interface TrashResult {
  /** 직접 삭제한 영상/자막 수 (trashed/subs에 포함). */
  deleted?: number
  deletedSubs?: number
  /** 휴지통 또는 직접 삭제로 제거한 영상 수 */
  trashed: number
  /** 함께 보낸 자막 수 */
  subs: number
  /** 보내지 않은 것과 그 까닭 (그 파일은 그대로 있다) */
  failed: { name: string; reason: string }[]
  /** 보내긴 했지만 알릴 것 (자막을 못 보내 남김 등) */
  warnings: string[]
}

// ---------- 품번 이름으로 바꾸기 (소유자 결정 2026-10-17, main의 videos/codeNames.ts) ----------

/**
 * 품번 이름으로 바꿀 대상. root가 null이면 등록한 영상 폴더 모두, 아니면 그 영상 폴더 안의 rel 폴더('' = 맨 위)와 그 하위 폴더 모두.
 * 화면은 이것과 확인만 보낸다. 바꿀 파일과 새 이름은 main이 다시 계산한다.
 */
export interface CodeNameTarget {
  root: string | null
  rel: string
}

/** 한 번에 이름을 바꾸는 영상 수 (이름 바꾼 기록 MAX_RENAMES 2000개를 한 번에 밀어내지 않게. 나머지는 다시 누르면 이어서) */
export const MAX_CODE_NAMES = 500

/** 바꾸지 않는 까닭 (미리 보기와 결과에서 센다) */
export type CodeNameSkip =
  | 'nocode'
  | 'review'
  | 'outside'
  | 'ambiguous'
  | 'done'
  | 'dvd'
  | 'temp'
  | 'link'
  | 'offline'
  | 'volume'
  | 'changed'
  | 'exists'
  | 'stem'
  | 'clash'
  | 'twin'
  | 'subs'
  | 'roundtrip'
  | 'folder'
  | 'mark'
  | 'stale'
  | 'partial'
  | 'looseSub'
  | 'letter'

export const CODE_NAME_SKIP: Record<CodeNameSkip, string> = {
  nocode: '품번 없음',
  review: '검수 대기 (검수 탭에서 먼저 확인)',
  outside: '작품 데이터에 없는 품번 (직접 지정한 것만 바꿉니다)',
  ambiguous: '이름에 다른 작품의 품번도 있음',
  done: '이미 품번 이름',
  dvd: 'DVD 폴더',
  temp: 'qBittorrent의 받는 중 폴더',
  link: '연결(junction·링크) 경로',
  offline: '드라이브가 연결돼 있지 않음',
  volume: '드라이브가 바뀜 (일련번호가 다름)',
  changed: '목록을 읽은 뒤 파일이 바뀜 (다시 훑은 뒤 하세요)',
  exists: '같은 이름의 파일이 이미 있음',
  stem: '확장자만 다른 같은 이름의 영상이 이미 있음',
  clash: '같은 폴더의 다른 영상과 새 이름이 같음 (중복 정리에서 먼저)',
  twin: '확장자만 다른 다른 영상과 자막을 함께 씀',
  subs: '새 이름의 자막이 이미 있음',
  roundtrip: '새 이름에서 같은 품번·분할 번호를 다시 찾지 못함',
  folder: '위 폴더 이름에서 찾은 품번 (이름 속 다른 표시를 지우지 않게)',
  mark: '이름 가운데에 ㅁ이 있음 (평점 자리가 아님)',
  stale: '새 이름에 다른 파일의 정한 품번 기록이 남아 있음',
  partial: '같은 이름으로 받는 중인 파일이 있음',
  looseSub: '짝으로 알아보지 못한 비슷한 이름의 자막이 있음 (.kor.chs.srt·_ko.srt 등)',
  letter: 'A·B 분할의 짝이 같은 폴더에 다 있지 않음',
}

/** 미리 보기의 전체 목록 한 줄 (읽기만, 파일마다 고르는 칸은 없다) */
export interface CodeNameRow {
  /** 영상 폴더 › 폴더 */
  place: string
  from: string
  /** 새 이름 (건너뛰면 null) */
  to: string | null
  reason: CodeNameSkip | null
  /** 바꿀 수 있지만 한 번에 하는 수를 넘어 다음에 */
  later?: boolean
}

/** 품번 이름으로 바꾸기 미리 보기 (파일은 건드리지 않는다) */
export interface CodeNamePlan {
  /** 이 계획의 표시. 실행 때 main이 다시 계산한 것과 다르면 하지 않는다 */
  token: string
  /** 대상 이름 ("모든 영상 폴더", "My Book (E:) › 배우") */
  label: string
  /** 대상 폴더 안의 영상 (목록 기준) */
  total: number
  /** 이번에 바꿀 영상 수 (MAX_CODE_NAMES까지) */
  count: number
  /** 바꿀 수 있지만 한 번에 하는 수를 넘어 이번에 하지 않는 수 */
  more: number
  /** 이번에 바꿀 것 중 qBittorrent 저장 폴더의 파일 */
  torrent: number
  /** 함께 바꿀 자막 수 */
  subs: number
  /** 예 (원래 이름 → 새 이름) */
  examples: { from: string; to: string }[]
  /** 건너뛰는 까닭별 수와 이름 몇 개 (많은 것부터) */
  skipped: { reason: CodeNameSkip; count: number; examples: string[] }[]
  /** 대상 폴더의 모든 영상: 새 이름 또는 건너뛰는 까닭 (전체 목록 보기) */
  rows: CodeNameRow[]
}

export interface CodeNameRequest {
  target: CodeNameTarget
  /** 미리 본 계획의 token */
  token: string
  /** qBittorrent 저장 폴더의 파일도 바꾼다 (추가 확인한 때. 설정 끔의 생략은 main이 직접 판단) */
  torrentOk: boolean
}

export interface CodeNameResult {
  /** 이번 묶음 번호 (이름 바꾼 기록의 batch) */
  batch: string
  renamed: number
  subs: number
  /** 바꾸지 않은 것과 그 까닭 (그 파일은 그대로 있다) */
  failed: { name: string; reason: string }[]
  /** 바꾸긴 했지만 알릴 것 (자막 일부를 못 바꿈 등) */
  warnings: string[]
}

export interface CodeNameProgress {
  done: number
  total: number
}

export interface CodeNameUndoResult {
  undone: number
  failed: { name: string; reason: string }[]
}

/** 재생 기록 하나 (data\videos\played.json) */
export interface PlayEntry {
  /** 마지막으로 재생한 때 */
  at: number
  count: number
}

/** 대표 장면으로 고를 수 있는 위치 (영상 길이의 비율). 화면의 단추와 main의 확인이 같은 표를 쓴다 */
export const THUMB_PICKS = [0.1, 0.3, 0.5, 0.7, 0.9] as const

/** 재생 기록의 열쇠: 품번 (품번 없는 파일은 이름·크기라 옮겨도 남는다. 이름의 평점 표시는 빼서 평점을 바꿔도 남는다) */
export function playKey(f: Pick<VideoFile, 'kind' | 'code' | 'name' | 'size'>): string {
  if (f.kind !== 'none' && f.code) return f.code
  const [base, ext] = splitExt(f.name)
  return `file:${(stripRating(base) + ext).toLowerCase()}|${f.size}`
}

/** 새로 들어온 영상 (훑기에서 처음 본 파일) */
export interface VideosAdded {
  count: number
  /** 앞의 몇 개: 품번 (없으면 파일 이름) */
  names: string[]
}

export interface VideoThumbInfo {
  /** 영상 길이 (초) */
  duration: number | null
  ok: boolean
}

// ---- 재생 통계 (data\videos\plays.jsonl 재생 로그를 main에서 모은 것) ----

/** 재생한 작품·파일 하나 (많이 본 것·최근 재생) */
export interface PlayStatItem {
  /** playKey */
  key: string
  /** 품번 (품번 없는 파일은 null) */
  code: string | null
  /** 파일 이름 (로그의 마지막 것. 로그가 없으면 열쇠에서 꺼낸 것) */
  name: string
  count: number
  /** 마지막 재생 */
  at: number
}

/** 내 영상 → 통계의 "재생". 횟수의 기준은 played.json이고, 로그보다 많은 만큼은 날짜를 모르는 "기록 이전" 재생이다. */
export interface PlayStats {
  /** 모든 재생 (= logged + beforeLog) */
  total: number
  /** 재생 로그에 날짜가 남은 재생 */
  logged: number
  /** 재생 로그를 남기기 전의 재생 (횟수만 안다) */
  beforeLog: number
  /** 로그의 가장 오래된 재생 (없으면 null) */
  since: number | null
  last7: number
  last30: number
  /** 최근 몇 주의 주별 재생 (월요일 0시 시작, 오래된 것부터) */
  weeks: { start: number; count: number }[]
  /** 요일별 재생 (0 = 일요일, 로그에 남은 것만) */
  weekdays: number[]
  /** 시간대별 재생 (0~23시, 로그에 남은 것만) */
  hours: number[]
  /** 많이 본 것 (횟수 → 최근 순) */
  top: PlayStatItem[]
  /** 최근 재생 (새것부터) */
  recent: { key: string; code: string | null; name: string; at: number }[]
  /** 이어서 재생으로 연 재생목록. 플레이어에서 실제로 무엇을 봤는지 몰라 작품 재생으로 세지 않는다 */
  playlists: { count: number; items: number; last30: number; recent: { at: number; name: string; count: number }[] }
}

/** 최근 관심 변화의 배우·장르 한 줄. recent: 최근 재생 중 이 배우·장르 작품의 재생 수, owned: 가진 작품 중 이 배우·장르 작품 수 */
export interface InterestRow {
  id: number
  /** 배우는 표시 이름(한자 > 로마자 > 가나), 장르는 일본어 이름 */
  name: string
  /** 배우의 한글 표기 (장르는 없음) */
  ko?: string | null
  recent: number
  owned: number
}

/**
 * 통계 › 재생의 "최근 관심 변화": 최근 며칠의 날짜 있는 재생에서 자주 나온 배우·장르와 가진 작품 전체의 구성.
 * 비율의 분모는 작품 데이터가 있는 것만 (recentPlays·ownedWorks). 날짜 모르는 재생은 최근에 넣지 않고 따로 센다. 과거 평점은 추정하지 않는다.
 */
export interface InterestShift {
  days: number
  /** 최근 재생 중 작품 데이터가 있는 재생 수 (최근 비율의 분모) */
  recentPlays: number
  /** 최근 재생 중 배우·장르를 몰라 뺀 것: 품번 없는 파일, 작품 데이터에 없는 품번 */
  recentFiles: number
  recentUnknown: number
  /** 가진 작품 중 작품 데이터가 있는 작품 수 (보유 비율의 분모) / 데이터에 없는 품번 */
  ownedWorks: number
  ownedUnknown: number
  /** 날짜를 몰라 최근에 넣지 않은 재생: 앱 기록(날짜 기록 전·잘린 오래된 기록), PotPlayer(처음 읽을 때 이미 목록에 있던 것 등) */
  undated: { app: number; potplayer: number }
  /** 재생 로그가 한도에 닿은 적이 있어 오래된 날짜 기록이 잘렸을 수 있음 */
  trimmed: boolean
  /** 최근·보유 상위의 합집합 (최근 많은 순) */
  actresses: InterestRow[]
  genres: InterestRow[]
}

/** 최근 재생 목록의 한 줄 (날짜 모르는 기록은 횟수를 모아 한 줄) */
export interface RecentPlay {
  /** main이 기록과 현재 목록의 연결을 확인한 파일. 실행할 때 실제 파일을 다시 확인한다. */
  fileId?: string
  key: string
  code: string | null
  /** 재생할 때 남긴 파일 이름·영상 폴더. 옛 요약 기록에는 없을 수 있다 */
  name: string | null
  root: string | null
  /** PotPlayer는 앱이 알아챈 때. 날짜를 모르는 기록은 null */
  at: number | null
  source: 'app' | 'potplayer'
  /** 날짜 모르는 재생은 열쇠·출처별로 묶어 횟수를 유지한다 */
  count: number
}

/** 한 작품(파일)의 재생 날짜 (뷰어의 내 파일) */
export interface PlayHistory {
  count: number
  /** 날짜를 모르는 기록 이전 재생 */
  beforeLog: number
  /** 로그에 남은 재생 시각 (새것부터) */
  times: number[]
  /** 처음 재생 (기록 이전 재생이 있으면 모르므로 null) */
  first: number | null
}

// ---------- 자막 만들기 (AutoSubtitle로 보내기) ----------

/** 한 번에 AutoSubtitle로 보내는 파일 수 (파일마다 GPU 시간과 번역 할당량이 든다) */
export const MAX_SUBTITLE_SEND = 100

/** 자막 만들기에서 뺀 파일 수 */
export interface SubtitleSkips {
  /** 같은 이름 자막이 이미 있음 (보내기 직전에 폴더를 다시 본다) */
  hasSubs: number
  /** DVD 폴더 (자막이 디스크 안에 있다) */
  dvd: number
  /** 드라이브가 연결돼 있지 않음 */
  offline: number
  /** 목록이나 디스크에 없음 */
  missing: number
  /** AutoSubtitle이 받지 않는 형식 (.wmv·.ts·.flv 등, AutoSubtitle의 형식 목록을 따른다) */
  unsupported: number
  /** 한 번에 보내는 수(MAX_SUBTITLE_SEND)를 넘음 */
  overLimit: number
}

/** 자막 만들기 결과 */
export interface SubtitleSendResult {
  /** 전달은 끝났으나 내역 저장만 실패한 경우 (재전송하지 않게 안내) */
  historyWarning?: string
  /** AutoSubtitle 대기열로 넘긴 파일 수 */
  sent: number
  /** queued: 켜져 있던 AutoSubtitle 창에 넣음 · started: 창을 새로 띄움 · starting: 띄웠는데 아직 뜨는 중 · none: 보낼(받을) 파일 없음 */
  status: 'queued' | 'started' | 'starting' | 'none'
  skipped: SubtitleSkips
}

/** 자막 만들기에 쓰는 AutoSubtitle 폴더 (설정 화면) */
export interface AutoSubtitleInfo {
  dir: string
  /** 그 폴더에 main.py가 있음 */
  found: boolean
}

// ---------- 옮기기 (잘라내기: 같은 드라이브는 이름 바꾸기, 다른 드라이브는 복사·비교한 뒤 원본 지우기) ----------

/** 한 번에 옮길 수 있는 파일 수 */
export const MAX_MOVE = 2000

/** 옮기기 요청 (화면에서 고른 것). 옮길 곳은 등록한 영상 폴더 안만 된다 */
export interface MoveRequest {
  ids: string[]
  /** 옮길 곳: 영상 폴더 번호와 그 안의 폴더 경로 ('' = 맨 위, \ 구분). 없는 폴더는 옮길 때 만든다 */
  root: string
  dir: string
  /** qBittorrent 저장 폴더의 파일도 옮긴다 (추가 확인한 때. 설정 끔의 생략은 main이 직접 판단) */
  torrentOk?: boolean
  /** 화면에서 확인한 계획의 다른 드라이브 파일 (복사한 뒤 원본을 지운다). 여기 없는 파일은 원본을 지우는 옮기기를 하지 않는다 */
  cross?: string[]
}

/** 옮기기 계획의 파일 하나 */
export interface MovePlanItem {
  id: string
  name: string
  /** 영상 크기 (자막 빼고) */
  size: number
  /** 함께 옮길 자막 수 */
  subs: number
  /** 그중 같은 이름의 다른 영상(확장자만 다름)도 쓰는 자막 수: 복사만 하고 원래 자리에 남긴다 */
  sharedSubs: number
  /** 다른 드라이브: 복사하고 끝까지 비교한 뒤 원본을 지운다 */
  cross: boolean
  /** qBittorrent 저장 폴더의 파일 (옮기면 공유가 끊긴다) */
  torrent: boolean
  /** 옮기지 않는 까닭 (있으면 이 파일은 건너뛴다) */
  skip: string | null
}

/** 옮기기 전에 보여 주는 계획 (main이 디스크를 보고 만든다. 옮길 때 다시 확인한다) */
export interface MovePlan {
  /** 옮길 곳의 전체 경로 */
  target: string
  /** 옮길 곳 폴더가 아직 없다 (옮길 때 만든다) */
  create: boolean
  items: MovePlanItem[]
  /** 옮길 파일 수와 크기 (건너뛸 것 빼고, 자막 포함) */
  count: number
  bytes: number
  /** 그중 다른 드라이브로 복사할 크기 */
  copyBytes: number
  /** 옮길 곳 드라이브의 빈 공간 (모르면 null) */
  free: number | null
  /** 옮길 곳 드라이브에 남겨 둘 여유 (10GB) */
  reserve: number
  /** 빈 공간이 모자란다 (복사할 크기 + 여유) */
  short: boolean
  /** 옮길 곳 폴더에 대해 알릴 것 (품번 없는 폴더 규칙 등) */
  notes: string[]
}

/** 옮기는 중 (main → 화면) */
export interface MoveProgress {
  /** 지금 몇 번째 파일 (1부터) / 옮길 파일 수 */
  index: number
  count: number
  name: string
  /** rename 같은 드라이브 이름 바꾸기 · copy 복사 · verify 비교 · finish 원본 지우고 새 이름 붙이기 */
  phase: 'rename' | 'copy' | 'verify' | 'finish'
  /** 다른 드라이브로 복사·비교한 바이트. 복사와 비교를 따로 세므로 전체는 복사할 크기의 두 배 */
  done: number
  total: number
  /** 되돌리기 중 */
  undo: boolean
  /** 취소를 눌렀다 (원본을 지우기 시작한 파일은 끝까지 한다) */
  cancelling: boolean
}

export interface MoveResult {
  moved: number
  /** 그중 다른 드라이브로 복사·비교한 뒤 원본을 지운 수 */
  copied: number
  /** 옮기지 않은 것과 그 까닭 (원본은 그대로) */
  failed: { name: string; reason: string }[]
  /** 취소해서 옮기지 않은 파일 수 (복사하던 것 포함, 원본은 그대로) */
  cancelled: number
  /** 옮기긴 했지만 알릴 것 (자막 하나를 못 옮김 등) */
  warnings: string[]
  /** 옮긴 기록의 묶음 번호 (되돌리기에 쓴다). 하나도 못 옮겼거나 되돌리기였으면 null */
  batch: string | null
}

/** 옮긴 기록 (videos.json, 파일마다). 한 번에 옮긴 것은 같은 묶음이고 함께 되돌린다 */
export interface MoveEntry {
  id: string
  batch: string
  at: number
  code: string | null
  /** 영상: [영상 폴더, 경로] 전 → 후 */
  from: [string, string]
  to: [string, string]
  /** 함께 옮긴 자막 이름 (영상 이름이 그대로라 자막 이름도 그대로다) */
  subs: string[]
  /** 다른 드라이브: 복사·비교한 뒤 원본을 지웠다 */
  copied: boolean
  renamed?: boolean
  organized?: boolean
  sourceIdentity?: VideoIdentity
  destinationIdentity?: VideoIdentity
  /** 옮긴 파일의 크기·수정 시각 (되돌릴 때 그 자리의 파일이 옮긴 파일인지 본다) */
  size: number
  mtime: number
  /** 옮기기 전 원본의 파일 번호·드라이브 (2026-10-18부터). 되돌리기로 돌아온 파일에 이름 바꾼 기록의 번호를 이어 줄 때 같은 파일인지 본다 */
  ino?: string
  dev?: string
  undone: boolean
}

/**
 * 진행 중인 옮기기 한 파일 (videos.json). 파일을 건드리기 전에 저장하고, 앱이 도중에 꺼지면 다음에 켤 때 마저 하거나 되돌린다.
 *  rename: 같은 드라이브에서 이름 바꾸는 중 · copy: 임시 복사본을 만드는 중 (원본 그대로) · delete: 복사본 비교 끝, 원본을 지우는 중
 * 경로는 [영상 폴더, 경로]로 남긴다 (외장하드의 드라이브 문자가 바뀌어도 찾는다).
 */
export interface PendingMoveSubtitle {
  /** 원본 삭제 전 / 원본은 이미 지움(또는 공유 자막) / 끝남 / 원본을 남기고 임시 복사본 정리 중 */
  step: 'delete' | 'finish' | 'done' | 'keep'
  size: number
  source: VideoIdentity
  copy: VideoIdentity
  /** 원본을 남기고 끝낸 자막은 옮긴 자막 목록에 넣지 않는다 */
  kept?: boolean
}

export interface PendingMove {
  step: 'rename' | 'copy' | 'delete'
  /** 마저 옮겼을 때 남길 기록 (영상의 [영상 폴더, 경로] 전 → 후) */
  entry: MoveEntry
  /** 다른 드라이브: 옮길 곳 폴더에 만든 영상의 임시 복사본 이름 ("이름.cv-태그.tmp"). 같은 드라이브면 null */
  temp: string | null
  /** 되찾을 보이는 영상 이름. 이름을 붙이기 전에 자막 목록과 함께 저장하며, 재시작에서 이어 한다 */
  visible?: string
  /** 자막 이름, 그 임시 복사본 이름, 함께 쓰는 자막(복사만 하고 원본은 남김)인지. 자막 이름은 양쪽이 같다 */
  subs: [string, string | null, boolean?][]
  /** 다른 드라이브의 영상·자막별 진행 단계. 예전 진행 기록에는 없다 */
  videoStep?: 'delete' | 'finish' | 'done'
  videoIdentity?: VideoIdentity
  renameIdentities?: Record<string, { size: number; identity: VideoIdentity }>
  subStates?: Record<string, PendingMoveSubtitle>
  /** 되돌리기였으면 그 기록 번호 */
  undo: string | null
  at: number
}

/** 옮긴 기록 창에 보일 끝나지 않은 진행 기록 (정리할 수 없으면 "기록만 버리기") */
export interface MoveJournalInfo {
  step: string
  /** 원래 자리·옮길 곳 ("영상 폴더 › 경로") */
  from: string
  to: string
  /** 기록에 있는 임시 복사본 이름 (옮길 곳 폴더 안) */
  temps: string[]
  /** 정리했는지 (기록이 남아 있으면 false) */
  settled: boolean
  /** 정리하지 못한 까닭 */
  problem: string
  /** 드라이브만 빠졌다 (다시 연결하면 앱이 알아서 정리한다. 화면은 "기록만 버리기"를 접어 둔다) */
  onlyOffline: boolean
  /** 기록만 버리기를 할 수 있는지 (원본을 지운 뒤인데 하나뿐인 복사본이 있는 드라이브가 없으면 안 된다) */
  canDiscard: boolean
  /** 기록만 버리기를 하면 무엇을 하는지, 또는 왜 할 수 없는지 */
  discardNote: string
  /** 원본을 지우던 중인데 옮길 곳 드라이브가 빠졌다: 하나뿐인 복사본일 수 있는 임시 파일이 그 드라이브에 남으므로 두 번 확인한 뒤에만 버린다 */
  stranded?: boolean
}

/** 옮길 곳 고르기의 폴더 하나 (디스크에서 읽는다) */
export interface MoveDir {
  name: string
  /** 영상 폴더 안의 경로 */
  rel: string
  /** 옮길 수 없는 폴더의 까닭 (훑지 않음 규칙 등) */
  blocked: string | null
}
