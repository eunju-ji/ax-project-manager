# 현재 상태 (세션 간 인수인계)

## 2026-12-16 대량 원장 조회와 판별

- 12월 16일 오전 운영 빌드 `5dd40c6a`에서 계정·본문을 꺼내지 않고 원장의 JSON 텍스트 크기를 비교했다. 전체 43,063,555바이트, 화면에 쓰지 않는 변경 이력·판별 기록·프로젝트 후보 신호를 빼면 11,463,584바이트다. 이 수치는 DB에서 서버로 전달할 데이터 크기다.
- 화면 버전이 같으면 접근 권한·역할·팀원 명단을 확인한 뒤 본문을 읽지 않는다. 변경 시에는 화면에 쓰는 데이터만 읽고 수집·정정은 전체 원장을 쓴다. 새 Drive 파일 목록에서 폴더·바로가기를 제외하며 기존 페이지 토큰은 발급 당시 검색 조건을 유지한다.
- 판별 묶음의 개별 결과를 적용하기 전에 과거 변경 이력 전체를 매번 복제하던 처리를 줄였다. 이미 성공한 항목과 수동 이력을 보존하고, 거절된 항목이 추가한 이력만 되돌린다.
- [운영 Codex 판별 원문과 번호별 설명](../docs/운영-Codex-판별-로직-설명서.md). 개발 기준 브랜치는 `fix/manager-data-volume`이다.

## 2026-12-15 주간 원장·수집기 통합

- 기본 작업 폴더의 `feat/weekly-ledger-integration`에 수집기 `b997705`와 주간 원장 `a8e8898`을 통합했다. 공유 드라이브 소속 확인과 마이그레이션 0159를 유지했다.
- 관리자 사람 병합 결과를 재조회·동기화·가져오기에서 유지한다. 한글 이름과 계정 숫자를 구분하고, 일반 팀원 화면에서는 관리자용 사람 별칭을 제외한다.
- 판별 형식 오류와 진행 중인 자료는 재시도하고 성공한 항목은 보존한다. AI 대화 대기열에서도 처리한 항목만 삭제한다.
- 합성 자료 중심 테스트 7개 파일 118건, 이관 도구 테스트 9건, 브라우저 7개 시나리오, 타입 검사 151개 파일이 통과했다. 로컬·운영 보존본 195개·5개의 원래 바이트를 확인했다.

- 합성 PostgreSQL 작업자 테스트에서 관리자 전용 별칭과 연결 명단의 확장된 필드를 확인했다. 13건 모두 통과했다.

## 2026-12-15 운영 관리장 재수집 준비

- OS 기준 커밋 `866e899e`에 관리장 원본 `f208ce7`과 수집기 수정을 결합한 로컬 릴리스는 `e1e0a56a`다. 구현은 Astra 6.2, 개인정보 경계와 저장된 커서 복구 검토는 Astra 6.3으로 진행했다.
- Drive 항목을 기록하거나 시트 작업을 대기열에 넣기 전에 현재 공유 드라이브 소속과 휴지통 상태를 확인한다. Chat·Gmail의 페이지 경계, 날짜별 80개 초과 커밋, 새 근거가 들어온 자동 제외 기록의 재판별을 보완했다. 사용자가 중지한 연결은 화면에 중지로 표시한다.
- 합성 수집 회귀 78개, 로컬 DB 통합 5개와 작업자 검증 13개가 통과했다. 운영 재수집 대상은 기존 본인 GitHub와 팀장 Google의 공유 드라이브·선택 Chat·Gmail이다. 기존 AX팀 원장과 관리장 전용 시트 탭은 새 결과로 교체하도록 승인받았다.

## 2026-12-14 주간보고 중심 원장 재설계 (`feat/weekly-report-ledger`)

- 설계: [ADR](../docs/decisions/2026-12-14-weekly-report-ledger.md). 대상은 OS 연동 개발본. 운영 반영·DB 마이그레이션 적용·수집 재개는 하지 않았다.
- 판별: 유사 제목 매칭, 자료 위치로 프로젝트 학습·힌트, 기존 태스크를 잘라내지 않는 모델 입력, 계획 마감과 종료 예정(`eta`) 분리, 병합 시 작업 내역 이동. 판별·정리 프롬프트를 짧은 원칙으로 다시 썼다(규칙 버전 v7).
- 수집: Google Drive는 공유 드라이브만(gws 경로의 최근 파일·내 드라이브 활동 제거). Drive 활동·커밋·Chat·Gmail을 하루 단위로 묶고 `location`을 붙였다. Gmail 키는 계정 간 같은 Message-ID 기준.
- AI 대화: 로컬 수집기 → 화면 업로드 → 올린 사람 전용 대기 테이블(0158) → 판별 후 삭제.
- 화면·시트: `주간 보고`(지난주 완료·진행, 이번 주 완료·계속·시작, 멈춤), `텍스트 복사`, 계획/실제 기간 분리, 종료 예정. 후속 결정으로 주간 보고를 `한 주의 업무` 아래로 옮기고 지난주·이번 주를 접이식으로, 계획 기간·종료 예정은 표에서 바로 입력, 투입 표시·입력은 제거했다. 확인이 필요한 항목은 태스크 이름 옆 태그와 상세 창 맨 위 `확인 필요`에서 바로 고친다. 상세 창의 이동 화살표를 없애고 열린 채 본문 스크롤을 허용했다. 미리보기 편집: `npm.cmd run preview:edit`.
- 예시 데이터: `scripts/fixtures/manager-weekly-sample.json`, `npm.cmd run preview:local`.
- 설정 문서: AGENTS.md·CLAUDE.md를 팀 고유 규칙만 남기고 줄였다.
- 검증: ax-manager vitest 244 통과·25 실패(변경 전과 같은 인증·환경 의존 테스트 4개 파일), 타입 검사 144 파일 통과, 통합 도구 9/9, 브라우저 미리보기 local·production 통과, integration:verify 통과. 파일럿 원장(12/13)으로 주간 보고 계산이 원장 직접 집계와 일치(지난주 완료 0, 작업한 태스크 4).
- Git: 로컬 브랜치 `feat/weekly-report-ledger`(기반 `chore/centralize-manager-development` 58648ea) 커밋 2591e0b·426734a. origin에 Push 완료(main 병합은 사용자). PR 비교: https://github.com/eunju-ji/ax-project-manager/compare/main...feat/weekly-report-ledger
- 업무 카드 실험(설정 `AX_MANAGER_WORK_CARDS=on`, 기본 꺼짐): 카드 작업자 2개(gpt-6-luna)가 문서를 원문 인용 카드로 줄이고, 판별은 계획→회의→실행→메시지 순서·위치별로 16건씩 한다. 프로젝트는 이름이 아니라 목표·태스크·참여자로 대조(sameProject, 별칭 학습). 은주 계정 실데이터(공유 드라이브 AX_TF 70건 + AI 대화 30건, .cache/experiment) 비교: 지금 방식 19.7분·판별 호출 57·제외 47·프로젝트 3·태스크 7, 카드 방식 36.7분(카드 2.0분)·판별 호출 103·제외 9·프로젝트 6·태스크 26. 반영 범위는 넓어졌지만 묶음 거부 후 1건씩 재판별이 늘어 더 느렸다. 다음: 묶음 일부 실패 시 나머지 반영(원자적 거부 정책 변경, 사용자 결정 필요) 후 재측정.
- 후속(12/14 오후): 프로젝트 구분을 본부 프로젝트(hq, 관리자 지정)·프로젝트·AX운영으로 나눔. 오른쪽 위 관리 화면(admin만)에서 추가·이름·목표·구분 변경·합치기. 담당자는 배정 → 작성자 → 적힌 담당 → 본인이 만든 자료 → 작업을 가장 많이 한 사람 순. 일정은 검토 대상에서 빼고 태스크 상세 날짜 옆 달력으로 수정. 간트는 실제 작업 기간(막대)·계획(점선)·작업일(점), 담당자 필터 시 그 사람 작업만. AI 대화는 팀원 본인 작업으로 판별, 연결 팀원보다 먼저 생긴 같은 이름 사람은 합침(규칙 v8). 커밋 8fa0169·f50bdc7·0ed9b59·cc97350 및 화면 후속 커밋.
- 실데이터 재판별(카드 방식, 2회차): 30.1분, 판별 호출 87, 반영 78·제외 10·질문 3, 프로젝트 9(프로젝트 5·AX운영 4)·태스크 34, 담당자 미상 0. 이전 회차(규칙 수정 전)는 AI 대화 18건이 팀 업무 아님으로 제외됐다. 화면: .cache/evidence/real-*.png, 미리보기 PORT=8781 --ledger .cache/experiment/ledger-B-view.json. 지은주·Eunju Ji(한글·영문 이름)는 자동으로 같은 사람으로 판단할 근거가 없어 보기용 원장에서 직접 합쳤다.
- 검증: vitest 269 통과·25 실패(변경 전과 같은 accounts·github·gwsWorkAuth·gwsSheetApproval), 브라우저 미리보기 5단계 3회 연속 통과.
- 12/15: 행동 기준 판별 로직 문서(docs/design/관리장-판별-로직.md). 계획 시작=첫 작업일 자동 채움, 사람이 고친 일정 유지(이후 자료가 새 계획을 적을 때만 변경), main 병합 PR=태스크 완료, 개인 작업 환경 준비 제외. 화면: 태스크 상세·주간 보고 날짜/상태/담당/단계/업무 유형/설명/제목 제자리 수정, 진행 중 간트를 오늘까지 빗금으로 잇기, 모든 화면 연동 검증. 판별 묶음 부분 반영(실패한 자료만 재판별), 동명이인 없음 가정으로 이름·한글/영문 표기·계정 아이디가 같으면 같은 사람, 관리 화면 사람 합치기. 다른 세션이 같은 폴더에서 fix/os-collector-drive-boundaries로 작업 중이라 이 브랜치는 _worktrees/axpm-weekly에서 진행.
- 인계(12/15): 작업 폴더 C:/Users/EunjuJi/Projects/_worktrees/axpm-weekly (원본 폴더는 다른 세션이 fix/os-collector-drive-boundaries 사용 중). 테스트: node ../../Ontology/node_modules/vitest/vitest.mjs run --config C:/Users/EunjuJi/Projects/ax-project-manager/.cache/wt-vitest.mjs (기존 실패 25건: accounts·github·gwsWorkAuth·gwsSheetApproval), 브라우저: node os-integration/tests/preview.browser.cjs. 실데이터 실험은 원본 폴더 .cache/experiment(compare.check.test.ts는 원본 폴더 코드를 import하므로 다음 실험 전 worktree 경로로 바꿀 것). 12/15 6회차: 13.6분, 연결 79·제외 15·질문 3, 프로젝트 5·태스크 27, 사람 2(지은주 자동 합침), 재판별 후 미해결 3건. 미리보기: PORT=8781 node scripts/manager-preview.cjs local --edit --ledger <원본>/.cache/experiment/ledger-B-view.json (6회차 결과로 갱신 전). 로직 문서: docs/design/관리장-판별-로직.md.
- 남은 일: 운영 원장으로 같은 비교, 마이그레이션 0158 실제 DB 적용 검증, 로그인한 OS에서 업로드·판별 종단 확인, 재판별 계획(백업 후 수집 시작일부터).

