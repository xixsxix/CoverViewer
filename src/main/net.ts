// 네트워크 요청. 실제 앱에서는 Electron net.fetch로 바꿔 끼워 Windows 프록시·VPN 설정을 따른다.
//
// 사이트 차단을 피하려고:
//  - 서버마다 동시에 보내는 요청 수를 제한한다.
//  - 429(너무 많은 요청)·503을 받으면 그 서버에는 한동안 요청하지 않는다.
//  - 받은 표지는 디스크에 저장해 같은 그림을 다시 요청하지 않는다 (covers.ts).

export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>

let fetchImpl: FetchImpl = (url, init) => fetch(url, init)

export function setFetchImpl(f: FetchImpl): void {
  fetchImpl = f
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public responseHost?: string,
  ) {
    super(message)
  }
}

const HOST_LIMIT: Record<string, number> = {
  'pics.dmm.co.jp': 6,
  'pics.dmm.com': 6,
  'r18.dev': 1,
}
const DEFAULT_LIMIT = 4
/** 서버가 쉬라고 하면 기다릴 시간 (Retry-After가 없을 때) */
const COOL_MS = 10 * 60_000

class HostGate {
  private active = new Map<string, number>()
  private waiting = new Map<string, (() => void)[]>()
  private coolUntil = new Map<string, number>()

  cooling(host: string): number {
    const until = this.coolUntil.get(host) ?? 0
    return Math.max(0, until - Date.now())
  }

  cool(host: string, ms: number): void {
    this.coolUntil.set(host, Date.now() + ms)
  }

  /** 지금 쉬는 중인 서버 목록 (설정 화면 표시용) */
  coolingHosts(): { host: string; ms: number }[] {
    return [...this.coolUntil.keys()].map((host) => ({ host, ms: this.cooling(host) })).filter((h) => h.ms > 0)
  }

  /** 서버의 자리 하나를 잡고, 돌려주는 함수를 건넨다 (여러 번 불러도 한 번만 돌려준다). */
  async acquire(host: string): Promise<() => void> {
    const limit = HOST_LIMIT[host] ?? DEFAULT_LIMIT
    if ((this.active.get(host) ?? 0) >= limit) {
      await new Promise<void>((resolve) => {
        const list = this.waiting.get(host) ?? []
        list.push(resolve)
        this.waiting.set(host, list)
      })
    }
    this.active.set(host, (this.active.get(host) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      this.active.set(host, (this.active.get(host) ?? 1) - 1)
      this.waiting.get(host)?.shift()?.()
    }
  }

  /** 지금 그 서버에서 자리를 쥐고 있는 요청 수 */
  inFlight(host: string): number {
    return this.active.get(host) ?? 0
  }

  async run<T>(host: string, fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire(host)
    try {
      return await fn()
    } finally {
      release()
    }
  }
}

export const gate = new HostGate()

export interface FetchOptions {
  timeoutMs?: number
  signal?: AbortSignal
  headers?: Record<string, string>
  /** 특정 공개 데이터 요청의 전송 방식. 지정하지 않으면 기존 Electron 전송을 사용한다. */
  transport?: FetchImpl
}

function checkCooling(host: string): void {
  const ms = gate.cooling(host)
  if (ms > 0) throw new HttpError(429, `${host} 서버가 요청을 줄여 달라고 해서 ${Math.ceil(ms / 60_000)}분 동안 쉽니다`)
}

/** 응답을 보낸 호스트만 기록한다. 경로·쿼리·인증 정보는 기록하지 않는다. */
function responseHost(res: Response, fallback: string): string {
  try {
    return new URL(res.url).hostname || fallback
  } catch {
    return fallback
  }
}

/** 429·503이면 그 서버를 쉬게 하고(Retry-After가 있으면 그 시간만큼) 응답을 버린 뒤 HttpError를 던진다. */
function rejectIfThrottled(host: string, res: Response): void {
  if (res.status !== 429 && res.status !== 503) return
  const retry = Number(res.headers.get('retry-after'))
  gate.cool(host, Number.isFinite(retry) && retry > 0 ? Math.min(retry * 1000, 60 * 60_000) : COOL_MS)
  res.body?.cancel().catch(() => {})
  throw new HttpError(res.status, `${host} 서버가 요청을 줄여 달라고 했습니다 (HTTP ${res.status})`, responseHost(res, host))
}

/** 요청 하나. 응답 상태가 429·503이면 그 서버를 쉬게 한다. */
export async function request(url: string, opts: FetchOptions = {}): Promise<Response> {
  const host = new URL(url).hostname
  checkCooling(host)
  return gate.run(host, async () => {
    checkCooling(host)
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20_000)
    const onAbort = () => ctrl.abort()
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const res = await (opts.transport ?? fetchImpl)(url, { signal: ctrl.signal, headers: opts.headers, redirect: 'follow' })
      rejectIfThrottled(host, res)
      return res
    } catch (e) {
      if (ctrl.signal.aborted && !opts.signal?.aborted && !(e instanceof HttpError)) throw new Error('응답 시간이 초과되었습니다')
      throw e
    } finally {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
    }
  })
}

