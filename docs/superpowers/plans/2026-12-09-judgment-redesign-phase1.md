# 관리장 판별 기준 재설계 1단계 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Codex 판별이 관리장 7개 수준의 태스크 크기로, 회의 배정을 예정 태스크로, 애매한 자료를 선택지 있는 질문으로 처리하게 한다. 로컬에서 10/1부터 전체 재판별해 검증한다.

**Architecture:** 페이지별 판별(`judgeSourcePage` → `judgeTeam`)은 그대로 두고, 프롬프트와 응답 스키마, 반영 로직을 v6으로 바꾼다. 계정의 회차가 끝나면(`autoWorker.collect`에서 `next === null`) 새 모듈 `consolidate.ts`가 바뀐 프로젝트만 정리한다. 원장은 계속 `ax_manager_workspaces.dataset` JSON 하나다.

**Tech Stack:** TypeScript, Next.js 14, zod, Drizzle/postgres, Vitest(+testcontainers 통합), Codex CLI(`codexJudgment.ts`), 화면은 `public/ax-manager/*.js`(빌드 없는 브라우저 스크립트).

**Spec:** `ax-project-manager/docs/superpowers/specs/2026-12-09-judgment-redesign-design.md`

## Global Constraints

- 코드 저장소는 `C:\Users\EunjuJi\Projects\Ontology`. 아래 경로는 모두 이 루트 기준이다.
- 새 마이그레이션 번호는 **0154부터**. 저널 `nextNumber`, ERD 재생성(`npm run db:erd`), 휴면 명부 규칙을 지킨다(1단계는 JSON 필드만 바꾸므로 마이그레이션이 없을 수도 있다).
- `rulesVersion` = `'ax-team-v6'`(`src/lib/ax-manager/autoJudgment.ts:29`).
- 저장 태스크 상태: `planned` | `in_progress` | `completed` | `cancelled`. '확인 필요'는 저장하지 않고 화면에서 계산한다.
- 프로젝트: `lifecycle`: `ongoing` | `oneoff`, `state`: `active` | `closing` | `paused` | `closed`.
- 제외 사유 코드(정확히 7개): `private`, `not-team`, `share-only`, `notice`, `duplicate`, `before-window`, `reference`.
- 질문 종류 코드(정확히 6개): `progress`, `source-owner`, `attribution`, `new-project`, `completion`, `close-project`.
- 예정 → 확인 필요 기준: **7일**. 단발 종료 후보 기준: **모든 태스크 완료** 또는 **마지막 활동 후 14일**. 정리 단계 자동 반영 기준 confidence **0.8**.
- 수집 시작일: ejji@artience.com은 2026-10-01(`historyWindow.ts`, 바꾸지 않는다).
- Chat·메일 원문을 원장에 저장하지 않는다. 특정 프로젝트·파일 이름을 조건 분기로 하드코딩하지 않는다(프롬프트 예시는 허용).
- 운영 배포 없음. main 병합 없음(PR까지만).

## Review Focus

1. 10/1부터 재수집하는 도중(아직 `since`가 빈 계정이 있을 때)에는 `progress` 질문이 하나도 생기면 안 된다. → Task 5 테스트 `staleness waits for backfill`.
2. 사람이 검토함에서 답한 뒤 다음 회차가 같은 출처를 다시 판별해도 답이 뒤집히면 안 된다. → Task 6 테스트 `answer survives rejudgment`.
3. 같은 회의의 Gemini 원본과 정리본 두 벌이 같은 작업 내역을 두 번 만들면 안 된다. → Task 3 테스트 `meeting copies count once`.
4. 예정 태스크에 다른 계정이나 다른 페이지에서 근거가 붙으면 진행 중으로 바뀌고, 열린 `progress` 질문이 닫혀야 한다. → Task 3 테스트 `work flips planned` + Task 5 테스트 `answered by evidence`.
5. 합쳐진 프로젝트 이름을 다음 회차의 모델이 다시 제안해도 새 프로젝트가 생기면 안 된다. → Task 5 테스트 `merged name resolves to target`.

