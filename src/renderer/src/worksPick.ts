// 내 영상 › 작품 탭에서 여러 작품 고르기 (Ctrl+클릭, "고르기"를 켜면 그냥 클릭): 고른 작품과 그 파일, 요약, 한꺼번에 평점·휴지통 전에 묻는 글과 요청.
// 고른 작품으로 하는 일: 옮기기는 옮기기 창(MoveDialog → main의 videos/move.ts), 자막 만들기는 AutoSubtitle 대기열(videos/subtitles.ts),
// 평점은 이름의 ㅁ 부분 바꾸기(videos/rating.ts), 휴지통은 로컬 휴지통 및 네트워크 직접 삭제(videos/trash.ts).
// 이 파일은 window.api를 읽지 않는 순수 함수라 단위 테스트가 직접 부른다.
import { MAX_TRASH, type TrashRequest, type TrashResult, type VideoFile, type VideoRootInfo } from '@shared/videoTypes'
import { errMsg, formatBytes } from './util'
import type { Owned } from './videoFormat'

/** 고른 품번을 넣거나 뺀 새 모음 */
export function togglePicked(picked: ReadonlySet<string>, code: string): Set<string> {
  const next = new Set(picked)
  if (next.has(code)) next.delete(code)
  else next.add(code)
  return next
}

/** 고른 품번 중 지금 목록(order)에 있는 것만 그 순서대로. 거르기를 바꿔 안 보이게 된 작품은 한꺼번에 하는 일에 넣지 않는다 */
export function pickedInView(picked: ReadonlySet<string>, order: readonly string[]): string[] {
  return picked.size ? order.filter((c) => picked.has(c)) : []
}

/** 고른 작품의 파일 전부 (작품 순서대로, 작품 안은 분할·이름 순서) */
export function pickedFiles(codes: readonly string[], owned: Map<string, Owned>): VideoFile[] {
  return codes.flatMap((c) => owned.get(c)?.files ?? [])
}

/** 고른 것 요약 (막대·확인 글) */
export interface PickSummary {
  works: number
  files: number
  /** 영상 크기 합 (자막 빼고) */
  bytes: number
  /** 드라이브가 연결돼 있지 않은 파일 */
  offline: number
  /** DVD 폴더 (평점·휴지통은 하지 않는다) */
  dvd: number
  /** qBittorrent 저장 폴더의 파일 (연결된 것, 설정 켬이면 한 번 더 묻는다) */
  torrent: number
  /** 평점·휴지통을 할 수 있는 파일: 연결된 드라이브의 DVD가 아닌 것 */
  usable: number
  /** 그 파일들의 크기 합 */
  usableBytes: number
}

export function pickSummary(codes: readonly string[], owned: Map<string, Owned>, isOnline: (f: VideoFile) => boolean): PickSummary {
  const files = pickedFiles(codes, owned)
  const s: PickSummary = { works: codes.length, files: files.length, bytes: 0, offline: 0, dvd: 0, torrent: 0, usable: 0, usableBytes: 0 }
  for (const f of files) {
    s.bytes += f.size
    if (!isOnline(f)) s.offline++
    else if (f.dvd) s.dvd++
    else {
      s.usable++
      s.usableBytes += f.size
      if (f.torrent) s.torrent++
    }
  }
  return s
}

/** 그대로 두는 파일 (연결 안 됨·DVD) 글: "연결 안 된 드라이브의 파일 2개와 DVD 폴더 1개" (없으면 null) */
function leftText(s: PickSummary): string | null {
  const left = [s.offline && `연결 안 된 드라이브의 파일 ${s.offline}개`, s.dvd && `DVD 폴더 ${s.dvd}개`].filter(Boolean)
  return left.length ? left.join('와 ') : null
}