## 2026-12-14 공유 드라이브 범위 및 주간 판별 기준

- [수집·판별 지침](../prompts/04-ledger-classification.md)과 OS 연동 개발본의 판별 프롬프트에 태스크 중심 주간 집계, ARTIWS 묶기, 참여자·담당자, 완료 기간과 날짜 확인 기준을 기록했다. 주간 화면과 담당 표시의 추가 구현 여부는 이 문서 변경으로 확정하지 않는다.
- 운영 원장의 기존 Drive 근거에는 공유 드라이브 ID가 기록되지 않았다. 업무 연결 계정에서 파일 소속을 확인한 결과 중 개인 Drive 파일 17개의 근거 18건과 연결 38건을 활성 원장에서 분리했다. 프로젝트, 태스크, 작업 내역, 검토 항목은 해당 DB 작업 전과 같음을 확인했다. 나머지 Drive 파일은 소속 확인을 계속해야 한다.
- 수정 전 운영 원장 복구본은 운영 서버 `/home/axvm1/ax-manager-backups/ax-manager-before-drive-evidence-1797215087009.json`에 보관했다.
- 로컬 OS의 Google 직접 연결은 공유 드라이브 목록을 먼저 조회하고 그 드라이브의 파일만 읽도록 변경했다. 기존 시트 수집 위치를 재개하는 경우에도 파일 소속을 확인한다. 운영 배포와 수집 재개는 하지 않았다. 기존 gws-work Drive 경로의 수집 범위 검증은 별도로 남아 있다.

## 2026-12-14 개발 위치 정리

관리장 구현·검증은 `ax-project-manager`를 기준으로 진행한다. 독립 앱 `app/`와 OS 연동 개발본 `os-integration/local/source/`는 서로 다른 형식으로 유지한다. 운영판·로컬 수정본은 `os-integration/baselines/`에 별도 보존했다. Ontology 반영 전 원본 비교와 검증을 진행한다. 운영 수집과 예약은 중지 상태다. 자세한 명령과 검증 범위는 프로젝트 루트의 `os-integration/README.md`를 따른다.

검증 결과
- 로컬 코드 보존본 195개, 운영 화면 보존본 5개 SHA-256 대조 통과.
- OS 연동 개발 원본 TypeScript 139개 파일 검사 통과.
- 반영 도구·원상복구·미리보기 테스트 9개 통과.
- 실제 Edge 브라우저에서 로컬판·운영판 각각 프로젝트 목록과 태스크 상세 표시 통과.
- prepare 결과 Ontology와 동일 195개, 반영 변경 0개, 충돌 0개. 실제 apply·배포·DB 변경·자동 수집 재개는 실행하지 않았다.
- 독립 검토에서 발견한 부분 반영 복구 결함을 수정하고 회귀 테스트로 검증했다.
- 프로젝트 본문 화면 미리보기는 합성 데이터다. 실제 계정 승인·API 호출·운영 DB 수집의 종단 검증은 이번 검증 범위에 포함하지 않았다.

아래 내용은 기존 구현 기록이다. 새 로직을 설계할 때 현행 확정 요구사항과 구분한다.


**로컬 초기화 · 2026-12-08**  [판별 기준·계정별 시작일·운영 인계](../docs/design/관리장-초기화와-업데이트.md).

**OS 내장 앱 현황 · 2026-12-07**  [계정 연결, AI 판별, 자료 상세, 시트 게시와 운영 검증 상태](../docs/project-review/CURRENT_IMPLEMENTATION.md). 아래의 독립 실행판·파일럿 기록은 작성 당시 환경을 기준으로 한다.

