// CatalogService를 워커 대신 같은 스레드에서(workerMethods) 돌려 본다: 작품 데이터가 없을 때의 기본값,
// 검색 결과와 함께 온 표지 주소를 기억해 다시 묻지 않기, 내 영상 품번이 같으면 다시 보내지 않기,
// 검색 워커가 스스로 죽으면 다시 띄우고 걸어 두었던 상태를 다시 걸기(데이터를 여는 도중 죽어도 새 워커로 다시 열기),
// 가져오기 워커가 죽으면 오류로 끝나기.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import type { Worker } from 'node:worker_threads'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { CatalogStatus, SearchRequest } from '@shared/types'
import * as appLog from '../../src/main/appLog'
import { cleanCatalogState, DAY, EMPTY_CATALOG_STATE, type CatalogState } from '../../src/main/catalog/checkSchedule'
import { CatalogService } from '../../src/main/catalog/service'
import { answer, createCatalogMethods, type WorkerRequest } from '../../src/main/catalog/workerMethods'
import { JsonStore } from '../../src/main/jsonStore'
import { setFetchImpl } from '../../src/main/net'
import { copy, importFixture, row, video, VIDEO_COLS, writeDump } from './importFixture'
import { cleanTmp, tmpDir } from './tmp'

// 오류 기록은 시험이 읽을 수 있게 가짜로 바꾼다 (진짜 기록은 다른 시험이 본다)
vi.mock('../../src/main/appLog', async (original) => ({ ...(await original<typeof import('../../src/main/appLog')>()), logError: vi.fn() }))
const logged = () => vi.mocked(appLog.logError).mock.calls.map(([where]) => where)

/** 같은 스레드에서 도는 가짜 워커 하나를 다루는 손잡이 */
interface InlineWorker {
  /** 이 워커가 받은 요청 (이름과 인수) */
  calls: { method: string; args: unknown[] }[]
  /** 데이터 파일을 놓는다 (워커가 죽으면 파일 잠금도 풀리는 것처럼) */
  release(): void
  /** 워커가 스스로 죽은 것처럼 exit를 알린다. 답하던 요청은 사라지고, 그 뒤로 받은 메시지도 사라진다. */
  die(code?: number): void
  /** 요청을 받은 순간(답하기 전)에 불린다. 여기서 die()하면 그 요청은 답 없이 거절된다 */
  onCall?: (method: string) => void
  /** 답을 보낸 바로 뒤에 불린다. 여기서 die()하면 답은 이미 갔는데 워커가 끝난다 */
  afterReply?: (method: string) => void
}

/**
 * 워커 대신 같은 스레드에서 처리하는 가짜 (WorkerClient와 같은 메시지 형식). 보낸 요청 이름을 sent에, 워커마다의 손잡이를 made에 남긴다.
 * init: 워커를 만들 때마다 손잡이를 받아 onCall·afterReply를 걸 수 있다 (새로 띄운 워커도 같게)
 */
function inlineCatalogWorker(sent: string[], made: InlineWorker[] = [], init?: (h: InlineWorker) => void): () => Worker {
  return () => {
    const em = new EventEmitter() as EventEmitter & { postMessage(m: unknown): void; terminate(): Promise<number> }
    const methods = createCatalogMethods((progress) => em.emit('message', { type: 'progress', progress }))
    let dead = false
    const handle: InlineWorker = {
      calls: [],
      release: () => methods.close(),
      die: (code = 1) => {
        dead = true
        methods.close()
        em.emit('exit', code)
      },
    }
    made.push(handle)
    init?.(handle)
    em.postMessage = (m: unknown) => {
      if (dead) return
      const req = m as WorkerRequest
      sent.push(req.method)
      handle.calls.push({ method: req.method, args: req.args })
      handle.onCall?.(req.method)
      if (dead) return
      setImmediate(() => {
        // 처리하기 전에 죽었으면 그 요청은 사라진다 (처리하면 close() 뒤에 데이터를 다시 열어 둔 채라 Windows에서 시험 폴더를 지우지 못한다)
        if (dead) return
        void answer(methods, req, (reply) => {
          if (dead) return
          em.emit('message', reply)
          handle.afterReply?.(req.method)
        })
      })
    }
    em.terminate = async () => {
      methods.close()
      return 0
    }
    return em as unknown as Worker
  }
}

function service(
  dir: string,
  sent: string[],
  made: InlineWorker[] = [],
  create: () => Worker = inlineCatalogWorker(sent, made),
): { svc: CatalogService; statuses: CatalogStatus[]; state: JsonStore<CatalogState> } {
  const statuses: CatalogStatus[] = []
  const state = new JsonStore<CatalogState>(path.join(dir, 'catalog-state.json'), EMPTY_CATALOG_STATE, cleanCatalogState)
  return { svc: new CatalogService(dir, create, state, (s) => statuses.push(s)), statuses, state }
}

