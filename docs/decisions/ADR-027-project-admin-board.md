# ADR-027 · 관리자 프로젝트 분류 보드

2026-12-21 · 로컬 OS 검증

개인 업무 계정의 연결·수집 설정은 기존 `/ax-manager?view=accounts`에서 연다. 팀 워크스페이스 관리자는 `/ax-manager?view=admin`에서 기존 프로젝트 카드를 ‘본부 프로젝트’, ‘프로젝트’, ‘AX운영’ 사이로 옮긴다. 이동할 때 기존 정정 API에 프로젝트 ID, 버전과 새 구분만 전달한다. 로그인 후 관리자 페이지로 복귀하며 서버는 기존 워크스페이스 관리자 권한을 검사한다.

GitHub Projects에서 카드를 열로 옮겨 속성을 바꾸는 동작과 Trello의 드래그·이동 메뉴를 참고했다. 마우스는 드래그, 키보드와 터치는 카드의 이동 메뉴를 사용한다. 오래된 버전에서 이동하면 최신 목록을 다시 읽어 재시도한다. [GitHub Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-board-layout) · [Trello](https://support.atlassian.com/trello/docs/moving-cards-or-lists/)
