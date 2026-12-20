# ADR-027 · 관리자 프로젝트 분류 보드

2026-12-21 · 로컬 OS 검증

개인 업무 계정의 연결·수집 설정은 기존 `/ax-manager?view=accounts`에서 연다. 팀 워크스페이스 관리자는 `/ax-manager?view=admin`에서 기존 프로젝트 카드를 ‘본부 프로젝트’, ‘프로젝트’, ‘AX운영’ 사이로 옮긴다. 이동할 때 기존 정정 API에 프로젝트 ID, 버전과 새 구분만 전달한다. 로그인 후 관리자 페이지로 복귀하며 서버는 기존 워크스페이스 관리자 권한을 검사한다.

GitHub Projects에서 카드를 열로 옮겨 속성을 바꾸는 동작과 Trello의 드래그·이동 메뉴를 참고했다. 마우스는 드래그, 키보드와 터치는 카드의 이동 메뉴를 사용한다. 오래된 버전에서 이동하면 최신 목록을 다시 읽어 재시도한다. [GitHub Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout) · [Trello](https://support.atlassian.com/trello/docs/moving-cards-or-lists/)

프로젝트 카드에는 제목, 담당자, 태스크 수를 표시한다. 프로젝트 수가 한쪽에 몰려 있어도 목록을 훑기 쉽도록 일반 프로젝트 칸을 넓히고, 본부 프로젝트와 AX운영은 옆에 이동 대상으로 배치했다. 카드 제목을 누르면 같은 관리자 화면에서 태스크와 작업기록을 확인한다. 상세 주소의 `project` 값은 새로고침·브라우저 탐색·로그인 후 복귀에 사용한다. 카드의 정보 배치와 그룹별 수량 표시는 Linear의 프로젝트 보드를 참고했다. [Linear 보드 레이아웃](https://linear.app/docs/board-layout)

로컬에서 `npm run preview:edit -- --ledger <원장 사본 경로>`를 실행하고 `http://127.0.0.1:8771/ax-manager?view=admin`을 열면 업무 현황, 관리자, 관리장 시트, 업무 계정 연결을 같은 메뉴에서 확인할 수 있다. 이동은 지정한 사본에 저장한다. 실데이터 원장 사본은 저장소 밖에 둔다.

관리자 상세에는 프로젝트가 무엇을 달성하려는지 먼저 표시한다. 원장의 목적·결과와 담당자를 상단에 두고, 업무 범위에는 프로젝트에 연결된 모든 태스크를 표시한다. 최근 작업은 날짜순 최대 다섯 건이며 각 행에서 해당 태스크의 전체 기록을 연다. Linear의 프로젝트 개요에서 요약·속성·자료의 배치를 참고했다. [Linear 프로젝트 개요](https://linear.app/docs/projects)