/** 내용을 통째로 받는다. 2xx가 아니면 HttpError. */
export async function fetchBytes(url: string, opts: FetchOptions = {}): Promise<{ data: Uint8Array; finalUrl: string; type: string }> {
  const res = await request(url, opts)
  if (!res.ok) {
    res.body?.cancel().catch(() => {})
    throw new HttpError(res.status, `HTTP ${res.status}`, responseHost(res, new URL(url).hostname))
  }
  const data = new Uint8Array(await res.arrayBuffer())
  return { data, finalUrl: res.url || url, type: res.headers.get('content-type') ?? '' }
}

export async function fetchText(url: string, opts: FetchOptions = {}): Promise<string> {
  const { data } = await fetchBytes(url, opts)
  return new TextDecoder().decode(data)
}

/**
 * 응답 본문을 한 겹 싸서, 다 읽거나 읽다 실패하거나 취소·중단되면 `finish`를 한 번 부른다.
 * 이 함수가 abort 리스너를 달고, `finish`가 불리면 뗀다 (서버 자리를 돌려주는 일은 `finish`가 한다).
 */
function guardBody(body: ReadableStream<Uint8Array>, signal: AbortSignal | undefined, finish: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let ended = false
  let onAbort: () => void = () => {}
  const end = () => {
    if (ended) return false
    ended = true
    signal?.removeEventListener('abort', onAbort)
    finish()
    return true
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      // 가짜 fetch나 멈춘 연결은 abort를 못 알아챌 수 있으므로, 중단되면 읽는 쪽에도 직접 오류를 알린다.
      onAbort = () => {
        if (!end()) return
        controller.error(signal?.reason)
        reader.cancel().catch(() => {})
      }
      if (signal?.aborted) onAbort()
      else signal?.addEventListener('abort', onAbort, { once: true })
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (ended) return
        if (done) {
          end()
          controller.close()
        } else {
          controller.enqueue(value)
        }
      } catch (e) {
        if (end()) controller.error(e)
      }
    },
    cancel(reason) {
      end()
      return reader.cancel(reason)
    },
  })
}

/**
 * 큰 파일을 흘려 받는다 (덤프). Range로 이어받기를 지원한다.
 * 이미지 요청과 같은 규칙을 따른다: 받는 동안 그 서버의 자리 하나를 쥐고(`gate`), 429·503이면 그 서버를 쉬게 한다.
 * 자리는 본문을 다 읽거나 읽다 실패하거나 취소·중단될 때 돌려준다. 그러니 받은 쪽은 끝까지 읽거나 `body.cancel()`을 해야 한다.
 */
export async function fetchStream(url: string, opts: FetchOptions & { from?: number } = {}): Promise<Response> {
  const headers = { ...(opts.headers ?? {}) }
  if (opts.from) headers.Range = `bytes=${opts.from}-`
  const host = new URL(url).hostname
  checkCooling(host)
  const release = await gate.acquire(host)
  try {
    // 자리를 기다리는 동안 취소됐거나 다른 요청이 서버를 쉬게 했을 수 있다 (request()와 같다)
    opts.signal?.throwIfAborted()
    checkCooling(host)
    const res = await (opts.transport ?? fetchImpl)(url, { signal: opts.signal, headers, redirect: 'follow' })
    rejectIfThrottled(host, res)
    if (!res.ok) {
      res.body?.cancel().catch(() => {})
      throw new HttpError(res.status, `HTTP ${res.status}`, responseHost(res, host))
    }
    if (!res.body) {
      release()
      return res
    }
    return new Response(guardBody(res.body, opts.signal, release), { status: res.status, statusText: res.statusText, headers: res.headers })
  } catch (e) {
    release()
    throw e
  }
}
