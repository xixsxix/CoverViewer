import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'vitest'
import { launchPotPlayer, resolvePotPlayer } from '../../src/main/videos/potplayerPlayback'
import { openPlaylist } from '../../src/main/videos/playlist'

describe('CoverViewer PotPlayer 전용 재생', () => {
  const exe = 'D:\\Apps\\PotPlayer\\PotPlayerMini64.exe'
  const standard = 'C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe'
  const standard32 = 'C:\\Program Files (x86)\\DAUM\\PotPlayer\\PotPlayerMini.exe'
  const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }

  it('수동 경로를 우선하고 따옴표를 허용한다', () => {
    assert.equal(resolvePotPlayer(`"${exe}"`, env, (file) => [exe, standard].includes(file)), exe)
  })

  it('설정이 비어 있으면 일반 설치 위치에서 64비트를 우선 찾는다', () => {
    assert.equal(resolvePotPlayer('', env, (file) => [standard32, standard].includes(file)), standard)
    assert.equal(resolvePotPlayer('', env, (file) => file === standard32), standard32)
  })

  it('지정한 파일이 없거나 다른 프로그램이면 자동 탐지로 넘어가지 않는다', () => {
    assert.throws(() => resolvePotPlayer(exe, env, (file) => file === standard), /PotPlayer/)
    assert.throws(() => resolvePotPlayer('C:\\Other\\player.exe', env, () => true), /PotPlayer/)
    assert.throws(() => resolvePotPlayer('PotPlayerMini64.exe', env, () => true), /PotPlayer/)
  })

  it('설치되지 않았으면 오류를 표시한다', () => {
    assert.throws(() => resolvePotPlayer('', env, () => false), /찾지 못했습니다/)
  })

  it('프로세스 실행 실패는 거절한다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverviewer-potplayer-'))
    try {
      await assert.rejects(launchPotPlayer(path.join(dir, 'missing.exe'), 'D:\\영상 파일.mp4'))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('재생목록도 같은 재생 콜백으로 열고 실패를 전달한다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverviewer-potlist-'))
    try {
      const entries = [{ file: 'D:\\영상 파일.mp4', title: '테스트', duration: 42 }]
      const opened: string[] = []
      const file = await openPlaylist(dir, '테스트', entries, async (p) => {
        opened.push(p)
      })
      assert.deepEqual(opened, [file])
      assert.equal(path.extname(file), '.m3u8')
      assert.match(fs.readFileSync(file, 'utf8'), /영상 파일\.mp4/)
      await assert.rejects(
        openPlaylist(dir, '실패', entries, async () => {
          throw new Error('PotPlayer launch failed')
        }),
        /launch failed/,
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