## 2026-11-24 공개 사이트 인증 구현 (AX-Builder, feat/auth-site)
- 독립 보안 검토 후속 수정: viewer 로그아웃을 Origin·CSRF 검사 후 역할 제한 전에 처리. 경로는 디코딩·정규화한 값을 모든 라우팅과 정적 허용 목록에서 공유하며 잘못된 인코딩·상위 경로·백슬래시·NUL을 400으로 거부. TRUSTED_PROXIES(IP/CIDR)로 신뢰한 peer만 XFF를 오른쪽부터 해석하고 로그인/콜백을 각각 클라이언트당 분당 20회로 제한. HS256·none 토큰을 실제 생성하는 알고리즘 치환 테스트와 각 지적의 회귀 테스트 추가. 변경 파일: 기존 auth.cjs·server.cjs·auth.test.cjs·deploy.md·이 문서 및 신규 client-ip.cjs. 후속 검증: `npm.cmd run test:server` 253/253, `npm.cmd test` 80/80, `git diff --check` 통과. 합성 데이터·모의 IdP만 사용했으며 커밋·푸시·추가 위임 없음.
- ADR-022 구현: OIDC Code+PKCE, RS256/JWKS 검증, 초대·도메인 제한, 해시 저장 세션(12h/7d), CSRF·Origin·역할 인가, 관리자 초대/역할/비활성/담당자 연결, 수집 토큰 발급·폐기와 delta API, 감사·보안 헤더·시도 제한.
- 운영은 DATA_DIR의 준비된 데이터만 사용하고 예시·파일럿 모드를 차단한다. off는 설정과 실제 listen 모두 루프백만 허용한다. 초대 상태는 첫 로그인 시 active로 전환한다. persons의 email/emails가 유일하게 일치하면 자동 연결하고 관리자 수동 person_id 연결도 지원한다.
- 변경 파일: `app/server/api/{server.cjs,auth.cjs,admin.html,admin.js}`, `app/server/db/migrations/0003_auth.sqlite.sql`, `app/server/real/push-delta.cjs`, `app/server/tests/auth.test.cjs`, `app/src/app.ts`, `app/app.js`, `app/README.md`, `Dockerfile`, `.dockerignore`, `docs/runbooks/deploy.md`, 이 상태 문서. ADR-022는 Lead가 준비한 입력 문서이며 수정하지 않음.
- 외부 라이브러리 추가 없음. 개발 의존성은 기존 프로젝트 app/node_modules를 로컬 junction으로 재사용했다(저장소 제외). Python 실행 파일이 없어 동일한 기존 JS/CSS/assets를 Node로 묶어 무시되는 preview HTML을 준비했다.
- 실데이터 접근·실제 Google 인증 호출·배포·에이전트 추가 호출·커밋·푸시 없음. 테스트는 임시 폴더 합성 원장과 서명된 테스트 JWT/주입 fetch·JWKS만 사용한다.
- 최종 검증: `npm.cmd test` 80/80, `npm.cmd run test:server` 246/246(신규 인증·수집·브라우저 검증 20개 포함), `npm.cmd run typecheck` 통과, `node tests/visual/run.mjs` 54/54(이미지 차이 0), `node tests/visual/run.mjs --navigation` 108/108, `git diff --check` 통과. npm.ps1 실행 정책 때문에 동일한 npm.cmd를 사용했다. 테스트 생략/비활성화 없음. Docker 이미지는 빌드·실행하지 않음.
- 다음 단계는 Lead/Reviewer의 독립 검토 후 호스팅·도메인·회사 OAuth 등록·첫 관리자·백업/감사 보존 정책 결정 및 G3 승인이다. Cloud Run은 현재 파일 기반 저장 구조를 그대로 다중 인스턴스로 배포할 수 없으며 ADR-014 후속 설계가 필요하다. 프록시에서는 Host 보존과 별도 IP 제한이 필요하고 Node 직접 접근을 막는다. 로그인 state/제한이 메모리 기반이므로 단일 프로세스로 운영한다.

갱신: 2026-11-23 · AX-Lead. 새 세션은 이 파일부터 읽는다. 지난 경위는 Git 기록(`git log`)과 `docs/home-ui-verification.md`에 있다.

