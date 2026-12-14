import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { assertManagerSheet } from './sheetLocation';
import { TeamSheetConflict } from './autoSheet';
import { digest, planGwsSheet, verified, type Proof } from './gwsSheetPlan';
import { readGwsWorkbookDetails } from './gwsSheetRead';
import { callGwsTool } from './gwsTransport';

const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\w.-]+$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const policy = z.object({
  protocol: z.literal('artiws.policy-execution.v1'),
  policyRevision: z.string().min(1),
  policyDigest: hash,
});
const proposalSchema = z.object({
  proposalId: id,
  previewHash: hash,
  expiresAt: z.string().datetime({ offset: true }),
  approvalRequired: z.boolean(),
  risk: z.enum(['routine', 'external', 'destructive']),
  preview: z.object({
    service: z.literal('drive'),
    action: z.literal('apply_sheet_changes'),
    target: z.object({
      fileId: z.string(),
      exposure: z.enum(['internal', 'external']),
      changes: z.array(z.unknown()),
    }),
  }),
  policy: policy.extend({ mode: z.enum(['human', 'automatic', 'task-grant']) }).optional(),
});
const receipt = z.object({
  receiptId: id,
  proposalId: id,
  outcome: z.enum(['succeeded', 'unknown', 'failed', 'denied']),
});
const selection = z.object({
  kind: z.literal('sheet-range'),
  sheetId: z.number().int().nonnegative(),
  startRow: z.number().int().nonnegative(),
  endRow: z.number().int().positive(),
  startColumn: z.number().int().nonnegative(),
  endColumn: z.number().int().positive(),
});
const pending = z.object({
  proposalId: id,
  expiresAt: z.string().datetime({ offset: true }),
  previewHash: hash,
  operationKey: id,
  phase: z.enum(['review', 'ready', 'check', 'unknown', 'failed', 'denied']),
  policy: policy.optional(),
  receiptId: id.optional(),
  exposure: z.enum(['internal', 'external']).optional(),
  fileVersion: z.string().min(1),
  manual: z
    .object({ reviewKey: hash, challengeKey: hash, preview: z.string(), tokenCipher: z.string() })
    .optional(),
  proof: z
    .array(z.object({ selection, digest: hash, numberFormat: z.literal('DATE').optional() }))
    .min(1)
    .max(50),
});
export const gwsSheetState = z.object({
  target: id,
  connectionId: id,
  binding: z
    .object({ epoch: z.number().int().nonnegative(), googleSubject: z.string().min(1) })
    .optional(),
  generation: z.number().int().nonnegative(),
  pending: pending.optional(),
});
type State = z.infer<typeof gwsSheetState>;
export function sheetOperationKey(state: State, changes: unknown[]) {
  return (
    'axsheet-' +
    digest([
      state.target,
      state.connectionId,
      state.generation,
      state.binding?.epoch ?? null,
      state.binding?.googleSubject ?? null,
      changes,
    ])
  );
}
type Pending = z.infer<typeof pending>;
function answer(state: State, outcome: string, published = false) {
  return { state, outcome, published };
}
function status(p: Pending) {
  if (p.phase === 'review') {
    const expires = new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(p.expiresAt));
    return (
      '시트 변경 승인 필요 · 계정에서 변경 내용 확인 · ARTIWS 제안 ' +
      p.proposalId +
      ' (' +
      expires +
      ' 만료)'
    );
  }
  const label =
    p.phase === 'ready'
      ? '서버 정책에 따른 시트 반영 대기'
      : p.phase === 'denied'
        ? '시트 반영 거절됨'
        : p.phase === 'failed'
          ? '시트 반영 실패'
          : p.phase === 'check'
            ? '시트 반영 결과 확인 중'
            : '시트 실행 결과 미확인 · ARTIWS 처리 기록을 확인하세요';
  return label + ' · 제안 ' + p.proposalId;
}

