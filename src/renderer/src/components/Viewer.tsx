import { useCallback, useEffect, useRef, useState } from 'react'
import { coverSrc, imageSrc, KIND_LABELS } from '@shared/constants'
import { genreKo } from '@shared/genreKo'
import { seriesKey } from '@shared/titleKo'
import type { CoverFailure, CoverInfo, Named, TermKind, WorkSummary } from '@shared/types'
import { useRouter } from '../router'
import { NAV_SHORTCUTS, shortcutAction } from '../shortcuts'
import { useApp, type ViewerPaging, type ViewerState, useViewer, useViewerActions, useKoTitles, useTranslate } from '../store'
import { errMsg, formatDate, koTitleOf, personKo, personLabel, titleOf } from '../util'
import { playbackInfo, workPlayback, useVideos } from '../videos'
import { actualSizeZoom, clampZoom, NO_ZOOM, zoomAround, type Zoom } from '../viewerLogic'
import { Icon } from './Icon'
import { KoTitle } from './KoTitle'
import { moveDialogOpen } from './MoveDialog'
import { MyFiles } from './MyFiles'
import { NameEditor } from './NameEditor'
import { RankScorePanel } from './RankScorePanel'
import { SimilarList } from './SimilarList'
import { SimilarPanel } from './SimilarPanel'
import { CodeLinkButtons } from './CodeLinks'
import { CompareToggle } from './CompareView'
import { ListAddButton } from './WorkLists'
import { TasteScorePanel } from './TasteScorePanel'
import { useViewerNote } from './viewer/useViewerNote'
import { useViewerPages } from './viewer/useViewerPages'
import { useViewerDetail } from './viewer/useViewerDetail'
import { useViewerInput } from './viewer/useViewerInput'
import type { Stage } from './viewer/types'

/** 정보 패널 너비 (viewer.css의 .viewer-panel). 비슷한 작품 패널이 표지 자리를 계산할 때 쓴다 */
const INFO_PANEL_W = 380

const SOURCE_LABEL: Record<CoverInfo['source'], string> = {
  catalog: '작품 데이터의 표지',
  manual: '직접 지정한 주소',
  cache: '지난번에 찾은 주소',
  probe: '품번 규칙으로 찾은 표지',
}

function readPanelPref(): boolean {
  try {
    return localStorage.getItem('viewer.panel') !== '0'
  } catch {
    return true
  }
}

