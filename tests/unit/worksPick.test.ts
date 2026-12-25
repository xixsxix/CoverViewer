import { ConfirmController } from '../../src/renderer/src/confirmController'
// 작품 탭의 여러 작품 고르기 (worksPick.ts): 고른 작품·파일, 지금 목록에 보이는 것만, 요약, 한꺼번에 평점·휴지통 전에 묻는 글과 main에 보낼 휴지통 요청.
import { describe, expect, it, vi } from 'vitest'
import { MAX_TRASH, type VideoFile } from '@shared/videoTypes'
import type { Owned } from '../../src/renderer/src/videoFormat'
import {
  MAX_RATE_FILES,
  pickedFiles,
  pickedInView,
  pickSummary,
  ratePickBlocked,
  ratePickText,
  runTrashPick,
  togglePicked,
  trashPickBlocked,
  trashPickText,
  trashRequest,
  trashSpread,
  trashSummary,
  trashTorrentText,
} from '../../src/renderer/src/worksPick'
import { file, root, rootMap } from './viewFixture'

const own = (...files: VideoFile[]): Owned => ({ files, online: true })

const a1 = file('SSIS-001 cd1.mp4', { code: 'SSIS-001', part: 1, size: 100 })
const a2 = file('SSIS-001 cd2.mp4', { code: 'SSIS-001', part: 2, size: 200 })
const b = file('SSIS-002.mp4', { code: 'SSIS-002', size: 300, torrent: true })
const c = file('SSIS-003.mp4', { code: 'SSIS-003', root: 'off', size: 400 })
const d = file('VIDEO_TS.IFO', { code: 'SSIS-004', dvd: true, size: 500 })
const owned = new Map<string, Owned>([
  ['SSIS-001', own(a1, a2)],
  ['SSIS-002', own(b)],
  ['SSIS-003', own(c)],
  ['SSIS-004', own(d)],
])
const isOnline = (f: VideoFile) => f.root !== 'off'

describe('고르기', () => {
  it('넣고 빼기는 새 모음을 돌려준다', () => {
    const none = new Set<string>()
    const one = togglePicked(none, 'SSIS-001')
    expect([...one]).toEqual(['SSIS-001'])
    expect(none.size).toBe(0)
    expect([...togglePicked(one, 'SSIS-001')]).toEqual([])
  })

  it('한꺼번에 하는 일은 지금 목록에 보이는 고른 작품만, 목록 순서대로', () => {
    const picked = new Set(['SSIS-003', 'SSIS-001', 'GONE-001'])
    expect(pickedInView(picked, ['SSIS-001', 'SSIS-002', 'SSIS-003'])).toEqual(['SSIS-001', 'SSIS-003'])
    // 거르기를 바꿔 안 보이게 된 작품은 넣지 않는다
    expect(pickedInView(picked, ['SSIS-002'])).toEqual([])
    expect(pickedInView(new Set(), ['SSIS-001'])).toEqual([])
  })

  it('고른 작품의 파일: 작품 순서, 작품 안은 분할 순서 (없는 품번은 건너뜀)', () => {
    expect(pickedFiles(['SSIS-002', 'SSIS-001', 'NONE-1'], owned).map((f) => f.name)).toEqual(['SSIS-002.mp4', 'SSIS-001 cd1.mp4', 'SSIS-001 cd2.mp4'])
  })

  it('요약: 연결 안 됨·DVD·토렌트 폴더를 따로 세고, 평점·휴지통을 할 수 있는 파일은 연결된 DVD 아닌 것', () => {
    expect(pickSummary(['SSIS-001', 'SSIS-002', 'SSIS-003', 'SSIS-004'], owned, isOnline)).toEqual({
      works: 4,
      files: 5,
      bytes: 1500,
      offline: 1,
      dvd: 1,
      torrent: 1,
      usable: 3,
      usableBytes: 600,
    })
    expect(pickSummary([], owned, isOnline)).toEqual({ works: 0, files: 0, bytes: 0, offline: 0, dvd: 0, torrent: 0, usable: 0, usableBytes: 0 })
  })
})

