import type { HideOptions } from './hideRules'

export type CardSize = 'small' | 'medium' | 'large'
/** front: 앞표지(오른쪽 절반)만 세로로, full: 가로 표지 전체 */
export type CoverMode = 'front' | 'full'
export type TitleLang = 'ja' | 'en' | 'ko'
/** 검색 정렬. scale: 대작순 (제작 규모 신호로 추정한 순서, 판매량·인기 아님. main의 catalog/rank.ts) */
export type SortKey = 'date' | 'date-asc' | 'code' | 'code-desc' | 'taste' | 'scale'
/** 검색 정렬 막대의 순서이자 저장한 값을 확인하는 목록 (주소·탭 기록·이름 붙여 저장한 검색) */
export const SORT_KEYS: readonly SortKey[] = ['date', 'date-asc', 'code', 'code-desc', 'scale', 'taste']

export interface Settings {
  settingsVersion: number
  perPage: number
  /** 가리기: 검색·추천·팔로우 소식·비슷한 작품에서 패키지·세트, 단체작·총집편, 이미지 비디오를 숨긴다 (@shared/hideRules, 기본 켬) */
  hide: HideOptions
  /** 검색 기본값: 켤 때 첫 화면의 필터, 켤 때·새 검색 때 제외 칩으로 붙는 늘 빼는 장르 (router.tsx의 applyDefaultFilters) */
  searchDefaults: SearchDefaults
  cardSize: CardSize
  coverMode: CoverMode
  titleLang: TitleLang
  genreKorean: boolean
  /** 배우·감독 이름을 한글로 (한자는 작게) */
  nameKorean: boolean
  /** 제목 번역 (로컬 모델, 화면에 보이는 것만). 끄면 번역 서버를 띄우지 않는다. */
  translateEnabled: boolean
  /** "내 영상"에 파일이 있는 작품의 제목은 미리 번역해 둔다 (화면 요청보다 나중에) */
  translateOwned: boolean
  /** 팔로우한 배우의 작품 제목도 모두 미리 번역해 둔다 (내 영상 다음, 가장 낮은 우선순위) */
  translateFollowed: boolean
  /** 번역 서버의 동시 번역 수 (클수록 빠르고 GPU 메모리를 더 쓴다) */
  translateSlots: number
  /** 할 일이 없으면 몇 분 뒤 번역 서버를 끌지 (GPU 메모리 비우기) */
  translateIdleMin: number
  blurThumbs: boolean
  /** 켤 때 새 작품 데이터가 있는지 확인: 한 달에 한 번, 실패하면 하루 뒤 한 번만 다시 (목록 페이지 1번 요청) */
  autoCheckData: boolean
  /** 앱 밖에서 품번을 복사하고 돌아오면 열기를 제안 */
  clipboardWatch: boolean
  /** 품번 주소 버튼의 주소 틀 ("{code}"가 들어간 주소, 소유자가 직접 넣는다). 버튼을 누르면 기본 브라우저로 열기만 한다 (shared/codeUrl.ts) */
  codeUrls: string[]
  /** 데이터에 없는 품번의 표지 찾기 (ShowCover 규칙) */
  probeConcurrency: number
  probeCandidates: number
  probeTimeout: number
  probeBudget: number
  /** 표지 캐시 최대 크기 (GB) */
  cacheLimitGB: number
  /** 여러 표지를 저장할 때 마지막으로 고른 폴더 */
  saveDir: string
  /** 옮기기 창의 자주 쓰는 폴더 (한 번 눌러 옮길 곳으로 고른다. 옮길 수 있는 곳인지는 옮길 때 main이 다시 본다) */
  moveFavorites: MoveFavorite[]
  hideShortcut: string
  lockOnHide: boolean
  lockAfterMin: number
  pinEnabled: boolean
  proxy: string
  /** 뷰어 아래 비슷한 작품의 기준 (다른 작품을 볼 때도 이어진다) */
  similarMode: SimilarMode
  /** 고른 기준(종합 말고) 안의 순서: 비슷한 순 · 발매일순(새것부터·옛것부터) */
  similarOrder: SimilarOrder
  /** 뷰어 오른쪽의 비슷한 작품 패널을 열어 두기 (열면 정보 패널 아래 목록은 숨긴다) */
  similarPanel: boolean
  /** 그 패널의 너비(px). 창이 좁으면 화면에서는 더 줄여 보인다 */
  similarPanelWidth: number
  /** 내 취향 추천에서 뺀 것 ("actress:123", "title:同窓会") */
  tasteMuted: string[]
  /** 추천에서 이 조건의 작품 숨기기 (취향 점수는 유지) */
  tasteHidden: TasteCondition[]
  /** 추천에서 무게를 올린 취향 항목의 열쇠 */
  tasteBoosted: string[]
  /** 올린 항목마다 고른 배율 (열쇠 → 1.5~10배). 없는 항목(예전 저장값)은 2배 */
  tasteBoostFactors: Record<string, number>
  /** 받은 .torrent 파일이 있는 폴더 (읽기만 하며, 비우면 표시하지 않는다) */
  torrentDir: string
  /** 받은 토렌트를 아직 보유·즐겨찾기하지 않은 경우 취향에 약하게 더한다 (기본 끔) */
  torrentTaste: boolean
  /** PotPlayer에서 바로 연 재생을 PotPlayer의 재생 위치 기억 목록(레지스트리, 읽기만)에서 읽기. 끄면 읽지 않고 이미 가져온 기록(potplayer.json)은 그대로 둔다 */
  potplayerRead: boolean
  /** PotPlayer 실행 파일 전체 경로 (비우면 표준 설치 위치에서 자동 탐지) */
  potplayerPath: string
  /** 앱에서 단일 파일을 재생하고 창으로 돌아오면 평점을 묻는다 (기본 켬) */
  ratingAfterPlay: boolean
  /** qBittorrent 저장 폴더 파일의 추가 확인 (기본 켬). 원래 작업 확인과 안전 검사는 유지한다 */
  qbitConfirm: boolean
  /** 자막 만들기에 쓰는 AutoSubtitle 폴더 (비우면 CoverViewer 폴더 옆의 AutoSubtitle_v3) */
  autoSubtitleDir: string
}

