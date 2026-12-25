// 휴지통으로 (작품 탭에서 고른 것, main의 videos/trash.ts): 로컬 휴지통/승인된 네트워크 직접 삭제 및 자막도 함께,
// 휴지통에 넣지 못하는 파일·재생 중인 파일은 그대로 두고 알리며, qBittorrent 저장 폴더의 파일은 화면에서 함께 보내기로 한 때만,
// 원래 경로는 videos.log에, 목록·영상 정보·썸네일 기록은 바로 정리한다. 휴지통은 가짜(fakeTrash)이고 가짜 파일은 tests/.tmp에만 만든다.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_TRASH } from '@shared/videoTypes'
import { fileId } from '../../src/main/videos/scan'
import { trashRequestFrom } from '../../src/main/videos/trash'
import { holdOpen, ls, MTIME, R, setup, touch, videosLog } from './moveFixture'
import { cleanTmp } from './tmp'
import { fakeTrash } from './videoFixture'

afterAll(cleanTmp)
afterEach(() => vi.restoreAllMocks())

/** 영상 폴더 안의 파일을 지우는 다른 길(영구 삭제)이 쓰이지 않았는지 보려고 fs의 지우기를 지켜본다 */
function watchRemovals(lib: string) {
  const under = (p: unknown) => path.resolve(String(p)).toLowerCase().startsWith(path.resolve(lib).toLowerCase())
  const unlink = vi.spyOn(fs, 'unlinkSync')
  const rm = vi.spyOn(fs, 'rmSync')
  return () => [...unlink.mock.calls, ...rm.mock.calls].map((c) => c[0]).filter(under)
}

