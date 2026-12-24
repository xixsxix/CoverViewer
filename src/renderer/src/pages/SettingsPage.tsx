import { OrganizeSettings } from '../components/OrganizeSettings'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useConfirm } from '../confirm'
import { useTabScope, useTabValue } from '../tabState'
import { restoredSettingsQuery } from '../tabStateView'
import { matchingSettings, SETTINGS_SECTIONS, type SettingsSectionId } from '../settingsView'
import type { CacheStats, Settings } from '@shared/types'
import type { AutoSubtitleInfo } from '@shared/videoTypes'
import { BackupManager } from '../components/BackupManager'
import { CodeUrlSection } from '../components/CodeUrlSettings'
import { JobProgress, jobBusy, useCatalogActions } from '../components/CatalogPanel'
import { Icon } from '../components/Icon'
import { HideSection, SearchDefaultsSection } from '../components/SearchSettings'
import { TermsEditor } from '../components/TermsEditor'
import { TorrentSettings } from '../components/TorrentSettings'
import { useRootActions } from '../components/VideoFolders'
import { useRouter } from '../router'
import { useMinuteNow } from '../clock'
import { followedLine } from '../followView'
import { useApp, useTranslate } from '../store'
import { errMsg, formatBytes, relativeTime } from '../util'
import { useVideos } from '../videos'

/** 누른 키 조합을 Electron 단축키 형식으로 적는다. 예: Ctrl+Alt+H */
function ShortcutInput({ value, onChange }: { value: string; onChange(v: string): void }) {
  const [recording, setRecording] = useState(false)
  return (
    <input
      className={`shortcut${recording ? ' recording' : ''}`}
      readOnly
      value={recording ? '키 조합을 누르세요…' : value || '사용 안 함'}
      onFocus={() => setRecording(true)}
      onBlur={() => setRecording(false)}
      onKeyDown={(e) => {
        e.preventDefault()
        if (e.key === 'Escape') {
          ;(e.target as HTMLInputElement).blur()
          return
        }
        if (e.key === 'Backspace' || e.key === 'Delete') {
          onChange('')
          ;(e.target as HTMLInputElement).blur()
          return
        }
        if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return
        const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean)
        if (!mods.length && !/^F\d{1,2}$/.test(e.key)) return // 조합 없이 한 글자는 받지 않는다
        const key = acceleratorKey(e.code)
        if (!key) return
        onChange([...mods, key].join('+'))
        ;(e.target as HTMLInputElement).blur()
      }}
    />
  )
}

const CODE_KEYS: Record<string, string> = {
  Space: 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Enter: 'Enter',
  Tab: 'Tab',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
}

/** 누른 키를 Electron 단축키 이름으로. 키보드 배치·Shift와 상관없이 같은 이름이 나오도록 e.code를 쓴다. */
function acceleratorKey(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit\d$/.test(code)) return code.slice(5)
  if (/^F\d{1,2}$/.test(code)) return code
  if (/^Numpad\d$/.test(code)) return `num${code.slice(6)}`
  return CODE_KEYS[code] ?? null
}

function PinSection() {
  const { settings: s, toast } = useApp()
  const [mode, setMode] = useState<null | 'set' | 'change' | 'clear'>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState<string | null>(null)
  const reset = () => {
    setMode(null)
    setCurrent('')
    setNext('')
    setAgain('')
    setError(null)
  }
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 8)
  const submit = async () => {
    setError(null)
    try {
      if (mode === 'clear') {
        await window.api.pin.clear(current)
        toast('PIN 잠금을 껐습니다')
      } else {
        if (!/^\d{4,8}$/.test(next)) throw new Error('PIN은 숫자 4~8자리로 정하세요')
        if (next !== again) throw new Error('두 번 입력한 PIN이 다릅니다')
        await window.api.pin.set(next, mode === 'change' ? current : undefined)
        toast(mode === 'change' ? 'PIN을 바꿨습니다' : 'PIN 잠금을 켰습니다')
      }
      reset()
    } catch (e) {
      setError(errMsg(e))
    }
  }
  return (
    <div className="row">
      <label>PIN 잠금</label>
      <div className="row-value column">
        {!mode && (
          <div className="row-value">
            <span className={s.pinEnabled ? 'ok-text' : 'muted'}>{s.pinEnabled ? '켜짐' : '꺼짐'}</span>
            {s.pinEnabled ? (
              <>
                <button className="btn small" onClick={() => setMode('change')}>
                  PIN 바꾸기
                </button>
                <button className="btn small" onClick={() => setMode('clear')}>
                  끄기
                </button>
              </>
            ) : (
              <button className="btn small" onClick={() => setMode('set')}>
                PIN 정하기
              </button>
            )}
          </div>
        )}
        {mode && (
          <form
            className="pin-form"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            {(mode === 'change' || mode === 'clear') && (
              <input type="password" inputMode="numeric" placeholder="지금 PIN" value={current} onChange={(e) => setCurrent(digits(e.target.value))} autoFocus />
            )}
            {mode !== 'clear' && (
              <>
                <input
                  type="password"
                  inputMode="numeric"
                  placeholder="새 PIN (숫자 4~8자리)"
                  value={next}
                  onChange={(e) => setNext(digits(e.target.value))}
                  autoFocus={mode === 'set'}
                />
                <input type="password" inputMode="numeric" placeholder="한 번 더" value={again} onChange={(e) => setAgain(digits(e.target.value))} />
              </>
            )}
            <button className="btn small primary" type="submit">
              {mode === 'clear' ? '끄기' : '저장'}
            </button>
            <button className="btn small" type="button" onClick={reset}>
              취소
            </button>
          </form>
        )}
        {error && <span className="err small">{error}</span>}
        <span className="muted small">켤 때·숨겼다 다시 열 때 PIN을 묻습니다. 잊으면 데이터 폴더의 security.json을 지우면 풀립니다.</span>
      </div>
    </div>
  )
}