/** 옮기기 창의 자주 쓰는 폴더 하나: 영상 폴더 번호와 그 안의 경로 (\ 구분, '' = 맨 위). label은 고정할 때의 영상 폴더 이름 (그 폴더를 뺀 뒤에도 무엇이었는지 보이게) */
export interface MoveFavorite {
  root: string
  dir: string
  label: string
}
/** 자주 쓰는 폴더는 이만큼까지 */
export const MAX_MOVE_FAVORITES = 12

export type TermKind = 'actress' | 'actor' | 'director' | 'maker' | 'label' | 'series' | 'genre'
/** TermKind 전부. 종류는 main에서 SQL 표·열 이름이 되므로, 화면이 보낸 값은 이 목록에 있는지 확인한 뒤에 쓴다 */
export const TERM_KINDS: readonly TermKind[] = ['actress', 'actor', 'director', 'maker', 'label', 'series', 'genre']

export interface Term {
  kind: TermKind
  id: number
  name: string
  exclude?: boolean
}

/** 내 영상에 파일이 있는 작품만(have) · 없는 작품만(lack) */
export type OwnedFilter = 'have' | 'lack'

export interface SearchFilters {
  yearFrom: number | null
  yearTo: number | null
  /** 보관함에서 확인 표시한 작품 숨기기 */
  hideChecked: boolean
  /** 뷰어로 본 작품 숨기기 */
  hideViewed: boolean
  /** 오늘 이후 발매 예정 작품도 보기 */
  upcoming: boolean
  /** 내 영상 기준 (없으면 모두) */
  owned?: OwnedFilter
  /** 같은 작품의 다른 판(한정판·렌탈판 …)도 따로 보기. 기본은 원래 품번 한 장으로 묶는다 */
  allEditions?: boolean
  /** 가린 것 보기: 설정의 가리기(패키지·세트, 단체작·총집편, 이미지 비디오)를 이 검색에서는 쓰지 않는다 */
  showHidden?: boolean
}

/** 검색 기본값 (설정 › 검색 기본값) */
export interface SearchDefaults {
  /** 기본 필터 */
  filters: Pick<SearchFilters, 'hideChecked' | 'hideViewed' | 'upcoming' | 'allEditions' | 'owned'>
  /** 늘 빼는 장르: 장르 번호와 이름(일본어). 검색에는 기존 제외 칩(Term exclude)으로 붙는다 */
  exclude: { id: number; name: string }[]
}

export interface SearchRequest {
  text: string
  terms: Term[]
  sort: SortKey
  page: number
  perPage: number
  filters: SearchFilters
}

