// 실제 플레이어·레지스트리 없이 재생 성공/실패 뒤 기록과 분할 재생목록의 경계를 확인한다.
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { shell } from 'electron'
import { videoHandlers } from '../../src/main/ipc/videos'
import { openPlaylist } from '../../src/main/videos/playlist'
import { openInPotPlayer } from '../../src/main/videos/potplayerPlayback'
import { makeService, touch } from './videoFixture'
import { cleanTmp, tmpDir } from './tmp'

vi.mock('electron', () => ({ shell: { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }, dialog: {} }))
vi.mock('../../src/main/videos/potplayerPlayback', () => ({ openInPotPlayer: vi.fn(async () => {}) }))
vi.mock('../../src/main/videos/playlist', async (original) => {
  const actual = await original<typeof import('../../src/main/videos/playlist')>()
  return { ...actual, openPlaylist: vi.fn(actual.openPlaylist) }
})

const potplayerPath = 'D:\\Apps\\PotPlayer\\PotPlayerMini64.exe'
afterAll(cleanTmp)

describe('재생 결과 기록', () => {
  it('단일 재생·최근 파일 재생은 성공한 때만 그 파일로 기록하고 위치 열기는 세지 않는다', async () => {
    const dir = tmpDir('playback-result-')
    const lib = path.join(dir, 'lib')
    touch(lib, 'random.mp4')
    const svc = makeService(dir, { catalog: { isReady: false, busy: false, dbFile: '' } })
    const handlers = videoHandlers(svc, () => null, path.join(dir, 'playlists'), path.join(dir, 'hfr'), () => potplayerPath)
    try {
      await svc.addRoot(lib)
      await svc.scan()
      const file = svc.listing().files[0]
      vi.mocked(openInPotPlayer).mockRejectedValueOnce(new Error('실패'))
      await expect(handlers.play(file.id)).rejects.toThrow('실패')
      expect(svc.playStats().total).toBe(0)
      await handlers.play(file.id)
      expect(openInPotPlayer).toHaveBeenLastCalledWith(path.join(lib, file.name), potplayerPath)
      expect(shell.openPath).not.toHaveBeenCalled()
      const record = svc.recentPlays()[0]
      expect(record.fileId).toBe(file.id)
      expect(svc.playStats().total).toBe(1)
      await handlers.revealRecent(record)
      expect(shell.showItemInFolder).toHaveBeenCalledWith(path.join(lib, file.name))
      expect(svc.playStats().total).toBe(1)
      vi.mocked(openInPotPlayer).mockRejectedValueOnce(new Error('다시 재생 실패'))
      await expect(handlers.playRecent(record)).rejects.toThrow('다시 재생 실패')
      expect(svc.playStats().total).toBe(1)
      await handlers.playRecent(record)
      expect(openInPotPlayer).toHaveBeenLastCalledWith(path.join(lib, file.name), potplayerPath)
      expect(shell.openPath).not.toHaveBeenCalled()
      expect(svc.playStats().total).toBe(2)
      expect(svc.recentPlays().every((r) => r.fileId === file.id)).toBe(true)
    } finally {
      await svc.close()
    }
  })

  it('분할 목록은 순서대로 넘기고 성공한 목록만 기록하며 작품별 횟수와 최근 재생에는 넣지 않는다', async () => {
    const dir = tmpDir('playback-parts-')
    const lib = path.join(dir, 'lib')
    touch(lib, 'SSIS-001 cd1.mp4')
    touch(lib, 'SSIS-001 cd2.mp4')
    const svc = makeService(dir, { catalog: { isReady: false, busy: false, dbFile: '' } })
    const handlers = videoHandlers(svc, () => null, path.join(dir, 'playlists'), path.join(dir, 'hfr'), () => potplayerPath)
    try {
      await svc.addRoot(lib)
      await svc.scan()
      const files = svc.listing().files.sort((a, b) => a.part! - b.part!)
      const ids = files.map((f) => f.id)
      vi.mocked(openInPotPlayer).mockRejectedValueOnce(new Error('목록 재생 실패'))
      await expect(handlers.playlist(ids, '분할')).rejects.toThrow('목록 재생 실패')
      expect(svc.playStats().playlists.count).toBe(0)
      const result = await handlers.playlist(ids, '분할')
      expect(openInPotPlayer).toHaveBeenLastCalledWith(result.file, potplayerPath)
      expect(shell.openPath).not.toHaveBeenCalled()
      const entries = vi.mocked(openPlaylist).mock.calls.at(-1)![2]
      expect(entries.map((e) => e.file)).toEqual(files.map((f) => path.join(lib, f.name)))
      expect(svc.playStats()).toMatchObject({ total: 0, playlists: { count: 1, items: 2 } })
      expect(svc.playedMap()).toEqual({})
      expect(svc.recentPlays()).toEqual([])
    } finally {
      await svc.close()
    }
  })
})

describe('고프레임 재생', () => {
  it('도구가 없으면 준비 안 됨으로 알리고 재생 기록을 남기지 않는다', async () => {
    const dir = tmpDir('playback-hfr-')
    const lib = path.join(dir, 'lib')
    touch(lib, 'random.mp4')
    const svc = makeService(dir, { catalog: { isReady: false, busy: false, dbFile: '' } })
    const handlers = videoHandlers(svc, () => null, path.join(dir, 'playlists'), path.join(dir, 'hfr'), () => potplayerPath)
    try {
      await svc.addRoot(lib)
      await svc.scan()
      expect(await handlers.hfrReady()).toBe(false)
      await expect(handlers.playHfr(svc.listing().files[0].id)).rejects.toThrow('고프레임 재생 도구가 없습니다')
      expect(svc.playStats().total).toBe(0)
    } finally {
      await svc.close()
    }
  })
})
