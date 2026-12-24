// 내 영상: 폴더 훑기·품번 정하기·이름 바꾸기·드라이브 찾기. 가짜 영상(몇 바이트)을 tests/.tmp에 만들어 확인한다.
// 중복 정리는 dedupe.test.ts, 공용 도구(가짜 워커·시험용 VideoService·작은 작품 DB)는 videoFixture.ts.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import type { Worker } from 'node:worker_threads'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { playKey, type PlayEntry, type VideoFile, type VideoListing, type VideosAdded } from '@shared/videoTypes'
import { carryAssigned, markMovedRenames, stampFirstSeen } from '../../src/main/videos/carry'
import { CatalogReader, type CatalogLookup } from '../../src/main/videos/catalogReader'
import { locate, volumeOf } from '../../src/main/videos/drives'
import { isInside, parseQbitIni } from '../../src/main/videos/qbit'
import { applyRename, planRename, undoRename } from '../../src/main/videos/rename'
import { fileKey, scanRoot, type ScanOptions, type ScanRoot } from '../../src/main/videos/scan'
import { MediaQueue, parseDuration, parseProbe } from '../../src/main/videos/thumbs'
import { buildPlaylist, playlistName, writePlaylist } from '../../src/main/videos/playlist'
import { SaveWatcher, videoSignature } from '../../src/main/videos/watch'
import { cleanTmp, tmpDir } from './tmp'
import { makeCatalog, makeService, touch, WORKS } from './videoFixture'

afterAll(cleanTmp)

const fakeLookup: CatalogLookup = {
  work: (code) => (WORKS[code] ? { id: WORKS[code].id, title: WORKS[code].title } : null),
  hasPrefix: (p) => Object.keys(WORKS).some((c) => c.startsWith(`${p}-`)),
  actresses: (id) => Object.values(WORKS).find((w) => w.id === id)?.cast ?? [],
}

/** 실제 폴더 모양을 흉내 낸 영상 폴더 */
function makeLibrary(root: string): void {
  touch(root, 'site800.com@SSIS-001.mp4')
  touch(root, 'site800.com@SSIS-001.srt', 2)
  touch(root, 'site800.com@SSIS-001.ko.srt', 2)
  touch(root, '[Abc.la]abp-721cd1.mp4')
  touch(root, '[Abc.la]abp-721cd2.mp4')
  touch(root, 'EPORNER.COM - [w2f] I.P.X-997 - Yume Nishimiya.mp4')
  touch(root, 'ipx100.mp4')
  touch(root, 'FC2-PPV-1234567.mp4')
  touch(root, 'MIUM-999.mp4')
  touch(root, 'ZZZQ-001.mp4')
  touch(root, 'random clip.mp4')
  touch(root, 'empty.mp4', 0)
  touch(root, 'SSIS-007.mp4.!qB')
  touch(root, 'SSIS-002/video.mp4')
  touch(root, '서양/SSIS-001.mp4')
  touch(root, '백업/SSIS-001.mp4')
  touch(root, '불완전한토렌트/SSIS-001.mp4')
  touch(root, '타카세 유나/DVD1/VIDEO_TS/VIDEO_TS.IFO', 2)
  touch(root, '타카세 유나/DVD1/VIDEO_TS/VTS_01_1.VOB', 20)
  touch(root, '타카세 유나/DVD1/VIDEO_TS/VTS_01_2.VOB', 20)
  // VIDEO_TS 없이 VOB만 든 DVD 폴더 (폴더 이름이 품번)
  touch(root, '타카세 유나/ipx100/VTS_01_1.VOB', 10)
  touch(root, '타카세 유나/ipx100/VTS_01_2.VOB', 10)
  touch(root, 'abcd.cc@259LUXU-1216.mp4')
}

const byName = (files: VideoFile[], name: string) => {
  const f = files.find((x) => x.name === name)
  if (!f) throw new Error(`없음: ${name}`)
  return f
}

describe('폴더 훑기와 품번 정하기', () => {
  const dir = tmpDir('videos-scan-')
  const root = path.join(dir, 'lib')
  makeLibrary(root)
  const scanRootDef: ScanRoot = { id: 'r1', path: root, rules: { 서양: 'nocode', 백업: 'skip' } }
  const opts: ScanOptions = { assigned: {}, skipDirs: [path.join(root, '불완전한토렌트')] }
  const scan = scanRoot(scanRootDef, fakeLookup, opts)

  it('영상만 센다 (빈 파일·받는 중·건너뛸 폴더 제외, DVD는 하나로)', () => {
    expect(scan.ok).toBe(true)
    const names = scan.files.map((f) => f.rel).sort()
    expect(names).not.toContain('empty.mp4')
    expect(names.some((n) => n.includes('백업') || n.includes('불완전한토렌트') || n.endsWith('.!qB'))).toBe(false)
    const dvd = scan.files.filter((f) => f.dvd)
    expect(dvd).toHaveLength(2)
    expect(byName(dvd, 'DVD1')).toMatchObject({ size: 40, kind: 'none' })
    expect(byName(dvd, 'DVD1').rel).toMatch(/VIDEO_TS\.IFO$/)
    // 폴더 이름의 품번은 하이픈이 없어 검수 대기
    expect(byName(dvd, 'ipx100')).toMatchObject({ size: 20, kind: 'none', review: { code: 'IPX-100', how: 'plain' } })
  })

  it('MGS 아마추어는 데이터 밖 품번', () => {
    expect(byName(scan.files, 'abcd.cc@259LUXU-1216.mp4')).toMatchObject({ kind: 'outside', code: 'LUXU-1216' })
  })

  it('보통 품번·분할·자막', () => {
    expect(byName(scan.files, 'site800.com@SSIS-001.mp4')).toMatchObject({ kind: 'catalog', code: 'SSIS-001', how: 'name', subs: 2 })
    expect(byName(scan.files, '[Abc.la]abp-721cd2.mp4')).toMatchObject({ kind: 'catalog', code: 'ABP-721', part: 2 })
  })

  it('위 폴더 이름으로 정한다', () => {
    expect(byName(scan.files, 'video.mp4')).toMatchObject({ kind: 'catalog', code: 'SSIS-002', how: 'folder' })
  })

  it('점·하이픈 없는 이름은 검수 대기 (배우 이름 확인)', () => {
    const dotted = byName(scan.files, 'EPORNER.COM - [w2f] I.P.X-997 - Yume Nishimiya.mp4')
    expect(dotted).toMatchObject({ kind: 'none', code: null })
    expect(dotted.review).toMatchObject({ code: 'IPX-997', how: 'dotted', workId: 4, actressMatch: true })
    expect(byName(scan.files, 'ipx100.mp4').review).toMatchObject({ code: 'IPX-100', how: 'plain', actressMatch: false })
  })

  it('데이터 밖 품번과 품번 없음', () => {
    expect(byName(scan.files, 'FC2-PPV-1234567.mp4')).toMatchObject({ kind: 'outside', code: 'FC2-PPV-1234567' })
    // 계열은 있지만 번호가 데이터에 없음: 표지만 찾는다
    expect(byName(scan.files, 'MIUM-999.mp4')).toMatchObject({ kind: 'outside', code: 'MIUM-999' })
    // 모르는 계열은 오인식일 수 있어 품번 없음
    expect(byName(scan.files, 'ZZZQ-001.mp4')).toMatchObject({ kind: 'none', review: null })
    expect(byName(scan.files, 'random clip.mp4')).toMatchObject({ kind: 'none', review: null })
  })

  it('품번 없는 폴더는 찾지 않는다', () => {
    const f = scan.files.find((x) => x.rel === path.join('서양', 'SSIS-001.mp4'))
    expect(f).toMatchObject({ kind: 'none', how: 'nocode' })
  })

  it('사용자가 정한 품번이 이름보다 앞선다', () => {
    const again = scanRoot(scanRootDef, fakeLookup, {
      ...opts,
      assigned: { [fileKey('r1', 'random clip.mp4')]: 'SSIS-002', [fileKey('r1', 'ipx100.mp4')]: null },
    })
    expect(byName(again.files, 'random clip.mp4')).toMatchObject({ kind: 'catalog', code: 'SSIS-002', how: 'assigned' })
    expect(byName(again.files, 'ipx100.mp4')).toMatchObject({ kind: 'none', how: 'assigned', review: null })
  })

  it('없는 폴더는 실패로 알린다', () => {
    const r = scanRoot({ id: 'x', path: path.join(dir, 'missing'), rules: {} }, fakeLookup, opts)
    expect(r.ok).toBe(false)
    expect(r.error).toBeTruthy()
  })

  it('실제 DB 조회 (읽기 전용)', () => {
    const reader = new CatalogReader(makeCatalog(dir))
    try {
      expect(reader.work('IPX-997')).toEqual({ id: 4, title: '作品4' })
      expect(reader.work('IPX-998')).toBeNull()
      expect(reader.hasPrefix('IPX')).toBe(true)
      expect(reader.hasPrefix('ZZZQ')).toBe(false)
      expect(reader.actresses(4)).toEqual(['Yume Nishimiya', '西宮ゆめ'])
    } finally {
      reader.close()
    }
  })
})

