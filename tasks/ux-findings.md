# UX 검증 항목 (UX 루프 작업 목록)

2026-12-24 검토(정적 화면·React 셸·서버 문구)에서 나온 항목이다. UX 루프는 위에서부터 `진행` 상태인 **자동** 항목을 고른다.

- 구분: **자동**은 문구·표시·확인창·피드백 변경이다. 저장 데이터와 판별 결과는 바뀌지 않는다. **결정**은 답변 효과, 숨김 범위, 판별 규칙, 시트 구조처럼 데이터가 바뀌므로 사용자 결정이 필요하다.
- 상태: 진행 → 진행 → 완료(커밋) / 보류(사유) / 결정 진행
- 위치는 `os-integration/local/source/` 기준이다.

## 자동

| ID | 내용 | 위치 | 상태 |
|---|---|---|---|
| A01 | 오탈자 '시현 영상' → '시연 영상' | `src/apps/ax-project-manager/StatusOverview.tsx:52`, `public/ax-manager/manager.js:1931` | 완료(2026-12-24) |
| A02 | 화면 테마 이름 '1안 · 팀 업무', '2안 · 현황 → 이번 주'를 보기 이름으로 | `public/ax-manager/manager.js:246-247` | 완료(2026-12-24) |
| A03 | 리뷰함 새로고침 성공 시 '저장됨' 대신 '최신 상태로 불러왔습니다', 실패 시 다시 시도 버튼 | `public/ax-manager/manager.js:2634-2643`, `:1869` | 완료(2026-12-24) |
| A04 | '프로젝트 완료' 버튼에 확인 단계(진행 목록·집계에서 빠짐 안내) | `public/ax-manager/manager.js:2316-2320` | 완료(2026-12-24) |
| A05 | AI 대화 가져오기 오류 코드(too_large, invalid_json 등)를 한국어 문구로 | `src/apps/ax-project-manager/AiChatImport.tsx:30-33` | 완료(2026-12-24) |
| A06 | 계정 관리의 '공유 시트 편집 권한 설정'과 'Google 연결 해제'가 붙어 보임. 줄 분리, 설명 추가, 이름을 '시트 반영 계정으로 지정 (관리자)'로 | `src/apps/ax-project-manager/Accounts.tsx:137-146`, `src/app/ax-manager/sheet-access/route.ts` | 완료(2026-12-24) |
| A07 | Google·GitHub 연결 해제 확인 단계, GitHub 해제 중복 클릭 방지, 404는 이미 해제로 처리 | `Accounts.tsx:60-82`, `GitHubAccounts.tsx:64-73` | 완료(2026-12-25) |
| A08 | 질문 답변 전송 중 버튼 잠금·'보내는 중', 성공 시 결과 안내 | `public/ax-manager/manager.js:3075-3107`, `:3185-3212` | 완료(2026-12-25) |
| A09 | '기타' 버튼 이름을 실제 동작('다른 태스크에 연결…')에 맞추고 종료 질문에서는 숨김 | `public/ax-manager/manager.js:1831`, `freeTextFields` | 완료(2026-12-25) |
| A10 | 409 충돌 처리 통일(분류 폼 경로도 자동 다시 불러오기, 같은 문구) | `public/ax-manager/manager.js:3083-3087`, `:3201` | 완료(2026-12-25) |
| A11 | 질문 종류 이름 통일(태그와 카드: 담당 확인/작성자 확인 등) | `public/ax-manager/manager.js:555-561`, `:1791-1798` | 완료(2026-12-25) |
| A12 | 완료 여부 질문 버튼·결과 문구를 검토함과 상세에서 통일 | `public/ax-manager/manager.js:1866`, `:2016` | 완료(2026-12-25) |
| A13 | 업무 계정 미연결 시 비활성 답변 버튼 옆에 '업무 계정 연결하기' 버튼 | `public/ax-manager/manager.js:1828-1853` | 완료(2026-12-25) |
| A14 | 연결 실패 화면의 gws-work·OAuth·GitHub App·AX_TF 노출, '설정을 확인하세요'를 주체 있는 문구로 | `src/lib/ax-manager/accounts.ts:115-142`, `src/app/api/ax-manager/**/callback`, `teamDrive.ts` | 완료(2026-12-25) |
| A15 | OAuth 복귀 후 '연결 완료' 안내 1회, `account` 쿼리 제거 | `src/apps/ax-project-manager/index.tsx:55`, `ChatSpacePicker.tsx:40-51` | 완료(2026-12-25) |
| A16 | 관리장 시트: 탭 0개일 때 끝나지 않는 로딩, 401/403에 '잠시 후' 안내 → 상태 구분 | `src/apps/ax-project-manager/SheetReader.tsx:102-147` | 완료(2026-12-25) |
| A17 | 용어집 적용: 프로젝트 종료/태스크 완료, 작업 내역, 마감/예상 종료, 빈 값 표기, '미상' 통일 | 문구 검사 규칙 `term-*` | 진행(11회차 작업 내역 시각·날짜 없음, 주간 보고 표 '마감'·빈 칸 '–'. 12회차 manager.js 빈 값 '—' 6곳·표/정의 목록 '미정' 3곳, `StatusOverview.tsx` 표 '미정' 2곳 → '–'. 남은 것: '작업자 미상'(용어집에 표기 없음, `model.js:85` 비교 값과 얽힘), `term-hide`(용어집에 숨김 표기 없음), 문장 속 빈 날짜 '–'(`manager.js:1218` '12/1~–'·'담당 미정', `:1049`·`:1271` '출처 · –', `:2032`, `:1357` → '날짜 없음'·'마감 없음'), `:1164` 담당 없을 때 아바타 '미'·툴팁 '미정', `:1407` '담당자 미정', `:1790` '소속 미정', `model.js` '일정 미정'·'배정~미정'(A18과 함께)) |
| A18 | 날짜 표기 통일(짧은·긴 표기, 기간 구분자, 해 넘김 연도) | `public/ax-manager/manager.js`, `model.js:173-227` | 진행(13회차 짧은 날짜 '12.09' → '12/9', 기간 구분자 '~'·' ~ ' → '–'(계획·실제 기간, 편집 모드, 태스크 행, 프로젝트 기간, 주간 보고 글), ' 배정~미정' → ' 배정 · 마감 없음'. 남은 것: 해 넘김 연도(짧은 표기에 붙일 연도 형식이 용어집에 없음 → 용어집 제안 먼저), `model.js:246` 종료 프로젝트 기간 '–미정'·`:750` '종료 예정 미정'(A17과 함께), 한쪽 날짜만 있는 계획 기간 '12/7–'의 브라우저 검사(합성 데이터에 그런 태스크 없음)) |
| A19 | 긴 이름 말줄임표와 title(text-overflow: clip 17곳) | `public/ax-manager/styles.css` | 대기 |
| A20 | 색으로만 구분하는 상태(단계 칩, 마감 임박)에 글자·aria 추가, 히트맵 범례 숫자 | `styles.css:7897`, `manager.js:785-811`, `:1576` | 대기 |
| A21 | '모두 확인했습니다' 빈 상태 아이콘, '저장됨' 표시 자동 사라짐 | `public/ax-manager/manager.js:424`, `:543` | 완료(2026-12-25) |
| A22 | 관리자 화면 제목·뒤로 가기 버튼 모두 '프로젝트 이동' → 구분 | `public/ax-manager/manager.js:1363`, `:1403` | 완료(2026-12-25) |
| A23 | 팀 계정 없는 사용자의 첫 화면(프로젝트 현황)에 업무 계정 연결 안내 배너 | `src/apps/ax-project-manager/index.tsx:261`, `StatusOverview.tsx` | 대기 |
| A24 | 워크스페이스 만들기 확인 단계, 403 문구를 실제 사유로, 다시 시도 버튼, INSUFFICIENT_SCOPE 노출 제거. 같은 흐름의 '팀 관리자에게'(`WorkspaceSetup.tsx:20`)를 '관리장 운영자에게'로, 서버의 'OS 워크스페이스 설정을 확인하세요'(`workspaceSetup.ts:66`)도 주체 있는 문구로(8회차 검토 지적) | `WorkspaceSetup.tsx:18-76`, `src/lib/ax-manager/workspaceSetup.ts:66` | 대기 |
| A25 | Chat 스페이스 선택: 저장 안 한 변경 표시, 새로고침 전 확인 | `ChatSpacePicker.tsx:25-141` | 대기 |
| A26 | 수집 경고의 `${task.kind}` 노출을 사람 이름으로 | `src/lib/ax-manager/autoSources.ts:1562` | 완료(2026-12-24) |
| A27 | 15초 자동 갱신 중 권한 오류 시 안내 없이 새로고침 → 배너 | `public/ax-manager/manager.js:2967-2969`, `:3117-3126` | 대기 |
| A28 | 미리보기에 '계정 연결됨' 상태 추가(계정 관리 메뉴·수집 상태 화면을 캡처할 수 있게) | `scripts/manager-preview.cjs`, `scripts/ux-capture.cjs` | 대기 |
| A29 | 질문 모음을 가리키는 '확인 요청'을 용어집대로 '검토 필요'로(참여자별 태스크 표 머리글, 빈 검토함 안내, 관리장 시트 안내, 답변 오류 문구). 고친 뒤 문구 검사 규칙 `term-review-request`(패턴 '확인 요청') 추가. 시트 열 이름은 D16 | `public/ax-manager/manager.js:685`, `:1954`, `SheetReader.tsx:189`, `src/lib/ax-manager/autoJudgmentReview.ts:122` | 대기 |
| A30 | 계정 화면 'Google 연결 설정 필요'에 주체가 없음 → 팀원이 할 일이 없다는 안내('관리장 운영자가 Google 연결을 설정하면 연결할 수 있습니다' 등). GitHub의 '현재 GitHub 연결을 사용할 수 없습니다'와 맞춤 | `src/apps/ax-project-manager/Accounts.tsx:157`, `GitHubAccounts.tsx` | 대기 |
| A31 | 업무 현황 요약 카드의 '태스크 상세' 버튼과 바로 아래 접힌 '태스크 상세' 패널 제목이 같은 이름으로 두 번 보임 → 하나로 합치거나 버튼 이름을 '태스크 상세 펼치기'처럼 구분 | `public/ax-manager/manager.js`(주간 요약 카드), 캡처 `member-desktop-work.png` | 대기 |
| A32 | 검토함 답변 뒤 스크린리더 안내와 포커스: render가 innerHTML을 통째로 바꿔 `role="status"`에 미리 든 문구가 읽히지 않을 수 있고(헤더 상태와 중복), 답한 폼이 사라지면 포커스가 대화상자 밖(body)으로 나감 → 상태 문구를 렌더 뒤에 채우고 포커스를 다음 항목이나 검토함 제목으로. '답변을 저장했습니다.'가 다음 저장 전까지 남는 것도 함께 정리 | `public/ax-manager/manager.js`(`reviewDrawer`, `reloadWith`, render) | 대기 |
| A33 | 검토함 자유 입력 폼이 태스크를 '업무'로 부름('기존 업무', '업무에 연결') → '기존 태스크', '태스크에 연결'. 같은 화면의 '판단 근거'('근거'로), 보기 전용 담당자 빈칸의 '작성자 확인 필요'(담당자를 가리키므로 '담당자 확인 필요')도 함께 | `public/ax-manager/manager.js`(`freeTextFields`, 완료 질문 카드, `ownerText`) | 대기 |
| A34 | 셸 밖에서 연 관리장(`/ax-manager/index.html` 직접 열기)에서는 '업무 계정 연결하기'와 계정 설정 버튼이 부모 창이 없어 아무 일도 하지 않음(검토함만 닫힘) → 셸 밖이면 `/ax-manager` 계정 화면 링크로. 검토함을 닫을 때 포커스가 '검토 필요' 버튼으로 돌아가는지도 jsdom 테스트에서 확인되지 않음(7회차, 3회 시도 후 검사 뺌) → 브라우저 회귀로 확인 | `public/ax-manager/manager.js`(`connect-account`, `settings`, `close`) | 대기 |
| A35 | GitHub 토큰 교환 실패를 한 문구('GitHub 계정 연결을 마치지 못했습니다. 관리장에서 다시 연결하세요')로 보여 줌. 받은 토큰이 읽기 전용 앱 토큰이 아닌 경우는 팀원이 다시 연결해도 안 되는 운영자 설정 문제 → 이 경우만 '관리장 운영자에게 문의하세요'로 나눔(8회차 검토 지적) | `src/lib/ax-manager/githubApi.ts`(`exchangeGithub`) | 대기 |
| A36 | 관리장 시트가 400(`invalid_workspace`, `invalid_limit`)에도 '잠시 후 다시 확인합니다'를 보여 줌. 다시 읽어도 회복되지 않으므로 '관리장 운영자에게 문의하세요'로(10회차 검토 지적, 화면에서 거르는 값이라 실제로는 드묾) | `src/apps/ax-project-manager/SheetReader.tsx`(`failureMessages`) | 대기 |
| A37 | 프로젝트 목록 행의 '태스크 3 · 기록 6'이 작업 내역을 '기록'으로 부름(용어집: '작업 내역') → '작업 내역 6'. 고친 뒤 문구 검사 규칙(패턴 '· 기록 ') 추가(12회차 캡처 `admin-desktop-work.txt`) | `public/ax-manager/manager.js:815`, `:949` | 대기 |
| A38 | 서비스 이름이 셸 'AX팀 프로젝트 관리장', 바닥글 'AX 프로젝트 관리장', 용어집 'AX팀 관리장'으로 제각각 → 바닥글을 셸 제목과 맞춤(셸 제목을 바꿀지는 용어집 '제목 외' 해석에 따름, 12회차 캡처) | `public/ax-manager/manager.js:2323`(page-footer) | 대기 |