function DataSection() {
  const now = useMinuteNow()
  const { catalog } = useApp()
  const actions = useCatalogActions()
  if (!catalog) return null
  const busy = jobBusy(catalog.job)
  return (
    <section className="card-box">
      <h3>작품 데이터</h3>
      <div className="row">
        <label>지금 데이터</label>
        <div className="row-value">
          {catalog.ready ? (
            <span>
              {catalog.dumpDate} 덤프 · 작품 {catalog.works.toLocaleString()}편 · 배우 {catalog.actresses.toLocaleString()}명 · {formatBytes(catalog.dbBytes)}
            </span>
          ) : (
            <span className="muted">없음 (품번 검색만 됩니다)</span>
          )}
        </div>
      </div>
      <div className="row">
        <label>최신 공개본</label>
        <div className="row-value">
          {catalog.latest?.date ? (
            <span>
              {catalog.latest.date}
              {catalog.latest.sizeText ? ` · ${catalog.latest.sizeText}` : ''}
              {catalog.updateAvailable ? <b className="ok-text"> · 새 데이터 있음</b> : catalog.ready ? <span className="muted"> · 최신</span> : null}
            </span>
          ) : (
            <span className="muted">확인 안 함</span>
          )}
          {catalog.lastCheck && <span className="muted small">({relativeTime(catalog.lastCheck, now)} 확인)</span>}
        </div>
      </div>
      <div className="row">
        <label />
        <div className="row-value">
          <button className="btn small primary" disabled={busy} onClick={() => actions.update()}>
            <Icon name="download" size={15} /> {catalog.ready ? '업데이트' : '데이터 받기'}
          </button>
          <button className="btn small" disabled={busy} onClick={() => actions.check()}>
            <Icon name="refresh" size={15} /> 새 데이터 확인
          </button>
          <button className="btn small" disabled={busy} onClick={() => actions.importFile()}>
            <Icon name="folder" size={15} /> 파일에서 가져오기
          </button>
          {catalog.ready && (
            <button className="btn small" disabled={busy} onClick={() => actions.update(true)} title="같은 날짜라도 다시 받아 넣습니다">
              다시 받기
            </button>
          )}
          <button className="btn small ghost" onClick={() => window.api.app.openFolder('catalog')}>
            <Icon name="folder" size={15} /> 폴더 열기
          </button>
        </div>
      </div>
      {catalog.job && <JobProgress job={catalog.job} />}
      <p className="muted small">
        r18.dev가 매주 화요일 공개하는 덤프(CC0)를 파일 하나로 받아 PC 안에 데이터베이스를 만듭니다. 검색할 때는 인터넷에 요청하지 않습니다. 새 데이터 확인은 덤프 목록 페이지를 한
        번 읽습니다.
      </p>
    </section>
  )
}

