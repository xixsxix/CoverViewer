// 내 영상 › 작품 탭에서 고른 작품을 한꺼번에: 옮기기(옮기기 창), 자막 만들기(AutoSubtitle 대기열), 평점(이름의 ㅁ), 삭제(로컬 휴지통, 네트워크 직접 삭제).
// 옮기기는 창에서 계획을 보고 한 번 더 묻고, 자막·평점·휴지통은 보내기 전에 묻는다 (qBittorrent 추가 확인은 설정 켬이면).
// 묻는 글과 고른 것 요약, 휴지통 요청은 worksPick.ts(순수 함수). main의 videos/trash.ts가 로컬 휴지통과 네트워크 직접 삭제를 구분한다.
import { FEATURES } from '@shared/edition'
import { useMemo } from 'react'
import { MAX_RATING } from '@shared/rating'
import { useFileConfirm } from '../confirm'
import { useApp } from '../store'
import { formatBytes } from '../util'
import { needsSubtitle, playlistIds, subtitleConfirmText, useVideos } from '../videos'
import { pickedFiles, pickSummary, ratePickBlocked, ratePickText } from '../worksPick'
import { Icon } from './Icon'
import { openMove } from './MoveDialog'
import { Rating } from './Rating'

const STEPS = Array.from({ length: MAX_RATING }, (_, i) => i + 1)

export function WorksPickBar({
  codes,
  pageCount,
  onPickPage,
  onClear,
}: {
  codes: string[]
  pageCount: number
  onPickPage(): void
  /** 고르기 풀기 (휴지통으로 보낸 뒤에도) */
  onClear(): void
}) {
  const { toast, settings } = useApp()
  const { listing, owned, isOnline, rate, ratingBusy, makeSubtitles, subtitleBusy, trash, trashBusy } = useVideos()
  const confirm = useFileConfirm(listing)
  const s = useMemo(() => pickSummary(codes, owned, isOnline), [codes, owned, isOnline])
  const none = !codes.length

  const move = () => openMove(pickedFiles(codes, owned), `고른 작품 ${codes.length.toLocaleString()}편`)

  const subtitles = async () => {
    const ids = playlistIds(codes, owned, isOnline, needsSubtitle)
    if (
      ids.length &&
      !(await confirm(
        subtitleConfirmText(ids.length),
        listing?.files.filter((f) => ids.includes(f.id)),
      ))
    )
      return
    void makeSubtitles(ids)
  }

  const setRating = async (n: number) => {
    const blocked = ratePickBlocked(s)
    if (blocked) {
      toast(blocked)
      return
    }
    const files = pickedFiles(codes, owned)
    if (
      !(await confirm(
        ratePickText(s, n, settings.qbitConfirm),
        files.filter((f) => isOnline(f) && !f.dvd),
      ))
    )
      return
    void rate(files, n)
  }

  return (
    <div className="pick-bar" role="toolbar" aria-label="고른 작품">
      <span className="pick-count">
        {none ? (
          '카드를 눌러 작품을 고르세요 (Ctrl+클릭으로도 고릅니다)'
        ) : (
          <>
            <b>{s.works.toLocaleString()}편</b> 고름 · 파일 {s.files.toLocaleString()}개 · {formatBytes(s.bytes)}
            {s.offline > 0 && <span className="muted"> · 연결 안 됨 {s.offline}개</span>}
          </>
        )}
      </span>
      <button className="btn small ghost" disabled={!pageCount} onClick={onPickPage} title="이 쪽에 보이는 작품을 모두 고릅니다">
        이 쪽 모두 고르기
      </button>
      {!none && (
        <button className="btn small ghost" onClick={onClear}>
          고르기 풀기
        </button>
      )}
      <div className="spacer" />
      <button
        className="btn small"
        disabled={none}
        onClick={move}
        title="고른 작품의 파일을 다른 폴더로 옮깁니다. 옮기기 창에서 옮길 곳과 파일을 고르고 계획을 본 뒤 옮깁니다 (잘라내기)"
      >
        <Icon name="move" size={14} /> 옮기기
      </button>
      {FEATURES.subtitles && (
        <button
          className="btn small"
          disabled={none || subtitleBusy}
          onClick={subtitles}
          title="고른 작품 중 자막 없는 영상을 고른 순서대로 AutoSubtitle 창의 대기열로 보냅니다 (연결된 드라이브의 파일만, 같은 작품이 여럿이면 화질이 가장 좋은 것, 한 번에 100개까지)"
        >
          <Icon name="note" size={14} /> 자막 만들기
        </button>
      )}
      <span className="pick-rate" title="고른 작품의 내 평점을 한꺼번에 바꿉니다 (파일 이름의 ㅁ 부분만, 한 번 더 묻습니다)">
        <span className="muted small">평점</span>
        {STEPS.map((n) => (
          <button key={n} className="btn small ghost" disabled={none || ratingBusy.size > 0} aria-label={`${n}점`} onClick={() => setRating(n)}>
            <Rating value={n} />
          </button>
        ))}
        <button className="btn small ghost" disabled={none || ratingBusy.size > 0} onClick={() => setRating(0)}>
          지우기
        </button>
      </span>
      <button
        className="btn small danger"
        disabled={none || trashBusy}
        onClick={async () => {
          if (await trash(codes)) onClear()
        }}
        title="고른 영상과 자막을 삭제합니다 (로컬은 휴지통, NAS·네트워크는 바로 삭제). 실행 전에 확인합니다."
      >
        <Icon name="trash" size={14} /> {trashBusy ? '삭제 중…' : '삭제'}
      </button>
    </div>
  )
}
