// PotPlayer에서 바로 연 재생 (potplayer.ts): reg export 글 읽기, 지난번 목록과 견주기, 내 영상 파일과 짝짓기, 앱이 연 재생과 합치기.
// 진짜 레지스트리·reg.exe·PotPlayer는 쓰지 않는다. 목록 글은 2026-10-12 실제 reg export 결과의 모양을 본뜬 가짜다 (경로 글자만 보는 순수 시험이라
// Windows 모양 경로를 글자로 쓴다. 파일을 만드는 시험은 tests/.tmp의 가짜 파일과 path.join 경로만 쓴다).
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { DedupeEntry, MoveEntry, PlayEntry, RenameEntry, VideoFile } from '@shared/videoTypes'
import { JsonStore } from '../../src/main/jsonStore'
import { defaultSettings, sanitizeSettings } from '../../src/main/settings'
import type { PlayLogEntry } from '../../src/main/videos/plays'
import {
  appMoves,
  cleanPotState,
  EMPTY_POT,
  mergePlayed,
  mergePlayLog,
  ownedFinder,
  parseRememberFiles,
  PENDING_MS,
  potFileKey,
  PotPlayerHistory,
  POT_READ_GAP_MS,
  readRememberFiles,
  REMEMBER_KEY,
  SAME_VIEWING_MS,
  syncPotPlayer,
  touchedPaths,
  type PotPlayerState,
  type RememberEntry,
} from '../../src/main/videos/potplayer'
import { neverPlayedCount, type RewatchRow } from '../../src/renderer/src/picksView'
import { playedLabel } from '../../src/renderer/src/videoFormat'
import { cleanTmp, tmpDir } from './tmp'
import { makeCatalog, makeService, touch } from './videoFixture'

afterAll(cleanTmp)

const HOUR = 3600_000
const T0 = 1_791_000_000_000

/** reg export와 같은 모양의 글 (\와 "는 앞에 \, 줄은 CRLF, 앞에 BOM). values: [번호, 값] (값 null은 빈 값) */
function regText(values: [number, string | null][], extra = ''): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  const lines = ['Windows Registry Editor Version 5.00', '', '[HKEY_CURRENT_USER\\Software\\Daum\\PotPlayer64\\RememberFiles]']
  for (const [i, v] of values) lines.push(`"${i}"="${esc(v ?? '')}"`)
  return '\uFEFF' + [...lines, '', extra].join('\r\n')
}

const video = (over: Partial<VideoFile> = {}): VideoFile => ({
  id: 'v1',
  root: 'r1',
  rel: 'site800.com@SSIS-001.mp4',
  name: 'site800.com@SSIS-001.mp4',
  dir: '',
  size: 8,
  mtime: 0,
  kind: 'catalog',
  code: 'SSIS-001',
  how: 'name',
  part: null,
  subs: 0,
  dvd: false,
  review: null,
  ...over,
})

describe('PotPlayer 목록 글 읽기 (reg export)', () => {
  it('번호 순서로 위치·경로를 꺼낸다: 역슬래시·따옴표 풀기, 이모지·U+2028, 빈 값·주소·글이 아닌 값·다른 키는 건너뜀', () => {
    const text = regText(
      [
        [1, '656142=C:\\Users\\me\\바탕 화면\\새 폴더 (2)\\site800.com@PRED-883.mp4'],
        [0, '0=C:\\Users\\me\\바탕 화면\\새 폴더 (2)\\site800.com@PRED-876.mp4'],
        [2, '813986=D:\\🌙초승\\最初は…さんのプライベートSNS "따옴표".mp4'],
        [3, '981471=E:\\배우\\줄\u2028바꿈 기호.mp4'],
        [4, '120=https://example.invalid/a.mp4'],
        [5, '이상한 값'],
        [10, '2639430=E:\\D드라이브\\사자나미 아야\\[Abc.la]pred-059ㅁㅁ.mp4'],
        [11, null],
      ],
      ['[HKEY_CURRENT_USER\\Software\\Daum\\PotPlayer64\\RememberFiles\\Sub]', '"12"="5=E:\\\\다른 키.mp4"', '"13"=dword:00000001'].join('\r\n'),
    )
    expect(parseRememberFiles(text)).toEqual([
      { pos: 0, path: 'C:\\Users\\me\\바탕 화면\\새 폴더 (2)\\site800.com@PRED-876.mp4' },
      { pos: 656142, path: 'C:\\Users\\me\\바탕 화면\\새 폴더 (2)\\site800.com@PRED-883.mp4' },
      { pos: 813986, path: 'D:\\🌙초승\\最初は…さんのプライベートSNS "따옴표".mp4' },
      { pos: 981471, path: 'E:\\배우\\줄\u2028바꿈 기호.mp4' },
      { pos: 2639430, path: 'E:\\D드라이브\\사자나미 아야\\[Abc.la]pred-059ㅁㅁ.mp4' },
    ])
  })

  it('그 키의 머리글이 없으면 null, 비어 있으면 빈 목록', () => {
    expect(parseRememberFiles('Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\Other]\r\n"0"="1=C:\\\\a.mp4"\r\n')).toBeNull()
    expect(parseRememberFiles('')).toBeNull()
    expect(parseRememberFiles(regText([[0, null]]))).toEqual([])
  })
})