/** 작품 2편(SSIS-001·002)과 배우 1명이 든 작은 덤프 */
function twoWorksDump(): string {
  return (
    copy('derived_actress', ['id', 'name_romaji', 'image_url', 'name_kanji', 'name_kana'], [row(1, 'Ai', null, 'あい', 'あい')]) +
    copy('derived_video', VIDEO_COLS, [
      video('ssis00001', 'SSIS-001', '一本目', '2021-02-19', 2, 'digital'),
      video('ssis00002', 'SSIS-002', '二本目', '2021-02-20', 2, 'digital'),
    ]) +
    copy('derived_video_actress', ['content_id', 'actress_id', 'ordinality', 'release_date'], [row('ssis00001', 1, 1, null)])
  )
}

const base: SearchRequest = {
  text: '',
  terms: [],
  sort: 'date',
  page: 1,
  perPage: 20,
  filters: { yearFrom: null, yearTo: null, hideChecked: false, hideViewed: false, upcoming: false },
}

afterAll(() => cleanTmp())

describe('CatalogService (같은 스레드 워커)', () => {
  it('작품 데이터가 없으면 품번만으로 답하고 워커에 묻지 않는다', async () => {
    const sent: string[] = []
    const { svc, statuses } = service(tmpDir('svc-empty-'), sent)
    await svc.open()
    expect(svc.isReady).toBe(false)
    expect(statuses.at(-1)).toMatchObject({ ready: false, works: 0, job: null })

    const range = await svc.search({ ...base, text: 'SSIS-001~003', sort: 'date' }, [])
    expect(range).toMatchObject({ mode: 'range', total: 3, missing: 3, label: 'SSIS 1~3', catalogReady: false })
    expect(range.items.map((i) => i.code)).toEqual(['SSIS-003', 'SSIS-002', 'SSIS-001'])
    expect(await svc.search({ ...base, text: 'ssis001' }, [])).toMatchObject({ mode: 'codes', label: 'SSIS-001', total: 1 })
    expect(await svc.search({ ...base, text: '그냥 글자' }, [])).toMatchObject({ mode: 'codes', label: '', total: 0, items: [] })

    expect(await svc.suggest('ssis001')).toEqual({ items: [{ kind: 'code', label: 'SSIS-001', sub: '표지 찾기', value: 'SSIS-001' }], best: 0 })
    expect(await svc.suggest('글자')).toEqual({ items: [], best: -1 })
    expect(await svc.byCodes(['ABC-001', 'X'])).toEqual([
      { id: null, code: 'ABC-001', cid: null, titleJa: null, titleEn: null, titleKo: null, date: null, actresses: [] },
      { id: null, code: 'X', cid: null, titleJa: null, titleEn: null, titleKo: null, date: null, actresses: [] },
    ])
    expect(await svc.detail(1)).toBeNull()
    expect(await svc.similar(1, 'all')).toEqual([])
    expect(await svc.taste({ seeds: [], exclude: [], muted: [], since: null, upcoming: false, counts: { rated: 0, played: 0, favorites: 0 } })).toBeNull()
    expect(await svc.followNews([{ id: 1, seenDate: '2021-01-01', seenCodes: [] }])).toEqual([])
    expect(await svc.followState([])).toBeNull()
    expect(await svc.cover(1)).toBeNull()
    expect(await svc.idByCode('SSIS-001')).toBeNull()
    expect(await svc.titleSources(['SSIS-001'])).toEqual({ todo: [], done: [] })
    expect(sent).toEqual([])
    await svc.close()
    expect(sent).toEqual(['close'])
  })

  it('검색과 함께 온 표지 주소는 기억해 cover()가 다시 묻지 않고, 내 영상 품번은 바뀔 때만 보낸다', async () => {
    const { dir } = await importFixture(twoWorksDump(), { prefix: 'svc-ready-' })
    const sent: string[] = []
    const { svc, statuses } = service(dir, sent)
    await svc.open()
    expect(svc.isReady).toBe(true)
    expect(statuses.at(-1)).toMatchObject({ ready: true, works: 2, actresses: 1, dumpDate: '2026-10-06' })
    expect(sent).toEqual(['open'])

    const r = await svc.search({ ...base, text: 'SSIS-001' }, [])
    expect(r.items.map((i) => i.code)).toEqual(['SSIS-001'])
    const id = r.items[0].id!
    sent.length = 0
    expect(await svc.cover(id)).toEqual([id, 'SSIS-001', 'https://pics.dmm.co.jp/digital/video/ssis00001/ssis00001pl.jpg', []])
    expect(sent).toEqual([])
    // 기억하지 않은 작품은 묻는다
    const other = (await svc.idByCode('SSIS-002'))!
    expect((await svc.cover(other))?.[1]).toBe('SSIS-002')
    expect(sent).toEqual(['idByCode', 'covers'])
    // 데이터에 없는 품번도 자리를 채운다
    expect((await svc.byCodes(['SSIS-002', 'NONE-001'])).map((s) => [s.code, s.id === null])).toEqual([
      ['SSIS-002', false],
      ['NONE-001', true],
    ])

    sent.length = 0
    await svc.setOwned(['SSIS-002', 'SSIS-001', 'SSIS-001'])
    await svc.setOwned(['SSIS-001', 'SSIS-002'])
    expect(sent).toEqual(['setOwned'])
    await svc.setOwned(['SSIS-001'])
    expect(sent).toEqual(['setOwned', 'setOwned'])
    expect((await svc.search({ ...base, filters: { ...base.filters, owned: 'have' } }, [])).items.map((i) => i.code)).toEqual(['SSIS-001'])
    // 팔로우 목록이 비었으면 묻지 않는다
    sent.length = 0
    expect(await svc.followNews([])).toEqual([])
    expect(sent).toEqual([])
    await svc.close()
  })
})

