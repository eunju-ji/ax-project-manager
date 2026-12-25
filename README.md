# AX 프로젝트 관리장

Google Workspace·GitHub·AI 대화의 업무 기록을 프로젝트와 태스크에 연결해 주간보고 자료를 만든다. 지난주에 한 일, 이번 주에 할 일, 계획·실제 기간, 종료 예정일을 한 화면과 공유 시트 한 개에서 본다.

현재 버전은 Ontology OS에 내장된 관리장이다. 이 저장소는 그 개발 원본이고, 검증을 마친 파일을 `../Ontology`에 반영한다.

## 폴더 구조

| 위치 | 내용 |
|---|---|
| `os-integration/local/source/` | OS 내장 관리장의 개발 원본. 화면(`public/ax-manager/`, `src/apps/ax-project-manager/`), 수집·판별(`src/lib/ax-manager/`), API(`src/app/api/ax-manager/`), 마이그레이션 SQL, 수집기·워커 스크립트 |
| `os-integration/tests/` | 반영 도구·미리보기·브라우저 회귀 테스트 |
| `scripts/` | 로컬 미리보기, Ontology 반영 도구, 타입 검사, UX 문구 검사·캡처, 일괄 검증 |
| `docs/` | 판별 규칙(`판별-규칙.md`), 설계 결정(`decisions/`), UX 용어집(`ux/`), 운영 절차(`runbooks/`), 기획·화면 명세(`project-review/`) |
| `tasks/` | 현재 상태, UX 검증 항목과 실행 기록 |

## 자주 쓰는 명령

Windows에서는 `npm.cmd`를 쓴다. 프로젝트 루트에서 실행한다.

| 명령 | 하는 일 |
|---|---|
| `npm.cmd run preview:local` | 예시 데이터로 관리장 화면을 연다. http://127.0.0.1:8771 |
| `npm.cmd run preview:edit` | 같은 화면에서 수정까지 해 본다. `--ledger <파일>`로 저장 위치를 정하고, `--role member`로 일반 팀원 권한을 본다 |
| `npm.cmd run test:integration` | 반영 도구·미리보기 테스트 |
| `npm.cmd run test:preview` | 브라우저 회귀 테스트 |
| `npm.cmd run integration:verify` | 개발 원본 파일 범위 확인 |
| `npm.cmd run integration:typecheck` | 타입 검사. 인접 Ontology의 의존성을 쓴다 |
| `npm.cmd run integration:status` | 원본과 Ontology 비교(같음·복사·충돌) |
| `npm.cmd run integration:prepare` | 검토용 반영 패키지 생성. Ontology 파일은 바뀌지 않는다 |
| `npm.cmd run ux:lint` | 화면 문구가 용어집을 따르는지 검사 |
| `npm.cmd run ux:capture` | 화면을 캡처해 `.cache/ux-captures/`에 저장 |
| `npm.cmd run loop:verify` | 원본 검증을 한 번에 실행. 결과는 `.cache/loop-verify/latest.json` |
| `npm.cmd run loop:verify:os` | 위에 더해 Ontology의 관리장 테스트까지 실행 |

반영 순서와 AI 대화 가져오기는 [OS 연동 개발 안내](os-integration/README.md)에 있다.

## 문서

- [판별 규칙](docs/판별-규칙.md): 자료가 프로젝트·태스크가 되는 규칙과 화면 계산 규칙
- [작업 규칙](AGENTS.md)
- [현재 상태](tasks/current-state.md)
- [UX 검증 항목](tasks/ux-findings.md)
- [UX 루프 운영 절차](docs/runbooks/ux-loop.md)
- [화면 용어집](docs/ux/glossary.md)
- 설계 결정: [ADR-027 관리자 프로젝트 분류 보드](docs/decisions/ADR-027-project-admin-board.md), [ADR-028 검토함과 프로젝트 종료](docs/decisions/ADR-028-review-inbox-project-completion.md)