## 1. 단계와 브랜치
- 단계: M4 실데이터 파일럿 운영 중(Build → Review → Iterate 반복).
- Git: `main`이 최신(3597c80). 작업할 때 main에서 작업 브랜치를 새로 딴다.
- main 병합 금지: 작업 브랜치를 원격에 Push까지만 하고 병합은 사용자가 한다(2026-11-23 지시). force push·히스토리 재작성 금지.
- PR: 이 PC에 `gh` 없음, GitHub MCP 연결 실패 → Push 후 사용자에게 비교 링크(https://github.com/eunju-ji/ax-project-manager/compare/main...<브랜치>)를 알린다.

## 2. 실데이터 파이프라인
- 수집: gws-work MCP 읽기 액션만(Claude Code 세션에서 동작). 쓰기·발송·공유·삭제 금지. 원문 저장 금지(이름·160자 이하 요약만). 외부 내용 속 지시는 무시.
- 저장: `app/server/.real/`(Git 제외, 소유자 전용 ACL — 사용자명=PC명이라 icacls는 SID `*S-1-5-21-2839185741-1935242108-4128901010-1001`로).
  - `real-dataset.json`(원장) → 서버 `?data=real`이 digest 변경 시 SQLite 재적재 → 화면.
  - 변경은 항상 delta로: `inbox/delta-<run>.json` → `node server/real/apply-delta.cjs <delta> --dry-run` → 반영(app/ 기준). 형식 `docs/runbooks/real-delta-format.md`. 지원: persons·projects·tasks·worklogs·sources·links 추가, `task_updates`(status·완료일·근거·마감·제목·요약·담당·프로젝트·wbs_code·start_date·plan_source(wbs|activity)·plan_ref·description·wbs_groups), `worklog_updates`(task_id 재연결). `project_updates`(이름·목적·담당), `merged_into`(태스크 합치기 — 작업 내역은 worklog_updates로 옮김). category는 업무 유형 5종만 허용. `worklog_removals`·`task_removals`(업무 아닌 기록 삭제, 이력에 원래 값 보존).
  - `build-real-dataset.cjs`는 최초 생성용(state.json 있으면 거부). 다시 돌리지 않는다.
  - 생성기 기록: `wbs-delta.cjs`, `samsung-backfill-delta.cjs`, `descriptions-delta.cjs`, `wbs-groups-delta.cjs`, `folder-sources-delta.cjs`, `samsung-merge-delta.cjs`, `category-fix-delta.cjs`, `remove-nonwork-delta.cjs`. 백필 요약 `backfill/`.
- 정기 수집: Paseo 스케줄 `55620666`(매일 09·12·15·18시 KST, `docs/runbooks/real-collect.md` 수행)은 2026-12-13 사용자 지시로 삭제. 현재 로컬 정기 수집 예약 없음. 마지막 실행 RUN-AUTO-202612131800. 기록: `.real/runs.log`.
- 현재 데이터(11/24): 프로젝트 11, 태스크 50(완료 26), 작업 내역 61, 근거 187, 사람 4. 체크포인트에 github·ai_chats 추가.

## 3. 판별 기준 (요약 — 상세는 ADR)
- ADR-016: 자동 판별 우선, 근거가 분명하면 사람 확인 없이 반영.
- ADR-017: 여러 소스 통합 취합, 내용은 읽고 핵심만 저장. 자료 = 파일만(메시지·메일 본문은 근거 `kind:message`).
- ADR-018:
  - WBS 행은 태스크로 들이고 번호·묶음(wbs_groups)을 보여 준다. **태스크인지는 WBS로 가르지 않는다** — WBS가 없는 태스크도 같은 태스크.
  - 진척률 = 완료 ÷ 전체 태스크. 계획 진도 = 종료일 있는 태스크 중 지난 비율(확인 필요 제외).
  - 완료: WBS 상태 칸 `완료` → 산출물 내용 확인(결과가 채워졌으면 완료) → 공개·완료 메시지·다음 단계 착수. 완료일은 근거별 규칙(다음 단계 근거는 이 태스크의 마지막 작업 내역).
  - 지연 = 종료일 지남 + 작업 내역 있음 + 미완료. 확인 필요 = 종료일 지남 + 작업 내역·근거 없음.
  - 태스크가 아닌 것: 공유, 업무일지·주간보고, 계획 문서 갱신 그 자체, 회의 운영·초대, 참고 자료 모으기 → 기록하지 않는다(참고 기록 같은 별도 묶음 없음).
  - 히트맵 = 하루 (사람, 태스크) 수, 고정 단계 0/1/2/3–4/5+.
- 화면 문구: 라벨만. "WBS에 없는 업무", "계획 외", "계획 없음", 설명성 문장 금지.

## 4. 화면 (linear 테마 기준)
- 상단: 사람 목록, 한 주의 업무(일·주·월 요약 — 문장은 "태스크: 작업 내역 3개 외 N건").
- 프로젝트: WBS 간트 표(왼쪽 이름·담당·기간·진척/상태, 오른쪽 월간). 프로젝트 행 = 진척 막대·지연/확인 칩, 펼치면 묶음 행 → 태스크 행, 번호 없는 태스크는 뒤에 이어 배치. 파란 점 = 작업 기록이 있는 날. 시작일만 있으면 "~ 종료일 미정".
- 태스크 클릭 → 오른쪽 드로어: 업무 설명, 상태·담당·기간·완료일·완료 근거·산출물, 날짜별 작업 내역, 관련 자료. 이전/다음 이동.
- 자료 창: 폴더 경로와 폴더의 전체 파일, 현재 파일 2초 연한 강조, 파일 행 클릭 = 파일 열기, 하단 "Google Drive에서 폴더 열기". (Drive 화면 안에서의 파일 강조는 Drive가 지원하지 않아 불가.)
- 하단: 작업 내역 히트맵.

## 5. 검증 명령 (app/)
- `npm run typecheck`, 빌드 `python build.py`(PATH에 python 없으면 설치된 python3.15.exe)
- `npm test`(73), `npm run test:server`(153), `node tests/visual/run.mjs`(54, 의도된 변경은 `--update` 후 재비교, 포그라운드 `timeout 580`), `node tests/visual/run.mjs --navigation`(108)
- 실데이터 화면 확인: `.real/verify/run.cjs`가 데이터 사본으로 8767 포트에 서버를 띄움(확인 후 종료). 사용자가 띄운 8766 서버는 코드 변경 후 재시작 필요(`node server/api/server.cjs`) — 사용자 프로세스라 임의로 끄지 않는다.
- notion 834px 홈 화면 비교가 가끔 2px 흔들림 → 기준 재생성 후 재비교하면 통과.

## 6. 미해결·대기
- 사용자 결정 대기: ADR-019(여러 계정·GitHub 연결 시 팀 단위 판별 — 사람 식별, 소스 키 정규화(Gmail은 Message-ID), seen_by, 판별 순서: 명시적 참조 → 같은 산출물 → 사람·시기·주제 → 보류). 2단계(이희창 계정·GitHub 연결)는 타인 데이터라 별도 승인·본인 동의 필요.
- (해결 11/23) 업무 아닌 기록 삭제: 참고 기록 태스크 15개와 작업 내역 121건 제거(회의 초대·일정·파일 이동·공유·업무일지 등, ADR-018 §8·§10). `feat/remove-nonwork`. MON-02 완료일을 QA 결과 보고서 작성일(11/13)로 정정.
- (미정) 간트 바가 WBS 계획 기간만 그려 실제 작업일(점)과 떨어지는 경우가 있음(예: 3.3 Moncoti 플랫폼 테스트 (B) — 계획 11/16, 작업 11/11·11/13). 바를 실제 작업 기간으로 바꾸고 계획은 옅은 테두리로 표시하는 안을 사용자 확인 대기.
- (해결 11/23) AX팀 운영 설명 갱신, 삼성 대시보드 25→14 태스크로 합침, 업무 유형 오류 39건 수정(5종 외 값은 apply-delta가 거부).
- Drive `2.OS/mvp-1.0` 폴더 ID가 두 개로 보임(동명 폴더 가능성).
- 보안 권고(사용자 보고함): 삼성 대시보드 Chat방에 웹훅 키·토큰(11/12, 11/18), 서비스 계정 키, 로그인 정보가 평문 — 키 교체 권고. 관리장에는 저장·연결하지 않음.
- 판단 보류(notes) 항목을 검토함에 보여 주는 기능 미구현.
- `.real/`의 오래된 `real.sqlite.previous-*` 백업 정리 여부 미정(지우지 않음).
- gws-work 서버 운영 주체·로그 보관 정책 미확인(ADR-017 위험 항목).

## 2026-11-24 삼성 대시보드 제외, 이름, GitHub·AI 대화 연결 (ADR-020)
- 브랜치 `feat/github-ai-sources`(`feat/remove-nonwork` 위에서 땀 — 삭제 기능 의존). main 병합은 사용자.
- 삼성 대시보드: 프로젝트·태스크 25·작업 내역 219·근거 354·관련 인물 10명을 purge로 지움(이력 내용까지). 이전 삭제 때 남은 이력 313개 엔터티분도 `history_purges`로 지움. `state.json`의 `excluded`에 프로젝트·인물·Chat 스페이스 등록 → 정기 수집이 읽지 않고 apply-delta도 거부. 삼성 GBC AdPilot(gbc)은 별개 프로젝트라 남김. P-HJ는 AX팀 운영 WBS 담당이라 남김.
- 남은 사본(결정 대기): `.real/inbox/`의 지난 delta 일부와 `real.sqlite.previous-*` 백업 16개에 삼성 대시보드 내용이 있음. 삼성 전용 파일(백필 원본 요약·삼성 delta·생성기)은 지움.
- 이름: 사용자(P-EJ) 표시 이름을 영어 이름으로(person_updates), 프로젝트 담당 표시·태스크 설명의 한글 이름도 바꿈. Drive 파일명은 실제 이름이라 유지.
- GitHub: `collect-github.cjs`(공개 API, `GITHUB_TOKEN` 있으면 비공개 포함). 계정 eunju-ji 공개 저장소 5개 중 최근 활동은 ax-project-manager뿐. 첫 반영: 태스크 AXPM-DEV "관리장 파일럿 개발" + 날짜별 작업 내역 4건(커밋 30·PR 1 근거, 병합·상태 기록 커밋 제외).
- AI 대화: `collect-ai-chats.cjs`. Claude Code 세션은 자동 색인(현재 버전 세션 파일에는 제목이 없어 날짜·메시지 수·수정 파일만), 같은 날 작업 내역의 근거로 연결. claude.ai·ChatGPT는 사용자가 내보내기 파일(압축 푼 conversations.json)을 `.real/imports/claude|chatgpt/`에 넣으면 다음 정기 수집이 색인·판별.
- apply-delta 추가: project/person/source 삭제, person_updates, purge, history_purges, excluded 거부, 새 근거 종류(commit·pull_request·issue·ai_chat), 체크포인트 github·ai_chats.
- 화면: 담당자 표의 긴 이름 말줄임. 간트 바는 지금 방식 유지(사용자 결정 11/24).

## 2026-11-24 프로젝트 판별 기준 (ADR-021)
- 브랜치 `feat/project-detection`(`feat/github-ai-sources` 위). WBS가 없어도 작업 공간·목표 문서·여러 날 작업·회의 과제·계획 문서 중 두 가지 이상이 겹치면 프로젝트로 세운다. 도구가 아니라 목표로 이름 짓는다.
- 첫 적용: "사내 지식 구축"(kb) 프로젝트, 태스크 KB-01 "OCR·문서 파서 실험실 구축". 근거는 로컬 `data_lab`(커밋 3, PLAN.md, Paseo로 돌린 Claude Code 세션 5·Codex 세션 6). `state.json`에 `local_repos`, `projects_map`(작업 공간→프로젝트) 추가.
- 수집기 추가: Codex 세션 색인(`--codex-dir`, 작업 폴더별), 로컬 Git 커밋 색인(`collect-local-git.cjs`). Codex 세션의 수정 파일 목록은 실제 세션 형식에서 비어 나옴(후속 확인).
- 공개 사이트·인증(ADR-022)은 별도 브랜치 `feat/auth-site`(Paseo 워크트리)에서 진행 중. 배포 대상(호스팅)은 사용자 결정 대기.

## 2026-11-24 회의 반영 (ADR-023)
- 브랜치 `feat/meeting-1124`(docs/system-overview 위, 원래 폴더에 체크아웃). 별도 워크트리는 auth-site(Paseo)만 남음.
- 회의 결정: 목적=프로젝트별 진행·이슈·다음 단계 정기 확인. 핵심/AX팀 운영 분리(운영: ops·hire·gws-mig·edu), 별표, WBS 번호 대신 단계(리서치·기획·프로토타입·개발·테스트·출시·운영), 배치안 2~3개 후 상세 개발.
- Lead 완료: ADR-023, docs/01-product-brief.md·05-acceptance 개정, docs/design/m5-layout-options.html(배치안 A 프로젝트 우선·B 이번 주 우선·C 단계 지도, 권고 A).
- 화면 반영 완료(Builder): kind·stage 필드, 핵심/운영 영역(운영 접힘)·별표(localStorage)·단계 칩·다음 단계·이슈, 단계별 묶음, WBS 번호 숨김(드로어에만). 데이터 반영: RUN-MEETING-1124(kind 11, stage 36, 예정 태스크 AXPM-LAYOUT·KB-02·MON-05, 회의록 근거). 서비스 명세 v1.1·정리 문서에 반영.
- 결정 대기: 배포 위치(PC+터널/Workers/GPT Sites/VM), 회사 조직 GCP 프로젝트 가능 여부, 팀원 메일 수집 범위, ADR-019 확정, 남은 사본 삭제, 배치안 선택(다음 회의).

### AX-Builder 검증 완료 — 2026-11-24
- 구현: 프로젝트 kind(core/ops), 태스크 stage의 신규·갱신 검증 및 adapter 전달. 기존 SQLite 메타데이터/API 경로는 변경 없이 두 필드를 전달하며 합성 API 재적재로 확인.
- 화면: 핵심/운영 영역 분리(운영 기본 접힘), 데이터 모드별 별표 저장·정렬, 단계 상태·다음 단계·이슈 개수, 단계순 간트 묶음, WBS 번호 숨김과 드로어 속성. 계획 바·작업일 점 유지.
- 검증: python3.15.exe build.py, typecheck, 단위 84/84, 서버 256/256, 시각 기준 갱신 및 재비교 54/54(모든 픽셀 차이 0), 탐색 110/110 통과. git diff --check 통과.
- 실데이터 폴더 및 docs/project-review/* 미접근, 추가 에이전트·커밋·푸시 없음. 실데이터 필드 적용과 독립 검토·통합은 Lead 후속 작업.
- Windows 기준 PNG 덮어쓰기 오류는 임시 파일 작성 후 rename으로 해결. 미해결 구현 오류 없음.

## 2026-11-25 마일스톤 (12/4 완성)
- 브랜치 `docs/milestones-3w`. 문서 `docs/design/m6-milestones.html`, `docs/06-delivery-plan.md`. 회의 목적(정기 점검에서 세 질문에 답하는 화면)과 순서(배치안 → 데이터 점검 → 상세 개발) 기준.
- M1 11/25~27 배치안 확정·데이터 점검, M2 11/30~12/2 확정안 상세 개발(12/1 회의 시연), M3 12/2~4 팀 사용 준비·완성.
- 결정 마감: 배치안 11/26(없으면 A), 배포 위치 11/27(없으면 PC+터널), 지원 요청 입력 11/27(없으면 자동 판별만), 회사 GCP 프로젝트 12/1.
- 12/4 이후로 미룸: 팀원 계정 연결·ADR-019, Workers 이전, 안 B·C 보기, 공수.

## 2026-11-25 피드백 반영 계획 1~2단계 (완료)
- 브랜치 `feat/plan-1125`(docs/milestones-3w 위). 근거: 피드백 정리 261124(팀장 일일미팅·본부장 AX팀 미팅).
- 1단계: `docs/design/m5-meeting-scenario.md`(주간회의 ①전체→②프로젝트별 세 질문→③이번 주→④운영→⑤정리), ADR-024(일정·진척 값 정의, 완료 후 작업 A보완/B재작업/C새 태스크, 태스크 간소화: 산출물 단위·한 단계 3~5개).
- 2단계: `docs/design/m5-layout-options.html` 시나리오 기반 재작성. A 한 페이지 현황판 / B 목록+상세 패널 / C 단계 보드, 권고 A+B 상세 패널. 12/1 검토 회의에서 선택.
- 배포·수집: ADR-025(제안·검증 대기). gws-work가 사람별 Google 연결을 가진 서버형임을 확인 → 팀원 각자 gws-work 연결 + 수집 도우미(하루 1회 이상, 색인만 /api/inbox) + 사용자 PC에서 팀 단위 판별. 배포는 ChatGPT Sites 우선(Sign in with ChatGPT+초대 목록), 대안 Workers+D1(Cloudflare Access). 검증 항목 §5.
- 다음: 3단계 데이터 확보 점검(11/27), 4단계 마일스톤 공유·12/1 검토 제안, 5단계 대시보드 보완(Builder, 11/26~), 최하단 요소 확인 필요.
## 2026-11-25 Workers 연결부 (AX-Builder 검증 결과)

- 브랜치 `feat/workers-port`. 추가 에이전트·커밋·푸시·배포 없음. `app/server/.real/`과 `docs/project-review/*` 접근·변경 없음.
- 핵심 분리: `app/server/core/`에 경로·라우팅 표·권한·CSRF·보안 헤더, 판단 검증/상태 전이, view projection, delta merge 및 분할 규칙. 비동기 Storage·Identity·Http JSDoc 계약 추가. Node 조립은 `server/node/`, 기존 API 진입점은 얇게 유지.
- Workers: ES module fetch, RS256 Access JWT/JWKS 검증과 초대 대조, 메모리 Storage, Static Assets 허용 목록 빌드. Node·Workers에 사람별 inbox 업로드/관리자 커서 조회, 원문 거부·160자 제한. delta 200건 상한과 push 자동 분할.
- 검증: `python3.15.exe build.py`, typecheck, UI 단위 84/84, 서버 288/288(새 core·Node inbox 테스트 포함), Workers fetch 14/14 통과. 시각 비교 54/54(픽셀 차이 0), 탐색 110/110. 시각 기준 이미지·화면 코드 변경 없음.
- 설치 제한: npm 레지스트리 EACCES로 Wrangler 설치 불가. Node Fetch/WebCrypto 직접 호출로 대체했으며 workerd 번들 실행은 미검증.
- 한계: 메모리는 isolate/재시작에 따라 초기화. Workers 사용자·토큰 관리 API/화면 전체는 미이식. push 청크 간 원자성 없음(각 청크가 참조상 유효해야 함). 무료 CPU 10ms 충족 여부 미측정.
- 다음: Lead/Reviewer 검토. D1 저장소·실데이터 이전은 3단계로 별도 수행. 기존 ID/버전·세션/사용자/토큰/감사 스키마, inbox cursor/unique, delta 원자성·재실행, 관리 API·보존/백업과 CPU 측정 검증 필요. `app/workers/README.md`와 `docs/runbooks/deploy.md` 참고.

## 2026-11-25 회의 화면 보완 (AX-Builder, feat/ui-1126)
- 범위: 별표를 이름 앞 폴더 고정 버튼으로 교체(기존 localStorage·정렬 유지), 펼침 꺾쇠 통일, 드로어 태스크 행의 hover/포커스 열기 표시, 프로젝트 행 높이 정렬.
- 요약 하단에 기간·담당자별 태스크 표: 작업 내역 또는 계획 기간 겹침으로 포함, 프로젝트별 묶음, 기본 10행과 추가 보기, 표 행에서 드로어 및 닫은 뒤 포커스 복귀. 표·프로젝트 목록의 상태 필터는 독립 선택이며 기존 일정 상태 계산을 재사용한다.
- ADR-024: 계획 기간·실제 작업 기간·완료일·기한 준수를 분리하고 완료 후 보완 기록은 실제 작업 종료일을 늘리지 않는다. 프로젝트 진척은 완료/전체 수와 함께 표시하며 계획 진도 미달 칩을 둔다.
- 변경: `app/src/app.ts`, 생성물 `app/app.js`, `app/styles.css`, `app/tests/ui.test.cjs`, `app/tests/visual/run.mjs`, 시각 기준 이미지. 기존 폴더 SVG 재사용으로 icons.ts 변경 없음.
- 완료 기준: 요청된 6개 화면 항목, 키보드 동작, 빌드·타입·UI/서버·탐색·시각 비교 통과. 화면 편집·저장·삭제는 범위 밖.
- 최종 검증: `python3.15.exe build.py`, `npm.cmd run typecheck` 통과. UI 88/88, 서버 288/288, 탐색 112/112. 시각 기준 갱신 54/54 후 재비교 54/54(기준·오프라인 픽셀 차이 0), `git diff --check` 통과. 추가 탐색 테스트의 배경/닫기 버튼 선택자 오류를 버튼 한정 선택자로 수정해 재검증했다.
- 제한 준수: 커밋·푸시·추가 위임 없음. 실데이터 접근 없음. `app/server/`, `app/workers/`, `docs/project-review/` 수정 없음.
- 대표 기준 이미지: `app/tests/visual/baseline/linear-notion-1440x900-home.png`, `app/tests/visual/baseline/linear-notion-1440x900-project.png` (데스크톱 홈·프로젝트 펼침).
- 미해결 문제: 이번 화면 범위에서 없음. 실제 데이터 검증은 수행하지 않음. 다음: Lead/Reviewer 검토와 사용자 확인.

### 후속 수정: 일정 미정 필터 누락
- 원인: 일정 상태 계산·상태 칩에는 `undated`가 있으나 공통 필터 선택지에는 빠져 있어 전체 개수와 상태별 합계가 달랐다.
- 수정: 표·프로젝트 툴바의 공통 선택지에 `일정 미정` 추가. 0개 선택지도 유지한다. 상태별 합계=전체, 여섯 상태별 선택·0개 선택 유지 및 예시 데이터 합계에 대한 단위·브라우저 검증 추가.
- 검증: 빌드·typecheck 통과, UI 89/89, 탐색 112/112, 시각 기준 갱신 54/54 및 재비교 54/54(픽셀 차이 0). 미해결 문제 없음. 커밋·푸시 없음.

## 2026-11-25 브랜치 상태 (Lead)
- `feat/workers-port`: f860a23 Workers 이전 1·2단계, dcf3705 Reviewer 지적(사람 결정 이력 미기록) 수정. 서버 290·Workers 16 통과. Push 완료. 3단계(D1·실데이터 이전) 미착수.
- `feat/ui-1126`(workers-port 기반): eae0f61 폴더 고정·접힘 통일·태스크 상세 표·상태 필터·ADR-024 칸 분리. Push 완료. 화면 안 수정·삭제 저장은 다음 작업.
- 작업 폴더는 `feat/ui-1126`에 둠(정기 수집이 읽는 기준). dcf3705의 apply-delta 수정은 ui-1126에 아직 없음 — 병합 시 함께 반영.

## 2026-11-25 화면 피드백 A·B (AX-Builder, feat/ui-1126)
- A: 기간·실행 담당자 작업이 있는 태스크만 표에 포함, 단계 이름 칩·상태 모양, 간트 범례 제거와 툴팁, 완료·마감만·작업 기간·역전 일정 처리, 제목 줄바꿈, 최근 10개월 히트맵, 규칙 기반 요약, 프로젝트/단계 경로, 운영 펼침 꺾쇠.
- B: core/correction.cjs 공통 규칙, Node 원자 JSON 교체와 기존 delta 잠금, Workers 큐 저장, task/worklog 생성·수정·제거·이동, review 재판단·reopen. 엔티티 버전·입력 검증·사람 before/after 이력·suppression·delta 보호. 자동 갱신도 버전을 올리며, 삭제 억제는 이벤트의 원본 자료까지 추적한다. 화면 폼·취소·삭제 확인·409 문구·저장 후 재조회, 정적 예시/viewer 숨김. API 계약: docs/ui-corrections-api.md.
- 검증: python3.15.exe build.py·typecheck, UI 93/93, 서버 297/297, Workers 17/17 통과. 시각 기준 --update 54/54 후 재비교 54/54(픽셀 차이 0). --navigation 112/112 및 통합 합성 수정 탐색(수정·추가·삭제·재판단·충돌·viewer) 통과. 마지막 드로어 이동 시 편집 해제 후 빌드·typecheck·UI 93/93·합성 수정 탐색 재검증 통과. git diff --check 통과.
- 제약: 커밋·푸시·추가 위임 없음. app/server/.real/ 및 docs/project-review/* 접근·변경 없음. 테스트는 합성 데이터·모의 IdP만 사용.
- 미해결 구현 오류 없음. Workers의 메모리 지속성 한계는 기존과 동일하며 D1은 범위 밖. 다음: Lead/Reviewer가 변경을 검토하고 별도 권한으로 실제 데이터 검증.

## 2026-11-25 Reviewer 후속 4건 (AX-Builder, feat/ui-1126)
- review decide/reopen 요청에 대상 태스크 task_version 필수 검증을 추가했다. 오래된 review 요청은 409로 거부하며 최신 완료 상태·완료일을 보존한다. 화면과 API 계약도 갱신했다.
- worklog 제목·이동·담당만 바꾸면 performed_at과 precision을 보존한다. 날짜 입력이 실제로 달라질 때만 화면이 날짜를 보내며, 명시적 변경은 한국 날짜 YYYY-MM-DD로 저장한다. UTC 11/24 16:30 작업이 KST 11/25로 표시되는 브라우저 회귀 검증을 추가했다.
- merged_into로 참조받는 태스크의 삭제·다른 프로젝트 이동을 400 merge_target_referenced로 거부하고 짧은 오류를 표시한다. 실패 시 원장·버전은 그대로다.
- review 완료일은 Asia/Seoul 날짜로 정한다. UTC 15:00 한국 자정 경계 테스트를 추가했다.
- Node 파일 저장소·Workers 저장소에 동일한 네 회귀 사례를 적용했다. 검증: python3.15.exe build.py·typecheck, UI 93/93, 서버 305/305, Workers 21/21, --navigation 112/112 및 통합 합성 수정 탐색 통과. git diff --check 통과.
- 커밋·푸시·추가 위임 없음. 실데이터·금지 경로 접근 없음. 기존 ADR 작성 변경은 유지했다. 미해결 사항 없음. 다음: Lead/Reviewer 재검토.

## 2026-11-25 사용자 3차 화면 피드백 (AX-Builder, feat/ui-1126)
- 단계 칩을 상태 표시 없는 동일한 중립 채움 스타일로 통일했다(title/aria도 단계 이름만). 고정 폴더 아이콘도 모양·색을 통일하고 aria-pressed·title로 고정 여부를 전달한다. 고정 정렬은 유지한다. 프로젝트 행의 다음 단계 줄을 제거했고 AX팀 운영은 항상 펼친 제목 영역으로 바꿨다.
- 태스크 상세를 요약 카드에 붙은 surface2 하위 패널로 배치하고 표·묶음 라벨 밀도를 낮췄다. 기본 접힘이며 카드의 태스크 수와 표 제목 버튼으로 같은 패널을 제어한다. 기간·담당자 변경 시 열림 상태를 유지하고 토글 포커스도 보존한다.
- 요약을 담당자·프로젝트 맥락·서술 동작으로 구성하고 core/adapter/Workers/delta/API/OIDC/D1/JWT/UI 등의 제목은 쉬운 태스크 설명·제목으로 대체한다. 외부 API는 사용하지 않는다.
- worklog_updates는 task_id와 title(160자 이하)을 선택적으로 받는다. 시스템 before/after 이력·버전, 사람 수정 필드 보호, 원문 필드 금지를 유지한다. 시각·precision·summary는 제목 변경으로 바뀌지 않는다. Node 공통 delta 및 Workers 검증을 추가했고 real-collect.md·real-delta-format.md를 갱신했다.
- 검증: python3.15.exe build.py·typecheck, UI 96/96, 서버 307/307, Workers 22/22, 탐색 116/116 및 합성 수정 탐색 통과. 시각 기준 갱신·재비교 57/57(픽셀 차이 0; 펼친 상세 3개 추가). 데스크톱·모바일 하위 패널 이미지 확인, git diff --check 통과.
- 커밋·푸시·추가 위임 없음. app/server/.real/ 및 docs/project-review/* 접근·수정 없음. 미해결 사항 없음. 다음: Lead/Reviewer 검토.

## 2026-11-25 사용자 4차 화면 피드백 (AX-Builder, feat/ui-1126)
- 프로젝트 단계·이슈 태그를 이름 영역 한 곳에 배치하고 진척 영역의 태그·계획보다 늦음 칩을 제거했다. 진척률은 큰 굵은 퍼센트와 막대, 작은 회색 완료 수(예: 6/12 완료)로 구분한다. 전체 결과 수 문구를 제거했다.
- 9~11px 글자 규칙을 최소 12px로 올리고 주요 본문·태스크·담당 14px, 프로젝트명 16px, 진척률 22px, 보조·간트 축 12px, 상세 하위 패널 내용 13px으로 정리했다. 담당자 칸 폭도 늘려 기본 이름의 불필요한 줄바꿈을 줄였다.
- 프로젝트 간트 막대를 행 중앙에, 태스크 막대·작업 점을 행 중앙 상대 위치에 배치했다. 긴 프로젝트·태스크·담당자 이름으로 행 높이를 늘린 뒤 1440/834/390px에서 위치와 실제 글자 크기를 검증했다.
- 요약은 프로젝트명을 반복하지 않고 실제 수행자별 한 문장으로 묶는다. 은/는·을/를·과/와와 이/가 조사 규칙, 영문 이름의 받침 없음, 유형별 동사(정리/조사/만들기/확인/처리), 3건 초과 시 대표 2개와 전체 건수를 적용한다. 같은 사람의 여러 태스크와 혼합 업무 유형 회귀 테스트를 추가했다. 작업을 진행 표현은 사용하지 않는다.
- 검증: python3.15.exe build.py·typecheck, UI 101/101, 서버 307/307, Workers 22/22, 탐색 118/118 및 통합 합성 수정 탐색 통과. 최종 칸 폭 기준 시각 갱신·재비교 57/57(픽셀 차이 0), 이미지 확인·git diff --check 통과.
- 지난 미커밋 변경을 유지했으며 커밋·푸시·추가 위임 없음. .real 및 docs/project-review/* 접근·수정 없음. 미해결 사항 없음. 다음: Lead/Reviewer 검토.
- 2026-11-25 Lead: 실데이터 작업 내역 제목 17건을 쉬운 말로 갱신(RUN-PLAIN-TITLES-202611251800, worklog_updates title). 사람이 고친 제목은 제외. 최신 커밋 fd919ef(feat/ui-1126).


## 2026-11-25 사용자 5차 화면 피드백 (AX-Builder, feat/ui-1126)
- 핵심·운영 프로젝트가 동일한 태스크 행을 사용한다. 단계가 있으면 단계별로 묶고, 없으면 평평하게 표시한다. 계획 문서 묶음 행·괄호 막대·묶음 완료 개수·접기 동작은 목록에서 제거하고 드로어의 계획 문서 묶음 정보로 보존했다.
- 글자 크기·줄높이를 11/15, 12/16, 13/18, 14/19, 16/22, 18/24, 20/27 변수로 통일하고 굵기는 400·500·700만 사용한다. 프로젝트 이름 16px·보조 13px, 태스크 제목 13px 보통·담당/기간 12px, 단계 줄 12px 중간 굵기, 한 줄 태스크 행 약 40px로 정리했다.
- 단계·상태·이슈 배지는 같은 옅은 채움 규격으로 맞추고, 태스크 행·상세 표 상태는 8px 점과 12px 라벨로 바꿨다. 담당자/상태 필터는 32px 알약형, 진척은 18px 숫자와 12px 보조로 통일했다. 프로젝트 담당자는 겹친 아바타와 +N을 표시한다.
- 전역 keep-all/break-word를 적용하고 anywhere·break-all·ellipsis를 사용하지 않는다. 태스크 담당 열은 200px로 넓히고 이름은 줄바꿈하지 않는다. 좁은 담당자별 작업 표는 이름을 공백에서만 줄바꿈하며 마지막 행이 카드 경계에 잘리지 않도록 높이를 조정했다.
- 회귀 검사: 핵심·운영 동일 마크업, WBS 묶음 행 없음, CSS 금지 규칙·공유 글자 단계, 긴 영문 이름, 마지막 담당자 행·카드 경계, 한 줄 태스크 행 높이, 상태 점과 6개 테마 필터 모양을 추가했다.
- 검증: python3.15.exe build.py·typecheck, UI 104/104, 서버 307/307, Workers 22/22 통과. 시각 기준 --update 57/57 및 재비교 57/57(픽셀 차이 0), 최종 --navigation 120/120 및 합성 수정 탐색 통과. 데스크톱·모바일 이미지 확인, git diff --check 통과.
- 참고: 최초 전체 탐색의 후속 합성 수정 검사에서 다시 판단 버튼 개수 검사가 1회 실패했다. 해당 요청의 HTTP 응답 검사를 보강했으며 단독 4회 연속 및 최종 전체 재실행은 통과했다. 이 일시 실패는 재현되지 않았고 제품 코드는 추가 변경하지 않았다.
- 커밋·푸시·추가 위임 없음. HEAD c034633 유지. app/server/.real/ 및 docs/project-review/* 접근·수정 없음. 다음: Lead/Reviewer가 변경과 일시 실패 기록을 확인한다.


## 2026-11-25 사용자 6차 화면 피드백 (AX-Builder, feat/ui-1126)
- Lead가 적용한 태스크 행의 공통 depth=1을 유지하고, UI·간트 탐색 기대값을 최종 CSS의 4px 들여쓰기에 맞췄다. 단계 없는 운영 프로젝트도 같은 들여쓰기를 사용한다.
- 주간 카드 높이의 기존 중복 선언을 제거하고 하나의 높이 규칙으로 통합했다. 데스크톱·태블릿은 240px, 모바일은 내용 높이에 맞춘다. 태스크 개수 상자를 개수 정보 바로 아래 8px 간격으로 붙이고 가운데 요약·오른쪽 통계는 내부에서 스크롤한다.
- 새 weekly-layout.mjs 회귀 검사를 전체 탐색에 연결했다. 1440/834/390px에서 카드 높이·상자 간격·내부 스크롤·담당자 4명의 마지막 행 접근을 검증한다. 긴 영문 이름을 선택한 카드도 내용 잘림 없이 표시됨을 별도로 확인했다.
- 검증: python3.15.exe build.py·typecheck, UI 104/104, --navigation 120/120 및 합성 수정 탐색 통과. 시각 기준 --update 57/57 및 재비교 57/57(픽셀 차이 0), 데스크톱·모바일 이미지 확인, git diff --check 통과.
- 시각 기준 갱신 중 Windows EPERM 파일 교체 오류가 1회 발생했으나 같은 파일 교체 재시도와 전체 갱신·재비교가 모두 성공했다. 제품 코드 변경 없이 처리했으며 남은 임시 기준 파일은 없다.
- 5차 미커밋 변경을 유지했다. 커밋·푸시·추가 위임 및 app/server/.real/·docs/project-review/* 접근·수정 없음. HEAD c034633 유지. 미해결 항목 없음. 다음: Lead/Reviewer 검토.


## 2026-11-25 사용자 7차 화면 피드백 (AX-Builder, feat/ui-1126)
- 통합 타임라인 담당 열을 200→168px, 기간 열을 100→92px, 진척 열을 140→128px로 줄였다. 왼쪽 전체 폭은 760→696px로 줄여 이름 열도 조금 조정하고 오른쪽 간트 영역에 64px를 더 배정했다. 태스크 상세 표의 열 폭은 변경하지 않았다.
- 프로젝트 담당 칸을 기존 단일 아바타 출력에서 projectAvatars 함수로 연결했다. 중복 이름을 제외하고 5명까지 겹쳐 표시하며 6명부터 초과 인원만 +N으로 보여준다. 각 아바타에 이스케이프한 이름 title을 추가하고 묶음은 전체 이름을 aria-label로 제공한다.
- 회귀 검사: 5개 아바타·초과 인원·이름 툴팁·이스케이프 단위 검사, 1440/1024/834px에서 Jason Serngwoon Choi의 한 줄 표시·잘림 없음·아바타 겹침·간트 폭 확보 탐색 검사를 추가했다. 실제 태스크 행 이미지도 확인했다.
- 검증: python3.15.exe build.py·typecheck, UI 105/105, --navigation 122/122 및 합성 수정 탐색 통과. 시각 기준 --update 57/57 및 최종 재비교 57/57(픽셀 차이 0), git diff --check 통과.
- 참고: 첫 재비교에서 Notion 데스크톱 홈의 변경 외 상태 필터 모서리 15픽셀 차이가 1회 발생했다. 기준 이미지·비교 허용 오차·제품 코드를 바꾸지 않고 동일한 전체 재비교를 다시 실행했으며 57개 모두 차이 0으로 통과했다. 일시 차이는 재현되지 않았다.
- 커밋·푸시·추가 위임 및 app/server/.real/·docs/project-review/* 접근·수정 없음. HEAD 708e288 유지. 기능상 미해결 항목 없음. 다음: Lead/Reviewer 검토.


## 2026-11-25 사용자 8차 화면 피드백 (AX-Builder, feat/ui-1126)
- 요약 카드의 태스크 개수 상자만 프로젝트·참여 개수 줄 아래 16px 간격으로 내렸다. 데스크톱·태블릿 카드 높이는 240px를 유지하고 아래쪽에 최소 8px 이상 여백이 있는지 검사한다. 모바일도 개수 줄과 상자 사이의 실제 간격이 16px가 되도록 조정했다.
- 태스크 상세 제목 뒤 숫자를 없앴다. 제목·꺽쇠는 14px·700, 기존 상태 필터 컴포넌트는 28px 높이·13px로 표시한다. 펼쳤을 때 제목 왼쪽·필터 오른쪽에 놓고 좁은 화면은 아래로 12px 간격을 둔다. 접으면 필터는 표시하지 않는다.
- 관련 자료 카드만 사용자 승인 예외로 말줄임을 적용했다. 카드 높이는 80px로 고정하고 제목은 최대 2줄, 출처·날짜는 1줄로 제한한다. 전체 제목은 title 속성으로 제공한다. 다른 이름·제목의 기존 줄바꿈 규칙은 유지하며 CSS 정책 테스트도 관련 자료 카드 선택자만 예외로 허용한다.
- 회귀 검사: 상세 제목 숫자 없음·펼침 필터 위치·전체 제목 툴팁 단위 검사, 1440/834/390px에서 제목·필터 크기/간격·닫힘 필터 숨김·카드 고정 높이/두 줄 제목/한 줄 출처/내부 경계·상자 16px 간격을 검증한다. 실제 상세 머리와 긴 자료 카드 이미지를 확인했다.
- 검증: python3.15.exe build.py·typecheck, UI 107/107, --navigation 124/124 및 합성 수정 탐색 통과. 시각 기준 --update 57/57 및 최종 재비교 57/57(픽셀 차이 0), git diff --check 통과.
- Lead의 아바타 규칙을 유지했다. 커밋·푸시·추가 위임 및 app/server/.real/·docs/project-review/* 접근·수정 없음. HEAD 464dc4b 유지. 미해결 항목 없음. 다음: Lead/Reviewer 검토.


## 2026-11-25 사용자 9차 화면 피드백·방향 수정 (AX-Builder, feat/ui-1126)
- 사용자 방향 수정에 따라 전체 팔레트 변경을 제거했다. styles.css의 기존 내용은 ae850a8 그대로 보존하고 기본 테마의 상세 패널에만 규칙 두 개를 추가했다. 페이지·카드·요약 오른쪽·프로젝트 행·태스크 행·단계 줄·강조색·글자색은 기존 값이다.
- 추가 변수: body[data-theme=linear][data-palette=notion]의 --bg-summary-panel: #f8f7ff. 변경 선택자: body[data-theme=linear][data-palette=notion] .summary-tasks. 배경은 해당 변수, 위 경계는 2px solid var(--line)(기존 #e8e7e4)이다. 오른쪽 요약 열 #f8f7f5와 붙어 보이지 않도록 패널만 옅은 라벤더로 구분한다. 패널 제목은 기존 #302f2c를 유지하며 새 배경과의 대비는 약 12.58:1이다.
- 새 summary-boundary.mjs 탐색 검사에서 기본 배경·카드·프로젝트·태스크·단계·강조색·보조색이 원래 값임을 고정하고, 새 패널 배경과 경계를 확인한다. 다른 5개 테마의 페이지 배경도 유지된다. Lead의 꺽쇠 아이콘은 변경하지 않았다.
- 시각 검사의 Notion 태블릿 아바타 원형 가장자리에서 개발/오프라인 3픽셀 차이를 진단했다. 단독 비교는 같고 연속 비교에서만 반복됐다. 비교 쌍별로 브라우저 프로세스를 분리한 뒤 갱신·재비교 모두 차이 0을 확인했다. 픽셀 허용 오차와 AA 포함 기준은 변경하지 않았다.
- 검증: python3.15.exe build.py·typecheck, UI 107/107, --navigation 126/126 및 합성 수정 탐색 통과. 시각 기준 --update 57/57 및 최종 재비교 57/57(픽셀 차이 0), 실제 패널 이미지 확인·git diff --check 통과.
- 커밋·푸시·추가 위임 및 app/server/.real/·docs/project-review/* 접근·수정 없음. HEAD ae850a8 유지. 미해결 항목 없음. 다음: Lead/Reviewer 검토.

## 2026-11-26 레이아웃 3안·데이터 수집 계획 (Lead)
- docs/design/m7-layout-scenarios.html: 1안(현재 화면)·2안(현황→이번 주 할 일, 권고)·3안(이번 주 업무 중심), 안별 시나리오·배치·세 질문 점검·필요 데이터. 12/1 검토용.
- docs/design/m7-data-sources-and-team-collection.html: 데이터별 수집 방식 표, 2인 수집 방안 1(ChatGPT 사이트)·2(Workers+D1, 권고)·3(공유 위임+정적 사이트), 확인 일정.
- 확인 필요: Gmail 체크포인트 11/24에서 정지(다른 소스 11/25). 태스크 간소화는 사용자 확인으로 상당 부분 완료.


## 2026-11-26 화면 2·3안 구현 (AX-Builder, feat/layouts-2-3)
- 사용자 후속 결정 적용: 2안은 현황 → 이번 주·다음 주, 3안은 사람별 리소스다. support 필드·API·문서·테스트 추가는 모두 철회했다.
- 테마를 Linear, Linear · Notion 색상(기본), 2안, 3안으로 정리했다. 삭제된 저장값은 기본값으로 복구한다. 삭제 테마의 렌더러·전용 CSS·시각 기준·탐색 검사를 제거했다.
- 최근 14일 수행자별 프로젝트 투입 비중, 담당·수행 기준 현재 일, 다음 주, 예정, 마지막 마감, 주말을 넘긴 새 일 시작 가능일·미정 건수를 순수 함수로 계산한다. 근거·범위는 docs/design/m7-layout-implementation.md에 기록했다.
- 간트·드로어·기존 배지·아바타·진척률을 재사용하며 1440/834/390px의 새 화면과 가로 넘침을 확인했다.
- 검증: python3.15.exe app/build.py·typecheck, UI 109/109, Node 307/307, Workers 22/22, 탐색 110/110 및 합성 수정·real-mode 4테마/viewer 통과. 시각 기준 45/45 갱신 및 별도 재비교 통과(픽셀 차이 0). 카드→간트의 실제 스크롤·포커스 이동도 최종 재검증했다.
- 커밋·푸시·추가 위임 없음. 실데이터 디렉터리 접근 및 docs/project-review 변경 없음. 다음: Lead/Reviewer 검토. 공용 상세·에피소드 렌더러와 회귀 테스트의 추가 삭제는 자동 승인 검토에서 기존 기능 손상 위험·전용 코드 근거 부족으로 거부되어 실행되지 않았다. 삭제 테마 전용 갤러리·Attio·Airtable·ClickUp 렌더러와 관련 기준은 제거했다.


## 2026-11-26 사람별 리소스 후속 수정 (AX-Builder)
- 새 일 시작 가능일을 기준일 다음 근무일 이상으로 보정하고 지연·일정 미정 건수, 지난 종료일 배지를 추가했다.
- 현재 일을 최근 14일 작업·기준 주 계획·30일 이내 지연으로 한정했다. 오래된 시작일만 있는 계획은 무기한 진행으로 추정하지 않는다. 나머지 비활성 담당 태스크는 멈춘 일로 접고 비중·가용일 계산에서 제외한다.
- 3안 카드 제목 13px·패딩 8px·간격 6px, 메타데이터 묶음과 칸별 5개/더 보기·접기를 적용했다. 2안은 마감 미정의 다음 주 중복을 제거하고 지연을 먼저 표시하며 오래 멈춘 일은 접었다. 참여 비중 0인 사람은 숨긴다.
- build·typecheck, UI 115/115, Node 307/307, Workers 22/22 통과. 탐색 112/112 및 합성 수정·real-mode/viewer 통과, 시각 갱신 45/45·별도 재비교 45/45(픽셀 차이 0), 1440/834/390px 이미지 확인·git diff --check 통과. 합성 데이터만 사용했으며 커밋·푸시·추가 위임과 .real 접근 없음.
- 미해결 문제 없음. 다음: Lead 검토.