describe('내 영상 파일과 짝짓기', () => {
  it('경로는 대소문자·이름의 평점 표시(ㅁ)를 무시한다', () => {
    expect(potFileKey('E:\\배우\\[Abc.la]PRED-059ㅁㅁ.mp4')).toBe(potFileKey('e:\\배우\\[abc.la]pred-059.MP4'))
    expect(potFileKey('E:\\a\\..\\b\\EBWH-054 ㅁㅁ.mp4')).toBe(potFileKey('E:\\b\\EBWH-054.mp4'))
    expect(potFileKey('E:\\a\\x.mp4')).not.toBe(potFileKey('E:\\b\\x.mp4'))
  })

  it('등록한 경로와 지금 경로(드라이브 문자가 바뀜) 둘 다로 찾고, DVD 항목은 짝짓지 않는다', () => {
    const a = video({ id: 'a', rel: '배우\\[Abc.la]pred-059ㅁㅁㅁ.mp4', name: '[Abc.la]pred-059ㅁㅁㅁ.mp4', code: 'PRED-059' })
    const dvd = video({ id: 'd', rel: 'DVD작품', name: 'DVD작품', dvd: true })
    const find = ownedFinder([{ id: 'r1', path: 'E:\\D드라이브', current: 'F:\\D드라이브' }], { r1: [a, dvd] })
    expect(find('E:\\D드라이브\\배우\\[Abc.la]pred-059ㅁㅁ.mp4')).toBe(a)
    expect(find('f:\\d드라이브\\배우\\[abc.la]PRED-059.mp4')).toBe(a)
    expect(find('E:\\D드라이브\\DVD작품')).toBeNull()
    expect(find('E:\\다른 폴더\\[Abc.la]pred-059.mp4')).toBeNull()
  })

  // 앱이 옮긴 파일: PotPlayer 목록에는 옛 경로가 남는다
  const mv = (from: [string, string], to: [string, string], at: number, over: Partial<MoveEntry> = {}): MoveEntry => ({
    id: `m${at}`,
    batch: 'b',
    at,
    code: null,
    from,
    to,
    subs: [],
    copied: false,
    size: 8,
    mtime: 0,
    undone: false,
    ...over,
  })
  const ren = (root: string, from: string, to: string, at: number, over: Partial<RenameEntry> = {}): RenameEntry => ({
    id: `r${at}`,
    root,
    from,
    to,
    subs: [],
    at,
    undone: false,
    ...over,
  })
  const dd = (from: [string, string], to: [string, string], at: number, over: Partial<DedupeEntry> = {}): DedupeEntry => ({
    id: `d${at}`,
    at,
    code: null,
    from,
    to,
    subs: [],
    trashed: [],
    copied: false,
    undone: false,
    ...over,
  })
  const ROOTS = [
    { id: 'r1', path: 'E:\\받음', current: 'F:\\받음' },
    { id: 'r2', path: 'G:\\', current: 'G:\\' },
  ]

  it('옮긴 기록 모으기: 옮기기·이름 바꾸기(영상 폴더 붙임)·중복 정리, 되돌린 것은 뺀다', () => {
    expect(
      appMoves({
        moves: [mv(['r1', 'a.mp4'], ['r2', 'a.mp4'], 1), mv(['r1', 'b.mp4'], ['r2', 'b.mp4'], 2, { undone: true })],
        renames: [ren('r1', 'c.mp4', 'C-001.mp4', 3), ren('r1', 'd.mp4', 'D-001.mp4', 4, { undone: true })],
        dedupes: [dd(['r1', 'e.mp4'], ['r2', 'e.mp4'], 5), dd(['r1', 'f.mp4'], ['r2', 'f.mp4'], 6, { undone: true })],
      }),
    ).toEqual([
      { from: ['r1', 'a.mp4'], to: ['r2', 'a.mp4'], at: 1 },
      { from: ['r1', 'c.mp4'], to: ['r1', 'C-001.mp4'], at: 3 },
      { from: ['r1', 'e.mp4'], to: ['r2', 'e.mp4'], at: 5 },
    ])
  })

  it('옛 경로는 옮긴 기록을 시각 순으로 이어 따라가 지금 파일과 짝짓는다 (이름 바꾸기 → 다른 영상 폴더로 옮기기 → 평점, 대소문자·ㅁ 무시)', () => {
    const f = video({ id: 'f', root: 'r2', rel: '배우\\[Abc.la]SSIS-001ㅁㅁ.mp4', name: '[Abc.la]SSIS-001ㅁㅁ.mp4' })
    const moves = appMoves({
      // 기록 순서는 섞여 있어도 시각 순으로 따라간다
      moves: [mv(['r1', '다운\\[Abc.la]SSIS-001.mp4'], ['r2', '배우\\[Abc.la]SSIS-001.mp4'], 20)],
      renames: [
        ren('r2', '배우\\[Abc.la]SSIS-001.mp4', '배우\\[Abc.la]SSIS-001ㅁㅁ.mp4', 30, { kind: 'rating' }),
        ren('r1', '다운\\[Abc.la]ssis001.mp4', '다운\\[Abc.la]SSIS-001.mp4', 10),
      ],
      dedupes: [],
    })
    const find = ownedFinder(ROOTS, { r2: [f] }, moves)
    // 처음 이름, 이름 바꾼 뒤 (등록한 경로·드라이브 문자가 바뀐 지금 경로 모두), 옮긴 뒤 평점만 다른 이름
    expect(find('E:\\받음\\다운\\[Abc.la]ssis001.mp4')).toBe(f)
    expect(find('f:\\받음\\다운\\[ABC.LA]SSIS001.MP4')).toBe(f)
    expect(find('F:\\받음\\다운\\[Abc.la]SSIS-001ㅁ.mp4')).toBe(f)
    expect(find('G:\\배우\\[Abc.la]SSIS-001.mp4')).toBe(f)
    // 기록이 없는 경로·영상 폴더 밖·옮긴 곳에 파일이 없는 것은 짝짓지 않는다
    expect(find('E:\\받음\\다운\\다른.mp4')).toBeNull()
    expect(find('H:\\다운\\[Abc.la]ssis001.mp4')).toBeNull()
    expect(ownedFinder(ROOTS, { r2: [] }, moves)('E:\\받음\\다운\\[Abc.la]ssis001.mp4')).toBeNull()
    // 옮긴 기록을 넘기지 않으면 예전처럼 그 경로만 본다
    expect(ownedFinder(ROOTS, { r2: [f] })('E:\\받음\\다운\\[Abc.la]ssis001.mp4')).toBeNull()
  })

  it('되돌린 기록은 따르지 않고, 옮겼다가 다시 제자리로 옮긴 것·중복 정리의 남긴 파일도 따라간다', () => {
    const back = video({ id: 'b', root: 'r1', rel: 'a\\IPX-997.mp4', name: 'IPX-997.mp4', code: 'IPX-997' })
    const kept = video({ id: 'k', root: 'r2', rel: '정리\\MIUM-001.mp4', name: 'MIUM-001.mp4', code: 'MIUM-001' })
    const undone = video({ id: 'u', root: 'r1', rel: 'x\\ABP-721.mp4', name: 'ABP-721.mp4', code: 'ABP-721' })
    const moves = appMoves({
      moves: [
        // a → b → a (되돌리기가 아니라 다시 옮김): 끝없이 돌지 않고 지금 자리 a
        mv(['r1', 'a\\IPX-997.mp4'], ['r1', 'b\\IPX-997.mp4'], 1),
        mv(['r1', 'b\\IPX-997.mp4'], ['r1', 'a\\IPX-997.mp4'], 2),
        // 되돌린 옮기기: 파일은 원래 자리 x에 있다
        mv(['r1', 'x\\ABP-721.mp4'], ['r2', 'y\\ABP-721.mp4'], 3, { undone: true }),
      ],
      renames: [],
      dedupes: [dd(['r1', '받는 중\\mium-001.mp4'], ['r2', '정리\\MIUM-001.mp4'], 4)],
    })
    const find = ownedFinder(ROOTS, { r1: [back, undone], r2: [kept] }, moves)
    expect(find('E:\\받음\\b\\IPX-997.mp4')).toBe(back)
    expect(find('E:\\받음\\a\\IPX-997.mp4')).toBe(back)
    expect(find('E:\\받음\\받는 중\\MIUM-001.mp4')).toBe(kept)
    expect(find('E:\\받음\\x\\ABP-721.mp4')).toBe(undone)
    expect(find('G:\\y\\ABP-721.mp4')).toBeNull()
  })

  it('중복 정리에서 휴지통으로 보낸 사본의 경로도 남긴 파일로 잇는다 (자막은 빼고, 되돌린 정리는 제외, 남긴 파일을 그 뒤에 옮긴 것도 따라감)', () => {
    const kept = video({ id: 'k', root: 'r2', rel: '배우\\SSIS-002.mp4', name: 'SSIS-002.mp4', code: 'SSIS-002' })
    const other = video({ id: 'o', root: 'r2', rel: 'IPX-100.mp4', name: 'IPX-100.mp4', code: 'IPX-100' })
    const state = {
      moves: [mv(['r2', '정리\\SSIS-002.mp4'], ['r2', '배우\\SSIS-002.mp4'], 9)],
      renames: [],
      dedupes: [
        dd(['r1', 'a\\SSIS-002.mp4'], ['r2', '정리\\SSIS-002.mp4'], 5, {
          trashed: ['F:\\받음\\b\\SSIS-002 1080p.mkv', 'F:\\받음\\b\\SSIS-002 1080p.ko.srt', 'G:\\옛\\ssis-002ㅁ.mp4'],
        }),
        dd(['r1', 'c\\IPX-100.mp4'], ['r2', 'IPX-100.mp4'], 6, { trashed: ['E:\\받음\\c\\IPX-100 (2).mp4'], undone: true }),
      ],
    }
    expect(appMoves(state).filter((m) => typeof m.from === 'string')).toEqual([
      { from: 'F:\\받음\\b\\SSIS-002 1080p.mkv', to: ['r2', '정리\\SSIS-002.mp4'], at: 5 },
      { from: 'G:\\옛\\ssis-002ㅁ.mp4', to: ['r2', '정리\\SSIS-002.mp4'], at: 5 },
    ])
    const find = ownedFinder(ROOTS, { r2: [kept, other] }, appMoves(state))
    // 휴지통 기록은 그때의 드라이브 문자(F:)지만 등록한 경로(E:)로 열었던 것도 잇는다. 대소문자·평점 무시
    expect(find('E:\\받음\\b\\SSIS-002 1080p.mkv')).toBe(kept)
    expect(find('f:\\받음\\B\\ssis-002 1080P.MKV')).toBe(kept)
    expect(find('G:\\옛\\SSIS-002.mp4')).toBe(kept)
    // 남긴 파일의 원래 경로도 (이미 되던 것)
    expect(find('E:\\받음\\a\\SSIS-002.mp4')).toBe(kept)
    // 되돌린 정리의 사본은 잇지 않는다 (휴지통에서 되살렸을 수 있다)
    expect(find('E:\\받음\\c\\IPX-100 (2).mp4')).toBeNull()
    // 영상 폴더 밖의 사본 경로는 자리를 몰라 잇지 않는다
    expect(ownedFinder(ROOTS, { r2: [kept] }, [{ from: 'H:\\밖\\SSIS-002.mp4', to: ['r2', '배우\\SSIS-002.mp4'], at: 1 }])('H:\\밖\\SSIS-002.mp4')).toBeNull()
  })
})