describe('옮긴 파일의 정한 품번', () => {
  // rel은 윈도우 훑기가 만든 모양(\ 구분)이라 이름·폴더도 윈도우 규칙(path.win32)으로 뗀다 (리눅스에서도 같은 가짜 파일이 되게)
  const file = (root: string, rel: string, size = 100): VideoFile => ({
    id: rel,
    root,
    rel,
    name: path.win32.basename(rel),
    dir: path.win32.dirname(rel) === '.' ? '' : path.win32.dirname(rel),
    size,
    mtime: 1,
    kind: 'none',
    code: null,
    how: 'name',
    part: null,
    subs: 0,
    dvd: false,
    review: null,
  })

  it('사라진 경로의 기록을 이름·크기가 같은 파일로 옮긴다 (대소문자 무시, 같은 폴더 먼저)', () => {
    const assigned = { [fileKey('a', 'old\\Clip.mp4')]: { code: 'SSIS-001', name: 'Clip.mp4', size: 100 } }
    const files = [file('b', 'clip.mp4'), file('a', 'new\\clip.mp4'), file('a', 'other.mp4')]
    const r = carryAssigned(assigned, new Set(['a']), files)
    expect(r.moved).toEqual([[fileKey('a', 'old\\Clip.mp4'), fileKey('a', 'new\\clip.mp4')]])
    expect(r.assigned).toEqual({ [fileKey('a', 'new\\clip.mp4')]: { code: 'SSIS-001', name: 'clip.mp4', size: 100 } })
  })

  it('크기가 다르거나, 이미 품번을 정한 파일이거나, 그 폴더를 훑지 않았으면 그대로 둔다', () => {
    const assigned = {
      [fileKey('a', 'x.mp4')]: { code: 'SSIS-001', name: 'x.mp4', size: 100 },
      [fileKey('a', 'sub\\y.mp4')]: { code: null, name: 'y.mp4', size: 100 },
      [fileKey('a', 'y.mp4')]: { code: 'SSIS-002', name: 'y.mp4', size: 100 },
    }
    const files = [file('a', 'sub\\x.mp4', 99), file('a', 'sub\\y.mp4')]
    const r = carryAssigned(assigned, new Set(['a']), files)
    expect(r.moved).toEqual([])
    expect(r.assigned).toBe(assigned)
    // 빠진 드라이브(훑지 않은 폴더)의 기록은 사라졌는지 모르므로 옮기지 않는다
    const off = carryAssigned({ [fileKey('e', 'z.mp4')]: { code: 'IPX-100', name: 'z.mp4', size: 100 } }, new Set(['a']), [file('a', 'z.mp4')])
    expect(off.moved).toEqual([])
  })

  it('예전 기록(이름·크기 없음)은 지금 파일로 채운다', () => {
    const r = carryAssigned({ [fileKey('a', 'x.mp4')]: { code: 'SSIS-001' } }, new Set(['a']), [file('a', 'x.mp4', 42)])
    expect(r.assigned[fileKey('a', 'x.mp4')]).toEqual({ code: 'SSIS-001', name: 'x.mp4', size: 42 })
  })

  it('바꾼 이름이 사라진 기록은 옮겨짐으로 표시한다', () => {
    const entry = { id: '1', root: 'a', from: 'ipx100.mp4', to: 'ipx-100.mp4', subs: [], at: 1, undone: false }
    const moved = markMovedRenames([entry], new Set(['a']), [file('a', 'sub\\ipx-100.mp4')])
    expect(moved[0].moved).toBe(true)
    const same = [entry]
    expect(markMovedRenames(same, new Set(['a']), [file('a', 'IPX-100.mp4')])).toBe(same)
    expect(markMovedRenames(same, new Set(['b']), [])).toBe(same)
  })
})

