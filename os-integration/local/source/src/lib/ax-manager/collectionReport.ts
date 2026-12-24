import { createHash } from 'node:crypto';

const { kstMinute } = require('./kstTime.cjs') as { kstMinute(v?: string): string };

export const reportTitle = '업데이트 결과';
export const reportHeaders = ['구분', '판별 결과', '자료 수', '프로젝트', '태스크', '확인 내용'];

type Receipt = {
  key: string;
  sourceKey?: string;
  outcome?: 'linked' | 'ignored' | 'question';
  deferred?: boolean;
};
// v6 receipts record an outcome; a pending question is the only remaining hold.
const held = (r: Receipt) => (r.outcome ? r.outcome === 'question' : !!r.deferred);
type Ledger = {
  lastCollectionAudit?: {
    checkedAt: string;
    capturedAt?: string;
    sources?: { name: string; count: number }[];
    inspected: number;
    sameRevision: number;
    differentRevision: number;
    absent: number;
    outsideSnapshot: number;
    gaps: { service: string; ref: string; older: boolean }[];
  };
  autoEvidence?: Receipt[];
  tasks?: { task_id: string; title?: string; project_id: string }[];
  projects?: { project_id: string; name?: string }[];
  sources?: { source_key: string; title?: string; kind?: string; availability?: string }[];
  links?: { evidence_key: string; target_type: string; target_id: string; status: string }[];
  worklogs?: { worklog_id: string; task_id: string }[];
  history?: {
    entity_type: string;
    entity_id: string;
    before?: unknown;
    actor_id?: string;
    basis?: string[];
  }[];
  reviews?: {
    kind: string;
    team_safe?: boolean;
    basis_links?: string[];
    status?: string;
    proposed_title?: string;
    proposal?: string;
    proposed_project?: string;
  }[];
};
// Use only team-visible task names in details. Receipts of private or unrelated
// activity contribute to counts without exposing subjects, addresses or excerpts.
export function collectionReport(dataset: object, through?: number) {
  const d = dataset as Ledger;
  const evidence = (d.autoEvidence ?? []).slice(0, through);
  const tasks = new Map(d.tasks?.map((t) => [t.task_id, t]));
  const projects = new Map(d.projects?.map((p) => [p.project_id, p.name]));
  const sources = new Map(d.sources?.map((s) => [s.source_key, s]));
  const logs = new Map(d.worklogs?.map((l) => [l.worklog_id, l.task_id]));
  const created = new Map(
    d.history
      ?.filter((h) => h.entity_type === 'tasks' && h.before === null && h.actor_id === 'system')
      .map((h) => [h.entity_id, new Set(h.basis)]),
  );
  const targets = new Map<string, Set<string>>();
  for (const l of d.links ?? []) {
    if (l.status !== 'confirmed') continue;
    const id =
      l.target_type === 'task'
        ? l.target_id
        : l.target_type === 'worklog'
          ? logs.get(l.target_id)
          : undefined;
    if (!id || !tasks.has(id)) continue;
    const set = targets.get(l.evidence_key) ?? new Set();
    set.add(id);
    targets.set(l.evidence_key, set);
  }
  // A question closed by an answer (decided) or by later evidence (resolved) is handled.
  const openReviews =
    d.reviews?.filter(
      (r) =>
        r.kind === 'classification' &&
        r.team_safe &&
        r.status !== 'decided' &&
        r.status !== 'resolved',
    ) ?? [];
  const reviews = new Set(openReviews.flatMap((r) => r.basis_links ?? []));
  // Exclusions a person chose by answering a question, as opposed to the AI's judgment.
  const answered = new Set(
    d.reviews?.filter((r) => r.status === 'decided').flatMap((r) => r.basis_links ?? []) ?? [],
  );
  const categories = [
    '업무 연결',
    '일부 연결·일부 보류',
    '판단 보류',
    'AI가 제외',
    '사람이 제외',
    '연결 대상 미확인',
  ];
  const counts = new Map(categories.map((c) => [c, 0]));
  const details: (string | number)[][] = [];
  const receipts = new Set(evidence.map((e) => e.key));
  const unlinked: (string | number)[][] = [];
  let reviewCount = 0;
  for (const [index, r] of evidence.entries()) {
    const links = r.sourceKey ? targets.get(r.sourceKey) : undefined;
    const category = r.sourceKey
      ? links?.size
        ? held(r)
          ? categories[1]
          : categories[0]
        : categories[5]
      : held(r)
        ? categories[2]
        : answered.has(r.key)
          ? categories[4]
          : categories[3];
    counts.set(category, (counts.get(category) ?? 0) + 1);
    if (reviews.has(r.key)) reviewCount++;
    const ref = createHash('sha256').update(r.key).digest('hex').slice(0, 12);
    const service =
      (
        {
          drive: 'Drive',
          gmail: 'Gmail',
          chat: 'Chat',
          github: 'GitHub',
          ai: 'AI 대화',
        } as Record<string, string>
      )[r.key.split(':')[0]] ?? '업무 자료';
    const reference = service + ' · #' + (index + 1) + ' · ' + ref;
    if (links?.size || r.sourceKey) {
      for (const id of links?.size ? links : ['']) {
        const task = tasks.get(id);
        const src = sources.get(r.sourceKey!);
        const publicTitle =
          src?.kind === 'file' && src.availability === 'available' ? src.title : '';
        details.push([
          reference,
          task ? (created.get(id)?.has(r.key) ? '태스크 생성 근거' : '태스크 연결') : category,
          '',
          projects.get(task?.project_id ?? '') ?? '',
          task?.title ?? '',
          [publicTitle, held(r) ? '일부 판단 보류' : ''].filter(Boolean).join(' · '),
        ]);
      }
    } else {
      unlinked.push([
        reference,
        category,
        '',
        '',
        '',
        reviews.has(r.key) ? '확인·정정 요청 있음' : '',
      ]);
    }
  }
  const notes = [
    '현재 태스크 또는 작업 기록에 연결',
    '업무 연결과 보류 판단이 함께 있음',
    '근거가 충분하지 않아 반영 보류',
    'AI가 자료를 읽고 팀 업무 반영에서 제외',
    '사람이 검토함에서 답해 제외',
    '반영 표시는 있지만 현재 태스크 연결을 찾을 수 없음',
  ];
  const audit = through === undefined ? d.lastCollectionAudit : undefined;
  const coverage = audit
    ? [
        ['원본 대조', '대조 시각', '', '', '', kstMinute(audit.checkedAt) || audit.checkedAt],
        ...(audit.capturedAt
          ? [['원본 대조', '원본 조회 시각', '', '', '', kstMinute(audit.capturedAt) || audit.capturedAt]]
          : []),
        ...(audit.sources ?? []).map((s) => [
          '원본 대조',
          s.name + ' 원본',
          s.count,
          '',
          '',
          '원본 조회 시점에 접근 가능한 자료',
        ]),
        [
          '원본 대조',
          '수집기가 반환한 고유 자료',
          audit.inspected,
          '',
          '',
          '대조 당시 연결 계정·선택 범위',
        ],
        [
          '원본 대조',
          '같은 버전 판별 완료',
          audit.sameRevision,
          '',
          '',
          '원본 자료와 판별 기록의 버전 일치',
        ],
        ['원본 대조', '버전 다름', audit.differentRevision, '', '', '자료는 기록됐고 버전이 다름'],
        [
          '원본 대조',
          '판별 기록 없음',
          audit.absent,
          '',
          '',
          '이 자료를 반환했지만 판별 기록을 찾지 못함',
        ],
        [
          '원본 대조',
          '이번 대조 범위 밖의 기록',
          audit.outsideSnapshot,
          '',
          '',
          '관리장에 남아 있는 다른 자료',
        ],
        ...audit.gaps.map((g) => [
          g.service + ' · ' + g.ref,
          g.older ? '버전 다름' : '판별 기록 없음',
          '',
          '',
          '',
          '원본 대조 시점',
        ]),
      ]
    : [];
  return [
    [
      '집계',
      '누적 판별 자료',
      evidence.length,
      '',
      '',
      '고유 자료별 최신 판단. 아래 여섯 분류의 합계',
    ],
    ...categories.map((c, i) => ['집계', c, counts.get(c)!, '', '', notes[i]]),
    ['참고', '확인·정정에 열린 자료', reviewCount, '', '', '위 분류와 중복될 수 있음'],
    ...coverage,
    ...details,
    ...openReviews
      .filter((r) => r.basis_links?.some((k) => receipts.has(k)))
      .map((r) => [
        '확인·정정',
        '열린 확인 요청',
        '',
        r.proposed_project ?? '',
        r.proposed_title ?? '',
        r.proposal ?? '',
      ]),
    ...unlinked,
  ];
}
