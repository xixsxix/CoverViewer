// 네트워크 규칙: 덤프를 흘려 받는 fetchStream이 이미지 요청(request)과 같은 규칙을 따르는지.
// 서버 자리(gate)를 받는 동안 쥐고 끝나면 돌려주는지, 429·503이면 Retry-After만큼 쉬고 응답을 버리는지, abort 리스너를 떼는지, Range가 그대로 가는지.
// 진짜 요청은 보내지 않는다: setFetchImpl로 가짜 fetch를 끼운다. gate는 모듈 하나라 테스트마다 모듈을 새로 불러 쉬는 서버·자리를 비운다.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanTmp, tmpDir } from './tmp'

afterAll(cleanTmp)

type Net = typeof import('../../src/main/net')
type Dump = typeof import('../../src/main/catalog/dumpSource')

let net: Net
let dump: Dump
/** 가짜 fetch가 받은 요청 */
let calls: { url: string; init: RequestInit | undefined }[]
/** URL(전체) → 응답. 없으면 테스트가 잘못된 것 */
let respond: (url: string, init: RequestInit | undefined) => Response

beforeEach(async () => {
  vi.resetModules()
  net = await import('../../src/main/net')
  dump = await import('../../src/main/catalog/dumpSource')
  calls = []
  respond = () => {
    throw new Error('응답을 정하지 않았습니다')
  }
  net.setFetchImpl(async (url, init) => {
    calls.push({ url, init })
    return respond(url, init)
  })
})

const enc = new TextEncoder()
const tick = () => new Promise<void>((r) => setTimeout(r, 0))

/** 밀어 넣는 대로 나오는 본문. cancelled로 서버 쪽 연결이 닫혔는지 본다. */
function liveBody() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>
  const state = { cancelled: false }
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c
    },
    cancel() {
      state.cancelled = true
    },
  })
  return { stream, state, push: (s: string) => ctrl.enqueue(enc.encode(s)), close: () => ctrl.close() }
}

/** signal에 달린 abort 리스너를 세기 위해 add/remove를 가로챈다 (once 리스너는 불리면 저절로 빠지므로 직접 떼는 것만 센다) */
function trackAbortListeners(signal: AbortSignal): Set<unknown> {
  const live = new Set<unknown>()
  const add = signal.addEventListener.bind(signal)
  const remove = signal.removeEventListener.bind(signal)
  signal.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions | boolean) => {
    if (type === 'abort') live.add(listener)
    add(type, listener, options)
  }) as typeof signal.addEventListener
  signal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: EventListenerOptions | boolean) => {
    if (type === 'abort') live.delete(listener)
    remove(type, listener, options)
  }) as typeof signal.removeEventListener
  return live
}

