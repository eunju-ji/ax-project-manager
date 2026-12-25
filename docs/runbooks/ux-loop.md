# UX 루프 운영 절차

Paseo 정기 스케줄이 이 절차로 AX-Lead 에이전트를 실행한다. 한 번 실행할 때 검증하고, 자동 항목 몇 개를 고치고, 재검증한 뒤 반영하고 기록한다. 사용자 결정(2026-12-24)은 다음과 같다.

- 실행: Paseo 정기 스케줄
- 자동 수정 범위: 문구·표시·확인창·피드백. 데이터가 바뀌는 수정은 `결정 대기`에 올린다.
- 반영 범위: 원본 작업 브랜치 커밋·Push·PR, 로컬 Ontology 반영과 OS 테스트

## 하지 않는 일

- main 병합, force push, 원격 브랜치 삭제, 운영 배포, 운영 서버 접속
- DB 마이그레이션 적용, 실제 계정 연결, 수집 재개, 공유 시트 게시
- `.env`·토큰·인증 파일·`*.local*` 읽기
- 파일 삭제. 반영 도구는 삭제를 Ontology에 전파하지 않는다. 삭제가 필요하면 결정 항목으로 올린다.
- Ontology에서 git 명령(commit, checkout, stash, reset)이나 반영 도구 밖의 파일 수정. Ontology 작업 트리에는 커밋하지 않은 다른 작업이 있다.
- `tasks/ux-findings.md`의 **결정** 항목 구현, 판별 규칙(`judgmentRules.ts`, 프롬프트) 변경

## 한 번의 실행

1. **잠금**: `.cache/ux-loop.lock`이 있고 수정 시각이 120분 이내면 "이전 실행 진행 중"을 기록하고 끝낸다. 없으면 현재 시각을 써서 만든다. 끝날 때 반드시 지운다.
2. **준비**:
   - `AGENTS.md`, `docs/ux/glossary.md`, `tasks/ux-findings.md`, `tasks/ux-loop-log.md`의 마지막 기록을 읽는다.
   - `git status --porcelain --untracked-files=no`로 추적 파일에 커밋하지 않은 변경이 없는지 확인한다. 변경이 있으면 사용자 작업일 수 있으니 건드리지 말고 기록한 뒤 끝낸다. 추적하지 않는 기존 파일(예: `docs/project-review/AX-manager-presentation.html`)은 커밋하지 않는다.
   - 작업 브랜치는 `tasks/ux-loop-log.md` 맨 위의 `작업 브랜치`에 적힌 것을 쓴다. `git fetch` 뒤 그 브랜치가 origin/main에 병합됐으면 origin/main에서 `fix/ux-loop-YYYYMMDD`를 새로 만들고 기록을 고친다.
3. **시작 검증**: `node scripts/loop-verify.cjs`. 실패하면 그 실패를 고치는 것이 이번 실행의 일이다. 3회 안에 못 고치면 기록하고 끝낸다.
4. **항목 선택**: 자동 항목 중 `대기` 상태를 위에서부터 고른다. 같은 파일을 건드리는 항목은 최대 3개까지 묶는다. 고른 항목은 `진행`으로 바꾼다. 남은 자동 항목이 없으면 8번의 새 검토를 한다.
5. **수정**:
   - `os-integration/local/source/`에서만 고친다.
   - 문구는 `docs/ux/glossary.md`를 따른다. 용어집에 없는 새 용어가 필요하면 '제안'으로 추가한다.
   - 화면 동작(확인창, 버튼 잠금, 안내)은 `os-integration/tests/preview.browser.cjs`나 OS 테스트에 검사를 추가한다.
   - 기존 테스트가 옛 문구를 기대하면 테스트의 기대 문구를 고친다. 검사 자체를 지우지 않는다.
6. **재검증**:
   - `node scripts/ux-lint.cjs`. 줄었으면 `--update`로 기준을 낮춘다.
   - `node scripts/loop-verify.cjs`를 실행한다.
   - 수정과 재검증은 항목당 3회까지 한다. 넘으면 변경을 되돌리고 `보류(사유)`로 표시한다.
