// 실제 사이트에는 요청하지 않고 Windows curl 실행·응답 및 Electron 전송을 대신한다.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCatalogListTransport, createCurlListFetch, parseCurlListResponse } from '../../src/main/catalog/curlList'
import { checkLatest, DUMPS_PAGE, setDumpListTransport } from '../../src/main/catalog/dumpSource'
import { gate, HttpError } from '../../src/main/net'

function result(status: number, body = '', retryAfter = '', url = DUMPS_PAGE): string {
  return body + '\n--CoverViewer-Curl-Result--\n' + status + '\n' + url + '\ntext/html; charset=utf-8\n' + retryAfter + '\n'
}

afterEach(() => setDumpListTransport(undefined))

describe('Windows curl 공개 목록', () => {
  it('표준 GET을 한 번 실행하고 목록 본문·응답 상태를 전달한다', async () => {
    const run = vi.fn(async (_exe: string, _args: string[], _signal?: AbortSignal) => result(200, '목록'))
    const fetch = createCurlListFetch('C:\\Windows\\System32\\curl.exe', run)
    const signal = new AbortController().signal
    const res = await fetch(DUMPS_PAGE, { signal })
    expect(res.status).toBe(200)
    expect(res.url).toBe(DUMPS_PAGE)
    expect(await res.text()).toBe('목록')
    expect(run).toHaveBeenCalledTimes(1)
    const [exe, args, passedSignal] = run.mock.calls[0]
    expect(exe).toBe('C:\\Windows\\System32\\curl.exe')
    expect(args[0]).toBe('--disable')
    expect(args.at(-1)).toBe(DUMPS_PAGE)
    expect(args).not.toContain('--insecure')
    expect(args).not.toContain('--user-agent')
    expect(passedSignal).toBe(signal)
  })

  it('HTTP 상태와 Retry-After를 보존하고 비정상 응답·허용하지 않은 성공 주소는 거절한다', () => {
    const res = parseCurlListResponse(result(429, 'too many', '300'))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('300')
    expect(() => parseCurlListResponse('HTML only')).toThrow('HTTP 상태')
    expect(() => parseCurlListResponse(result(200, '', '', 'https://untrusted.example/dumps'))).toThrow('허용하지 않은')
  })

  it('직접 연결인 경우에만 Windows curl을 사용하며 등록된 프록시는 Electron으로 유지한다', async () => {
    const electron = vi.fn(async () => new Response('electron'))
    const curl = vi.fn(async () => new Response('curl'))
    const selected = vi.fn()
    const direct = createCatalogListTransport(electron, async () => 'DIRECT', curl, selected)
    const proxied = createCatalogListTransport(electron, async () => 'PROXY localhost:8080', curl, selected)
    const absent = createCatalogListTransport(electron, async () => 'DIRECT', null, selected)
    expect(await (await direct(DUMPS_PAGE)).text()).toBe('curl')
    expect(await (await proxied(DUMPS_PAGE)).text()).toBe('electron')
    expect(await (await absent(DUMPS_PAGE)).text()).toBe('electron')
    expect(curl).toHaveBeenCalledTimes(1)
    expect(electron).toHaveBeenCalledTimes(2)
    expect(selected.mock.calls).toEqual([['windows-curl'], ['electron'], ['electron']])
  })

  it('403 뒤 다른 전송 방식으로 다시 요청하지 않고 서버 자리를 반환한다', async () => {
    const electron = vi.fn(async () => new Response('unexpected'))
    const run = vi.fn(async () => result(403, 'Forbidden'))
    setDumpListTransport(createCatalogListTransport(electron, async () => 'DIRECT', createCurlListFetch('curl.exe', run)))
    await expect(checkLatest()).rejects.toBeInstanceOf(HttpError)
    expect(run).toHaveBeenCalledTimes(1)
    expect(electron).not.toHaveBeenCalled()
    expect(gate.inFlight('r18.dev')).toBe(0)
  })

  it('정상 목록을 가져와 기존 파서에서 처리한다', async () => {
    const body = '<a href="https://s3.example.wasabisys.com/db/r18dotdev_dump_2026-10-13.sql.gz">dump</a> (2 GB)'
    const run = vi.fn(async () => result(200, body))
    setDumpListTransport(createCurlListFetch('curl.exe', run))
    expect(await checkLatest()).toEqual({
      url: 'https://s3.example.wasabisys.com/db/r18dotdev_dump_2026-10-13.sql.gz',
      date: '2026-10-13',
      sizeText: '2 GB',
    })
    expect(run).toHaveBeenCalledTimes(1)
  })
})