describe('fetchStream: 서버 자리', () => {
  it('받는 동안 자리를 쥐고, 끝까지 읽으면 돌려준다', async () => {
    const body = liveBody()
    respond = () => new Response(body.stream, { status: 200, headers: { 'content-length': '5' } })
    const res = await net.fetchStream('https://dump.test/a.gz')
    expect(net.gate.inFlight('dump.test')).toBe(1)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-length')).toBe('5')

    const reader = res.body!.getReader()
    body.push('he')
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('he')
    expect(net.gate.inFlight('dump.test')).toBe(1)
    body.push('llo')
    body.close()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('llo')
    expect((await reader.read()).done).toBe(true)
    expect(net.gate.inFlight('dump.test')).toBe(0)
  })

  it('중간에 취소해도 자리를 돌려주고 서버 쪽 연결을 닫는다', async () => {
    const body = liveBody()
    respond = () => new Response(body.stream, { status: 200 })
    const res = await net.fetchStream('https://dump.test/a.gz')
    expect(net.gate.inFlight('dump.test')).toBe(1)
    await res.body!.cancel()
    expect(net.gate.inFlight('dump.test')).toBe(0)
    expect(body.state.cancelled).toBe(true)
  })

  it('읽다 실패해도 자리를 돌려준다', async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        c.error(new Error('연결이 끊겼습니다'))
      },
    })
    respond = () => new Response(stream, { status: 200 })
    const res = await net.fetchStream('https://dump.test/a.gz')
    await expect(res.arrayBuffer()).rejects.toThrow('연결이 끊겼습니다')
    expect(net.gate.inFlight('dump.test')).toBe(0)
  })

  it('받는 동안 같은 서버의 다른 요청은 기다리고(r18.dev는 1개), 다른 서버는 막지 않는다', async () => {
    const body = liveBody()
    respond = (url) => (url.includes('/dumps/big') ? new Response(body.stream, { status: 200 }) : new Response('ok', { status: 200 }))
    const res = await net.fetchStream('https://r18.dev/dumps/big.gz')

    let sameHost = false
    const waiting = net.request('https://r18.dev/dumps').then(() => (sameHost = true))
    const other = await net.fetchBytes('https://pics.dmm.co.jp/x.jpg')
    expect(new TextDecoder().decode(other.data)).toBe('ok')
    await tick()
    expect(sameHost).toBe(false)

    body.push('x')
    body.close()
    await res.arrayBuffer()
    await waiting
    expect(sameHost).toBe(true)
    expect(net.gate.inFlight('r18.dev')).toBe(0)
  })

  it('본문이 없는 응답(204)은 바로 자리를 돌려준다', async () => {
    respond = () => new Response(null, { status: 204 })
    const res = await net.fetchStream('https://dump.test/a.gz')
    expect(res.body).toBeNull()
    expect(net.gate.inFlight('dump.test')).toBe(0)
  })
})

describe('fetchStream: 429·503', () => {
  it.each([
    ['429', 429, '120', 120_000],
    ['503', 503, '90', 90_000],
    ['Retry-After가 없으면 10분', 429, null, 10 * 60_000],
    ['Retry-After가 숫자가 아니면 10분', 503, 'Wed, 21 Oct 2026 07:28:00 GMT', 10 * 60_000],
    ['Retry-After는 1시간까지만', 429, '999999', 60 * 60_000],
  ])('%s: 서버를 쉬게 하고 응답을 버린 뒤 HttpError', async (_name, status, retryAfter, ms) => {
    const body = liveBody()
    respond = () => new Response(body.stream, { status, headers: retryAfter ? { 'retry-after': retryAfter } : {} })
    const err = await net.fetchStream('https://dump.test/a.gz').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(net.HttpError)
    expect((err as InstanceType<Net['HttpError']>).status).toBe(status)
    expect(body.state.cancelled).toBe(true)
    expect(net.gate.inFlight('dump.test')).toBe(0)
    const left = net.gate.cooling('dump.test')
    expect(left).toBeGreaterThan(ms - 5_000)
    expect(left).toBeLessThanOrEqual(ms)
    expect(net.gate.coolingHosts().map((h) => h.host)).toContain('dump.test')

    // 쉬는 동안에는 요청 자체를 보내지 않는다
    const before = calls.length
    await expect(net.fetchStream('https://dump.test/a.gz')).rejects.toBeInstanceOf(net.HttpError)
    expect(calls.length).toBe(before)
  })

  it('이미지 요청(request)과 같은 시간만큼 쉰다', async () => {
    respond = () => new Response('', { status: 429, headers: { 'retry-after': '45' } })
    await expect(net.request('https://img.test/a.jpg')).rejects.toBeInstanceOf(net.HttpError)
    await expect(net.fetchStream('https://dump.test/a.gz')).rejects.toBeInstanceOf(net.HttpError)
    expect(Math.abs(net.gate.cooling('img.test') - net.gate.cooling('dump.test'))).toBeLessThan(1_000)
  })

  it('이미지 요청이 서버를 쉬게 했으면 덤프도 그 서버에는 요청하지 않는다', async () => {
    net.gate.cool('dump.test', 60_000)
    await expect(net.fetchStream('https://dump.test/a.gz')).rejects.toBeInstanceOf(net.HttpError)
    expect(calls).toHaveLength(0)
    expect(net.gate.inFlight('dump.test')).toBe(0)
  })

  it('2xx가 아닌 다른 오류(404 등)도 응답을 버리고 자리를 돌려준다', async () => {
    const body = liveBody()
    respond = () => new Response(body.stream, { status: 404 })
    const err = await net.fetchStream('https://dump.test/a.gz').catch((e: unknown) => e)
    expect((err as InstanceType<Net['HttpError']>).status).toBe(404)
    expect(body.state.cancelled).toBe(true)
    expect(net.gate.inFlight('dump.test')).toBe(0)
    expect(net.gate.cooling('dump.test')).toBe(0)
  })

  it('fetch 자체가 실패해도 자리를 돌려준다', async () => {
    respond = () => {
      throw new Error('연결할 수 없습니다')
    }
    await expect(net.fetchStream('https://dump.test/a.gz')).rejects.toThrow('연결할 수 없습니다')
    expect(net.gate.inFlight('dump.test')).toBe(0)
  })
})

