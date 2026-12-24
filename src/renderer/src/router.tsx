import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SORT_KEYS, type SearchDefaults, type SearchFilters, type SortKey, type Term, type TermKind } from '@shared/types'
import type { TabState } from '@shared/tabState'
import { useTabSession } from './tabState'
import { navBack, navForward, navPush, navReset, type NavStack } from './navHistory'
import { isTyping } from './util'
import { NAV_SHORTCUTS, shortcutAction } from './shortcuts'

export const EMPTY_FILTERS: SearchFilters = { yearFrom: null, yearTo: null, hideChecked: false, hideViewed: false, upcoming: false }

export type SearchRoute = {
  name: 'search'
  text: string
  terms: Term[]
  sort: SortKey
  page: number
  filters: SearchFilters
}

export type LibraryTab = 'favorite' | 'interest' | 'checked' | 'note' | 'history' | 'all' | 'follow' | 'compare' | 'lists' | 'changes'

/** 내 영상: 작품(표지 카드) · 폴더별 · 품번 없음 · 검수 · 중복 · 길이 검사 · 최근 재생 · 통계 · 폴더 관리 · 되돌리기 기록 · 한 편 뽑기 */
export type VideosTab = 'works' | 'actors' | 'browse' | 'nocode' | 'review' | 'dups' | 'length' | 'recent' | 'subtitles' | 'stats' | 'folders' | 'undo' | 'pick'
const VIDEO_TABS: VideosTab[] = ['works', 'actors', 'browse', 'nocode', 'review', 'dups', 'length', 'recent', 'subtitles', 'stats', 'folders', 'undo', 'pick']
export type VideosRecord = 'rating' | 'rename' | 'dedupe'

/** 추천: 새 작품(최근 발매 전부를 취향 점수로) · 내 취향(안 가진 작품) · 다시 볼 것(가진 작품) */
export type PicksTab = 'fresh' | 'taste' | 'rewatch' | 'torrents'

/** folder: 폴더별 보기에서 고른 폴더 ("영상 폴더 번호|안의 경로"), recent: 작품 탭을 "새로 들어온 것"으로 열기 */
export type VideosRoute = { name: 'videos'; tab: VideosTab; folder?: string; recent?: boolean; record?: VideosRecord }

/** 기록 바로 가기는 기존 검수·중복 화면에서만 받는다. 파일 작업을 뜻하는 값은 없다. */
function videoRecord(tab: VideosTab, raw: string | null | undefined): VideosRecord | undefined {
  return tab === 'review' && (raw === 'rating' || raw === 'rename') ? raw : tab === 'dups' && raw === 'dedupe' ? raw : undefined
}

export type Route = SearchRoute | { name: 'library'; tab: LibraryTab } | VideosRoute | { name: 'picks'; tab: PicksTab } | { name: 'operations' } | { name: 'settings' }

export type Section = Route['name']

export interface StackEntry {
  key: number
  route: Route
}

interface RouterValue {
  stacks: Partial<Record<Section, StackEntry[]>>
  current: Route
  section: Section
  push(route: Route): void
  /** 지금 화면만 바꾼다 (탭·정렬·쪽). 앞으로 갈 화면은 그대로 둔다 */
  replace(route: Route): void
  back(): void
  /** 뒤로 가기로 떠난 화면을 다시 연다 (그 묶음 안에서) */
  forward(): void
  /** 사이드바 이동. 그 영역의 마지막 화면으로 돌아간다. 같은 영역을 다시 누르면 첫 화면으로. */
  go(section: Section): void
  /** 검색 화면을 연다 (정렬·필터는 지금 검색을 이어받는다) */
  searchFor(patch: Partial<SearchRoute>): void
}

const RouterContext = createContext<RouterValue | null>(null)

export function useRouter(): RouterValue {
  const v = useContext(RouterContext)
  if (!v) throw new Error('RouterProvider 밖에서 useRouter 사용')
  return v
}

const MAX_STACK = 10
const KINDS: TermKind[] = ['actress', 'actor', 'director', 'maker', 'label', 'series', 'genre']

export function homeRoute(): SearchRoute {
  return { name: 'search', text: '', terms: [], sort: 'date', page: 1, filters: EMPTY_FILTERS }
}

