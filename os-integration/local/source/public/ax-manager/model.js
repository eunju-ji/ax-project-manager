/* Shared, dependency-free date and resource calculations. */
(function (root) {
  const categories = ['기획·설계', '조사·분석', '제작·구현', '검증', '운영·지원'];
  const displayCategories = [...categories, '미분류'];
  function taskCategory(task) {
    const value = task.category ?? task.topic;
    return categories.includes(value) ? value : '미분류';
  }
  const koreaDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const day = (value) =>
    !value || !Number.isFinite(Date.parse(value))
      ? ''
      : /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? value
        : koreaDate.format(new Date(value));
  const addDays = (date, count) =>
    new Date(Date.parse(date + 'T00:00:00Z') + count * 86400000).toISOString().slice(0, 10);
  const weekRange = (date, offset = 0) => {
    const d = day(date);
    const weekday = new Date(d + 'T00:00:00Z').getUTCDay();
    const start = addDays(d, -((weekday + 6) % 7) + offset * 7);
    return { start, end: addDays(start, 6) };
  };
  const timestamp = (value) => (value ? Date.parse(value) : 0);
  const latestTask = (p) =>
    p.tasks.reduce(
      (latest, t) => (timestamp(t.createdAt) > timestamp(latest) ? t.createdAt : latest),
      '',
    );
  const sortProjects = (rows) =>
    rows
      .slice()
      .sort(
        (a, b) => timestamp(latestTask(b)) - timestamp(latestTask(a)) || a.id.localeCompare(b.id),
      );
  const weekRecords = (rows, range) =>
    rows
      .flatMap((project) =>
        project.tasks.flatMap((task) =>
          (task.subtasks || [])
            .filter(
              (s) =>
                s.performedAtPrecision !== 'unknown' &&
                day(s.performedAt) >= range.start &&
                day(s.performedAt) <= range.end,
            )
            .map((subtask) => ({ project, task, subtask })),
        ),
      )
      .sort((a, b) => timestamp(b.subtask.performedAt) - timestamp(a.subtask.performedAt));
  const sortedSources = (files) =>
    files
      .slice()
      .sort(
        (a, b) =>
          categories.indexOf(a.topic) - categories.indexOf(b.topic) ||
          timestamp(b.createdAt) - timestamp(a.createdAt) ||
          a.id.localeCompare(b.id),
      );
  const projectRange = (p) => {
    const dates = p.tasks
      .flatMap((t) =>
        (t.subtasks || [])
          .filter((s) => s.performedAtPrecision !== 'unknown')
          .map((s) => s.performedAt),
      )
      .filter(Boolean)
      .map(day)
      .sort();
    return dates.length ? { start: dates[0], end: dates.at(-1) } : null;
  };
  const monthRange = (value, offset = 0) => {
    const [year, month] = day(value).split('-').map(Number);
    const first = new Date(Date.UTC(year, month - 1 + offset, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    return {
      start: first.toISOString().slice(0, 10),
      end: last.toISOString().slice(0, 10),
      days: last.getUTCDate(),
      label: `${first.getUTCFullYear()}년 ${first.getUTCMonth() + 1}월`,
    };
  };
  const knownOwner = (owner) => !!owner && !['unknown', '미정', '담당자 미정', '작업자 미상'].includes(owner);
  const worklogOwners = (log) => {
    const people = log.ownerIds ?? log.owners ?? [log.ownerId || log.owner];
    return [...new Set(people.filter(knownOwner))];
  };
  const owners = (rows) => {
    const counts = new Map();
    rows.forEach((p) =>
      p.tasks.forEach((t) => {
        if (knownOwner(t.owner) && !counts.has(t.owner)) counts.set(t.owner, 0);
        (t.subtasks || []).forEach((s) => {
          for (const owner of worklogOwners(s)) counts.set(owner, (counts.get(owner) || 0) + 1);
        });
      }),
    );
    return [...counts.keys()].sort(
      (a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b, 'ko'),
    );
  };
  const workDays = (tasks) =>
    tasks
      .flatMap((t) =>
        (t.subtasks || [])
          .filter((s) => s.performedAtPrecision !== 'unknown')
          .map((s) => day(s.performedAt)),
      )
      .filter(Boolean)
      .sort();
  const countable = (p) =>
    p.tasks.filter((t) => t.planSource !== 'reference' && !t.merged_into && t.status !== 'cancelled');
  // Tasks left out of the progress count (D11), shown next to it instead of in it.
  // Merged tasks never reach the view (view.cjs drops them), so they are not counted here.
  const excludedCounts = (p) => ({
    cancelled: p.tasks.filter((t) => t.planSource !== 'reference' && !t.merged_into && t.status === 'cancelled').length,
    reference: p.tasks.filter((t) => t.planSource === 'reference' && !t.merged_into).length,
  });
  // Counts per design 8: done / active (work recorded) / planned (no work yet, needs_check included).
  const progress = (p, asOf) => {
    const tasks = countable(p),
      states = tasks.map((t) => taskState(t, asOf)),
      n = (...keys) => states.filter((s) => keys.includes(s)).length,
      total = tasks.length,
      done = n('completed'),
      percent = total ? Math.round((done / total) * 100) : 0,
      checked = tasks.filter((t, i) => states[i] !== 'needs_check'),
      dated = checked.filter((t) => day(t.dueDate)),
      elapsed = dated.filter((t) => day(t.dueDate) < day(asOf)).length,
      schedule = dated.length ? Math.round((elapsed / dated.length) * 100) : null,
      percentEx = checked.length ? done / checked.length : 0,
      days = workDays(tasks);
    return {
      percent,
      schedule,
      behind: schedule !== null && percentEx < elapsed / dated.length,
      done,
      active: n('active', 'late'),
      planned: n('planned', 'needs_check'),
      needsCheck: n('needs_check'),
      total,
      firstActivity: days[0] || '',
      lastActivity: days.at(-1) || '',
    };
  };
  const executionProgress = (p, asOf) => {
    const completion = progress(p, asOf);
    // Equal task weights: recorded work earns half credit, confirmed completion earns full credit.
    const credit = completion.done + completion.active * 0.5;
    const rawPercent = completion.total ? Math.round(100 * credit / completion.total) : 0;
    const executionPercent = completion.active || completion.done < completion.total
      ? Math.min(99, Math.max(credit > 0 ? 1 : 0, rawPercent)) : rawPercent;
    return { ...completion, executionPercent };
  };
  const STALE_PLAN_DAYS = 7;
  const taskState = (t, asOf) => {
    if (t.status === 'completed') return 'completed';
    if (t.status === 'cancelled') return 'cancelled';
    const due = day(t.dueDate),
      today = day(asOf),
      overdue = !!due && due < today;
    if ((t.subtasks || []).length) return overdue ? 'late' : 'active';
    // A person confirmed a planned task as under way (progress question answer).
    if (t.status === 'in_progress' && (t.assignedAt || t.planConfirmedAt))
      return overdue ? 'late' : 'active';
    // A waiting project's plans are set aside: nothing to check until real work resumes it.
    if (t.projectWaiting) return 'planned';
    if (overdue) return 'needs_check';
    // Same rule as the server progress question: no check until the planned start date has passed.
    if (day(t.startDate) >= today) return 'planned';
    const since = day(t.planConfirmedAt || t.assignedAt);
    if (t.status === 'planned' && since && addDays(since, STALE_PLAN_DAYS) < today)
      return 'needs_check';
    return 'planned';
  };
  const deadline = (t, asOf) => {
    if (!day(t.dueDate) || t.status === 'completed') return '';
    const diff = (Date.parse(day(t.dueDate)) - Date.parse(day(asOf))) / 86400000;
    return diff < 0 ? ((t.subtasks || []).length ? 'late' : 'needs_check') : diff <= 3 ? 'soon' : '';
  };
  const md = (value) => {
    const d = day(value);
    return d ? Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)) : '';
  };
  const daysBetween = (from, to) => Math.round((Date.parse(day(to)) - Date.parse(day(from))) / 86400000);
  const activityLabel = (last, asOf) => {
    if (!last) return '';
    const n = Math.max(0, daysBetween(last, asOf));
    return '마지막 활동 ' + (n ? n + '일 전' : '오늘');
  };
  // Period column (design 8): planned range with a due date, else the work range, else the assignment.
  const projectPeriod = (p, asOf) => {
    const tasks = countable(p),
      days = workDays(tasks),
      activity = activityLabel(days.at(-1), asOf);
    if (tasks.some((t) => day(t.dueDate))) {
      const range = plannedRange({ ...p, tasks }, asOf);
      if (range)
        return {
          label: md(range.start) + (range.openEnd ? '–진행 중' : '–' + md(range.end)),
          activity,
        };
    }
    if (days.length) return { label: md(days[0]) + '–' + md(days.at(-1)), activity };
    const assigned = tasks.map((t) => day(t.assignedAt)).filter(Boolean).sort()[0];
    return { label: assigned ? md(assigned) + ' 배정 · 마감 없음' : '일정 미정', activity: '' };
  };
  // History keeps a closed project's work up to its close day (design 8 ruling).
  const beforeClose = (p) => {
    const end = day(p.closedAt);
    return end
      ? {
          ...p,
          tasks: p.tasks.map((t) => ({
            ...t,
            subtasks: (t.subtasks || []).filter((s) => !day(s.performedAt) || day(s.performedAt) <= end),
          })),
        }
      : p;
  };
  // Waiting projects (대기, answered 진행 안 함) leave the open list, every count and the
  // history views, and are not closed either. They are listed last.
  const splitClosed = (rows) => ({
    open: rows.filter((p) => p.state !== 'closed' && p.state !== 'waiting'),
    closed: rows.filter((p) => p.state === 'closed'),
    waiting: rows.filter((p) => p.state === 'waiting'),
  });
  // Why a project waits: the plan-check answer or an admin's change, with its day.
  const waitingReason = (p, format = md) => {
    const d = day(p.waitingAt || '');
    if (p.waitingReason === '진행 안 함') return '진행 안 함' + (d ? '(' + format(d) + ' 답변)' : '');
    return '대기로 변경' + (d ? '(' + format(d) + ')' : '');
  };
  const deliverableRoles = ['산출물', '검토', '요청', '참고'];
  const roleRank = (f) =>
    deliverableRoles.includes(f.role) ? deliverableRoles.indexOf(f.role) : deliverableRoles.length;
  // A closed project keeps one line: period, outcome and up to 3 deliverable links.
  const closedSummary = (p, asOf) => {
    const tasks = countable(p),
      days = workDays(tasks),
      start = days[0] || tasks.map((t) => day(t.assignedAt)).filter(Boolean).sort()[0] || '',
      end = day(p.closedAt) || days.at(-1) || '';
    return {
      period: start ? md(start) + '–' + (md(end) || '미정') : end ? md(end) + ' 완료' : '',
      outcome: p.outcome || '',
      deliverables: (p.files || [])
        .filter((f) => f.url)
        .slice()
        .sort(
          (a, b) =>
            roleRank(a) - roleRank(b) ||
            timestamp(b.createdAt) - timestamp(a.createdAt) ||
            String(a.id).localeCompare(String(b.id)),
        )
        .slice(0, 3)
        .map((f) => ({ name: f.name, url: f.url })),
    };
  };
  const summaryRange = (asOf, unit, offset) => {
    if (unit === 'week') return weekRange(asOf, offset);
    if (unit === 'month') {
      const m = monthRange(asOf, offset);
      return { start: m.start, end: m.end };
    }
    const d = addDays(day(asOf), offset);
    return { start: d, end: d };
  };
  const taskSchedule = (t, asOf) => {
    const start = day(t.startDate),
      due = day(t.dueDate),
      dates = (t.subtasks || [])
        .filter((s) => s.performedAtPrecision !== 'unknown')
        .map((s) => day(s.performedAt))
        .filter(Boolean)
        .sort();
    if (start && due && due < start) return { start, end: due, invalid: true };
    if (due && !start) return { start: due, end: due, deadline: true };
    if (start && due) return { start, end: due };
    if (start) {
      if (t.status === 'completed')
        return { start, end: day(t.completedAt) || dates.at(-1) || start };
      return { start, end: [start, day(asOf)].sort().at(-1), openEnd: true };
    }
    return dates.length ? { start: dates[0], end: dates.at(-1), activity: true } : null;
  };
  const periodTasks = (projects, range, owner = '전체') =>
    projects.flatMap(project => project.tasks
      .filter(task => weekWork(task, range).some(log =>
        owner === '전체' || worklogOwners(log).includes(owner)))
      .map(task => ({ project, task })));
  const particle = (name, vowel, consonant) => {
    const c = name.charCodeAt(name.length - 1);
    return c >= 44032 && c <= 55203 ? ((c - 44032) % 28 ? consonant : vowel) : vowel;
  };
  const technical =
    /\b(ui|ux|sql|oauth|react|node|ci|cd|core|adapters?|workers?|delta|api|oidc|d1|jwt|csrf|mcp|sdk|sqlite|typescript|javascript|webhook|backend|frontend|cjs|json)\b|[\w-]+\.(?:js|ts|cjs|mjs)\b/i;
  const plain = (value) =>
    String(value || '')
      .replace(/[:：]/g, ' ')
      .trim();
  const summaryVerbs = {
    미분류: ['진행했습니다', '진행하고'],
    '기획·설계': ['정리했습니다', '정리하고'],
    '조사·분석': ['조사했습니다', '조사하고'],
    '제작·구현': ['만들었습니다', '만들고'],
    검증: ['확인했습니다', '확인하고'],
    '운영·지원': ['처리했습니다', '처리하고'],
  };
  const joinLabels = (labels) =>
    labels.length < 2
      ? labels[0]
      : [
          ...labels.slice(0, -2),
          labels.at(-2) + particle(labels.at(-2), '와', '과') + ' ' + labels.at(-1),
        ].join(', ');
  const summaryLabel = (r) => {
    const title = plain(r.subtask.title);
    if (title && !technical.test(title)) return title.replace(/[.。]$/, '');
    const fallback =
      [r.task.description, r.task.title].map(plain).find((t) => t && !technical.test(t)) ||
      '관련 업무';
    return (
      fallback
        .replace(/[.。]$/, '')
        .replace(
          /\s*(?:정리|개발|구현|분리|검토|작성|추가|확인|분석|수정|연결|설정|설계|개선|조사|검증)(?:했습니다)?$/,
          '',
        )
        .replace(/[을를]$/, '')
        .trim() || '관련 업무'
    );
  };
  const workSummary = (rows, owner = '전체', ownerName = (id) => id) =>
    [...new Set(rows.map((r) => r.subtask.owner || ''))]
      .map((person) => {
        const work = rows.filter((r) => (r.subtask.owner || '') === person),
          subject =
            owner === '전체'
              ? (person
                  ? ownerName(person) + particle(ownerName(person), '는', '은')
                  : '담당자 미정은') + ' '
              : '';
        const topic = (r) => taskCategory(r.task);
        if (work.length > 3) {
          const labels = [...new Set(work.map(summaryLabel))].slice(0, 2),
            types = [...new Set(work.map(topic))];
          return (
            subject +
            joinLabels(labels) +
            ' 등 ' +
            work.length +
            '건을 ' +
            types.map((type, i) => summaryVerbs[type][i === types.length - 1 ? 0 : 1]).join(', ') +
            '.'
          );
        }
        const types = [...new Set(work.map(topic))];
        return (
          subject +
          types
            .map((type, i) => {
              const labels = [...new Set(work.filter((r) => topic(r) === type).map(summaryLabel))];
              return (
                joinLabels(labels) +
                particle(labels.at(-1), '를', '을') +
                ' ' +
                summaryVerbs[type][i === types.length - 1 ? 0 : 1]
              );
            })
            .join(', ') +
          '.'
        );
      })
      .join(' ');
  const plannedRange = (p, asOf) => {
    const ranges = p.tasks
      .filter((t) => t.planSource !== 'reference' && !t.merged_into)
      .map((t) => taskSchedule(t, asOf))
      .filter((r) => r && !r.invalid);
    return ranges.length
      ? {
          start: ranges.map((r) => r.start).sort()[0],
          end: ranges
            .map((r) => r.end)
            .sort()
            .at(-1),
          ...(ranges.some((r) => r.openEnd) ? { openEnd: true } : {}),
        }
      : projectRange(p);
  };
  const normalizeTheme = (v) =>
    ['linear', 'linear-notion', 'layout-2', 'layout-3'].includes(v) ? v : 'linear-notion';
  const eligible = (t) => !t.merged_into && t.planSource !== 'reference';
  const weekWork = (t, r) =>
    (t.subtasks || []).filter(
      (s) =>
        s.performedAtPrecision !== 'unknown' &&
        day(s.performedAt) >= r.start &&
        day(s.performedAt) <= r.end,
    );
  const recentRange = (asOf) => ({ start: addDays(day(asOf), -13), end: day(asOf) });
  const overlaps = (t, r) => {
    const start = day(t.startDate),
      due = day(t.dueDate);
    if (start && due && due < start) return false;
    return !!(start && due
      ? start <= r.end && due >= r.start
      : !!(start || due) && (start || due) >= r.start && (start || due) <= r.end);
  };
  const recentDue = (t, asOf) => {
    const due = day(t.dueDate),
      today = day(asOf);
    return !!due && due < today && due >= addDays(today, -30);
  };
  const currentTask = (t, asOf) =>
    weekWork(t, recentRange(asOf)).length > 0 || overlaps(t, weekRange(asOf)) || recentDue(t, asOf);
  const taskRows = (projects) =>
    projects.flatMap((project) =>
      project.tasks
        .filter((t) => eligible(t) && t.status !== 'completed')
        .map((task) => ({ project, task })),
    );
  const stalledTasks = (projects, asOf) =>
    taskRows(projects).filter(
      ({ task: t }) =>
        !currentTask(t, asOf) && !(day(t.startDate) > day(asOf) || day(t.dueDate) > day(asOf)),
    );
  const weekTasks = (projects, r, asOf = r.start) =>
    taskRows(projects)
      .filter(
        ({ task: t }) =>
          overlaps(t, r) ||
          (currentTask(t, asOf) && (!day(t.dueDate) || day(t.dueDate) < day(asOf))),
      )
      .sort(
        (a, b) =>
          Number(!!day(b.task.dueDate) && day(b.task.dueDate) < day(asOf)) -
            Number(!!day(a.task.dueDate) && day(a.task.dueDate) < day(asOf)) ||
          kindRank(a.project.kind) - kindRank(b.project.kind) ||
          (day(a.task.dueDate) || '9999').localeCompare(day(b.task.dueDate) || '9999'),
      );
  const nextTask = (p) => {
    const tasks = p.tasks.filter((t) => eligible(t) && t.status !== 'completed');
    return (
      tasks
        .filter((t) => day(t.dueDate))
        .sort((a, b) => day(a.dueDate).localeCompare(day(b.dueDate)))[0] ||
      tasks
        .filter((t) => day(t.startDate))
        .sort((a, b) => day(a.startDate).localeCompare(day(b.startDate)))[0] ||
      tasks[0]
    );
  };
  const stageStates = (p, asOf) =>
    ['리서치', '기획', '프로토타입', '개발·테스트', '출시·운영']
      .filter((stage) => p.tasks.some((t) => eligible(t) && t.stage === stage))
      .map((stage) => {
        const tasks = p.tasks.filter((t) => eligible(t) && t.stage === stage);
        return {
          stage,
          status: tasks.every((t) => t.status === 'completed')
            ? '완료'
            : tasks.some(
                  (t) =>
                    t.status !== 'completed' &&
                    (day(t.startDate)
                      ? day(t.startDate) <= day(asOf)
                      : (t.subtasks || []).some(
                          (s) =>
                            s.performedAtPrecision !== 'unknown' &&
                            day(s.performedAt) &&
                            day(s.performedAt) <= day(asOf),
                        )),
                )
              ? '진행'
              : '예정',
        };
      });
  const nextWeekTasks = (projects, asOf, datedOnly = false) =>
    taskRows(projects).filter(
      ({ task: t }) => (!datedOnly || !!day(t.dueDate)) && overlaps(t, weekRange(asOf, 1)),
    );
  const nextWorkday = (value) => {
    let d = addDays(day(value), 1);
    while ([0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay())) d = addDays(d, 1);
    return d;
  };
  const resourcePeople = (projects, asOf) => {
    const today = day(asOf),
      recent = recentRange(today),
      next = weekRange(today, 1),
      stopped = stalledTasks(projects, today);
    const all = projects.flatMap((project) =>
      project.tasks.filter(eligible).map((task) => ({ project, task })),
    );
    const upcoming = nextWeekTasks(projects, today),
      work = weekRecords(projects, recent);
    return owners(projects).map((owner) => {
      const stalled = stopped.filter((r) => r.task.owner === owner),
        stalledIds = new Set(stalled.map((r) => r.task.id));
      const logs = work.filter((r) => worklogOwners(r.subtask).includes(owner) && !stalledIds.has(r.task.id)),
        total = logs.length;
      const allocation = projects
        .map((project) => ({
          project,
          count: logs.filter((r) => r.project.id === project.id).length,
        }))
        .filter((r) => r.count)
        .map((r) => ({ ...r, percent: Math.round((r.count / total) * 100) }));
      const current = all.filter(
        ({ task: t }) =>
          t.status !== 'completed' &&
          ((t.owner === owner && currentTask(t, today)) ||
            weekWork(t, recent).some((s) => worklogOwners(s).includes(owner))),
      );
      const nextTasks = upcoming.filter((r) => r.task.owner === owner);
      const planned = all.filter(
        ({ task: t }) =>
          t.status !== 'completed' && t.owner === owner && day(t.startDate) > next.end,
      );
      const dates = current
          .map((r) => day(r.task.dueDate))
          .filter(Boolean)
          .sort(),
        unknown = current.filter((r) => !day(r.task.dueDate)).length;
      const busy = [...new Map([...current, ...nextTasks].map((r) => [r.task.id, r])).values()];
      const last = busy
        .map((r) => day(r.task.dueDate))
        .filter(Boolean)
        .sort()
        .at(-1);
      const available = current.length
        ? [nextWorkday(today), ...(last ? [nextWorkday(last)] : [])].sort().at(-1)
        : today;
      const overdue = current.filter(
        (r) => day(r.task.dueDate) && day(r.task.dueDate) < today,
      ).length;
      return {
        owner,
        total,
        allocation,
        current,
        next: nextTasks,
        planned,
        stalled,
        end: dates.at(-1) || '',
        unknown,
        overdue,
        available,
        now: !current.length,
      };
    });
  };
  // Weekly report (ADR 2026-12-14 §2–4). Plan = start/due only; actual = worklog days.
  const knownLogs = (t) =>
    (t.subtasks || []).filter((s) => s.performedAtPrecision !== 'unknown' && day(s.performedAt));
  // `until` cuts the actual period at a report's last day so a past week never shows later work.
  const taskActual = (t, until) => {
    const logs = knownLogs(t).filter((s) => !until || day(s.performedAt) <= until),
      days = logs.map((s) => day(s.performedAt)).sort(),
      completed =
        t.status === 'completed' && (!until || day(t.completedAt) <= until)
          ? day(t.completedAt)
          : '';
    return {
      actualStart: (!until && t.actualStart) || days[0] || '',
      actualEnd: (!until && t.actualEnd) || [completed, days.at(-1) || ''].sort().at(-1) || '',
      workDays: Number.isInteger(t.workDays)
        ? t.workDays
        : new Set(logs.flatMap((s) => (worklogOwners(s).length ? worklogOwners(s) : ['']).map((owner) => owner + '|' + day(s.performedAt)))).size,
      expectedEnd:
        t.expectedEnd !== undefined
          ? day(t.expectedEnd || '')
          : day(t.completedAt) || day(t.eta) || day(t.dueDate) || '',
    };
  };
  const inRange = (d, r) => !!d && d >= r.start && d <= r.end;
  const completedBy = (t, date) =>
    t.status === 'completed' &&
    (!day(t.completedAt) || day(t.completedAt) <= date);
  const reportRow = (project, task, range, until, limit = 3) => {
    const logs = knownLogs(task)
        .filter((s) => !range || inRange(day(s.performedAt), range))
        .sort((a, b) => timestamp(a.performedAt) - timestamp(b.performedAt)),
      titles = [...new Set((range ? logs : logs.slice().reverse()).map((s) => s.title).filter(Boolean))];
    return {
      projectId: project.id,
      project: project.name,
      projectKind: project.kind || 'core',
      taskId: task.id,
      title: task.title,
      owners: [
        ...new Set(
          [
            task.ownerId || task.owner,
            ...(task.assignedPersonIds || []),
            ...logs.flatMap(worklogOwners),
          ].filter(Boolean),
        ),
      ],
      worklogs: titles.slice(0, limit),
      moreWorklogs: Math.max(0, titles.length - limit),
      planStart: day(task.startDate),
      planEnd: day(task.dueDate),
      eta: day(task.eta),
      // A task finished by the report day shows its completion day, not an expected end.
      completedOn: completedBy(task, until || '9999-12-31') ? day(task.completedAt) : '',
      ...taskActual(task, until),
    };
  };
  // Section order on every screen: 본부 프로젝트, 프로젝트, AX운영.
  const kindRank = (kind) => ({ hq: 0, core: 1, ops: 2 })[kind || 'core'] ?? 1;
  // Gantt basis: one person's (or everyone's) dated work on a task. Work days come only from
  // dated worklogs; plan evidence, status changes and undated records never make one.
  const workSpan = (t, owner) => {
    const days = [
      ...new Set(
        knownLogs(t)
          .filter((s) => !owner || worklogOwners(s).includes(owner))
          .map((s) => day(s.performedAt)),
      ),
    ].sort();
    return { start: days[0] || '', end: days.at(-1) || '', days };
  };
  // One gantt bar (기간): first work day to today while the task is open. A completed or
  // cancelled task (or any task of a stopped project) ends on its last work day, or on its
  // completion day when that is later. No dated work, no bar.
  const taskBar = (t, owner, asOf, stopped = false) => {
    const work = workSpan(t, owner);
    if (!work.start) return null;
    const open = !stopped && t.status !== 'completed' && t.status !== 'cancelled',
      done = t.status === 'completed' ? day(t.completedAt || '') : '',
      end = [work.end, done, open ? day(asOf) : ''].filter(Boolean).sort().at(-1);
    return { start: work.start, end, open, last: work.end, days: work.days };
  };
  // A project bar covers its tasks' bars; it is open while one of them is.
  const projectBar = (tasks, owner, asOf, stopped = false) => {
    const bars = tasks.map((t) => taskBar(t, owner, asOf, stopped)).filter(Boolean);
    if (!bars.length) return null;
    return {
      start: bars.map((b) => b.start).sort()[0],
      end: bars.map((b) => b.end).sort().at(-1),
      open: bars.some((b) => b.open),
      last: bars.map((b) => b.last).sort().at(-1),
    };
  };
  const weeklyReport = (view, asOf) => {
    const d = day(asOf),
      thisWeek = weekRange(d, 0),
      lastWeek = weekRange(d, -1),
      recent = { start: addDays(d, -13), end: d },
      sofar = { start: thisWeek.start, end: d },
      out = {
        asOf: d,
        lastWeek: { range: lastWeek, completed: [], progressed: [] },
        thisWeek: { range: thisWeek, completed: [], continuing: [], starting: [] },
        stalled: [],
      };
    // A waiting project's tasks are in no weekly group, completed ones included.
    const rows = (view.projects || []).filter((project) => project.state !== 'waiting').flatMap((project) =>
      (project.tasks || [])
        .filter((t) => eligible(t) && t.status !== 'cancelled')
        .map((task) => ({ project, task })),
    );
    for (const { project, task: t } of rows) {
      const logs = knownLogs(t).map((s) => day(s.performedAt)),
        has = (r) => logs.some((x) => inRange(x, r)),
        open = !completedBy(t, d),
        closed = project.state === 'closed',
        row = (range, until) => {
          const r = reportRow(project, t, range, until);
          return { ...r, open: open && !closed };
        };
      if (t.status === 'completed' && inRange(day(t.completedAt), lastWeek))
        out.lastWeek.completed.push(row(lastWeek, lastWeek.end));
      if (has(lastWeek) && !completedBy(t, lastWeek.end))
        out.lastWeek.progressed.push(row(lastWeek, lastWeek.end));
      if (t.status === 'completed' && inRange(day(t.completedAt), sofar))
        out.thisWeek.completed.push(row(sofar, d));
      if (!open || closed) continue;
      const start = day(t.startDate),
        due = day(t.dueDate),
        assigned = !!(t.owner || (t.assignedPersonIds || []).length || t.assignedAt),
        before = logs.some((x) => x < thisWeek.start);
      if (
        !before &&
        (inRange(start, thisWeek) || (t.status === 'planned' && !start && assigned))
      )
        out.thisWeek.starting.push(row(sofar, d));
      else if (
        has({ start: lastWeek.start, end: d }) ||
        overlaps({ startDate: start, dueDate: due }, thisWeek)
      )
        out.thisWeek.continuing.push(row(sofar, d));
      else if (!has(recent) && !((due || start) >= thisWeek.start))
        out.stalled.push(row(null, d));
    }
    const order = (a, b) =>
      kindRank(a.projectKind) - kindRank(b.projectKind) ||
      a.project.localeCompare(b.project, 'ko') ||
      (a.expectedEnd || '9999').localeCompare(b.expectedEnd || '9999') ||
      a.taskId.localeCompare(b.taskId);
    for (const list of [
      out.lastWeek.completed,
      out.lastWeek.progressed,
      out.thisWeek.completed,
      out.thisWeek.continuing,
      out.thisWeek.starting,
      out.stalled,
    ])
      list.sort(order);
    return out;
  };
  const reportGroups = [
    ['lastWeek', 'completed', '지난주 완료'],
    ['lastWeek', 'progressed', '지난주 진행'],
    ['thisWeek', 'completed', '이번 주 완료'],
    ['thisWeek', 'continuing', '이번 주 계속'],
    ['thisWeek', 'starting', '이번 주 시작'],
  ];
  const span = (a, b) => (!a && !b ? '' : a === b || !b ? md(a) : !a ? '–' + md(b) : md(a) + '–' + md(b));
  // Plain text: grouped by project, one line per task, worklog titles indented.
  const weeklyReportText = (report, name = (id) => id) => {
    const range = (r) => md(r.start) + '–' + md(r.end);
    const groups = [...reportGroups, [null, 'stalled', '확인 필요']];
    return groups
      .map(([week, key, label]) => {
        const list = week ? report[week][key] : report[key];
        if (!list.length) return '';
        const head =
          '■ ' + label + (week ? ' (' + range(report[week].range) + ')' : '') + ' ' + list.length;
        const projectsInOrder = [...new Set(list.map((r) => r.project))];
        return [
          head,
          ...projectsInOrder.flatMap((p) => [
            '[' + p + ']',
            ...list
              .filter((r) => r.project === p)
              .flatMap((r) => [
                '- ' +
                  r.title +
                  ' (' +
                  (r.owners.map(name).join(', ') || '담당 미정') +
                  ') · ' +
                  (span(r.actualStart, r.actualEnd) || '작업 없음') +
                  (r.completedOn
                    ? ' · 완료 ' + md(r.completedOn)
                    : ' · 종료 예정 ' + (md(r.expectedEnd) || '미정')),
                ...r.worklogs.map((w) => '    · ' + w),
                ...(r.moreWorklogs ? ['    · 외 ' + r.moreWorklogs + '건'] : []),
              ]),
          ]),
        ].join('\n');
      })
      .filter(Boolean)
      .join('\n\n');
  };
  const api = {
    worklogOwners,
    knownOwner,
    weeklyReport,
    weeklyReportText,
    reportGroups,
    taskActual,
    workSpan,
    taskBar,
    projectBar,
    kindRank,
    periodText: span,
    countable,
    stalledTasks,
    nextWeekTasks,
    normalizeTheme,
    weekTasks,
    weekWork,
    resourcePeople,
    nextTask,
    stageStates,
    particle,
    periodTasks,
    workSummary,
    taskSchedule,
    plannedRange,
    categories,
    displayCategories,
    taskCategory,
    day,
    addDays,
    weekRange,
    latestTask,
    sortProjects,
    weekRecords,
    sortedSources,
    projectRange,
    monthRange,
    owners,
    progress,
    excludedCounts,
    executionProgress,
    taskState,
    projectPeriod,
    splitClosed,
    waitingReason,
    beforeClose,
    closedSummary,
    deadline,
    summaryRange,
  };
  if (typeof module !== 'undefined') module.exports = api;
  else root.AXModel = api;
})(globalThis);
