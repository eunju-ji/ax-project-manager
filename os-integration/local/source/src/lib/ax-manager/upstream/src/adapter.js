/* Read-only projection of persisted operational snapshots; no matching or writes. */
(function (root) {
  const lexical = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const time = (s) => (Number.isFinite(Date.parse(s)) ? Date.parse(s) : 0);
  const roles = ['산출물', '검토', '요청', '참고'];
  // Only original-service links on known hosts are exposed; anything else (example.invalid, javascript:, http:) is dropped.
  const linkHosts = [
    'drive.google.com',
    'docs.google.com',
    'chat.google.com',
    'mail.google.com',
    'github.com',
    'claude.ai',
    'chatgpt.com',
  ];
  const safeUrl = (u) => {
    if (!u) return '';
    try {
      const x = new URL(u);
      return x.protocol === 'https:' &&
        (linkHosts.includes(x.hostname) || x.hostname.endsWith('.sharepoint.com'))
        ? x.href
        : '';
    } catch {
      return '';
    }
  };
  const koreaDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const kstDay = (v) =>
    typeof v !== 'string' || !Number.isFinite(Date.parse(v))
      ? ''
      : /^\d{4}-\d{2}-\d{2}$/.test(v)
        ? v
        : koreaDate.format(new Date(v));
  // Execution facts are computed from worklogs, never stored (ADR 2026-12-14 §2–3).
  const performerIds = (w) => [...new Set((Array.isArray(w.performer_ids) ? w.performer_ids : [w.performer_id]).filter(id => id && id !== 'unknown'))];
  const execution = (t, taskLogs) => {
    const dated = taskLogs.filter((w) => w.performed_at_precision !== 'unknown' && kstDay(w.performed_at));
    const days = dated.map((w) => kstDay(w.performed_at)).sort();
    const completed = t.status === 'completed' ? kstDay(t.completed_at) : '';
    return {
      actualStart: days[0] || null,
      actualEnd: completed || days.at(-1) || null,
      workDays: new Set(dated.flatMap(w => (performerIds(w).length ? performerIds(w) : ['']).map(id => id + '|' + kstDay(w.performed_at)))).size,
      expectedEnd: kstDay(t.completed_at) || kstDay(t.eta) || kstDay(t.due_date) || null,
    };
  };
  function assignmentResolver(history) {
    const manualAssignees = new Map();
    for (const change of history || []) {
      if (change.entity_type === 'tasks' && change.result === 'applied' &&
          /^human correction (create|update)$/.test(change.reason) &&
          change.before?.assignee_id !== change.after?.assignee_id) {
        manualAssignees.set(change.entity_id, change.after?.assignee_id);
      }
    }
    return (task) => {
      let assignedIds = task.explicit_assignee_ids;
      if (assignedIds == null) {
        const primary = task.assignee_id;
        const role = task.auto_assignee_credit?.role;
        const creators = new Set(task.auto_creator_ids || []);
        if (role === 'author' || role === 'creator') creators.add(primary);
        if (role === 'assignee' || manualAssignees.get(task.task_id) === primary) creators.delete(primary);
        assignedIds = [primary, ...(task.assigned_person_ids || [])].filter(id => !creators.has(id));
      }
      return Array.isArray(assignedIds)
        ? [...new Set(assignedIds.filter(id => typeof id === 'string' && id && id !== 'unknown'))]
        : [];
    };
  }
  function adapt(data) {
    const runs = new Map((data.runs || []).map((r) => [r.run_id, r.state]));
    // Manual records may omit run_id; an explicit unknown/noncomplete Run fails closed.
    const visible = (r) =>
      [r.created_run_id, r.run_id].filter(Boolean).every((id) => runs.get(id) === 'complete');
    const unique = (rows, key) =>
      [...new Map((rows || []).filter(visible).map((r) => [r[key], r])).values()].sort((a, b) =>
        lexical(a[key], b[key]),
      );
    const persons = new Map((data.persons || []).map((p) => [p.person_id, p.display_name]));
    const owner = (id) => (id === 'unknown' ? '' : persons.get(id) || '');
    // 자료 = file-form sources only. Message/mail bodies (kind 'message') stay as evidence in the DB but are not 자료.
    const sources = new Map(
      unique(data.sources, 'source_key')
        .filter((s) => s.kind !== 'message')
        .map((s) => [s.source_key, s]),
    );
    const events = new Map(unique(data.sourceEvents, 'event_key').map((e) => [e.event_key, e]));
    const logs = unique(data.worklogs, 'worklog_id').filter(
      (w) => runs.get(w.run_id) === 'complete',
    );
    // Cancelled tasks are hidden (design 8); they do not keep an otherwise empty project visible.
    const allTasks = unique(data.tasks, 'task_id').filter((t) => t.status !== 'cancelled');
    const tasks = allTasks.filter((t) => t.plan_source !== 'reference' && t.merged_into == null);
    // A legacy "예정 확인" acknowledgement reads as the v6 planned status.
    const taskStatus = (t) =>
      t.empty_work_ack === 'planned' && t.status !== 'completed' ? 'planned' : t.status;
    const logMap = new Map(logs.map((w) => [w.worklog_id, w]));
    const taskMap = new Map(tasks.map((t) => [t.task_id, t]));
    const links = unique(data.links, 'link_id')
      .filter((l) => l.status === 'confirmed')
      .flatMap((l) => {
        const sourceKey =
          l.evidence_type === 'source'
            ? l.evidence_key
            : l.evidence_type === 'event'
              ? events.get(l.evidence_key)?.source_key
              : null;
        const taskId =
          l.target_type === 'task'
            ? l.target_id
            : l.target_type === 'worklog'
              ? logMap.get(l.target_id)?.task_id
              : null;
        return sources.has(sourceKey) && taskMap.has(taskId) ? [{ ...l, sourceKey, taskId }] : [];
      });
    const role = (l) => (roles.includes(l.role) ? roles.indexOf(l.role) : roles.length);
    const representative = (a, b) =>
      role(a) - role(b) || time(b.decided_at) - time(a.decided_at) || lexical(a.link_id, b.link_id);
    const groupBy = (rows, keyOf) => {
      const groups = new Map();
      for (const row of rows) {
        const key = keyOf(row);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
      }
      return groups;
    };
    const logsByTask = groupBy(logs, (log) => log.task_id);
    const assignedIds = assignmentResolver(data.history);
    const explicitByTask = new Map();
    const peopleByTask = new Map();
    for (const task of tasks) {
      const taskId = task.task_id;
      const ids = assignedIds(task).filter(id => owner(id));
      explicitByTask.set(taskId, ids);
      const logged = (logsByTask.get(taskId) || []).flatMap(performerIds).filter(id => owner(id));
      peopleByTask.set(taskId, [...new Set([...ids, ...logged])]);
    }
    const linksByProject = groupBy(links, (link) => taskMap.get(link.taskId).project_id);
    // A confirmed direct task link identifies reference material. Only an explicit
    // planned_reason_source_key identifies a particular source as the plan basis.
    const planLinks = groupBy(links.filter(link => {
      const source = sources.get(link.sourceKey);
      const service = String(source.service || '').toLowerCase();
      const key = link.sourceKey;
      const document = ['file', 'document', 'sheet', 'spreadsheet', 'slides', 'presentation'].includes(source.kind) &&
        (['drive', 'google drive', 'sheets', 'google sheets', 'docs', 'slides', 'sharepoint'].includes(service) ||
         (!service && /^(?:drive|sheets|sharepoint):/.test(key)));
      const github = ['issue', 'pull_request', 'commit', 'file'].includes(source.kind) &&
        (service === 'github' || (!service && key.startsWith('github:')));
      return link.target_type === 'task' && source.availability === 'available' &&
        typeof source.title === 'string' && source.title.trim() &&
        !/^(?:Google Drive|GitHub|SharePoint|자료|문서|참고|계획)$/i.test(source.title.trim()) &&
        !/^(gmail|mail|chat|ai)(?:[-:]|$)/i.test(key) && (document || github);
    }), link => link.taskId);
    const planHistory = data.planHistory || data.history || [];
    const planOnlyReviews = new Map(planHistory.filter(change =>
      visible(change) && change.entity_type === 'tasks' && change.result === 'applied' &&
      change.reason === '검토 답변: 계획일 뿐' && change.after?.status === 'planned'
    ).map(change => [change.entity_id, change.applied_at]));
    const emptyWorkConfirmations = new Map(planHistory.filter(change =>
      visible(change) && change.entity_type === 'tasks' && change.result === 'applied' &&
      change.reason === '착수 전 예정 업무 확인' && change.after?.empty_work_ack === 'planned' &&
      kstDay(change.applied_at)
    ).sort((a, b) => Date.parse(a.applied_at) - Date.parse(b.applied_at))
      .map(change => [change.entity_id, change.applied_at]));
    const planJudgments = new Map();
    for (const change of planHistory) {
      if (!visible(change) || change.entity_type !== 'tasks' || change.result !== 'applied' ||
          !kstDay(change.applied_at) || change.after?.status !== 'planned' || change.before?.status === 'planned') continue;
      const previous = planJudgments.get(change.entity_id);
      if (!previous || Date.parse(change.applied_at) > Date.parse(previous))
        planJudgments.set(change.entity_id, change.applied_at);
    }
    function plannedEvidence(task) {
      const ids = [...new Set((planLinks.get(task.task_id) || []).map(link => link.sourceKey))];
      const basisSource = ids.includes(task.planned_reason_source_key) ? task.planned_reason_source_key : '';
      const reason = (!task.planned_reason_source_key || basisSource) &&
        typeof task.planned_reason === 'string' && task.planned_reason.trim().slice(0, 160);
      // Older judgments retained the source key per field rather than a shared reason.
      // Resolve only exact references tied to this task. An ETA verifies the ETA alone.
      const previous = !task.planned_reason_source_key && [
        { key: task.plan_ref, text: task.wbs_code && '계획 문서에 WBS ' + task.wbs_code + ' 항목으로 등록됐습니다.' },
        { key: task.assignment_proof, at: task.assigned_at, text: kstDay(task.assigned_at) && kstDay(task.assigned_at) + ' 업무 배정이 확인됐습니다.' },
        { key: task.eta_basis, text: kstDay(task.eta) && '자료에서 종료 예정일 ' + kstDay(task.eta) + '을 확인했습니다.' },
      ].find(item => item.text && ids.includes(item.key));
      const confirmed = kstDay(task.plan_confirmed_at);
      const legacy = confirmed ? confirmed + ' 검토에서 계속 예정으로 확인했습니다.'
        : task.empty_work_ack === 'planned' ? '검토에서 착수 전 예정 업무로 확인했습니다.'
        : planOnlyReviews.has(task.task_id) ? '검토에서 연결된 기록을 착수 전 계획으로 확인했습니다.' : '';
      const explanation = reason || previous?.text || legacy;
      const decisionAt = reason && kstDay(task.planned_reason_at) && task.planned_reason_at;
      const judgedAt = task.planned_reason_source_key && !basisSource ? null
        : (kstDay(task.planned_judged_at) && task.planned_judged_at) ||
          (confirmed && task.plan_confirmed_at) ||
          (task.empty_work_ack === 'planned' && (kstDay(task.empty_work_ack_at)
            ? task.empty_work_ack_at : emptyWorkConfirmations.get(task.task_id))) ||
          planOnlyReviews.get(task.task_id) || planJudgments.get(task.task_id);
      const evidenceAt = decisionAt || judgedAt;
      const sourceId = reason ? basisSource : previous?.key;
      return {
        ...(kstDay(evidenceAt) ? { planEvidenceAt: evidenceAt, planEvidenceDateKind: decisionAt ? 'decision' : 'judgment' } : {}),
        ...(explanation ? { plannedReason: explanation } : {}),
        ...(sourceId ? { plannedReasonSourceId: sourceId } : {}),
        ...(ids.length ? { planReferenceIds: ids } : {}),
      };
    }
    const bestWorklogLink = new Map();
    for (const link of links) {
      if (link.target_type !== 'worklog') continue;
      const best = bestWorklogLink.get(link.target_id);
      if (!best || representative(link, best) < 0) bestWorklogLink.set(link.target_id, link);
    }
    const projects = unique(data.projects, 'project_id')
      .filter(
        (p) =>
          p.merged_into == null &&
          (!allTasks.some((t) => t.project_id === p.project_id) ||
          tasks.some((t) => t.project_id === p.project_id)),
      )
      .map((p) => {
        const projectTasks = tasks.filter((t) => t.project_id === p.project_id);
        const explicitOwnerIds = [...new Set((Array.isArray(p.owner_ids) ? p.owner_ids : [p.owner_id]).filter(id => owner(id)))];
        const ownerIds = [...new Set([...explicitOwnerIds, ...projectTasks.flatMap(t => peopleByTask.get(t.task_id))])];
        const projectLinks = linksByProject.get(p.project_id) || [];
        const bySource = groupBy(projectLinks, (link) => link.sourceKey);
        const files = [...bySource.keys()]
          .sort(lexical)
          .map((key) => {
            const candidates = bySource.get(key)
              .sort(
                (a, b) =>
                  time(b.decided_at) - time(a.decided_at) ||
                  lexical(a.taskId, b.taskId) ||
                  lexical(a.link_id, b.link_id),
              );
            const t = taskMap.get(candidates[0].taskId),
              s = sources.get(key),
              best = candidates.slice().sort(representative)[0];
            return {
              ...(roles.includes(best.role) ? { role: best.role } : {}),
              ...(['commit', 'pull_request', 'issue', 'ai_chat'].includes(s.kind)
                ? { kind: s.kind }
                : {}),
              ...(s.folder_id ? { folderId: s.folder_id } : {}),
              ...(Array.isArray(s.folder_path) &&
              s.folder_path.every((x) => typeof x === 'string') &&
              s.folder_path.length
                ? { folderPath: s.folder_path.slice() }
                : {}),
              ...(safeUrl(s.folder_uri) ? { folderUrl: safeUrl(s.folder_uri) } : {}),
              id: key,
              name: s.title || '',
              type: '',
              source:
                ['commit', 'pull_request', 'issue'].includes(s.kind) || key.startsWith('github:')
                  ? 'GitHub'
                  : s.kind === 'ai_chat'
                    ? 'AI'
                    : /^chat(-file)?:/.test(key)
                      ? 'Google Chat'
                      : /^gmail(-att)?:/.test(key)
                        ? 'Gmail'
                        : key.startsWith('sharepoint:')
                          ? 'SharePoint'
                          : key.startsWith('calendar:')
                            ? 'Google Calendar'
                            : 'Google Drive',
              linkedTaskIds: [...new Set(candidates.map(link => link.taskId))], summary: [...new Set(candidates.filter(link => link.target_type === 'worklog').map(link => logMap.get(link.target_id)?.summary).filter(Boolean))].join('\n'),
              topic: t.category,
              taskId: t.task_id,
              createdAt: s.created_at || '',
              availability: s.availability,
              previewable:
                ['commit', 'pull_request', 'issue', 'ai_chat'].includes(s.kind) ||
                s.availability === 'available',
              ...(safeUrl(s.uri) ? { url: safeUrl(s.uri) } : {}),
            };
          });
        return {
          id: p.project_id,
          kind: ['hq', 'core', 'ops'].includes(p.kind) ? p.kind : 'core',
          version: p.version || 1,
          name: p.name,
          desc: p.purpose || '',
          goal: p.purpose || '',
          aliases: Array.isArray(p.aliases) ? p.aliases.filter((a) => typeof a === 'string') : [],
          explicitOwnerIds,
          ownerIds,
          owner: ownerIds.map(owner).join(', ') || p.display_owner || '',
          ownerId: explicitOwnerIds[0] || '',
          lifecycle: p.lifecycle || 'ongoing',
          state: p.state || 'active',
          ...(p.closed_at ? { closedAt: p.closed_at } : {}),
          ...(p.outcome ? { outcome: p.outcome } : {}),
          ...(p.reopened_at ? { reopenedAt: p.reopened_at } : {}),
          files,
          tasks: projectTasks.map((t) => ({
            id: t.task_id,
            stage: t.stage || null,
            wbsCode: t.wbs_code || undefined,
            wbsGroups: t.wbs_groups || [],
            startDate: t.start_date || undefined,
            planSource: t.plan_source || 'activity',
            dueDate: t.due_date || undefined,
            status: taskStatus(t),
            ...plannedEvidence(t),
            ...(t.assigned_at ? { assignedAt: t.assigned_at } : {}),
            ...(t.plan_confirmed_at ? { planConfirmedAt: t.plan_confirmed_at } : {}),
            completedAt: t.completed_at || undefined,
            completionBasis: t.completion_basis || undefined,
            ...(kstDay(t.eta) ? { eta: kstDay(t.eta) } : {}),
            ...(typeof t.eta_basis === 'string' && t.eta_basis ? { etaBasis: t.eta_basis } : {}),
            ...execution(t, logsByTask.get(t.task_id) || []),
            title: t.title,
            description: t.description || undefined,
            category: t.category,
            topic: t.category,
            summary: t.summary || '',
            detail: t.completion_criteria || '',
            decision: t.decision || '',
            weeklySummary: t.weekly_summary || '',
            explicitAssigneeIds: explicitByTask.get(t.task_id),
            assignedPersonIds: peopleByTask.get(t.task_id),
            owner: owner(explicitByTask.get(t.task_id)[0]),
            ownerId: explicitByTask.get(t.task_id)[0] || '',
            createdAt: t.created_at || '',
            subtasks: (logsByTask.get(t.task_id) || [])
              .map((w) => {
                const ownerIds = performerIds(w).filter(id => owner(id));
                const link = bestWorklogLink.get(w.worklog_id);
                const precision = w.performed_at_precision;
                const performedAt =
                  precision === 'unknown'
                    ? ''
                    : precision === 'date'
                      ? (w.performed_at || '').slice(0, 10)
                      : w.performed_at || '';
                return {
                  id: w.worklog_id,
                  title: w.title || w.summary,
                  summary: w.summary,
                  owners: ownerIds.map(owner),
                  ownerIds,
                  owner: owner(ownerIds[0]),
                  ownerId: ownerIds[0] || '',
                  performedAt,
                  performedAtPrecision: precision,
                  artifact: link ? sources.get(link.sourceKey).title : '',
                  ...(link ? { sourceId: link.sourceKey } : {}),
                };
              }),
          })),
        };
      });
    const reviews = unique(data.reviews, 'review_id')
      .filter(
        (r) =>
          r.kind === 'completion' &&
          r.status === 'open' &&
          r.subject_type === 'task' &&
          taskMap.has(r.subject_id) &&
          projects.some((p) => p.id === taskMap.get(r.subject_id).project_id),
      )
      .map((r) => ({
        id: r.review_id,
        kind: r.kind,
        taskId: r.subject_id,
        project: taskMap.get(r.subject_id).project_id,
        title: taskMap.get(r.subject_id).title,
        desc: typeof r.proposal === 'string' ? r.proposal : '',
        source: '',
      }));
    const linkedSources = new Set(links.map((l) => l.sourceKey));
    const folders = Object.create(null);
    for (const s of sources.values())
      if (s.folder_id) {
        (folders[s.folder_id] ||= []).push({
          id: s.source_key,
          name: s.title || '',
          kind: s.kind,
          modifiedAt: s.modified_at || '',
          linked: linkedSources.has(s.source_key),
          ...(safeUrl(s.uri) ? { url: safeUrl(s.uri) } : {}),
        });
      }
    for (const rows of Object.values(folders))
      rows.sort((a, b) => a.name.localeCompare(b.name, 'ko') || lexical(a.id, b.id));
    return {
      projects,
      reviews,
      folders,
      demoAsOf: data.demoAsOf || '',
      demoNotice: data.demoNotice || '',
    };
  }
  const api = { adapt, performerIds, assignmentResolver };
  if (typeof module !== 'undefined') module.exports = api;
  else root.AXAdapter = api;
})(globalThis);
