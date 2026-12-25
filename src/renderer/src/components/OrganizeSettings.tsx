import { useEffect, useState } from 'react'
import { DEFAULT_ORGANIZE, type OrganizeOptions, type OrganizePreview } from '@shared/videoTypes'
import { useVideos } from '../videos'
import { useConfirm } from '../confirm'
import { useRouter } from '../router'

export function OrganizeSettings() {
  const { listing } = useVideos()
  const { push } = useRouter()
  const confirm = useConfirm()
  const saved = listing?.options.organize
  const [options, setOptions] = useState<OrganizeOptions>(saved ?? DEFAULT_ORGANIZE)
  const [preview, setPreview] = useState<OrganizePreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [progress, setProgress] = useState('')
  const [all, setAll] = useState(false)
  const api = window.api.videos
  const roots = listing?.roots ?? []
  const savedKey = JSON.stringify(saved ?? DEFAULT_ORGANIZE)
  // 동기화된 저장 설정이 바뀔 때만 편집 값을 다시 읽는다.
  useEffect(() => {
    setOptions(JSON.parse(savedKey) as OrganizeOptions)
    setPreview(null)
  }, [savedKey])
  useEffect(() => api.onMoveProgress((p) => setProgress(p.index + '/' + p.count + ' · ' + p.name)), [api])
  const update = (patch: Partial<OrganizeOptions>) => {
    setOptions((o) => ({ ...o, ...patch }))
    setPreview(null)
    setMessage('')
  }
  const perform = async (fn: () => Promise<void>) => {
    setBusy(true)
    setMessage('')
    setProgress('')
    try {
      await fn()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const dirty = JSON.stringify(options) !== JSON.stringify(saved ?? DEFAULT_ORGANIZE)
  return (
    <section className="card-box organize-settings">
      <h3>배우별 영상 정리</h3>
      <p className="muted small">
        작품 DB의 배우 ID와 한글 이름으로 폴더를 만들고 영상을 정리합니다. 직접 고친 한글 이름을 우선합니다. 단독 배우 폴더에는 항상 [배우 ID]를 붙입니다. incoming 대기 폴더는 앱을
        켤 때 기존 영상까지 자동 정리합니다.
      </p>
      <div className="organize-grid">
        <label>
          원본 영상 폴더
          <select disabled={busy} value={options.sourceRoot} onChange={(e) => update({ sourceRoot: e.target.value, sourceDir: '' })}>
            <option value="">선택</option>
            {roots.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label} ({r.current ?? r.path})
              </option>
            ))}
          </select>
        </label>
        <label>
          원본 하위 경로
          <input disabled={busy} value={options.sourceDir} placeholder="예: incoming (대기 폴더)" onChange={(e) => update({ sourceDir: e.target.value })} />
        </label>
        <label>
          정리 대상 영상 폴더
          <select disabled={busy} value={options.targetRoot} onChange={(e) => update({ targetRoot: e.target.value, targetDir: '' })}>
            <option value="">선택</option>
            {roots.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label} ({r.current ?? r.path})
              </option>
            ))}
          </select>
        </label>
        <label>
          정리 대상 하위 경로
          <input disabled={busy} value={options.targetDir} placeholder="비우면 등록 폴더 바로 아래" onChange={(e) => update({ targetDir: e.target.value })} />
        </label>
      </div>
      <div className="row-value">
        <label className="check">
          <input disabled={busy} type="checkbox" checked={options.rename} onChange={(e) => update({ rename: e.target.checked })} /> 파일명도 품번 - 한글 배우명으로 정리
          (평점·분할·판본 보존)
        </label>
        <label className="check">
          <input disabled={busy} type="checkbox" checked={options.cross} onChange={(e) => update({ cross: e.target.checked })} /> 다른 드라이브 이동 허용 (검증 후 원본 삭제)
        </label>
        <label className="check">
          <input disabled={busy} type="checkbox" checked={options.enabled} onChange={(e) => update({ enabled: e.target.checked })} /> 영상 자동 정리
        </label>
      </div>
      <p className="muted small">
        같은 등록 폴더의 incoming을 원본으로, 그 상위 폴더를 정리 대상으로 지정하면 기존 대기 영상도 정리하며 DB 정보가 없거나 이름 충돌이 있는 영상은 미분류 폴더로 보냅니다. 그 외
        자동 정리는 켠 뒤 새로 감지한 영상만 처리합니다. 기존 하위 폴더, 다운로드 중인 파일, qBittorrent 저장 폴더와 안전하게 옮길 수 없는 파일은 보호합니다. 자막도 함께 이동하며
        옮긴 기록에서 되돌릴 수 있습니다.
      </p>
      <div className="filterbar">
        <button
          className="btn small primary"
          disabled={busy || !dirty}
          onClick={() =>
            void perform(async () => {
              if (
                options.enabled &&
                (!saved?.enabled ||
                  options.sourceDir !== saved.sourceDir ||
                  options.targetDir !== saved.targetDir ||
                  options.sourceRoot !== saved.sourceRoot ||
                  options.targetRoot !== saved.targetRoot) &&
                !(await confirm('영상 자동 이동과 파일명 변경을 켤까요? incoming 대기 폴더의 기존 영상도 이동합니다.'))
              )
                return
              setOptions((await api.setOptions({ organize: options })).organize ?? DEFAULT_ORGANIZE)
              setMessage('정리 설정을 저장했습니다.')
            })
          }
        >
          설정 저장
        </button>
        <button
          className="btn small"
          disabled={busy || dirty || !saved?.sourceRoot || !saved.targetRoot}
          onClick={() =>
            void perform(async () => {
              setAll(false)
              setPreview(await api.organizePreview())
            })
          }
        >
          기존 영상 정리 미리 보기
        </button>
        <button className="btn small" onClick={() => push({ name: 'videos', tab: 'browse' })}>
          폴더별 보기 · 옮긴 기록
        </button>
        {busy && (
          <button className="btn small danger" onClick={() => void api.cancelMove()}>
            이동 취소
          </button>
        )}
      </div>
      {progress && busy && <p className="muted small">{progress}</p>}
      {message && <p role="status">{message}</p>}
      {preview && (
        <div className="organize-preview">
          <p>
            이동 가능 {preview.count}개 · 건너뜀 {preview.rows.length - preview.count}개{preview.remaining > 0 ? ' · 다음 계획 ' + preview.remaining + '개' : ''}
          </p>
          <div className="organize-rows">
            {(all ? preview.rows : preview.rows.slice(0, 30)).map((r) => (
              <div key={r.id}>
                <div>{r.from}</div>
                <div className={r.reason ? 'muted small' : 'small'}>
                  {r.reason ? '건너뜀: ' + r.reason : '→ ' + r.to + (r.note ? ' (' + r.note + ')' : '') + (r.cross ? ' (다른 드라이브)' : '')}
                </div>
              </div>
            ))}
          </div>
          {preview.rows.length > 30 && (
            <button className="btn small" onClick={() => setAll((a) => !a)}>
              {all ? '접기' : '모든 계획 보기'}
            </button>
          )}
          <button
            className="btn small primary"
            disabled={busy || dirty || !preview.count}
            onClick={() =>
              void perform(async () => {
                if (!(await confirm(preview.count + '개 영상을 표시된 경로와 이름으로 옮길까요?'))) return
                const r = await api.organizeRun(preview.token)
                setPreview(null)
                setMessage(
                  '이동 ' +
                    r.moved +
                    '개 · 실패 ' +
                    r.failed.length +
                    '개 · 취소 ' +
                    r.cancelled +
                    '개' +
                    (r.failed.length ? ' · ' + r.failed.map((f) => f.name + ': ' + f.reason).join('; ') : '') +
                    (r.warnings.length ? ' · ' + r.warnings.join('; ') : ''),
                )
              })
            }
          >
            확인한 계획 실행
          </button>
        </div>
      )}
    </section>
  )
}