/** 내 영상 폴더 추가·빼기 (규칙·다시 훑기·썸네일은 내 영상 › 폴더 관리), PotPlayer 재생 기록 읽기 */
function VideoRootsSection() {
  const { settings: s, updateSettings: set } = useApp()
  const { listing } = useVideos()
  const { add, remove } = useRootActions()
  const { push } = useRouter()
  const roots = listing?.roots ?? []
  return (
    <section className="card-box">
      <h3>내 영상 폴더</h3>
      <OrganizeSettings />
      {roots.length === 0 && <p className="muted small">아직 등록한 폴더가 없습니다. 영상이 있는 폴더나 외장하드 전체를 추가하세요.</p>}
      {roots.map((r) => (
        <div key={r.id} className="row">
          <label title={r.label}>{r.label}</label>
          <div className="row-value">
            <span className="muted small" title={r.current ?? r.path}>
              {r.current ?? r.path}
            </span>
            <span className={`state-tag${r.online ? ' on' : ''}`}>{r.online ? '연결됨' : '연결 안 됨'}</span>
            <span className="muted small">
              영상 {r.files.toLocaleString()}개 · {formatBytes(r.bytes)}
            </span>
            <button className="btn small danger" title="목록에서만 뺍니다 (영상 파일은 그대로)" onClick={() => void remove(r)}>
              빼기
            </button>
          </div>
        </div>
      ))}
      <div className="row">
        <label />
        <div className="row-value">
          <button className="btn small primary" onClick={() => void add()}>
            <Icon name="plus" size={15} /> 영상 폴더 추가
          </button>
          <button className="btn small ghost" onClick={() => push({ name: 'videos', tab: 'folders' })}>
            폴더 규칙·다시 훑기 → 내 영상 › 폴더 관리
          </button>
        </div>
      </div>
      <div className="row">
        <label>PotPlayer 실행 파일</label>
        <div className="row-value column grow">
          <input
            key={s.potplayerPath}
            className="grow-input"
            defaultValue={s.potplayerPath}
            placeholder="비우면 표준 설치 위치에서 자동으로 찾기"
            onBlur={(e) => e.target.value.trim() !== s.potplayerPath && set({ potplayerPath: e.target.value.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <span className="muted small">내 영상·최근 영상·재생목록은 항상 PotPlayer로 엽니다. Windows 기본 앱은 바꾸지 않습니다.</span>
        </div>
      </div>
      <div className="row">
        <label>PotPlayer 재생 기록</label>
        <label className="check">
          <input type="checkbox" checked={s.potplayerRead} onChange={(e) => set({ potplayerRead: e.target.checked })} />
          PotPlayer에서 바로 연 영상도 재생 기록에 넣기
        </label>
      </div>
      <p className="muted small">
        폴더(또는 외장하드 전체)를 추가하면 파일 이름의 품번으로 작품과 잇습니다. 빼기는 목록에서만 빼고 영상 파일은 건드리지 않습니다. 외장하드는 드라이브 일련번호로 기억해서
        문자가 바뀌어도 찾습니다.
      </p>
      <p className="muted small">
        PotPlayer 재생 기록은 PotPlayer의 재생 위치 기억 목록(레지스트리)을 읽기만 해서 알아냅니다. 끄면 그 목록을 읽지 않고, 이미 가져온 재생 기록은 그대로 남습니다.
      </p>
      <div className="row">
        <label>재생 뒤 평점</label>
        <label className="check">
          <input type="checkbox" checked={s.ratingAfterPlay} onChange={(e) => set({ ratingAfterPlay: e.target.checked })} />
          재생하고 창으로 돌아오면 평점 묻기
        </label>
      </div>
      <p className="muted small">앱에서 파일 하나를 재생한 뒤 돌아오면 그 파일의 평점을 묻습니다. 잠긴 파일은 재생을 멈춘 뒤 같은 알림에서 다시 할 수 있습니다.</p>
      <div className="row">
        <label>qBittorrent 파일 확인</label>
        <label className="check">
          <input type="checkbox" checked={s.qbitConfirm} onChange={(e) => set({ qbitConfirm: e.target.checked })} />
          qBittorrent 파일 한 번 더 묻기
        </label>
      </div>
      <p className="muted small">
        기본은 켬입니다. 끄면 휴지통·옮기기·평점·품번 이름 바꾸기의 qBittorrent 저장 폴더 추가 확인만 건너뜁니다. 중복 정리를 포함한 원래 작업 확인(파일 수·계획·공유 경고)과 열린
        파일·받는 중 폴더 등의 안전 검사는 그대로 유지합니다.
      </p>
    </section>
  )
}

/** 자막 만들기에 쓰는 AutoSubtitle 폴더 (비우면 CoverViewer 폴더 옆의 AutoSubtitle_v3) */
function AutoSubtitleSection() {
  const { settings: s, updateSettings: set } = useApp()
  const [info, setInfo] = useState<AutoSubtitleInfo | null>(null)
  useEffect(() => {
    window.api.videos.autoSubtitle().then(setInfo, () => setInfo(null))
  }, [s.autoSubtitleDir])
  return (
    <section className="card-box">
      <h3>자막 만들기 (AutoSubtitle)</h3>
      <div className="row">
        <label>AutoSubtitle 폴더</label>
        <div className="row-value column grow">
          <input
            key={s.autoSubtitleDir}
            className="grow-input"
            defaultValue={s.autoSubtitleDir}
            placeholder="비우면 CoverViewer 폴더 옆의 AutoSubtitle_v3"
            onBlur={(e) => e.target.value.trim() !== s.autoSubtitleDir && set({ autoSubtitleDir: e.target.value.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          {info && (
            <span className={`small ${info.found ? 'ok-text' : 'err'}`} title={info.dir}>
              {info.found ? `찾음: ${info.dir}` : `main.py가 없습니다: ${info.dir}`}
            </span>
          )}
        </div>
      </div>
      <p className="muted small">
        내 영상의 "자막 없음"에서 자막 만들기를 누르면 고른 영상을 AutoSubtitle 창의 대기열로 보냅니다 (python main.py --enqueue, 창이 없으면 켭니다). 자막은 AutoSubtitle의 지금
        설정으로 만들고 영상 옆에 .srt로 저장됩니다. AutoSubtitle이 쉬고 있으면 바로 시작하고, 작업 중이면 이어서 합니다. 자막을 만드는 동안(AutoSubtitle의 logs\gpu_busy.json)은
        번역 서버를 켜지 않고 쉽니다.
      </p>
    </section>
  )
}

const SERVER_LABEL: Record<string, string> = { off: '꺼짐 (번역할 카드가 보이면 켭니다)', starting: '켜는 중…', ready: '켜짐', error: '오류' }

function TranslateSection() {
  const confirm = useConfirm()
  const { settings: s, updateSettings: set, toast } = useApp()
  const t = useTranslate()
  const [bytes, setBytes] = useState<number | null>(null)
  useEffect(() => {
    window.api.titles.bytes().then(setBytes, () => {})
  }, [t?.count])
  if (!t) return null
  return (
    <section className="card-box">
      <h3>제목 번역 (로컬 모델)</h3>
      <p className="muted small">
        제목 표시를 "한국어"로 두면, 화면에 보이는 카드와 뷰어에 연 작품의 제목만 이 PC의 번역 모델({t.model ?? '없음'})로 번역합니다. 미리 번역해 두는 것은 "내 영상"에 파일이 있는
        작품과 팔로우한 배우의 작품뿐이고, 화면 요청이 없을 때만 합니다. 인터넷으로 보내지 않고, 한 번 번역한 제목은 데이터 폴더({'translate\\titles.db'})에 남아 다시 볼 때 바로
        나옵니다.
      </p>
      <div className="row">
        <label>사용</label>
        <label className="check">
          <input type="checkbox" checked={s.translateEnabled} onChange={(e) => set({ translateEnabled: e.target.checked })} />
          제목 번역 (끄면 번역 서버를 띄우지 않고, 번역해 둔 제목만 보여 줍니다)
        </label>
      </div>
      {s.translateEnabled && (
        <>
          <div className="row">
            <label>내 영상</label>
            <div className="row-value column">
              <label className="check">
                <input type="checkbox" checked={s.translateOwned} onChange={(e) => set({ translateOwned: e.target.checked })} />
                파일이 있는 작품의 제목은 미리 번역 (화면 요청이 없을 때 이어서)
              </label>
              {s.translateOwned && t.owned.total > 0 && (
                <span className={t.owned.left ? 'muted small' : 'ok-text small'}>
                  {(t.owned.total - t.owned.left).toLocaleString()} / {t.owned.total.toLocaleString()}편 번역됨
                  {t.owned.left ? ` · ${t.owned.left.toLocaleString()}편 남음` : ' · 모두 번역했습니다. 새로 생긴 영상도 알아서 번역합니다'}
                  {t.owned.paused && t.owned.left > 0 && ' · 번역 서버를 꺼서 쉬는 중 (서버를 다시 켜면 이어서)'}
                </span>
              )}
            </div>
          </div>
          <div className="row">
            <label>팔로우한 배우</label>
            <div className="row-value column">
              <label className="check">
                <input type="checkbox" checked={s.translateFollowed} onChange={(e) => set({ translateFollowed: e.target.checked })} />
                작품 제목을 모두 미리 번역 (가장 나중에: 화면 요청·내 영상 다음)
              </label>
              {s.translateFollowed && t.followed.total > 0 && <span className={t.followed.left ? 'muted small' : 'ok-text small'}>{followedLine(t)}</span>}
            </div>
          </div>
          <div className="row">
            <label>번역 서버</label>
            <div className="row-value">
              <span className={t.server === 'error' ? 'err' : t.server === 'ready' ? 'ok-text' : 'muted'}>{SERVER_LABEL[t.server]}</span>
              {t.pending > 0 && <span className="muted small">화면 제목 {t.pending}개 번역 중</span>}
              {(t.server === 'starting' || t.server === 'ready') && (
                <button className="btn small" onClick={() => window.api.titles.stopNow()} title="그래픽 메모리를 비웁니다. 화면에 번역할 제목이 보이면 다시 켭니다">
                  지금 끄기
                </button>
              )}
              {(t.server === 'off' || t.server === 'error') && !!t.model && (
                <button
                  className="btn small"
                  onClick={() => window.api.titles.startNow().catch(() => {})}
                  title="서버를 미리 띄웁니다 (그래픽 메모리 약 10GB). 쉬던 미리 번역(내 영상·팔로우)도 이어서 하고, 할 일이 없으면 쉬는 시간 뒤 꺼집니다"
                >
                  지금 켜기
                </button>
              )}
            </div>
          </div>
          {t.message && (
            <div className="row">
              <label />
              <div className="row-value">
                <span className={t.held ? 'muted small' : 'err small'}>{t.message}</span>
                {!t.held && (
                  <button className="btn small" onClick={() => window.api.titles.retry()}>
                    <Icon name="refresh" size={14} /> 다시 시도
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="row">
            <label>동시 번역 수</label>
            <select value={s.translateSlots} onChange={(e) => set({ translateSlots: Number(e.target.value) })}>
              {[4, 8, 16, 32].map((n) => (
                <option key={n} value={n}>
                  {n}개
                </option>
              ))}
            </select>
            <span className="muted small">한 화면의 카드를 한꺼번에 번역할 만큼이면 됩니다. 많을수록 그래픽 메모리를 조금 더 씁니다 (16개: 약 9GB)</span>
          </div>
          <div className="row">
            <label>쉬면 서버 끄기</label>
            <select value={s.translateIdleMin} onChange={(e) => set({ translateIdleMin: Number(e.target.value) })}>
              {[1, 3, 5, 10, 30].map((n) => (
                <option key={n} value={n}>
                  {n}분 뒤
                </option>
              ))}
            </select>
            <span className="muted small">번역할 카드가 없으면 이만큼 기다렸다가 서버를 꺼 그래픽 메모리를 비웁니다. 다시 켜는 데 몇 초 걸립니다</span>
          </div>
        </>
      )}
      <TermsEditor />
      <div className="row">
        <label>번역해 둔 제목</label>
        <div className="row-value column">
          <div className="row-value">
            <span>
              {t.count.toLocaleString()}개{bytes !== null ? ` · ${formatBytes(bytes)}` : ''}
            </span>
            <button
              className="btn small"
              disabled={!t.count}
              onClick={async () => {
                if (!(await confirm('번역해 둔 제목을 지울까요? 직접 고친 제목은 남기고, 나머지는 다시 볼 때 새로 번역합니다.'))) return
                await window.api.titles.clear()
                toast('번역해 둔 제목을 지웠습니다')
              }}
            >
              <Icon name="trash" size={15} /> 모두 지우기
            </button>
          </div>
          <span className="muted small">결과에 한글이 없는 번역은 버리고 일본어 원제를 보여 줍니다. 히라가나 이름뿐인 짧은 제목은 소리대로 옮깁니다.</span>
        </div>
      </div>
    </section>
  )
}

/** 화면: 표지 표시·카드 크기·한 쪽 수·제목·이름·장르 */
function DisplaySection() {
  const { settings: s, updateSettings: set } = useApp()
  return (
    <section className="card-box">
      <h3>화면</h3>
      <div className="row">
        <label>표지 표시</label>
        <select value={s.coverMode} onChange={(e) => set({ coverMode: e.target.value as Settings['coverMode'] })}>
          <option value="front">앞표지만 (세로)</option>
          <option value="full">전체 표지 (가로, 뒤표지 포함)</option>
        </select>
      </div>
      <div className="row">
        <label>카드 크기</label>
        <select value={s.cardSize} onChange={(e) => set({ cardSize: e.target.value as Settings['cardSize'] })}>
          <option value="small">작게</option>
          <option value="medium">보통</option>
          <option value="large">크게</option>
        </select>
      </div>
      <div className="row">
        <label>한 쪽에 보일 수</label>
        <select value={s.perPage} onChange={(e) => set({ perPage: Number(e.target.value) })}>
          {[24, 36, 48, 60, 96, 120].map((n) => (
            <option key={n} value={n}>
              {n}개
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <label>제목</label>
        <select value={s.titleLang} onChange={(e) => set({ titleLang: e.target.value as Settings['titleLang'] })}>
          <option value="ko">한국어 (로컬 모델 번역, 없으면 일본어)</option>
          <option value="ja">일본어 원제</option>
          <option value="en">영어 (없으면 일본어)</option>
        </select>
      </div>
      <div className="row">
        <label>배우·감독 이름</label>
        <label className="check">
          <input type="checkbox" checked={s.nameKorean} onChange={(e) => set({ nameKorean: e.target.checked })} />
          한글로 보기 (한자는 작게) · 이름 옆 연필 버튼으로 고칠 수 있습니다
        </label>
      </div>
      <div className="row">
        <label>장르 이름</label>
        <label className="check">
          <input type="checkbox" checked={s.genreKorean} onChange={(e) => set({ genreKorean: e.target.checked })} />
          한국어로 보기 (자주 쓰는 장르)
        </label>
      </div>
    </section>
  )
}

/** 데이터에 없는 품번의 표지 찾기 (ShowCover 규칙의 이미지 주소 후보 확인) */
function CoverProbeSection() {
  const { settings: s, updateSettings: set, toast } = useApp()
  return (
    <section className="card-box">
      <h3>데이터에 없는 품번의 표지 찾기</h3>
      <p className="muted small">새 작품이나 데이터에 없는 계열은 ShowCover와 같은 규칙으로 DMM·MGS 이미지 주소 후보를 만들어 확인합니다.</p>
      <div className="row">
        <label>동시 탐색 품번</label>
        <select value={s.probeConcurrency} onChange={(e) => set({ probeConcurrency: Number(e.target.value) })}>
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <option key={n} value={n}>
              {n}개
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <label>품번당 병렬 후보</label>
        <select value={s.probeCandidates} onChange={(e) => set({ probeCandidates: Number(e.target.value) })}>
          {[1, 2, 3].map((n) => (
            <option key={n} value={n}>
              {n}개
            </option>
          ))}
        </select>
        <span className="muted small">동시 이미지 요청은 최대 {Math.min(12, s.probeConcurrency * s.probeCandidates)}개</span>
      </div>
      <div className="row">
        <label>이미지 한 장 대기</label>
        <select value={s.probeTimeout} onChange={(e) => set({ probeTimeout: Number(e.target.value) })}>
          {[1000, 1500, 2500, 4000, 6000, 10000].map((n) => (
            <option key={n} value={n}>
              {(n / 1000).toFixed(1)}초
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <label>품번별 탐색 제한</label>
        <select value={s.probeBudget} onChange={(e) => set({ probeBudget: Number(e.target.value) })}>
          {[5000, 10000, 20000, 30000, 45000, 60000].map((n) => (
            <option key={n} value={n}>
              {n / 1000}초
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <label>실패 기록</label>
        <div className="row-value">
          <button
            className="btn small"
            onClick={async () => {
              await window.api.app.clearFailures()
              toast('표지 찾기 실패 기록을 비웠습니다')
            }}
          >
            비우기
          </button>
          <span className="muted small">자동으로 찾다 실패한 품번은 6시간 동안 다시 찾지 않습니다. 카드·뷰어의 "다시 찾기"는 바로, 더 넓게 찾습니다.</span>
        </div>
      </div>
    </section>
  )
}

/** 표지 캐시: 저장된 표지 수·크기(설정 화면이 처음 열릴 때 받은 것)와 비우기·최대 크기 */
function CacheSection({ stats, refreshStats }: { stats: CacheStats | null; refreshStats(): Promise<void> }) {
  const confirm = useConfirm()
  const { settings: s, updateSettings: set, toast } = useApp()
  return (
    <section className="card-box">
      <h3>표지 캐시</h3>
      <div className="row">
        <label>저장된 표지</label>
        <div className="row-value">
          <span>{stats ? `${stats.images.toLocaleString()}장 · ${formatBytes(stats.imageBytes)}` : '…'}</span>
          <button
            className="btn small"
            onClick={async () => {
              if (!(await confirm('저장해 둔 표지를 모두 지울까요? 다음에 볼 때 다시 받습니다.'))) return
              const n = await window.api.app.clearCache()
              toast(`${formatBytes(n)}를 비웠습니다`)
              void refreshStats()
            }}
          >
            <Icon name="trash" size={15} /> 비우기
          </button>
        </div>
      </div>
      <div className="row">
        <label>최대 크기</label>
        <select value={s.cacheLimitGB} onChange={(e) => set({ cacheLimitGB: Number(e.target.value) })}>
          {[1, 2, 5, 10, 20, 50].map((n) => (
            <option key={n} value={n}>
              {n}GB
            </option>
          ))}
        </select>
        <span className="muted small">넘으면 오래 안 본 표지부터 지웁니다. 한 번 받은 표지는 다시 요청하지 않아 서버 부담이 줄어듭니다.</span>
      </div>
    </section>
  )
}

/** 사생활·보안: PIN·빠른 숨기기(등록 결과는 설정 화면이 확인한다)·잠금·표지 흐림·클립보드 */
function SecuritySection({ shortcutOk }: { shortcutOk: boolean }) {
  const { settings: s, updateSettings: set } = useApp()
  return (
    <section className="card-box">
      <h3>사생활·보안</h3>
      <PinSection />
      <div className="row">
        <label>빠른 숨기기</label>
        <div className="row-value column">
          <div className="row-value">
            <ShortcutInput value={s.hideShortcut} onChange={(v) => set({ hideShortcut: v })} />
            {s.hideShortcut && !shortcutOk && <span className="err small">다른 프로그램이 쓰고 있어 등록하지 못했습니다</span>}
          </div>
          <span className="muted small">어디서든 이 키를 누르면 창을 숨기고, 다시 누르면 보여줍니다. 칸을 누르고 키 조합을 누르세요 (지우려면 Backspace).</span>
        </div>
      </div>
      <div className="row">
        <label>잠금</label>
        <div className="row-value column">
          <label className="check">
            <input type="checkbox" checked={s.lockOnHide} disabled={!s.pinEnabled} onChange={(e) => set({ lockOnHide: e.target.checked })} />
            숨겼다가 다시 열면 PIN 묻기
          </label>
          <div className="row-value">
            <span className={s.pinEnabled ? '' : 'muted'}>아무 조작이 없으면</span>
            <select value={s.lockAfterMin} disabled={!s.pinEnabled} onChange={(e) => set({ lockAfterMin: Number(e.target.value) })}>
              {[0, 1, 3, 5, 10, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {m ? `${m}분 뒤 잠금` : '잠그지 않음'}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className="row">
        <label>표지 흐림</label>
        <label className="check">
          <input type="checkbox" checked={s.blurThumbs} onChange={(e) => set({ blurThumbs: e.target.checked })} />
          목록의 표지를 흐리게 (마우스를 올리면 보임)
        </label>
      </div>
      <div className="row">
        <label>클립보드</label>
        <label className="check">
          <input type="checkbox" checked={s.clipboardWatch} onChange={(e) => set({ clipboardWatch: e.target.checked })} />
          다른 곳에서 품번을 복사하고 앱으로 오면 표지 보기를 제안
        </label>
      </div>
    </section>
  )
}

/** 네트워크: 프록시(입력 중인 값은 설정 화면이 들고 있다)와 쉬는 서버 */
function NetworkSection({ proxy, setProxy, cooling }: { proxy: string; setProxy(v: string): void; cooling: { host: string; ms: number }[] }) {
  const { settings: s, updateSettings: set } = useApp()
  const proxyValid = !proxy.trim() || /^((https?|socks[45]?):\/\/)?[\w.-]+:\d{1,5}$/i.test(proxy.trim())
  return (
    <section className="card-box">
      <h3>네트워크</h3>
      <div className="row">
        <label>프록시</label>
        <div className="row-value column grow">
          <input
            className="grow-input"
            value={proxy}
            placeholder="비우면 Windows 설정을 따름 · 예: socks5://127.0.0.1:1080"
            onChange={(e) => setProxy(e.target.value)}
            onBlur={() => proxyValid && proxy.trim() !== s.proxy && set({ proxy: proxy.trim() })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          {!proxyValid && <span className="err small">"주소:포트" 또는 "socks5://주소:포트" 형식으로 입력하세요</span>}
        </div>
      </div>
      <div className="row">
        <label>요청 조절</label>
        <div className="row-value column">
          <span className="muted small">
            서버마다 동시 요청 수를 제한하고(DMM 이미지 6개, r18.dev 1개), 서버가 "요청이 너무 많다"(429·503)고 하면 그 서버에는 10분 동안 요청하지 않습니다.
          </span>
          {cooling.length > 0 ? (
            cooling.map((c) => (
              <span key={c.host} className="err small">
                {c.host}: {Math.ceil(c.ms / 60_000)}분 동안 쉬는 중
              </span>
            ))
          ) : (
            <span className="ok-text small">지금 쉬는 서버 없음</span>
          )}
        </div>
      </div>
    </section>
  )
}

/** 정보: 버전·데이터 폴더·기록 백업·오류 기록·출처 */
function AboutSection({ version, paths }: { version: string; paths: { data: string } | null }) {
  return (
    <section className="card-box">
      <h3>정보</h3>
      <div className="row">
        <label>버전</label>
        <span>CoverViewer {version}</span>
      </div>
      <div className="row">
        <label>데이터 폴더</label>
        <div className="row-value">
          <code className="path">{paths?.data}</code>
          <button className="btn small" onClick={() => window.api.app.openFolder('data')}>
            <Icon name="folder" size={15} /> 열기
          </button>
        </div>
      </div>
      <div className="row">
        <label>기록 백업</label>
        <BackupManager />
      </div>
      <div className="row">
        <label>오류 기록</label>
        <div className="row-value">
          <span className="muted small">켜지 못했을 때·처리하지 못한 오류는 {'data\\logs\\app.log'}에 남습니다</span>
          <button className="btn small" onClick={() => window.api.app.openFolder('logs')}>
            <Icon name="folder" size={15} /> 로그 폴더 열기
          </button>
        </div>
      </div>
      <div className="row">
        <label>출처</label>
        <span className="muted small">작품 정보: r18.dev 공개 덤프 (CC0) · 표지·샘플: DMM(FANZA)·MGS 이미지 서버 · 표지 주소 규칙: ShowCover 1.3.5</span>
      </div>
    </section>
  )
}

export function SettingsPage() {
  const { settings: s } = useApp()
  const scope = useTabScope()
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useTabValue(scope, 'settingsQuery', '', restoredSettingsQuery)
  const [version, setVersion] = useState('')
  const [proxy, setProxy] = useTabValue(scope, 'proxyDraft', s.proxy)
  const [shortcutOk, setShortcutOk] = useState(true)
  const [stats, setStats] = useState<CacheStats | null>(null)
  const [paths, setPaths] = useState<{ data: string } | null>(null)
  const [cooling, setCooling] = useState<{ host: string; ms: number }[]>([])

  const refreshStats = () => window.api.app.cacheStats().then(setStats)
  useEffect(() => {
    window.api.app.version().then(setVersion)
    window.api.app.paths().then(setPaths)
    window.api.app.coolingHosts().then(setCooling)
    void refreshStats()
  }, [])
  const lastProxy = useRef(s.proxy)
  useEffect(() => {
    if (lastProxy.current === s.proxy) return
    lastProxy.current = s.proxy
    setProxy(s.proxy)
  }, [s.proxy, setProxy])
  useEffect(() => {
    window.api.app.shortcutStatus().then((r) => setShortcutOk(r.ok))
  }, [s.hideShortcut])

  const matches = matchingSettings(query)
  const visible = new Set(matches.map((section) => section.id))
  const find = (value: string) => {
    setQuery(value)
    rootRef.current?.closest('.route')?.scrollTo({ top: 0 })
  }
  const clear = () => {
    find('')
    searchRef.current?.focus()
  }
  const jump = (id: SettingsSectionId) => {
    const target = rootRef.current?.querySelector<HTMLElement>(`[data-settings-section="${id}"]`)
    target?.scrollIntoView({ block: 'start' })
    target?.focus({ preventScroll: true })
  }
  const sections: Record<SettingsSectionId, ReactNode> = {
    data: <DataSection />,
    videos: <VideoRootsSection />,
    torrents: <TorrentSettings />,
    subtitles: <AutoSubtitleSection />,
    display: <DisplaySection />,
    search: <SearchDefaultsSection />,
    hide: <HideSection />,
    codeUrls: <CodeUrlSection />,
    translate: <TranslateSection />,
    probe: <CoverProbeSection />,
    cache: <CacheSection stats={stats} refreshStats={refreshStats} />,
    security: <SecuritySection shortcutOk={shortcutOk} />,
    network: <NetworkSection proxy={proxy} setProxy={setProxy} cooling={cooling} />,
    about: <AboutSection version={version} paths={paths} />,
  }

  return (
    <div ref={rootRef} className="page settings">
      <header className="toolbar sticky settings-tools">
        <h2>설정</h2>
        <div className="searchbox">
          <Icon name="search" size={16} />
          <input
            ref={searchRef}
            aria-label="설정 안 찾기"
            placeholder="설정 이름·관련 단어로 찾기"
            value={query}
            maxLength={200}
            onChange={(e) => find(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches[0]) {
                e.preventDefault()
                jump(matches[0].id)
              }
            }}
          />
          {query && (
            <button className="icon-btn tiny" aria-label="설정 찾기 지우기" onClick={clear}>
              <Icon name="close" size={14} />
            </button>
          )}
        </div>
        <span className="muted small" role="status">
          {matches.length}개 구역
        </span>
      </header>
      <nav className="settings-jumps" aria-label="설정 구역 바로 가기">
        {matches.map((section) => (
          <button key={section.id} className="btn small" onClick={() => jump(section.id)}>
            {section.title}
          </button>
        ))}
      </nav>
      {!matches.length && (
        <div className="empty">
          <p>맞는 설정이 없습니다. 다른 단어로 찾아보세요.</p>
          <button className="btn small" onClick={clear}>
            모두 보기
          </button>
        </div>
      )}
      {SETTINGS_SECTIONS.map((section) => (
        <section key={section.id} className="settings-section" data-settings-section={section.id} aria-label={section.title} tabIndex={-1} hidden={!visible.has(section.id)}>
          {sections[section.id]}
        </section>
      ))}
    </div>
  )
}