const later = (ms = 30) => new Promise((r) => setTimeout(r, ms))
const haveFilter = { ...base, filters: { ...base.filters, owned: 'have' as const } }
/** 고친 한글 이름('고친이름')으로 배우를 찾는다. setNames로 건 이름이 워커에 있어야 찾아진다. */
const actressFound = async (svc: CatalogService) => (await svc.suggest('고친이름')).items.find((i) => i.kind === 'actress')?.id

describe('CatalogService 검색 워커가 끝났을 때', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(appLog.logError).mockClear()
  })

  /** 데이터를 열고, 한글 이름과 내 영상 품번까지 걸어 둔 서비스 */
  async function opened(prefix: string) {
    const { dir } = await importFixture(twoWorksDump(), { prefix })
    const made: InlineWorker[] = []
    const { svc, statuses } = service(dir, [], made)
    await svc.open()
    await svc.setNames({ 'actress:1': '고친이름' })
    await svc.setOwned(['SSIS-001'])
    expect(made).toHaveLength(1)
    return { dir, made, svc, statuses }
  }

  it('스스로 죽으면 다시 띄우고 열기·한글 이름·내 영상 품번을 다시 걸어 검색이 다시 된다', async () => {
    const { dir, made, svc, statuses } = await opened('svc-restart-')
    expect(await actressFound(svc)).toBe(1)
    const statusCount = statuses.length

    made[0].die()
    // 바로 새 워커가 생기고 상태를 다시 건다 (열기는 지금 open()이 하는 워커 요청과 같은 것)
    expect(made).toHaveLength(2)
    expect(made[1].calls).toEqual([
      { method: 'setNames', args: [{ 'actress:1': '고친이름' }] },
      { method: 'setOwned', args: [['SSIS-001']] },
      { method: 'open', args: [path.join(dir, 'catalog.db'), null] },
    ])
    expect(logged()).toEqual(['검색 워커가 끝나 다시 띄웁니다'])

    // 다시 여는 동안 들어온 요청도 새 워커로 가고, 여는 요청 뒤에 처리된다
    const r = await svc.search(haveFilter, [])
    expect(r).toMatchObject({ catalogReady: true })
    expect(r.items.map((i) => i.code)).toEqual(['SSIS-001'])
    expect(await actressFound(svc)).toBe(1)
    expect(svc.isReady).toBe(true)
    // 준비 전으로 돌아가지 않았고 상태도 새로 알리지 않았다
    expect(statuses.slice(statusCount)).toEqual([])
    // 같은 내 영상 품번은 다시 보내지 않는 규칙도 그대로다
    await svc.setOwned(['SSIS-001'])
    expect(made[1].calls.filter((c) => c.method === 'setOwned')).toHaveLength(1)
    await svc.close()
  })

  it('걸어 둔 것이 없으면 아무것도 걸지 않고, 열기 전에 죽으면 새 워커만 띄운다', async () => {
    const { dir } = await importFixture(twoWorksDump(), { prefix: 'svc-restart-bare-' })
    const made: InlineWorker[] = []
    const { svc } = service(dir, [], made)
    // 열기 전에 죽으면: 새 워커만 띄운다
    made[0].die()
    expect(made).toHaveLength(2)
    expect(made[1].calls).toEqual([])
    await svc.open()
    expect(made[1].calls.map((c) => c.method)).toEqual(['open'])
    // 열린 뒤에 죽으면 열기를 다시 건다
    made[1].die()
    expect(made[2].calls.map((c) => c.method)).toEqual(['open'])
    await svc.close()
  })

  it('죽을 때 기다리던 요청은 실패하고, 그다음 요청은 새 워커로 간다', async () => {
    const { made, svc } = await opened('svc-restart-inflight-')
    const waiting = svc.search(haveFilter, [])
    made[0].die()
    await expect(waiting).rejects.toThrow(/끝났습니다/)
    expect((await svc.search(haveFilter, [])).items.map((i) => i.code)).toEqual(['SSIS-001'])
    await svc.close()
  })

  it('다시 열지 못하면 준비 전 상태로 돌아가 기본값으로 답한다', async () => {
    const { dir, made, svc, statuses } = await opened('svc-restart-broken-')
    // 워커가 죽는 사이에 데이터 파일이 망가졌다
    made[0].release()
    fs.writeFileSync(path.join(dir, 'catalog.db'), 'not a database')
    made[0].die()
    await later()
    expect(svc.isReady).toBe(false)
    expect(statuses.at(-1)).toMatchObject({ ready: false })
    expect(logged()).toContain('작품 데이터를 다시 열지 못했습니다')
    expect(await svc.search({ ...base, text: 'ssis001' }, [])).toMatchObject({ mode: 'codes', catalogReady: false })
    await svc.close()
  })

  it('close()가 끈 것은 다시 띄우지 않는다 (끄는 도중에 죽어도)', async () => {
    const { made, svc } = await opened('svc-restart-close-')
    const closing = svc.close()
    made[0].die()
    await closing
    expect(made).toHaveLength(1)
    // 끈 뒤에 오는 exit도 다시 띄우지 않는다
    made[0].die()
    expect(made).toHaveLength(1)
    expect(logged()).toEqual([])
  })

  it('terminate로 끈 워커는 다시 띄우지 않는다', async () => {
    const { made, svc } = await opened('svc-restart-term-')
    await svc.close()
    await later()
    expect(made).toHaveLength(1)
  })

  it('1분 안에 3번 다시 띄운 뒤 또 죽으면 멈추고 기록하며, 준비 전 기본값으로 답한다. 한도가 풀린 뒤 다시 열면 새로 띄운다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { made, svc, statuses } = await opened('svc-restart-limit-')
    for (let i = 1; i <= 3; i++) {
      made.at(-1)!.die()
      expect(made).toHaveLength(i + 1)
    }
    await later()
    expect(svc.isReady).toBe(true)
    made.at(-1)!.die()
    expect(made).toHaveLength(4)
    expect(logged()).toEqual(['검색 워커가 끝나 다시 띄웁니다', '검색 워커가 끝나 다시 띄웁니다', '검색 워커가 끝나 다시 띄웁니다', '검색 워커를 더 띄우지 않습니다'])
    expect(svc.isReady).toBe(false)
    expect(statuses.at(-1)).toMatchObject({ ready: false })
    // 오류가 아니라 준비 전 기본값 (품번만)
    expect(await svc.search({ ...base, text: 'ssis001' }, [])).toMatchObject({ mode: 'codes', catalogReady: false })
    await expect(svc.setOwned(['SSIS-002'])).rejects.toThrow(/끝났습니다/)

    // 한도 안에서는 데이터를 다시 열려 해도 띄우지 못한다. 1분이 지나면 새로 띄우고 지금까지의 상태를 건다.
    await svc.open()
    expect(made).toHaveLength(4)
    expect(svc.isReady).toBe(false)
    vi.setSystemTime(Date.now() + 61_000)
    await svc.open()
    expect(made).toHaveLength(5)
    expect(svc.isReady).toBe(true)
    expect(made[4].calls.map((c) => c.method)).toEqual(['setNames', 'setOwned', 'open'])
    expect(made[4].calls[1].args).toEqual([['SSIS-002']])
    expect((await svc.search(haveFilter, [])).items.map((i) => i.code)).toEqual(['SSIS-002'])
    await svc.close()
  })

  it('가져오는 도중 검색 워커가 죽어도 가져오기는 이어지고 끝나면 새 데이터가 열린다', async () => {
    const { dir } = await importFixture(twoWorksDump(), { prefix: 'svc-restart-import-' })
    const made: InlineWorker[] = []
    const statuses: CatalogStatus[] = []
    const state = new JsonStore<CatalogState>(path.join(dir, 'catalog-state.json'), EMPTY_CATALOG_STATE, cleanCatalogState)
    let killed = false
    const svc = new CatalogService(dir, inlineCatalogWorker([], made), state, (s) => {
      statuses.push(s)
      if (s.job?.phase === 'import' && !killed) {
        killed = true
        made[0].die()
      }
    })
    await svc.open()
    await svc.importFile(path.join(dir, 'r18dotdev_dump_2026-10-06.sql.gz'))
    expect(killed).toBe(true)
    expect(statuses.at(-1)?.job).toMatchObject({ phase: 'done' })
    expect(svc.isReady).toBe(true)
    // 검색 워커 2개(처음·다시 띄운 것)와 가져오기 워커 1개
    expect(made).toHaveLength(3)
    expect((await svc.search({ ...base, text: 'SSIS-002' }, [])).items.map((i) => i.code)).toEqual(['SSIS-002'])
    await svc.close()
  })
})