## 결정 (사용자 결정 전에는 구현하지 않음)

| ID | 내용 | 근거 위치 | 상태 |
|---|---|---|---|
| D01 | '진행 중' 답변이 아무 효과 없음 → in_progress로 바꿀지, 선택지 이름을 바꿀지 | `src/lib/ax-manager/reviewAnswer.ts:260` | 완료(2026-12-24) |
| D02 | 합치기·이동·이름 변경 제안 전용 선택지(합치기/따로 두기 등) | `consolidate.ts:331-337`, `judgmentOutcome.ts:35-40` | 완료(2026-12-24) |
| D03 | AI가 만든 선택지를 허용 목록으로 제한 | `autoJudgmentModel.ts:76`, `reviewAnswer.ts:268-295` | 완료(2026-12-24) |
| D04 | '이 팀 업무 아님' 숨김 범위(파일 전체 → 탭), 영향 미리보기, 숨김 해제 | `judgmentOutcome.ts:31-33`, `reviewAnswer.ts:358-387` | 완료(2026-12-24) |
| D05 | '계획일 뿐'의 작업 내역 삭제를 숨김으로, 이후 차단 범위 | `reviewAnswer.ts:323-354` | 완료(2026-12-24) |
| D06 | 수집 상태를 문자열 정규식 대신 코드 값으로 저장하고 실패·승인 필요를 표시 | `collectionStatus.ts:1-7`, `autoWorker.ts:370-380` | 완료(2026-12-24) |
| D07 | 시트 상태 값을 화면 상태(예정·지연·확인 필요 등)와 같게 | `autoSheetProjection.ts:149` | 완료(2026-12-24) |
| D08 | 변경 이력 시트의 영어 사유·영문 상태·UTC 시각 | `autoSheetProjection.ts:486-507` | 완료(2026-12-24) |
| D09 | 완료 답변의 완료일 기본값(답한 날 → 마지막 작업일) | `reviewAnswer.ts:280` | 완료(2026-12-24) |
| D10 | resolved 질문을 처리 완료로 셈(시트·수집 결과 보고) | `autoSheetProjection.ts:418`, `collectionReport.ts:79` | 완료(2026-12-24) |
| D11 | 진척 숫자 분모 통일(태스크 N개 vs 집계 대상) | `manager.js:740`, `model.js:113-135` | 완료(2026-12-24) |
| D12 | 시트 반영 계정 상태 표시와 해제 시 경고(관리자 한 명뿐일 때 시트 갱신 중단) | `autoWorker.ts:276-290`, `accountsRepo.ts` | 완료(2026-12-24) |
| D13 | gws-work 계정이 계정 목록에 나오지 않음(이 연결을 계속 쓰는지) | `src/app/api/ax-manager/accounts/route.ts:15-16` | 해소(2026-12-24, gws-work 연결 코드 삭제 결정) |
| D14 | 높은 신뢰도 자동 합치기·이동의 사유 기록과 '자동 처리됨' 표시 | `consolidate.ts:198-205` | 완료(2026-12-24) |
| D15 | 시트 '이번 주·다음 주' 탭 이름과 '멈춤', '완료 기준' 열 | `autoSheetProjection.ts:15-305` | 완료(2026-12-24) |
| D16 | 수집 결과 보고의 '열린 확인 요청' 항목 이름을 '검토 필요'로 바꿀지(시트·보고 구조에 닿는 이름이라 A29에서 뺌) | `src/lib/ax-manager/collectionReport.ts:242` | 결정 대기 |
| D17 | 시트 '확인·정정' 행의 완료 질문 기본 문구 '완료 여부 확인'을 화면과 같은 '완료 확인'으로 바꿀지(A12에서 화면만 바꿈, 시트 게시 값이 바뀜) | `src/lib/ax-manager/autoSheetProjection.ts:507` | 결정 대기 |
