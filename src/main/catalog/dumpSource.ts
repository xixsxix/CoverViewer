// r18.dev 공개 덤프 (매주 화요일 갱신, CC0). https://r18.dev/dumps
// 목록 페이지를 한 번 읽어 최신 파일을 고르고, 파일은 Wasabi S3에서 한 번에 받는다.
import fs from 'node:fs'
import type { DumpInfo } from '@shared/types'
import { fetchStream, fetchText, HttpError, type FetchImpl } from '../net'

export const DUMPS_PAGE = 'https://r18.dev/dumps'
const LATEST = 'https://r18.dev/dumps/latest'

let listTransport: FetchImpl | undefined

/** 앱 시작 때 공개 목록의 전송 방식만 정한다. 파일 다운로드·이미지는 기존 규칙을 유지한다. */
export function setDumpListTransport(transport: FetchImpl | undefined): void {
  listTransport = transport
}

export function parseDumpsPage(html: string): DumpInfo | null {
  // 링크의 따옴표, 속성 순서, 줄바꿈·중첩 태그가 바뀌어도 파일 이름으로 판단한다.
  const anchors = /<a\b([^>]*)>[\s\S]*?<\/a\s*>\s*(?:\(([^<)]+)\))?/gi
  let best: DumpInfo | null = null
  for (const m of html.matchAll(anchors)) {
    const href = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1])
    if (!href) continue
    let url: URL
    try {
      const raw = (href[1] ?? href[2]).replace(/&(?:amp|#38|#x26);/gi, '&')
      url = new URL(raw, DUMPS_PAGE)
    } catch {
      continue
    }
    if (!allowedDumpUrl(url.href)) continue
    const date = /\/r18dotdev_dump_(\d{4}-\d{2}-\d{2})\.sql\.gz$/.exec(url.pathname)?.[1]
    if (date && (!best || (best.date ?? '') < date)) best = { url: url.href, date, sizeText: m[2]?.trim() ?? null }
  }
  return best
}

export function dumpDateFromName(name: string): string | null {
  return /(\d{4}-\d{2}-\d{2})/.exec(name)?.[1] ?? null
}

/** 덤프는 r18.dev나 그 저장소(Wasabi)에서만 받는다. */
export function allowedDumpUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && !u.username && !u.password && (u.hostname === 'r18.dev' || u.hostname.endsWith('.wasabisys.com'))
  } catch {
    return false
  }
}

/** HTTP 오류의 단계와 응답 호스트를 표시한다. 전체 URL(서명·쿼리)은 표시하지 않는다. */
function dumpHttpError(e: unknown, stage: string, url: string): unknown {
  if (!(e instanceof HttpError)) return e
  const host = e.responseHost ?? new URL(url).hostname
  const detail = e.status === 403 ? '서버가 요청을 거부했습니다. 잠시 후 다시 시도하거나 이미 받은 덤프 파일을 선택하세요.' : e.message
  return new HttpError(e.status, `${stage} (${host}, HTTP ${e.status}): ${detail}`, host)
}

/** 목록 페이지 한 번 요청. 해석하지 못하면 "latest" 주소 (날짜 모름). */
export async function checkLatest(): Promise<DumpInfo> {
  try {
    const html = await fetchText(DUMPS_PAGE, { timeoutMs: 30_000, transport: listTransport })
    return parseDumpsPage(html) ?? { url: LATEST, date: null, sizeText: null }
  } catch (e) {
    throw dumpHttpError(e, '덤프 목록 확인 실패', DUMPS_PAGE)
  }
}

/**
 * 받기. 끊기면 .part 파일에서 이어받는다.
 * onProgress(받은 바이트, 전체 바이트 또는 0)
 */
export async function downloadDump(url: string, dest: string, onProgress: (bytes: number, total: number) => void, signal: AbortSignal): Promise<void> {
  if (!allowedDumpUrl(url)) throw new Error('허용하지 않은 주소입니다')
  const part = `${dest}.part`
  let from = 0
  try {
    from = fs.statSync(part).size
  } catch {
    from = 0
  }
  // 1분 동안 아무것도 오지 않으면 멈춘 것으로 보고 끊는다 (다시 누르면 이어받기).
  const ctrl = new AbortController()
  let stalled = false
  const onAbort = () => ctrl.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  let stallTimer = setTimeout(() => ((stalled = true), ctrl.abort()), 60_000)
  const kick = () => {
    clearTimeout(stallTimer)
    stallTimer = setTimeout(() => ((stalled = true), ctrl.abort()), 60_000)
  }
  let out: fs.WriteStream | null = null
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let bytes = from
  let total = 0
  try {
    const res = await fetchStream(url, { from, signal: ctrl.signal })
    // 읽기 전에 잡아 둬야 아래에서 어디가 실패해도 finally가 닫아 서버 자리(gate)를 돌려준다
    if (!res.body) throw new Error('받을 내용이 없습니다')
    reader = res.body.getReader()
    // 서버가 이어받기를 받지 않으면 처음부터
    if (from && res.status !== 206) from = bytes = 0
    const length = Number(res.headers.get('content-length') ?? 0)
    total = length ? from + length : 0
    out = fs.createWriteStream(part, { flags: from ? 'a' : 'w' })
    let last = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      kick()
      const stream = out
      if (!stream.write(value)) await new Promise<void>((r) => stream.once('drain', () => r()))
      bytes += value.byteLength
      const now = Date.now()
      if (now - last > 200) {
        last = now
        onProgress(bytes, total)
      }
    }
  } catch (e) {
    if (signal.aborted) throw new Error('취소했습니다')
    if (stalled) throw new Error('서버 응답이 멈췄습니다. 다시 누르면 받은 데까지 이어받습니다')
    throw dumpHttpError(e, '덤프 파일 다운로드 실패', url)
  } finally {
    clearTimeout(stallTimer)
    signal.removeEventListener('abort', onAbort)
    // 다 읽었으면 아무 일도 없고, 도중에 실패했으면 응답을 닫는다
    const body = reader as ReadableStreamDefaultReader<Uint8Array> | null
    body?.cancel().catch(() => {})
    const stream = out as fs.WriteStream | null
    if (stream) await new Promise<void>((r) => stream.end(() => r()))
  }
  if (total && bytes < total) throw new Error('받는 도중 끊겼습니다. 다시 누르면 이어받습니다')
  // gzip 파일인지 확인 (Cloudflare 확인 화면 같은 HTML이 오면 거른다)
  const fd = fs.openSync(part, 'r')
  const head = Buffer.alloc(2)
  fs.readSync(fd, head, 0, 2, 0)
  fs.closeSync(fd)
  if (head[0] !== 0x1f || head[1] !== 0x8b) {
    fs.rmSync(part, { force: true })
    throw new Error('받은 파일이 덤프(gzip)가 아닙니다. 사이트가 요청을 막았을 수 있어 잠시 뒤 다시 시도하세요')
  }
  fs.renameSync(part, dest)
  onProgress(bytes, total || bytes)
}