/** 한 번에 평점을 바꿀 수 있는 파일 수 (main의 setRating IPC가 받는 수와 같다: ipc/videos.ts. 넘으면 뒤의 것이 빠지므로 화면에서 먼저 막는다) */
export const MAX_RATE_FILES = 500

/** 고른 작품의 평점을 한꺼번에 바꿀 수 없는 까닭 (할 수 있으면 null) */
export function ratePickBlocked(s: PickSummary): string | null {
  if (!s.usable) return s.files && s.files === s.dvd ? 'DVD 폴더는 평점을 바꿀 수 없습니다' : '영상이 있는 드라이브가 연결돼 있지 않습니다'
  if (s.usable > MAX_RATE_FILES) return `한 번에 파일 ${MAX_RATE_FILES}개까지 평점을 바꿀 수 있습니다 (고른 파일 ${s.usable.toLocaleString()}개). 나눠서 고르세요`
  return null
}

/** 고른 작품의 평점을 한꺼번에 바꾸기 전에 묻는 글 (rating 0은 지우기) */
export function ratePickText(s: PickSummary, rating: number, qbitConfirm = true): string {
  const what = `고른 작품 ${s.works.toLocaleString()}편 (파일 ${s.usable.toLocaleString()}개)`
  const lines = [
    rating ? `${what}의 평점을 ${rating}점(ㅁ ${rating}개)으로 바꿀까요?` : `${what}의 평점을 지울까요?`,
    '',
    '파일 이름의 ㅁ 부분만 고칩니다 (같은 이름 자막도 함께). 검수 탭의 "이름을 바꾼 기록"에서 되돌릴 수 있습니다.',
  ]
  const left = leftText(s)
  if (left) lines.push(`${left}는 그대로 둡니다.`)
  if (s.torrent && qbitConfirm) lines.push(`qBittorrent 저장 폴더의 파일 ${s.torrent}개는 한 번 더 묻습니다.`)
  return lines.join('\n')
}

// ---------- 휴지통으로 (main의 videos/trash.ts: 로컬 휴지통, 네트워크 직접 삭제) ----------

/** 확인 글에 이름을 보일 작품 수 (나머지는 "외 n편") */
const TRASH_NAMES = 10

/** 고른 작품을 휴지통으로 보낼 수 없는 까닭 (보낼 수 있으면 null). 한 번에 보내는 수는 main(trashRequestFrom)과 같다 */
export function trashPickBlocked(s: PickSummary): string | null {
  if (!s.usable) return s.files && s.files === s.dvd ? 'DVD 폴더는 휴지통으로 보내지 않습니다 (탐색기에서 폴더째 지우세요)' : '영상이 있는 드라이브가 연결돼 있지 않습니다'
  if (s.usable > MAX_TRASH) return `한 번에 파일 ${MAX_TRASH}개까지 휴지통으로 보낼 수 있습니다 (고른 파일 ${s.usable.toLocaleString()}개). 나눠서 고르세요`
  return null
}

/**
 * 휴지통으로 보낼 파일이 어디에 얼마나 있는지 (확인 글). 작품 단위로 고르면 그 품번의 파일을 모든 영상 폴더·드라이브에서 모으므로
 * (videos.tsx의 owned), 다른 드라이브의 백업본이나 화질이 다른 두 벌도 함께 간다. 그것을 확인 글에 드러낸다.
 */
export interface TrashSpread {
  /** 보낼 파일(연결된 드라이브의 DVD 아닌 것)이 있는 작품, 고른 순서대로 */
  names: string[]
  /** 파일이 여러 벌인 작품: 같은 분할 번호의 파일이 둘 이상이거나 둘 이상의 영상 폴더에 있다 (분할 cd1·cd2만인 작품은 아니다) */
  copies: string[]
  /** 그중 둘 이상의 영상 폴더에 있는 작품 (다른 드라이브의 백업본일 수 있다) */
  spread: string[]
  /** 영상 폴더마다 보낼 파일 수 (고른 순서에서 먼저 나온 폴더부터) */
  byRoot: { root: string; files: number }[]
}

