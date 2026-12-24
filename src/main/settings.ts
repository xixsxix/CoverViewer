import { cleanCodeUrls } from '@shared/codeUrl'
import { PUBLIC_EDITION } from '@shared/edition'
import { cleanHide, DEFAULT_HIDE } from '@shared/hideRules'
import { MAX_MOVE_FAVORITES, SIMILAR_MODES, SIMILAR_ORDERS, SIMILAR_PANEL_WIDTH, type MoveFavorite, type SearchDefaults, type Settings } from '@shared/types'
import { oneOf } from './ipc/args'
import { JsonStore } from './jsonStore'
import { cleanBoostFactors, cleanTasteConditions, isTasteKey } from '@shared/taste'
export { isTasteKey } from '@shared/taste'
import { cleanDir } from './videos/move'

export const DEFAULT_HIDE_SHORTCUT = 'Ctrl+Alt+H'
export const SETTINGS_VERSION = 1

export function defaultSettings(saveDir: string): Settings {
  return {
    settingsVersion: SETTINGS_VERSION,
    perPage: 48,
    hide: DEFAULT_HIDE,
    searchDefaults: { filters: { hideChecked: false, hideViewed: false, upcoming: false }, exclude: [] },
    cardSize: 'medium',
    coverMode: 'front',
    // 번역이 없으면 일본어 원제를 보여 준다
    titleLang: 'ko',
    genreKorean: true,
    nameKorean: true,
    // 공개 배포판은 번역 도구·모델을 넣지 않으므로 기본 끔 (받는 사람이 준비한 뒤 켠다)
    translateEnabled: !PUBLIC_EDITION,
    translateOwned: true,
    translateFollowed: true,
    // 화면 한 번에 보이는 카드(12~20개)를 한꺼번에 번역할 만큼 (32개는 그래픽 메모리를 1GB쯤 더 쓴다)
    translateSlots: 16,
    translateIdleMin: 3,
    blurThumbs: false,
    autoCheckData: true,
    clipboardWatch: true,
    codeUrls: [],
    // ShowCover 기본값과 같다
    probeConcurrency: 4,
    probeCandidates: 3,
    probeTimeout: 2500,
    probeBudget: 30_000,
    cacheLimitGB: 5,
    saveDir,
    moveFavorites: [],
    hideShortcut: DEFAULT_HIDE_SHORTCUT,
    lockOnHide: true,
    lockAfterMin: 0,
    pinEnabled: false,
    proxy: '',
    similarMode: 'all',
    similarOrder: 'score',
    similarPanel: false,
    similarPanelWidth: SIMILAR_PANEL_WIDTH.default,
    tasteMuted: [],
    tasteHidden: [],
    tasteBoosted: [],
    tasteBoostFactors: {},
    torrentDir: '',
    torrentTaste: false,
    potplayerRead: true,
    potplayerPath: '',
    ratingAfterPlay: true,
    qbitConfirm: true,
    autoSubtitleDir: '',
  }
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

/** 프록시 주소는 "scheme://host:port" 또는 "host:port"만 받는다. */
function cleanProxy(v: unknown): string {
  if (typeof v !== 'string') return ''
  const s = v.trim()
  if (!s) return ''
  return /^((https?|socks[45]?):\/\/)?[\w.-]+:\d{1,5}$/i.test(s) ? s : ''
}

/** 검색 기본값: 필터는 아는 것만, 늘 빼는 장르는 번호가 있는 것만 (같은 번호는 하나, 50개까지) */
export function cleanSearchDefaults(v: unknown): SearchDefaults {
  const r = (v && typeof v === 'object' ? v : {}) as { filters?: Record<string, unknown>; exclude?: unknown }
  const f = r.filters && typeof r.filters === 'object' ? r.filters : {}
  const seen = new Set<number>()
  const exclude: SearchDefaults['exclude'] = []
  for (const e of Array.isArray(r.exclude) ? r.exclude : []) {
    const id = Number((e as { id?: unknown })?.id)
    const name = (e as { name?: unknown })?.name
    if (!Number.isSafeInteger(id) || id <= 0 || typeof name !== 'string' || !name.trim() || seen.has(id)) continue
    seen.add(id)
    exclude.push({ id, name: name.trim().slice(0, 100) })
  }
  return {
    filters: {
      hideChecked: f.hideChecked === true,
      hideViewed: f.hideViewed === true,
      upcoming: f.upcoming === true,
      ...(f.allEditions === true ? { allEditions: true } : {}),
      ...(f.owned === 'have' || f.owned === 'lack' ? { owned: f.owned } : {}),
    },
    exclude: exclude.slice(0, 50),
  }
}

/**
 * 옮기기 창의 자주 쓰는 폴더: 화면이 보낸 값을 다시 확인한다. 영상 폴더 번호·경로·이름은 글자만. 경로는 옮기기가 옮길 곳을 다듬는
 * 것과 같은 규칙(move/target.ts의 cleanDir: '.'·'..'·윈도우가 받지 않는 글자와 이름·너무 깊거나 긴 것은 안 됨)을 통과한 것만 \로 다시 이어 남긴다
 * (영상 폴더 밖을 가리키지 못하게). 같은 곳(경로 대소문자 무시)은 하나만, 최대 MAX_MOVE_FAVORITES개.
 * 그 폴더로 옮길 수 있는지(등록·연결·훑지 않음·DVD·연결 폴더)는 옮기기 계획과 실행 때 main이 다시 본다 (videos/move/target.ts).
 */
export function cleanMoveFavorites(v: unknown[]): MoveFavorite[] {
  const out: MoveFavorite[] = []
  for (const x of v) {
    if (!x || typeof x !== 'object') continue
    const r = x as Record<string, unknown>
    if (typeof r.root !== 'string' || typeof r.dir !== 'string' || r.dir.length > 1000) continue
    const root = r.root.trim()
    if (!root || root.length > 100) continue
    let dir: string
    try {
      dir = cleanDir(r.dir).split(/[\\/]/).filter(Boolean).join('\\')
    } catch {
      continue
    }
    if (out.some((f) => f.root === root && f.dir.toLowerCase() === dir.toLowerCase())) continue
    out.push({ root, dir, label: typeof r.label === 'string' ? r.label.slice(0, 200) : '' })
    if (out.length >= MAX_MOVE_FAVORITES) break
  }
  return out
}

/** 저장된 값과 기본값을 합치고 범위를 벗어난 값은 바로잡는다. */
export function sanitizeSettings(raw: unknown, d: Settings): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Settings, unknown>>
  return {
    settingsVersion: SETTINGS_VERSION,
    perPage: clampInt(r.perPage, 12, 200, d.perPage),
    hide: cleanHide(r.hide, d.hide),
    searchDefaults: r.searchDefaults === undefined ? d.searchDefaults : cleanSearchDefaults(r.searchDefaults),
    cardSize: oneOf(r.cardSize, ['small', 'medium', 'large'] as const, d.cardSize),
    coverMode: oneOf(r.coverMode, ['front', 'full'] as const, d.coverMode),
    titleLang: oneOf(r.titleLang, ['ja', 'en', 'ko'] as const, d.titleLang),
    genreKorean: bool(r.genreKorean, d.genreKorean),
    nameKorean: bool(r.nameKorean, d.nameKorean),
    translateEnabled: bool(r.translateEnabled, d.translateEnabled),
    translateOwned: bool(r.translateOwned, d.translateOwned),
    translateFollowed: bool(r.translateFollowed, d.translateFollowed),
    translateSlots: clampInt(r.translateSlots, 1, 64, d.translateSlots),
    translateIdleMin: clampInt(r.translateIdleMin, 1, 60, d.translateIdleMin),
    blurThumbs: bool(r.blurThumbs, d.blurThumbs),
    autoCheckData: bool(r.autoCheckData, d.autoCheckData),
    clipboardWatch: bool(r.clipboardWatch, d.clipboardWatch),
    codeUrls: r.codeUrls === undefined ? d.codeUrls : cleanCodeUrls(r.codeUrls),
    probeConcurrency: clampInt(r.probeConcurrency, 1, 6, d.probeConcurrency),
    probeCandidates: clampInt(r.probeCandidates, 1, 3, d.probeCandidates),
    probeTimeout: clampInt(r.probeTimeout, 1000, 10_000, d.probeTimeout),
    probeBudget: clampInt(r.probeBudget, 5000, 60_000, d.probeBudget),
    cacheLimitGB: clampInt(r.cacheLimitGB, 1, 100, d.cacheLimitGB),
    saveDir: typeof r.saveDir === 'string' && r.saveDir ? r.saveDir : d.saveDir,
    moveFavorites: Array.isArray(r.moveFavorites) ? cleanMoveFavorites(r.moveFavorites) : d.moveFavorites,
    hideShortcut: typeof r.hideShortcut === 'string' ? r.hideShortcut.trim().slice(0, 60) : d.hideShortcut,
    lockOnHide: bool(r.lockOnHide, d.lockOnHide),
    lockAfterMin: clampInt(r.lockAfterMin, 0, 240, d.lockAfterMin),
    pinEnabled: bool(r.pinEnabled, d.pinEnabled),
    proxy: r.proxy === undefined ? d.proxy : cleanProxy(r.proxy),
    similarMode: oneOf(r.similarMode, SIMILAR_MODES, d.similarMode),
    similarOrder: oneOf(r.similarOrder, SIMILAR_ORDERS, d.similarOrder),
    similarPanel: bool(r.similarPanel, d.similarPanel),
    similarPanelWidth: clampInt(r.similarPanelWidth, SIMILAR_PANEL_WIDTH.min, SIMILAR_PANEL_WIDTH.max, d.similarPanelWidth),
    tasteMuted: Array.isArray(r.tasteMuted) ? [...new Set(r.tasteMuted.filter(isTasteKey))].slice(0, 500) : d.tasteMuted,
    tasteHidden: r.tasteHidden === undefined ? d.tasteHidden : cleanTasteConditions(r.tasteHidden, 100),
    tasteBoosted: Array.isArray(r.tasteBoosted) ? [...new Set(r.tasteBoosted.filter(isTasteKey))].slice(0, 500) : d.tasteBoosted,
    tasteBoostFactors: r.tasteBoostFactors === undefined ? d.tasteBoostFactors : cleanBoostFactors(r.tasteBoostFactors),
    torrentDir: typeof r.torrentDir === 'string' ? r.torrentDir.trim().slice(0, 4096) : d.torrentDir,
    torrentTaste: bool(r.torrentTaste, d.torrentTaste),
    potplayerRead: bool(r.potplayerRead, d.potplayerRead),
    potplayerPath: typeof r.potplayerPath === 'string' ? r.potplayerPath.trim().slice(0, 4096) : d.potplayerPath,
    ratingAfterPlay: bool(r.ratingAfterPlay, d.ratingAfterPlay),
    qbitConfirm: bool(r.qbitConfirm, d.qbitConfirm),
    autoSubtitleDir: typeof r.autoSubtitleDir === 'string' ? r.autoSubtitleDir.trim().slice(0, 500) : d.autoSubtitleDir,
  }
}

export function createSettingsStore(file: string, saveDir: string): JsonStore<Settings> {
  return new JsonStore(file, defaultSettings(saveDir), sanitizeSettings)
}