/** 작품 n편(SSIS-001…)과 배우 1명이 든 덤프 */
function dumpOf(n: number): string {
  const works = Array.from({ length: n }, (_, i) =>
    video(`ssis${String(i + 1).padStart(5, '0')}`, `SSIS-${String(i + 1).padStart(3, '0')}`, `${i + 1}본째`, '2021-02-19', 2, 'digital'),
  )
  return (
    copy('derived_actress', ['id', 'name_romaji', 'image_url', 'name_kanji', 'name_kana'], [row(1, 'Ai', null, 'あい', 'あい')]) +
    copy('derived_video', VIDEO_COLS, works) +
    copy('derived_video_actress', ['content_id', 'actress_id', 'ordinality', 'release_date'], [row('ssis00001', 1, 1, null)])
  )
}

describe('CatalogService 가져오기가 끝났을 때의 글', () => {
  afterEach(() => vi.mocked(appLog.logError).mockClear())
  const doneMessage = (statuses: CatalogStatus[]) => {
    const job = statuses.at(-1)?.job
    expect(job).toMatchObject({ phase: 'done' })
    return job!.message
  }

  it('이전 데이터가 없으면 작품 수만 알린다 (차이 없음)', async () => {
    const dir = tmpDir('svc-import-first-')
    const { svc, statuses } = service(dir, [])
    await svc.open()
    expect(svc.isReady).toBe(false)
    await svc.importFile(writeDump(dir, dumpOf(2)))
    expect(doneMessage(statuses)).toMatch(/^작품 2편을 넣었습니다 \(2026-10-06 데이터, \d+초\)$/)
    expect(svc.isReady).toBe(true)
    await svc.close()
  })

  it('이전 데이터가 있으면 늘어난 만큼 "+n편", 줄어든 만큼 "−n편", 같으면 "변화 없음"을 덧붙인다', async () => {
    const { dir } = await importFixture(dumpOf(2), { prefix: 'svc-import-diff-' })
    const { svc, statuses } = service(dir, [])
    await svc.open()
    expect(statuses.at(-1)).toMatchObject({ ready: true, works: 2 })

    await svc.importFile(writeDump(dir, dumpOf(5), 'r18dotdev_dump_2026-10-13.sql.gz'))
    expect(doneMessage(statuses)).toMatch(/^작품 5편을 넣었습니다 \(\+3편, 2026-10-13 데이터, \d+초\)$/)
    expect(statuses.at(-1)).toMatchObject({ ready: true, works: 5 })

    await svc.importFile(writeDump(dir, dumpOf(5), 'r18dotdev_dump_2026-10-20.sql.gz'))
    expect(doneMessage(statuses)).toMatch(/^작품 5편을 넣었습니다 \(변화 없음, 2026-10-20 데이터, \d+초\)$/)

    await svc.importFile(writeDump(dir, dumpOf(1), 'r18dotdev_dump_2026-10-27.sql.gz'))
    expect(doneMessage(statuses)).toMatch(/^작품 1편을 넣었습니다 \(−4편, 2026-10-27 데이터, \d+초\)$/)
    await svc.close()
  })
})