describe('지난번 목록과 견주기', () => {
  const L = (...ps: [string, number][]) => ps
  it('새로 들어온 것·뒤로 옮겨진 것(다시 엶)은 본 것, 재생 위치만 바뀐 것은 posOnly, 앞에서 빠진 것은 세지 않는다', () => {
    const prev = L(['a', 0], ['b', 10], ['c', 20], ['d', 30])
    expect(touchedPaths(prev, prev)).toEqual([])
    // 길이 제한으로 a가 빠지고 e가 새로 들어옴
    expect(touchedPaths(prev, L(['b', 10], ['c', 20], ['d', 30], ['e', 5]))).toEqual([{ path: 'e', posOnly: false }])
    // b를 다시 열어 끝으로 옮겨짐 (위치도 바뀜)
    expect(touchedPaths(prev, L(['a', 0], ['c', 20], ['d', 30], ['b', 99]))).toEqual([{ path: 'b', posOnly: false }])
    // a·b를 차례로 다시 엶
    expect(touchedPaths(prev, L(['c', 20], ['d', 30], ['a', 1], ['b', 2]))).toEqual([
      { path: 'a', posOnly: false },
      { path: 'b', posOnly: false },
    ])
    // 자리는 그대로, 위치만 바뀜
    expect(touchedPaths(prev, L(['a', 0], ['b', 10], ['c', 20], ['d', 77]))).toEqual([{ path: 'd', posOnly: true }])
    // 처음 읽음
    expect(touchedPaths([], L(['a', 0]))).toEqual([{ path: 'a', posOnly: false }])
  })
})