export function trashSpread(codes: readonly string[], owned: Map<string, Owned>, isOnline: (f: VideoFile) => boolean): TrashSpread {
  const out: TrashSpread = { names: [], copies: [], spread: [], byRoot: [] }
  const perRoot = new Map<string, number>()
  for (const c of codes) {
    const files = (owned.get(c)?.files ?? []).filter((f) => isOnline(f) && !f.dvd)
    if (!files.length) continue
    out.names.push(c)
    for (const f of files) perRoot.set(f.root, (perRoot.get(f.root) ?? 0) + 1)
    const roots = new Set(files.map((f) => f.root))
    const parts = new Set(files.map((f) => f.part ?? 0))
    if (roots.size > 1) out.spread.push(c)
    if (roots.size > 1 || parts.size < files.length) out.copies.push(c)
  }
  out.byRoot = [...perRoot].map(([root, files]) => ({ root, files }))
  return out
}

/** 품번 목록 글: 앞의 몇 개는 그대로, 나머지는 "외 n편" */
const codeList = (codes: readonly string[]) => codes.slice(0, TRASH_NAMES).join(', ') + (codes.length > TRASH_NAMES ? ` 외 ${(codes.length - TRASH_NAMES).toLocaleString()}편` : '')

/** 휴지통으로 보내기 전에 묻는 글. spread: 보낼 파일의 모양(trashSpread), roots: 영상 폴더 이름 */
export function trashPickText(s: PickSummary, spread: TrashSpread, roots: Map<string, VideoRootInfo>, qbitConfirm = true): string {
  const lines = [
    `고른 작품 ${s.works.toLocaleString()}편의 파일 ${s.usable.toLocaleString()}개 (${formatBytes(s.usableBytes)})를 삭제할까요?`,
    `보낼 작품: ${codeList(spread.names)}`,
    `영상 폴더별 파일: ${spread.byRoot.map((r) => `${roots.get(r.root)?.label ?? '?'} ${r.files.toLocaleString()}개`).join(' · ')}`,
  ]
  if (spread.copies.length) {
    const other = spread.spread.length ? ` (그중 ${spread.spread.length.toLocaleString()}편은 다른 영상 폴더에도 있습니다: ${codeList(spread.spread)})` : ''
    lines.push(
      `주의: 작품 ${spread.copies.length.toLocaleString()}편은 파일이 여러 벌이라 모두 보냅니다${other}. 다른 드라이브의 백업본이나 화질이 다른 판을 남기려면 취소하고 중복 탭에서 정리하세요.`,
    )
  }
  lines.push(
    '',
    '· 같은 이름 자막도 함께 처리합니다. 로컬은 윈도우 휴지통, NAS·네트워크 드라이브는 바로 삭제합니다 (복원 보장 없음, 원래 경로는 data\\logs\\videos.log에 남습니다).',
    '· 로컬 휴지통에 넣지 못하는 파일 및 재생 중인 파일은 그대로 둡니다.',
  )
  const left = leftText(s)
  if (left) lines.push(`· ${left}는 그대로 둡니다.`)
  if (s.torrent && qbitConfirm) lines.push(`· qBittorrent 저장 폴더의 파일 ${s.torrent}개는 다음에 한 번 더 묻습니다.`)
  return lines.join('\n')
}

/** qBittorrent 저장 폴더의 파일도 보낼지 한 번 더 묻는 글 */
export function trashTorrentText(n: number): string {
  return [
    `고른 파일 중 ${n}개는 qBittorrent 저장 폴더에 있습니다. 삭제하면 qBittorrent의 공유(시드)가 끊기고 "파일 없음" 오류가 납니다.`,
    '',
    '그 파일들도 삭제할까요? (취소하면 이번 작업 전체를 중단합니다)',
  ].join('\n')
}