/** catalog: 데이터 검색, codes: 품번 목록, range: 품번 범위, prefix: 계열 전체 */
export type SearchMode = 'catalog' | 'codes' | 'range' | 'prefix'

export interface Named {
  id: number
  name: string
  /** 다른 표기 (영어 이름, 가나 등) */
  sub?: string | null
  /** 사람 이름의 한글 표기 (자동으로 만든 것. 사용자가 고친 이름은 화면에서 덮어쓴다) */
  ko?: string | null
}

export interface WorkSummary {
  /** 작품 데이터의 번호. 데이터에 없는 품번이면 null (표지만 찾는다) */
  id: number | null
  code: string
  cid: string | null
  titleJa: string | null
  titleEn: string | null
  /** 로컬 모델로 번역한 한국어 제목 (아직 없으면 null) */
  titleKo: string | null
  date: string | null
  actresses: Named[]
  /** 작품 데이터에 있는 같은 작품의 다른 판 수 (한정판·렌탈판 …, 없으면 빠짐) */
  editions?: number
}

/** 작품 데이터의 수록 시간 (내 영상의 길이 검사) */
export interface WorkRuntime {
  code: string
  /** 수록 시간 (분). 데이터에 없으면 null */
  runtime: number | null
  /** 베스트·총집편 장르 (수록 시간이 파일과 다를 수 있어 "확인 필요"로만 보인다) */
  compilation: boolean
}

/** 비슷한 작품을 고른 까닭 (점수가 큰 것부터) */
export type SimilarReason = 'series' | 'actress' | 'director' | 'title' | 'number' | 'label' | 'maker' | 'genre'

/** 비슷한 작품을 고르는 기준: 종합(점수 순) 또는 그 까닭이 있는 작품만 */
export type SimilarMode = 'all' | 'series' | 'actress' | 'title' | 'director' | 'label'
export const SIMILAR_MODES: readonly SimilarMode[] = ['all', 'series', 'actress', 'title', 'director', 'label']
/** 비슷한 작품을 고른 기준 안에서 늘어놓는 순서: 비슷한 순(score) · 발매일순 새것부터(new)·옛것부터(old) */
export type SimilarOrder = 'score' | 'new' | 'old'
export const SIMILAR_ORDERS: readonly SimilarOrder[] = ['score', 'new', 'old']
/** 비슷한 작품 패널의 기본·최소·최대 너비(px). 최대는 저장할 때의 한도이고, 화면에서는 창 너비에 맞춰 더 줄인다 */
export const SIMILAR_PANEL_WIDTH = { default: 540, min: 280, max: 2400 } as const

/** 뷰어 아래의 "비슷한 작품" 하나 */
/** 비슷한 작품의 한 기준(같은 시리즈·배우 …)에 드는 작품을 발매일순으로 (보는 작품 둘레만, 판 묶기·가리기대로) */
export interface SimilarDated {
  /** 그 기준의 작품 수 (보는 작품 포함) */
  total: number
  /** 보는 작품이 이 순서로 몇 번째인지 (0부터, 없으면 -1) */
  index: number
  /** items의 첫 작품이 몇 번째인지 (0부터) */
  offset: number
  items: WorkSummary[]
}

export interface SimilarWork {
  work: WorkSummary
  reasons: SimilarReason[]
  /** 제목에 함께 나오는 주제어 (同窓会 등, 없으면 null) */
  theme: string | null
}

/** 내 취향을 이루는 것의 종류 (title: 제목의 주제어) */
export type TasteKind = 'actress' | 'series' | 'director' | 'label' | 'maker' | 'genre' | 'title'

/** 내 취향 하나 (배우 한 명, 장르 하나 …) */
export interface TasteEntry {
  kind: TasteKind
  /** 배우·시리즈 등의 번호 (주제어는 null) */
  id: number | null
  /** 이름 (장르는 일본어 이름, 화면이 한국어로 바꾼다) */
  name: string
  /** 사람 이름의 한글 표기 (배우·감독) */
  ko: string | null
  /** 0~1: 같은 종류 안에서 가장 큰 것이 1 */
  weight: number
  /** 그것이 들어간 내 작품 수 */
  works: number
}