describe('휴지통으로', () => {
  it('영상과 그 자막만 휴지통으로 보내고, 원래 경로를 videos.log에 남기며, 목록·영상 정보·썸네일 기록을 바로 지운다', async () => {
    const coded = fileId('r1', R('A/SSIS-001.mp4'))
    const t = await setup(
      'trash-main',
      (lib) => {
        touch(lib, 'A/SSIS-001.mp4', 8)
        touch(lib, 'A/SSIS-001.srt', 2)
        touch(lib, 'A/SSIS-001.ko.srt', 2)
        // 이름이 더 긴 다른 영상과 그 자막은 그대로 (ownSubtitles)
        touch(lib, 'A/SSIS-001.FHD.mp4', 12)
        touch(lib, 'A/SSIS-001.FHD.srt', 2)
        touch(lib, 'B/SSIS-002.mp4', 9)
      },
      {
        media: { [coded]: { d: 100, w: 1920, h: 1080, v: 'h264', size: 8, mtime: MTIME.getTime() } },
        thumbs: { [coded]: { d: 100, ok: true, at: 1 } },
      },
    )
    try {
      const a = t.at('A/SSIS-001.mp4')
      expect(a).toMatchObject({ width: 1920, thumb: true, subs: 2 })
      const bin = fakeTrash(t.dir)
      const removed = watchRemovals(t.lib)
      const r = await t.svc.trash({ ids: [a.id] }, bin.trashItem)
      expect(r).toEqual({ trashed: 1, subs: 2, failed: [], warnings: [] })
      // 휴지통(가짜)으로만 갔다: 영상 먼저, 그다음 자막. 영상 폴더 안의 파일을 직접 지운 적이 없다
      const abs = path.join(t.lib, R('A/SSIS-001.mp4'))
      expect(bin.sent[0]).toBe(abs)
      expect(
        bin.sent
          .slice(1)
          .map((p) => path.basename(p))
          .sort(),
      ).toEqual(['SSIS-001.ko.srt', 'SSIS-001.srt'])
      expect(removed()).toEqual([])
      expect(ls(path.join(t.lib, 'A'))).toEqual(['SSIS-001.FHD.mp4', 'SSIS-001.FHD.srt'])
      expect(ls(path.join(t.lib, 'B'))).toEqual(['SSIS-002.mp4'])
      // 다시 훑기 전에 목록에서 빠지고, 영상 정보·썸네일 기록도 지운다 (같은 번호를 새 파일이 이어받을 수 있다)
      expect(t.files().some((f) => f.id === a.id)).toBe(false)
      expect(fs.existsSync(path.join(t.videosDir, 'thumbs', `${a.id}.jpg`))).toBe(false)
      t.svc.flush()
      expect(JSON.parse(fs.readFileSync(path.join(t.videosDir, 'media.json'), 'utf8'))[a.id]).toBeUndefined()
      expect(JSON.parse(fs.readFileSync(path.join(t.videosDir, 'thumbs.json'), 'utf8'))[a.id]).toBeUndefined()
      // 원래 경로 (되살릴 때 어디 있었는지)
      const log = videosLog(t)
      expect(log).toContain(`휴지통으로: ${abs}`)
      expect(log).toContain(`휴지통으로 (자막): ${path.join(t.lib, R('A/SSIS-001.srt'))}`)
      expect(log).toContain('휴지통으로 보냄: 영상 1개, 자막 2개')
      // 다시 훑어도 돌아오지 않고, 남은 파일은 "새 영상"이 아니다
      await t.svc.scan()
      expect(
        t
          .files()
          .map((f) => f.name)
          .sort(),
      ).toEqual(['SSIS-001.FHD.mp4', 'SSIS-002.mp4'])
      expect(t.added).toEqual([])
      expect(t.svc.cleaning()).toBe(false)
    } finally {
      await t.close()
    }
  })

  it('휴지통에 넣지 못하는 파일(휴지통보다 큼·휴지통 없는 드라이브)은 그대로 두고 알린다. 그 자막도 보내지 않고, 나머지는 보낸다', async () => {
    const t = await setup('trash-fail', (lib) => {
      touch(lib, 'big/SSIS-001.mp4', 30)
      touch(lib, 'big/SSIS-001.srt', 2)
      touch(lib, 'ok/SSIS-002.mp4', 9)
    })
    try {
      const big = t.at('big/SSIS-001.mp4')
      const ok = t.at('ok/SSIS-002.mp4')
      const sent: string[] = []
      // Electron 44의 trashItem처럼: 휴지통에 못 넣는 파일은 지우지 않고 실패로 돌려준다
      const trashItem = async (p: string) => {
        if (p.endsWith('SSIS-001.mp4')) throw new Error('Failed to move item to the recycle bin')
        fs.renameSync(p, path.join(t.dir, `bin-${path.basename(p)}`))
        sent.push(p)
      }
      const r = await t.svc.trash({ ids: [big.id, ok.id] }, trashItem)
      expect(r.trashed).toBe(1)
      expect(r.subs).toBe(0)
      expect(r.failed).toEqual([
        {
          name: 'SSIS-001.mp4',
          reason: '휴지통에 넣지 못해 그대로 두었습니다 (휴지통보다 큰 파일이거나 휴지통이 없는 드라이브일 수 있습니다): Failed to move item to the recycle bin',
        },
      ])
      expect(sent.map((p) => path.basename(p))).toEqual(['SSIS-002.mp4'])
      expect(ls(path.join(t.lib, 'big'))).toEqual(['SSIS-001.mp4', 'SSIS-001.srt'])
      expect(t.files().map((f) => f.id)).toContain(big.id)
      expect(t.files().map((f) => f.id)).not.toContain(ok.id)
      expect(videosLog(t)).toContain(`휴지통에 넣지 못함 (그대로 둠): ${path.join(t.lib, R('big/SSIS-001.mp4'))}`)
      expect(videosLog(t)).toContain('못 보냄 1개 (그대로 둠)')
    } finally {
      await t.close()
    }
  })

  it('재생 중처럼 다른 프로그램이 연 파일은 휴지통에 넣으려 하지도 않고 그대로 둔다 (자막도)', async () => {
    const t = await setup('trash-open', (lib) => {
      touch(lib, 'SSIS-001.mp4', 8)
      touch(lib, 'SSIS-001.srt', 2)
    })
    try {
      const a = t.at('SSIS-001.mp4')
      const bin = fakeTrash(t.dir)
      holdOpen(path.join(t.lib, 'SSIS-001.mp4'))
      const r = await t.svc.trash({ ids: [a.id] }, bin.trashItem)
      expect(r.trashed).toBe(0)
      expect(r.failed).toHaveLength(1)
      expect(r.failed[0].reason).toMatch(/다른 프로그램이 쓰고 있습니다 \(PotPlayer로 재생 중/)
      expect(bin.sent).toEqual([])
      expect(ls(t.lib)).toEqual(['SSIS-001.mp4', 'SSIS-001.srt'])
      expect(t.files().map((f) => f.id)).toContain(a.id)
    } finally {
      await t.close()
    }
  }, 15_000)

  it('qBittorrent 저장 폴더의 파일은 함께 보내기로 한 때(torrentOk)만, 받는 중 폴더의 파일은 언제나 보내지 않는다', async () => {
    const q: { save: string | null; temp: string | null } = { save: null, temp: null }
    const t = await setup(
      'trash-qbit',
      (lib) => {
        q.save = path.join(lib, 'Q')
        touch(lib, 'Q/SSIS-001.mp4', 8)
        touch(lib, 'T/SSIS-002.mp4', 8)
      },
      { qbit: q },
    )
    try {
      const seed = t.at('Q/SSIS-001.mp4')
      const down = t.at('T/SSIS-002.mp4')
      expect(seed.torrent).toBe(true)
      // 훑은 뒤에 받는 중 폴더가 생겼다 (설정이 바뀜)
      q.temp = path.join(t.lib, 'T')
      const bin = fakeTrash(t.dir)
      const no = await t.svc.trash({ ids: [seed.id, down.id] }, bin.trashItem)
      expect(no.trashed).toBe(0)
      expect(no.failed.map((f) => f.reason)).toEqual([
        'qBittorrent 저장 폴더의 파일입니다 (보내면 공유가 끊깁니다. 화면에서 함께 보내기로 한 때만 보냅니다)',
        'qBittorrent의 받는 중 폴더에 있는 파일입니다',
      ])
      const yes = await t.svc.trash({ ids: [seed.id, down.id], torrentOk: true }, bin.trashItem)
      expect(yes.trashed).toBe(1)
      expect(yes.failed.map((f) => f.reason)).toEqual(['qBittorrent의 받는 중 폴더에 있는 파일입니다'])
      expect(bin.sent).toEqual([path.join(t.lib, R('Q/SSIS-001.mp4'))])
      expect(ls(path.join(t.lib, 'T'))).toEqual(['SSIS-002.mp4'])
    } finally {
      await t.close()
    }
  })

  it('보내지 않는 것: DVD 폴더, 목록에 없는 파일, 크기나 수정 시각이 바뀐 파일, 연결 안 된 영상 폴더, 일련번호가 바뀐 드라이브', async () => {
    let swapped = false
    const vols: Record<string, number | null> = {}
    const t = await setup(
      'trash-skip',
      (lib) => {
        touch(lib, 'a/SSIS-001.mp4', 8)
        touch(lib, 'a/SSIS-002.mp4', 8)
        touch(lib, 'a/IPX-997.mp4', 8)
        touch(lib, 'a/DVD1/VIDEO_TS/VIDEO_TS.IFO', 2)
        touch(lib, 'a/DVD1/VIDEO_TS/VTS_01_1.VOB', 20)
        vols.r1 = fs.statSync(lib).dev
      },
      { volumes: vols, moveFs: { volume: (p) => (swapped ? 1 : fs.statSync(p).dev) } },
    )
    try {
      const a = t.at('a/SSIS-001.mp4')
      const b = t.at('a/SSIS-002.mp4')
      const c = t.at('a/IPX-997.mp4')
      const dvd = t.files().find((f) => f.dvd)!
      const bin = fakeTrash(t.dir)
      fs.writeFileSync(path.join(t.lib, R('a/SSIS-002.mp4')), Buffer.alloc(20, 1))
      // 크기는 같고 수정 시각만 바뀜 (같은 이름의 다른 파일일 수 있다)
      const later = new Date(MTIME.getTime() + 3600_000)
      fs.utimesSync(path.join(t.lib, R('a/IPX-997.mp4')), later, later)
      const r = await t.svc.trash({ ids: [dvd.id, 'nope', b.id, c.id] }, bin.trashItem)
      expect(r.failed).toEqual([
        { name: dvd.name, reason: 'DVD 폴더는 휴지통으로 보내지 않습니다 (탐색기에서 폴더째 지우세요)' },
        { name: 'nope', reason: '목록에 없는 파일입니다 (다시 훑어 보세요)' },
        { name: 'SSIS-002.mp4', reason: '파일이 바뀌었습니다 (다시 훑은 뒤 하세요)' },
        { name: 'IPX-997.mp4', reason: '파일이 바뀌었습니다 (다시 훑은 뒤 하세요)' },
      ])
      swapped = true
      expect((await t.svc.trash({ ids: [a.id] }, bin.trashItem)).failed[0].reason).toBe('r1의 드라이브가 바뀌었습니다 (일련번호가 다름). 다시 훑은 뒤 하세요')
      swapped = false
      t.svc['store'].current.set('r1', null)
      expect((await t.svc.trash({ ids: [a.id] }, bin.trashItem)).failed[0].reason).toBe('r1이(가) 연결돼 있지 않습니다')
      expect(bin.sent).toEqual([])
      expect(ls(path.join(t.lib, 'a'))).toEqual(['DVD1', 'IPX-997.mp4', 'SSIS-001.mp4', 'SSIS-002.mp4'])
    } finally {
      await t.close()
    }
  })

  it('휴지통에 넣기 바로 전에 파일마다 다시 본다: 앞 파일을 보내는 사이 드라이브가 바뀌거나 파일이 바뀌면 그 파일은 보내지 않는다', async () => {
    let swapped = false
    const vols: Record<string, number | null> = {}
    const t = await setup(
      'trash-recheck',
      (lib) => {
        touch(lib, 'a/SSIS-001.mp4', 8)
        touch(lib, 'a/SSIS-002.mp4', 8)
        touch(lib, 'b/IPX-997.mp4', 8)
        touch(lib, 'b/ABP-721.mp4', 8)
        vols.r1 = fs.statSync(lib).dev
      },
      { volumes: vols, moveFs: { volume: (p) => (swapped ? 1 : fs.statSync(p).dev) } },
    )
    try {
      const [a1, a2, b1, b2] = ['a/SSIS-001.mp4', 'a/SSIS-002.mp4', 'b/IPX-997.mp4', 'b/ABP-721.mp4'].map((r) => t.at(r).id)
      const sent: string[] = []
      /** 가짜 휴지통: 첫 파일을 보낸 뒤 할 일(then)을 한다 */
      const bin = (then: () => void) => {
        let n = 0
        return async (p: string) => {
          fs.renameSync(p, path.join(t.dir, `bin-${sent.length}`))
          sent.push(path.basename(p))
          if (++n === 1) then()
        }
      }
      // 첫 파일을 보내는 사이 둘째 파일이 바뀐다 (받는 중·다른 프로그램이 씀)
      const r = await t.svc.trash(
        { ids: [a1, a2] },
        bin(() => fs.writeFileSync(path.join(t.lib, R('a/SSIS-002.mp4')), Buffer.alloc(30, 1))),
      )
      expect(r.trashed).toBe(1)
      expect(r.failed).toEqual([{ name: 'SSIS-002.mp4', reason: '파일이 바뀌었습니다 (다시 훑은 뒤 하세요)' }])
      // 첫 파일을 보낸 뒤 드라이브가 바뀐다 (같은 드라이브 문자에 다른 외장하드)
      const r2 = await t.svc.trash(
        { ids: [b1, b2] },
        bin(() => (swapped = true)),
      )
      expect(r2.trashed).toBe(1)
      expect(r2.failed).toEqual([{ name: 'ABP-721.mp4', reason: 'r1의 드라이브가 바뀌었습니다 (일련번호가 다름). 다시 훑은 뒤 하세요' }])
      expect(sent).toEqual(['SSIS-001.mp4', 'IPX-997.mp4'])
      expect(ls(path.join(t.lib, 'a'))).toEqual(['SSIS-002.mp4'])
      expect(ls(path.join(t.lib, 'b'))).toEqual(['ABP-721.mp4'])
      swapped = false
    } finally {
      await t.close()
    }
  })

  it('휴지통에 넣지 못했다는데 파일이 없어진 경우: 실패로 알리고 그 영상 폴더를 다시 훑는다 (자막은 보내지 않는다)', async () => {
    const t = await setup('trash-vanished', (lib) => {
      touch(lib, 'SSIS-001.mp4', 8)
      touch(lib, 'SSIS-001.srt', 2)
    })
    try {
      const a = t.at('SSIS-001.mp4')
      const abs = path.join(t.lib, 'SSIS-001.mp4')
      const r = await t.svc.trash({ ids: [a.id] }, async (p) => {
        fs.renameSync(p, path.join(t.dir, 'gone.mp4'))
        throw new Error('Failed to move item to the recycle bin')
      })
      expect(r.trashed).toBe(0)
      expect(r.failed).toEqual([
        { name: 'SSIS-001.mp4', reason: '휴지통에 넣지 못했다는 답을 받았는데 그 자리에 파일이 없습니다. 윈도우 휴지통을 확인하세요: Failed to move item to the recycle bin' },
      ])
      expect(ls(t.lib)).toEqual(['SSIS-001.srt'])
      expect(videosLog(t)).toContain(`휴지통에 넣지 못함 (그 자리에 없음): ${abs}`)
      await t.svc.scan()
      expect(t.files().some((f) => f.name === 'SSIS-001.mp4')).toBe(false)
    } finally {
      await t.close()
    }
  })

  it('기록 맞추기가 실패해도(썸네일 jpg를 지우지 못함) 경고로 알리고, 훑기 멈춤과 "보내는 중" 표시는 풀린다', async () => {
    const coded = fileId('r1', 'SSIS-001.mp4')
    const t = await setup('trash-settle', (lib) => touch(lib, 'SSIS-001.mp4', 8), {
      media: { [coded]: { d: 100, w: 1920, h: 1080, v: 'h264', size: 8, mtime: MTIME.getTime() } },
      thumbs: { [coded]: { d: 100, ok: true, at: 1 } },
    })
    try {
      const a = t.at('SSIS-001.mp4')
      const bin = fakeTrash(t.dir)
      const real = fs.rmSync
      vi.spyOn(fs, 'rmSync').mockImplementation((p, o) => {
        if (String(p).endsWith('.jpg')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
        return real(p, o)
      })
      const r = await t.svc.trash({ ids: [a.id] }, bin.trashItem)
      // 영상은 이미 휴지통에 있다: 실패로 보이지 않고 경고만
      expect(r.trashed).toBe(1)
      expect(r.failed).toEqual([])
      expect(r.warnings).toEqual([expect.stringMatching(/^휴지통으로 보낸 영상의 영상 정보·썸네일 기록 1개를 지우지 못했습니다 \(영상은 휴지통에 있습니다\): /)])
      expect(videosLog(t)).toContain('영상 정보·썸네일 기록 1개를 지우지 못했습니다')
      // 풀렸는지: 앱 끄기를 기다리지 않고, 훑기가 끝나고, 다른 휴지통·옮기기가 막히지 않는다
      expect(t.svc.cleaning()).toBe(false)
      await t.svc.scan()
      expect(t.files().some((f) => f.id === a.id)).toBe(false)
      vi.restoreAllMocks()
      touch(t.lib, 'SSIS-002.mp4', 8)
      await t.svc.scan()
      expect((await t.svc.trash({ ids: [t.at('SSIS-002.mp4').id] }, bin.trashItem)).trashed).toBe(1)
    } finally {
      await t.close()
    }
  })

  it('목록 고치기가 실패해도 경고로 알리고 풀린다 (다시 훑으면 맞춰진다)', async () => {
    const t = await setup('trash-settle2', (lib) => touch(lib, 'SSIS-001.mp4', 8))
    try {
      const a = t.at('SSIS-001.mp4')
      const bin = fakeTrash(t.dir)
      vi.spyOn(t.svc['store'].index, 'update').mockImplementationOnce(() => {
        throw new Error('목록 저장소 오류')
      })
      const r = await t.svc.trash({ ids: [a.id] }, bin.trashItem)
      expect(r).toMatchObject({ trashed: 1, failed: [], warnings: ['휴지통으로 보낸 파일을 목록에서 바로 빼지 못했습니다 (다시 훑으면 맞춰집니다): 목록 저장소 오류'] })
      expect(t.svc.cleaning()).toBe(false)
      await t.svc.scan()
      expect(t.files().some((f) => f.id === a.id)).toBe(false)
    } finally {
      await t.close()
    }
  })

  it('확장자만 다른 다른 영상도 쓰는 자막은 그 영상도 함께 보낼 때만 보낸다', async () => {
    const t = await setup('trash-twin', (lib) => {
      touch(lib, 'ABP-721.mp4', 8)
      touch(lib, 'ABP-721.mkv', 9)
      touch(lib, 'ABP-721.srt', 2)
    })
    try {
      const mp4 = t.at('ABP-721.mp4')
      const bin = fakeTrash(t.dir)
      const one = await t.svc.trash({ ids: [mp4.id] }, bin.trashItem)
      expect(one).toMatchObject({ trashed: 1, subs: 0, warnings: ['자막 ABP-721.srt은(는) 같은 이름의 다른 영상(확장자만 다름)도 써서 남겼습니다'] })
      expect(ls(t.lib)).toEqual(['ABP-721.mkv', 'ABP-721.srt'])
      await t.svc.scan()
      const both = await t.svc.trash({ ids: [t.at('ABP-721.mkv').id] }, bin.trashItem)
      // 이번에는 남은 영상이 하나뿐이라 그 영상의 자막이다
      expect(both).toMatchObject({ trashed: 1, subs: 1, warnings: [] })
      expect(ls(t.lib)).toEqual([])
    } finally {
      await t.close()
    }
  })

  it('둘을 함께 보내면 함께 쓰는 자막도 보낸다 (둘 다 휴지통으로 간 뒤에)', async () => {
    const t = await setup('trash-twin2', (lib) => {
      touch(lib, 'ABP-721.mp4', 8)
      touch(lib, 'ABP-721.mkv', 9)
      touch(lib, 'ABP-721.srt', 2)
    })
    try {
      const bin = fakeTrash(t.dir)
      const r = await t.svc.trash({ ids: [t.at('ABP-721.mp4').id, t.at('ABP-721.mkv').id] }, bin.trashItem)
      expect(r).toEqual({ trashed: 2, subs: 1, failed: [], warnings: [] })
      expect(bin.sent.map((p) => path.basename(p))).toEqual(['ABP-721.mp4', 'ABP-721.mkv', 'ABP-721.srt'])
    } finally {
      await t.close()
    }
  })
})

describe('함께 쓰는 자막과 실패 순서', () => {
  // 확장자만 다른 두 영상을 함께 골랐는데 하나만 휴지통에 못 넣으면, 남은 영상이 자막을 쓰므로 자막은 남긴다 (앞·뒤 어느 쪽이 실패해도)
  it.each([
    ['앞 영상(mp4)이 실패', 'ABP-721.mp4', 'ABP-721.mkv'],
    ['뒤 영상(mkv)이 실패', 'ABP-721.mkv', 'ABP-721.mp4'],
  ])('%s', async (_, failing, ok) => {
    const t = await setup(`trash-twin-fail-${failing.slice(-3)}`, (lib) => {
      touch(lib, 'ABP-721.mp4', 8)
      touch(lib, 'ABP-721.mkv', 9)
      touch(lib, 'ABP-721.srt', 2)
    })
    try {
      const bin = fakeTrash(t.dir)
      const trashItem = async (p: string) => {
        if (path.basename(p) === failing) throw new Error('Failed to move item to the recycle bin')
        await bin.trashItem(p)
      }
      const r = await t.svc.trash({ ids: [t.at('ABP-721.mp4').id, t.at('ABP-721.mkv').id] }, trashItem)
      expect(r).toMatchObject({ trashed: 1, subs: 0, warnings: ['자막 ABP-721.srt은(는) 같은 이름의 다른 영상(확장자만 다름)도 써서 남겼습니다'] })
      expect(r.failed.map((f) => f.name)).toEqual([failing])
      expect(bin.sent.map((p) => path.basename(p))).toEqual([ok])
      expect(ls(t.lib)).toEqual([failing, 'ABP-721.srt'].sort())
    } finally {
      await t.close()
    }
  })
})

describe('네트워크 직접 삭제', () => {
  it('확인된 네트워크 영상과 자막만 직접 삭제, 다른 파일은 보존한다', async () => {
    const t = await setup('trash-network', (lib) => {
      touch(lib, 'A/SSIS-001.mp4', 8)
      touch(lib, 'A/SSIS-001.ko.srt', 2)
      touch(lib, 'B/SSIS-002.mp4', 9)
    })
    try {
      const a = t.at('A/SSIS-001.mp4')
      const b = t.at('B/SSIS-002.mp4')
      const bin = fakeTrash(t.dir)
      const direct = async (p: string) => p.includes(path.sep + 'A' + path.sep)
      const r = await t.svc.trash({ ids: [a.id, b.id], networkDeleteOk: true }, bin.trashItem, direct)
      expect(r).toEqual({ trashed: 2, subs: 1, deleted: 1, deletedSubs: 1, failed: [], warnings: [] })
      expect(ls(path.join(t.lib, 'A'))).toEqual([])
      expect(bin.sent).toEqual([path.join(t.lib, R('B/SSIS-002.mp4'))])
      expect(t.files()).toHaveLength(0)
      expect(videosLog(t)).toContain('네트워크 직접 삭제: ' + path.join(t.lib, R('A/SSIS-001.mp4')))
    } finally {
      await t.close()
    }
  })

  it.each([false, true])('명시 승인 또는 네트워크 판정이 없으면 휴지통 실패에도 직접 삭제하지 않는다 (승인=%s)', async (approved) => {
    const t = await setup('trash-network-no-fallback', (lib) => {
      touch(lib, 'SSIS-001.mp4', 8)
      touch(lib, 'SSIS-001.srt', 2)
    })
    try {
      const shellTrash = vi.fn(async () => {
        throw new Error('no recycle bin')
      })
      const r = await t.svc.trash({ ids: [t.at('SSIS-001.mp4').id], networkDeleteOk: approved }, shellTrash, async () => !approved)
      expect(r.trashed).toBe(0)
      expect(r.failed).toHaveLength(1)
      expect(shellTrash).toHaveBeenCalledTimes(1)
      expect(ls(t.lib)).toEqual(['SSIS-001.mp4', 'SSIS-001.srt'])
    } finally {
      await t.close()
    }
  })

  it('네트워크 영상 삭제 실패 시 자막 및 목록을 보존한다', async () => {
    const t = await setup('trash-network-fail', (lib) => {
      touch(lib, 'SSIS-001.mp4', 8)
      touch(lib, 'SSIS-001.srt', 2)
    })
    try {
      const a = t.at('SSIS-001.mp4')
      const orig = fs.unlinkSync.bind(fs)
      vi.spyOn(fs, 'unlinkSync').mockImplementation((p) => {
        if (String(p) === path.join(t.lib, 'SSIS-001.mp4')) throw new Error('access denied')
        orig(p)
      })
      const shellTrash = vi.fn(async () => {})
      const r = await t.svc.trash({ ids: [a.id], networkDeleteOk: true }, shellTrash, async () => true)
      expect(r.trashed).toBe(0)
      expect(r.failed[0].reason).toContain('네트워크 직접 삭제 실패')
      expect(shellTrash).not.toHaveBeenCalled()
      expect(ls(t.lib)).toEqual(['SSIS-001.mp4', 'SSIS-001.srt'])
      expect(t.files().map((f) => f.id)).toContain(a.id)
    } finally {
      vi.restoreAllMocks()
      await t.close()
    }
  })

  it('공유 자막은 함께 쓰는 영상이 남아 있으면 직접 삭제하지 않는다', async () => {
    const t = await setup('trash-network-shared', (lib) => {
      touch(lib, 'SSIS-001.mp4', 8)
      touch(lib, 'SSIS-001.mkv', 9)
      touch(lib, 'SSIS-001.srt', 2)
    })
    try {
      const r = await t.svc.trash({ ids: [t.at('SSIS-001.mp4').id], networkDeleteOk: true }, vi.fn(), async () => true)
      expect(r).toMatchObject({ trashed: 1, deleted: 1, subs: 0 })
      expect(ls(t.lib)).toEqual(['SSIS-001.mkv', 'SSIS-001.srt'])
    } finally {
      await t.close()
    }
  })
})

describe('휴지통 요청 다시 확인', () => {
  it('파일 번호 모양(12자리 16진수)만 남기고, 함께 보내기는 true일 때만, 너무 많으면 자르지 않고 거절한다', () => {
    const id = fileId('r1', 'SSIS-001.mp4')
    expect(id).toMatch(/^[0-9a-f]{12}$/)
    expect(trashRequestFrom({ ids: [id, 'a', 3, '0123456789AB', `${id}0`, '../x'], torrentOk: 'yes' })).toEqual({ ids: [id], torrentOk: false })
    expect(trashRequestFrom({ ids: [id], torrentOk: true })).toEqual({ ids: [id], torrentOk: true })
    expect(trashRequestFrom({ ids: [id], networkDeleteOk: true })).toEqual({ ids: [id], torrentOk: false, networkDeleteOk: true })
    expect(trashRequestFrom({ ids: [id], networkDeleteOk: 'true' })).toEqual({ ids: [id], torrentOk: false })
    expect(trashRequestFrom(null)).toEqual({ ids: [], torrentOk: false })
    expect(trashRequestFrom({ ids: 'a' })).toEqual({ ids: [], torrentOk: false })
    // 개수는 거르기 전에 센다 (모양이 틀린 것이 섞여도 넘으면 거절)
    expect(() => trashRequestFrom({ ids: Array.from({ length: MAX_TRASH + 1 }, (_, i) => `f${i}`) })).toThrow(`한 번에 ${MAX_TRASH}개까지 휴지통으로 보낼 수 있습니다`)
  })
})