describe('fetchStream: 중단(abort)', () => {
  it('받는 도중 중단하면 리스너를 떼고 자리를 돌려주며 읽는 쪽에 오류가 간다 (fetch가 중단을 몰라도)', async () => {
    const body = liveBody()
    respond = () => new Response(body.stream, { status: 200 })
    const ac = new AbortController()
    const live = trackAbortListeners(ac.signal)
    const res = await net.fetchStream('https://dump.test/a.gz', { signal: ac.signal })
    expect(live.size).toBe(1)
    const reader = res.body!.getReader()
    const pending = reader.read()
    ac.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(live.size).toBe(0)
    expect(net.gate.inFlight('dump.test')).toBe(0)
    expect(body.state.cancelled).toBe(true)
  })

  it('끝까지 읽었을 때도 리스너를 뗀다', async () => {
    const ac = new AbortController()
    const live = trackAbortListeners(ac.signal)
    respond = () => new Response('done', { status: 200 })
    const res = await net.fetchStream('https://dump.test/a.gz', { signal: ac.signal })
    expect(await res.text()).toBe('done')
    expect(live.size).toBe(0)
    expect(net.gate.inFlight('dump.test')).toBe(0)
  })

  it('취소했을 때도 리스너를 뗀다', async () => {
    const ac = new AbortController()
    const live = trackAbortListeners(ac.signal)
    respond = () => new Response(liveBody().stream, { status: 200 })
    const res = await net.fetchStream('https://dump.test/a.gz', { signal: ac.signal })
    expect(live.size).toBe(1)
    await res.body!.cancel()
    expect(live.size).toBe(0)
  })

  it('429·404로 실패한 요청에는 리스너가 남지 않는다', async () => {
    for (const status of [429, 404]) {
      const ac = new AbortController()
      const live = trackAbortListeners(ac.signal)
      respond = () => new Response('', { status })
      await expect(net.fetchStream(`https://dump${status}.test/a.gz`, { signal: ac.signal })).rejects.toBeInstanceOf(net.HttpError)
      expect(live.size).toBe(0)
      expect(net.gate.inFlight(`dump${status}.test`)).toBe(0)
    }
  })

  it('자리를 기다리다 중단되면 요청을 보내지 않고 자리도 새지 않는다', async () => {
    const body = liveBody()
    respond = () => new Response(body.stream, { status: 200 })
    const first = await net.fetchStream('https://r18.dev/dumps/big.gz')
    const ac = new AbortController()
    const second = net.fetchStream('https://r18.dev/dumps/other.gz', { signal: ac.signal })
    const result = second.catch((e: unknown) => e)
    await tick()
    expect(calls).toHaveLength(1)
    ac.abort()
    body.close()
    await first.arrayBuffer()
    expect(await result).toMatchObject({ name: 'AbortError' })
    expect(calls).toHaveLength(1)
    expect(net.gate.inFlight('r18.dev')).toBe(0)
  })
})

