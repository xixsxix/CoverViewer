import { useEffect, useMemo, useState } from 'react'
import type { ActorGroup } from '@shared/videoTypes'
import { emptySummary, useOwnedSummaries, useVideos } from '../videos'
import { useApp } from '../store'
import { useRouter } from '../router'
import { formatBytes } from '../util'
import { CoverGrid } from './CoverCard'
import { codePaging } from '../viewerPaging'
import { fileRating } from '@shared/rating'
export function ActorLibrary({ active }: { active: boolean }) {
  const { listing } = useVideos()
  const { settings, catalog, names } = useApp()
  const { push } = useRouter()
  const [groups, setGroups] = useState<ActorGroup[]>([])
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number | null>(null)
  const [sort, setSort] = useState('count')
  const [page, setPage] = useState(1)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const membership = useMemo(() => JSON.stringify((listing?.files ?? []).map((f) => [f.id, f.code, f.kind])), [listing?.files])
  useEffect(() => {
    if (!active) return
    let live = true
    setLoading(true)
    window.api.videos.actorGroups().then(
      (g) => {
        if (live) {
          setGroups(g)
          setLoading(false)
          setError('')
        }
      },
      (e) => {
        if (live) {
          setError(String(e))
          setLoading(false)
        }
      },
    )
    return () => {
      live = false
    }
  }, [membership, active, catalog?.ready, catalog?.importedAt, names])
  const files = useMemo(() => new Map((listing?.files ?? []).map((f) => [f.id, f])), [listing?.files])
  const actors = useMemo(
    () =>
      groups
        .map((g) => {
          const own = g.ids.flatMap((id) => {
            const f = files.get(id)
            return f ? [f] : []
          })
          return {
            ...g,
            own,
            count: new Set(own.map((f) => f.code)).size,
            size: own.reduce((n, f) => n + f.size, 0),
            rating: own.length ? own.reduce((n, f) => n + fileRating(f), 0) / own.length : 0,
          }
        })
        .filter((g) => [g.name, g.originalName ?? ''].some((n) => n.toLowerCase().includes(query.toLowerCase())))
        .sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name, 'ko') : sort === 'size' ? b.size - a.size : sort === 'rating' ? b.rating - a.rating : b.count - a.count)),
    [groups, files, query, sort],
  )
  const actor = actors.find((a) => a.id === selected)
  const codes = useMemo(() => [...new Set(actor?.own.flatMap((f) => (f.code ? [f.code] : [])) ?? [])], [actor])
  const { map } = useOwnedSummaries(codes, active)
  const pages = Math.max(1, Math.ceil(codes.length / settings.perPage))
  const current = Math.min(page, pages)
  const items = codes.slice((current - 1) * settings.perPage, current * settings.perPage).map((c) => map.get(c) ?? emptySummary(c))
  const paging = useMemo(() => codePaging(codes, settings.perPage, current, (c) => window.api.byCodes(c), setPage), [codes, settings.perPage, current])
  return (
    <div className="actor-library">
      <div className="filterbar">
        <input
          value={query}
          placeholder="배우 이름 검색"
          onChange={(e) => {
            setQuery(e.target.value)
            setSelected(null)
          }}
        />
        <select value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="count">작품 수</option>
          <option value="name">이름</option>
          <option value="size">용량</option>
          <option value="rating">평점</option>
        </select>
        <span className="muted small">배우 {actors.length}명</span>
        <button className="btn small" onClick={() => push({ name: 'videos', tab: 'folders' })}>
          배우별 정리 설정
        </button>
      </div>
      {loading && <p className="muted small">배우 정보를 읽는 중…</p>}
      {error && <p role="alert">{error}</p>}
      {!actor ? (
        <div className="actor-list">
          {actors.map((a) => (
            <button
              key={a.id}
              className="card-box actor-card"
              onClick={() => {
                setSelected(a.id)
                setPage(1)
              }}
            >
              <strong>{a.name}</strong>
              {a.originalName && a.originalName !== a.name && <span className="muted small">{a.originalName}</span>}
              <span className="muted small">
                {a.count}작품 · {a.own.length}파일 · {formatBytes(a.size)}
              </span>
              <span className="muted small">평균 평점 {a.rating.toFixed(1)}</span>
            </button>
          ))}
        </div>
      ) : (
        <>
          <div className="filterbar">
            <button className="btn small" onClick={() => setSelected(null)}>
              배우 목록
            </button>
            <strong>{actor.name}</strong>
            <span className="muted small">
              {actor.count}작품 · {actor.own.length}파일 · {formatBytes(actor.size)}
            </span>
          </div>
          <div className="filterbar">
            <button className="btn small" disabled={current <= 1} onClick={() => setPage((p) => p - 1)}>
              이전
            </button>
            <span>
              {current} / {pages}
            </span>
            <button className="btn small" disabled={current >= pages} onClick={() => setPage((p) => p + 1)}>
              다음
            </button>
          </div>
          <CoverGrid items={items} active={active} paging={paging} />
        </>
      )}
      {!loading && !actors.length && <p className="muted small">작품 DB에 연결된 배우가 없습니다.</p>}
    </div>
  )
}