describe('기록 맞추기 (syncPotPlayer)', () => {
  const ssis = video({ id: 's', rel: 'SSIS-001.mp4', name: 'SSIS-001.mp4', code: 'SSIS-001' })
  const part1 = video({ id: 'p1', rel: 'ABP-721 cd1.mp4', name: 'ABP-721 cd1.mp4', code: 'ABP-721', part: 1 })
  const part2 = video({ id: 'p2', rel: 'ABP-721 cd2.mp4', name: 'ABP-721 cd2.mp4', code: 'ABP-721', part: 2 })
  const clip = video({ id: 'c', rel: 'Random Clip.mp4', name: 'Random Clip.mp4', kind: 'none', code: null, size: 9 })
  const ipx = video({ id: 'i', rel: 'IPX-997ㅁㅁ.mp4', name: 'IPX-997ㅁㅁ.mp4', code: 'IPX-997' })
  const ROOT = 'E:\\영상'
  const at = (f: VideoFile) => `${ROOT}\\${f.rel}`
  const finder = () => ownedFinder([{ id: 'r1', path: ROOT, current: ROOT }], { r1: [ssis, part1, part2, clip, ipx] })
  const appPlay = (when: number, key: string): PlayLogEntry => ({ kind: 'play', at: when, key, code: key, name: key, size: 8, root: 'r1' })
  const run = (s: PotPlayerState, list: [string, number][], now: number, app: { played?: Record<string, PlayEntry>; log?: PlayLogEntry[] } = {}) =>
    syncPotPlayer(
      s,
      list.map(([p, pos]): RememberEntry => ({ path: p, pos })),
      { now, finder, appPlayed: app.played ?? {}, appLog: app.log ?? [] },
    )

  it('처음 읽을 때: 목록에 있는 내 영상 중 앱의 재생 기록이 없는 것만 날짜를 모르는 재생 한 번 (분할 파일은 작품 하나)', () => {
    const r = run(
      EMPTY_POT,
      [
        [at(ssis), 0],
        [at(part1), 5],
        [at(part2), 6],
        ['C:\\내 영상 아님\\x.mp4', 7],
        [at(ipx).replace('ㅁㅁ', 'ㅁ'), 8],
      ],
      T0,
      { played: { 'SSIS-001': { at: T0 - HOUR, count: 1 } } },
    )
    expect(r.changed).toBe(true)
    expect(r.added).toBe(2)
    expect(r.state.since).toBe(T0)
    expect(r.state.played).toEqual({ 'ABP-721': { at: 0, count: 1 }, 'IPX-997': { at: 0, count: 1 } })
    expect(r.state.log).toEqual([])
    expect(r.state.list.map(([p]) => p)).toEqual([at(ssis), at(part1), at(part2), 'c:\\내 영상 아님\\x.mp4', at(ipx).replace('ㅁㅁ', 'ㅁ')].map((p) => p.toLowerCase()))
  })

  it('그 뒤: 새로 연 것은 알아챈 때로 한 번, 앱이 그새 연 것은 앱 재생과 같은 것으로 본다', () => {
    const first = run(EMPTY_POT, [[at(ssis), 0]], T0).state
    // 같은 목록: 바뀐 것 없음 (저장하지 않는다)
    const same = run(first, [[at(ssis), 0]], T0 + HOUR)
    expect(same).toEqual({ state: first, changed: false, added: 0 })

    const t1 = T0 + 2 * HOUR
    const r = run(
      first,
      [
        [at(ssis), 0],
        [at(clip), 100],
        [at(ipx), 200],
        [at(part1), 1],
        [at(part2), 2],
      ],
      t1,
      { played: { 'IPX-997': { at: t1 - 60_000, count: 1 } }, log: [appPlay(t1 - 60_000, 'IPX-997')] },
    )
    expect(r.added).toBe(2)
    expect(r.state.played).toEqual({ 'SSIS-001': { at: 0, count: 1 }, 'file:random clip.mp4|9': { at: t1, count: 1 }, 'ABP-721': { at: t1, count: 1 } })
    expect(r.state.log).toEqual([
      { kind: 'play', at: t1, key: 'file:random clip.mp4|9', code: null, name: 'Random Clip.mp4', size: 9, root: 'r1', src: 'potplayer' },
      { kind: 'play', at: t1, key: 'ABP-721', code: 'ABP-721', name: 'ABP-721 cd1.mp4', size: 8, root: 'r1', src: 'potplayer' },
    ])
    expect(r.state.seen['IPX-997']).toBe(t1)

    // 앱이 연 그 재생은 다음에 PotPlayer 목록에서 다시 옮겨져도 한 번만 맞춘다 (그 뒤 다시 연 것은 센다)
    const t2 = t1 + HOUR
    const again = run(
      r.state,
      [
        [at(ssis), 0],
        [at(clip), 100],
        [at(part1), 1],
        [at(part2), 2],
        [at(ipx), 300],
      ],
      t2,
      { log: [appPlay(t1 - 60_000, 'IPX-997')] },
    )
    expect(again.added).toBe(1)
    expect(again.state.played['IPX-997']).toEqual({ at: t2, count: 1 })
  })

  it('재생 위치만 바뀐 것: 짝지은 지 6시간 안이면 같은 재생(보는 중), 지나면 다시 본 것', () => {
    const s0 = run(EMPTY_POT, [[at(ssis), 0]], T0).state
    const t1 = T0 + SAME_VIEWING_MS + HOUR
    const s1 = run(
      s0,
      [
        [at(ssis), 0],
        [at(clip), 10],
      ],
      t1,
    ).state
    const near = run(
      s1,
      [
        [at(ssis), 0],
        [at(clip), 5000],
      ],
      t1 + HOUR,
    )
    expect(near.added).toBe(0)
    expect(near.state.played['file:random clip.mp4|9']).toEqual({ at: t1, count: 1 })
    const later = t1 + SAME_VIEWING_MS + HOUR
    const far = run(
      near.state,
      [
        [at(ssis), 0],
        [at(clip), 7000],
      ],
      later,
    )
    expect(far.added).toBe(1)
    expect(far.state.played['file:random clip.mp4|9']).toEqual({ at: later, count: 2 })
    // 처음 읽은 지 오래된 것(SSIS-001)의 위치만 바뀌어도 다시 본 것이다
    const old = run(
      far.state,
      [
        [at(ssis), 50],
        [at(clip), 7000],
      ],
      later + HOUR,
    )
    expect(old.added).toBe(1)
    // (처음 읽을 때의 날짜 모르는 한 번 + 이번)
    expect(old.state.played['SSIS-001']).toEqual({ at: later + HOUR, count: 2 })
  })

  it('내 영상에서 아직 못 찾은 것은 남겨 두었다가 다음에 찾으면 알아챈 때로 세고, 3일이 지나면 버린다', () => {
    const s0 = run(EMPTY_POT, [], T0).state
    const newFile = video({ id: 'n', rel: 'MIUM-001.mp4', name: 'MIUM-001.mp4', code: 'MIUM-001' })
    const gone = 'E:\\영상\\사라진.mp4'
    const t1 = T0 + HOUR
    const s1 = run(
      s0,
      [
        [`${ROOT}\\${newFile.rel}`, 3],
        [gone, 4],
      ],
      t1,
    ).state
    expect(s1.pending).toEqual([
      [`${ROOT}\\${newFile.rel}`.toLowerCase(), t1],
      [gone.toLowerCase(), t1],
    ])
    // 훑기가 끝나 목록에 들어옴: 목록이 그대로여도 다시 찾는다
    const withNew = () => ownedFinder([{ id: 'r1', path: ROOT, current: ROOT }], { r1: [ssis, newFile] })
    const t2 = t1 + HOUR
    const r2 = syncPotPlayer(
      s1,
      [
        { path: `${ROOT}\\${newFile.rel}`, pos: 3 },
        { path: gone, pos: 4 },
      ],
      { now: t2, finder: withNew, appPlayed: {}, appLog: [] },
    )
    expect(r2.added).toBe(1)
    expect(r2.state.played['MIUM-001']).toEqual({ at: t1, count: 1 })
    expect(r2.state.log.map((e) => e.at)).toEqual([t1])
    expect(r2.state.pending).toEqual([[gone.toLowerCase(), t1]])
    // 3일 뒤: 버린다
    const r3 = syncPotPlayer(
      r2.state,
      [
        { path: `${ROOT}\\${newFile.rel}`, pos: 3 },
        { path: gone, pos: 4 },
      ],
      { now: t1 + PENDING_MS, finder: withNew, appPlayed: {}, appLog: [] },
    )
    expect(r3.state.pending).toEqual([])
    expect(r3.added).toBe(0)
  })
})