describe('CatalogService 가져오기 워커가 죽었을 때', () => {
  afterEach(() => vi.mocked(appLog.logError).mockClear())

  it('멈춰 있지 않고 오류로 끝나며, 검색 워커와 데이터는 그대로 쓴다', async () => {
    const { dir } = await importFixture(twoWorksDump(), { prefix: 'svc-importer-dies-' })
    const made: InlineWorker[] = []
    const inline = inlineCatalogWorker([], made)
    let created = 0
    // 처음은 검색 워커, 두 번째(가져오기 워커)는 요청을 받자마자 죽는다
    const create = () => {
      if (++created === 1) return inline()
      const em = new EventEmitter() as EventEmitter & { postMessage(m: unknown): void; terminate(): Promise<number> }
      em.postMessage = () => void setImmediate(() => em.emit('exit', 1))
      em.terminate = async () => 0
      return em as unknown as Worker
    }
    const { svc, statuses } = service(dir, [], made, create)
    await svc.open()
    const file = path.join(dir, 'r18dotdev_dump_2026-10-07.sql.gz')
    fs.writeFileSync(file, 'not read')
    await svc.importFile(file)
    expect(statuses.at(-1)?.job).toMatchObject({ phase: 'error', message: expect.stringContaining('끝났습니다') })
    expect(svc.busy).toBe(false)
    expect(created).toBe(2)
    expect(svc.isReady).toBe(true)
    expect((await svc.search({ ...base, text: 'SSIS-001' }, [])).items.map((i) => i.code)).toEqual(['SSIS-001'])
    // 가져오기 워커는 다시 띄우지 않는다
    await later()
    expect(created).toBe(2)
    await svc.close()
  })
})

