// 내 영상: PC·외장하드의 영상 파일. 품번이 있는 것은 표지 카드로, 없는 것은 장면 썸네일로 보여 주고 눌러서 재생한다.
import { FEATURES } from '@shared/edition'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { isNonDmmCode } from '@shared/videoNames'
import { useFileConfirm } from '../confirm'
import { ActorLibrary } from '../components/ActorLibrary'
import { CoverGrid } from '../components/CoverCard'
import { DupList } from '../components/DupList'
import { FolderBrowser } from '../components/FolderBrowser'
import { Icon } from '../components/Icon'
import { LengthCheck } from '../components/LengthCheck'
import { PageStep, Pagination } from '../components/Pagination'
import { SortBar } from '../components/SortBar'
import { ReviewList } from '../components/ReviewList'
import { RecentPlays } from '../components/RecentPlays'
import { SubtitleHistory } from '../components/SubtitleHistory'
import { VideoFolders } from '../components/VideoFolders'
import { VideoStats } from '../components/VideoStats'
import { VideoTiles } from '../components/VideoTiles'
import { WorksPickBar } from '../components/WorksPickBar'
import { UndoHistory } from '../components/UndoHistory'
import { PickOne } from '../components/PickOne'
import { useRouter, type VideosRecord, type VideosTab } from '../router'
import { useApp, useKoTitles } from '../store'
import { codePaging } from '../viewerPaging'
import { EMPTY_VIDEO_FILES } from '../videoListing'
import { useRemembered } from '../remembered'
import { formatBytes } from '../util'
import { emptySummary, isCardWork, needsSubtitle, playAllInfo, playlistIds, subtitleConfirmText, useOwnedSummaries, useVideos, type Owned } from '../videos'
import { useSortPref } from '../useSortPref'
import { useTabPage, useTabScope, useTabValue } from '../tabState'
import { pickedInView, togglePicked } from '../worksPick'
import {
  cleanShowsKey,
  parseShows,
  RATE_LABEL,
  showsKey,
  toggleShow,
  WORKS_DEFAULT_DIR,
  WORKS_SORT_LABEL,
  WORKS_SORTS,
  worksCounts,
  worksView,
  type RateFilter,
  type WorksShow as Show,
} from '../worksView'

const SHOW_LABEL: Record<Show, string> = {
  all: '전체',
  new: '새로 들어온 것',
  unplayed: '재생 안 한 것만',
  nosub: '자막 없음',
  lowres: '화질 낮음',
  online: '연결됨',
  offline: '드라이브 빠짐',
  dup: '같은 작품 여러 파일',
}

