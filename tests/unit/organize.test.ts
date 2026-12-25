import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ORGANIZE } from '@shared/videoTypes'
import { cleanTmp } from './tmp'
import { exdev, reopen, setup, touch, type Setup } from './moveFixture'

afterAll(cleanTmp)
const configure = (t: Setup, patch: Partial<typeof DEFAULT_ORGANIZE> = {}) =>
  t.svc.setOptions({ organize: { ...DEFAULT_ORGANIZE, sourceRoot: 'r1', sourceDir: 'in', targetRoot: 'r1', targetDir: 'sorted', ...patch } })
function cast(t: Setup) {
  const db = new DatabaseSync(path.join(t.dir, 'catalog.db'))
  db.exec(
    "INSERT INTO actress(id,kanji,kana,romaji) VALUES(10,'山田花子','やまだはなこ','Hanako Yamada'),(20,'田中太郎','たなかたろう','Taro Tanaka'); INSERT INTO work_actress VALUES(1,10,0),(2,10,0),(2,20,1)",
  )
  db.close()
}
describe('배우별 정리', () => {
  it('배우별 목록, 단독/다수, 품번/평점/자막 이동 및 같은 묶음 되돌림', async () => {
    const t = await setup('organize-basic', (a) => {
      touch(a, 'in/SSIS-001 4K ㅁㅁ.mp4')
      touch(a, 'in/SSIS-001 4K ㅁㅁ.ko.srt')
      touch(a, 'in/SSIS-002.mp4')
      touch(a, 'in/ABP-721.mp4')
    })
    try {
      cast(t)
      configure(t)
      expect(t.svc.actorGroups()).toEqual([
        expect.objectContaining({ id: 10, name: '야마다 하나코', ids: expect.any(Array) }),
        expect.objectContaining({ id: 20, name: '타나카 타로' }),
      ])
      const p = t.svc.organizePreview()
      expect(p.rows).toHaveLength(3)
      expect(p.count, p.rows.map((r) => JSON.stringify(r)).join('\n')).toBe(2)
      const r = await t.svc.organizeRun(p.token)
      expect(r.moved, r.failed.map((f) => f.reason).join(';')).toBe(2)
      expect(fs.existsSync(path.join(t.lib, 'sorted', '야마다 하나코 [10]', 'SSIS-001 4K - 야마다 하나코 ㅁㅁ.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, 'sorted', '야마다 하나코 [10]', 'SSIS-001 4K - 야마다 하나코 ㅁㅁ.ko.srt'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, 'sorted', '다수 출연 작품', 'SSIS-002 - 야마다 하나코 & 타나카 타로.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, 'in', 'ABP-721.mp4'))).toBe(true)
      expect((await t.svc.undoMove(r.batch!)).moved).toBe(2)
      expect(fs.existsSync(path.join(t.lib, 'in', 'SSIS-001 4K ㅁㅁ.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, 'in', 'SSIS-001 4K ㅁㅁ.ko.srt'))).toBe(true)
    } finally {
      await t.close()
    }
  })
  it('같은 이름 충돌 및 미리 보기 이후 변경 거절', async () => {
    const t = await setup('organize-conflict', (a) => {
      touch(a, 'in/SSIS-001.mp4')
      touch(a, 'sorted/야마다 하나코 [10]/SSIS-001 - 야마다 하나코.mp4')
    })
    try {
      cast(t)
      configure(t)
      expect(t.svc.organizePreview().count).toBe(0)
      fs.unlinkSync(path.join(t.lib, 'sorted', '야마다 하나코 [10]', 'SSIS-001 - 야마다 하나코.mp4'))
      const p = t.svc.organizePreview()
      expect(p.count).toBe(1)
      touch(t.lib, 'in/SSIS-001.mp4', 9)
      await expect(t.svc.organizeRun(p.token)).rejects.toThrow(/미리/)
      expect(fs.existsSync(path.join(t.lib, 'in', 'SSIS-001.mp4'))).toBe(true)
    } finally {
      await t.close()
    }
  })
  it('다른 드라이브는 추가 허용 후 복사·검증·이름 변경·되돌리기', async () => {
    const t = await setup(
      'organize-cross',
      (a, b) => {
        touch(a, 'in/SSIS-001.mp4')
        touch(a, 'in/SSIS-001.ko.srt')
        fs.mkdirSync(b)
      },
      { moveFs: { sameDrive: () => false, rename: exdev } },
    )
    try {
      cast(t)
      configure(t, { targetRoot: 'r2' })
      expect(t.svc.organizePreview().count).toBe(0)
      configure(t, { targetRoot: 'r2', cross: true })
      const p = t.svc.organizePreview()
      expect(p.count).toBe(1)
      const r = await t.svc.organizeRun(p.token)
      expect(r).toMatchObject({ moved: 1, copied: 1, failed: [] })
      expect(fs.existsSync(path.join(t.lib2, 'sorted', '야마다 하나코 [10]', 'SSIS-001 - 야마다 하나코.ko.srt'))).toBe(true)
      expect((await t.svc.undoMove(r.batch!)).moved).toBe(1)
      expect(fs.existsSync(path.join(t.lib, 'in', 'SSIS-001.ko.srt'))).toBe(true)
    } finally {
      await t.close()
    }
  })
  it('신규 파일만 자동 정리하고 되돌린 파일은 다시 옮기지 않는다', async () => {
    const t = await setup('organize-auto', (a) => touch(a, 'in/SSIS-001.mp4'))
    try {
      cast(t)
      configure(t, { enabled: true })
      await t.svc['organizeTick']()
      expect(t.svc.moves()).toHaveLength(0)
      touch(t.lib, 'in/SSIS-002.mp4')
      await t.svc.scan()
      await t.svc['organizeTick']()
      expect(t.svc.moves()).toHaveLength(1)
      const r = t.svc.moves()[0]
      expect((await t.svc.undoMove(r.batch)).moved).toBe(1)
      await t.svc.scan()
      await t.svc['organizeTick']()
      expect(t.svc.moves()).toHaveLength(1)
      expect(fs.existsSync(path.join(t.lib, 'in', 'SSIS-002.mp4'))).toBe(true)
    } finally {
      await t.close()
    }
  })
  it('qBittorrent 저장 폴더와 입력 중인 파일 보존', async () => {
    const t = await setup('organize-protected', (a) => {
      touch(a, 'in/shared/SSIS-001.mp4')
      touch(a, 'in/SSIS-002.mp4')
      fs.utimesSync(path.join(a, 'in', 'SSIS-002.mp4'), new Date(), new Date())
    })
    try {
      cast(t)
      t.svc['deps'].qbit = () => ({ save: path.join(t.lib, 'in', 'shared'), temp: null })
      configure(t)
      const p = t.svc.organizePreview()
      expect(p.count).toBe(0)
      expect(p.rows.map((r) => r.reason).join(' ')).toMatch(/qBittorrent.*안정|안정.*qBittorrent/)
    } finally {
      await t.close()
    }
  })
  it('배우 ID가 같으면 DB 이름 변경 뒤에도 기존 폴더 사용', async () => {
    const t = await setup('organize-actor-id', (a) => touch(a, 'in/SSIS-001.mp4'))
    try {
      cast(t)
      configure(t)
      expect((await t.svc.organizeRun(t.svc.organizePreview().token)).moved).toBe(1)
      const db = new DatabaseSync(path.join(t.dir, 'catalog.db'))
      db.exec("UPDATE actress SET kanji='佐藤花子', kana='さとうはなこ', romaji='Hanako Sato' WHERE id=10")
      db.close()
      touch(t.lib, 'in/IPX-997.mp4')
      const db2 = new DatabaseSync(path.join(t.dir, 'catalog.db'))
      db2.exec('INSERT INTO work_actress VALUES(3,10,0)')
      db2.close()
      await t.svc.scan()
      expect((await t.svc.organizeRun(t.svc.organizePreview().token)).moved).toBe(1)
      expect(fs.existsSync(path.join(t.lib, 'sorted', '야마다 하나코 [10]', 'IPX-997 - 야마다 하나코.mp4'))).toBe(true)
    } finally {
      await t.close()
    }
  })
  it('다른 드라이브 이름 변경 도중 중단돼도 영상과 자막 이름 복구', async () => {
    let t = await setup(
      'organize-recover',
      (a, b) => {
        touch(a, 'in/SSIS-001.mp4')
        touch(a, 'in/SSIS-001.ko.srt')
        fs.mkdirSync(b)
      },
      { moveFs: { sameDrive: () => false, rename: exdev } },
    )
    try {
      cast(t)
      configure(t, { targetRoot: 'r2', cross: true })
      const link = fs.linkSync
      const spy = vi.spyOn(fs, 'linkSync').mockImplementation((a, b) => {
        if (String(a).endsWith('.tmp') && String(b).endsWith('.srt')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        return link(a, b)
      })
      const r = await t.svc.organizeRun(t.svc.organizePreview().token)
      expect(r.moved).toBe(1)
      spy.mockRestore()
      await t.close()
      t = await reopen(t)
      expect(fs.existsSync(path.join(t.lib2, 'sorted', '야마다 하나코 [10]', 'SSIS-001 - 야마다 하나코.ko.srt'))).toBe(true)
      expect(t.svc.moveJournal()).toBeNull()
    } finally {
      vi.restoreAllMocks()
      await t.close()
    }
  }, 30_000)
  it('같은 드라이브 영상 이동 뒤 자막 중단을 복구하고 원래 이름으로 되돌린다', async () => {
    let t = await setup('organize-same-recover', (a) => {
      touch(a, 'in/SSIS-001.mp4')
      touch(a, 'in/SSIS-001.ko.srt')
    })
    try {
      cast(t)
      configure(t)
      const real = fs.linkSync
      vi.spyOn(fs, 'linkSync').mockImplementation((a, b) => {
        if (String(a).endsWith('.srt')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        return real(a, b)
      })
      const r = await t.svc.organizeRun(t.svc.organizePreview().token)
      expect(r.moved).toBe(1)
      expect(t.svc.moveJournal()).not.toBeNull()
      vi.restoreAllMocks()
      await t.close()
      t = await reopen(t)
      expect(t.svc.moveJournal()).toBeNull()
      expect(fs.existsSync(path.join(t.lib, 'sorted', '야마다 하나코 [10]', 'SSIS-001 - 야마다 하나코.ko.srt'))).toBe(true)
      expect((await t.svc.undoMove(r.batch!)).moved).toBe(1)
      expect(fs.existsSync(path.join(t.lib, 'in', 'SSIS-001.ko.srt'))).toBe(true)
    } finally {
      vi.restoreAllMocks()
      await t.close()
    }
  }, 30000)
  it('한글 이름 직접 수정 우선, 수정 전 미리 보기의 토큰 거절, 한글이 없는 이름은 원본 보존', async () => {
    const t = await setup('organize-ko-override', (a) => {
      touch(a, 'in/SSIS-001.mp4')
      touch(a, 'in/ABP-721.mp4')
    })
    try {
      cast(t)
      const db = new DatabaseSync(path.join(t.dir, 'catalog.db'))
      db.exec("INSERT INTO actress(id,kanji) VALUES(30,'未知名'); INSERT INTO work_actress VALUES(4,30,0)")
      db.close()
      let overrides: Record<string, string> = {}
      t.svc['deps'].nameOverrides = () => overrides
      configure(t)
      const original = t.svc.organizePreview()
      expect(original.count).toBe(1)
      expect(original.rows.find((r) => r.from.includes('ABP-721'))?.reason).toContain('한글 배우 이름')
      overrides = { 'actress:10': '사용자 이름' }
      await expect(t.svc.organizeRun(original.token)).rejects.toThrow(/미리/)
      expect(t.svc.actorGroups().find((g) => g.id === 10)).toMatchObject({ name: '사용자 이름', originalName: '山田花子' })
      const preview = t.svc.organizePreview()
      expect(preview.count).toBe(1)
      expect((await t.svc.organizeRun(preview.token)).moved).toBe(1)
      expect(fs.existsSync(path.join(t.lib, 'sorted', '사용자 이름 [10]', 'SSIS-001 - 사용자 이름.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, 'in', 'ABP-721.mp4'))).toBe(true)
    } finally {
      await t.close()
    }
  })
  it('동일 한글 이름의 배우는 DB 전체에서 ID로 구분한다', async () => {
    const t = await setup('organize-ko-homonym', (a) => {
      touch(a, 'in/SSIS-001.mp4')
      touch(a, 'in/IPX-997.mp4')
    })
    try {
      cast(t)
      const db = new DatabaseSync(path.join(t.dir, 'catalog.db'))
      db.exec("INSERT INTO actress(id,kanji,kana,romaji) VALUES(30,'山田華子','やまだはなこ','Hanako Yamada'); INSERT INTO work_actress VALUES(3,30,0)")
      db.close()
      configure(t)
      const p = t.svc.organizePreview()
      expect(p.count).toBe(2)
      expect((await t.svc.organizeRun(p.token)).moved).toBe(2)
      expect(fs.existsSync(path.join(t.lib, 'sorted', '야마다 하나코 [10]', 'SSIS-001 - 야마다 하나코.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, 'sorted', '야마다 하나코 [30]', 'IPX-997 - 야마다 하나코.mp4'))).toBe(true)
    } finally {
      await t.close()
    }
  })
  it('기존 일본어 폴더의 영상은 그대로 보관하며 빈 폴더 기록은 한글로 바꾼다', async () => {
    const oldKey = JSON.stringify(['r1', 'sorted', 10])
    const t = await setup(
      'organize-ko-legacy',
      (a) => {
        touch(a, 'in/SSIS-001.mp4')
        touch(a, 'sorted/山田花子/IPX-997.mp4')
      },
      { state: { organizeHomes: { [oldKey]: '山田花子' } } },
    )
    try {
      cast(t)
      configure(t)
      const blocked = t.svc.organizePreview()
      expect(blocked.count).toBe(0)
      expect(blocked.rows[0].reason).toContain('기존 일본어 배우 폴더')
      expect(fs.existsSync(path.join(t.lib, 'sorted', '山田花子', 'IPX-997.mp4'))).toBe(true)
      // 사용자가 기존 이동을 되돌려 해당 폴더가 비었을 때를 모사한다.
      fs.renameSync(path.join(t.lib, 'sorted', '山田花子', 'IPX-997.mp4'), path.join(t.lib, 'IPX-997.mp4'))
      const p = t.svc.organizePreview()
      expect(p.count).toBe(1)
      expect((await t.svc.organizeRun(p.token)).moved).toBe(1)
      expect(fs.existsSync(path.join(t.lib, 'sorted', '야마다 하나코 [10]', 'SSIS-001 - 야마다 하나코.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, 'IPX-997.mp4'))).toBe(true)
    } finally {
      await t.close()
    }
  })
  it('원본과 정리 대상이 같은 드라이브 최상위면 바로 아래 파일만 정리하고 기존 폴더는 그대로 둔다', async () => {
    const t = await setup('organize-root-direct', (a) => {
      touch(a, 'SSIS-001.mp4')
      touch(a, 'SSIS-001.ko.srt')
      touch(a, '야마다 하나코/IPX-997.mp4')
      touch(a, '기타 폴더/SSIS-002.mp4')
    })
    try {
      cast(t)
      configure(t, { sourceDir: '', targetDir: '' })
      const p = t.svc.organizePreview()
      expect(p.count).toBe(1)
      expect(p.rows).toHaveLength(1)
      expect(p.rows[0].to).toBe(path.join(t.lib, '야마다 하나코 [10]', 'SSIS-001 - 야마다 하나코.mp4'))
      const r = await t.svc.organizeRun(p.token)
      expect(r.moved).toBe(1)
      expect(fs.existsSync(path.join(t.lib, '야마다 하나코 [10]', 'SSIS-001 - 야마다 하나코.ko.srt'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, '야마다 하나코', 'IPX-997.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, '기타 폴더', 'SSIS-002.mp4'))).toBe(true)
      expect(t.svc.organizePreview().count).toBe(0)
      expect((await t.svc.undoMove(r.batch!)).moved).toBe(1)
      expect(fs.existsSync(path.join(t.lib, 'SSIS-001.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, 'SSIS-001.ko.srt'))).toBe(true)
      expect(() => configure(t, { sourceDir: '기타 폴더', targetDir: '' })).toThrow(/상위 폴더/)
    } finally {
      await t.close()
    }
  })
  it('같은 폴더 자동 정리: 새로운 직접 파일만 이동하며 하위 폴더·되돌린 파일은 다시 이동하지 않는다', async () => {
    const t = await setup('organize-root-auto', (a) => touch(a, 'SSIS-001.mp4'))
    try {
      cast(t)
      configure(t, { sourceDir: '', targetDir: '', enabled: true })
      await t.svc['organizeTick']()
      expect(t.svc.moves()).toHaveLength(0)
      touch(t.lib, 'SSIS-002.mp4')
      touch(t.lib, '다른 폴더/SSIS-001 4K.mp4')
      await t.svc.scan()
      await t.svc['organizeTick']()
      expect(t.svc.moves()).toHaveLength(1)
      const m = t.svc.moves()[0]
      expect(fs.existsSync(path.join(t.lib, '다수 출연 작품', 'SSIS-002 - 야마다 하나코 & 타나카 타로.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, '다른 폴더', 'SSIS-001 4K.mp4'))).toBe(true)
      expect((await t.svc.undoMove(m.batch)).moved).toBe(1)
      await t.svc.scan()
      await t.svc['organizeTick']()
      expect(t.svc.moves()).toHaveLength(1)
      expect(fs.existsSync(path.join(t.lib, 'SSIS-002.mp4'))).toBe(true)
    } finally {
      await t.close()
    }
  })
  it('incoming에서 상위 폴더로 배우별 및 미분류 이동, 다른 폴더 보호, 자막과 이름 충돌 보존', async () => {
    const t = await setup('organize-incoming', (a) => {
      touch(a, 'incoming/SSIS-001.mp4')
      touch(a, 'incoming/SSIS-001.ko.srt')
      touch(a, 'incoming/묶음/SSIS-002.mp4')
      touch(a, 'incoming/ABP-721.mp4')
      touch(a, 'incoming/ABP-721.srt')
      touch(a, 'incoming/unknown.mp4')
      touch(a, '미분류/unknown.mp4', 7)
      touch(a, '미분류/other.mp4')
      touch(a, '기타 폴더/IPX-997.mp4')
      touch(a, 'incoming/아직 받는 중.mp4')
      fs.utimesSync(path.join(a, 'incoming', '아직 받는 중.mp4'), new Date(), new Date())
    })
    try {
      cast(t)
      configure(t, { sourceDir: 'incoming', targetDir: '', enabled: true })
      const p = t.svc.organizePreview()
      expect(p.count, JSON.stringify(p.rows)).toBe(4)
      expect(p.rows.filter((r) => r.note)).toHaveLength(2)
      await t.svc['organizeTick']()
      expect(t.svc.moves()).toHaveLength(4)
      expect(fs.existsSync(path.join(t.lib, '야마다 하나코 [10]', 'SSIS-001 - 야마다 하나코.ko.srt'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, '다수 출연 작품', 'SSIS-002 - 야마다 하나코 & 타나카 타로.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, '미분류', 'ABP-721.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, '미분류', 'ABP-721.srt'))).toBe(true)
      expect(fs.statSync(path.join(t.lib, '미분류', 'unknown.mp4')).size).toBe(7)
      expect(fs.existsSync(path.join(t.lib, '미분류', '중복 2', 'unknown.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, 'incoming', '아직 받는 중.mp4'))).toBe(true)
      expect(fs.existsSync(path.join(t.lib, '기타 폴더', 'IPX-997.mp4'))).toBe(true)
      await t.svc['organizeTick'](true)
      expect(t.svc.moves()).toHaveLength(4)
    } finally {
      await t.close()
    }
  })
  it('incoming 시작 시 기존 대기 영상 처리하고 실행 중 다른 프로그램에서 들어온 영상도 다시 훑는다', async () => {
    let t = await setup('organize-incoming-start', (a) => touch(a, 'incoming/SSIS-001.mp4'))
    try {
      cast(t)
      configure(t, { sourceDir: 'incoming', targetDir: '', enabled: true })
      await t.close()
      t = await reopen(t)
      await vi.waitFor(() => expect(t.svc.moves()).toHaveLength(1), { timeout: 10000 })
      expect(fs.existsSync(path.join(t.lib, '야마다 하나코 [10]', 'SSIS-001 - 야마다 하나코.mp4'))).toBe(true)
      await vi.waitFor(() => expect(t.svc['autoOrganizing']).toBe(false), { timeout: 10000 })
      touch(t.lib, 'incoming/new unknown.mp4')
      await t.svc['organizeTick'](true)
      expect(fs.existsSync(path.join(t.lib, '미분류', 'new unknown.mp4'))).toBe(true)
      const m = t.svc.moves().find((m) => m.to[1].includes('new unknown.mp4'))!
      expect((await t.svc.undoMove(m.batch)).moved).toBe(1)
      await t.svc['organizeTick'](true)
      expect(fs.existsSync(path.join(t.lib, 'incoming', 'new unknown.mp4'))).toBe(true)
    } finally {
      await t.close()
    }
  })
  it('incoming DB를 사용할 수 없거나 qBittorrent 저장 폴더일 때는 미분류로 보내지 않는다', async () => {
    const t = await setup('organize-incoming-protect', (a) => touch(a, 'incoming/unknown.mp4'))
    try {
      cast(t)
      configure(t, { sourceDir: 'incoming', targetDir: '', enabled: true })
      t.svc['deps'].qbit = () => ({ save: path.join(t.lib, 'incoming'), temp: null })
      expect(t.svc.organizePreview().count).toBe(0)
      t.svc['deps'].qbit = () => ({ save: null, temp: null })
      const db = path.join(t.dir, 'catalog.db')
      const offline = path.join(t.dir, 'catalog-offline.db')
      fs.renameSync(db, offline)
      try {
        expect(() => t.svc.organizePreview()).toThrow(/작품 데이터/)
        await t.svc['organizeTick']()
        expect(fs.existsSync(path.join(t.lib, 'incoming', 'unknown.mp4'))).toBe(true)
        expect(t.svc.moves()).toHaveLength(0)
      } finally {
        fs.renameSync(offline, db)
      }
    } finally {
      await t.close()
    }
  })
})
