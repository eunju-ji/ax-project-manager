# Ontology OS 연동 개발

관리장의 개발과 검증은 이 저장소에서 한다. 검증한 파일을 Ontology 저장소(`../Ontology`)에 반영하고, 그 뒤의 OS 빌드·배포는 Ontology의 절차를 따른다.

| 위치 | 용도 |
|---|---|
| `local/source/` | OS 내장 관리장의 개발 원본. Ontology와 같은 상대 경로로 화면·API·수집·판별·SQL·테스트를 둔다 |
| `local/migrations.json` | 관리장 SQL 마이그레이션 목록. SQL을 추가하거나 고치면 여기에도 기록한다 |
| `tests/` | 반영 도구·미리보기·브라우저 회귀 테스트 |

화면과 설정은 `local/source/src/apps/ax-project-manager/`와 `public/ax-manager/`, 수집·판별·원장 처리는 `src/lib/ax-manager/`, API는 `src/app/api/ax-manager/`에 있다.

## 로컬에서 화면 확인

프로젝트 루트에서 실행한다.

```powershell
npm.cmd run preview:local
# http://127.0.0.1:8771, 읽기 전용
npm.cmd run preview:edit
# 같은 주소, 수정 가능
```

예시 데이터는 `scripts/fixtures/manager-weekly-sample.json`이다. `preview:edit`에서는 태스크 날짜, 작업 내역의 작업자 같은 값을 고쳐 보고 다시 열어 볼 수 있다. 기본은 메모리에만 저장한다. `--ledger <파일>`을 주면 그 파일에 저장하고, `--open-plan-sources`를 함께 주면 예정 근거 링크를 연다. 기본 권한은 워크스페이스 관리자이고 `--role member`로 일반 팀원 권한을 본다. 포트는 환경 변수 `PORT`로 바꾼다.

실제 계정 연결, DB, 공유 시트 게시는 미리보기에서 실행하지 않는다. 로컬 Ontology에서 확인한다.

## AI 대화 가져오기

본인 PC에서 수집기를 실행해 결과 파일을 만든 뒤, 관리장 화면의 `AI 대화 가져오기`로 올린다.

```powershell
node os-integration/local/source/scripts/ax-manager-ai-chats.mjs --since 2026-12-01 --out ai-chats.json
# 내보내기 파일 포함: --claude-export <conversations.json> --chatgpt-export <conversations.json>
# 특정 작업 폴더만: --project-filter data_lab,ax-project-manager
# 내용 없이 건수만 확인: --summary
```

세션 × 한국 날짜마다 요청·마지막 정리·수정 파일만 남기고 비밀값 형태는 가린다. 서버는 올린 사람만 읽는 대기 테이블(마이그레이션 0158)에 두고 판별 후 지운다. 팀 원장에는 판별 결과만 남는다.

## 개발과 반영 순서

1. `local/source/`에서 문서와 코드를 고친다. 새 파일은 관리장 전용 경로에 넣는다. SQL을 추가하거나 고치면 `local/migrations.json`에도 적는다.
2. `npm.cmd run integration:verify`로 원본 파일 범위를 확인한다.
3. `npm.cmd run test:integration`을 실행한다. 화면을 바꿨으면 `npm.cmd run test:preview`도 실행한다.
4. `npm.cmd run integration:typecheck`를 실행한다. 인접 Ontology에 설치된 의존성과 공통 인증·DB 타입을 쓴다. 환경 변수·인증 파일은 읽지 않는다.
5. `npm.cmd run integration:status`로 원본과 Ontology를 비교한다. 결과는 같음(`same`), 복사할 파일(`copy`), 충돌(`conflict`) 개수와 경로다.
6. `npm.cmd run integration:prepare`로 `.cache/ontology-handoff/<시각>/`에 검토용 패키지를 만든다. 충돌이 있으면 만들지 않고 파일 목록을 알린다. Ontology 파일은 바뀌지 않는다.
7. 패키지의 `copy` 목록을 검토한 뒤 `node scripts/ontology-handoff.cjs apply <패키지 경로>`를 실행한다.
8. Ontology에서 OS 테스트·빌드를 실행하고 로그인·계정·API 동작을 확인한다. 추가한 SQL은 Ontology의 공용 마이그레이션 저널에 등록한다. 이 도구는 다른 앱이 공유하는 저널을 고치지 않는다.
9. 사용자 승인 뒤에 OS 배포와 main 병합을 한다. 이 도구는 서버 배포, DB 마이그레이션, 공유 시트 게시, 수집 시작을 하지 않는다.

