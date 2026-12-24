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
