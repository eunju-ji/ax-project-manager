# AX 프로젝트 관리장

[새 Paseo 세션용 인수인계](prompts/02-resume.md)

[수집·판별 기준](prompts/04-ledger-classification.md)

[초기 설정·판별 규칙·운영 인수인계](docs/design/관리장-초기화와-업데이트.md)

[현재 구현과 검증 결과](docs/project-review/CURRENT_IMPLEMENTATION.md)

## 개발 위치 · 2026-12-14

관리장 화면·기능 구현과 검증은 이 저장소에서 진행한다. [OS 연동 개발 안내](os-integration/README.md)에 실행·검증·Ontology 반영 명령이 있다.

| 위치 | 역할 |
| --- | --- |
| `app/` | 기존 독립 앱 형식 |
| `os-integration/local/source/` | OS 연동 앱의 화면·API·수집·판별 개발 원본 |
| `os-integration/baselines/local-20261214/` | 기존 Ontology 로컬 수정본 보존 |
| `os-integration/baselines/production-20261214/` | 운영 화면 파일과 이미지 보존 정보 |

로컬 OS 화면은 `npm.cmd run preview:local` 후 http://127.0.0.1:8771, 운영판 화면 보존본은 `npm.cmd run preview:production` 후 http://127.0.0.1:8772 에서 동일한 예시 데이터로 확인한다. 계정 연결·DB·Codex 실제 동작은 OS 연동 환경에서 별도로 검증한다.

운영의 자동 수집·판별·시트 게시 예약은 2026-12-13 사용자 요청으로 중지했다. 아래 기능 설명은 보존된 기존 구현의 설명이며 새 판별 설계의 확정 요구사항을 뜻하지 않는다.

## 보존된 기존 관리장

팀원은 Ontology OS의 **내 업무 계정**에서 자신의 Google·GitHub 계정을 연결한다. 같은 사람이 계정을 여러 개 연결해도 팀 관리장에는 OS 사용자 한 명으로 표시된다. 연결 계정 목록과 해제 기능은 본인에게만 보이고, 같은 관리장에 참여한 팀원은 프로젝트와 태스크를 함께 본다.

Google Drive·Gmail·선택한 Chat 스페이스와 GitHub App에 허용한 저장소가 수집 대상이다. 연결 직후 첫 수집을 예약한다. 마이그레이션 0152가 적용된 환경의 정기 수집은 한국시간 11:30·15:00·20:00이다. AI는 새 자료를 기존 팀 기록과 대조해 태스크를 추가하거나 기존 업무에 근거를 연결한다. 한 계정에 읽을 저장소가 없어도 다른 계정의 수집은 계속된다. 팀 기록은 OS의 PostgreSQL에 저장하며, 지정된 공유 시트 한 개에 게시한다. 자동 게시가 꺼져 있으면 시트에는 마지막으로 게시한 내용이 남는다.

이 저장소에 기획·판별 규칙·독립 앱과 OS 연동 개발 원본이 있다. 실제 OS 실행 시 인접한 Ontology가 공통 로그인·DB 연결과 배포 환경을 제공한다. [로컬 관리장 열기](http://127.0.0.1:3000/ax-manager)