/**
 * 검색 기본값 붙이기 (설정 › 검색 기본값). 기본값을 붙이는 곳은 이 함수 하나다:
 * - filters: 필터도 기본값으로 바꾼다 (켤 때의 첫 화면, startRoute). 새 검색은 지금 검색의 필터를 이어받으므로 false
 * - 늘 빼는 장르는 늘 제외 칩으로 뒤에 붙인다. 같은 장르 칩이 이미 있으면(포함이든 제외든) 그대로 둔다
 */
export function applyDefaultFilters(route: SearchRoute, d: SearchDefaults | undefined, opts: { filters: boolean }): SearchRoute {
  if (!d) return route
  const add: Term[] = d.exclude.filter((g) => !route.terms.some((t) => t.kind === 'genre' && t.id === g.id)).map((g) => ({ kind: 'genre', id: g.id, name: g.name, exclude: true }))
  const filters: SearchFilters = opts.filters ? { ...EMPTY_FILTERS, ...d.filters } : route.filters
  if (!add.length && filters === route.filters) return route
  return { ...route, terms: [...route.terms, ...add], filters }
}

/** 첫 화면: 주소 해시의 화면. 해시에 검색 조건이 없는 검색 화면(그냥 켠 것)이면 검색 기본값을 붙인다 */
export function startRoute(hash: string, d: SearchDefaults | undefined): Route {
  const r = hashToRoute(hash)
  return r.name === 'search' && !hash.includes('?') ? applyDefaultFilters(r, d, { filters: true }) : r
}

/** 검색어나 포함 조건이 있음 (늘 빼는 장르의 제외 칩만 있는 첫 화면은 아니다) */
export function hasQuery(r: SearchRoute): boolean {
  return !!r.text || r.terms.some((t) => !t.exclude)
}

export function routeToHash(r: Route): string {
  switch (r.name) {
    case 'search': {
      const p = new URLSearchParams()
      if (r.text) p.set('q', r.text)
      for (const t of r.terms) p.append('t', `${t.exclude ? '-' : ''}${t.kind}:${t.id}:${t.name}`)
      if (r.sort !== 'date') p.set('sort', r.sort)
      if (r.page > 1) p.set('page', String(r.page))
      const f = r.filters
      if (f.yearFrom) p.set('from', String(f.yearFrom))
      if (f.yearTo) p.set('to', String(f.yearTo))
      if (f.hideChecked) p.set('hc', '1')
      if (f.hideViewed) p.set('hv', '1')
      if (f.upcoming) p.set('up', '1')
      if (f.owned) p.set('own', f.owned)
      if (f.allEditions) p.set('ed', 'all')
      if (f.showHidden) p.set('sh', '1')
      const qs = p.toString()
      return `#/search${qs ? `?${qs}` : ''}`
    }
    case 'library':
      return `#/library?tab=${r.tab}`
    case 'picks':
      return `#/picks?tab=${r.tab}`
    case 'videos':
      return `#/videos?tab=${r.tab}${r.folder ? `&folder=${encodeURIComponent(r.folder)}` : ''}${r.recent ? '&new=1' : ''}${videoRecord(r.tab, r.record) ? `&record=${r.record}` : ''}`
    default:
      return `#/${r.name}`
  }
}