describe('작품 탭·표지 카드의 같은 휴지통 확인 흐름', () => {
  const roots = rootMap(root('r', { label: '시험 폴더' }), root('e', { label: '시험 백업 폴더' }))
  const setup = (...answers: boolean[]) => ({
    confirm: vi.fn(async (_text: string) => answers.shift() ?? false),
    trash: vi.fn(async () => ({ trashed: 1, subs: 0, failed: [], warnings: [] })),
    toast: vi.fn(),
  })

  it('카드의 품번 하나만: 같은 품번의 백업본도 확인 글·폴더별 수에 넣고 다른 작품은 보내지 않는다', async () => {
    const backup = file('SSIS-001 cd1.mp4', { root: 'e', part: 1 })
    const lots = new Map(owned).set('SSIS-001', own(a1, a2, backup))
    const deps = setup(true)
    expect(await runTrashPick(['SSIS-001'], lots, roots, isOnline, deps)).toBe(true)
    expect(deps.confirm).toHaveBeenCalledExactlyOnceWith(trashPickText(pickSummary(['SSIS-001'], lots, isOnline), trashSpread(['SSIS-001'], lots, isOnline), roots))
    const text = deps.confirm.mock.calls[0][0]
    expect(text).toContain('고른 작품 1편의 파일 3개')
    expect(text).toContain('시험 폴더 2개 · 시험 백업 폴더 1개')
    expect(text).toContain('파일이 여러 벌이라 모두 보냅니다')
    expect(deps.trash).toHaveBeenCalledExactlyOnceWith({ ids: [a1.id, a2.id, backup.id], torrentOk: false, networkDeleteOk: true })
    expect(deps.toast).toHaveBeenCalledExactlyOnceWith(trashSummary({ trashed: 1, subs: 0, failed: [], warnings: [] }))
  })

  it.each([false, true])('비동기 확인 대기 중에는 요청하지 않고 답이 %s일 때만 결정한다', async (answer) => {
    const controller = new ConfirmController()
    controller.setEnabled(true)
    const deps = { ...setup(), confirm: (text: string) => controller.request({}, text) }
    const pending = runTrashPick(['SSIS-001'], owned, roots, isOnline, deps)
    await Promise.resolve()
    expect(deps.trash).not.toHaveBeenCalled()
    controller.answer(controller.getSnapshot()!.id, answer)
    expect(await pending).toBe(answer)
    expect(deps.trash).toHaveBeenCalledTimes(answer ? 1 : 0)
  })

  it.each(['취소', 'Esc', '닫기', '잠금', '종료', '화면 사라짐'])('첫 승인을 했어도 qBittorrent 추가 확인에서 %s하면 전체 요청이 없다', async (reason) => {
    const controller = new ConfirmController()
    controller.setEnabled(true)
    const owner = {}
    const deps = { ...setup(), confirm: (text: string) => controller.request(owner, text) }
    const pending = runTrashPick(['SSIS-001', 'SSIS-002'], owned, roots, isOnline, deps)
    expect(deps.trash).not.toHaveBeenCalled()
    controller.answer(controller.getSnapshot()!.id, true)
    await Promise.resolve()
    expect(controller.getSnapshot()?.text).toBe(trashTorrentText(1))
    expect(deps.trash).not.toHaveBeenCalled()
    if (reason === '잠금' || reason === '종료') controller.setEnabled(false)
    else if (reason === '화면 사라짐') controller.cancel(owner)
    else controller.answer(controller.getSnapshot()!.id, false)
    expect(await pending).toBe(false)
    expect(deps.trash).not.toHaveBeenCalled()
  })

  it('추가 확인까지 비동기로 승인한 뒤에만 확인한 번호와 torrentOk를 보낸다', async () => {
    const controller = new ConfirmController()
    controller.setEnabled(true)
    const lots = new Map(owned)
    const deps = { ...setup(), confirm: (text: string) => controller.request({}, text) }
    const pending = runTrashPick(['SSIS-001', 'SSIS-002'], lots, roots, isOnline, deps)
    controller.answer(controller.getSnapshot()!.id, true)
    await Promise.resolve()
    lots.set('SSIS-001', own(file('SSIS-001 새 파일.mp4')))
    expect(deps.trash).not.toHaveBeenCalled()
    controller.answer(controller.getSnapshot()!.id, true)
    expect(await pending).toBe(true)
    expect(deps.trash).toHaveBeenCalledExactlyOnceWith({ ids: [a1.id, a2.id, b.id], torrentOk: true, networkDeleteOk: true })
  })

  it('확인 응답이 정확히 true가 아니면 요청하지 않는다', async () => {
    const deps = { ...setup(), confirm: vi.fn(async () => undefined as unknown as boolean) }
    expect(await runTrashPick(['SSIS-001'], owned, roots, isOnline, deps)).toBe(false)
    expect(deps.trash).not.toHaveBeenCalled()
  })

  it('첫 확인을 취소하면 아무 요청도 보내지 않고 추가 확인도 없다', async () => {
    const deps = setup(false, true)
    expect(await runTrashPick(['SSIS-001', 'SSIS-002'], owned, roots, isOnline, deps)).toBe(false)
    expect(deps.confirm).toHaveBeenCalledTimes(1)
    expect(deps.trash).not.toHaveBeenCalled()
    expect(deps.toast).not.toHaveBeenCalled()
  })

  it('qBittorrent 추가 확인을 취소하면 일반 파일도 포함해 전체 작업을 취소한다', async () => {
    const deps = setup(true, false)
    expect(await runTrashPick(['SSIS-001', 'SSIS-002'], owned, roots, isOnline, deps)).toBe(false)
    expect(deps.confirm).toHaveBeenCalledTimes(2)
    expect(deps.confirm).toHaveBeenLastCalledWith(trashTorrentText(1))
    expect(deps.trash).not.toHaveBeenCalled()
  })

  it('qBittorrent 추가 확인을 승인한 때만 그 파일 번호와 torrentOk를 보낸다', async () => {
    const deps = setup(true, true)
    expect(await runTrashPick(['SSIS-002'], owned, roots, isOnline, deps)).toBe(true)
    expect(deps.confirm).toHaveBeenCalledTimes(2)
    expect(deps.trash).toHaveBeenCalledExactlyOnceWith({ ids: [b.id], torrentOk: true, networkDeleteOk: true })
  })

  it('토렌트 파일만 있을 때 추가 확인을 취소하면 빈 요청을 보내지 않는다', async () => {
    const deps = setup(true, false)
    expect(await runTrashPick(['SSIS-002'], owned, roots, isOnline, deps)).toBe(false)
    expect(deps.trash).not.toHaveBeenCalled()
    expect(deps.toast).not.toHaveBeenCalled()
  })

  it('설정 끔은 추가 확인만 생략하고 원래 파일 수·백업본 확인과 고정한 파일 번호를 유지한다', async () => {
    const backup = file('SSIS-002 backup.mp4', { code: 'SSIS-002', root: 'e', torrent: true })
    const lots = new Map(owned).set('SSIS-002', own(b, backup))
    const deps = { ...setup(true), qbitConfirm: false }
    deps.confirm.mockImplementation(async () => {
      lots.set('SSIS-002', own(file('SSIS-002 새 파일.mp4')))
      return true
    })
    expect(await runTrashPick(['SSIS-002'], lots, roots, isOnline, deps)).toBe(true)
    expect(deps.confirm).toHaveBeenCalledTimes(1)
    const text = deps.confirm.mock.calls[0][0]
    expect(text).toContain('고른 작품 1편의 파일 2개')
    expect(text).toContain('시험 폴더 1개 · 시험 백업 폴더 1개')
    expect(text).toContain('파일이 여러 벌이라 모두 보냅니다')
    expect(text).not.toContain('다음에 한 번 더 묻습니다')
    // UI는 생략을 확인 승인으로 보내지 않는다. main이 자기 설정으로 판단한다.
    expect(deps.trash).toHaveBeenCalledExactlyOnceWith({ ids: [b.id, backup.id], torrentOk: false, networkDeleteOk: true })
  })

  it('설정 끔이어도 원래 확인 취소는 토렌트 파일을 포함해 아무것도 보내지 않는다', async () => {
    const deps = { ...setup(false), qbitConfirm: false }
    expect(await runTrashPick(['SSIS-001', 'SSIS-002'], owned, roots, isOnline, deps)).toBe(false)
    expect(deps.confirm).toHaveBeenCalledTimes(1)
    expect(deps.trash).not.toHaveBeenCalled()
  })

  it('설정 끔의 평점 확인은 파일 수·원래 설명을 유지하고 추가 확인 예고만 뺀다', () => {
    const s = pickSummary(['SSIS-001', 'SSIS-002'], owned, isOnline)
    const text = ratePickText(s, 3, false)
    expect(text).toContain('고른 작품 2편 (파일 3개)의 평점을 3점')
    expect(text).toContain('파일 이름의 ㅁ 부분만 고칩니다')
    expect(text).not.toContain('한 번 더 묻습니다')
  })

  it('연결 안 됨·DVD만·상한 초과는 확인 창과 요청을 띄우지 않고 기존 까닭을 알린다', async () => {
    const many = new Map([['BIG-001', own(...Array.from({ length: MAX_TRASH + 1 }, (_, i) => file(`BIG-001 ${i}.mp4`, { code: 'BIG-001' })))]])
    for (const [codes, lots] of [
      [['SSIS-003'], owned],
      [['SSIS-004'], owned],
      [['BIG-001'], many],
    ] as const) {
      const deps = setup(true)
      expect(await runTrashPick(codes, lots, roots, isOnline, deps)).toBe(false)
      expect(deps.confirm).not.toHaveBeenCalled()
      expect(deps.trash).not.toHaveBeenCalled()
      expect(deps.toast).toHaveBeenCalledExactlyOnceWith(trashPickBlocked(pickSummary(codes, lots, isOnline)))
    }
  })

  it('일부만 연결돼 있으면 연결 안 된 파일·DVD는 확인 글에 남기고 요청에서 뺀다', async () => {
    const deps = setup(true)
    expect(await runTrashPick(['SSIS-001', 'SSIS-003', 'SSIS-004'], owned, roots, isOnline, deps)).toBe(true)
    expect(deps.confirm.mock.calls[0][0]).toContain('연결 안 된 드라이브의 파일 1개와 DVD 폴더 1개는 그대로 둡니다')
    expect(deps.trash).toHaveBeenCalledExactlyOnceWith({ ids: [a1.id, a2.id], torrentOk: false, networkDeleteOk: true })
  })

  it('확인 중 목록이 바뀌어도 확인 전에 모은 파일 번호만 보낸다', async () => {
    const lots = new Map(owned)
    const deps = setup()
    deps.confirm.mockImplementation(async () => {
      lots.set('SSIS-001', own(file('SSIS-001 새 백업.mp4')))
      return true
    })
    expect(await runTrashPick(['SSIS-001'], lots, roots, isOnline, deps)).toBe(true)
    expect(deps.trash).toHaveBeenCalledExactlyOnceWith({ ids: [a1.id, a2.id], torrentOk: false, networkDeleteOk: true })
  })

  it('실패하면 오류를 알리고 고르기 풀기용 성공을 돌려주지 않는다', async () => {
    const deps = setup(true)
    deps.trash.mockRejectedValue(new Error('옮기는 중입니다'))
    expect(await runTrashPick(['SSIS-001'], owned, roots, isOnline, deps)).toBe(false)
    expect(deps.toast).toHaveBeenCalledExactlyOnceWith('삭제하지 못했습니다: 옮기는 중입니다')
  })
})