/** 화면이 고르는 추천 조건 */
export interface TasteFilters {
  /** 작품 데이터의 신인·데뷔 표시: 이것만 / 제외 (생략하면 전체) */
  rookie?: 'only' | 'hide'
  /** 생략하면 VR 포함 */
  vr?: boolean
  /** 생략하면 설정의 단체작·총집편 가리기를 따른다 */
  omnibus?: boolean
}

export interface TasteOptions extends TasteFilters {
  /** 랜덤으로 다시 고르기. 화면 상태에만 두며 생략하면 점수 순서 그대로 */
  shuffleSeed?: number
  /** 받은 토렌트: 기본 숨김, 받은 것만, 전체 */
  downloaded?: 'hide' | 'only' | 'all'
  /** fresh: 새 작품(기간 안의 작품을 모두 채점, 새로 들어온 것 표시), all: 취향 위쪽에서 모은 전체 */
  mode: 'fresh' | 'all'
  /** 발매일: 전체 · 최근 1년 · 3개월 · 1개월 · 2주 */
  period: 'all' | '1y' | '3m' | '1m' | '2w'
  /** 발매 예정 작품도 */
  upcoming: boolean
  /** 뷰어로 본 작품도 (기본은 뺀다) */
  showViewed: boolean
  /** 이것만 보기: 모두 만족하는 작품 (제목은 원제의 낱말) */
  only?: TasteCondition[]
  /** 가진 작품만 · 없는 작품만(기본) · 전체 */
  owned?: OwnedFilter | 'all'
}

/** 추천을 좁히는 조건. 제목 낱말은 번호 없이 이름 그대로 찾는다 */
export interface TasteCondition {
  kind: TasteKind
  id: number | null
  name: string
  ko?: string | null
}

/** 추천 작품 하나와 그 까닭 (큰 것부터, 최대 3개) */
export interface TastePick {
  work: WorkSummary
  reasons: TasteEntry[]
  score: number
  /** 새 작품: 마지막으로 본 뒤에 들어온 작품 */
  fresh?: boolean
}

export interface TasteResult {
  /** 내 취향 요약 (종류마다 큰 것 몇 개) */
  profile: TasteEntry[]
  picks: TastePick[]
  /** 취향을 만든 작품 수: 내 영상(작품 데이터에 있는 것), 그중 평점·재생 기록이 있는 것, 즐겨찾기 */
  seeds: { works: number; rated: number; played: number; favorites: number; torrents?: number }
}

/** 뷰어의 취향 점수 내역. 장르·주제어는 합계 상한을 적용한 뒤 한 줄로 묶는다 */
export interface TasteScore {
  score: number
  parts: { entries: TasteCondition[]; score: number }[]
  modifiers: { kind: 'vr' | 'omnibus' | 'recency' | 'edition'; factor: number; delta: number }[]
  /** 자신 또는 같은 작품의 다른 판 씨앗을 뺀 보유 작품 */
  selfExcluded: boolean
}

/** 시리즈 수집 지도의 작품 하나 (같은 작품의 다른 판은 한 편). 보유·재생은 화면이 codes로 본다 */
export interface SeriesMapItem {
  id: number
  code: string
  date: string | null
  titleJa: string | null
  /** 오늘(일본 날짜) 뒤에 발매될 작품 */
  upcoming: boolean
  /** 같은 작품의 모든 판 품번 (이 작품의 품번 먼저) */
  codes: string[]
}

/** 시리즈 수집 지도: 그 시리즈의 작품을 발매일 옛것부터 (날짜를 모르는 작품은 끝). 회차 번호는 추측하지 않는다 */
export interface SeriesMap {
  seriesId: number
  items: SeriesMapItem[]
}

/** 배우 머리말의 "함께 출연": 상대 배우 하나 (작품 데이터의 배우만. 남배우 자료는 쓰지 않는다) */
export interface CoStar {
  id: number
  name: string
  /** 자동 한글 이름 (고친 이름은 화면이 덮어쓴다) */
  ko: string | null
  /** 함께 나온 작품 수 (같은 작품의 판은 한 편) */
  works: number
  /** 그중 내 영상에 있는 작품 수 (다른 판으로 가진 것도 한 편) */
  owned: number
}