function WorksTab({ active, recent }: { active: boolean; recent?: boolean }) {
  const scope = useTabScope()
  const { settings } = useApp()
  const koTitles = useKoTitles()
  const { listing, owned, played, playAll, isOnline, dups, makeSubtitles, subtitleBusy } = useVideos()
  const confirm = useFileConfirm(listing)
  // 같은 작품 여러 파일 (중복 탭과 같은 묶음, 중복 아님으로 둔 것은 빼고)
  const dupCodes = useMemo(() => new Set(dups.map((g) => g.code)), [dups])
  const isDup = useCallback((o: Owned) => o.files.some((f) => f.code !== null && dupCodes.has(f.code)), [dupCodes])
  const [filter, setFilter] = useTabValue(scope, 'filter', '')
  // 보기·평점 거르기는 이 PC에 기억한다 (켤 때 그대로). 보기는 서로 다른 종류의 조건을 함께 건다 ('online+unplayed', 예전 판의 한 가지 보기도 그대로 읽는다)
  const [showKey, setShowKey, showOnce] = useRemembered<string>('videos.works.show', cleanShowsKey, 'all', recent ? 'new' : undefined)
  const show = useMemo(() => parseShows(showKey) ?? [], [showKey])
  const setShow = (s: Show) => setShowKey(showsKey(toggleShow(show, s)))
  // 새 영상 알림의 "보기"로 왔으면 새로 들어온 것을 보여 준다 (기억은 그대로)
  useEffect(() => {
    if (recent) showOnce('new')
  }, [recent, showOnce])
  // 자막 없음을 보는 동안만 평점순으로 (자막을 먼저 만들 것). 다른 보기로 가면 원래 고르던 순서로 돌아온다
  const { sort, dir, setSort, toggleDir } = useSortPref('videos.sort.works', WORKS_SORTS, 'added', WORKS_DEFAULT_DIR, show.includes('nosub') ? 'rating' : null)
  const [rate, setRate] = useRemembered<RateFilter>(
    'videos.works.rate',
    RATE_LABEL.map(([f]) => f),
    'any',
  )
  const [page, setPage] = useTabPage(scope, JSON.stringify([showKey, rate, filter, sort, dir]))

  // FC2·무수정은 표지가 없으니 "품번 없음" 탭의 썸네일로 본다
  const codes = useMemo(() => [...owned.entries()].filter(([c, o]) => isCardWork(c, o)).map(([c]) => c), [owned])
  const { map: summaries, loading } = useOwnedSummaries(codes, active)

  // 단추의 수는 그 단추를 눌렀을 때 보일 수 (다른 조건과 함께, 찾는 글자는 빼고)
  const counts = useMemo(() => worksCounts(codes, owned, played, isDup, { show, rate }), [codes, owned, played, isDup, show, rate])

  const sorted = useMemo(
    () => worksView(codes, owned, { show, rate, filter, sort, dir }, { summaries, koTitles, played, isDup }),
    [codes, owned, show, rate, filter, sort, dir, summaries, koTitles, played, isDup],
  )

  const perPage = settings.perPage
  const pages = Math.max(1, Math.ceil(sorted.length / perPage))
  const currentPage = Math.min(page, pages)
  const pageCodes = useMemo(() => sorted.slice((currentPage - 1) * perPage, currentPage * perPage), [sorted, currentPage, perPage])
  const items = useMemo(() => pageCodes.map((c) => summaries.get(c) ?? emptySummary(c)), [pageCodes, summaries])

  // 이어서 재생: 재생할 수 있는 작품 수를 보이고, 0편이면 끄고 까닭(빠진 드라이브)을 보인다
  const rootLabels = useMemo(() => new Map((listing?.roots ?? []).map((r) => [r.id, r.label])), [listing?.roots])
  const playInfo = useMemo(() => playAllInfo(sorted, owned, isOnline, (id) => rootLabels.get(id) ?? '?'), [sorted, owned, isOnline, rootLabels])

  const paging = useMemo(() => codePaging(sorted, perPage, currentPage, (codes) => window.api.byCodes(codes), setPage), [sorted, perPage, currentPage, setPage])

  // 여러 작품 고르기: Ctrl+클릭, "고르기"를 켜면 그냥 클릭. 한꺼번에 하는 일은 지금 목록에 보이는 고른 작품에만 (worksPick.ts)
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const [pickMode, setPickMode] = useState(false)
  const onPick = useCallback((code: string) => setPicked((p) => togglePicked(p, code)), [])
  const pick = useMemo(() => ({ mode: pickMode, picked, onPick }), [pickMode, picked, onPick])
  const pickedCodes = useMemo(() => pickedInView(picked, sorted), [picked, sorted])

  if (!codes.length)
    return (
      <div className="empty">
        <p>아직 연결된 작품이 없습니다.</p>
        <p className="muted small">"폴더" 탭에서 영상 폴더를 추가하면 파일 이름의 품번으로 작품과 잇습니다.</p>
      </div>
    )

  return (
    <>
      <div className="filterbar video-works-filters">
        <div className="searchbox small">
          <Icon name="search" size={16} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="품번·제목·배우·파일 이름" />
        </div>
        <div className="seg-group sub">
          {(Object.entries(SHOW_LABEL) as [Show, string][]).map(([s, label]) => (
            <button
              key={s}
              className={(s === 'all' ? !show.length : show.includes(s)) ? 'on' : ''}
              onClick={() => setShow(s)}
              title={
                s === 'all'
                  ? '조건을 모두 풉니다. 서로 다른 조건(재생·자막·화질·연결 …)은 함께 걸리고, 연결됨과 드라이브 빠짐은 하나만 고릅니다. 다시 누르면 그 조건만 풉니다'
                  : s === 'new'
                    ? '최근 7일 안에 새로 들어온 영상 (qBittorrent로 받았거나 새로 훑어 찾은 파일)'
                    : s === 'unplayed'
                      ? '한 번도 재생하지 않은 작품 (이 앱에서 연 것과 PotPlayer에서 바로 연 것으로 셉니다)'
                      : s === 'nosub'
                        ? '같은 이름 자막 파일(.srt 등)이 없는 작품 (DVD는 빼고)'
                        : s === 'lowres'
                          ? '가장 화질 좋은 파일도 720p 이하인 작품 (더 좋은 판으로 바꿀 후보). 영상 정보를 아직 읽지 못한 작품은 빠집니다'
                          : undefined
              }
            >
              {label} <em className="seg-count">{counts[s].toLocaleString()}</em>
            </button>
          ))}
        </div>
        <SortBar options={WORKS_SORT_LABEL} sort={sort} dir={dir} onSort={setSort} onDir={toggleDir} />
        <select value={rate} onChange={(e) => setRate(e.target.value as RateFilter)} title="내 평점: 파일 이름 앞이나 끝의 ㅁ 개수 (파일이 여럿이면 가장 높은 것)">
          {RATE_LABEL.map(([f, label]) => (
            <option key={f} value={f}>
              {label} ({(counts.rating.get(f) ?? 0).toLocaleString()})
            </option>
          ))}
        </select>
        <div className="spacer" />
        <button
          className="btn small"
          disabled={playInfo.disabled}
          title={playInfo.title}
          onClick={() => void playAll(playInfo.ids, `내 영상 ${show.length ? show.map((s) => SHOW_LABEL[s]).join(' · ') : SHOW_LABEL.all}`)}
        >
          <Icon name="play" size={14} /> {playInfo.label}
        </button>
        {FEATURES.subtitles && show.includes('nosub') && (
          <button
            className="btn small"
            disabled={!sorted.length || subtitleBusy}
            title="이 목록 순서대로 자막 없는 영상을 AutoSubtitle 창의 대기열로 보냅니다 (연결된 드라이브의 파일만, 같은 작품이 여럿이면 화질이 가장 좋은 것, 한 번에 100개까지)"
            onClick={async () => {
              const ids = playlistIds(sorted, owned, isOnline, needsSubtitle)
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
        <button
          className={`btn small${pickMode ? ' on' : ''}`}
          title="켜면 카드를 눌러 여러 작품을 고릅니다 (꺼져 있어도 Ctrl+클릭으로 고릅니다). 고른 작품을 한꺼번에 옮기기·자막 만들기·평점·휴지통으로"
          onClick={() => setPickMode((v) => !v)}
        >
          <Icon name="check" size={14} /> 고르기
        </button>
        <span className="muted small">
          {sorted.length.toLocaleString()}편 · 파일 {counts.files.toLocaleString()}개 · {formatBytes(counts.bytes)}
          {loading && <span className="spinner" />}
        </span>
        <PageStep page={currentPage} pages={pages} onPage={setPage} />
      </div>
      {(pickMode || pickedCodes.length > 0) && (
        <WorksPickBar codes={pickedCodes} pageCount={pageCodes.length} onPickPage={() => setPicked((p) => new Set([...p, ...pageCodes]))} onClear={() => setPicked(new Set())} />
      )}
      {sorted.length === 0 ? <div className="empty small-empty">찾는 작품이 없습니다.</div> : <CoverGrid items={items} active={active} pick={pick} paging={paging} />}
      <Pagination page={currentPage} pages={pages} onPage={setPage} />
    </>
  )
}

export function VideosPage({ tab, folder, recent, record, active }: { tab: VideosTab; folder?: string; recent?: boolean; record?: VideosRecord; active: boolean }) {
  const { replace } = useRouter()
  const { listing, status, owned, reviewCount, dups: dupGroups, nocodeDups } = useVideos()
  const files = listing?.files ?? EMPTY_VIDEO_FILES
  const works = useMemo(() => [...owned.entries()].filter(([c, o]) => isCardWork(c, o)).length, [owned])
  const noCode = useMemo(() => files.filter((f) => (f.kind === 'none' && !f.review) || (f.kind === 'outside' && isNonDmmCode(f.code))).length, [files])
  const dups = dupGroups.length + nocodeDups.length
  const offline = (listing?.roots ?? []).filter((r) => !r.online)

  const TABS: { tab: VideosTab; label: string; count?: number }[] = [
    { tab: 'works', label: '작품', count: works },
    { tab: 'actors', label: '배우별' },
    { tab: 'browse', label: '폴더별' },
    { tab: 'nocode', label: '품번 없음', count: noCode },
    { tab: 'review', label: '검수', count: reviewCount },
    { tab: 'dups', label: '중복', count: dups },
    { tab: 'length', label: '길이 검사' },
    { tab: 'recent', label: '최근 재생' },
    ...(FEATURES.subtitles ? [{ tab: 'subtitles' as const, label: '자막 전달' }] : []),
    { tab: 'stats', label: '통계' },
    { tab: 'folders', label: '폴더 관리', count: listing?.roots.length },
    { tab: 'undo', label: '되돌리기 기록' },
    { tab: 'pick', label: '한 편 뽑기' },
  ]

  return (
    <div className="page videos-page">
      <header className="toolbar">
        <h2>내 영상</h2>
        <div className="seg-group sub">
          {TABS.map((t) => (
            <button key={t.tab} className={tab === t.tab ? 'on' : ''} onClick={() => replace({ name: 'videos', tab: t.tab, folder })}>
              {t.label} {t.count !== undefined && <em className={`seg-count${t.tab === 'review' && t.count ? ' attn' : ''}`}>{t.count.toLocaleString()}</em>}
            </button>
          ))}
        </div>
        <div className="spacer" />
        {offline.length > 0 && (
          <span className="offline-note" title="연결하면 알아서 다시 훑습니다">
            <Icon name="database" size={14} /> {offline.map((r) => r.label).join(', ')} 연결 안 됨
          </span>
        )}
        <span className="muted small">
          {status?.message}
          {status?.scanning && <span className="spinner" />}
        </span>
        <button className="btn small" disabled={status?.scanning || !listing?.roots.length} onClick={() => window.api.videos.rescan()} title="등록한 폴더를 모두 다시 훑습니다">
          <Icon name="refresh" size={15} /> 다시 훑기
        </button>
      </header>
      {tab === 'works' && <WorksTab active={active} recent={recent} />}
      {tab === 'actors' && <ActorLibrary active={active} />}
      {tab === 'browse' && <FolderBrowser folder={folder} active={active} />}
      {tab === 'nocode' && <VideoTiles active={active} />}
      {tab === 'review' && <ReviewList active={active} record={record === 'rating' || record === 'rename' ? record : undefined} />}
      {tab === 'dups' && <DupList active={active} recordsOnly={record === 'dedupe'} />}
      {tab === 'length' && <LengthCheck active={active} />}
      {tab === 'recent' && <RecentPlays active={active} />}
      {FEATURES.subtitles && tab === 'subtitles' && <SubtitleHistory active={active} />}
      {tab === 'stats' && <VideoStats active={active} />}
      {tab === 'folders' && <VideoFolders />}
      {tab === 'undo' && <UndoHistory />}
      {tab === 'pick' && <PickOne active={active} />}
    </div>
  )
}