/** Persists one prepared batch at a time. The caller serializes publishers and commits the state before the next pass. */
export async function publishGwsTeamSheet(
  dataset: object,
  access: string,
  target: string,
  connectionId: string,
  stored: unknown,
  binding?: State['binding'],
) {
  assertManagerSheet(target);
  if (!id.safeParse(connectionId).success) throw new Error('팀 시트 연결을 확인하세요.');
  let state: State = { target, connectionId, binding, generation: 0 };
  if (stored != null) {
    const previous = gwsSheetState.safeParse(stored);
    if (!previous.success) throw new TeamSheetConflict('이전 시트 승인 기록을 확인하세요.');
    if (
      previous.data.target === target &&
      previous.data.connectionId === connectionId &&
      isDeepStrictEqual(previous.data.binding, binding)
    )
      state = previous.data;
    else if (previous.data.pending)
      throw new TeamSheetConflict('이전 시트 제안의 연결 계정과 대상 시트를 확인하세요.');
  }
  const { sheets, version: fileVersion } = await readGwsWorkbookDetails(
    access,
    target,
    connectionId,
    binding,
  );
  let p = state.pending;
  if (p && verified(sheets, p.proof)) {
    // The team dataset may have changed since the batch was prepared.
    state = { target, connectionId, binding, generation: state.generation + 1 };
    p = undefined;
  }
  if (p && verified(sheets, p.proof, true))
    return answer(
      state,
      '시트 값은 반영됨 · 변경 범위의 날짜 표시 형식을 확인하세요. 제안 ' + p.proposalId,
    );
  if (p?.phase === 'unknown' && p.receiptId) {
    const r = receipt.safeParse(
      await callGwsTool(access, 'artiws_action_reconcile', {
        connectionId,
        receiptId: p.receiptId,
      }),
    );
    if (r.success && r.data.receiptId === p.receiptId && r.data.proposalId === p.proposalId)
      p.phase = r.data.outcome === 'succeeded' ? 'check' : r.data.outcome;
  }
  if (
    p &&
    (p.phase === 'unknown' || p.phase === 'check' || p.phase === 'denied' || p.phase === 'failed')
  )
    return answer(state, status(p));
  if (p?.phase === 'review' && Date.parse(p.expiresAt) > Date.now())
    return answer(state, status(p));
  const { changes, conflicts } = planGwsSheet(dataset, sheets, target);
  if (
    p?.phase === 'review' &&
    p.fileVersion === fileVersion &&
    p.operationKey === sheetOperationKey(state, changes)
  )
    return answer(state, status(p));
  if (p && Date.parse(p.expiresAt) <= Date.now()) {
    state = { target, connectionId, binding, generation: state.generation + 1 };
    p = undefined;
  }
  if (!changes.length) {
    if (p) return answer(state, '팀 데이터 변경 · 기존 시트 제안 만료 대기');
    if (conflicts.length)
      throw new TeamSheetConflict(
        '팀 시트의 수동 변경 또는 보존할 행을 확인하세요. ' + conflicts.slice(0, 5).join(', '),
      );
    return answer(state, '시트 반영 확인 완료', true);
  }
  const operationKey = sheetOperationKey(state, changes);
  if (p) {
    if (p.operationKey !== operationKey || p.fileVersion !== fileVersion || !p.policy)
      return answer(state, '팀 데이터 변경 · 기존 시트 제안 만료 대기');
    const caps = z
      .object({
        connection: z.object({
          connectionId: z.string(),
          epoch: z.number().optional(),
          googleSubject: z.string().optional(),
        }),
        policyExecution: policy.optional(),
      })
      .parse(await callGwsTool(access, 'artiws_v13_capabilities', {}));
    if (
      caps.connection.connectionId !== connectionId ||
      (binding &&
        (caps.connection.epoch !== binding.epoch ||
          caps.connection.googleSubject !== binding.googleSubject)) ||
      !isDeepStrictEqual(caps.policyExecution, p.policy)
    )
      return answer(state, '서버 실행 정책 변경 · 기존 시트 제안 만료 대기');
    // Only the exact prepared preview and its current server policy can be dispatched. An unknown result is never resent.
    try {
      const r = receipt.safeParse(
        await callGwsTool(access, 'artiws_action_execute_policy', {
          connectionId,
          proposalId: p.proposalId,
          previewHash: p.previewHash,
          policyRevision: p.policy.policyRevision,
          policyDigest: p.policy.policyDigest,
          idempotencyKey: 'axsheet-' + digest([operationKey, p.proposalId]),
        }),
      );
      if (!r.success || r.data.proposalId !== p.proposalId) p.phase = 'unknown';
      else {
        p.receiptId = r.data.receiptId;
        p.phase = r.data.outcome === 'succeeded' ? 'check' : r.data.outcome;
      }
    } catch {
      p.phase = 'unknown';
    }
    return answer(state, status(p));
  }
  const proposal = proposalSchema.parse(
    await callGwsTool(access, 'artiws_v15_artifact_prepare', {
      // Advisory desktop session counter. Server-issued connection identity is verified on every read.
      accountGeneration: 0,
      connectionId,
      target: { fileId: target, format: 'spreadsheet' },
      changes,
      operationKey,
    }),
  );
  if (
    proposal.preview.target.fileId !== target ||
    !isDeepStrictEqual(proposal.preview.target.changes, changes)
  )
    throw new TeamSheetConflict('ARTIWS 시트 제안의 대상 또는 내용이 달라 다시 확인해야 합니다.');
  const automatic =
    proposal.risk === 'routine' &&
    !proposal.approvalRequired &&
    proposal.policy?.mode === 'automatic';
  const dateRanges = new Set(
    changes.filter((c) => c.kind === 'sheet-basic-format').map((c) => digest(c.selection)),
  );
  const proof: Proof[] = changes.flatMap((c) =>
    c.kind === 'sheet-cells'
      ? [
          {
            selection: c.selection,
            digest: digest(c.cells),
            ...(dateRanges.has(digest(c.selection)) ? { numberFormat: 'DATE' as const } : {}),
          },
        ]
      : [],
  );
  state.pending = {
    proposalId: proposal.proposalId,
    previewHash: proposal.previewHash,
    expiresAt: proposal.expiresAt,
    phase: automatic ? 'ready' : 'review',
    exposure: proposal.preview.target.exposure,
    fileVersion,
    policy: automatic ? policy.parse(proposal.policy) : undefined,
    operationKey,
    proof,
  };
  return answer(state, status(state.pending));
}