7. **독립 검토와 반영**:
   - 읽기 전용 검토를 같은 턴 안에서 끝까지 받는다. Agent 도구로 `dev-kit:code-reviewer`를 `run_in_background: false`로 부르고, diff와 항목 설명만 준다. 지적된 결함은 고친 뒤 6번을 반복한다.
   - **완료 알림을 기다리며 턴을 끝내지 않는다.** 이 실행은 Paseo 스케줄이 띄운 에이전트라, 턴이 끝나면 실행이 종료되고 하위 에이전트도 함께 닫힌다(2026-12-24 2회차). 백그라운드 작업이나 Paseo 하위 에이전트를 쓰지 않는다.
   - 커밋한다. 메시지는 `fix: …` 형식의 한국어로 쓰고, 항목 ID를 본문에 적는다. 관련 없는 변경은 커밋을 나눈다.
   - 작업 브랜치를 Push한다. PR이 없으면 `gh pr create`로 만들고(`paseo.json`의 본문 형식), 있으면 PR에 이번 실행 요약을 댓글로 단다.
   - Ontology에 반영한다. `npm.cmd run integration:prepare`를 실행하고, 패키지의 copy 목록이 이번에 바꾼 파일과 같은지 확인한다. 그다음 `node scripts/ontology-handoff.cjs apply <패키지>`를 실행한다.
   - `node scripts/loop-verify.cjs --ontology`를 실행한다. OS 테스트가 실패하면 패키지의 `before-apply/`로 Ontology 파일을 되돌리고 원인을 기록한다.
   - `node scripts/ux-capture.cjs`로 화면을 캡처한다.
8. **새 검토**(자동 항목이 없거나 하루 첫 실행일 때):
   - 최신 캡처의 `.txt`와 `.png`, 바뀐 코드를 읽고 사용자 입장에서 헷갈리는 문구와 동작을 찾는다.
   - 새 항목은 `tasks/ux-findings.md`에 자동(A) 또는 결정(D)으로 추가한다.
   - 반복해서 나올 문구 문제는 `docs/ux/wording-rules.json`에 규칙으로 추가한다.
9. **기록**:
   - `tasks/ux-loop-log.md` 맨 위에 실행 기록을 추가한다. 시각(KST), 처리한 항목, 바뀐 파일, 검증 결과(단계별 통과·테스트 수), 캡처 경로, PR 링크, 새 결정 대기 항목을 적는다.
   - `tasks/ux-findings.md`의 상태를 고친다. 기록도 커밋·Push한다.
10. **잠금 해제**: `.cache/ux-loop.lock`을 지운다.

## 이 PC에서 주의할 점

- 원본 파일은 CRLF 줄바꿈이 섞여 있다. 여러 줄 치환은 스크립트 대신 편집 도구(Edit)로 하고, 표의 상태 칸도 편집 도구로 고친 뒤 다시 읽어 확인한다.
- `python`은 스토어 설치 안내 창을 띄우고 멈춘다. 스크립트는 `node`로 쓴다.
- 셸 명령은 Git Bash 기준이다. npm 스크립트는 `npm.cmd`로 실행한다.

## 결과 확인 위치 (사용자)

| 무엇 | 어디 |
|---|---|
| 실행별 요약 | `tasks/ux-loop-log.md`, PR 댓글 |
| 바뀐 화면 | `.cache/ux-captures/latest.txt`에 적힌 폴더(PNG·화면 문구) |
| 실제 OS 화면 | 로컬 Ontology(반영된 상태)에서 `/ax-manager` |
| 검증 결과 | `.cache/loop-verify/latest.json` |
| 결정이 필요한 것 | `tasks/ux-findings.md`의 결정 표 |

## 알려진 한계

- 합성 미리보기에는 계정 연결 상태가 없다. 계정 관리 메뉴와 수집 상태 화면은 A28을 처리하기 전까지 캡처되지 않는다.
- 실제 계정·DB가 필요한 흐름(OAuth 복귀, 시트 반영)은 코드와 테스트로만 확인한다. 기록에 '실계정 미확인'으로 적는다.