describe('새로 들어온 영상', () => {
  // rel은 윈도우 훑기가 만든 모양(\ 구분)이라 이름도 윈도우 규칙(path.win32)으로 뗀다 (리눅스에서도 같은 가짜 파일이 되게)
  const file = (root: string, rel: string, size = 100, firstSeen?: number): VideoFile => ({
    id: `${root}:${rel}`,
    root,
    rel,
    name: path.win32.basename(rel),
    dir: '',
    size,
    mtime: 1,
    kind: 'none',
    code: null,
    how: 'name',
    part: null,
    subs: 0,
    dvd: false,
    review: null,
    ...(firstSeen !== undefined ? { firstSeen } : {}),
  })

  it('처음 본 때: 처음 훑는 폴더는 0, 전에 본 파일은 그대로, 옮기거나 복사한 파일은 원래 값, 나머지는 지금', () => {
    expect(stampFirstSeen({}, 'a', [file('a', 'x.mp4')], 500)).toEqual({ files: [{ ...file('a', 'x.mp4'), firstSeen: 0 }], added: [] })
    const prev = { a: [file('a', 'old.mp4', 100), file('a', 'kept.mp4', 7, 300)], b: [file('b', 'moved.mp4', 50, 200)] }
    const r = stampFirstSeen(prev, 'a', [file('a', 'old.mp4', 100), file('a', 'kept.mp4', 7), file('a', 'sub\\moved.mp4', 50), file('a', 'new.mp4', 9)], 900)
    expect(r.files.map((f) => [f.name, f.firstSeen])).toEqual([
      ['old.mp4', 0],
      ['kept.mp4', 300],
      ['moved.mp4', 200],
      ['new.mp4', 900],
    ])
    expect(r.added.map((f) => f.name)).toEqual(['new.mp4'])
  })

  it('저장 폴더의 영상 수·크기 합: 받는 중 폴더(대소문자 무시)·받는 중 파일·영상 아닌 파일·6단계보다 깊은 곳은 뺀다', async () => {
    const dir = tmpDir('videos-sig-')
    const temp = path.join(dir, 'Incomplete')
    touch(dir, 'a.mp4', 10)
    touch(dir, 'b.MKV', 20)
    touch(dir, 'c.mp4.!qB', 40)
    touch(dir, 'd.part', 40)
    touch(dir, 'note.txt', 40)
    touch(dir, 'incomplete/x.mp4', 40) // 받는 중 폴더 (이름의 대소문자만 다르다)
    touch(dir, 'Incomplete/sub/y.mp4', 40)
    touch(dir, '1/2/3/4/5/6/six.mp4', 3) // 6단계 폴더까지는 본다
    touch(dir, '1/2/3/4/5/6/7/seven.mp4', 40) // 그 아래는 보지 않는다
    for (let i = 0; i < 30; i++) touch(dir, `many/f${i}/v${i}.avi`, 1)
    expect(await videoSignature(dir, temp)).toBe('33:63')
    expect(await videoSignature(dir, null)).toBe('35:143')
    expect(await videoSignature(path.join(dir, 'nope'), temp)).toBe('0:0')
    // 크기가 늘면 달라진다
    touch(dir, 'a.mp4', 11)
    expect(await videoSignature(dir, temp)).toBe('33:64')
  })

  it('저장 폴더 지켜보기: 크기를 재는 동안 지켜보기를 끄면(앱 끄기) 알리지 않는다 (재기는 비동기라 그사이 끌 수 있다)', async () => {
    const dir = tmpDir('videos-watch-close-')
    const settled: string[] = []
    const w = new SaveWatcher({ temp: () => null, onSettled: (d) => settled.push(d), debounceMs: 30, stableMs: 30 })
    const real = fs.promises.readdir
    const reads: string[] = []
    const spy = vi.spyOn(fs.promises, 'readdir').mockImplementation(((p: fs.PathLike, o: never) => {
      reads.push(String(p))
      // 두 번째 재기(멈췄는지 확인)를 하는 도중에 끈다
      if (reads.length === 2) w.close()
      return real(p, o)
    }) as typeof fs.promises.readdir)
    try {
      w.watch(dir)
      touch(dir, 'SSIS-002.mp4', 30)
      await new Promise((r) => setTimeout(r, 400))
      expect(reads).toEqual([path.resolve(dir), path.resolve(dir)])
      expect(settled).toEqual([])
    } finally {
      spy.mockRestore()
      w.close()
    }
  })

  it('저장 폴더 지켜보기: 받는 중 폴더·파일은 빼고, 크기가 멈추면 알린다', async () => {
    const dir = tmpDir('videos-watch-')
    const temp = path.join(dir, '불완전한토렌트')
    fs.mkdirSync(temp, { recursive: true })
    expect(await videoSignature(dir, temp)).toBe('0:0')
    const settled: string[] = []
    const w = new SaveWatcher({ temp: () => temp, onSettled: (d) => settled.push(d), debounceMs: 100, stableMs: 100 })
    w.watch(dir)
    try {
      touch(temp, 'SSIS-001.mp4', 30)
      touch(dir, 'SSIS-002.mp4.!qB', 30)
      touch(dir, 'note.txt', 3)
      await new Promise((r) => setTimeout(r, 500))
      expect(settled).toEqual([])
      touch(dir, 'SSIS-002.mp4', 30)
      await new Promise((r) => setTimeout(r, 600))
      expect(settled).toEqual([path.resolve(dir)])
      expect(await videoSignature(dir, temp)).toBe('1:30')
    } finally {
      w.close()
    }
  })
})

describe('이어서 재생 (재생목록)', () => {
  it('확장 M3U: 제목·길이, 줄바꿈은 지운다', () => {
    const text = buildPlaylist([
      { file: 'E:/a/SSIS-001.mp4', title: 'SSIS-001 · 첫 작품', duration: 7200.4 },
      { file: 'E:/b/clip.mkv', title: 'clip\nname', duration: null },
    ])
    expect(text.split('\r\n')).toEqual(['#EXTM3U', '#EXTINF:7200,SSIS-001 · 첫 작품', 'E:/a/SSIS-001.mp4', '#EXTINF:-1,clip name', 'E:/b/clip.mkv', ''])
  })

  it('재생목록 파일 이름', () => {
    expect(playlistName('내 영상: 새로 들어온 것?')).toBe('내 영상 새로 들어온 것')
    expect(playlistName('  ')).toBe('재생목록')
  })

  it('UTF-8(BOM)으로 쓰고 30개만 남긴다', () => {
    const dir = tmpDir('videos-playlist-')
    const file = writePlaylist(dir, '사사키 아키', [{ file: 'E:/배우/사사키 아키/a.mp4', title: 'a', duration: 60 }])
    expect(path.basename(file)).toBe('사사키 아키.m3u8')
    const bytes = fs.readFileSync(file)
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(bytes.toString('utf8')).toContain('E:/배우/사사키 아키/a.mp4')
    for (let i = 0; i < 35; i++) writePlaylist(dir, `p${i}`, [], '.m3u')
    expect(fs.readdirSync(dir).length).toBe(30)
  })
})

