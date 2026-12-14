# AX팀 프로젝트 관리장 · 새 세션 시작

2026-12-14 기준. 관리장 구현과 검증의 원본은 `ax-project-manager`다.

1. `AGENTS.md`, `os-integration/README.md`, `tasks/current-state.md`를 먼저 읽는다.
2. 기존 독립 앱은 `app/`에서, OS 연동 개발본은 `os-integration/local/source/`에서 구현한다. 두 형식의 UI·저장 구조를 임의로 합치지 않는다.
3. 운영·로컬 보존본은 `os-integration/baselines/`에 있다. 원본 해시는 `npm.cmd run integration:verify`로 확인한다.
4. 기존 수집·판별 방식은 사용자 요청으로 중지돼 있다. 아직 첫 수집을 끝낸 상태로 간주하지 않는다. 운영 예약·Codex 판별기를 재개하지 않는다.
5. 새 판별 설계는 별도로 확정한다. 보존된 v5/v6 판별 지침이나 작업 내역 중심 구현을 그대로 새 요구사항으로 취급하지 않는다.
6. 화면은 `preview:local`, `preview:production`으로 같은 예시 데이터를 사용해 비교한다. 실제 계정 연결과 API 검증은 OS 환경이 필요하다.
7. 테스트·타입 검사 후 `integration:prepare` 패키지를 검토하고 로컬 Ontology에 반영한다. 배포·main 병합·외부 서비스 설정 변경은 별도 사용자 승인 대상이다.
8. `.env`, 키, 토큰, 인증 파일을 읽거나 커밋하지 않는다. 실사용자 기록을 코드 보존본이나 화면 예시에 넣지 않는다.
9. 독립 앱·OS 개발본·운영 배포판의 코드와 데이터를 구분해 보고한다. 실행하지 않은 검증을 완료로 보고하지 않는다.

이전 세션 인수인계는 `docs/history/20261208-resume-before-centralization.md`에 보존했다.