describe('앱이 연 재생 기록과 합치기', () => {
  it('횟수는 더하고 마지막 재생은 늦은 것. PotPlayer 기록이 없으면 앱 기록 그대로', () => {
    const app = { 'SSIS-001': { at: 5, count: 2 }, 'IPX-997': { at: 9, count: 1 } }
    expect(mergePlayed(app, {})).toBe(app)
    expect(mergePlayed(app, { 'SSIS-001': { at: 0, count: 1 }, 'IPX-997': { at: 20, count: 1 }, 'ABP-721': { at: 0, count: 1 } })).toEqual({
      'SSIS-001': { at: 5, count: 3 },
      'IPX-997': { at: 20, count: 2 },
      'ABP-721': { at: 0, count: 1 },
    })
  })

  it('재생 로그는 시각 순으로 섞는다 (같으면 앱 것 먼저)', () => {
    const e = (at: number, key: string): PlayLogEntry => ({ kind: 'play', at, key, code: key, name: key, size: 1, root: 'r' })
    const app = [e(1, 'a'), e(3, 'b'), e(5, 'c')]
    expect(mergePlayLog(app, [])).toBe(app)
    expect(mergePlayLog(app, [e(0, 'x'), e(3, 'y'), e(9, 'z')]).map((x) => (x.kind === 'play' ? x.key : ''))).toEqual(['x', 'a', 'b', 'y', 'c', 'z'])
  })

  it('화면 글: 날짜를 모르는 재생뿐이면 "재생함 (날짜 모름)", 다시 볼 것의 "재생 기록 없는 작품"에 세지 않는다', () => {
    expect(playedLabel({ at: 0, count: 1 })).toBe('재생함 (날짜 모름)')
    expect(playedLabel({ at: Date.now() - 3 * 24 * HOUR, count: 2 })).toBe('마지막 재생 3일 전 · 2번')
    const row = (code: string, at: number | null, plays: number): RewatchRow => ({ code, rating: 1, plays, at, score: 1, jitter: 0 })
    expect(neverPlayedCount([row('A', null, 0), row('B', 0, 1), row('C', 5, 1)])).toBe(1)
  })

  it('저장한 기록 읽기: 모양이 틀린 것은 버린다', () => {
    expect(cleanPotState(undefined)).toEqual(EMPTY_POT)
    expect(
      cleanPotState({
        since: 5,
        list: [['a', 1], ['b'], 3],
        played: { A: { at: 0, count: 1 }, B: { at: 1, count: 0 }, C: 'x' },
        log: [{ kind: 'play', at: 1, key: 'A', code: null, name: 'a', size: 1, root: 'r', src: 'potplayer' }, { kind: 'playlist', at: 2 }, null],
        seen: { A: 3, B: 'x' },
        pending: [['p', 2]],
      }),
    ).toEqual({
      since: 5,
      list: [['a', 1]],
      played: { A: { at: 0, count: 1 } },
      log: [{ kind: 'play', at: 1, key: 'A', code: null, name: 'a', size: 1, root: 'r', src: 'potplayer' }],
      seen: { A: 3 },
      pending: [['p', 2]],
    })
  })
})