export function Viewer() {
  const { locked } = useApp()
  const { viewer, viewerReopenable } = useViewer()
  const { viewerForward, forgetClosedViewer } = useViewerActions()
  const { current, section } = useRouter()
  // 화면을 옮기면(새로 이동·뒤로·앞으로·탭) 뒤로 가기로 닫은 뷰어는 더 다시 열지 않는다
  useEffect(() => forgetClosedViewer(), [current, section, forgetClosedViewer])
  // 뒤로 가기로 닫은 뷰어는 앞으로 가기(마우스 앞으로 버튼·Alt+→)로 다시 연다. 화면 이동(라우터)보다 먼저 받는다
  useEffect(() => {
    if (!viewerReopenable) return
    const reopen = (e: Event) => {
      e.preventDefault()
      e.stopPropagation()
      viewerForward()
    }
    const onKey = (e: KeyboardEvent) => {
      if (!locked && !moveDialogOpen() && shortcutAction(NAV_SHORTCUTS, e) === 'forward') reopen(e)
    }
    const onMouse = (e: MouseEvent) => {
      if (!locked && !moveDialogOpen() && e.button === 4) reopen(e)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('mouseup', onMouse, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mouseup', onMouse, true)
    }
  }, [viewerReopenable, viewerForward, locked])
  if (!viewer) return null
  return <ViewerInner items={viewer.items} index={viewer.index} back={viewer.back ?? null} paging={viewer.paging ?? null} />
}

function readSkimPref(): boolean {
  try {
    return localStorage.getItem('viewer.skim') === '1'
  } catch {
    return false
  }
}

/** back: 비슷한 작품을 눌러 넘어오기 전의 뷰어 (뒤로 가기로 돌아간다) */
function ViewerInner({ items, index, back, paging }: { items: WorkSummary[]; index: number; back: ViewerState | null; paging: ViewerPaging | null }) {
  const { settings, updateSettings, library, patchLibrary, toast, catalog, locked, names } = useApp()
  const { setViewerIndex, openViewer, mergeViewerPage, viewerBack, viewerForward, closeViewer } = useViewerActions()
  const koTitles = useKoTitles()
  const translate = useTranslate()
  const { searchFor } = useRouter()
  const { owned, isOnline, playWork, rate, ratingBusy } = useVideos()
  const item = items[index]
  const playback = playbackInfo(workPlayback(owned.get(item.code), isOnline))
  const { detail, detailError, detailLoading, retryDetail } = useViewerDetail(item.id, item.code)
  const [stage, setStage] = useState<Stage>({ kind: 'cover' })
  const [retry, setRetry] = useState(0)
  /** 불러온 결과를 주소와 함께 기억한다 (주소가 바뀌면 저절로 "불러오는 중"). */
  const [loaded, setLoaded] = useState<{ src: string; w: number; h: number } | { src: string; failed: true } | null>(null)
  const [info, setInfo] = useState<CoverInfo | null>(null)
  const [failure, setFailure] = useState<CoverFailure | null>(null)
  const [panel, setPanel] = useState(readPanelPref)
  /** 훑는 모드: 즐겨찾기(F)·확인(C)을 누르면 다음 작품으로 (이 PC에서 기억) */
  const [skim, setSkim] = useState(readSkimPref)
  /** 오른쪽의 비슷한 작품 패널 (열림은 설정에 남는다) */
  const [side, setSide] = useState(settings.similarPanel)
  const [zoom, setZoom] = useState<Zoom>(NO_ZOOM)
  const [overrideInput, setOverrideInput] = useState<string | null>(null)
  const [override, setOverride] = useState<string | null>(null)
  const [showAllGenres, setShowAllGenres] = useState(false)
  const [videoFailed, setVideoFailed] = useState<string | null>(null)
  /** 한글 이름을 고치는 중인 배우 */
  const [editing, setEditing] = useState<number | null>(null)
  const mainRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; zx: number; zy: number; moved: boolean } | null>(null)
  const entry = library.get(item.code)
  const title = titleOf(detail ?? item, settings, koTitles)
  const koTitle = koTitleOf(detail ?? item, koTitles)
  const wantKo = settings.titleLang === 'ko' && settings.translateEnabled
  const { note, setNote, noteDirty, noteSaving, noteFailed, saveNote, leave } = useViewerNote(item.code, entry?.note, title, patchLibrary, items, locked)

  // 작품이 바뀌면 처음 상태로
  useEffect(() => {
    let alive = true
    setStage({ kind: 'cover' })
    setRetry(0)
    setZoom(NO_ZOOM)
    setInfo(null)
    setFailure(null)
    setOverrideInput(null)
    setShowAllGenres(false)
    setEditing(null)
    window.api.covers.override(item.code).then((o) => alive && setOverride(o))
    window.api.history.add(item.code, titleOf(item, settings)).catch(() => {})
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, item.code])

  // 제목 번역: 지금 작품을 가장 먼저, 다음 두 작품도 미리 (← → 로 넘길 때 바로 보이게)
  useEffect(() => {
    if (!wantKo) return
    const codes = items
      .slice(index, index + 3)
      .filter((i) => i.id !== null && i.titleJa && !i.titleKo && !koTitles.has(i.code))
      .map((i) => i.code)
    if (codes.length) window.api.titles.request(codes, 'viewer').catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.code, wantKo, items.length])

  const { retryPage, pageError } = useViewerPages(index, items.length, paging, mergeViewerPage)

  // 시리즈 이름도 뷰어에 보일 때 번역한다 (한 번 번역하면 남는다)
  const seriesId = detail?.series?.id ?? null
  useEffect(() => {
    if (!wantKo || seriesId === null || detail?.series?.ko || koTitles.has(seriesKey(seriesId))) return
    window.api.titles.request([seriesKey(seriesId)], 'viewer').catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesId, wantKo])

  const go = useCallback(
    (delta: number) => {
      const next = index + delta
      if (next < 0 || next >= items.length) {
        if (paging && ((next < 0 && paging.first > 1) || (next >= items.length && paging.last < paging.pages))) retryPage((n) => n + 1)
        return
      }
      leave(() => setViewerIndex(next))
    },
    [index, items.length, paging, retryPage, leave, setViewerIndex],
  )

  const close = useCallback(() => {
    leave(closeViewer)
  }, [leave, closeViewer])

  const toggleSkim = () => {
    const next = !skim
    setSkim(next)
    try {
      localStorage.setItem('viewer.skim', next ? '1' : '0')
    } catch {
      // 저장 못 해도 지금 화면에는 반영
    }
    toast(next ? '훑는 모드: 즐겨찾기(F)·확인(C)을 누르면 다음 작품으로 넘어갑니다' : '훑는 모드를 껐습니다')
  }

  /** 훑는 모드에서 즐겨찾기·확인 뒤 다음 작품으로 (쪽 끝이고 불러올 쪽도 없으면 알린다) */
  const skimNext = () => {
    if (index < items.length - 1) go(1)
    else if (paging && paging.last < paging.pages) toast('다음 쪽을 불러오는 중입니다. 잠시 뒤 다시 넘겨 주세요')
    else toast('마지막 작품입니다')
  }

  /** 뒤로: 비슷한 작품에서 넘어왔으면 그 전 작품으로, 아니면 닫는다 */
  const goBack = useCallback(() => {
    leave(viewerBack)
  }, [leave, viewerBack])

  /** 앞으로: 뒤로 가기로 떠난 비슷한 작품으로 (없으면 그대로) */
  const goForward = () => {
    leave(viewerForward)
  }

  const openSimilar = (list: WorkSummary[], i: number, paging?: ViewerPaging) => {
    leave(() => openViewer(list, i, true, paging))
  }

  /** 오른쪽 비슷한 작품 패널 열기·닫기 (열면 정보 패널 아래 목록은 숨긴다) */
  const toggleSide = () => {
    setSide(!side)
    void updateSettings({ similarPanel: !side })
  }

  // 아래 도구 줄이 좁아서 두 줄이 되면 표지가 그 아래로 들어가지 않게 표지 자리를 줄인다
  useEffect(() => {
    const bar = bottomRef.current
    const main = mainRef.current
    if (!bar || !main) return
    const ro = new ResizeObserver(() => main.style.setProperty('--viewer-bottom-h', `${bar.offsetHeight}px`))
    ro.observe(bar)
    return () => ro.disconnect()
  }, [])

  const searchTerm = (kind: TermKind, n: Named, label?: string) => {
    leave(() => {
      closeViewer()
      searchFor({ terms: [{ kind, id: n.id, name: label ?? n.name }] })
    })
  }

  const gallery = detail?.gallery ?? []
  const src = stage.kind === 'sample' && gallery[stage.i] ? imageSrc(gallery[stage.i].full) : coverSrc(item, retry, catalog?.importedAt ?? 0)

  const current = loaded?.src === src ? loaded : null
  const imgState: 'loading' | 'ok' | 'fail' = !current ? 'loading' : 'failed' in current ? 'fail' : 'ok'
  const natural = current && !('failed' in current) ? { w: current.w, h: current.h } : null

  useEffect(() => setZoom(NO_ZOOM), [src])

  // ---------- 확대 (계산은 viewerLogic.ts) ----------
  /** 표지 자리 안으로 제한 (자리가 없거나 1배 이하면 맞춤) */
  const clampToStage = (z: Zoom): Zoom => {
    const el = stageRef.current
    if (!el || z.s <= 1) return NO_ZOOM
    return clampZoom(z, el.clientWidth, el.clientHeight)
  }
  const zoomAt = (factor: number, px?: number, py?: number) => {
    const el = stageRef.current
    if (!el) return
    const cx = px ?? el.clientWidth / 2
    const cy = py ?? el.clientHeight / 2
    setZoom((z) => clampToStage(zoomAround(z, factor, cx, cy)))
  }
  /** 화면 1픽셀 = 그림 1픽셀 */
  const actualSize = () => {
    const el = stageRef.current
    if (!el || !natural) return
    setZoom(clampToStage(actualSizeZoom(el.clientWidth, el.clientHeight, natural.w, natural.h)))
  }

  const save = async () => {
    try {
      const file = await window.api.covers.save({ id: item.id, code: item.code })
      if (file) toast('표지를 저장했습니다')
    } catch (e) {
      toast(`저장하지 못했습니다: ${errMsg(e)}`)
    }
  }

  const copy = async (text: string, what: string) => {
    await window.api.app.copy(text)
    toast(`${what}를 복사했습니다`)
  }

  const applyOverride = async (url: string | null) => {
    try {
      await window.api.covers.setOverride(item.code, url)
      setOverride(url)
      setOverrideInput(null)
      setRetry((n) => n + 1)
      toast(url ? '이 주소를 표지로 씁니다' : '자동으로 찾기로 되돌렸습니다')
    } catch (e) {
      toast(errMsg(e))
    }
  }

  useViewerInput({
    locked,
    stage,
    setStage,
    goBack,
    goForward,
    owned,
    item,
    ratingBusy,
    rate,
    go,
    gallery,
    toggleSkim,
    close,
    zoomAt,
    setZoom,
    actualSize,
    setPanel,
    toggleSide,
    patchLibrary,
    entry,
    title,
    skim,
    skimNext,
    save,
    playWork,
  })

  const visibleGenres = (detail?.genres ?? []).filter((g) => showAllGenres || !g.hidden)
  const hiddenCount = (detail?.genres ?? []).filter((g) => g.hidden).length

  return (
    <div className={`viewer${panel ? ' with-panel' : ''}`}>
      <div ref={mainRef} className="viewer-main">
        <div
          ref={stageRef}
          className={`viewer-stage${zoom.s > 1 ? ' zoomed' : ''}`}
          onWheel={(e) => {
            if (stage.kind === 'video') return
            const r = e.currentTarget.getBoundingClientRect()
            zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left, e.clientY - r.top)
          }}
          onPointerDown={(e) => {
            if (zoom.s <= 1 || e.button !== 0) return
            ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
            drag.current = { x: e.clientX, y: e.clientY, zx: zoom.x, zy: zoom.y, moved: false }
          }}
          onPointerMove={(e) => {
            const d = drag.current
            if (!d) return
            if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) d.moved = true
            setZoom((z) => clampToStage({ ...z, x: d.zx + e.clientX - d.x, y: d.zy + e.clientY - d.y }))
          }}
          onPointerUp={() => (drag.current = null)}
          onDoubleClick={(e) => {
            if (stage.kind === 'video') return
            const r = e.currentTarget.getBoundingClientRect()
            if (zoom.s > 1) setZoom(NO_ZOOM)
            else zoomAt(2.5, e.clientX - r.left, e.clientY - r.top)
          }}
        >
          {stage.kind === 'video' && detail?.trailer ? (
            videoFailed === detail.trailer ? (
              <div className="viewer-message">
                <Icon name="film" size={34} />
                <p>샘플 영상을 재생하지 못했습니다.</p>
                <p className="muted small">
                  DMM 영상 서버는 일본 밖에서 접속하면 거부합니다(한국에서 확인한 응답: 403).
                  <br />
                  설정의 프록시에 일본 서버를 넣거나 VPN을 켜면 재생될 수 있습니다. 표지·샘플 이미지는 영향이 없습니다.
                </p>
              </div>
            ) : (
              <video className="viewer-video" src={detail.trailer} controls autoPlay onError={() => setVideoFailed(detail.trailer)} />
            )
          ) : (
            <img
              key={src}
              src={src}
              alt=""
              draggable={false}
              className="viewer-img"
              style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})`, visibility: imgState === 'fail' ? 'hidden' : undefined }}
              onLoad={(e) => {
                setLoaded({ src, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                if (stage.kind === 'cover') window.api.covers.info({ id: item.id, code: item.code }).then(setInfo, () => setInfo(null))
              }}
              onError={() => {
                setLoaded({ src, failed: true })
                if (stage.kind === 'cover') window.api.covers.failure(item.code).then(setFailure, () => {})
              }}
            />
          )}
          {imgState === 'loading' && stage.kind !== 'video' && (
            <div className="viewer-message">
              <span className="spinner" /> 표지를 찾는 중…
            </div>
          )}
          {imgState === 'fail' && stage.kind !== 'video' && (
            <div className="viewer-message">
              <Icon name="image" size={34} />
              <p>{stage.kind === 'sample' ? '샘플 이미지를 불러오지 못했습니다' : '표지를 찾지 못했습니다'}</p>
              {failure && stage.kind === 'cover' && (
                <p className="muted small">
                  {failure.reason} · 주소 {failure.attemptCount.toLocaleString()}개 확인
                </p>
              )}
              {stage.kind === 'cover' && (
                <div className="row-btns">
                  <button className="btn" onClick={() => setRetry((n) => n + 1)}>
                    <Icon name="refresh" size={16} /> 더 넓게 다시 찾기
                  </button>
                  <button className="btn" onClick={() => setOverrideInput(override ?? '')}>
                    <Icon name="image" size={16} /> 이미지 주소 지정
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {pageError && (
          <div className="viewer-page-error" role="status">
            <span>{pageError}</span>
            <button className="btn small" onClick={() => retryPage((n) => n + 1)}>
              쪽 읽기 다시 시도
            </button>
          </div>
        )}
        <div className="viewer-top">
          <strong className="viewer-code">{item.code}</strong>
          <span className="viewer-title" title={title ?? ''}>
            {title ?? (item.id === null ? '작품 데이터에 없는 품번' : '')}
          </span>
          {stage.kind !== 'cover' && (
            <button className="btn small" onClick={() => setStage({ kind: 'cover' })}>
              <Icon name="back" size={15} /> 표지로
            </button>
          )}
          <button className={`btn small similar-toggle${side ? ' on' : ''}`} title="비슷한 작품을 오른쪽 패널에서 크게 보기 (R)" onClick={toggleSide}>
            <Icon name="grid" size={15} /> 비슷한 작품
          </button>
          <button className={`icon-btn${panel ? ' on' : ''}`} title="작품 정보 (I)" onClick={() => setPanel((p) => !p)}>
            <Icon name="info" />
          </button>
          <button className="icon-btn" title="닫기 (Esc)" onClick={close}>
            <Icon name="close" />
          </button>
        </div>

        {(index > 0 || (paging && paging.first > 1)) && (
          <button className="viewer-nav prev" title="이전 (←)" onClick={() => go(-1)}>
            <Icon name="back" size={30} />
          </button>
        )}
        {(index < items.length - 1 || (paging && paging.last < paging.pages)) && (
          <button className="viewer-nav next" title="다음 (→)" onClick={() => go(1)}>
            <Icon name="forward" size={30} />
          </button>
        )}

        <div ref={bottomRef} className="viewer-bottom">
          <span className="viewer-count">
            {index + 1} / {items.length}
            {paging && paging.last < paging.pages ? '+' : ''}
          </span>
          <button className={`btn small${skim ? ' on' : ''}`} title="훑는 모드 (V): 켜면 즐겨찾기(F)·확인(C)을 누를 때마다 다음 작품으로 넘어갑니다" onClick={toggleSkim}>
            훑기
          </button>
          {natural && stage.kind !== 'video' && (
            <span className="muted small">
              {natural.w}×{natural.h}
              {stage.kind === 'cover' && info ? ` · ${SOURCE_LABEL[info.source]}` : ''}
            </span>
          )}
          <div className="spacer" />
          {stage.kind !== 'video' && (
            <div className="viewer-tools">
              <button className="icon-btn" title="축소 (-)" onClick={() => zoomAt(0.8)}>
                <Icon name="zoomOut" size={18} />
              </button>
              <span className="zoom-pct">{Math.round(zoom.s * 100)}%</span>
              <button className="icon-btn" title="확대 (+, 휠)" onClick={() => zoomAt(1.25)}>
                <Icon name="zoomIn" size={18} />
              </button>
              <button className="btn small" title="화면에 맞춤 (0)" onClick={() => setZoom(NO_ZOOM)}>
                맞춤
              </button>
              <button className="btn small" title="원본 크기 (1)" onClick={actualSize} disabled={!natural}>
                1:1
              </button>
            </div>
          )}
          {owned.get(item.code)?.online && (
            <button className="btn small own-play" title={`${playback.title}\nPotPlayer로 열기 (P)`} onClick={() => void playWork(item.code)}>
              <Icon name="play" size={15} fill /> <span className="own-play-label">{playback.text}</span>
            </button>
          )}
          <button className={`btn small${entry?.favorite ? ' on' : ''}`} title="즐겨찾기 (F)" onClick={() => patchLibrary(item.code, { favorite: !entry?.favorite, title })}>
            <Icon name="star" size={15} fill={!!entry?.favorite} /> 즐겨찾기
          </button>
          <button className={`btn small${entry?.checked ? ' on-ok' : ''}`} title="확인 완료 (C)" onClick={() => patchLibrary(item.code, { checked: !entry?.checked, title })}>
            <Icon name="check" size={15} /> 확인
          </button>
          <CompareToggle code={item.code} label />
          <ListAddButton code={item.code} label />
          <CodeLinkButtons code={item.code} />
          <button className="btn small primary" title="원본 표지 저장 (S)" onClick={save} disabled={imgState !== 'ok' && stage.kind === 'cover'}>
            <Icon name="download" size={15} /> 원본 저장
          </button>
        </div>
      </div>

      {panel && (
        <aside className="viewer-panel">
          <div className="vp-head">
            <div className="vp-code">
              <strong>{item.code}</strong>
              <button className="icon-btn tiny" title="품번 복사" onClick={() => copy(item.code, '품번')}>
                <Icon name="copy" size={14} />
              </button>
            </div>
            <div className="muted small">
              {[(detail?.date ?? item.date) ? formatDate(detail?.date ?? item.date) : null, detail?.runtime ? `${detail.runtime}분` : null].filter(Boolean).join(' · ')}
            </div>
            {back && (
              <button className="link vp-back" title="뒤로 (Backspace · 마우스 뒤로 버튼). 앞으로는 Alt+→ · 마우스 앞으로 버튼" onClick={goBack}>
                ← {back.items[back.index]?.code}(으)로 돌아가기
              </button>
            )}
          </div>

          {item.id === null && (
            <p className="vp-note">작품 데이터에 없는 품번입니다. ShowCover 규칙으로 표지만 찾았습니다. 최근 작품이면 다음 주 데이터 업데이트 뒤에 정보가 나옵니다.</p>
          )}
          {detailLoading && (
            <p className="vp-note" role="status">
              상세 정보를 읽는 중…
            </p>
          )}
          {detailError && (
            <div className="vp-note" role="status">
              <p>상세 정보를 읽지 못했습니다: {detailError}</p>
              <button className="btn small" onClick={() => retryDetail((n) => n + 1)}>
                상세 정보 다시 시도
              </button>
            </div>
          )}

          {item.id !== null && (detail?.titleJa ?? item.titleJa) && (koTitle || settings.titleLang === 'ko') ? (
            <KoTitle
              code={item.code}
              koTitle={koTitle}
              pending={
                wantKo &&
                !koTitles.has(item.code) && (
                  <p className="muted small vp-translating">
                    {translate && (translate.server === 'error' || !translate.model)
                      ? `제목을 번역하지 못했습니다: ${translate.message}`
                      : translate?.held
                        ? translate.message
                        : '제목 번역 중…'}
                  </p>
                )
              }
            />
          ) : (
            koTitle && <p className="vp-title-ko">{koTitle}</p>
          )}
          {(detail?.titleJa ?? item.titleJa) && <p className="vp-title">{detail?.titleJa ?? item.titleJa}</p>}
          {(detail?.titleEn ?? item.titleEn) && (
            <p className="vp-title-en">
              {detail?.titleEn ?? item.titleEn}
              {detail?.titleEnMachine && <span className="muted small"> (기계 번역)</span>}
            </p>
          )}

          <MyFiles code={item.code} />

          {detail && detail.people.length > 0 && (
            <section>
              <h4>배우</h4>
              <div className="people">
                {detail.people.map((p) => {
                  const ko = personKo('actress', p, settings, names)
                  return (
                    <div key={p.id} className="person-wrap">
                      <button
                        className="person"
                        title={[p.name, p.kana, p.romaji].filter(Boolean).join(' · ')}
                        onClick={() => searchTerm('actress', p, personLabel('actress', p, settings, names))}
                      >
                        {p.image ? (
                          <img src={imageSrc(p.image)} alt="" loading="lazy" />
                        ) : (
                          <span className="person-noimg">
                            <Icon name="user" size={18} />
                          </span>
                        )}
                        <span>
                          {ko ?? p.name}
                          {ko ? <small>{p.name}</small> : p.romaji && <small>{p.romaji}</small>}
                        </span>
                      </button>
                      {settings.nameKorean && (
                        <button className="icon-btn tiny person-edit" title="한글 이름 고치기" onClick={() => setEditing(editing === p.id ? null : p.id)}>
                          <Icon name="edit" size={13} />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
              {editing !== null &&
                (() => {
                  const p = detail.people.find((x) => x.id === editing)
                  return p ? <NameEditor kind="actress" id={p.id} auto={p.ko ?? null} original={p.name} onClose={() => setEditing(null)} /> : null
                })()}
            </section>
          )}

          {detail && (
            <table className="info-table">
              <tbody>
                {(
                  [
                    ['maker', detail.maker],
                    ['label', detail.label],
                    ['series', detail.series],
                  ] as [TermKind, Named | null][]
                ).map(([kind, n]) => {
                  if (!n) return null
                  // 시리즈는 번역한 이름을 크게, 일본어 이름을 작게
                  const ko = kind === 'series' && settings.titleLang === 'ko' ? (koTitles.get(seriesKey(n.id)) ?? n.ko ?? null) : null
                  return (
                    <tr key={kind}>
                      <th>{KIND_LABELS[kind]}</th>
                      <td>
                        <button className="link" onClick={() => searchTerm(kind, n)} title={[n.name, n.sub].filter(Boolean).join(' · ')}>
                          {ko ?? n.name}
                        </button>
                        {ko ? <span className="muted small"> {n.name}</span> : n.sub && <span className="muted small"> {n.sub}</span>}
                      </td>
                    </tr>
                  )
                })}
                {detail.editionList.length > 0 && (
                  <tr>
                    <th title="같은 작품의 다른 판 (한정판·특전판·렌탈판 등). 검색에서는 원래 품번 한 장으로 묶인다">다른 판</th>
                    <td className="wrap">
                      {detail.editionList.map((e) => (
                        <button key={e.code} className="link" title={titleOf(e, settings, koTitles) ?? e.code} onClick={() => openSimilar([e], 0)}>
                          {e.code}
                        </button>
                      ))}
                    </td>
                  </tr>
                )}
                {detail.directors.length > 0 && (
                  <tr>
                    <th>감독</th>
                    <td>
                      {detail.directors.map((d) => {
                        const ko = personKo('director', d, settings, names)
                        return (
                          <span key={d.id} className="name-pair">
                            <button
                              className="link"
                              title={[d.name, d.sub].filter(Boolean).join(' · ')}
                              onClick={() => searchTerm('director', d, personLabel('director', d, settings, names))}
                            >
                              {ko ?? d.name}
                            </button>
                            {ko && <span className="muted small"> {d.name}</span>}
                          </span>
                        )
                      })}
                    </td>
                  </tr>
                )}
                {detail.actors.length > 0 && (
                  <tr>
                    <th>남배우</th>
                    <td className="wrap">
                      {detail.actors.slice(0, 12).map((a) => (
                        <button
                          key={a.id}
                          className="link"
                          title={[a.name, a.sub].filter(Boolean).join(' · ')}
                          onClick={() => searchTerm('actor', a, personLabel('actor', a, settings, names))}
                        >
                          {personLabel('actor', a, settings, names, true)}
                        </button>
                      ))}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}

          {detail && detail.genres.length > 0 && (
            <section>
              <h4>장르</h4>
              <div className="chips">
                {visibleGenres.map((g) => {
                  const ko = settings.genreKorean ? genreKo(g.name) : null
                  return (
                    <button key={g.id} className={`tag${g.hidden ? ' tag-dim' : ''}`} title={ko ? g.name : (g.sub ?? '')} onClick={() => searchTerm('genre', g, ko ?? g.name)}>
                      {ko ?? g.name}
                    </button>
                  )
                })}
                {hiddenCount > 0 && (
                  <button className="tag tag-more" onClick={() => setShowAllGenres((v) => !v)}>
                    {showAllGenres ? '접기' : `판매 정보 ${hiddenCount}개`}
                  </button>
                )}
              </div>
            </section>
          )}

          {item.id !== null && <TasteScorePanel key={`taste-${item.id}`} workId={item.id} />}
          {item.id !== null && <RankScorePanel key={`rank-${item.id}`} workId={item.id} />}

          {(gallery.length > 0 || detail?.trailer) && (
            <section>
              <h4>
                샘플
                {detail?.trailer && (
                  <button className="btn small" onClick={() => setStage({ kind: 'video' })}>
                    <Icon name="play" size={14} /> 샘플 영상
                  </button>
                )}
              </h4>
              {gallery.length > 0 && (
                <div className="samples">
                  {gallery.map((g, i) => (
                    <button key={g.full} className={stage.kind === 'sample' && stage.i === i ? 'on' : ''} onClick={() => setStage({ kind: 'sample', i })} title={`샘플 ${i + 1}`}>
                      <img src={imageSrc(g.thumb)} alt="" loading="lazy" />
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          <section>
            <h4>개인 메모</h4>
            <textarea
              className="note"
              maxLength={4000}
              value={note}
              placeholder="이 작품에 대한 메모 (보관함에 저장)"
              onChange={(e) => {
                setNote(e.target.value)
              }}
              onBlur={() => void saveNote()}
            />
            {noteDirty && (
              <button className="btn small" disabled={noteSaving} onClick={() => void saveNote()}>
                {noteSaving ? '메모 저장 중…' : noteFailed ? '메모 다시 저장' : '메모 저장'}
              </button>
            )}
            {noteFailed && (
              <p className="muted small" role="alert">
                메모를 저장하지 못했습니다. 쓴 글은 이 화면에 남아 있습니다. 다시 저장한 뒤 이동해 주세요.
              </p>
            )}
          </section>

          <section>
            <h4>표지</h4>
            <div className="vp-actions">
              {info && (
                <>
                  <button className="btn small" onClick={() => copy(info.url, '표지 주소')}>
                    <Icon name="copy" size={14} /> 주소 복사
                  </button>
                  <button className="btn small" onClick={() => window.api.app.openExternal(info.url)}>
                    <Icon name="external" size={14} /> 브라우저로 열기
                  </button>
                </>
              )}
              <button className="btn small" onClick={() => setRetry((n) => n + 1)} title="표지 주소 후보를 더 넓게 다시 확인합니다">
                <Icon name="refresh" size={14} /> 다시 찾기
              </button>
              <button className="btn small" onClick={() => setOverrideInput(override ?? '')}>
                <Icon name="image" size={14} /> 주소 지정
              </button>
              {override && (
                <button className="btn small" onClick={() => applyOverride(null)}>
                  자동으로 되돌리기
                </button>
              )}
            </div>
            {overrideInput !== null && (
              <form
                className="override-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void applyOverride(overrideInput.trim())
                }}
              >
                <input autoFocus value={overrideInput} placeholder="https://… 이미지 주소" onChange={(e) => setOverrideInput(e.target.value)} />
                <button className="btn small primary" type="submit" disabled={!overrideInput.trim()}>
                  지정
                </button>
                <button className="btn small" type="button" onClick={() => setOverrideInput(null)}>
                  취소
                </button>
              </form>
            )}
          </section>

          <section>
            <h4>다른 곳에서 보기</h4>
            <div className="vp-actions">
              {item.cid && (
                <button className="btn small" onClick={() => window.api.app.openExternal(`https://r18.dev/videos/vod/movies/detail/-/id=${item.cid}/`)}>
                  <Icon name="external" size={14} /> r18.dev
                </button>
              )}
              <button className="btn small" onClick={() => window.api.app.openExternal(`https://www.google.com/search?q=${encodeURIComponent(item.code)}`)}>
                <Icon name="search" size={14} /> 구글 검색
              </button>
            </div>
          </section>

          {/* 오른쪽 패널이 열려 있으면 같은 목록을 두 번 보이지 않는다 */}
          {item.id !== null && !side && <SimilarList workId={item.id} detail={detail} onOpen={openSimilar} onExpand={toggleSide} />}

          <p className="muted small vp-keys">
            ← → 이전·다음 · 휠 확대 · 두 번 클릭 2.5배 · 0 맞춤 · 1 원본 크기 · F 즐겨찾기 · C 확인 · S 저장 · P 내 파일 재생 · I 정보 · R 비슷한 작품 패널 · Esc 닫기 ·
            Backspace·마우스 뒤로 버튼 뒤로 (비슷한 작품에서 왔으면 그 작품으로) · Alt+→·마우스 앞으로 버튼 앞으로
          </p>
        </aside>
      )}

      {side && (
        <SimilarPanel
          workId={item.id}
          detail={detail}
          reserved={panel ? INFO_PANEL_W : 0}
          back={back ? (back.items[back.index]?.code ?? null) : null}
          onOpen={openSimilar}
          onBack={goBack}
          onClose={toggleSide}
        />
      )}
    </div>
  )
}