describe('CatalogService 데이터를 여는 도중 검색 워커가 죽었을 때', () => {
  afterEach(() => vi.mocked(appLog.logError).mockClear())

  it('열기 요청에 답하기 전에 죽으면 새 워커로 다시 열어 준비된다 (한글 이름·내 영상 품번도 먼저 걸린다)', async () => {
    const { dir } = await importFixture(twoWorksDump(), { prefix: 'svc-open-die-' })
    const made: InlineWorker[] = []
    const { svc, statuses } = service(dir, [], made)
    await svc.setNames({ 'actress:1': '고친이름' })
    await svc.setOwned(['SSIS-001'])
    const opening = svc.open()
    made[0].die()
    await opening
    // 다시 띄운 워커가 걸어 둔 것을 받은 뒤 열기 요청을 받았다
    expect(made).toHaveLength(2)
    expect(made[1].calls.map((c) => c.method)).toEqual(['setNames', 'setOwned', 'open'])
    expect(svc.isReady).toBe(true)
    expect(statuses.at(-1)).toMatchObject({ ready: true, works: 2, dumpDate: '2026-10-06' })
    // 데이터가 멀쩡한데 열지 못했다는 오류를 남기지 않는다
    expect(logged()).toEqual(['검색 워커가 끝나 다시 띄웁니다'])
    expect((await svc.search({ ...base, text: 'SSIS-001' }, [])).items.map((i) => i.code)).toEqual(['SSIS-001'])
    expect(await actressFound(svc)).toBe(1)
    await svc.close()
  })

  it('열기에 답한 바로 뒤 워커가 바뀌었어도 (답은 옛 워커가 연 것) 새 워커로 다시 연다', async () => {
    const { dir } = await importFixture(twoWorksDump(), { prefix: 'svc-open-die-after-' })
    const made: InlineWorker[] = []
    const { svc } = service(
      dir,
      [],
      made,
      inlineCatalogWorker([], made, (h) => (h.afterReply = (m) => m === 'open' && made.length === 1 && h.die())),
    )
    await svc.open()
    expect(made).toHaveLength(2)
    expect(made[1].calls.map((c) => c.method)).toEqual(['open'])
    expect(svc.isReady).toBe(true)
    expect((await svc.search({ ...base, text: 'SSIS-002' }, [])).items.map((i) => i.code)).toEqual(['SSIS-002'])
    await svc.close()
  })

  it('가져온 뒤 파일을 바꿔 끼우고 여는 도중 죽어도 새 워커로 다시 열어 작품 수가 나온다', async () => {
    const { dir } = await importFixture(twoWorksDump(), { prefix: 'svc-open-die-swap-' })
    const made: InlineWorker[] = []
    const statuses: CatalogStatus[] = []
    const state = new JsonStore<CatalogState>(path.join(dir, 'catalog-state.json'), EMPTY_CATALOG_STATE, cleanCatalogState)
    const svc = new CatalogService(dir, inlineCatalogWorker([], made), state, (s) => statuses.push(s))
    await svc.open()
    // 이제부터 검색 워커(made[0])가 열기 요청을 받자마자 죽는다 (바꿔 끼운 뒤의 open()이 받는 요청)
    made[0].onCall = (m) => {
      if (m === 'open') made[0].die()
    }
    await svc.importFile(path.join(dir, 'r18dotdev_dump_2026-10-06.sql.gz'))
    expect(statuses.at(-1)?.job).toMatchObject({ phase: 'done', message: expect.stringContaining('작품 2편') })
    expect(svc.isReady).toBe(true)
    expect(statuses.at(-1)).toMatchObject({ ready: true, works: 2 })
    // 검색 워커 둘(처음·다시 띄운 것)과 가져오기 워커 하나
    expect(made).toHaveLength(3)
    expect(made[2].calls.map((c) => c.method)).toEqual(['open'])
    expect((await svc.search({ ...base, text: 'SSIS-001' }, [])).items.map((i) => i.code)).toEqual(['SSIS-001'])
    await svc.close()
  })

  it('다시 띄운 워커도 계속 죽으면 한도(1분 3번)에서 멈추고 준비 전으로 둔다', async () => {
    const { dir } = await importFixture(twoWorksDump(), { prefix: 'svc-open-die-limit-' })
    const made: InlineWorker[] = []
    const { svc, statuses } = service(
      dir,
      [],
      made,
      inlineCatalogWorker([], made, (h) => (h.onCall = (m) => m === 'open' && h.die())),
    )
    await svc.open()
    // 처음 워커 + 다시 띄운 3개. 네 번째 죽음은 한도에 걸려 더 띄우지 않는다
    expect(made).toHaveLength(4)
    expect(made.map((h) => h.calls.map((c) => c.method))).toEqual([['open'], ['open'], ['open'], ['open']])
    expect(svc.isReady).toBe(false)
    expect(statuses.at(-1)).toMatchObject({ ready: false, works: 0 })
    expect(logged()).toEqual([
      '검색 워커가 끝나 다시 띄웁니다',
      '검색 워커가 끝나 다시 띄웁니다',
      '검색 워커가 끝나 다시 띄웁니다',
      '검색 워커를 더 띄우지 않습니다',
      '작품 데이터를 열지 못했습니다',
    ])
    // 열기를 멈췄으니 더 시도하지 않는다
    await later()
    expect(made).toHaveLength(4)
    expect(await svc.search({ ...base, text: 'ssis001' }, [])).toMatchObject({ mode: 'codes', catalogReady: false })
    await svc.close()
  })

  it('닫는 중이면 다시 열지 않는다 (죽어서 다시 띄운 뒤 close()가 와도)', async () => {
    const { dir } = await importFixture(twoWorksDump(), { prefix: 'svc-open-die-closing-' })
    const made: InlineWorker[] = []
    const { svc } = service(dir, [], made)
    const opening = svc.open()
    made[0].die()
    expect(made).toHaveLength(2)
    const closing = svc.close()
    await Promise.all([opening, closing])
    expect(made[1].calls.map((c) => c.method)).not.toContain('open')
    expect(svc.isReady).toBe(false)
  })
})

