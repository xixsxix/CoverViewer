import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { coverSrc } from '@shared/constants'
import type { RecentPlay } from '@shared/videoTypes'
import type { Settings, WorkSummary } from '@shared/types'
import { useApp, useKoTitles, useViewerActions } from '../store'
import { toViewerPaging, type GridPaging } from '../viewerPaging'
import { errMsg, formatDate, personLabel, titleOf } from '../util'
import { playbackInfo, workPlayback, playedLabel, useVideoActions, useVideos, workRating } from '../videos'
import { CodeLinkIcon } from './CodeLinks'
import { CompareToggle } from './CompareView'
import { ListAddButton } from './WorkLists'
import { Icon } from './Icon'
import { NewBadge } from './NewBadge'
import { Rating, ratingTitle } from './Rating'
import { torrentLabel } from '../torrentView'
import { CARD_SHORTCUTS, shortcutAction } from '../shortcuts'

/** 카드 고르기 (내 영상 › 작품 탭): Ctrl+클릭, 고르기 모드(mode)면 그냥 클릭으로 고른다 */
export interface CardPick {
  mode: boolean
  picked: ReadonlySet<string>
  onPick(code: string): void
  /** 카드를 끌 수 있게 한다 (폴더별 보기: 왼쪽 폴더 나무에 놓아 옮기기, folderDrag.ts). 끌기 처리는 감싼 쪽이 data-card로 한다 */
  drag?: boolean
}

/**
 * 표지 카드. 앞표지 모드에서는 DMM 가로 표지(뒤표지+앞표지)의 오른쪽 절반만 세로로 보여준다.
 * 가로·세로 비율이 일반 표지와 다르면(아마추어·VR 등) 잘라내지 않고 전체를 보여준다.
 * onPick이 있으면 Ctrl+클릭(고르기 모드면 그냥 클릭·Enter)이 뷰어 대신 고르기다.
 */