export function hashToRoute(hash: string): Route {
  const h = hash.replace(/^#\/?/, '')
  const [path, qs = ''] = h.split('?')
  const p = new URLSearchParams(qs)
  if (path === 'settings') return { name: 'settings' }
  if (path === 'operations') return { name: 'operations' }
  if (path === 'library') {
    const tab = p.get('tab') as LibraryTab
    return { name: 'library', tab: ['favorite', 'interest', 'checked', 'note', 'history', 'all', 'follow', 'compare', 'lists', 'changes'].includes(tab) ? tab : 'favorite' }
  }
  if (path === 'picks') {
    const tab = p.get('tab')
    return { name: 'picks', tab: tab === 'rewatch' || tab === 'taste' || tab === 'torrents' ? tab : 'fresh' }
  }
  if (path === 'videos') {
    const tab = p.get('tab') as VideosTab
    const record = videoRecord(tab, p.get('record'))
    return {
      name: 'videos',
      tab: VIDEO_TABS.includes(tab) ? tab : 'works',
      folder: p.get('folder') ?? undefined,
      ...(p.get('new') === '1' ? { recent: true } : {}),
      ...(record ? { record } : {}),
    }
  }
  const terms: Term[] = []
  for (const raw of p.getAll('t')) {
    const m = /^(-?)(\w+):(\d+):(.*)$/.exec(raw)
    if (m && KINDS.includes(m[2] as TermKind)) terms.push({ kind: m[2] as TermKind, id: Number(m[3]), name: m[4], exclude: m[1] === '-' })
  }
  const year = (v: string | null) => (v && /^\d{4}$/.test(v) ? Number(v) : null)
  // 쪽 번호는 1 이상의 정수만 (소수·음수·0·숫자가 아닌 글은 1쪽)
  const pageNo = (v: string | null) => (v && /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) ? Math.max(1, Number(v)) : 1)
  const sort = p.get('sort') as SortKey
  const own = p.get('own')
  return {
    name: 'search',
    text: p.get('q') ?? '',
    terms,
    sort: SORT_KEYS.includes(sort) ? sort : 'date',
    page: pageNo(p.get('page')),
    filters: {
      yearFrom: year(p.get('from')),
      yearTo: year(p.get('to')),
      hideChecked: p.get('hc') === '1',
      hideViewed: p.get('hv') === '1',
      upcoming: p.get('up') === '1',
      ...(own === 'have' || own === 'lack' ? { owned: own } : {}),
      ...(p.get('ed') === 'all' ? { allEditions: true } : {}),
      ...(p.get('sh') === '1' ? { showHidden: true } : {}),
    },
  }
}

function initialRoute(r: Route, s: Section, home: () => SearchRoute): Route {
  if (r.name === s) return r
  if (s === 'search') return home()
  if (s === 'library') return { name: 'library', tab: 'favorite' }
  if (s === 'videos') return { name: 'videos', tab: 'works' }
  if (s === 'picks') return { name: 'picks', tab: 'fresh' }
  if (s === 'operations') return { name: 'operations' }
  return { name: 'settings' }
}

/** 켤 때의 마지막 화면들. 검색 기본값은 이 기록에 다시 붙이지 않는다. */
export function restoredRoutes(state: TabState): Partial<Record<Section, Route>> {
  const routes: Partial<Record<Section, Route>> = {}
  for (const sec of Object.keys(state.routes) as Section[]) {
    const saved = hashToRoute(state.routes[sec]!)
    // 새 영상 알림은 들어온 한 번만 지시한다. 그 뒤 고른 보기는 탭 기록이 이긴다.
    routes[sec] = saved.name === 'videos' ? { ...saved, recent: undefined } : saved
  }
  return routes
}