describe('이름 바꾸기', () => {
  it('자막도 함께 바꾸고 되돌린다', () => {
    const dir = tmpDir('videos-rename-')
    touch(dir, 'EPORNER - I.P.X-997.mp4')
    touch(dir, 'EPORNER - I.P.X-997.srt', 2)
    touch(dir, 'EPORNER - I.P.X-997.ko.srt', 2)
    touch(dir, 'other.srt', 2)
    const plan = planRename(path.join(dir, 'EPORNER - I.P.X-997.mp4'), 'IPX-997.mp4')!
    expect(plan.to).toBe('IPX-997.mp4')
    expect(plan.subs.sort()).toEqual([
      ['EPORNER - I.P.X-997.ko.srt', 'IPX-997.ko.srt'],
      ['EPORNER - I.P.X-997.srt', 'IPX-997.srt'],
    ])
    applyRename(plan)
    expect(fs.readdirSync(dir).sort()).toEqual(['IPX-997.ko.srt', 'IPX-997.mp4', 'IPX-997.srt', 'other.srt'])
    undoRename(plan)
    expect(fs.readdirSync(dir).sort()).toEqual(['EPORNER - I.P.X-997.ko.srt', 'EPORNER - I.P.X-997.mp4', 'EPORNER - I.P.X-997.srt', 'other.srt'])
  })

  it('같은 이름이 있으면 (2)를 붙이고, 이미 그 이름이면 바꾸지 않는다', () => {
    const dir = tmpDir('videos-rename-')
    touch(dir, 'IPX-997.mp4')
    touch(dir, 'ipx997 copy.mp4')
    expect(planRename(path.join(dir, 'ipx997 copy.mp4'), 'IPX-997.mp4')?.to).toBe('IPX-997 (2).mp4')
    expect(planRename(path.join(dir, 'IPX-997.mp4'), 'IPX-997.mp4')).toBeNull()
    // 대소문자만 다르면 그 이름으로 바꾼다
    touch(dir, 'abp-721.mp4')
    expect(planRename(path.join(dir, 'abp-721.mp4'), 'ABP-721.mp4')?.to).toBe('ABP-721.mp4')
  })
})

describe('드라이브와 qBittorrent 설정', () => {
  it('드라이브 일련번호로 폴더를 찾는다', () => {
    const dir = tmpDir('videos-drive-')
    const vol = volumeOf(dir)
    expect(typeof vol).toBe('number')
    expect(locate(dir, vol)).toBe(dir)
    expect(locate(dir, null)).toBe(dir)
    expect(locate(path.join(dir, 'nope'), vol)).toBeNull()
  })

  it('받는 중 폴더와 저장 폴더', () => {
    const ini = [
      '[BitTorrent]',
      'Session\\DefaultSavePath=C:\\\\Users\\\\me\\\\OneDrive\\\\바탕 화면\\\\새 폴더 (2)',
      'Session\\TempPath=C:\\\\Users\\\\me\\\\OneDrive\\\\바탕 화면\\\\새 폴더 (2)\\\\불완전한토렌트',
      'Session\\TempPathEnabled=true',
    ].join('\r\n')
    const p = parseQbitIni(ini)
    expect(p.save).toBe('C:\\Users\\me\\OneDrive\\바탕 화면\\새 폴더 (2)')
    expect(p.temp).toBe('C:\\Users\\me\\OneDrive\\바탕 화면\\새 폴더 (2)\\불완전한토렌트')
    expect(parseQbitIni(ini.replace('TempPathEnabled=true', 'TempPathEnabled=false')).temp).toBeNull()
    // Windows 경로 규칙(path.win32)을 넣어 리눅스에서도 본다 (Windows에서는 path와 같다)
    expect(isInside('C:\\Users\\me\\OneDrive\\바탕 화면\\새 폴더 (2)\\a\\b.mp4', p.save, path.win32)).toBe(true)
    expect(isInside('E:\\a.mp4', p.save, path.win32)).toBe(false)
    expect(isInside('C:\\x', null, path.win32)).toBe(false)
  })
})

describe('영상 정보·썸네일 줄', () => {
  it('길이·해상도 읽기 (표지 그림 줄기는 뺀다)', () => {
    expect(parseDuration('  Duration: 01:02:03.50, start: 0.000000')).toBeCloseTo(3723.5)
    expect(parseDuration('no')).toBeNull()
    const out = [
      "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mp4':",
      '  Duration: 02:10:05.12, start: 0.000000, bitrate: 6000 kb/s',
      '  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 5800 kb/s, 29.97 fps',
      '  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo',
      '  Stream #0:2: Video: mjpeg (Baseline), yuvj420p, 800x538, 90k tbn (attached pic)',
    ].join('\n')
    expect(parseProbe(out)).toEqual({ duration: 7805.12, width: 1920, height: 1080, codec: 'h264' })
    const cover = '  Stream #0:0: Video: mjpeg, yuvj420p, 800x538 (attached pic)\n  Stream #0:1: Video: hevc (Main), yuv420p, 3840x2160, 24 fps'
    expect(parseProbe(cover)).toMatchObject({ width: 3840, height: 2160, codec: 'hevc' })
  })

  it('요청한 것 → 정보 → 썸네일 순서로 하나씩, 없는 파일은 건너뛴다', async () => {
    const dir = tmpDir('videos-thumbs-')
    touch(dir, 'a.mp4')
    touch(dir, 'b.mp4')
    touch(dir, 'c.mp4')
    const order: string[] = []
    const made: string[] = []
    const media: string[] = []
    const info = { duration: 60, width: 1280, height: 720, codec: 'h264' }
    const q = new MediaQueue(
      path.join(dir, 'thumbs'),
      () => 'ffmpeg',
      () => {},
      (id: string) => made.push(id),
      (id: string) => media.push(id),
      async (_ff: string, src: string, out: string) => {
        order.push(`thumb:${path.basename(src)}`)
        fs.writeFileSync(out, 'jpg')
        return { ok: !src.endsWith('b.mp4'), info }
      },
      async (_ff: string, src: string) => {
        order.push(`probe:${path.basename(src)}`)
        return info
      },
    )
    q.setPaused(true)
    q.setTargets([
      { id: 'aaaaaaaaaaaa', file: path.join(dir, 'a.mp4'), size: 8, mtime: 1, thumb: true },
      { id: 'bbbbbbbbbbbb', file: path.join(dir, 'b.mp4'), size: 8, mtime: 1, thumb: true },
      { id: 'cccccccccccc', file: path.join(dir, 'c.mp4'), size: 8, mtime: 1, thumb: false },
      { id: 'dddddddddddd', file: path.join(dir, 'missing.mp4'), size: 8, mtime: 1, thumb: true },
    ])
    q.request(['bbbbbbbbbbbb'])
    await new Promise((r) => setTimeout(r, 50))
    // 일시정지 중에도 요청한 것은 만든다
    expect(order).toEqual(['thumb:b.mp4'])
    q.setPaused(false)
    await new Promise((r) => setTimeout(r, 50))
    // 썸네일이 필요 없는 영상의 정보를 먼저, 그다음 썸네일
    expect(order).toEqual(['thumb:b.mp4', 'probe:c.mp4', 'thumb:a.mp4'])
    expect(made).toEqual(['aaaaaaaaaaaa'])
    expect(media.sort()).toEqual(['aaaaaaaaaaaa', 'bbbbbbbbbbbb', 'cccccccccccc'])
    expect(q.info('bbbbbbbbbbbb')).toMatchObject({ ok: false, d: 60 })
    expect(q.mediaOf('cccccccccccc', 8, 1)).toMatchObject({ w: 1280, h: 720, d: 60, v: 'h264' })
    // 파일이 바뀌면 (크기·날짜) 정보를 다시 읽는다
    expect(q.mediaOf('cccccccccccc', 9, 1)).toBeNull()
    expect(q.status()).toMatchObject({ done: 2, total: 2, probed: 3, probeTotal: 3 })
    // 이름을 바꿔 번호가 바뀌면 정보·썸네일을 옮긴다 (다시 읽지 않게)
    q.rename('aaaaaaaaaaaa', 'eeeeeeeeeeee')
    expect(q.mediaOf('eeeeeeeeeeee', 8, 1)).toMatchObject({ w: 1280 })
    expect(q.mediaOf('aaaaaaaaaaaa', 8, 1)).toBeNull()
    expect(q.info('eeeeeeeeeeee')).toMatchObject({ ok: true })
    expect(fs.existsSync(q.file('eeeeeeeeeeee'))).toBe(true)
    expect(fs.existsSync(q.file('aaaaaaaaaaaa'))).toBe(false)
    q.flush()
  })

  it('썸네일 dHash: 새 썸네일은 만들 때, 예전 썸네일은 조금씩. 썸네일만 있고 정보가 없던 영상도 읽는다', async () => {
    const dir = tmpDir('videos-hash-')
    touch(dir, 'a.mp4')
    touch(dir, 'b.mp4')
    // 예전 기록: b는 썸네일만 있고 dHash·영상 정보가 없다, c는 썸네일을 못 만들었다
    touch(dir, 'thumbs/bbbbbbbbbbbb.jpg', 3)
    fs.writeFileSync(path.join(dir, 'thumbs.json'), JSON.stringify({ bbbbbbbbbbbb: { d: 30, ok: true, at: 1 }, cccccccccccc: { d: 5, ok: false, at: 1 } }))
    const info = { duration: 30, width: 640, height: 360, codec: 'h264' }
    const order: string[] = []
    let hashed = 0
    const q = new MediaQueue(
      path.join(dir, 'thumbs'),
      () => 'ffmpeg',
      () => {},
      () => {},
      () => {},
      async (_ff: string, src: string, out: string) => {
        order.push(`thumb:${path.basename(src)}`)
        fs.writeFileSync(out, 'new')
        return { ok: true, info }
      },
      async (_ff: string, src: string) => {
        order.push(`probe:${path.basename(src)}`)
        return info
      },
    )
    q.setHasher(
      (jpg) => (fs.readFileSync(jpg, 'utf8') === 'new' ? '0123456789abcdef' : 'fedcba9876543210'),
      () => hashed++,
    )
    q.setTargets([
      { id: 'aaaaaaaaaaaa', file: path.join(dir, 'a.mp4'), size: 8, mtime: 1, thumb: true },
      { id: 'bbbbbbbbbbbb', file: path.join(dir, 'b.mp4'), size: 8, mtime: 1, thumb: true },
    ])
    await new Promise((r) => setTimeout(r, 50))
    expect(order).toEqual(['thumb:a.mp4', 'probe:b.mp4'])
    expect(q.info('aaaaaaaaaaaa')).toMatchObject({ ok: true, h: '0123456789abcdef' })
    expect(q.mediaOf('bbbbbbbbbbbb', 8, 1)).toMatchObject({ w: 640 })
    // 한 번 돈 끝에 한 번만 알린다
    expect(hashed).toBe(1)
    expect(q.info('bbbbbbbbbbbb')?.h).toBeUndefined()
    expect(q.hashMissing(10)).toBe(1)
    expect(q.info('bbbbbbbbbbbb')).toMatchObject({ ok: true, h: 'fedcba9876543210' })
    expect(q.info('cccccccccccc')?.h).toBeUndefined()
    expect(q.hashMissing(10)).toBe(0)
    q.flush()
  })
})

