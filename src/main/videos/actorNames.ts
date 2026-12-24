// 작품 검색에 사용하는 것과 같은 한글 이름 규칙. 정리에는 본이름만 쓰고, 확실한 한글 표기가 없는 사람은 자동 이동하지 않는다.
import fs from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { koName, learnParts, mainName } from '@shared/nameKo'
import type { NameOverrides } from '@shared/types'

interface ActorRow {
  id: number
  kanji: string | null
  kana: string | null
  romaji: string | null
}
export interface ActorName {
  id: number
  originalName: string
  koreanName: string | null
}

/** 별칭, 경로 문자, 읽을 수 없는 다른 문자 등으로 폴더가 만들어지지 않게 한다. */
export function koreanFolderName(value: string | null | undefined): string | null {
  if (!value) return null
  const name = mainName(value).normalize('NFC').replace(/\s+/g, ' ').trim()
  return name.length <= 120 && /[가-힣]/.test(name) && /^[가-힣0-9 .·'’_-]+$/.test(name) && !/[. ]$/.test(name) && !name.startsWith('.') ? name : null
}

type NameIndex = { people: Map<number, ActorName>; duplicateNames: Set<string> }
let cached: { key: string; index: NameIndex } | undefined
function stamp(file: string) {
  try {
    const s = fs.statSync(file, { bigint: true })
    return [s.dev, s.ino, s.size, s.mtimeNs, s.birthtimeNs].map(String).join(':')
  } catch {
    return ''
  }
}

/** 같은 카탈로그/사용자 이름 수정 상태에는 전체 DB의 한글 동명이인 검사를 한 번만 한다. */
export function actorNameIndex(db: DatabaseSync, file: string, overrides: NameOverrides): NameIndex {
  const key = JSON.stringify([
    file,
    stamp(file),
    stamp(file + '-wal'),
    Object.entries(overrides)
      .filter(([k]) => k.startsWith('actress:'))
      .sort(),
  ])
  if (cached?.key === key) return cached.index
  const rows = db.prepare('SELECT id, kanji, kana, romaji FROM actress').all() as unknown as ActorRow[]
  const known = learnParts(rows)
  const people = new Map<number, ActorName>(),
    seen = new Set<string>(),
    duplicateNames = new Set<string>()
  for (const row of rows) {
    const id = Number(row.id)
    const originalName = (row.kanji || row.romaji || row.kana || '').trim()
    // 수정 이름이 있다면 자동 발음보다 항상 우선한다. 기존 검색 카드와 일치한다.
    const name = overrides['actress:' + id]?.trim() || koName(row.kanji, row.kana, row.romaji, known) || originalName
    const koreanName = koreanFolderName(name)
    people.set(id, { id, originalName, koreanName })
    if (koreanName) {
      if (seen.has(koreanName)) duplicateNames.add(koreanName)
      seen.add(koreanName)
    }
  }
  const index = { people, duplicateNames }
  cached = { key, index }
  return index
}
