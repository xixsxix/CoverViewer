// 품번 없는 영상 (그리고 FC2·무수정처럼 작품 데이터 밖 품번): 장면 썸네일 타일, 눌러서 재생.
// 실제 폴더마다 카드로 묶어 보고(채널별로 정리한 폴더), 길이·가로세로·안 본 것으로 거르고, 이름 낱말·채널 칩으로 좁힌다.
// 이름 다듬기·칩·폴더 카드 계산은 순수 모듈 nocodeView.ts. 파일 이름은 바꾸지 않는다 (보이는 글만).
import { FEATURES } from '@shared/edition'
import { useMemo, useState } from 'react'
import { fileRating } from '@shared/rating'
import { isNonDmmCode } from '@shared/videoNames'
import { playKey, type VideoFile } from '@shared/videoTypes'
import { useFileConfirm } from '../confirm'
import { chipKeys, folderCards, folderKey, hasChips, inLength, inShape, LENGTH_LABEL, tileTitle, topChips, type FolderCard, type LengthBucket, type Shape } from '../nocodeView'
import { sortTiles, TILE_DEFAULT_DIR, TILE_SORTS, type TileSort } from '../sortView'
import { useSortPref } from '../useSortPref'
import { useTabPage, useTabScope, useTabValue } from '../tabState'
import { restoredChoice } from '../tabStateView'
import { formatBytes } from '../util'
import { needsSubtitle, placeOf, subtitleConfirmText, useNameHints, useVideos } from '../videos'
import { Icon } from './Icon'
import { openMove } from './MoveDialog'
import { Pagination } from './Pagination'
import { SortBar } from './SortBar'
import { useRequestThumbs, VideoTile } from './VideoTile'

const PER_PAGE = 120
const OUTSIDE = '__outside__'
const OUTSIDE_LABEL = '작품 데이터 밖 품번 (FC2·무수정·MGS 아마추어)'
const SORT_LABEL: [TileSort, string][] = [
  ['folder', '폴더순'],
  ['added', '받은 순'],
  ['rating', '평점순'],
  ['size', '큰 순'],
  ['name', '이름순'],
  ['length', '길이순'],
  ['recent', '최근 재생순'],
  ['random', '무작위'],
]
const SHAPES: [Shape, string][] = [
  ['all', '가로·세로'],
  ['landscape', '가로 영상'],
  ['portrait', '세로 영상'],
]
/** 이어서 재생에 한 번에 넣는 수 (main의 상한과 같다) */
const PLAYLIST_MAX = 5000

/** 묶음: 실제 폴더 (영상 폴더 + 폴더 경로). 데이터 밖 품번은 한 묶음 */
function groupOf(f: VideoFile): string {
  return f.kind === 'outside' ? OUTSIDE : folderKey(f)
}

const restoredChips = (v: unknown, f: string[]): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 10) : f)