export interface CoStars {
  actressId: number
  /** 센 이 배우의 작품 수 (같은 작품의 판은 한 편) */
  counted: number
  /** 세지 않은 작품 수: 단체작·총집편(출연 cast명 이상)·가리기에 걸린 것과 발매 예정 */
  skipped: number
  /** 단체작으로 보고 빼는 출연 수 (설정의 가리기 기준) */
  cast: number
  /** 함께 나온 작품이 많은 순 (상위 몇 명만) */
  items: CoStar[]
  /** 함께 나온 배우의 전체 수 (items보다 많을 수 있다) */
  total: number
}

/** 대작순(제작 규모 점수)의 규칙 하나 (main의 catalog/rank.ts RANK_RULES와 같은 이름) */
export type RankRule = 'single' | 'service' | 'reissue' | 'limited' | 'best' | 'outlet' | 'crowd' | 'noCast' | 'long'

/** 규모 점수 내역 한 줄: 규칙과 그 점수. 화면은 글만 만들고 점수를 다시 계산하지 않는다 */
export interface RankPart {
  rule: RankRule
  points: number
  /** 유통 경로 수·출연 수·수록 시간(분) */
  count?: number
  /** 규칙의 기준값: 다시 낸 판의 날 수·단체작 출연 수·긴 수록 시간(분)·유통 경로 가산 상한 */
  limit?: number
  /** 유통 경로 이름(digital·mono·rental) 또는 그 규칙에 걸린 판의 품번 */
  items?: string[]
}

/** 같은 작품의 판 하나와 대표 작품 발매일에서의 날 수 */
export interface RankEdition {
  code: string
  date: string | null
  /** 대표 발매일에서 며칠 뒤 (둘 중 하나라도 모르면 null) */
  days: number | null
  /** 다시 낸 판 · 한정판·특전판 · 점수 없음(렌탈판·접미사 판) */
  kind: 'reissue' | 'limited' | null
}

/** 뷰어의 "제작 규모 점수" 내역 (판매·인기 자료 아님). score는 parts의 합이고 대작순 정렬 점수와 같다 */
export interface RankDetail {
  score: number
  parts: RankPart[]
  /** 대표 작품 (판이 없으면 자신) */
  base: { code: string; date: string | null }
  /** 대표 말고 같은 작품의 다른 판 (판 점수는 묶음의 모든 작품에 같이 붙는다) */
  editions: RankEdition[]
}

export interface GalleryImage {
  full: string
  thumb: string
}

export interface PersonInfo extends Named {
  kana: string | null
  romaji: string | null
  image: string | null
}

export interface GenreInfo extends Named {
  hidden: boolean
}

export interface WorkDetail extends WorkSummary {
  titleEnMachine: boolean
  comment: string | null
  runtime: number | null
  maker: Named | null
  label: Named | null
  series: Named | null
  people: PersonInfo[]
  actors: Named[]
  directors: Named[]
  genres: GenreInfo[]
  gallery: GalleryImage[]
  trailer: string | null
  services: string[]
  cids: string[]
  cover: string | null
  /** 같은 작품의 다른 판 (원래 품번 먼저) */
  editionList: WorkSummary[]
}

export interface EntityInfo {
  kind: TermKind
  id: number
  name: string
  sub: string | null
  /** 사람이면 한글 이름 */
  ko: string | null
  image: string | null
  works: number
  /** 그중 내 영상에 파일이 있는 작품 수 */
  owned: number
  /** 활동 기간: 발매된 작품의 첫해·마지막 해 (작품이 아주 많은 장르는 세지 않아 null) */
  years: [number, number] | null
}

export interface SearchResult {
  /** 한글 제목 검색어에서 번역해 원제 검색에 함께 쓴 일본어 (없으면 기존 한글 제목 검색) */
  titleJapanese?: string
  mode: SearchMode
  items: WorkSummary[]
  total: number
  /** 설정의 가리기로 뺀 작품 수 (없으면 빠짐. "가린 것 보기"를 켜면 total이 이만큼 는다) */
  hidden?: number
  page: number
  perPage: number
  /** 품번 목록·범위 중 작품 데이터에 없는 품번 수 */
  missing: number
  /** 검색 조건이 하나일 때 그 배우·제작사 정보 */
  header: EntityInfo | null
  /** 해석한 검색어 (예: "SSIS 계열", "품번 12개") */
  label: string
  notice: string | null
  catalogReady: boolean
}

export type SuggestKind = TermKind | 'code' | 'prefix' | 'text'

export interface Suggestion {
  kind: SuggestKind
  id?: number
  label: string
  sub?: string | null
  /** 사람이면 한글 이름 */
  ko?: string | null
  count?: number
  /** code·prefix·text일 때 검색창에 넣을 값 */
  value?: string
  image?: string | null
}

