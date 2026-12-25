# 현재 상태

2026-12-24 기준. 새 세션은 이 파일부터 읽는다. 날짜별 이력은 쓰지 않는다. Git 기록이 이력이다.

## 운영

- 반영 버전: Ontology `2cfcaedd`(2026-12-23 17:48 KST, Ontology PR #318 병합)로 보인다. 이때 마이그레이션 0160을 적용하고 앱과 Codex 판별 워커를 함께 교체했다. 근거는 반영 세션 로그이고 운영 `/api/healthz`로 다시 확인하지 않았다 `[확인 필요]`.
- 반영 방법: 문서의 `deploy-vm.sh`가 아니라 임시 폴더의 릴리스 스크립트(빌드 → 전송 → 유휴 확인 후 컨테이너 교체 → 공개 확인)를 썼다. 서버·DB 자격과 Ontology PR 병합은 사용자 손이 필요하다.
- 정기 수집: 중지 상태다. 운영 수집 작업 3개가 정지돼 있다. 재개는 사용자 승인 대상이다.
- 운영에 반영하지 않은 것: 2026-12-24 원본 변경 전부(UX 루프 결과, 파일 정리와 gws-work 삭제, 결정 항목 D01–D15, 타임라인 작업). 새 DB 마이그레이션은 없다.

## 개발

- 브랜치 `chore/ux-verification-loop`, PR #13. main 병합은 사용자가 한다.
- 개발 원본은 `os-integration/local/source/`다. 반영 절차와 명령은 [OS 연동 개발 안내](../os-integration/README.md)를 따른다.
- 결정 항목 D01–D12, D14, D15를 구현했다(D13은 gws-work 삭제로 해소).
- 타임라인 '기간' 막대 통합, '계획 확인' 질문, '대기' 프로젝트 상태를 구현했다(요구 문서 `../Ontology/deliverables/ax-manager-handoff/project-timeline-and-review.md`). 로컬 Ontology에 반영해 OS 관리장 테스트 467개 통과(13개는 DB가 필요해 건너뜀), 타입 오류 0을 확인했다. 판별 규칙은 [판별 규칙](../docs/판별-규칙.md)에 있다.
- 사용자 검토 대기: 로컬 결과를 본 뒤 운영 반영을 결정한다. 확인이 필요한 정책 선택은 PR #13 본문과 마지막 보고에 정리했다.

## UX 루프

- Paseo 스케줄 `6ef9870d`가 [운영 절차](../docs/runbooks/ux-loop.md)대로 실행한다. 위 작업 동안 일시정지했다.
- 자동 항목 진행은 [ux-findings.md](ux-findings.md), 실행 기록은 [ux-loop-log.md](ux-loop-log.md)에 있다.

## 남은 일

- 타임라인·계획 확인 결과의 사용자 검토.
- 운영 반영, 수집 재개, main 병합은 사용자 승인 뒤에 한다.