export const CoverCard = memo(function CoverCard({
  item,
  onOpen,
  note,
  picked,
  pickMode,
  onPick,
  drag,
  playRecord,
}: {
  item: WorkSummary
  playRecord?: RecentPlay
  onOpen(): void
  note?: string | null
  picked?: boolean
  pickMode?: boolean
  onPick?: (code: string) => void
  drag?: boolean
}) {
  const { settings, library, history, patchLibrary, toast, catalog, names, received } = useApp()
  const title = useKoTitles((titles) => titleOf(item, settings, titles))
  const { mine, roots, isOnline, play, lastPlay, recordFile, trashBusy } = useVideos((v) => ({
    mine: v.owned.get(item.code),
    roots: v.roots,
    isOnline: v.isOnline,
    play: v.play,
    lastPlay: v.owned.has(item.code) ? v.played.get(item.code) : undefined,
    recordFile: playRecord?.fileId ? v.listing?.files.find((f) => f.id === playRecord.fileId) : undefined,
    trashBusy: v.trashBusy,
  }))
  const { playWork, trash } = useVideoActions()
  const torrent = received.get(item.code)
  const playable = playRecord ? !!recordFile && isOnline(recordFile) : !!mine?.online
  const playback = playbackInfo(playRecord ? (recordFile ? [recordFile] : []) : workPlayback(mine, isOnline), !!playRecord)
  const rating = workRating(mine)
  const [retry, setRetry] = useState(0)
  // 상태를 주소와 함께 기억한다 (주소가 바뀌면 저절로 "불러오는 중"이 된다).
  const [loaded, setLoaded] = useState<{ src: string; ok: boolean } | null>(null)
  const [wide, setWide] = useState(true)
  const entry = library.get(item.code)
  const seen = history.has(item.code)
  const cast = item.actresses.map((a) => personLabel('actress', a, settings, names, true))
  const src = coverSrc(item, retry, catalog?.importedAt ?? 0)
  const state: 'loading' | 'ok' | 'fail' = loaded?.src === src ? (loaded.ok ? 'ok' : 'fail') : 'loading'

  const save = async () => {
    try {
      const file = await window.api.covers.save({ id: item.id, code: item.code })
      if (file) toast('표지를 저장했습니다')
    } catch (e) {
      toast(`저장하지 못했습니다: ${errMsg(e)}`)
    }
  }

  return (
    <article
      className={`card${seen ? ' seen' : ''}${picked ? ' picked' : ''}`}
      tabIndex={0}
      data-card={item.code}
      aria-selected={onPick ? !!picked : undefined}
      draggable={drag || undefined}
      onClick={(e) => {
        if (onPick && (pickMode || e.ctrlKey || e.metaKey)) onPick(item.code)
        else onOpen()
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || shortcutAction(CARD_SHORTCUTS, e) !== 'openCard') return
        if (onPick && (pickMode || e.ctrlKey || e.metaKey)) onPick(item.code)
        else onOpen()
      }}
    >
      <div className={`card-cover mode-${settings.coverMode}${wide ? ' wide' : ' tall'}`}>
        <img
          key={src}
          src={src}
          loading="lazy"
          alt=""
          draggable={false}
          onLoad={(e) => {
            const img = e.currentTarget
            const r = img.naturalWidth / Math.max(1, img.naturalHeight)
            // DMM 일반 표지는 800×538 (1.49:1) 정도. 그 범위일 때만 앞표지를 잘라 보여준다.
            setWide(r > 1.3 && r < 1.7)
            setLoaded({ src, ok: true })
          }}
          onError={() => setLoaded({ src, ok: false })}
          style={state === 'fail' ? { visibility: 'hidden' } : undefined}
        />
        {state === 'loading' && <div className="cover-wait" />}
        {state === 'fail' && (
          <div className="noimg" onClick={(e) => e.stopPropagation()}>
            <Icon name="image" size={22} />
            <span>표지를 찾지 못했습니다</span>
            <button className="btn small" onClick={() => setRetry((n) => n + 1)}>
              다시 찾기
            </button>
          </div>
        )}
        <div className="card-badges">
          {torrent && (
            <span className="badge badge-dim" data-torrent title=".torrent 파일을 받은 기록 (같은 작품의 다른 판 포함, 파일 수정 날짜, 영상 다운로드 완료 여부와는 별개)">
              {torrentLabel(torrent)}
            </span>
          )}
          {entry?.favorite && (
            <span className="badge badge-fav" title="즐겨찾기">
              <Icon name="star" size={12} fill />
            </span>
          )}
          {entry?.checked && (
            <span className="badge badge-ok" title="확인 완료">
              <Icon name="check" size={12} />
            </span>
          )}
          {entry?.note && (
            <span className="badge" title={entry.note}>
              <Icon name="note" size={12} />
            </span>
          )}
          {!!item.editions && (
            <span className="badge badge-dim" title={`같은 작품의 다른 판 ${item.editions}개 (한정판·특전판·렌탈판 등) · 뷰어의 작품 정보에서 볼 수 있습니다`}>
              +{item.editions}판
            </span>
          )}
          {item.id === null && (
            <span className="badge badge-dim" title="작품 데이터에 없는 품번 (표지만 찾음)">
              표지만
            </span>
          )}
          {rating > 0 && (
            <span className="badge badge-rating" title={ratingTitle(rating)}>
              <Rating value={rating} />
            </span>
          )}
          {lastPlay && (
            <span className="badge badge-dim badge-played" title={playedLabel(lastPlay)}>
              본 적 있음
            </span>
          )}
          {mine && <NewBadge files={mine.files} className="badge badge-new" />}
        </div>
        {(mine || playRecord) && (
          <button
            className={`own-badge${playable ? '' : ' offline'}`}
            disabled={!!playRecord && !playable}
            title={
              playRecord && !playable
                ? '기록 당시 파일과 지금 파일의 연결을 확인할 수 없습니다'
                : !playable && mine
                  ? `${[...new Set(mine.files.map((f) => roots.get(f.root)?.label ?? '외장하드'))].join(', ')}에 있음 · 연결하면 재생할 수 있습니다`
                  : playback.title
            }
            onClick={(e) => {
              e.stopPropagation()
              if (playRecord) {
                if (recordFile) void play(recordFile, playRecord)
              } else void playWork(item.code)
            }}
          >
            <Icon name="play" size={12} fill />
            <span className="own-play-label">{playback.text}</span>
          </button>
        )}
        {mine && (
          <button
            className="icon-btn card-trash"
            title={trashBusy ? '삭제하는 중…' : `${item.code}의 내 영상 파일 삭제 (선택한 파일 확인)`}
            aria-label={`${item.code} 내 영상 삭제`}
            disabled={trashBusy}
            onClick={(e) => {
              e.stopPropagation()
              void trash([item.code])
            }}
          >
            <Icon name="trash" size={17} />
          </button>
        )}
        {onPick && (pickMode || picked) && (
          <span className={`card-pick${picked ? ' on' : ''}`} title={picked ? '고름 (다시 누르면 뺍니다)' : '눌러서 고르기'} aria-hidden>
            {picked && <Icon name="check" size={14} />}
          </span>
        )}
        <div className="card-actions" onClick={(e) => e.stopPropagation()}>
          <button
            className={`icon-btn${entry?.favorite ? ' on' : ''}`}
            title={entry?.favorite ? '즐겨찾기 해제' : '즐겨찾기'}
            onClick={() => patchLibrary(item.code, { favorite: !entry?.favorite, title })}
          >
            <Icon name="star" size={17} fill={!!entry?.favorite} />
          </button>
          <button
            className={`icon-btn${entry?.checked ? ' on-ok' : ''}`}
            title={entry?.checked ? '확인 표시 해제' : '확인 완료로 표시'}
            onClick={() => patchLibrary(item.code, { checked: !entry?.checked, title })}
          >
            <Icon name="check" size={17} />
          </button>
          <button
            className="icon-btn"
            title="품번 복사"
            onClick={async () => {
              await window.api.app.copy(item.code)
              toast(`품번 ${item.code}를 복사했습니다`)
            }}
          >
            <Icon name="copy" size={17} />
          </button>
          <CodeLinkIcon code={item.code} />
          <CompareToggle code={item.code} />
          <ListAddButton code={item.code} />
          <button className="icon-btn" title="표지 저장" onClick={save} disabled={state !== 'ok'}>
            <Icon name="download" size={17} />
          </button>
        </div>
      </div>
      <div className="card-info">
        <div className="card-code">
          <strong>{item.code}</strong>
          {item.date && <span className="muted small">{formatDate(item.date)}</span>}
        </div>
        {title && (
          <h3 className="card-title" title={title}>
            {title}
          </h3>
        )}
        {cast.length > 0 && (
          <div className="card-cast" title={item.actresses.map((a, i) => (cast[i] !== a.name ? `${cast[i]} (${a.name})` : a.name)).join(', ')}>
            {cast.slice(0, 3).join(', ')}
            {cast.length > 3 && ` 외 ${cast.length - 3}명`}
          </div>
        )}
        {note && <div className="card-note">{note}</div>}
      </div>
    </article>
  )
})

