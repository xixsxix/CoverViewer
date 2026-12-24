# CoverViewer 포크 개발

원본 기준: v0.1.0 (`8a5fe0d`). 원본 라이선스(MIT)와 데이터 이용 조건을 유지한다.
`main`은 안정 기준, `develop`은 검증 중인 변경 사항을 둔다.

## 데이터 가져오기 진단 (첫 개발 변경)

- 목록 확인·파일 다운로드의 HTTP 오류를 구분하고 응답 호스트와 상태 코드를 표시한다.
- 자동 확인 실패도 `data/logs/app.log`에 기록한다. 다운로드·가져오기 중 오류도 기록한다.
- HTTP 오류 정보에 응답 URL 전체를 표시하지 않는다 (서명·쿼리 제외).
- 덤프 목록 HTML의 따옴표·중첩 태그·상대 링크·쿼리 문자열 처리를 보완한다. 기존 HTTPS 호스트 허용 범위와 차단·휴식 규칙을 유지한다.
- 시작 때 프록시 설정의 적용 완료를 기다리고 적용 실패를 기록한다.
- HTTP 403이면 다른 주소나 요청 방식으로 자동 재시도하지 않는다. 이미 적법하게 보유한 덤프는 초기 데이터 패널의 **이미 받은 파일 선택**으로 가져올 수 있다.

## 검증

- 모의 네트워크와 Node.js에서 목록 파싱, 정상 확인, 기존 latest 대체 주소, 목록 403, 다운로드 403과 정보 최소화, 다운로드 이어받기, 429 휴식 동작을 검증했다.
- 추가 Vitest 회귀 시험은 `tests/unit/net.test.ts`, `tests/unit/catalogService.test.ts`에 들어 있다.
- Windows의 실제 Electron 네트워크 및 전체 시험·빌드는 아직 검증하지 않았다.
- 실제 서버에서 HTTP 403을 받는 원인은 아직 확정되지 않았다. 새 오류 메시지 및 로컬 앱 로그를 이용해 다음 진단을 진행한다.

## Windows 검증

```powershell
npm.cmd exec vitest run tests/unit/net.test.ts tests/unit/catalogService.test.ts
npm.cmd run build
npm.cmd run start
```

실제 데이터 폴더와 분리된 개발 환경에서 결과를 확인한다. 정식 배포와 버전 번호는 Windows 검증 후 결정한다.

## Windows 목록 연결 호환성 개선

- Windows 기본 `curl.exe`가 설치되어 있고 Electron이 직접 연결(DIRECT)로 판정한 경우, 공개 덤프 목록 GET에만 이 전송 방식을 사용한다.
- 프록시를 사용하거나 기본 도구가 없으면 원래 Electron 전송을 유지한다. HTTP 오류를 받은 다음 다른 방식으로 자동 재요청하지 않는다.
- 앱 로그에는 선택한 전송 방식만 기록한다. 기존 파일 다운로드와 가져오기, 요청 제한은 바꾸지 않는다.
- 실제 Windows 환경에서 목록과 파일 다운로드를 다시 확인해야 한다.

## 독립 로컬 도구 (Windows x64 + NVIDIA)

- 번역은 포크의 tools 폴더 안의 GGUF만 읽는다. 다른 Ollama 모델 폴더를 읽지 않는다. 공개판에서 AutoSubtitle GPU 상태 확인도 하지 않는다.
- FFmpeg는 기존 `findFfmpeg`의 `tools/ffmpeg/ffmpeg.exe` 위치를 그대로 쓴다. 장면 썸네일은 원래 설계대로 작품 품번이 없는 영상에 만들고, 영상 정보는 전체 영상에서 읽는다.
- 설치 프로그램은 llama.cpp v1.2.0에 연결된 b13368의 CUDA 12.4 Windows x64 자산과 Tencent Hy-MT2-7B-Q4_K_M (약 4.62 GB)을 공식 배포처에서 내려받고 SHA256을 검증한다. 기존 FFmpeg와 사용자 설치 도구는 덮어쓰지 않는다.
- 로컬 도구 경로를 인자로 전달하면 개발본과 설치본의 도구만 공유하고 데이터 기록은 개발본 `data-dev`에 유지한다.

```powershell
node scripts/setup-local-tools.mjs "C:\CoverViewer\tools" --check
node scripts/setup-local-tools.mjs "C:\CoverViewer\tools"
node scripts/start-local.mjs "C:\CoverViewer\tools"
```

설치에는 약 5.4GB 다운로드와 추가 압축 해제 공간이 필요하다. 이미 설치한 FFmpeg는 내려받지 않는다. 실제 Windows GPU 추론 및 영상 썸네일은 아직 실기기 검증이 필요하다.

스크립트의 체크 모드와 무결성 검사 테스트: `node --test tests/tools/setup-local-tools.test.mjs`.

## 로컬 배포 (GitHub 릴리스 및 자동 패키징 사용 안 함)

- 소스 관리와 차후 수정은 GitHub의 `develop` 브랜치로 유지한다. GitHub Actions 자동 패키징 워크플로는 제거했다. 정식 GitHub 릴리스는 만들지 않는다.
- 기존 포터블 설치본의 `resources/app/out` 구조와 기반 버전이 일치하는지 확인한 뒤 이 디렉터리만 교체한다. 설치본의 Electron 실행 파일·도구·설정·사용자 기록은 보존한다.
- 설치본에 이미 작품 DB나 DB 복구 파일이 있으면 그대로 둔다. 없고 개발본의 완료된 카탈로그가 있으면 무결성 검사 후 복사한다. DB 외 사용자 기록은 합치거나 덮어쓰지 않는다.
- 기존 앱과 개발 앱을 먼저 종료한다. 타입 검사와 관련 단위 시험, 로컬 빌드가 성공한 뒤 적용하며 이전 앱 번들은 설치 폴더의 `local-backup`에 남긴다.

```powershell
node scripts/deploy-local.mjs "C:\CoverViewer"
```

기존 판의 Windows 자동 업데이트 시험은 실패 이력이 있다. 공개판에서는 해당 기능이 비활성화되어 있다. 로컬 배포는 전체 시험 결과를 성공으로 간주하지 않으며 위의 관련 검증을 명시적으로 수행한다. 이전 자동 빌드의 아티팩트는 정식 릴리스가 아니며 로컬 배포에 사용하지 않는다.