export function VideoTiles({ active }: { active: boolean }) {
  const scope = useTabScope()
  const { listing, roots, status, isOnline, makeSubtitles, subtitleBusy, played, playAll, thumbSrc } = useVideos()
  const hints = useNameHints()
  const confirm = useFileConfirm(listing)
  const [view, setView] = useTabValue<'folders' | 'tiles'>(scope, 'view', 'folders', (v, f) => restoredChoice(v, ['folders', 'tiles'], f))
  const [group, setGroup] = useTabValue(scope, 'group', '')
  const [filter, setFilter] = useTabValue(scope, 'filter', '')
  const [editing, setEditing] = useState<string | null>(null)
  const [noSub, setNoSub] = useTabValue(scope, 'noSub', false)
  const [unplayed, setUnplayed] = useTabValue(scope, 'unplayed', false)
  const [len, setLen] = useTabValue<LengthBucket>(scope, 'len', 'all', (v, f) => restoredChoice(v, ['all', 'short', 'mid', 'long'], f))
  const [shape, setShape] = useTabValue<Shape>(scope, 'shape', 'all', (v, f) => restoredChoice(v, ['all', 'landscape', 'portrait'], f))
  const [chips, setChips] = useTabValue<string[]>(scope, 'chips', [], restoredChips)
  const [seed, setSeed] = useTabValue(scope, 'seed', 1)
  // 자막 없음을 보는 동안만 평점순으로 (자막을 먼저 만들 것). 끄면 원래 고르던 순서로 돌아온다
  const { sort, dir, setSort, toggleDir } = useSortPref('videos.sort.nocode', TILE_SORTS, 'folder', TILE_DEFAULT_DIR, noSub ? 'rating' : null)
  /** 내 평점 거르기: 0 전체, -1 평점 있음, 1~4 그 점수 이상 */
  const [minRate, setMinRate] = useTabValue(scope, 'minRate', 0, (v, f) => (typeof v === 'number' && [-1, 0, 1, 2, 3, 4].includes(v) ? v : f))
  const [page, setPage] = useTabPage(scope, JSON.stringify([view, group, filter, sort, dir, noSub, minRate, unplayed, len, shape, chips, seed]))

  const all = useMemo(() => (listing?.files ?? []).filter((f) => (f.kind === 'none' && !f.review) || (f.kind === 'outside' && isNonDmmCode(f.code))), [listing])

  // 파일마다 칩 열쇠·다듬은 제목은 한 번만 (목록·배운 것이 바뀔 때)
  const keys = useMemo(() => new Map(all.map((f) => [f.id, chipKeys(f, hints)])), [all, hints])
  const titles = useMemo(() => new Map(all.map((f) => [f.id, tileTitle(f, hints)])), [all, hints])

  const groups = useMemo(() => {
    const m = new Map<string, { label: string; count: number }>()
    for (const f of all) {
      const g = groupOf(f)
      const e = m.get(g) ?? { label: g === OUTSIDE ? OUTSIDE_LABEL : placeOf(f, roots), count: 0 }
      e.count++
      m.set(g, e)
    }
    return [...m.entries()].sort((a, b) => (a[0] === OUTSIDE ? -1 : b[0] === OUTSIDE ? 1 : a[1].label.localeCompare(b[1].label, 'ko', { numeric: true })))
  }, [all, roots])
  // 예전 판에 저장한 묶음(맨 위 폴더)처럼 지금 없는 묶음이면 모두로
  const current = groups.some(([g]) => g === group) ? group : ''
  const showFolders = view === 'folders' && !current

  // 칩을 뺀 조건 (칩 목록은 이 결과에서 센다)
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return all.filter((f) => {
      if (current && groupOf(f) !== current) return false
      if (noSub && (f.subs || f.dvd)) return false
      if (minRate && fileRating(f) < Math.max(1, minRate)) return false
      if (unplayed && played.has(playKey(f))) return false
      if (!inLength(f, len) || !inShape(f, shape)) return false
      if (!q) return true
      const t = titles.get(f.id)
      return (
        f.name.toLowerCase().includes(q) ||
        f.dir.toLowerCase().includes(q) ||
        (f.code ?? '').toLowerCase().includes(q) ||
        !!t?.title.toLowerCase().includes(q) ||
        !!t?.channel?.toLowerCase().includes(q) ||
        !!f.info?.tags.some((x) => x.toLowerCase().includes(q))
      )
    })
  }, [all, current, filter, noSub, minRate, unplayed, played, len, shape, titles])

  const chipList = useMemo(
    () =>
      topChips(
        filtered,
        (f) => keys.get(f.id) ?? [],
        hints,
        (k) => (k.startsWith('tag:') ? `#${k.slice(4)}` : null),
      ),
    [filtered, keys, hints],
  )

  const shown = useMemo(() => {
    const list = chips.length ? filtered.filter((f) => hasChips(keys.get(f.id) ?? [], chips)) : [...filtered]
    return sortTiles(
      list,
      sort,
      dir,
      (f) => placeOf(f, roots),
      (f) => groupOf(f) === OUTSIDE,
      { lastPlayed: (f) => played.get(playKey(f))?.at ?? null, seed },
    )
  }, [filtered, chips, keys, sort, dir, roots, played, seed])

  const cards = useMemo(() => {
    if (!showFolders) return []
    const list = chips.length ? filtered.filter((f) => hasChips(keys.get(f.id) ?? [], chips)) : filtered
    return folderCards(list, (f) => played.has(playKey(f)), groupOf).sort((a, b) =>
      a.key === OUTSIDE
        ? -1
        : b.key === OUTSIDE
          ? 1
          : sort === 'added'
            ? b.latest - a.latest
            : placeOf(a.first, roots).localeCompare(placeOf(b.first, roots), 'ko', { numeric: true }),
    )
  }, [showFolders, filtered, chips, keys, played, roots, sort])

  const noSubCount = useMemo(() => all.filter((f) => !f.subs && !f.dvd).length, [all])
  const ratedCount = useMemo(() => all.filter((f) => fileRating(f) > 0).length, [all])
  const unplayedCount = useMemo(() => all.filter((f) => !played.has(playKey(f))).length, [all, played])
  const pages = showFolders ? 1 : Math.max(1, Math.ceil(shown.length / PER_PAGE))
  const currentPage = Math.min(page, pages)
  const pageItems = showFolders ? [] : shown.slice((currentPage - 1) * PER_PAGE, currentPage * PER_PAGE)
  // 보이는 쪽의 썸네일을 먼저 만든다 (폴더 카드면 카드의 미리 보기)
  const previews = useMemo(() => cards.flatMap((c) => (c.preview.length ? c.preview : [c.first])), [cards])
  useRequestThumbs(showFolders ? previews : pageItems, active)

  const totalBytes = shown.reduce((a, f) => a + f.size, 0)
  const thumbs = status?.thumbs
  const groupLabel = current ? (groups.find(([g]) => g === current)?.[1].label ?? '') : ''
  const viewLabel = [groupLabel || '품번 없는 영상', ...chips.map((c) => chipList.find((x) => `${x.kind}:${x.key}` === c)?.label ?? c.slice(c.indexOf(':') + 1))].join(' · ')
  const playable = shown.filter((f) => isOnline(f))
  const movable = shown.filter((f) => !f.dvd && isOnline(f))
  const toggleChip = (k: string) => setChips((cs) => (cs.includes(k) ? cs.filter((c) => c !== k) : [...cs, k]))
  let lastPlace = ''

  return (
    <div className="tiles-page">
      <div className="filterbar">
        <div className="seg-group sub">
          <button className={view === 'folders' ? 'on' : ''} onClick={() => setView('folders')} title="폴더마다 카드 하나로 보고, 누르면 그 폴더의 영상을 봅니다">
            <Icon name="grid" size={14} /> 폴더 카드
          </button>
          <button className={view === 'tiles' ? 'on' : ''} onClick={() => setView('tiles')} title="영상을 모두 한 목록으로">
            <Icon name="list" size={14} /> 영상 목록
          </button>
        </div>
        <div className="searchbox small">
          <Icon name="search" size={16} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="제목·채널·태그·파일 이름·폴더에서 찾기" />
        </div>
        <select value={current} onChange={(e) => setGroup(e.target.value)} title="실제 폴더 하나만">
          <option value="">모든 폴더 ({all.length.toLocaleString()})</option>
          {groups.map(([g, e]) => (
            <option key={g} value={g}>
              {e.label} ({e.count.toLocaleString()})
            </option>
          ))}
        </select>
        <SortBar options={SORT_LABEL} sort={sort} dir={dir} onSort={setSort} onDir={toggleDir} />
        {sort === 'random' && (
          <button className="btn small" onClick={() => setSeed((s) => (s % 1_000_000) + 1)} title="무작위 순서를 다시 섞습니다">
            <Icon name="refresh" size={14} /> 다시 섞기
          </button>
        )}
        <button
          className={`chip-toggle${unplayed ? ' on' : ''}`}
          onClick={() => setUnplayed(!unplayed)}
          title="한 번도 재생하지 않은 영상만 (이 앱에서 연 것과 PotPlayer에서 바로 연 것으로 셉니다)"
        >
          안 본 것 {unplayedCount.toLocaleString()}
        </button>
        <select value={len} onChange={(e) => setLen(e.target.value as LengthBucket)} title="영상 길이 (영상 정보를 아직 읽지 못한 것은 빠집니다)">
          {LENGTH_LABEL.map(([b, label]) => (
            <option key={b} value={b}>
              {label}
            </option>
          ))}
        </select>
        <select value={shape} onChange={(e) => setShape(e.target.value as Shape)} title="휴대폰으로 찍은 세로 영상만 또는 가로 영상만 (해상도를 아직 모르는 것은 빠집니다)">
          {SHAPES.map(([s, label]) => (
            <option key={s} value={s}>
              {label}
            </option>
          ))}
        </select>
        <button className={`chip-toggle${noSub ? ' on' : ''}`} onClick={() => setNoSub(!noSub)} title="같은 이름 자막 파일(.srt 등)이 없는 영상만 (DVD는 빼고)">
          자막 없음 {noSubCount.toLocaleString()}
        </button>
        <select value={minRate} onChange={(e) => setMinRate(Number(e.target.value))} title="내 평점: 파일 이름 앞이나 끝의 ㅁ 개수">
          <option value={0}>평점 전체</option>
          <option value={-1}>평점 있음 ({ratedCount.toLocaleString()})</option>
          <option value={4}>■■■■ 4점</option>
          <option value={3}>■■■ 3점 이상</option>
          <option value={2}>■■ 2점 이상</option>
        </select>
        {FEATURES.subtitles && noSub && (
          <button
            className="btn small"
            disabled={!shown.length || subtitleBusy}
            title="이 목록 순서대로 AutoSubtitle 창의 대기열로 보냅니다 (연결된 드라이브의 파일만, 한 번에 100개까지)"
            onClick={async () => {
              const ids = shown.filter((f) => isOnline(f) && needsSubtitle(f)).map((f) => f.id)
              if (
                ids.length &&
                !(await confirm(
                  subtitleConfirmText(ids.length),
                  listing?.files.filter((f) => ids.includes(f.id)),
                ))
              )
                return
              void makeSubtitles(ids)
            }}
          >
            <Icon name="note" size={14} /> 자막 만들기
          </button>
        )}
        <div className="spacer" />
        <button
          className="btn small"
          disabled={!playable.length}
          title={`지금 목록을 이 순서대로 재생목록으로 만들어 PotPlayer로 엽니다 (연결된 드라이브의 파일만${playable.length > PLAYLIST_MAX ? `, 앞의 ${PLAYLIST_MAX.toLocaleString()}개` : ''})`}
          onClick={() =>
            void playAll(
              playable.slice(0, PLAYLIST_MAX).map((f) => f.id),
              viewLabel,
            )
          }
        >
          <Icon name="play" size={14} /> 이어서 재생 {playable.length.toLocaleString()}
        </button>
        <span className="muted small">
          {shown.length.toLocaleString()}개 · {formatBytes(totalBytes)}
          {thumbs && thumbs.total > thumbs.done && !thumbs.paused && thumbs.ffmpeg && ` · 썸네일 ${thumbs.done.toLocaleString()}/${thumbs.total.toLocaleString()}`}
        </span>
      </div>

      {(chipList.length > 0 || chips.length > 0) && (
        <div className="word-chips" role="group" aria-label="이름 낱말·채널로 좁히기">
          <span className="muted small" title="지금 목록의 파일 이름·정보 파일에서 자주 나오는 채널·태그·낱말입니다. 누르면 그것이 든 영상만 봅니다 (여럿 고르면 모두 든 것)">
            좁히기
          </span>
          {chips
            .filter((c) => !chipList.some((x) => `${x.kind}:${x.key}` === c))
            .map((c) => (
              <button key={c} className="chip-toggle on" onClick={() => toggleChip(c)}>
                {c.slice(c.indexOf(':') + 1)} ✕
              </button>
            ))}
          {chipList.map((c) => {
            const k = `${c.kind}:${c.key}`
            return (
              <button
                key={k}
                className={`chip-toggle${c.kind === 'channel' ? ' channel' : ''}${chips.includes(k) ? ' on' : ''}`}
                onClick={() => toggleChip(k)}
                title={c.kind === 'channel' ? '채널·올린 사람' : undefined}
              >
                {c.label}
                <em>{c.count.toLocaleString()}</em>
              </button>
            )
          })}
          {chips.length > 0 && (
            <>
              <button className="btn small" onClick={() => setChips([])}>
                <Icon name="close" size={12} /> 칩 풀기
              </button>
              <button
                className="btn small"
                disabled={!movable.length}
                title="지금 보이는 영상(연결된 드라이브, DVD 빼고)을 옮기기 창으로 넘깁니다. 옮길 곳과 파일은 창에서 확인합니다"
                onClick={() => openMove(movable, viewLabel)}
              >
                <Icon name="move" size={14} /> {movable.length.toLocaleString()}개 옮기기…
              </button>
            </>
          )}
        </div>
      )}

      {view === 'folders' && current && (
        <div className="tiles-back">
          <button className="btn small" onClick={() => setGroup('')}>
            <Icon name="back" size={14} /> 폴더 카드로
          </button>
          <strong>{groupLabel}</strong>
        </div>
      )}

      {showFolders ? (
        cards.length === 0 ? (
          <div className="empty small-empty">{all.length ? '조건에 맞는 영상이 없습니다.' : '품번 없는 영상이 없습니다.'}</div>
        ) : (
          <div className="folder-cards">
            {cards.map((c) => (
              <FolderCardView key={c.key} card={c} label={c.key === OUTSIDE ? OUTSIDE_LABEL : placeOf(c.first, roots)} thumbSrc={thumbSrc} onOpen={() => setGroup(c.key)} />
            ))}
          </div>
        )
      ) : shown.length === 0 ? (
        <div className="empty small-empty">{all.length ? '조건에 맞는 영상이 없습니다.' : '품번 없는 영상이 없습니다.'}</div>
      ) : (
        <div className="tiles">
          {pageItems.map((f) => {
            const place = placeOf(f, roots)
            // 폴더순일 때 폴더마다 제목 (데이터 밖 품번은 한 묶음)
            const head = sort !== 'folder' || current ? '' : groupOf(f) === OUTSIDE ? OUTSIDE_LABEL : place
            const header = head && head !== lastPlace
            lastPlace = head || lastPlace
            return [
              header ? (
                <h4 key={`h:${f.id}`} className="tiles-head">
                  {head}
                </h4>
              ) : null,
              <VideoTile key={f.id} f={f} editing={editing === f.id} onEdit={setEditing} />,
            ]
          })}
        </div>
      )}
      {!showFolders && <Pagination page={currentPage} pages={pages} onPage={setPage} />}
    </div>
  )
}

function FolderCardView({ card, label, thumbSrc, onOpen }: { card: FolderCard; label: string; thumbSrc: (f: VideoFile) => string | null; onOpen(): void }) {
  const srcs = card.preview.map(thumbSrc).filter((s): s is string => !!s)
  return (
    <button className="folder-card" onClick={onOpen} title={`${label}\n눌러서 이 폴더의 영상 보기`}>
      {/* 썸네일이 4장이면 2×2, 모자라면 한 장을 크게 (빈 칸을 남기지 않는다) */}
      <div className={`folder-card-thumbs${srcs.length < 4 ? ' single' : ''}`}>
        {srcs.length ? (srcs.length < 4 ? [srcs[0]] : srcs).map((s, i) => <img key={i} src={s} alt="" loading="lazy" draggable={false} />) : <Icon name="folder" size={26} />}
      </div>
      <div className="folder-card-name">{label.split(' › ').pop() || label}</div>
      <div className="folder-card-meta muted small">
        {card.count.toLocaleString()}개{card.unplayed ? ` · 안 본 것 ${card.unplayed.toLocaleString()}` : ' · 다 봄'} · {formatBytes(card.bytes)}
      </div>
    </button>
  )
}
