// 영상 파일 연결에 쓰는 작품 데이터 조회. 훑는 동안만 읽기 전용으로 열고 바로 닫는다
// (매주 데이터를 바꿀 때 파일 이름을 바꿔야 하므로 계속 잡고 있지 않는다).
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { VideoFile } from '@shared/videoTypes'
import { CodeAliases } from '../catalog/codeAliases'

/** 작품 데이터 파일의 지금 상태 (CatalogService) */
export interface CatalogFile {
  readonly isReady: boolean
  readonly busy: boolean
  readonly dbFile: string
}

export interface CatalogLookup {
  work(code: string): { id: number; title: string | null } | null
  /** 작품 데이터에 그 계열이 있는지 (SSIS) */
  hasPrefix(prefix: string): boolean
  /** 작품의 배우 이름 (로마자·한자) */
  actresses(id: number): string[]
}

export class CatalogReader implements CatalogLookup {
  private db: DatabaseSync
  private byCode: StatementSync
  private byId: StatementSync
  private aliases: CodeAliases
  private prefix: StatementSync
  private cast: StatementSync
  private prefixes = new Map<string, boolean>()

  constructor(file: string) {
    this.db = new DatabaseSync(file, { readOnly: true })
    this.aliases = new CodeAliases(this.db)
    this.byCode = this.db.prepare('SELECT id, title_ja AS title FROM work WHERE code = ?')
    this.byId = this.db.prepare('SELECT id, title_ja AS title FROM work WHERE id = ?')
    this.prefix = this.db.prepare('SELECT 1 FROM work WHERE prefix = ? LIMIT 1')
    this.cast = this.db.prepare('SELECT a.romaji, a.kanji FROM work_actress wa JOIN actress a ON a.id = wa.actress_id WHERE wa.work_id = ? ORDER BY wa.ord')
  }

  work(code: string): { id: number; title: string | null } | null {
    const id = this.aliases.fallback(code)
    const r = (this.byCode.get(code) ?? (id === undefined ? undefined : this.byId.get(id))) as { id: number; title: string | null } | undefined
    return r ? { id: Number(r.id), title: r.title ?? null } : null
  }

  hasPrefix(prefix: string): boolean {
    let hit = this.prefixes.get(prefix)
    if (hit === undefined) {
      hit = !!this.prefix.get(prefix) || this.aliases.hasPrefix(prefix)
      this.prefixes.set(prefix, hit)
    }
    return hit
  }

  actresses(id: number): string[] {
    const rows = this.cast.all(id) as { romaji: string | null; kanji: string | null }[]
    return rows.flatMap((r) => [r.romaji, r.kanji].filter((s): s is string => !!s))
  }

  people(id: number): { id: number; name: string }[] {
    const rows = this.db
      .prepare('SELECT a.id, a.romaji, a.kanji, a.kana FROM work_actress wa JOIN actress a ON a.id = wa.actress_id WHERE wa.work_id = ? ORDER BY wa.ord')
      .all(id) as { id: number; romaji: string | null; kanji: string | null; kana: string | null }[]
    return rows.map((r) => ({ id: Number(r.id), name: (r.kanji || r.romaji || r.kana || '').trim() }))
  }
  ambiguousName(name: string): boolean {
    return (
      Number((this.db.prepare("SELECT COUNT(*) AS n FROM actress WHERE COALESCE(NULLIF(kanji,''),NULLIF(romaji,''),kana) = ? COLLATE NOCASE").get(name) as { n: number }).n) > 1
    )
  }
  close(): void {
    try {
      this.db.close()
    } catch {
      // 이미 닫힘
    }
  }
}

/** 작품 데이터 읽기 (없거나 못 열면 null). 다 쓰면 close. */
export function openCatalogReader(catalog: CatalogFile): CatalogReader | null {
  try {
    return catalog.isReady ? new CatalogReader(catalog.dbFile) : null
  } catch {
    return null
  }
}

/** 정한 품번으로 파일 종류를 다시 정한다 (품번 없음 · 작품 데이터에 있음 · 데이터 밖) */
export function kindOf(code: string | null, reader: CatalogReader | null): VideoFile['kind'] {
  return code === null ? 'none' : reader?.work(code) ? 'catalog' : 'outside'
}