/** main에 보낼 요청: 확인한 파일만 (연결된 드라이브의 DVD가 아닌 것. qBittorrent 저장 폴더의 파일은 함께 보내기로 한 때만) */
export function trashRequest(codes: readonly string[], owned: Map<string, Owned>, isOnline: (f: VideoFile) => boolean, torrentOk: boolean): TrashRequest {
  const ids = pickedFiles(codes, owned)
    .filter((f) => isOnline(f) && !f.dvd && (torrentOk || !f.torrent))
    .map((f) => f.id)
  return { ids, torrentOk }
}

/** 작품 탭과 표지 카드가 함께 쓰는 확인 흐름. 확인을 띄우기 전에 파일 번호를 고정해 그때 보지 않은 파일은 보내지 않는다. */
export async function runTrashPick(
  codes: readonly string[],
  owned: Map<string, Owned>,
  roots: Map<string, VideoRootInfo>,
  isOnline: (f: VideoFile) => boolean,
  deps: { qbitConfirm?: boolean; confirm(text: string): Promise<boolean>; trash(req: TrashRequest): Promise<TrashResult>; toast(text: string): void },
): Promise<boolean> {
  const s = pickSummary(codes, owned, isOnline)
  const blocked = trashPickBlocked(s)
  if (blocked) {
    deps.toast(blocked)
    return false
  }
  const qbitConfirm = deps.qbitConfirm !== false
  const text = trashPickText(s, trashSpread(codes, owned, isOnline), roots, qbitConfirm)
  const ordinary = trashRequest(codes, owned, isOnline, false)
  const withTorrent = trashRequest(codes, owned, isOnline, true)
  if ((await deps.confirm(text)) !== true) return false
  // 추가 확인도 명시적으로 승인한 때만 실행한다. 취소하면 일반 파일도 보내지 않는다.
  const torrentOk = s.torrent > 0 && qbitConfirm
  if (torrentOk && (await deps.confirm(trashTorrentText(s.torrent))) !== true) return false
  // 설정을 끈 때는 파일 번호만 포함한다. main도 자기 설정을 읽어 추가 확인 생략을 판단한다.
  const req = !qbitConfirm ? { ...withTorrent, torrentOk: false } : torrentOk ? withTorrent : ordinary
  if (!req.ids.length) {
    deps.toast('휴지통으로 보낼 파일이 없습니다')
    return false
  }
  try {
    deps.toast(trashSummary(await deps.trash({ ...req, networkDeleteOk: true })))
    return true
  } catch (e) {
    deps.toast(`삭제하지 못했습니다: ${errMsg(e)}`)
    return false
  }
}

/** 휴지통으로 보낸 뒤의 알림 */
export function trashSummary(r: TrashResult): string {
  const parts: string[] = []
  const recycled = r.trashed - (r.deleted ?? 0)
  const recycledSubs = r.subs - (r.deletedSubs ?? 0)
  if (recycled) parts.push(`휴지통으로 보냈습니다: 영상 ${recycled}개${recycledSubs ? `, 자막 ${recycledSubs}개` : ''} (윈도우 휴지통에서 되살릴 수 있습니다)`)
  if (r.deleted) parts.push(`네트워크 직접 삭제: 영상 ${r.deleted}개${r.deletedSubs ? `, 자막 ${r.deletedSubs}개` : ''} (복원 보장 없음)`)
  if (!parts.length) parts.push('삭제된 파일이 없습니다')
  if (r.failed.length) parts.push(`그대로 둔 것 ${r.failed.length}개: ${r.failed[0].name} — ${r.failed[0].reason}${r.failed.length > 1 ? ` 외 ${r.failed.length - 1}개` : ''}`)
  if (r.warnings.length) parts.push(`${r.warnings[0]}${r.warnings.length > 1 ? ` 외 ${r.warnings.length - 1}개` : ''}`)
  return parts.join(' · ')
}