export interface SuggestResult {
  items: Suggestion[]
  /** Enter로 고를 항목 (없으면 -1) */
  best: number
}

export interface LibraryEntry {
  code: string
  favorite: boolean
  checked: boolean
  note: string
  /** 기억해 둔 제목 (데이터가 없어도 목록에 보이게) */
  title: string | null
  /** ShowCover에서 가져온 AVDBS 페이지 주소 */
  page: string | null
  addedAt: number
  updatedAt: number
}

export interface LibraryPatch {
  favorite?: boolean
  checked?: boolean
  note?: string
  title?: string | null
}

export interface HistoryEntry {
  code: string
  title: string | null
  at: number
}

export interface SearchHistoryEntry {
  /** 화면에 보일 글 */
  label: string
  text: string
  terms: Term[]
  at: number
}

export type CatalogPhase = 'check' | 'download' | 'import' | 'index' | 'swap' | 'done' | 'error' | 'canceled'

export interface CatalogJob {
  phase: CatalogPhase
  bytes: number
  total: number
  message: string
  startedAt: number
}

export interface DumpInfo {
  date: string | null
  url: string
  sizeText: string | null
}

export interface CatalogStatus {
  ready: boolean
  works: number
  actresses: number
  dumpDate: string | null
  importedAt: number | null
  dbBytes: number
  job: CatalogJob | null
  latest: DumpInfo | null
  lastCheck: number | null
  /** 새 데이터가 있음 (확인 결과) */
  updateAvailable: boolean
}

export interface CoverInfo {
  url: string
  width: number
  height: number
  source: 'catalog' | 'manual' | 'cache' | 'probe'
}

export interface CoverFailure {
  code: string
  reason: string
  attempts: string[]
  attemptCount: number
  at: number
}

export interface ImportResult {
  added: number
  updated: number
  skipped: number
}

export interface CacheStats {
  images: number
  imageBytes: number
}

/** 백업(또는 지금 데이터 폴더)의 기록 파일 하나 */
export interface BackupFileInfo {
  /** 데이터 폴더 기준 경로 ('/' 구분) */
  file: string
  /** 기록 이름표의 열쇠 (화면이 이름을 붙인다: library, videos …) */
  key: string
  bytes: number
  mtime: number
}

/** 다음에 켤 때 되살릴 것 */
export interface RestoreRequest {
  /** 날짜 백업('2026-10-10') 또는 되살리기 전 보관('before-restore/2026-10-12_201530') */
  from: string
  files: string[]
  /** 예약한 때 (ms) */
  at: number
}

/** 백업 되살리기 창에 보일 것 */
export interface RestoreChoices {
  /** 날짜 백업(최신 먼저), 그다음 되살리기 전 보관(최신 먼저) */
  sources: { from: string; files: BackupFileInfo[] }[]
  /** 지금 데이터 폴더의 기록 파일 */
  current: BackupFileInfo[]
  request: RestoreRequest | null
  /** 지금 예약할 수 없는 까닭 (옮기는 중·끊긴 작업 기록 …) */
  blocked: string | null
}

/** 사람 종류 (한글 이름을 고칠 수 있는 것) */
export type PersonKind = 'actress' | 'actor' | 'director'

/** 사용자가 고친 한글 이름. 열쇠는 "actress:123" */
export type NameOverrides = Record<string, string>

export type TranslateServerState = 'off' | 'starting' | 'ready' | 'error'

export interface TranslateStatus {
  enabled: boolean
  server: TranslateServerState
  /** 번역해 둔 제목 수 */
  count: number
  /** 최근 1분 번역 속도 (제목/초) */
  rate: number
  /** 화면에서 요청해 번역 중이거나 기다리는 제목 수 */
  pending: number
  /** "내 영상" 작품: 제목이 있는 작품 수와 아직 번역하지 않은 수. paused: "지금 끄기"로 앱을 다시 켤 때까지 쉼 */
  owned: { total: number; left: number; paused: boolean }
  /** 팔로우한 배우의 작품: 제목이 있는 작품 수와 아직 번역하지 않은 수 ("지금 끄기"로 쉬는 것은 owned.paused) */
  followed: { total: number; left: number }
  /** 지금 상태 설명 또는 오류 */
  message: string
  /** 번역 도구 위치 (없으면 null) */
  model: string | null
  /** 자막 만들기(AutoSubtitle)가 그래픽 카드를 쓰는 중이라 번역을 쉼 (message에 이유) */
  held?: boolean
}

