# Ontology OS 연동 개발

관리장 개발과 검증의 기준 폴더는 `ax-project-manager`다. 승인된 결과를 Ontology 저장소에 반영한 뒤 OS의 빌드·검증·배포 절차를 사용한다.

## 세 가지 형식

| 위치 | 용도 |
| --- | --- |
| `../app/` | 기존 독립 실행 앱. 자체 화면·API·저장 형식을 유지한다. |
| `local/source/` | OS 내장 앱 개발 원본. 2026-12-14의 Ontology 로컬 수정본에서 가져왔다. Next.js 화면·API, 판별·수집, SQL, 테스트를 원래 경로로 보유한다. |
| `baselines/local-20261214/` | 수정 전 로컬 OS 관리장 코드 보존본. SHA-256 목록으로 원래 바이트를 확인한다. |
| `baselines/production-20261214/` | 운영에서 읽은 HTML·JS·CSS 5개와 배포 이미지 식별자. 배포된 형태 그대로 보존한다. 원래 TypeScript 소스로 간주하지 않는다. |

기존 독립 앱과 OS 연동 개발본은 서로 다른 실행 형식이다. `app/src/app.ts`를 수정하면 독립 앱에 반영되고, OS 내장 화면은 `local/source/public/ax-manager/manager.js`에서 수정한다. 두 형식을 자동 변환하거나 서로 덮어쓰지 않는다. 이후 신규 화면을 어느 형식에 구현할지는 작업별로 먼저 명시한다.

OS 계정 연결·시트 화면은 `local/source/src/apps/ax-project-manager/`, 자료 수집·판별·원장 처리는 `local/source/src/lib/ax-manager/`, API는 `local/source/src/app/api/ax-manager/`에서 구현한다. 보존본 파일은 새 개발에 직접 수정하지 않는다.

## 로컬에서 화면 확인

프로젝트 루트에서 실행한다.

```powershell
npm.cmd run preview:local
# http://127.0.0.1:8771
npm.cmd run preview:production
# http://127.0.0.1:8772
npm.cmd run preview:standalone
# 기존 독립 앱, http://127.0.0.1:8765
```

8771과 8772는 같은 합성 데이터를 화면에 전달한다. `npm.cmd run preview:edit`(8771)는 주간 보고의 날짜 입력을 메모리에서 저장해 볼 수 있다. 서버를 다시 켜면 예시 데이터로 돌아간다. 파일을 저장하면 새로고침해서 확인할 수 있다. 이 미리보기는 프로젝트 본문 화면 검증용이다. Google·GitHub 연결, 실제 DB, 공유 시트, Codex를 호출하지 않으며 쓰기 요청은 405로 거부한다. 업무 계정 연결 등 React 화면과 실제 API 동작은 아래 OS 연동 절차에서 검증한다. 독립 앱의 기존 개발 서버 실행 방식은 `app/README.md`를 따른다.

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

1. `app/` 또는 `os-integration/local/source/`의 대상 형식을 선택한다. 이관한 OS 관리장 기능은 후자를 원본으로 사용한다.
2. 문서와 코드를 수정한다. 새 파일은 관리장 전용 경로에 넣는다. 수정·추가한 SQL은 `local/migrations.json`에도 기록한다.
3. `npm.cmd run integration:verify`, `npm.cmd run test:integration`, `npm.cmd run integration:typecheck`를 실행한다. 타입 검사는 인접 Ontology의 설치된 의존성과 공통 인증·DB 타입을 사용한다. 환경변수·인증 파일은 읽지 않는다.
4. `npm.cmd run integration:status`로 원본과 Ontology를 비교한다. 로컬 보존 시점 이후 Ontology에서 다른 수정이 들어온 파일은 `conflict`로 표시된다.
5. `npm.cmd run integration:prepare`로 `.cache/ontology-handoff/`에 검토용 패키지를 만든다. Ontology 파일은 아직 바뀌지 않는다.
6. 차이를 검토한 뒤 `node scripts/ontology-handoff.cjs apply <패키지 경로>`를 실행해 로컬 Ontology에 반영한다. 준비 이후 대상이 바뀌면 반영을 거부한다. 이전 대상 파일은 패키지의 `before-apply/`에 보관한다. 파일 삭제는 자동 전파하지 않는다.
7. OS의 테스트·빌드를 실행하고 로컬 OS에서 로그인·계정·API 동작을 검증한다. SQL이 추가되면 Ontology의 공용 마이그레이션 저널에 `local/migrations.json`의 해당 항목을 검토해 등록한다. 반영 도구는 다른 앱이 공유하는 저널을 덮어쓰지 않는다.
8. 사용자 승인 후 OS 배포와 Git main 병합을 진행한다. 이 도구는 서버 배포·DB 마이그레이션·공유 시트 게시·수집 시작을 실행하지 않는다.

기본 Ontology 경로는 이 저장소 옆의 `../Ontology`다. 다른 로컬 체크아웃에는 `ONTOLOGY_CHECKOUT`으로 대상 경로를 지정한다. 이미 반영한 뒤 추가로 원본이 변경돼 충돌하면, 이전 패키지와 실제 대상의 차이를 검토해 새로운 기준을 명시적으로 캡처한다. 기존 보존본을 수정해서 충돌을 없애지 않는다.

## 보존 범위와 현재 상태

- 로컬 보존본은 관리장 전용 코드 195개다. 인증 설정·`.env`·계정 토큰·실사용자 데이터·node_modules·Next 빌드 결과는 복사하지 않았다. 기존 Ontology 파일은 그대로 두었다.
- 운영 이미지 아카이브는 서버 `/home/axvm1/ax-manager-backups/ontology-preserved-20261214.tar`다. 운영 화면의 컨테이너 내 변경은 운영 보존본의 `source/public/ax-manager/`에 있다. 원복 시 이미지와 화면 파일을 함께 검토한다. 실제 인증 설정은 기존 운영 환경에서 관리한다.
- 기존 중지 시점 DB 백업은 서버 `/home/axvm1/ax-manager-backups/stop-20261213-1216.json`에 보관돼 있다. 이 작업은 DB를 초기화하거나 원장을 이관하지 않았다.
- 운영 수집·시트 게시 작업 5개는 중지 상태이며 Codex 판별 컨테이너도 정지돼 있다. 새 판별 방식은 아직 구현하지 않았다.
- 로컬의 자동 시연 녹화 관련 기능은 개발본에 포함돼 있다. 운영 배포 여부는 별도 검증 대상이다.
- 운영 데이터·환경변수를 독립 앱 데이터 형식으로 변환하지 않았다. 개발용 두 화면에는 동일한 예시 데이터만 사용한다.