/** searchDefaults: 검색 기본값 (새로 여는 첫 화면과 새 검색에 붙는다, applyDefaultFilters) */
export function RouterProvider({
  initial,
  searchDefaults,
  restored,
  children,
}: {
  initial: Route
  searchDefaults?: SearchDefaults
  restored?: TabState | null
  children: ReactNode
}) {
  const session = useTabSession()
  const keyRef = useRef(1)
  const newEntry = (route: Route): StackEntry => ({ key: keyRef.current++, route })
  const defaultsRef = useRef(searchDefaults)
  useEffect(() => {
    defaultsRef.current = searchDefaults
  }, [searchDefaults])
  /** 검색 첫 화면 (기본 필터와 늘 빼는 장르를 붙인다) */
  const home = useCallback(() => applyDefaultFilters(homeRoute(), defaultsRef.current, { filters: true }), [])
  // 묶음마다 화면 쌓기와 앞으로 갈 화면 (계산은 navHistory.ts)
  const [nav, setNav] = useState<Partial<Record<Section, NavStack<StackEntry>>>>(() => {
    const s: Partial<Record<Section, NavStack<StackEntry>>> = {}
    if (restored) {
      const routes = restoredRoutes(restored)
      for (const sec of Object.keys(routes) as Section[]) {
        const route = routes[sec]!
        s[sec] = { stack: route.name === 'search' && hasQuery(route) ? [newEntry(home()), newEntry(route)] : [newEntry(route)], forward: [] }
      }
      return s
    }
    // 처음 화면이 검색 결과면 그 아래에 첫 화면을 깔아 둔다 (뒤로 가기).
    const stack = initial.name === 'search' && hasQuery(initial) ? [newEntry(home()), newEntry(initial)] : [newEntry(initial)]
    s[initial.name] = { stack, forward: [] }
    return s
  })
  const stacks = useMemo(() => {
    const s: Partial<Record<Section, StackEntry[]>> = {}
    for (const sec of Object.keys(nav) as Section[]) s[sec] = nav[sec]!.stack
    return s
  }, [nav])
  const [section, setSection] = useState<Section>(restored?.section ?? initial.name)
  const stack = stacks[section] ?? []
  const current = stack[stack.length - 1]?.route ?? initial

  const update = useCallback((sec: Section, fn: (n: NavStack<StackEntry>) => NavStack<StackEntry>) => {
    setNav((all) => ({ ...all, [sec]: fn(all[sec] ?? { stack: [], forward: [] }) }))
  }, [])

  const push = useCallback(
    (route: Route) => {
      setSection(route.name)
      update(route.name, (n) => navPush(n, newEntry(route), MAX_STACK))
    },
    [update],
  )

  const replace = useCallback(
    (route: Route) => {
      setSection(route.name)
      update(route.name, (n) => ({ ...n, stack: [...n.stack.slice(0, -1), { key: n.stack[n.stack.length - 1]?.key ?? keyRef.current++, route }] }))
    },
    [update],
  )

  const back = useCallback(() => update(section, navBack), [section, update])
  const forward = useCallback(() => update(section, navForward), [section, update])

  const go = useCallback(
    (sec: Section) => {
      if (sec === section) {
        update(sec, navReset)
        return
      }
      setSection(sec)
      setNav((all) => (all[sec]?.stack.length ? all : { ...all, [sec]: { stack: [newEntry(initialRoute(current, sec, home))], forward: [] } }))
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [section, update, current],
  )

  const searchFor = useCallback(
    (patch: Partial<SearchRoute>) => {
      const list = stacks.search ?? []
      const last = [...list].reverse().find((e) => e.route.name === 'search')?.route as SearchRoute | undefined
      // 새 검색: 정렬·필터는 지금 검색을 이어받고, 늘 빼는 장르는 다시 붙인다
      const next: SearchRoute = { ...(last ?? home()), text: '', terms: [], page: 1, ...patch, name: 'search' }
      push(applyDefaultFilters(next, defaultsRef.current, { filters: false }))
    },
    [stacks.search, push, home],
  )

  // 현재 화면을 주소창 해시에 기록 (디버깅·검증용)
  useEffect(() => {
    const h = routeToHash(current)
    if (location.hash !== h) history.replaceState(null, '', h)
  }, [current])

  useEffect(() => {
    const routes: TabState['routes'] = {}
    for (const sec of Object.keys(stacks) as Section[]) {
      const last = stacks[sec]?.at(-1)
      if (last) routes[sec] = routeToHash(last.route)
    }
    session?.routes(section, routes)
  }, [session, section, stacks])

  // 마우스 뒤로 가기 버튼, Alt+←, Backspace (글을 쓰는 중이 아닐 때). 앞으로는 마우스 앞으로 버튼, Alt+→.
  // 뷰어가 열려 있으면 뷰어가 먼저 받는다 (뒤로는 닫기, 앞으로는 비슷한 작품 이력). 잠금 화면·옮기기 창은 마우스 버튼을 먼저 막는다.
  useEffect(() => {
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault()
        back()
      } else if (e.button === 4) {
        e.preventDefault()
        forward()
      }
    }
    const onKey = (e: KeyboardEvent) => {
      const action = shortcutAction(NAV_SHORTCUTS, {
        key: e.key,
        code: e.code,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
        typing: isTyping(e),
      })
      if (action === 'back' && e.altKey && e.key !== 'Backspace') back()
      else if (action === 'forward') forward()
      else if (action === 'back' && !e.altKey) {
        e.preventDefault()
        back()
      }
    }
    window.addEventListener('mouseup', onMouse)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mouseup', onMouse)
      window.removeEventListener('keydown', onKey)
    }
  }, [back, forward])

  const value = useMemo(() => ({ stacks, current, section, push, replace, back, forward, go, searchFor }), [stacks, current, section, push, replace, back, forward, go, searchFor])
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}