export interface TitleKo {
  code: string
  ko: string | null
}

// ---------- 팔로우 (배우·시리즈·감독·레이블) ----------

/** 팔로우할 수 있는 것 */
export type FollowKind = 'actress' | 'series' | 'director' | 'label'
/** FollowKind 전부. 종류는 main에서 SQL 조건을 고르므로, 화면이 보낸 값은 이 목록에 있는지 확인한 뒤에 쓴다 */
export const FOLLOW_KINDS: readonly FollowKind[] = ['actress', 'series', 'director', 'label']

/** data\follows.json에 남기는 팔로우 하나 (종류는 파일 안의 목록으로 정한다) */
export interface FollowEntry {
  /** 배우·시리즈·감독·레이블 번호 (r18.dev 번호라 새 데이터를 받아도 같다) */
  id: number
  /** 팔로우할 때의 이름 (작품 데이터에서 빠져도 목록에 보이게) */
  name: string
  followedAt: number
  /** 이날(일본 날짜)까지 발매된 작품은 확인함 */
  seenDate: string
  /** 확인할 때 이미 있던 발매 예정 작품 (작품 번호는 데이터마다 바뀌므로 품번으로) */
  seenCodes: string[]
}

export interface FollowInfo {
  kind: FollowKind
  id: number
  name: string
  /** 자동 한글 이름 (사람이면 한글 이름: 고친 이름은 화면이 덮어쓴다. 시리즈면 번역한 이름) */
  ko: string | null
  image: string | null
  works: number
  followedAt: number
  /** 확인한 뒤로 들어온 작품 수 (같은 작품의 다른 판은 따로 세지 않는다) */
  fresh: number
  /** 작품 데이터에 없음 */
  missing: boolean
}

export interface FollowStatus {
  list: FollowInfo[]
  /** 새 작품 수 (두 팔로우에 함께 걸린 작품은 한 번) */
  fresh: number
}

/** 팔로우 하나의 새 작품 (발매일 최신 순). kind가 없으면 배우 */
export interface FollowNews {
  kind?: FollowKind
  id: number
  items: WorkSummary[]
}

// ---- 용어 변경 영향 미리보기 (설정 › 내 용어집) ----

/** 이 원문이 원제에 들어간, 이미 번역해 둔 작품 하나. manual: 직접 고친 한글 제목 ("다시 번역"하면 바뀐다) */
export interface TermImpactWork {
  id: number
  code: string
  titleJa: string
  ko: string
  manual: boolean
}

/** 원문 하나의 영향: 기존 번역 total편(그중 직접 고친 것 manual편), works는 앞의 몇 편 */
export interface TermImpact {
  ja: string
  total: number
  manual: number
  works: TermImpactWork[]
}

// ---- 관심 작품 정보 변경 (작품 데이터를 새로 받을 때, 팔로우 새 작품과 따로) ----

/** 견주는 칸. removed: 새 데이터에서 그 품번이 빠짐 */
export type WatchField = 'date' | 'title' | 'runtime' | 'actresses' | 'series' | 'label' | 'directors' | 'removed'
/** 관심 작품인 까닭: 보관함(즐겨찾기·확인·메모) · 내 영상 · 팔로우 대상(최근·발매 예정 작품) */
export type WatchWhy = 'library' | 'owned' | 'follow'

/** 바뀐 칸 하나. filled: 비어 있던 것이 채워짐(배우는 예전 배우가 모두 남고 더해짐). 값은 보일 글 (없으면 null) */
export interface WatchChange {
  field: WatchField
  filled: boolean
  before: string | null
  after: string | null
}

export interface WatchWork {
  code: string
  /** 새 데이터의 원제 (빠진 작품은 예전 원제) */
  title: string | null
  why: WatchWhy[]
  changes: WatchChange[]
}

/** 마지막 업데이트에서 바뀐 관심 작품. 업데이트가 실패하면 바꾸지 않는다 */
export interface WatchReport {
  /** 견준 때 */
  at: number
  fromDump: string | null
  toDump: string | null
  /** 견준 관심 작품 수 */
  watched: number
  works: WatchWork[]
  /** 소유자가 확인함 */
  seen: boolean
}