describe('fetchStream: 이어받기', () => {
  it('from이 있으면 Range를 붙이고 다른 헤더·상태는 그대로 둔다', async () => {
    respond = () => new Response('tail', { status: 206, headers: { 'content-range': 'bytes 1000-1003/1004' } })
    const res = await net.fetchStream('https://dump.test/a.gz', { from: 1000, headers: { 'x-test': '1' } })
    expect(calls[0].init?.headers).toEqual({ 'x-test': '1', Range: 'bytes=1000-' })
    expect(calls[0].init?.redirect).toBe('follow')
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 1000-1003/1004')
    expect(await res.text()).toBe('tail')
  })

  it('from이 없거나 0이면 Range가 없고, 받은 헤더 객체도 바꾸지 않는다', async () => {
    respond = () => new Response('all', { status: 200 })
    const headers = { 'x-test': '1' }
    await (await net.fetchStream('https://dump.test/a.gz', { headers })).arrayBuffer()
    await (await net.fetchStream('https://dump.test/a.gz', { headers, from: 0 })).arrayBuffer()
    for (const c of calls) expect(c.init?.headers).toEqual({ 'x-test': '1' })
    expect(headers).toEqual({ 'x-test': '1' })
  })
})

describe('checkLatest: 덤프 목록과 HTTP 오류', () => {
  it('다른 링크 형식에서도 허용된 최신 파일과 크기를 찾는다', () => {
    const page = [
      '<a href="https://s3.example.wasabisys.com/db/r18dotdev_dump_2026-10-06.sql.gz">old</a> (1 GB)',
      "<a class='download' HREF = 'https://s3.example.wasabisys.com/db/r18dotdev_dump_2026-10-13.sql.gz?x=1&amp;y=2'><span>new</span></a> (2 GB)",
      '<a href="https://untrusted.example/r18dotdev_dump_2026-10-20.sql.gz">ignore</a>',
      '<a href="https://user:pass@r18.dev/r18dotdev_dump_2026-10-27.sql.gz">ignore</a>',
    ].join('\n')
    expect(dump.parseDumpsPage(page)).toEqual({
      url: 'https://s3.example.wasabisys.com/db/r18dotdev_dump_2026-10-13.sql.gz?x=1&y=2',
      date: '2026-10-13',
      sizeText: '2 GB',
    })
  })

  it('상대 링크와 기존 latest 대체 주소를 지원한다', async () => {
    expect(dump.parseDumpsPage('<a href="/files/r18dotdev_dump_2026-10-13.sql.gz">dump</a>')).toEqual({
      url: 'https://r18.dev/files/r18dotdev_dump_2026-10-13.sql.gz',
      date: '2026-10-13',
      sizeText: null,
    })
    respond = () => new Response('목록 없음')
    expect(await dump.checkLatest()).toEqual({ url: 'https://r18.dev/dumps/latest', date: null, sizeText: null })
    expect(calls).toHaveLength(1)
  })

  it('목록 403이면 다운로드로 넘어가지 않고 단계와 호스트를 알려 준다', async () => {
    respond = () => new Response('Forbidden', { status: 403 })
    await expect(dump.checkLatest()).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('덤프 목록 확인 실패 (r18.dev, HTTP 403)'),
    })
    expect(calls).toHaveLength(1)
    expect(net.gate.inFlight('r18.dev')).toBe(0)
  })

  it('다운로드 403이면 응답 호스트만 표시하고 서명 쿼리를 숨긴다', async () => {
    const dest = path.join(tmpDir('net-dump-403-'), 'dump.sql.gz')
    respond = () => {
      const res = new Response('Forbidden', { status: 403 })
      Object.defineProperty(res, 'url', { value: 'https://s3.example.wasabisys.com/db/file.gz?signature=secret' })
      return res
    }
    const err = await dump.downloadDump(dump.DUMPS_PAGE + '/latest', dest, () => {}, new AbortController().signal).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(net.HttpError)
    expect((err as Error).message).toContain('덤프 파일 다운로드 실패 (s3.example.wasabisys.com, HTTP 403)')
    expect((err as Error).message).not.toContain('signature')
    expect((err as Error).message).not.toContain('secret')
    expect(calls).toHaveLength(1)
    expect(fs.existsSync(dest)).toBe(false)
    expect(fs.existsSync(dest + '.part')).toBe(false)
    expect(net.gate.inFlight('r18.dev')).toBe(0)
  })
})

