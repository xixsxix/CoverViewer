import { OrganizeSettings } from './OrganizeSettings'
// 영상 폴더 관리: 등록·다시 훑기·폴더별 규칙(품번 없는 폴더·훑지 않음)·썸네일 진행.
import { useEffect, useState } from 'react'
import type { DirInfo, DirRule, DriveSpace, VideoRootInfo } from '@shared/videoTypes'
import { useConfirm } from '../confirm'
import { useMinuteNow } from '../clock'
import { spaceLine, qbitLine } from '../spaceView'
import { useApp } from '../store'
import { useTabScope, useTabValue } from '../tabState'
import { useDriveSpace, useQbitInfo } from '../useDriveSpace'
import { errMsg, formatBytes, relativeTime } from '../util'
import { useVideos } from '../videos'
import { CodeNameButton } from './CodeNameButton'
import { Icon } from './Icon'

const RULE_LABEL: Record<DirRule, string> = { nocode: '품번 없는 폴더', skip: '훑지 않음' }

function DirRules({ root }: { root: VideoRootInfo }) {
  const { toast } = useApp()
  const [dirs, setDirs] = useState<DirInfo[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const load = () =>
    window.api.videos.dirs(root.id).then(setDirs, (e) => {
      toast(errMsg(e))
      setDirs([])
    })
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root.id])

  const set = async (rel: string, rule: DirRule | null) => {
    setBusy(rel)
    try {
      await window.api.videos.setRule(root.id, rel, rule)
      await load()
    } catch (e) {
      toast(errMsg(e))
    } finally {
      setBusy(null)
    }
  }

  if (!dirs) return <p className="muted small">폴더를 읽는 중…</p>
  if (!dirs.length) return <p className="muted small">하위 폴더가 없습니다.</p>
  return (
    <table className="dir-rules">
      <thead>
        <tr>
          <th>폴더</th>
          <th>영상</th>
          <th>처리</th>
        </tr>
      </thead>
      <tbody>
        {dirs.map((d) => (
          <tr key={d.rel} className={`depth-${d.depth}${(d.rule ?? d.inherited) ? ` rule-${d.rule ?? d.inherited}` : ''}`}>
            <td className="dr-name" title={d.rel}>
              {d.rel.split('\\').pop()}
            </td>
            <td className="num">{d.rule === 'skip' || d.inherited === 'skip' ? '–' : d.videos.toLocaleString()}</td>
            <td>
              <select value={d.rule ?? ''} disabled={busy !== null} onChange={(e) => set(d.rel, (e.target.value || null) as DirRule | null)}>
                <option value="">{d.inherited ? `위 폴더 따름 (${RULE_LABEL[d.inherited]})` : '품번 찾기'}</option>
                <option value="nocode">품번 없는 폴더 (찾지 않고 목록에만)</option>
                <option value="skip">훑지 않음</option>
              </select>
              {busy === d.rel && <span className="spinner" />}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** 영상 폴더가 있는 드라이브의 남은 공간 (옮기기는 옮길 곳 드라이브에 10GB를 남긴다: 그 규칙과 같은 값으로 보인다) */
function SpaceNote({ space }: { space: DriveSpace }) {
  const l = spaceLine(space)
  return (
    <p className={l.level === 'low' ? 'rc-error' : 'muted small'} title="옮기기는 옮길 곳 드라이브에 여유 10GB를 남깁니다 (모자라면 시작하지 않음)">
      {l.text}
      {l.note ? ` · ${l.note}` : ''}
    </p>
  )
}

/** qBittorrent 설정을 읽었는지. 못 읽으면 "토렌트 폴더" 경고와 받는 중 폴더 건너뛰기가 소리 없이 꺼지므로 보여 준다 */
function QbitCard() {
  const info = useQbitInfo()
  if (!info) return null
  const l = qbitLine(info)
  return (
    <section className={`root-card${l.ok ? '' : ' offline'}`}>
      <div className="rc-head">
        <Icon name="download" size={20} />
        <div className="rc-title">
          <strong>qBittorrent 설정</strong>
          <span className={l.ok ? 'muted small' : 'rc-error'}>{l.text}</span>
        </div>
        <div className="spacer" />
        <span className={`state-tag${l.ok ? ' on' : ''}`}>{l.ok ? '읽음' : '못 읽음'}</span>
      </div>
      {l.effect && <p className="rc-error">{l.effect}</p>}
      <p className="muted small">
        설정 파일을 읽기만 합니다 (고치지 않습니다). 기본·분류별 저장 폴더는 보호 대상이며, 설정의 "qBittorrent 파일 한 번 더 묻기"를 따릅니다. 받는 중 폴더는 훑지 않습니다.
      </p>
    </section>
  )
}

/** 창으로 돌아올 때 오래된 폴더 다시 훑기 (끄면 잠든 외장하드를 깨우지 않는다) */
function RescanOptions() {
  const { toast } = useApp()
  const { listing } = useVideos()
  const options = listing?.options
  if (!options) return null
  const set = (patch: Partial<typeof options>) => window.api.videos.setOptions(patch).catch((e) => toast(errMsg(e)))
  return (
    <section className="root-card">
      <div className="rc-head">
        <Icon name="refresh" size={20} />
        <div className="rc-title">
          <strong>자동으로 다시 훑기</strong>
          <span className="muted small">외장하드를 새로 꽂으면 바로 훑습니다 (15초마다 확인). 아래는 창으로 돌아올 때의 동작입니다.</span>
        </div>
      </div>
      <div className="rescan-row">
        <label className="check">
          <input type="checkbox" checked={options.staleRescan} onChange={(e) => void set({ staleRescan: e.target.checked })} /> 창으로 돌아올 때 오래된 폴더 다시 훑기
        </label>
        <select value={options.staleMinutes} disabled={!options.staleRescan} onChange={(e) => void set({ staleMinutes: Number(e.target.value) })}>
          {[10, 30, 60, 180, 720, 1440].map((m) => (
            <option key={m} value={m}>
              {m < 60 ? `${m}분` : `${m / 60}시간`} 넘게 지난 폴더
            </option>
          ))}
        </select>
      </div>
      <p className="muted small">
        끄면 다른 일을 하다 돌아와도 잠든 외장하드를 깨우지 않습니다. 그때는 "다시 훑기"로 직접 훑고, qBittorrent로 받은 새 영상은 그대로 알아서 찾습니다.
      </p>
    </section>
  )
}

/** 영상 폴더 추가·빼기 (폴더 관리 탭과 설정이 함께 쓴다) */
export function useRootActions(): { add(): Promise<void>; remove(r: VideoRootInfo): Promise<void> } {
  const confirm = useConfirm()
  const { toast } = useApp()
  return {
    add: async () => {
      try {
        const r = await window.api.videos.addRoot()
        if (r) toast(`${r.label}을(를) 추가했습니다. 훑는 중…`)
      } catch (e) {
        toast(errMsg(e))
      }
    },
    remove: async (r) => {
      if (!(await confirm(`${r.label}을(를) 목록에서 뺄까요? 영상 파일은 그대로 두고, 이 폴더에서 정한 품번 기록만 지웁니다.`))) return
      try {
        await window.api.videos.removeRoot(r.id)
        toast(`${r.label}을(를) 목록에서 뺐습니다 (파일은 그대로)`)
      } catch (e) {
        toast(errMsg(e))
      }
    },
  }
}

export function VideoFolders() {
  const scope = useTabScope()
  const now = useMinuteNow()
  const { listing, status } = useVideos()
  const { add, remove } = useRootActions()
  const [open, setOpen] = useTabValue<string | null>(scope, 'rulesOpen', null, (v, f) => (v === null || typeof v === 'string' ? v : f))
  const space = useDriveSpace()
  const roots = listing?.roots ?? []
  const thumbs = status?.thumbs

  return (
    <div className="video-folders">
      <OrganizeSettings />
      <div className="filterbar">
        <button className="btn small primary" onClick={add}>
          <Icon name="plus" size={15} /> 영상 폴더 추가
        </button>
        <button className="btn small" disabled={!roots.length || status?.scanning} onClick={() => window.api.videos.rescan()}>
          <Icon name="refresh" size={15} /> 모두 다시 훑기
        </button>
        <CodeNameButton
          target={{ root: null, rel: '' }}
          disabled={!roots.some((r) => r.online)}
          title="등록한 모든 영상 폴더의 영상 이름을 정식 품번으로 바꿉니다 (평점 ㅁ·분할 표시·확장자·자막 꼬리는 그대로). 먼저 바꿀 수와 예를 보여 주고 묻습니다. 한 폴더만 하려면 폴더별 보기에서 그 폴더를 고르세요"
        />
        <span className="muted small">
          파일 이름·크기만 읽습니다. 영상을 옮기거나 지우는 것은 중복 정리에서 고른 것뿐이고, 이름은 검수·평점·중복 정리·품번 이름으로에서 고른 것만 바꿉니다.
        </span>
      </div>

      {roots.length === 0 && <div className="empty small-empty">영상이 있는 폴더(또는 외장하드 전체)를 추가하세요.</div>}

      {roots.map((r) => (
        <section key={r.id} className={`root-card${r.online ? '' : ' offline'}`}>
          <div className="rc-head">
            <Icon name={r.online ? 'folder' : 'database'} size={20} />
            <div className="rc-title">
              <strong>{r.label}</strong>
              <span className="muted small">{r.current ?? r.path}</span>
            </div>
            <span className={`state-tag${r.online ? ' on' : ''}`}>{r.online ? '연결됨' : '연결 안 됨'}</span>
            <div className="spacer" />
            <span className="muted small">
              영상 {r.files.toLocaleString()}개 · {formatBytes(r.bytes)}
              {r.lastScan ? ` · ${relativeTime(r.lastScan, now)} 훑음` : ''}
            </span>
            <button className="btn small" disabled={!r.online || status?.scanning} onClick={() => window.api.videos.rescan(r.id)}>
              <Icon name="refresh" size={14} /> 다시 훑기
            </button>
            <button className={`btn small${open === r.id ? ' on' : ''}`} disabled={!r.online} onClick={() => setOpen(open === r.id ? null : r.id)}>
              폴더 규칙{Object.keys(r.rules).length ? ` (${Object.keys(r.rules).length})` : ''}
            </button>
            <button className="btn small danger" title="목록에서만 뺍니다 (영상 파일은 그대로)" onClick={() => void remove(r)}>
              빼기
            </button>
          </div>
          {r.online && space.get(r.id) && <SpaceNote space={space.get(r.id)!} />}
          {r.error && <p className="rc-error">훑지 못했습니다: {r.error}</p>}
          {!r.online && <p className="muted small">드라이브를 연결하면 알아서 다시 훑습니다. 그동안은 마지막 목록을 보여 줍니다(재생은 안 됨).</p>}
          {Object.keys(r.rules).length > 0 && open !== r.id && (
            <div className="rc-rules muted small">
              {Object.entries(r.rules).map(([rel, rule]) => (
                <span key={rel} className={`rule-chip rule-${rule}`}>
                  {rel} · {RULE_LABEL[rule]}
                </span>
              ))}
            </div>
          )}
          {open === r.id && r.online && <DirRules root={r} />}
        </section>
      ))}

      <QbitCard />

      <RescanOptions />

      <section className="root-card thumbs-card">
        <div className="rc-head">
          <Icon name="image" size={20} />
          <div className="rc-title">
            <strong>영상 정보·장면 썸네일</strong>
            <span className="muted small">{thumbs?.ffmpeg ? `ffmpeg: ${thumbs.ffmpeg}` : 'ffmpeg를 찾지 못했습니다 (CoverViewer\\tools\\ffmpeg\\ffmpeg.exe)'}</span>
          </div>
          <div className="spacer" />
          {thumbs && (
            <span className="muted small">
              정보(해상도·길이) {thumbs.probed.toLocaleString()} / {thumbs.probeTotal.toLocaleString()} · 썸네일 {thumbs.done.toLocaleString()} / {thumbs.total.toLocaleString()}
              {thumbs.running && !thumbs.paused && <span className="spinner" />}
            </span>
          )}
          <button className="btn small" disabled={!thumbs?.ffmpeg} onClick={() => window.api.videos.pauseThumbs(!thumbs?.paused)}>
            <Icon name={thumbs?.paused ? 'play' : 'pause'} size={14} /> {thumbs?.paused ? '이어서 만들기' : '일시정지'}
          </button>
          <button className="btn small" title="만들지 못한 것을 다시 시도합니다" onClick={() => window.api.videos.retryThumbs()}>
            실패한 것 다시
          </button>
        </div>
        <p className="muted small">
          모든 영상의 앞부분만 읽어 해상도·길이를 알아내고(중복 정리·통계에 씀), 품번 없는 영상은 한 장면을 읽어 썸네일을 만듭니다. CoverViewer\data\videos에 저장합니다. 외장하드를
          덜 괴롭히게 하나씩 천천히, 보고 있는 쪽을 먼저 합니다.
        </p>
      </section>
    </div>
  )
}