describe('VideoService', () => {
  it('등록·훑기·검수 승인(이름 바꾸기)·되돌리기·규칙', async () => {
    const dir = tmpDir('videos-service-')
    const lib = path.join(dir, 'lib')
    makeLibrary(lib)
    const listings: VideoListing[] = []
    const svc = makeService(dir, {
      catalog: { isReady: true, busy: false, dbFile: makeCatalog(dir) },
      emitListing: (l) => listings.push(l),
      qbit: () => ({ save: lib, temp: path.join(lib, '불완전한토렌트') }),
    })
    try {
      const root = await svc.addRoot(lib)
      await svc.scan()
      let list = svc.listing()
      expect(list.roots[0]).toMatchObject({ id: root.id, online: true, error: null })
      expect(list.files.some((f) => f.rel.includes('불완전한토렌트'))).toBe(false)
      // qBittorrent 저장 폴더 안이라 표시한다
      expect(byName(list.files, 'ipx100.mp4').torrent).toBe(true)

      // 검수 승인 + 이름 바꾸기
      const dotted = byName(list.files, 'EPORNER.COM - [w2f] I.P.X-997 - Yume Nishimiya.mp4')
      const r = svc.accept([dotted.id], true)
      expect(r).toEqual({ linked: 1, renamed: 1, kept: 0, failed: [] })
      // 품번 부분만 고친다 (앞뒤는 그대로)
      expect(fs.existsSync(path.join(lib, 'EPORNER.COM - [w2f] IPX-997 - Yume Nishimiya.mp4'))).toBe(true)
      list = svc.listing()
      expect(byName(list.files, 'EPORNER.COM - [w2f] IPX-997 - Yume Nishimiya.mp4')).toMatchObject({ kind: 'catalog', code: 'IPX-997', how: 'assigned' })
      // 다시 훑어도 정한 품번이 남는다
      await svc.scan([root.id])
      expect(byName(svc.listing().files, 'EPORNER.COM - [w2f] IPX-997 - Yume Nishimiya.mp4')).toMatchObject({ code: 'IPX-997', how: 'assigned' })

      // 되돌리기
      const [entry] = svc.renames()
      svc.undoRename(entry.id)
      expect(fs.existsSync(path.join(lib, 'EPORNER.COM - [w2f] I.P.X-997 - Yume Nishimiya.mp4'))).toBe(true)
      await svc.scan([root.id])
      expect(byName(svc.listing().files, 'EPORNER.COM - [w2f] I.P.X-997 - Yume Nishimiya.mp4')).toMatchObject({ code: 'IPX-997', how: 'assigned' })

      // 하이픈 없는 이름을 승인하면 하이픈만 넣는다 (대소문자 그대로)
      const plain = byName(svc.listing().files, 'ipx100.mp4')
      expect(svc.accept([plain.id], true)).toMatchObject({ linked: 1, renamed: 1, kept: 0 })
      expect(byName(svc.listing().files, 'ipx-100.mp4')).toMatchObject({ kind: 'catalog', code: 'IPX-100' })

      // 아님: 품번 없음으로 (VOB만 든 DVD 폴더의 후보)
      const dvd = svc.listing().files.find((f) => f.dvd && f.review)!
      svc.reject([dvd.id])
      expect(svc.listing().files.find((f) => f.id === dvd.id)).toMatchObject({ kind: 'none', review: null })

      // 직접 지정 (이름은 그대로)
      const clip = byName(svc.listing().files, 'random clip.mp4')
      expect(svc.assign([clip.id], 'ssis002', false)).toMatchObject({ linked: 1, renamed: 0 })
      expect(byName(svc.listing().files, 'random clip.mp4')).toMatchObject({ kind: 'catalog', code: 'SSIS-002' })
      // 이름에 그 품번이 없으면 이름 고치기를 골라도 그대로 둔다
      const other = byName(svc.listing().files, 'ZZZQ-001.mp4')
      expect(svc.assign([other.id], 'ssis-001', true)).toMatchObject({ linked: 1, renamed: 0, kept: 1 })
      expect(fs.existsSync(path.join(lib, 'ZZZQ-001.mp4'))).toBe(true)

      // 폴더 규칙
      const dirs = svc.dirs(root.id)
      expect(dirs.find((d) => d.rel === '서양')).toMatchObject({ depth: 1, videos: 1, rule: null })
      expect(dirs.find((d) => d.rel === path.join('타카세 유나', 'DVD1'))).toMatchObject({ depth: 2, videos: 1 })
      await svc.setRule(root.id, '서양', 'nocode')
      expect(svc.listing().files.find((f) => f.rel.startsWith('서양'))).toMatchObject({ how: 'nocode', kind: 'none' })
      await svc.setRule(root.id, '서양', 'skip')
      expect(svc.listing().files.some((f) => f.rel.startsWith('서양'))).toBe(false)

      // 재생할 경로
      expect(svc.pathOf(byName(svc.listing().files, 'site800.com@SSIS-001.mp4').id)).toBe(path.join(lib, 'site800.com@SSIS-001.mp4'))
      expect(listings.length).toBeGreaterThan(0)
    } finally {
      await svc.close()
    }
  }, 30_000)

  it('내 평점: 이름의 ㅁ 부분만 고치고 자막·정한 품번·재생 기록·처음 본 때를 지킨다', async () => {
    const dir = tmpDir('videos-rating-')
    const lib = path.join(dir, 'lib')
    touch(lib, 'SSIS-001ㅁ.mp4')
    touch(lib, 'SSIS-001ㅁ.ko.srt', 2)
    touch(lib, 'ㅁㅁ[Abc.la]abp-721.mp4')
    touch(lib, 'random clip.mp4')
    touch(lib, 'MIUM-001.mp4')
    touch(lib, 'MIUM-001ㅁ.mp4', 9)
    touch(lib, 'DVD1/VIDEO_TS/VIDEO_TS.IFO', 2)
    touch(lib, 'DVD1/VIDEO_TS/VTS_01_1.VOB', 20)
    const svc = makeService(dir, { catalog: { isReady: true, busy: false, dbFile: makeCatalog(dir) } })
    try {
      const root = await svc.addRoot(lib)
      await svc.scan()
      const files = () => svc.listing().files
      const ssis = byName(files(), 'SSIS-001ㅁ.mp4')

      // 3점으로: ㅁ 부분과 자막 이름만 바뀌고 품번·번호 밖의 기록은 그대로
      expect(svc.setRating([ssis.id], 3)).toEqual({ changed: 1, failed: [] })
      expect(
        fs
          .readdirSync(lib)
          .filter((n) => n.startsWith('SSIS'))
          .sort(),
      ).toEqual(['SSIS-001ㅁㅁㅁ.ko.srt', 'SSIS-001ㅁㅁㅁ.mp4'])
      expect(byName(files(), 'SSIS-001ㅁㅁㅁ.mp4')).toMatchObject({ code: 'SSIS-001', kind: 'catalog', firstSeen: ssis.firstSeen })
      expect(svc.renames()[0]).toMatchObject({ kind: 'rating', from: 'SSIS-001ㅁ.mp4', to: 'SSIS-001ㅁㅁㅁ.mp4' })
      // 다시 훑어도 같은 품번, 새로 들어온 것으로 치지 않는다
      await svc.scan([root.id])
      expect(byName(files(), 'SSIS-001ㅁㅁㅁ.mp4')).toMatchObject({ code: 'SSIS-001', firstSeen: ssis.firstSeen })

      // 지우면 앞선 기록은 되돌릴 수 없게, 마지막 것은 되돌린다
      expect(svc.setRating([byName(files(), 'SSIS-001ㅁㅁㅁ.mp4').id], 0).changed).toBe(1)
      expect(fs.existsSync(path.join(lib, 'SSIS-001.mp4'))).toBe(true)
      const [last, prev] = svc.renames()
      expect(prev.moved).toBe(true)
      svc.undoRename(last.id)
      expect(byName(files(), 'SSIS-001ㅁㅁㅁ.mp4').code).toBe('SSIS-001')
      expect(fs.existsSync(path.join(lib, 'SSIS-001ㅁㅁㅁ.ko.srt'))).toBe(true)

      // 앞에 붙은 표시는 앞에서 고친다
      expect(svc.setRating([byName(files(), 'ㅁㅁ[Abc.la]abp-721.mp4').id], 4).changed).toBe(1)
      expect(byName(files(), 'ㅁㅁㅁㅁ[Abc.la]abp-721.mp4').code).toBe('ABP-721')

      // 품번 없는 파일: 정한 품번과 재생 기록이 새 이름을 따라간다
      const clip = byName(files(), 'random clip.mp4')
      svc.recordPlay(clip.id)
      expect(svc.setRating([clip.id], 2).changed).toBe(1)
      const rated = byName(files(), 'random clipㅁㅁ.mp4')
      expect(svc.playedMap()[playKey(rated)]?.count).toBe(1)
      svc.assign([rated.id], 'SSIS-002', false)
      expect(svc.setRating([byName(files(), 'random clipㅁㅁ.mp4').id], 1).changed).toBe(1)
      await svc.scan([root.id])
      expect(byName(files(), 'random clipㅁ.mp4')).toMatchObject({ code: 'SSIS-002', how: 'assigned' })

      // 같은 이름이 이미 있으면 (2)를 붙이지 않고 그만둔다, DVD 폴더는 하지 않는다
      const mium = byName(files(), 'MIUM-001.mp4')
      const dvd = files().find((f) => f.dvd)!
      const r = svc.setRating([mium.id, dvd.id], 1)
      expect(r.changed).toBe(0)
      expect(r.failed.map((x) => x.reason)).toEqual([expect.stringContaining('이미 있습니다'), expect.stringContaining('DVD')])
      expect(fs.existsSync(path.join(lib, 'MIUM-001.mp4'))).toBe(true)
      // 바꿀 것이 없으면 그대로
      expect(svc.setRating([byName(files(), 'MIUM-001ㅁ.mp4').id], 1)).toEqual({ changed: 0, failed: [] })
    } finally {
      await svc.close()
    }
  }, 30_000)

  it('훑는 도중 평점을 바꾸면 옛 모습을 읽은 결과는 버리고 다시 훑는다 ("새로 들어옴"·되돌리기가 틀어지지 않게)', async () => {
    const dir = tmpDir('videos-race-')
    const lib = path.join(dir, 'lib')
    touch(lib, 'SSIS-001ㅁ.mp4')
    touch(lib, 'SSIS-001ㅁ.srt', 2)
    touch(lib, 'random clip.mp4')
    // 폴더는 바로 읽고 답은 gate가 열릴 때까지 미루는 워커 (읽은 뒤에 이름이 바뀌는 경우)
    let gated = false
    const waiting: (() => void)[] = []
    const worker = () => {
      const em = new EventEmitter() as EventEmitter & { postMessage(m: unknown): void; terminate(): Promise<number> }
      em.postMessage = (m: unknown) => {
        const { id, args } = m as { id: number; args: [ScanRoot[], ScanOptions, string | null] }
        const reader = args[2] ? new CatalogReader(args[2]) : null
        const value = args[0].map((r) => scanRoot(r, reader, args[1]))
        reader?.close()
        const send = () => em.emit('message', { id, value })
        if (gated) waiting.push(send)
        else setImmediate(send)
      }
      em.terminate = async () => 0
      return em as unknown as Worker
    }
    const added: VideosAdded[] = []
    const svc = makeService(dir, { catalog: { isReady: true, busy: false, dbFile: makeCatalog(dir) }, createWorker: worker, emitAdded: (a) => added.push(a) })
    try {
      await svc.addRoot(lib)
      await svc.scan()
      const before = byName(svc.listing().files, 'SSIS-001ㅁ.mp4')
      const clip = byName(svc.listing().files, 'random clip.mp4')
      svc.assign([clip.id], 'SSIS-002', false)
      gated = true
      const scanning = svc.scan()
      await new Promise((r) => setTimeout(r, 30))
      expect(waiting).toHaveLength(1)
      expect(svc.setRating([before.id, byName(svc.listing().files, 'random clip.mp4').id], 2).changed).toBe(2)
      gated = false
      for (const send of waiting.splice(0)) send()
      await scanning
      const files = svc.listing().files
      expect(files.map((f) => f.name).sort()).toEqual(['SSIS-001ㅁㅁ.mp4', 'random clipㅁㅁ.mp4'])
      expect(byName(files, 'SSIS-001ㅁㅁ.mp4').firstSeen).toBe(before.firstSeen)
      expect(byName(files, 'random clipㅁㅁ.mp4')).toMatchObject({ code: 'SSIS-002', how: 'assigned' })
      expect(added).toEqual([])
      expect(svc.renames().filter((r) => r.kind === 'rating' && !r.moved)).toHaveLength(2)
      // 같은 이름 자막이 이미 있으면 " (2)" 자막을 만들지 않고 그만둔다
      touch(lib, 'SSIS-001ㅁ.srt', 2)
      const r = svc.setRating([byName(files, 'SSIS-001ㅁㅁ.mp4').id], 1)
      expect(r).toMatchObject({ changed: 0, failed: [{ reason: expect.stringContaining('자막') }] })
      expect(fs.existsSync(path.join(lib, 'SSIS-001ㅁㅁ.mp4'))).toBe(true)
    } finally {
      await svc.close()
    }
  }, 30_000)

  it('파일을 옮겨도 (다른 폴더·다른 영상 폴더로) 정한 품번이 따라간다', async () => {
    const dir = tmpDir('videos-move-')
    const lib = path.join(dir, 'lib')
    const lib2 = path.join(dir, 'lib2')
    makeLibrary(lib)
    touch(lib2, 'keep.mp4')
    const svc = makeService(dir, { catalog: { isReady: true, busy: false, dbFile: makeCatalog(dir) } })
    try {
      const root = await svc.addRoot(lib)
      const root2 = await svc.addRoot(lib2)
      await svc.scan()
      // 직접 지정 (이름 그대로) + 검수 승인 (이름 바꾸기)
      svc.assign([byName(svc.listing().files, 'random clip.mp4').id], 'SSIS-002', false)
      svc.accept([byName(svc.listing().files, 'ipx100.mp4').id], true)
      expect(fs.existsSync(path.join(lib, 'ipx-100.mp4'))).toBe(true)
      svc.reject([byName(svc.listing().files, 'EPORNER.COM - [w2f] I.P.X-997 - Yume Nishimiya.mp4').id])

      // 같은 영상 폴더 안의 하위 폴더로, 다른 영상 폴더(다른 드라이브)로 옮긴다
      fs.mkdirSync(path.join(lib, '정리'))
      fs.renameSync(path.join(lib, 'random clip.mp4'), path.join(lib, '정리', 'random clip.mp4'))
      fs.renameSync(path.join(lib, 'ipx-100.mp4'), path.join(lib2, 'ipx-100.mp4'))
      fs.renameSync(path.join(lib, 'EPORNER.COM - [w2f] I.P.X-997 - Yume Nishimiya.mp4'), path.join(lib, '정리', 'EPORNER.COM - [w2f] I.P.X-997 - Yume Nishimiya.mp4'))
      await svc.scan()
      const files = svc.listing().files
      expect(files.find((f) => f.rel === path.join('정리', 'random clip.mp4'))).toMatchObject({ kind: 'catalog', code: 'SSIS-002', how: 'assigned' })
      expect(files.find((f) => f.root === root2.id && f.name === 'ipx-100.mp4')).toMatchObject({ kind: 'catalog', code: 'IPX-100', how: 'assigned' })
      // "아님"으로 정한 것도 옮긴 곳에서 다시 검수에 올라오지 않는다
      expect(byName(files, 'EPORNER.COM - [w2f] I.P.X-997 - Yume Nishimiya.mp4')).toMatchObject({ kind: 'none', how: 'assigned', review: null })

      // 이름을 바꾼 파일이 옮겨졌으니 되돌리기는 막는다
      const [entry] = svc.renames()
      expect(entry).toMatchObject({ to: 'ipx-100.mp4', moved: true })
      expect(() => svc.undoRename(entry.id)).toThrow(/되돌릴 수 없습니다/)

      // 다시 훑어도 그대로 (기록이 새 경로로 옮겨졌다)
      await svc.scan([root.id, root2.id])
      expect(svc.listing().files.find((f) => f.root === root2.id && f.name === 'ipx-100.mp4')).toMatchObject({ code: 'IPX-100', how: 'assigned' })

      // 제자리로 돌려 놓으면 품번도 따라오고 되돌리기도 다시 된다
      fs.renameSync(path.join(lib2, 'ipx-100.mp4'), path.join(lib, 'ipx-100.mp4'))
      await svc.scan()
      expect(byName(svc.listing().files, 'ipx-100.mp4')).toMatchObject({ root: root.id, code: 'IPX-100', how: 'assigned' })
      expect(svc.renames()[0].moved).toBe(false)
      svc.undoRename(entry.id)
      expect(fs.existsSync(path.join(lib, 'ipx100.mp4'))).toBe(true)
    } finally {
      await svc.close()
    }
  }, 30_000)

  it('qBittorrent 저장 폴더에 영상이 들어오면 그 폴더를 다시 훑고 새 영상을 알린다', async () => {
    const dir = tmpDir('videos-added-')
    const lib = path.join(dir, 'lib')
    makeLibrary(lib)
    const added: VideosAdded[] = []
    const svc = makeService(dir, {
      catalog: { isReady: true, busy: false, dbFile: makeCatalog(dir) },
      emitAdded: (a) => added.push(a),
      qbit: () => ({ save: lib, temp: path.join(lib, '불완전한토렌트') }),
      watchDelays: { debounceMs: 100, stableMs: 100 },
    })
    try {
      await svc.addRoot(lib)
      await svc.scan()
      // 처음 훑은 파일은 새것이 아니다
      expect(added).toEqual([])
      expect(svc.listing().files.every((f) => f.firstSeen === 0)).toBe(true)
      // 받는 중 폴더의 파일은 알리지 않는다
      touch(lib, '불완전한토렌트/IPX-100.mp4', 30)
      await new Promise((r) => setTimeout(r, 500))
      expect(added).toEqual([])
      // 다 받은 파일이 저장 폴더로 들어옴
      touch(lib, 'SSIS-002 [FHD].mp4', 30)
      touch(lib, 'random new clip.mp4', 31)
      for (let i = 0; i < 40 && !added.length; i++) await new Promise((r) => setTimeout(r, 100))
      expect(added).toEqual([{ count: 2, names: expect.arrayContaining(['SSIS-002', 'random new clip.mp4']) }])
      const fresh = svc.listing().files.filter((f) => f.firstSeen)
      expect(fresh.map((f) => f.name).sort()).toEqual(['SSIS-002 [FHD].mp4', 'random new clip.mp4'])
      // 다시 훑어도 처음 본 때는 그대로
      const seen = fresh[0].firstSeen
      await svc.scan()
      expect(svc.listing().files.find((f) => f.id === fresh[0].id)?.firstSeen).toBe(seen)
      expect(added).toHaveLength(1)
    } finally {
      await svc.close()
    }
  }, 30_000)

  it('재생 기록: 품번(없으면 이름·크기)마다 마지막 재생·횟수를 남긴다', async () => {
    const dir = tmpDir('videos-played-')
    const lib = path.join(dir, 'lib')
    makeLibrary(lib)
    const emitted: Record<string, PlayEntry>[] = []
    const dbFile = makeCatalog(dir)
    const make = () => makeService(dir, { catalog: { isReady: true, busy: false, dbFile }, emitPlayed: (p) => emitted.push(p) })
    const svc = make()
    try {
      await svc.addRoot(lib)
      await svc.scan()
      const files = svc.listing().files
      const ssis = byName(files, 'site800.com@SSIS-001.mp4')
      const clip = byName(files, 'random clip.mp4')
      svc.recordPlay(ssis.id)
      svc.recordPlay(ssis.id)
      svc.recordPlay(clip.id)
      expect(playKey(ssis)).toBe('SSIS-001')
      expect(playKey(clip)).toBe('file:random clip.mp4|8')
      expect(svc.playedMap()).toMatchObject({ 'SSIS-001': { count: 2 }, 'file:random clip.mp4|8': { count: 1 } })
      expect(emitted).toHaveLength(3)
      // 재생 로그에도 한 줄씩 남는다. 이어서 재생은 작품 재생으로 세지 않는다
      svc.recordPlaylist('목록', 2)
      expect(svc.playStats()).toMatchObject({ total: 3, logged: 3, beforeLog: 0, playlists: { count: 1, items: 2 } })
      expect(svc.playHistory('SSIS-001').times).toHaveLength(2)
      const logText = fs.readFileSync(path.join(dir, 'data', 'videos', 'plays.jsonl'), 'utf8')
      expect(logText.trim().split('\n')).toHaveLength(4)
      // 이어서 재생할 파일: 없는 파일은 뺀다
      fs.rmSync(path.join(lib, 'random clip.mp4'))
      const { entries, skipped } = svc.playlistEntries([ssis.id, clip.id, 'nope'])
      expect(skipped).toBe(2)
      expect(entries).toEqual([{ file: path.join(lib, 'site800.com@SSIS-001.mp4'), title: 'SSIS-001 · site800.com@SSIS-001.mp4', duration: null }])
    } finally {
      await svc.close()
    }
    // 앱을 다시 켜도 남는다
    const again = make()
    try {
      expect(again.playedMap()['SSIS-001']).toMatchObject({ count: 2 })
    } finally {
      await again.close()
    }
  }, 30_000)

  it('창으로 돌아올 때 오래된 폴더 다시 훑기: 끄면 훑지 않고, 켜면 정한 시간이 지난 폴더만', async () => {
    const dir = tmpDir('videos-stale-')
    const lib = path.join(dir, 'lib')
    makeLibrary(lib)
    const svc = makeService(dir, { catalog: { isReady: true, busy: false, dbFile: makeCatalog(dir) } })
    const realNow = Date.now
    try {
      await svc.addRoot(lib)
      await svc.scan()
      expect(svc.listing().options).toEqual({ staleRescan: true, staleMinutes: 30 })
      const first = svc.listing().roots[0].lastScan!
      // 40분 뒤 창으로 돌아옴: 꺼 두면 훑지 않는다
      expect(svc.setOptions({ staleRescan: false })).toEqual({ staleRescan: false, staleMinutes: 30 })
      Date.now = () => realNow() + 40 * 60_000
      await svc.checkDrives(true)
      expect(svc.listing().roots[0].lastScan).toBe(first)
      // 1시간으로 바꾸면 40분은 아직
      svc.setOptions({ staleRescan: true, staleMinutes: 60 })
      await svc.checkDrives(true)
      expect(svc.listing().roots[0].lastScan).toBe(first)
      // 30분이면 다시 훑는다
      svc.setOptions({ staleMinutes: 30 })
      await svc.checkDrives(true)
      expect(svc.listing().roots[0].lastScan).toBeGreaterThan(first)
      // 이상한 값은 범위 안으로
      expect(svc.setOptions({ staleMinutes: 1 })).toEqual({ staleRescan: true, staleMinutes: 5 })
    } finally {
      Date.now = realNow
      await svc.close()
    }
  }, 30_000)

  it('폴더가 사라지면(외장하드 빠짐) 목록은 남기고 연결 안 됨으로 둔다', async () => {
    const dir = tmpDir('videos-offline-')
    const lib = path.join(dir, 'lib')
    makeLibrary(lib)
    const svc = makeService(dir, { catalog: { isReady: true, busy: false, dbFile: makeCatalog(dir) } })
    try {
      await svc.addRoot(lib)
      await svc.scan()
      const before = svc.listing().files.length
      fs.renameSync(lib, `${lib}-away`)
      await svc.checkDrives(false)
      const list = svc.listing()
      expect(list.roots[0]).toMatchObject({ online: false, current: null })
      expect(list.files.length).toBe(before)
      expect(() => svc.pathOf(byName(list.files, 'site800.com@SSIS-001.mp4').id)).toThrow(/연결돼 있지 않습니다/)
      fs.renameSync(`${lib}-away`, lib)
      await svc.checkDrives(false)
      expect(svc.listing().roots[0].online).toBe(true)
    } finally {
      await svc.close()
    }
  }, 30_000)
})
