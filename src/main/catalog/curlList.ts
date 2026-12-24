// Windows 기본 curl.exe를 이용한 공개 덤프 목록의 GET. 파일 다운로드에는 쓰지 않는다.
// HTTP 상태를 Response로 돌려주므로 net.ts의 동시 요청 제한 및 429/503 휴식 규칙을 그대로 적용한다.
import { execFile } from 'node:child_process'
import type { FetchImpl } from '../net'
import { allowedDumpUrl, DUMPS_PAGE } from './dumpSource'

const RESULT_MARKER = '\n--CoverViewer-Curl-Result--\n'
const FORMAT = RESULT_MARKER + '%{http_code}\n%{url_effective}\n%{content_type}\n%header{retry-after}\n'
type RunCurl = (exe: string, args: string[], signal?: AbortSignal) => Promise<string>

const runCurl: RunCurl = (exe, args, signal) =>
  new Promise((resolve, reject) => {
    execFile(exe, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024, signal }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })

export function parseCurlListResponse(stdout: string): Response {
  const end = stdout.lastIndexOf(RESULT_MARKER)
  if (end < 0) throw new Error('Windows curl 응답에서 HTTP 상태를 확인하지 못했습니다')
  const [code, finalUrl, type, retryAfter] = stdout.slice(end + RESULT_MARKER.length).split('\n')
  const status = Number(code)
  if (!/^\d{3}$/.test(code) || status < 200 || status > 599 || !finalUrl) throw new Error('Windows curl HTTP 응답이 올바르지 않습니다')
  if (status >= 200 && status < 300 && !allowedDumpUrl(finalUrl)) throw new Error('허용하지 않은 덤프 목록 주소입니다')
  const headers = new Headers()
  if (type) headers.set('content-type', type.trim())
  if (retryAfter) headers.set('retry-after', retryAfter.trim())
  const noBody = status === 204 || status === 205 || status === 304
  const res = new Response(noBody ? null : stdout.slice(0, end), { status, headers })
  Object.defineProperty(res, 'url', { value: finalUrl.trim() })
  return res
}

/** Windows에 포함된 curl을 직접 실행한다. 셸·사용자 에이전트 위장·인증 쿠키·TLS 검사 해제는 사용하지 않는다. */
export function createCurlListFetch(exe: string, run: RunCurl = runCurl): FetchImpl {
  return async (url, init) => {
    if (url !== DUMPS_PAGE || (init?.method && init.method !== 'GET')) throw new Error('공개 덤프 목록 요청만 지원합니다')
    init?.signal?.throwIfAborted()
    let stdout: string
    try {
      stdout = await run(
        exe,
        [
          '--disable',
          '--silent',
          '--show-error',
          '--location',
          '--max-redirs',
          '5',
          '--proto',
          '=https',
          '--proto-redir',
          '=https',
          '--connect-timeout',
          '15',
          '--max-time',
          '28',
          '--write-out',
          FORMAT,
          '--',
          url,
        ],
        init?.signal ?? undefined,
      )
    } catch {
      // 명령줄·stderr에는 환경의 프록시 정보가 포함될 수도 있어 그대로 표시하지 않는다.
      init?.signal?.throwIfAborted()
      throw new Error('Windows curl로 덤프 목록에 연결하지 못했습니다')
    }
    return parseCurlListResponse(stdout)
  }
}

/**
 * 요청 전에 전송 방식을 한 번 선택한다. Windows curl이 없는 환경이나
 * Electron에 프록시가 설정되어 있는 경우 원래 전송 방식을 사용한다.
 * HTTP 오류·차단을 받았을 때 다른 방식으로 재요청하지 않는다.
 */
export function createCatalogListTransport(
  electronFetch: FetchImpl,
  resolveProxy: (url: string) => Promise<string>,
  curlFetch: FetchImpl | null,
  onSelected: (mode: 'windows-curl' | 'electron') => void = () => {},
): FetchImpl {
  return async (url, init) => {
    const proxy = curlFetch ? await resolveProxy(url).catch(() => 'UNKNOWN') : 'UNKNOWN'
    const useCurl = curlFetch !== null && proxy.trim() === 'DIRECT'
    onSelected(useCurl ? 'windows-curl' : 'electron')
    init?.signal?.throwIfAborted()
    return (useCurl ? curlFetch : electronFetch)(url, init)
  }
}