describe('한꺼번에 평점', () => {
  it('바꿀 수 없는 까닭: 모두 DVD·모두 연결 안 됨·한 번에 받는 파일 수를 넘음', () => {
    expect(ratePickBlocked(pickSummary(['SSIS-004'], owned, isOnline))).toBe('DVD 폴더는 평점을 바꿀 수 없습니다')
    expect(ratePickBlocked(pickSummary(['SSIS-003'], owned, isOnline))).toBe('영상이 있는 드라이브가 연결돼 있지 않습니다')
    expect(ratePickBlocked(pickSummary(['SSIS-003', 'SSIS-004'], owned, isOnline))).toBe('영상이 있는 드라이브가 연결돼 있지 않습니다')
    expect(ratePickBlocked(pickSummary(['SSIS-001', 'SSIS-003'], owned, isOnline))).toBeNull()
    const many = new Map([['BIG-001', own(...Array.from({ length: MAX_RATE_FILES + 1 }, (_, i) => file(`BIG-001 ${i}.mp4`, { code: 'BIG-001' })))]])
    expect(ratePickBlocked(pickSummary(['BIG-001'], many, isOnline))).toBe('한 번에 파일 500개까지 평점을 바꿀 수 있습니다 (고른 파일 501개). 나눠서 고르세요')
  })

  it('묻는 글: 작품·파일 수, ㅁ만 고친다, 그대로 두는 것과 한 번 더 묻는 것', () => {
    const all = pickSummary(['SSIS-001', 'SSIS-002', 'SSIS-003', 'SSIS-004'], owned, isOnline)
    expect(ratePickText(all, 3)).toBe(
      [
        '고른 작품 4편 (파일 3개)의 평점을 3점(ㅁ 3개)으로 바꿀까요?',
        '',
        '파일 이름의 ㅁ 부분만 고칩니다 (같은 이름 자막도 함께). 검수 탭의 "이름을 바꾼 기록"에서 되돌릴 수 있습니다.',
        '연결 안 된 드라이브의 파일 1개와 DVD 폴더 1개는 그대로 둡니다.',
        'qBittorrent 저장 폴더의 파일 1개는 한 번 더 묻습니다.',
      ].join('\n'),
    )
    expect(ratePickText(pickSummary(['SSIS-001'], owned, isOnline), 0)).toBe(
      ['고른 작품 1편 (파일 2개)의 평점을 지울까요?', '', '파일 이름의 ㅁ 부분만 고칩니다 (같은 이름 자막도 함께). 검수 탭의 "이름을 바꾼 기록"에서 되돌릴 수 있습니다.'].join(
        '\n',
      ),
    )
    expect(ratePickText(pickSummary(['SSIS-001', 'SSIS-003'], owned, isOnline), 1).split('\n')[3]).toBe('연결 안 된 드라이브의 파일 1개는 그대로 둡니다.')
  })
})