describe('downloadDump: 가짜 fetch로', () => {
  const URL = 'https://r18.dev/dumps/r18dotdev_dump_2026-10-06.sql.gz'
  const GZ = new Uint8Array([0x1f, 0x8b, 8, 0, 1, 2, 3, 4])

  it('받아서 .part에서 최종 이름으로 옮기고 자리를 돌려준다. 이어받을 때는 Range를 보낸다', async () => {
    const dir = tmpDir('net-dump-')
    const dest = path.join(dir, 'dump.sql.gz')
    // 끊긴 상태: 8바이트라고 했는데 4바이트까지 받고 끝난 .part
    respond = () => new Response(GZ.slice(0, 4), { status: 200, headers: { 'content-length': '8' } })
    await expect(dump.downloadDump(URL, dest, () => {}, new AbortController().signal)).rejects.toThrow('받는 도중 끊겼습니다')
    expect(net.gate.inFlight('r18.dev')).toBe(0)
    expect(fs.statSync(`${dest}.part`).size).toBe(4)

    respond = () => new Response(GZ.slice(4), { status: 206, headers: { 'content-length': '4' } })
    let last = [0, 0]
    await dump.downloadDump(URL, dest, (b, t) => (last = [b, t]), new AbortController().signal)
    expect(calls[1].init?.headers).toEqual({ Range: 'bytes=4-' })
    expect(last).toEqual([8, 8])
    expect([...fs.readFileSync(dest)]).toEqual([...GZ])
    expect(fs.existsSync(`${dest}.part`)).toBe(false)
    expect(net.gate.inFlight('r18.dev')).toBe(0)
  })

  it('받는 도중 취소하면 취소했다고 알리고 연결을 닫아 자리를 돌려준다', async () => {
    const dir = tmpDir('net-dump-')
    const body = liveBody()
    respond = () => new Response(body.stream, { status: 200, headers: { 'content-length': '100' } })
    const ac = new AbortController()
    let started!: () => void
    const progressed = new Promise<void>((r) => (started = r))
    const done = dump.downloadDump(URL, path.join(dir, 'dump.sql.gz'), () => started(), ac.signal)
    const result = done.catch((e: unknown) => e)
    await tick()
    body.push('abc')
    await progressed
    expect(net.gate.inFlight('r18.dev')).toBe(1)
    ac.abort()
    expect(((await result) as Error).message).toBe('취소했습니다')
    expect(net.gate.inFlight('r18.dev')).toBe(0)
    expect(body.state.cancelled).toBe(true)
  })

  it('429면 서버를 쉬게 하고 오류로 끝난다', async () => {
    const dir = tmpDir('net-dump-')
    respond = () => new Response('', { status: 429, headers: { 'retry-after': '300' } })
    await expect(dump.downloadDump(URL, path.join(dir, 'dump.sql.gz'), () => {}, new AbortController().signal)).rejects.toBeInstanceOf(net.HttpError)
    expect(net.gate.cooling('r18.dev')).toBeGreaterThan(295_000)
    expect(net.gate.inFlight('r18.dev')).toBe(0)
  })
})