describe('CatalogService 자동 확인: 한 달 간격, 실패하면 하루 뒤 한 번', () => {
  const NOW = Date.UTC(2026, 10, 1, 9, 0, 0)
  const HOUR = 3_600_000
  /** 목록 페이지에 보이는 최신 덤프 날짜 */
  let pageDate = '2026-10-27'
  /** 목록 페이지 요청 수 (진짜 네트워크 대신 net.ts의 fetch를 바꿔 끼운다) */
  let asked = 0
  let online = true

  const setup = (dir = tmpDir('svc-autocheck-')) => {
    const made = service(dir, [])
    asked = 0
    online = true
    pageDate = '2026-10-27'
    setFetchImpl(async () => {
      asked++
      if (!online) throw new Error('연결할 수 없습니다')
      return new Response(`<a href="https://s3.example.wasabisys.com/r18/r18dotdev_dump_${pageDate}.sql.gz">dump</a> (1.2 GB)`)
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    return made
  }
  const at = (ms: number) => vi.setSystemTime(NOW + ms)

  afterEach(() => {
    vi.useRealTimers()
    setFetchImpl((url, init) => fetch(url, init))
  })

  it('확인한 지 29일이면 묻지 않고 30일이면 묻는다. 성공하면 그때부터 다시 한 달', async () => {
    const { svc, state } = setup()
    state.set({ ...EMPTY_CATALOG_STATE, lastCheck: NOW - 29 * DAY })
    await svc.autoCheck()
    expect(asked).toBe(0)
    state.set({ ...EMPTY_CATALOG_STATE, lastCheck: NOW - 30 * DAY })
    await svc.autoCheck()
    expect(asked).toBe(1)
    expect(state.get()).toMatchObject({ lastCheck: NOW, retryAt: null, latest: { date: '2026-10-27', sizeText: '1.2 GB' } })
    // 일주일·29일 뒤에는 다시 묻지 않고, 30일 뒤에는 묻는다
    at(7 * DAY)
    await svc.autoCheck()
    at(29 * DAY)
    await svc.autoCheck()
    expect(asked).toBe(1)
    at(30 * DAY)
    await svc.autoCheck()
    expect(asked).toBe(2)
    state.flush()
    await svc.close()
  })

  it('한 번도 확인하지 않았으면 묻는다', async () => {
    const { svc, state } = setup()
    await svc.autoCheck()
    expect(asked).toBe(1)
    expect(state.get().lastCheck).toBe(NOW)
    state.flush()
    await svc.close()
  })

  it('자동 확인이 실패하면 23시간에는 안 묻고 24시간에는 한 번 더 묻는다. 그것도 실패하면 한 달 동안 묻지 않는다', async () => {
    const { svc, state, statuses } = setup()
    state.set({ ...EMPTY_CATALOG_STATE, lastCheck: NOW - 40 * DAY })
    online = false
    vi.mocked(appLog.logError).mockClear()
    await svc.autoCheck() // 조용히 실패한다 (예외도, 화면에 보이는 오류도 없다)
    expect(logged()).toContain('작품 데이터 목록 확인 실패')
    expect(asked).toBe(1)
    expect(state.get()).toMatchObject({ lastCheck: NOW, retryAt: NOW + DAY })
    expect(statuses.every((s) => s.job === null)).toBe(true)

    at(23 * HOUR)
    await svc.autoCheck()
    expect(asked).toBe(1)
    at(24 * HOUR)
    await svc.autoCheck()
    expect(asked).toBe(2)
    expect(state.get()).toMatchObject({ lastCheck: NOW + 24 * HOUR, retryAt: null })

    // 다시 묻기도 실패했으니 한 달(마지막 시도에서 30일) 동안 더 묻지 않는다
    at(24 * HOUR + 29 * DAY)
    await svc.autoCheck()
    expect(asked).toBe(2)
    at(24 * HOUR + 30 * DAY)
    online = true
    await svc.autoCheck()
    expect(asked).toBe(3)
    expect(state.get()).toMatchObject({ retryAt: null, latest: { date: '2026-10-27' } })
    state.flush()
    await svc.close()
  })

  it('다시 묻기가 성공하면 표시를 지우고 그때부터 한 달', async () => {
    const { svc, state } = setup()
    state.set({ ...EMPTY_CATALOG_STATE, lastCheck: NOW - 40 * DAY })
    online = false
    await svc.autoCheck()
    expect(state.get().retryAt).toBe(NOW + DAY)
    online = true
    at(DAY + 2 * HOUR)
    await svc.autoCheck()
    expect(asked).toBe(2)
    expect(state.get()).toMatchObject({ lastCheck: NOW + DAY + 2 * HOUR, retryAt: null })
    at(DAY + 2 * HOUR + 29 * DAY)
    await svc.autoCheck()
    expect(asked).toBe(2)
    state.flush()
    await svc.close()
  })

  it('수동 "새 데이터 확인"이 실패해도 같은 규칙, 성공하면 다시 묻기를 지우고 그때부터 한 달', async () => {
    const { svc, state, statuses } = setup()
    state.set({ ...EMPTY_CATALOG_STATE, lastCheck: NOW - 2 * DAY })
    online = false
    await expect(svc.check()).rejects.toThrow('연결할 수 없습니다')
    expect(statuses.at(-1)?.job).toMatchObject({ phase: 'error' })
    expect(state.get()).toMatchObject({ lastCheck: NOW, retryAt: NOW + DAY })

    // 하루가 되기 전에는 자동으로 묻지 않는다
    online = true
    at(23 * HOUR)
    await svc.autoCheck()
    expect(asked).toBe(1)
    // 그 사이 사람이 다시 눌러 성공하면 다시 묻기는 사라진다
    await svc.check()
    expect(state.get()).toMatchObject({ lastCheck: NOW + 23 * HOUR, retryAt: null })
    at(DAY + HOUR)
    await svc.autoCheck()
    expect(asked).toBe(2)
    at(23 * HOUR + 29 * DAY)
    await svc.autoCheck()
    expect(asked).toBe(2)
    at(23 * HOUR + 30 * DAY)
    await svc.autoCheck()
    expect(asked).toBe(3)
    state.flush()
    await svc.close()
  })

  it('수동 "업데이트"도 확인이 실패하면 같은 규칙, 이미 최신이라고 끝나면 그때부터 다시 한 달', async () => {
    const { dir } = await importFixture(twoWorksDump(), { prefix: 'svc-autocheck-update-' })
    const { svc, state } = setup(dir)
    await svc.open()
    state.set({ ...EMPTY_CATALOG_STATE, lastCheck: NOW - 20 * DAY, retryAt: NOW - HOUR })
    online = false
    await expect(svc.update()).rejects.toThrow('연결할 수 없습니다')
    expect(state.get()).toMatchObject({ lastCheck: NOW, retryAt: NOW + DAY })

    online = true
    pageDate = '2026-10-06' // 가진 데이터와 같은 날짜: 받지 않고 끝난다
    at(2 * HOUR)
    await svc.update()
    expect(svc.status().job).toMatchObject({ phase: 'done', message: expect.stringContaining('이미 최신') })
    expect(state.get()).toMatchObject({ lastCheck: NOW + 2 * HOUR, retryAt: null })
    at(2 * HOUR + 29 * DAY)
    await svc.autoCheck()
    expect(asked).toBe(2)
    at(2 * HOUR + 30 * DAY)
    await svc.autoCheck()
    expect(asked).toBe(3)
    state.flush()
    await svc.close()
  })

  it('status().lastCheck는 지금처럼 마지막으로 물어 본 때 (성공·실패 모두)', async () => {
    const { svc, state } = setup()
    online = false
    await svc.autoCheck()
    expect(svc.status().lastCheck).toBe(NOW)
    online = true
    at(DAY)
    await svc.autoCheck()
    expect(svc.status().lastCheck).toBe(NOW + DAY)
    expect(svc.status().latest).toMatchObject({ date: '2026-10-27' })
    state.flush()
    await svc.close()
  })

  it('옛 상태 파일(retryAt 없음)을 읽어도 같은 규칙', async () => {
    const dir = tmpDir('svc-autocheck-old-')
    fs.writeFileSync(
      path.join(dir, 'catalog-state.json'),
      JSON.stringify({ lastCheck: NOW - 31 * DAY, latest: { url: 'https://r18.dev/dumps/latest', date: '2026-09-29', sizeText: null } }),
    )
    const { svc, state } = setup(dir)
    expect(state.get()).toMatchObject({ lastCheck: NOW - 31 * DAY, retryAt: null, latest: { date: '2026-09-29' } })
    await svc.autoCheck()
    expect(asked).toBe(1)
    expect(state.get()).toMatchObject({ lastCheck: NOW, retryAt: null, latest: { date: '2026-10-27' } })
    state.flush()
    await svc.close()
  })

  it('작업 중이면 묻지 않는다', async () => {
    const { svc, state } = setup()
    // 수동 확인이 도는 중(job이 check 단계)에 자동 확인을 부르면 건너뛴다
    const manual = svc.check().catch(() => {})
    await svc.autoCheck()
    await manual
    expect(asked).toBe(1)
    state.flush()
    await svc.close()
  })
})