describe('레지스트리 읽기 (가짜 reg.exe)', () => {
  it('Windows가 아니면 reg를 띄우지 않고 null', async () => {
    let called = false
    const r = await readRememberFiles(path.join(tmpDir('pot-read-'), 'x.reg'), {
      platform: 'linux',
      run: async () => {
        called = true
      },
    })
    expect(r).toBeNull()
    expect(called).toBe(false)
  })

  it('export 인수(이 키만, 덮어쓰기 묻지 않음)로 받은 UTF-16 글을 돌려주고 임시 파일은 지운다. 키가 없으면(끝 코드) null, 시간 초과는 예외', async () => {
    const dir = tmpDir('pot-read-')
    const tmp = path.join(dir, 'videos', 'potplayer-read.reg')
    const text = regText([[0, '5=C:\\🌙\\a.mp4']])
    let args: string[] = []
    const ok = await readRememberFiles(tmp, {
      platform: 'win32',
      run: async (a) => {
        args = a
        fs.writeFileSync(a[2], Buffer.from(text, 'utf16le'))
      },
    })
    expect(args).toEqual(['export', REMEMBER_KEY, tmp, '/y'])
    expect(ok).toBe(text)
    expect(parseRememberFiles(ok!)).toEqual([{ pos: 5, path: 'C:\\🌙\\a.mp4' }])
    expect(fs.existsSync(tmp)).toBe(false)

    const missing = await readRememberFiles(tmp, { platform: 'win32', run: async () => Promise.reject(Object.assign(new Error('없음'), { code: 1 })) })
    expect(missing).toBeNull()
    await expect(
      readRememberFiles(tmp, {
        platform: 'win32',
        run: async (a) => {
          fs.writeFileSync(a[2], 'half')
          throw Object.assign(new Error('timeout'), { code: null, killed: true })
        },
      }),
    ).rejects.toThrow('timeout')
    expect(fs.existsSync(tmp)).toBe(false)
  })

  it('PotPlayerHistory: 2분 안에 다시 읽지 않고, 읽기 실패는 예외 없이 false, 읽는 사람이 없으면 아무것도 안 한다', async () => {
    const dir = tmpDir('pot-hist-')
    const store = new JsonStore(path.join(dir, 'potplayer.json'), EMPTY_POT, cleanPotState)
    let reads = 0
    let fail = false
    const h = new PotPlayerHistory(store, async () => {
      reads++
      if (fail) throw new Error('reg 실패')
      return regText([[0, '1=C:\\a.mp4']])
    })
    const input = () => ({ finder: () => () => null, appPlayed: {}, appLog: [] })
    expect(await h.sync(input, false, T0)).toBe(false)
    expect(store.get().since).toBe(T0)
    expect(await h.sync(input, false, T0 + POT_READ_GAP_MS - 1)).toBe(false)
    expect(reads).toBe(1)
    fail = true
    expect(await h.sync(input, true, T0 + 1)).toBe(false)
    expect(reads).toBe(2)
    store.flush()
    expect(await new PotPlayerHistory(store, null).sync(input, true)).toBe(false)
  })

  it('설정에서 끄면 읽지 않고 기록은 그대로, 다시 켜면 읽는다 (기본은 켬)', async () => {
    const store = new JsonStore(path.join(tmpDir('pot-off-'), 'potplayer.json'), EMPTY_POT, cleanPotState)
    let reads = 0
    let on = false
    const h = new PotPlayerHistory(
      store,
      async () => {
        reads++
        return regText([[0, '1=C:\\a.mp4']])
      },
      () => on,
    )
    const input = () => ({ finder: () => () => null, appPlayed: {}, appLog: [] })
    expect(await h.sync(input, true, T0)).toBe(false)
    expect(reads).toBe(0)
    expect(store.get()).toEqual(EMPTY_POT)
    // 꺼 둔 동안 읽지 않았으므로 켜자마자 2분을 기다리지 않고 읽는다
    on = true
    await h.sync(input, false, T0 + 1)
    expect(reads).toBe(1)
    expect(store.get().since).toBe(T0 + 1)

    expect(defaultSettings('x').potplayerRead).toBe(true)
    expect(sanitizeSettings({}, defaultSettings('x')).potplayerPath).toBe('')
    expect(sanitizeSettings({ potplayerPath: ' D:/Apps/PotPlayerMini64.exe ' }, defaultSettings('x')).potplayerPath).toBe('D:/Apps/PotPlayerMini64.exe')
    expect(sanitizeSettings({ potplayerRead: false }, defaultSettings('x')).potplayerRead).toBe(false)
    expect(sanitizeSettings({ potplayerRead: 'no' }, defaultSettings('x')).potplayerRead).toBe(true)
  })
})