/** 방향키로 옆·위아래 카드로 옮긴다. 줄 바뀜은 화면 위치로 판단한다. */
function moveFocus(grid: HTMLElement, from: HTMLElement, key: string): void {
  const cards = [...grid.querySelectorAll<HTMLElement>('.card[data-card]')]
  const i = cards.indexOf(from)
  if (i < 0) return
  let target: HTMLElement | undefined
  if (key === 'ArrowRight') target = cards[i + 1]
  else if (key === 'ArrowLeft') target = cards[i - 1]
  else {
    const r = from.getBoundingClientRect()
    const cx = r.left + r.width / 2
    const down = key === 'ArrowDown'
    let best = Infinity
    for (const c of cards) {
      const cr = c.getBoundingClientRect()
      const dy = cr.top - r.top
      if (down ? dy <= 4 : dy >= -4) continue
      const score = Math.abs(dy) * 4 + Math.abs(cr.left + cr.width / 2 - cx)
      if (score < best) {
        best = score
        target = c
      }
    }
  }
  if (target) {
    target.focus()
    target.scrollIntoView({ block: 'nearest' })
  }
}

/** onOpen이 없으면 그 목록으로 뷰어를 연다. size·className: 뷰어 안의 작은 목록처럼 설정과 다른 크기로 보일 때. pick: 카드 고르기 (작품 탭) */
export function CoverGrid({
  items,
  notes,
  active = true,
  onOpen,
  size,
  className,
  paging,
  pick,
}: {
  items: WorkSummary[]
  notes?: Map<string, string>
  active?: boolean
  onOpen?: (index: number) => void
  size?: Settings['cardSize']
  className?: string
  /** 쪽 단위 목록이면: 뷰어가 쪽 끝에서 다음·이전 쪽을 이어 붙이게 한다 (page: 지금 보이는 쪽) */
  paging?: GridPaging
  pick?: CardPick
}) {
  const { settings } = useApp()
  const { openViewer } = useViewerActions()
  const koTitles = useKoTitles()
  const gridRef = useRef<HTMLDivElement>(null)
  // 같은 품번 순서면 정보·제목 갱신에도 열기 함수는 유지하고, 클릭 때 최신 목록·쪽을 읽는다.
  const openNow = useRef({ items, onOpen, paging })
  useLayoutEffect(() => {
    openNow.current = { items, onOpen, paging }
  }, [items, onOpen, paging])
  const cardKeys = items.map((item) => `${item.id}:${item.code}`).join(',')
  const openCards = useMemo(
    () =>
      cardKeys.split(',').map((_, i) => () => {
        const { items, onOpen, paging } = openNow.current
        if (onOpen) onOpen(i)
        else openViewer(items, i, false, paging && toViewerPaging(paging, items))
      }),
    [cardKeys, openViewer],
  )
  // 제목을 한국어로 볼 때: 화면에 들어온 카드(곧 보일 한 줄 포함)만 번역을 요청한다. 미리 번역하지 않는다.
  // 스크롤하면 지금 보이는 카드로 요청을 바꾸므로 지나간 카드는 번역하지 않는다.
  const wanted = settings.titleLang === 'ko' && settings.translateEnabled && active
  const itemsKey = wanted ? items.map((i) => i.code).join(',') : ''
  const koRef = useRef(koTitles)
  koRef.current = koTitles
  useEffect(() => {
    const grid = gridRef.current
    if (!itemsKey || !grid) return
    const seen = new Set<string>()
    let timer: number | undefined
    const send = () => {
      timer = undefined
      // 화면 위쪽 카드부터
      const codes = items.filter((i) => seen.has(i.code) && i.id !== null && i.titleJa && !i.titleKo && !koRef.current.has(i.code)).map((i) => i.code)
      if (codes.length) window.api.titles.request(codes, 'visible').catch(() => {})
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const code = (e.target as HTMLElement).dataset.card
          if (!code) continue
          if (e.isIntersecting) seen.add(code)
          else seen.delete(code)
        }
        // 스크롤하는 동안에는 기다렸다가 멈추면 요청한다.
        window.clearTimeout(timer)
        timer = window.setTimeout(send, 250)
      },
      { rootMargin: '150px 0px' },
    )
    grid.querySelectorAll<HTMLElement>('.card[data-card]').forEach((el) => io.observe(el))
    return () => {
      io.disconnect()
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey])
  return (
    <div
      ref={gridRef}
      className={`grid size-${size ?? settings.cardSize} mode-${settings.coverMode}${className ? ` ${className}` : ''}`}
      onKeyDown={(e) => {
        if (shortcutAction(CARD_SHORTCUTS, e) !== 'focusCard') return
        const card = (e.target as HTMLElement).closest<HTMLElement>('.card[data-card]')
        if (!card || e.target !== card) return
        e.preventDefault()
        moveFocus(e.currentTarget, card, e.key)
      }}
    >
      {items.map((item, i) => (
        <CoverCard
          key={`${item.id ?? 'c'}:${item.code}`}
          item={item}
          note={notes?.get(item.code)}
          onOpen={openCards[i]}
          picked={pick?.picked.has(item.code)}
          pickMode={pick?.mode}
          onPick={pick?.onPick}
          drag={pick?.drag}
        />
      ))}
    </div>
  )
}