기본 Ontology 경로는 이 저장소 옆의 `../Ontology`다. 다른 체크아웃에는 환경 변수 `ONTOLOGY_CHECKOUT`으로 경로를 준다.

### 반영 판정

`status`와 `prepare`는 반영 범위(관리장 전용 폴더와 스크립트, 관리장 마이그레이션 SQL) 안의 파일마다 아래처럼 판정한다.

| 판정 | 조건 | 반영 |
|---|---|---|
| same | 개발 원본과 Ontology의 파일이 같다. 줄바꿈(CRLF·LF) 차이는 무시한다 | 하지 않는다 |
| copy | Ontology에 파일이 없다. 또는 Ontology 파일이 이 PC에서 직전에 반영한 버전이다. 또는 개발 원본 Git HEAD의 버전이다 | 덮어쓴다 |
| conflict | 위에 해당하지 않는다. Ontology에서 따로 고친 파일이다 | 패키지를 만들지 않는다. 차이를 검토해 Ontology 쪽 수정을 원본에 옮긴 뒤 다시 한다 |

`apply`는 `copy` 파일만 쓴다. 패키지를 만든 뒤 대상 파일이 바뀌었거나 패키지가 바뀌었으면 거부한다. 덮어쓰기 전의 파일은 패키지의 `before-apply/`에 보관하고, 중간에 실패하면 되돌린다. 반영한 버전은 `.cache/ontology-handoff/applied.json`에 기록한다. 파일 삭제는 Ontology에 전파하지 않는다. 필요하면 Ontology에서 직접 지운다.

### 처음 쓰는 PC

반영 기록(`applied.json`)이 없는 PC에서는 Ontology에 이미 있는 파일이 `copy`로 인정되지 않을 수 있다. Git HEAD의 원본과 다르면 `conflict`가 된다. 처음에 한 번 아래를 실행한다.

```powershell
node scripts/ontology-handoff.cjs adopt
```

현재 Ontology와 같은 파일(`same`)을 반영 기록에 등록한다. 다른 파일은 등록하지 않는다. 그 뒤에는 원본을 고쳐도 그 파일들이 `copy`로 판정된다.

## 일괄 검증

```powershell
npm.cmd run loop:verify
npm.cmd run loop:verify:os
```

`loop:verify`는 원본 범위 확인, 통합 테스트, 타입 검사, 문구 검사, 브라우저 회귀, Ontology 반영 상태(충돌 0개) 순으로 실행한다. `loop:verify:os`는 여기에 Ontology의 관리장 테스트(`vitest run`)를 더한다. 반영(apply) 뒤에 쓴다. 결과는 `.cache/loop-verify/latest.json`에 남는다.

## 운영 상태

기준은 [현재 상태](../tasks/current-state.md)의 최신 기록(2026-12-23)이다.

- 정기 수집: 중지 상태다. 운영 수집 작업 3개가 정지돼 있다. 재개는 사용자 승인 대상이다.
- Codex 판별 워커: 2026-12-23 저녁 반영(2cfcaedd) 때 앱과 함께 교체했다. 실행 중인 판별 프롬프트를 확인했다. 현재 실행 여부는 운영 환경에서 확인한다 `[확인 필요]`.
- 검증하지 않은 것: 실제 계정 승인, 운영 DB 수집, 공유 시트 게시는 로컬 미리보기로 검증하지 못한다. OS 환경에서 따로 확인한다.