describe('휴지통으로', () => {
  const all = ['SSIS-001', 'SSIS-002', 'SSIS-003', 'SSIS-004']

  it('보낼 수 없는 까닭: 모두 DVD·모두 연결 안 됨·한 번에 보내는 수(main과 같다)를 넘음', () => {
    expect(trashPickBlocked(pickSummary(['SSIS-004'], owned, isOnline))).toBe('DVD 폴더는 휴지통으로 보내지 않습니다 (탐색기에서 폴더째 지우세요)')
    expect(trashPickBlocked(pickSummary(['SSIS-003'], owned, isOnline))).toBe('영상이 있는 드라이브가 연결돼 있지 않습니다')
    expect(trashPickBlocked(pickSummary(all, owned, isOnline))).toBeNull()
    const many = new Map([['BIG-001', own(...Array.from({ length: MAX_TRASH + 1 }, (_, i) => file(`BIG-001 ${i}.mp4`, { code: 'BIG-001' })))]])
    expect(trashPickBlocked(pickSummary(['BIG-001'], many, isOnline))).toBe(`한 번에 파일 ${MAX_TRASH}개까지 휴지통으로 보낼 수 있습니다 (고른 파일 501개). 나눠서 고르세요`)
  })

  const roots = rootMap(root('r', { label: 'My Book (E:)' }), root('e', { label: 'Elements (F:)' }))

  it('보낼 파일의 모양: 보낼 파일이 있는 작품만(고른 순서), 영상 폴더별 파일 수, 분할(cd1·cd2)만인 작품은 여러 벌이 아니다', () => {
    expect(trashSpread(all, owned, isOnline)).toEqual({ names: ['SSIS-001', 'SSIS-002'], copies: [], spread: [], byRoot: [{ root: 'r', files: 3 }] })
    expect(trashSpread(['SSIS-002', 'SSIS-001', 'NONE-1'], owned, isOnline).names).toEqual(['SSIS-002', 'SSIS-001'])
  })

  it('작품 단위로 고르면 모든 영상 폴더의 같은 품번 파일이 간다: 다른 드라이브의 백업본·화질이 다른 두 벌을 여러 벌로 센다', () => {
    const hd = file('ABP-001.mp4', { code: 'ABP-001', root: 'r', size: 10 })
    const sd = file('ABP-001 SD.mp4', { code: 'ABP-001', root: 'r', size: 5 })
    const main = file('ABP-002.mp4', { code: 'ABP-002', root: 'r', size: 10 })
    const backup = file('ABP-002.mp4', { code: 'ABP-002', root: 'e', size: 10 })
    // 백업본이 연결 안 된 드라이브에 있으면 이번에는 가지 않으니 여러 벌이 아니다
    const offBackup = file('ABP-003.mp4', { code: 'ABP-003', root: 'off', size: 10 })
    const only = file('ABP-003.mp4', { code: 'ABP-003', root: 'r', size: 10 })
    const lots = new Map<string, Owned>([
      ['ABP-001', own(hd, sd)],
      ['ABP-002', own(main, backup)],
      ['ABP-003', own(only, offBackup)],
    ])
    const codes = ['ABP-001', 'ABP-002', 'ABP-003']
    const spread = trashSpread(codes, lots, isOnline)
    expect(spread).toEqual({
      names: codes,
      copies: ['ABP-001', 'ABP-002'],
      spread: ['ABP-002'],
      byRoot: [
        { root: 'r', files: 4 },
        { root: 'e', files: 1 },
      ],
    })
    const text = trashPickText(pickSummary(codes, lots, isOnline), spread, roots).split('\n')
    expect(text.slice(0, 4)).toEqual([
      '고른 작품 3편의 파일 5개 (45 B)를 삭제할까요?',
      '보낼 작품: ABP-001, ABP-002, ABP-003',
      '영상 폴더별 파일: My Book (E:) 4개 · Elements (F:) 1개',
      '주의: 작품 2편은 파일이 여러 벌이라 모두 보냅니다 (그중 1편은 다른 영상 폴더에도 있습니다: ABP-002). 다른 드라이브의 백업본이나 화질이 다른 판을 남기려면 취소하고 중복 탭에서 정리하세요.',
    ])
    // 같은 영상 폴더 안의 두 벌뿐이면 다른 영상 폴더 말은 없다
    const one = trashSpread(['ABP-001'], lots, isOnline)
    expect(trashPickText(pickSummary(['ABP-001'], lots, isOnline), one, roots).split('\n')[3]).toBe(
      '주의: 작품 1편은 파일이 여러 벌이라 모두 보냅니다. 다른 드라이브의 백업본이나 화질이 다른 판을 남기려면 취소하고 중복 탭에서 정리하세요.',
    )
  })

  it('묻는 글: 보낼 파일 수·크기와 품번, 영상 폴더별 수, 영구 삭제 없음·되살리기, 못 넣는 파일은 그대로, 그대로 두는 것, 토렌트는 다음에 묻는다', () => {
    expect(trashPickText(pickSummary(all, owned, isOnline), trashSpread(all, owned, isOnline), roots)).toBe(
      [
        '고른 작품 4편의 파일 3개 (600 B)를 삭제할까요?',
        '보낼 작품: SSIS-001, SSIS-002',
        '영상 폴더별 파일: My Book (E:) 3개',
        '',
        '· 같은 이름 자막도 함께 처리합니다. 로컬은 윈도우 휴지통, NAS·네트워크 드라이브는 바로 삭제합니다 (복원 보장 없음, 원래 경로는 data\\logs\\videos.log에 남습니다).',
        '· 로컬 휴지통에 넣지 못하는 파일 및 재생 중인 파일은 그대로 둡니다.',
        '· 연결 안 된 드라이브의 파일 1개와 DVD 폴더 1개는 그대로 둡니다.',
        '· qBittorrent 저장 폴더의 파일 1개는 다음에 한 번 더 묻습니다.',
      ].join('\n'),
    )
    // 품번은 앞의 10개만, 나머지는 "외 n편"
    const codes = Array.from({ length: 12 }, (_, i) => `ABC-${String(i + 1).padStart(3, '0')}`)
    const lots = new Map(codes.map((c) => [c, own(file(`${c}.mp4`, { code: c }))]))
    const text = trashPickText(pickSummary(codes, lots, isOnline), trashSpread(codes, lots, isOnline), roots).split('\n')
    expect(text[1]).toBe('보낼 작품: ABC-001, ABC-002, ABC-003, ABC-004, ABC-005, ABC-006, ABC-007, ABC-008, ABC-009, ABC-010 외 2편')
    expect(text[2]).toBe('영상 폴더별 파일: My Book (E:) 12개')
    expect(text).toHaveLength(6)
  })

  it('토렌트 폴더 파일을 한 번 더 묻는 글', () => {
    expect(trashTorrentText(2)).toBe(
      '고른 파일 중 2개는 qBittorrent 저장 폴더에 있습니다. 삭제하면 qBittorrent의 공유(시드)가 끊기고 "파일 없음" 오류가 납니다.\n\n그 파일들도 삭제할까요? (취소하면 이번 작업 전체를 중단합니다)',
    )
  })

  it('요청: 연결된 드라이브의 DVD 아닌 파일만, 토렌트 폴더 파일은 함께 보내기로 한 때만 (작품 순서대로)', () => {
    expect(trashRequest(all, owned, isOnline, false)).toStrictEqual({ ids: [a1.id, a2.id], torrentOk: false })
    expect(trashRequest(all, owned, isOnline, true)).toStrictEqual({ ids: [a1.id, a2.id, b.id], torrentOk: true })
    expect(trashRequest(['SSIS-003', 'SSIS-004'], owned, isOnline, true)).toStrictEqual({ ids: [], torrentOk: true })
  })

  it('네트워크 삭제와 로컬 휴지통 결과를 구분한다', () => {
    expect(trashSummary({ trashed: 3, subs: 2, deleted: 2, deletedSubs: 1, failed: [], warnings: [] })).toBe(
      '휴지통으로 보냈습니다: 영상 1개, 자막 1개 (윈도우 휴지통에서 되살릴 수 있습니다) · 네트워크 직접 삭제: 영상 2개, 자막 1개 (복원 보장 없음)',
    )
  })

  it('알림: 보낸 수, 그대로 둔 것과 까닭, 알릴 것 (첫 것과 나머지 수)', () => {
    expect(trashSummary({ trashed: 2, subs: 1, failed: [], warnings: [] })).toBe('휴지통으로 보냈습니다: 영상 2개, 자막 1개 (윈도우 휴지통에서 되살릴 수 있습니다)')
    expect(
      trashSummary({
        trashed: 1,
        subs: 0,
        failed: [
          { name: 'A.mp4', reason: '휴지통에 넣지 못해 그대로 두었습니다' },
          { name: 'B.mp4', reason: '파일이 바뀌었습니다' },
        ],
        warnings: ['자막 C.srt은(는) 남겼습니다'],
      }),
    ).toBe(
      '휴지통으로 보냈습니다: 영상 1개 (윈도우 휴지통에서 되살릴 수 있습니다) · 그대로 둔 것 2개: A.mp4 — 휴지통에 넣지 못해 그대로 두었습니다 외 1개 · 자막 C.srt은(는) 남겼습니다',
    )
    expect(trashSummary({ trashed: 0, subs: 0, failed: [{ name: 'A.mp4', reason: '재생 중' }], warnings: [] })).toBe('삭제된 파일이 없습니다 · 그대로 둔 것 1개: A.mp4 — 재생 중')
  })
})