---

### Task 0: 기준선 브랜치 만들기(로컬 미커밋 변경 커밋 + PR)

**Files:** 로컬 작업 트리의 미커밋 변경 전체(약 48개, 마이그레이션 0151~0153 포함). 코드 수정 없음.

- [ ] **Step 1:** 현재 브랜치(`feat/ax-manager-auto-collection`, 이미 #308로 병합됨)에서 `git switch -c feat/ax-manager-v5-baseline`. `git add -A`로 커밋한다. 메시지 예: "AX 관리장 v5 판별·현황 요약·정기 수집 시각·출처 순서 반영". 사전 훅(lint-staged, gitleaks)이 통과해야 한다. Docker가 꺼져 있으면 켠다.
- [ ] **Step 2:** `git fetch origin && git merge origin/main`. #309(`ce4b9bfc`)와 충돌하면 양쪽 의도를 살려 해결한다. 저널 `nextNumber`는 0154로 맞춘다.
- [ ] **Step 3:** `npx tsc --noEmit`, `npx vitest run src/test/firewall src/lib/ax-manager src/apps/ax-project-manager`, `npx vitest run --config vitest.integration.config.ts src/lib/ax-manager src/lib/db/__tests__/runtimeRoleRls.integration.test.ts`. 기대 결과: 모두 통과. localStorage 계열 OS 테스트 9개는 main에서도 실패하는 기존 환경 문제라 제외한다.
- [ ] **Step 4:** push 후 `gh pr create --base main`. 병합은 하지 않는다. 이어서 `git switch -c feat/ax-manager-judgment-v6`.

### Task 1: v6 응답 스키마와 데이터 타입

**Files:**
- Modify: `src/lib/ax-manager/autoJudgmentModel.ts:8-78`
- Create: `src/lib/ax-manager/ledgerTypes.ts`
- Test: `src/lib/ax-manager/__tests__/autoJudgment.test.ts`

**Interfaces:**
- Produces:
  - `ledgerTypes.ts`: `TASK_STATUSES = ['planned','in_progress','completed','cancelled'] as const`, `EXCLUSION_REASONS`(7개), `QUESTION_KINDS`(6개), `PROJECT_LIFECYCLES = ['ongoing','oneoff']`, `PROJECT_STATES = ['active','closing','paused','closed']`, 각 `type`.
  - 스키마 변경: `project`에 `lifecycle` 추가. `task.plan`에 `assignedAt?: day`, `assignee?: label` 추가. `ignored`는 `z.array(z.object({ ref, reason: z.enum(EXCLUSION_REASONS) }))`로 바꾼다. `questions[]`에 `kind: z.enum(QUESTION_KINDS)`, `choices: z.array(label).min(2).max(4)`를 추가한다. **`deferred` 필드를 제거한다.** `TeamDecision` 타입은 유지한다.

- [ ] **Step 1: 실패하는 테스트**: `parses v6 decision`. 위 필드가 있는 예시 JSON을 `judgment.parse`가 통과하는지, `deferred`가 있으면 거부하는지, 제외 사유가 7개 밖이면 거부하는지, choices가 1개면 거부하는지 확인한다.
- [ ] **Step 2:** `npx vitest run src/lib/ax-manager/__tests__/autoJudgment.test.ts -t "parses v6"`. FAIL을 확인한다.
- [ ] **Step 3:** 스키마와 `ledgerTypes.ts`를 구현한다.
- [ ] **Step 4:** 같은 명령으로 PASS를 확인한다. `npx tsc --noEmit`에서 나는 컴파일 오류(기존 `deferred` 사용처)는 Task 3에서 고치므로 목록만 적어 둔다.
- [ ] **Step 5:** 커밋한다.

### Task 2: 판별 프롬프트 v6

**Files:**
- Modify: `src/lib/ax-manager/judgmentRules.ts`(전면 재작성)
- Test: `src/lib/ax-manager/__tests__/judgmentRules.test.ts`(신규)

**Interfaces:** Produces `rules: string`(이름 유지).

- [ ] **Step 1: 실패하는 테스트**: `rules cover v6 contract`. `EXCLUSION_REASONS`·`QUESTION_KINDS`의 모든 코드가 `rules`에 들어 있는지, `'deferred'` 문자열이 없는지, `'7일'`과 `'예정'`이 있는지 확인한다.
- [ ] **Step 2:** FAIL을 확인한다.
- [ ] **Step 3:** 스펙 6.1~6.6을 프롬프트로 옮긴다. 기존 v5의 예시(관리장 7개, Data Lab 4개, Ontology OS와 Data Lab 구별, '지식 창고' 자료 이름 예시)는 유지한다. 문단 순서는 단위 → 자료 종류별 → 제외 → 질문 → 사람 → 상태·일정 → JSON 형식이다. JSON 형식 줄은 Task 1 스키마와 정확히 같게 쓴다.
- [ ] **Step 4:** PASS를 확인한다.
- [ ] **Step 5:** 커밋한다.

### Task 3: 판별 결과 반영(예정 태스크, 영수증 사유, 질문 저장, 사람 합치기)

**Files:**
- Modify: `src/lib/ax-manager/autoJudgment.ts`(반영 클래스, `judgeTeam` 1045~, 영수증 1080~1150, `review(...)` 호출부), `rulesVersion`을 `'ax-team-v6'`으로
- Modify: `src/lib/ax-manager/judgeSourcePage.ts`(`deferred` 의존 제거)
- Test: `src/lib/ax-manager/__tests__/autoJudgment.test.ts`

**Interfaces:**
- Consumes: Task 1 타입·스키마
- Produces:
  - 태스크 행: `status`, `assigned_at?: string`, `assignment_proof?: string`(evidence key)
  - 프로젝트 행: 새 프로젝트 생성 시 모델의 `project.lifecycle`을 `lifecycle`로, `state:'active'`로 저장(없으면 kind가 ops면 ongoing, core면 oneoff)
  - 상단 사용자 목록은 이미 `connectedPersonIds`(work.ts:170, manager.js:53)를 쓴다. 코드 변경 없이 Task 8의 시험 계정 해제로 충족한다.
  - 영수증(`autoEvidence[]`): `{ key, date, revision, rulesVersion, outcome: 'linked'|'ignored'|'question', reason?: ExclusionReason, reviewId?: string }`. `deferred`는 새 판정에서 쓰지 않는다.
  - 질문(`reviews[]`, `kind:'classification'`): `question_kind: QuestionKind`, `choices: string[]`, `source_group: string`(출처 파일·스레드 단위 키. 시트 탭 블록 `drive:<id>:tab:...`은 `drive:<id>`로 묶는다), `team_safe: true`
  - `export function sourceGroup(key: string): string`(같은 파일 안 내보냄)

- [ ] **Step 1: 실패하는 테스트**(같은 파일, 모델 응답은 기존처럼 목으로 넣는다):
  - `assignment becomes planned`: work 없이 `plan.assignedAt`과 `owner`가 있는 태스크 → `status==='planned'`, `assigned_at` 저장, 작업 내역 0개.
  - `work flips planned`: 이어서 같은 `taskId`에 work가 붙는 응답 → `status==='in_progress'`.
  - `ignored keeps reason`: `ignored:[{ref:0,reason:'notice'}]` → 영수증 `outcome==='ignored'`, `reason==='notice'`, 다음 판별에서 다시 보내지 않는다.
  - `no silent hold`: 응답이 어떤 ref를 tasks/ignored/questions 어디에도 넣지 않으면 그 판정 전체가 검증 실패로 재시도된다(기존 `checkOutput` 경로). 영수증이 `question`이면 `reviewId`가 존재하는 리뷰를 가리킨다.
  - `questions grouped by source`: 같은 `drive:<id>`의 서로 다른 탭 블록에서 나온 같은 `question_kind` 질문 2개 → 리뷰 1개, 영수증 2개가 같은 `reviewId`.
  - `meeting copies count once`: 같은 회의의 Gemini 문서와 정리본(MD)에 같은 행동을 가리키는 work 2개 → 작업 내역 1개(기존 같은 작업 판정 경로를 쓰고, 근거 링크는 2개).
  - `unconnected person merge`: 출처 사람 'Heechang Lee'(이메일 없음)가 이미 있을 때 새 owner 'Heechang Lee' → 같은 `person_id`. 동명 후보가 둘이면 새 사람을 만든다.
- [ ] **Step 2:** `npx vitest run src/lib/ax-manager/__tests__/autoJudgment.test.ts`. 새 테스트가 FAIL하는지 확인한다.
- [ ] **Step 3:** 구현한다. 질문 생성은 기존 `this.review(...)` 경로를 확장한다(질문 종류, 선택지, `source_group`). 예정 태스크는 기존 `empty_work_ack:'planned'` 개념을 `status:'planned'`로 대체하되, 기존 행은 화면에서 계속 예정으로 읽힌다(Task 7 어댑터).
- [ ] **Step 4:** `npx vitest run src/lib/ax-manager`와 `npx tsc --noEmit`이 PASS해야 한다.
- [ ] **Step 5:** 커밋한다.

### Task 4: 프로젝트 수명 필드와 합치기 동작

**Files:**
- Create: `src/lib/ax-manager/projectOps.ts`
- Test: `src/lib/ax-manager/__tests__/projectOps.test.ts`

**Interfaces:**
- Produces(모두 순수 함수, 입력을 복제해 새 dataset을 반환하고 `history`에 기록):
  - `mergeTasks(data: Snapshot, from: string[], into: string, actor: string, now: string): Snapshot`(기존 `merged_into` 방식)
  - `mergeProjects(data: Snapshot, from: string, into: string, actor: string, now: string): Snapshot`: 태스크·링크·질문(`subject_id`)·`autoProjectSignals`를 `into`로 옮긴다. `from`에 `merged_into` 설정, `from.name`과 `from.aliases`를 `into.aliases`에 추가한다.
  - `moveTask(data, taskId, projectId, actor, now)`, `renameTask(data, taskId, title, summary, actor, now)`
  - `setProjectState(data, projectId, state: ProjectState, actor, now, outcome?: string)`: closed면 `closed_at` 기록. closed 프로젝트에 새 근거가 연결되면 반영 로직(Task 3)이 이 함수로 active로 되돌린다.
  - 사람이 답한 결정(`history.actor_id`가 사람)으로 바뀐 필드는 `guarded`(autoJudgment.ts:148) 규칙으로 보호하고, 자동 변경은 건너뛴다.

- [ ] **Step 1: 실패하는 테스트**: `mergeProjects moves children and records alias`, `merged name resolves to target`(합친 뒤 `judgeTeam`이 `project.name` = 옛 이름으로 제안하면 새 프로젝트를 만들지 않고 `into`에 붙는다. 기존 aliases 매칭 경로 autoJudgment.ts 780~ 활용), `human-decided field is not overwritten`, `closed project reopens on new evidence`.
- [ ] **Step 2:** FAIL을 확인한다.
- [ ] **Step 3:** 구현한다. Task 3 반영 로직에서 closed 프로젝트에 새 근거가 붙을 때 `setProjectState(..., 'active')`를 호출하도록 연결한다.
- [ ] **Step 4:** PASS를 확인한다.
- [ ] **Step 5:** 커밋한다.

### Task 5: 회차 끝 정리 단계

**Files:**
- Create: `src/lib/ax-manager/consolidate.ts`, `src/lib/ax-manager/consolidateRules.ts`
- Modify: `src/lib/ax-manager/autoWorker.ts:170-203`(collect 끝, `next === null`일 때 같은 트랜잭션 직후 호출)
- Test: `src/lib/ax-manager/__tests__/consolidate.test.ts`, `src/lib/ax-manager/__tests__/autoWorker.local.test.ts`(연결 확인 1개)

**Interfaces:**
- Consumes: Task 4 함수, `requestJudgment`와 같은 Codex 경로(`classifyWithCodex`)
- Produces:
  - `consolidationInput(data: Snapshot, projectIds: string[]): object`: 프로젝트별 태스크(id, 제목, 요약, 상태, 날짜), 작업 내역 요약, 같은 팀 다른 프로젝트 이름·aliases. 원문은 넣지 않는다.
  - zod `consolidation` 스키마: `{ actions: Array<{ type: 'merge_tasks'|'merge_projects'|'move_task'|'rename_task'|'close_project', ids: string[], into?: string, title?: string, summary?: string, confidence: number, reason: string }> }`
  - `async function consolidate(data: Snapshot, projectIds: string[], now: string, backfillDone: boolean): Promise<Snapshot>`: confidence ≥ 0.8인 merge/move/rename만 자동 반영한다. 나머지는 `attribution`/`new-project` 질문을 만든다. `close_project`는 항상 `close-project` 질문이다. 끝에 `stalePlans`를 실행한다.
  - `stalePlans(data: Snapshot, now: string, backfillDone: boolean): Snapshot`: `backfillDone`이 false면 아무것도 하지 않는다. `status==='planned'`이고 기준일(`plan_confirmed_at ?? assigned_at`)부터 7일이 지난 태스크마다 열린 `progress` 질문이 없으면 만든다(선택지 '진행 중'·'취소'·'계속 예정'). 근거가 붙어 `in_progress`가 된 태스크의 열린 `progress` 질문은 닫는다(`status:'resolved'`, 사유 '근거 확인').
  - `closeCandidates(data, now)`: `lifecycle==='oneoff'`, `state==='active'`이고, 미취소 태스크가 전부 완료이거나 마지막 작업 내역 후 14일이 지났으면 `close-project` 질문을 만들고 `state='closing'`.
  - autoWorker 연결: 회차가 닫힐 때 그 회차에 바뀐 프로젝트 ID(이번 회차 run들의 history entity_type 'projects'·'tasks')를 모아 `consolidate`를 호출한다. `backfillDone` = 그 워크스페이스의 모든 `kind='collect'` 작업의 `since IS NOT NULL`. 정리 결과는 다른 쓰기와 같은 `team_changed` 충돌 규칙으로 저장한다.

- [ ] **Step 1: 실패하는 테스트**(모델은 목): `auto-applies confident merge`(0.85 → 합쳐짐), `low confidence becomes question`(0.6 → `attribution` 질문), `close_project always asks`, `staleness waits for backfill`(backfillDone=false → 질문 0개), `stale plan after 7 days`(assigned_at 8일 전 → `progress` 질문 1개, 6일 전 → 0개), `answered by evidence`(planned→in_progress 후 질문이 닫힘), `oneoff idle 14 days becomes closing`.
- [ ] **Step 2:** FAIL을 확인한다.
- [ ] **Step 3:** 구현한다. 정리 단계 프롬프트(`consolidateRules.ts`)에는 스펙 7절의 제안 종류와 '같은 결과를 내는 태스크는 하나로, 관리장 7개 크기' 원칙, JSON 형식만 넣는다.
- [ ] **Step 4:** `npx vitest run src/lib/ax-manager`가 PASS해야 한다. `autoWorker.local.test.ts`에 '회차 종료 시 consolidate 호출' 1개를 추가한다.
- [ ] **Step 5:** 커밋한다.

### Task 6: 검토 답변 효과와 권한

**Files:**
- Modify: `src/lib/ax-manager/autoJudgmentReview.ts`(`classificationReviews`, `resolveClassification`)
- Modify: `src/lib/ax-manager/work.ts:181-212`(`correctWork`)
- Test: `src/lib/ax-manager/__tests__/autoJudgmentReview.test.ts`(신규), `autoWorker.local.test.ts`(권한 1개)

**Interfaces:**
- Consumes: Task 3 질문 필드, Task 4 `setProjectState`·`mergeProjects`
- Produces:
  - `classificationReviews` 반환에 `questionKind`, `choices`, `evidence: {title, url}[]`(최대 3개)를 추가한다.
  - `resolveClassification` 입력: `{ entity:'review', id, version, choice: string }`. 효과는 스펙 11-1절 그대로다:
    - progress: 진행 중 → 변화 없음. 취소 → `cancelled`. 계속 예정 → `plan_confirmed_at=now`.
    - source-owner: 실제 수행 → 그대로. 계획일 뿐 → 그 `source_group`에서만 나온 작업 내역을 지우고 태스크를 `planned`로. 이 팀 업무 아님 → 그 출처에서만 나온 태스크·작업을 `suppressions`로 숨기고 영수증을 `ignored/not-team`으로.
    - attribution / new-project: 선택한 프로젝트로 이동, 새 프로젝트 생성, 또는 무시.
    - completion: 완료 / 진행 중.
    - close-project: 완료 → closed, 계속 진행 → active, 보류 → paused.
    - 같은 `source_group`의 열린 같은 종류 질문에 같은 답을 적용하고, 이미 반영된 항목에도 소급한다.
  - `correctWork`: 리뷰 답변(`entity==='review'`)은 `ax_manager_connected_members`에 있는 사용자만 허용하고, 아니면 403.

- [ ] **Step 1: 실패하는 테스트**: 종류별 효과 6개, `bulk applies to source group`, `answer survives rejudgment`(답한 뒤 같은 출처로 `judgeTeam` 재실행 → 답의 결과 유지), `unconnected member gets 403`(통합).
- [ ] **Step 2:** FAIL을 확인한다.
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** PASS를 확인한다(단위, 통합).
- [ ] **Step 5:** 커밋한다.

### Task 7: 화면(상태, 진척 막대, 기간, 완료 영역, 질문 버튼)

**Files:**
- Modify: `src/lib/ax-manager/upstream/src/adapter.js`(태스크 `status`·`assignedAt`, 프로젝트 `lifecycle`·`state`·`closedAt`·`outcome`을 전달. `cancelled`와 `merged_into` 프로젝트 제외. 옛 `empty_work_ack==='planned'`는 `planned`로 읽기)
- Modify: `public/ax-manager/model.js:96-140`(`progress`, `executionProgress`, `taskState`)
- Modify: `public/ax-manager/manager.js`(진척 열, 기간 열, 완료 프로젝트 영역, `classificationForm` 1324~)
- Modify: `src/lib/ax-manager/work.ts`(`missingWorkReviews`는 `progress` 질문과 겹치니 v6 태스크에는 만들지 않는다)
- Test: `public/ax-manager` 대상 기존 테스트 위치(`src/apps/ax-project-manager/*.test.ts*` 또는 model 단위 테스트. 없으면 `src/lib/ax-manager/__tests__/model.test.ts` 신규, `require('../../../../public/ax-manager/model.js')`)

**Interfaces:**
- Produces(model.js):
  - `taskState(t, asOf)` → `'completed'|'cancelled'|'planned'|'needs_check'|'active'|'late'`. planned이고 기준일+7일 < asOf면 `needs_check`. work가 있으면 `active`(마감 지났으면 `late`). 시작일만 지났고 work가 없으면 `planned`(지금처럼 `active`로 보지 않는다).
  - `progress(p, asOf)` → `{ done, active, planned, total, needsCheck, schedule, behind, firstActivity, lastActivity }`. 퍼센트 필드 `percent`는 호환을 위해 남기되 화면 주표기는 개수다.
- 화면:
  - 진척 열은 3색 막대(완료 진한 색, 진행 옅은 색, 예정 빈칸) + `완료 n · 진행 n · 예정 n`.
  - 기간 열은 마감일이 없으면 `firstActivity–lastActivity`, 작업이 없으면 `M/D 배정~미정`. 아래에 `마지막 활동 N일 전`.
  - 상태 필터 칩 '예정'은 planned를, '확인 필요'는 needs_check를 센다.
  - `state==='closed'` 프로젝트는 표 아래 접힘 영역 '완료된 프로젝트 n'(기간, outcome, 산출물 링크 최대 3개). 다시 열린 프로젝트에는 '다시 열림' 칩.
  - `classificationForm`: `choices`를 버튼으로, '기타'를 누르면 기존 입력창. `evidence` 링크를 표시한다.

- [ ] **Step 1: 실패하는 테스트**: `planned not active`, `needs_check after 7 days`, `progress counts`, `activity range from work dates`, `cancelled hidden`, `closed project grouped`(어댑터 출력 기준), 질문 버튼 렌더(기존 `GwsSheetApproval.test.tsx` 스타일 DOM 테스트 또는 manager.js 함수 단위).
- [ ] **Step 2:** FAIL을 확인한다.
- [ ] **Step 3:** 구현한다.
- [ ] **Step 4:** PASS를 확인한다. `npx vitest run src/apps/ax-project-manager src/lib/ax-manager src/test/firewall`.
- [ ] **Step 5:** 로컬 캡처로 확인한다(`.ontology-local-preview/claude-check/capture-manager.cjs`, `MSYS_NO_PATHCONV=1`). 커밋한다.

### Task 8: 로컬 재판별 실행과 검증

**Files:**
- Create: `.ontology-local-preview/claude-check/rejudge-v6.cjs`(저장소 밖, 로컬 전용)
- Modify: `.ontology-local-preview/october-status.cjs` → v6 지표 추가(사본 `status-v6.cjs`로 만든다)

**Interfaces:** `rejudge-v6.cjs`는 DB URL이 `127.0.0.1:35434/ontology_preview`가 아니면 즉시 종료한다.

- [ ] **Step 1:** 백업한다. `package/native/bin/pg_dump.exe -h 127.0.0.1 -p 35434 -Fc ontology_preview`를 실행해 `.ontology-local-preview/backup-before-v6-<시각>.dump`에 저장한다. 파일 크기가 0보다 큰지 확인한다.
- [ ] **Step 2:** 시험 계정 연결 해제. `preview@example.test`의 `ax_manager_sync_jobs`와 업무 계정 행을 삭제하고(해당 사용자 범위), 워크스페이스 멤버는 유지한다. `ax_manager_connected_members`에 Eunju Ji만 남는지 확인한다.
- [ ] **Step 3:** 원장 초기화. 팀 `dataset`의 projects, tasks, worklogs, persons(출처 사람), sources, links, reviews, history, runs, autoEvidence, autoProjectSignals, suppressions를 빈 배열로 둔다. `workspacePersons`와 연결 정보는 유지한다. ejji의 collect 작업들을 `cursor=NULL, since=NULL, cycle_start=NULL, ready_at=now(), outcome='v6 재판별 대기'`로 바꾼다. 시트 게시가 꺼져 있는지(`AX_MANAGER_OUTPUT_SHEET_ID` 미설정) 확인한다.
- [ ] **Step 4:** 로컬 OS가 실행 중인 상태(`start-local-manager.ps1`)에서 수집을 기다린다. `status-v6.cjs`를 30분 간격으로 조회해 linked/ignored(사유별)/question(종류별), 예정·진행·완료·취소 수, 프로젝트 목록을 기록한다. 같은 페이지를 반복 재시도하면(출력이 2회 연속 같고 outcome이 검증 실패) 중단하고 원인을 기록한다.
- [ ] **Step 5:** 스펙 11절 완료 기준을 하나씩 확인해 결과표를 만든다. 12/7 회의 배정(CI/CD 결정, 대표 보고 PPT)이 태스크로 들어갔는지, MVP 관련 단일 프로젝트, '연말 리뷰' 하나, 자료 이름 프로젝트 없음, 이유 없는 보류 0, 화면 캡처(전체·검토함). 실패 항목은 고치지 않고 원인과 함께 보고한다.
- [ ] **Step 6:** 브랜치를 push하고 PR을 연다(main 병합 없음). `ax-project-manager/tasks/current-state.md`에 결과와 브랜치를 기록한다.