describe('VideoService: PotPlayer에서 바로 연 것도 재생 기록·통계에 들어간다', () => {
  it('처음 읽은 것은 날짜 모름, 그 뒤 새로 연 것은 날짜와 함께. 앱에서 연 재생과 겹치면 한 번', async () => {
    const dir = tmpDir('pot-svc-')
    const lib = path.join(dir, 'lib')
    touch(lib, 'site800.com@SSIS-001ㅁㅁ.mp4')
    touch(lib, 'IPX-997.mp4')
    touch(lib, 'ABP-721.mp4')
    const dbFile = makeCatalog(dir)
    let list: [number, string][] = [[0, path.join(lib, 'site800.com@SSIS-001ㅁ.mp4')]]
    const emitted: Record<string, PlayEntry>[] = []
    const svc = makeService(dir, {
      catalog: { isReady: true, busy: false, dbFile },
      emitPlayed: (p) => emitted.push(p),
      potplayer: async (tmp) => {
        expect(path.dirname(tmp)).toBe(path.join(dir, 'data', 'videos'))
        return regText(list.map(([pos, p], i) => [i, `${pos}=${p}`]))
      },
    })
    try {
      await svc.addRoot(lib)
      await svc.scan()
      const ipx = svc.listing().files.find((f) => f.code === 'IPX-997')!
      svc.recordPlay(ipx.id)
      expect(await svc.syncPotPlayer(true)).toBe(true)
      expect(svc.playedMap()).toMatchObject({ 'SSIS-001': { at: 0, count: 1 }, 'IPX-997': { count: 1 } })
      expect(emitted.at(-1)).toEqual(svc.playedMap())

      // 앱에서 연 IPX-997이 PotPlayer 목록에 들어옴 (같은 재생) + ABP-721을 PotPlayer에서 바로 엶
      list = [...list, [10, path.join(lib, 'IPX-997.mp4')], [20, path.join(lib, 'ABP-721.mp4')]]
      expect(await svc.syncPotPlayer(true)).toBe(true)
      const played = svc.playedMap()
      expect(played['IPX-997'].count).toBe(1)
      expect(played['ABP-721'].count).toBe(1)
      expect(played['ABP-721'].at).toBeGreaterThan(0)
      expect(svc.playStats()).toMatchObject({ total: 3, logged: 2, beforeLog: 1 })
      expect(svc.playHistory('SSIS-001')).toMatchObject({ count: 1, beforeLog: 1, times: [], first: null })
      expect(svc.playHistory('ABP-721').times).toEqual([played['ABP-721'].at])
    } finally {
      await svc.close()
    }
    // 앱이 연 재생 기록(played.json·plays.jsonl)은 그대로이고 PotPlayer 것은 potplayer.json에만
    const videosDir = path.join(dir, 'data', 'videos')
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(videosDir, 'played.json'), 'utf8')))).toEqual(['IPX-997'])
    expect(fs.readFileSync(path.join(videosDir, 'plays.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1)
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(videosDir, 'potplayer.json'), 'utf8')).played).sort()).toEqual(['ABP-721', 'SSIS-001'])
  }, 30_000)

  it('앱이 옮긴 파일은 PotPlayer 목록의 옛 경로로도 짝짓는다 (옮긴 기록을 따라감)', async () => {
    const dir = tmpDir('pot-moved-')
    const lib = path.join(dir, 'lib')
    touch(lib, path.join('down', 'SSIS-001.mp4'))
    const dbFile = makeCatalog(dir)
    let list: [number, string][] = []
    const svc = makeService(dir, {
      catalog: { isReady: true, busy: false, dbFile },
      moveFs: { freeSpace: () => 1e12 },
      potplayer: async () => regText(list.map(([pos, p], i) => [i, `${pos}=${p}`])),
    })
    try {
      const root = await svc.addRoot(lib)
      await svc.scan()
      expect(await svc.syncPotPlayer(true)).toBe(false)
      const a = svc.listing().files.find((f) => f.code === 'SSIS-001')!
      expect(await svc.move({ ids: [a.id], root: root.id, dir: '배우' })).toMatchObject({ moved: 1 })
      expect(fs.existsSync(path.join(lib, '배우', 'SSIS-001.mp4'))).toBe(true)
      // 옮기기 전에 PotPlayer에서 연 옛 경로가 목록에 들어옴
      list = [[10, path.join(lib, 'down', 'SSIS-001.mp4')]]
      expect(await svc.syncPotPlayer(true)).toBe(true)
      expect(svc.playedMap()['SSIS-001']).toMatchObject({ count: 1 })
      expect(svc.playedMap()['SSIS-001'].at).toBeGreaterThan(0)
    } finally {
      // 옮긴 뒤 다시 훑기가 끝나기를 기다린다 (시험 폴더를 지운 뒤에 작품 DB를 열지 않게)
      await svc.scan().catch(() => 0)
      await svc.close()
    }
  }, 30_000)

  it('설정에서 끄면 PotPlayer 목록을 읽지 않지만 이미 가져온 기록은 그대로 합쳐 보낸다', async () => {
    const dir = tmpDir('pot-svc-off-')
    const lib = path.join(dir, 'lib')
    touch(lib, 'SSIS-001.mp4')
    touch(lib, 'IPX-997.mp4')
    const dbFile = makeCatalog(dir)
    let list: [number, string][] = [[0, path.join(lib, 'SSIS-001.mp4')]]
    let on = true
    let reads = 0
    const svc = makeService(dir, {
      catalog: { isReady: true, busy: false, dbFile },
      potplayer: async () => {
        reads++
        return regText(list.map(([pos, p], i) => [i, `${pos}=${p}`]))
      },
      potplayerOn: () => on,
    })
    try {
      await svc.addRoot(lib)
      await svc.scan()
      expect(await svc.syncPotPlayer(true)).toBe(true)
      on = false
      list = [...list, [5, path.join(lib, 'IPX-997.mp4')]]
      expect(await svc.syncPotPlayer(true)).toBe(false)
      expect(reads).toBe(1)
      expect(svc.playedMap()).toEqual({ 'SSIS-001': { at: 0, count: 1 } })
    } finally {
      await svc.close()
    }
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'data', 'videos', 'potplayer.json'), 'utf8')).played)).toEqual(['SSIS-001'])
  }, 30_000)

  it('읽는 것을 넘기지 않으면(시험의 기본) PotPlayer 기록을 읽지 않는다', async () => {
    const dir = tmpDir('pot-none-')
    const svc = makeService(dir, { catalog: { isReady: false, busy: false, dbFile: '' } })
    try {
      expect(await svc.syncPotPlayer(true)).toBe(false)
      expect(svc.playedMap()).toEqual({})
    } finally {
      await svc.close()
    }
  })
})
