import { FEATURES } from '@shared/edition'

/** 설정의 구역 이름과 관련 낱말. 화면·API 없이 찾기 결과와 순서를 정한다. */
const ALL_SECTIONS = [
  { id: 'data', title: '작품 데이터', keywords: '덤프 업데이트 새 데이터 확인 파일 가져오기 다시 받기' },
  { id: 'videos', title: '내 영상 폴더', keywords: '폴더 추가 빼기 PotPlayer 실행 파일 플레이어 팟플레이어 재생 기록 읽기 재생 뒤 평점 qBittorrent 파일 확인 토렌트 한 번 더 묻기' },
  { id: 'torrents', title: '받은 토렌트', keywords: 'torrent 폴더 다시 읽기 해제 취향 반영 다운로드' },
  { id: 'subtitles', title: '자막 만들기', keywords: 'AutoSubtitle 자동 자막 폴더 대기열 GPU' },
  { id: 'display', title: '화면', keywords: '표지 표시 앞표지 전체 표지 카드 크기 한 쪽에 보일 수 제목 한국어 일본어 영어 배우 감독 장르 이름 한글' },
  { id: 'search', title: '검색 기본값', keywords: '기본 필터 발매 예정 확인한 작품 표지를 열어 본 작품 숨기기 다른 판 묶기 내 영상 보유 가진 없는 늘 빼는 장르 제외' },
  { id: 'hide', title: '가리기', keywords: '숨기기 패키지 세트 단체작 총집편 출연 배우 수 이미지 비디오' },
  { id: 'codeUrls', title: '품번 주소 버튼', keywords: '주소 틀 외부 사이트 브라우저 링크 code URL' },
  {
    id: 'translate',
    title: '제목 번역',
    keywords: '로컬 모델 서버 llama Ollama GPU 내 영상 팔로우 배우 미리 번역 동시 번역 수 쉬면 서버 끄기 번역해 둔 제목 지우기 내 용어집 원문 한국어',
  },
  { id: 'probe', title: '표지 찾기', keywords: '데이터에 없는 품번 동시 탐색 품번당 병렬 후보 이미지 한 장 대기 품번별 탐색 제한 실패 기록 다시 찾기 ShowCover' },
  { id: 'cache', title: '표지 캐시', keywords: '저장된 표지 최대 크기 용량 정리 캐시 비우기 GB' },
  { id: 'security', title: '사생활·보안', keywords: '빠른 숨기기 단축키 PIN 잠금 비밀번호 잠금 시간 표지 흐림 클립보드 품번 감지' },
  { id: 'network', title: '네트워크', keywords: '프록시 proxy socks 요청 조절 서버 쉬는 중 연결' },
  { id: 'about', title: '정보', keywords: '버전 커밋 빌드 시각 데이터 폴더 기록 백업 보관 되살리기 오류 로그 출처' },
] as const

export type SettingsSectionId = (typeof ALL_SECTIONS)[number]['id']

/** 이 판에서 보이는 구역 (공개 배포판에는 자막 만들기가 없다, @shared/edition) */
export const SETTINGS_SECTIONS: readonly (typeof ALL_SECTIONS)[number][] = ALL_SECTIONS.filter((s) => FEATURES.subtitles || s.id !== 'subtitles')

export function matchingSettings(query: string) {
  const words = query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean)
  return SETTINGS_SECTIONS.filter((s) => {
    const text = `${s.title} ${s.keywords}`.normalize('NFKC').toLowerCase()
    return words.every((word) => text.includes(word))
  })
}
