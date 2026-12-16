import { sql } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { withUserScope, type UserScopedTx } from '@/lib/db/withUserScope';
import { decryptToken, encryptToken } from '@/lib/security/tokenCipher';
import { gwsSheetState, sheetOperationKey } from './gwsSheet';
import { digest, planGwsSheet, readRange } from './gwsSheetPlan';
import { readGwsWorkbookDetails } from './gwsSheetRead';
import { gwsWorkConnection } from './gwsWorkAuth';
import { callGwsTool, GwsError } from './gwsTransport';
import { outputSheet } from './outputSheet';
import { workspaceData } from './work';

export const reviewRequest = z.discriminatedUnion('step', [
  z.object({ step: z.literal('preview') }).strict(),
  z
    .object({ step: z.enum(['approve', 'confirm']), key: z.string().regex(/^[a-f0-9]{64}$/) })
    .strict(),
]);
type State = z.infer<typeof gwsSheetState>;
const conflict = () => new Error('변경 내용이나 승인 상태가 바뀌었습니다. 내용을 다시 확인하세요.');
export class SheetApprovalError extends Error {}
function column(index: number) {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
  return label;
}
const show = (cell: { kind: string; value?: string | number | boolean }) =>
  cell.kind === 'empty' ? '(빈 셀)' : String(cell.value);

export async function handleSheetApproval(
  user: string,
  accountId: string,
  input: z.infer<typeof reviewRequest>,
) {
  const account = await gwsWorkConnection(user, accountId);
  const binding = { epoch: account.epoch, googleSubject: account.googleSubject };
  const target = outputSheet();
  const [job] = await withUserScope(user, (tx) =>
    tx.execute<{ id: string; workspace_id: string }>(
      sql`SELECT id,workspace_id FROM ax_manager_sync_jobs WHERE google_id=${accountId} AND user_id=${user} AND kind='publish'`,
    ),
  );
  if (!target || !job) throw conflict();
  async function locked(tx: UserScopedTx) {
    const team = await workspaceData(tx, user, job.workspace_id, true);
    await account.verify(tx);
    const [row] = await tx.execute<{
      state: unknown;
    }>(sql`SELECT j.gws_sheet_state AS state FROM ax_manager_sync_jobs j
      JOIN ax_manager_workspaces w ON w.workspace_id=j.workspace_id AND w.sheet_publisher_job=j.id
      WHERE j.id=${job.id} AND j.user_id=${user} AND j.google_id=${accountId} AND j.kind='publish' FOR UPDATE OF j`);
    const state = gwsSheetState.parse(row?.state);
    if (
      team.isExample ||
      state.connectionId !== account.connectionId ||
      state.target !== target ||
      !isDeepStrictEqual(state.binding, binding)
    )
      throw conflict();
    return { state, team };
  }
  async function save(tx: UserScopedTx, state: State, outcome: string) {
    await tx.execute(sql`UPDATE ax_manager_sync_jobs SET gws_sheet_state=${JSON.stringify(state)}::jsonb,
      outcome=${outcome}, ready_at=now() WHERE id=${job.id} AND user_id=${user}`);
  }
  const initial = await withUserScope(user, locked);
  if (initial.state.pending?.phase !== 'review') throw conflict();
  const read = () => readGwsWorkbookDetails(account.access, target, account.connectionId, binding);
  const { title, version, sheets } = await read();
  const prepare = await withUserScope(user, async (tx) => {
    const { state, team } = await locked(tx);
    const p = state.pending;
    if (!p || p.phase !== 'review' || !p.exposure) throw conflict();
    if (p.proposalId !== initial.state.pending?.proposalId || p.fileVersion !== version)
      throw conflict();
    const { changes } = planGwsSheet(team.dataset, sheets, target);
    const operationKey = sheetOperationKey(state, changes);
    if (!changes.length || p.operationKey !== operationKey) throw conflict();
    const key = digest([
      user,
      accountId,
      job.id,
      p.proposalId,
      operationKey,
      team.revision,
      version,
      p.exposure,
    ]);
    const manual = p.manual?.reviewKey === key ? p.manual : undefined;
    const rows = changes.flatMap((change) => {
      const s = change.selection;
      const sheet = sheets.find((g) => g.properties.sheetId === s.sheetId)!;
      const old = readRange(sheet, s)[0];
      return Array.from({ length: s.endColumn - s.startColumn }, (_, at) => ({
        address: sheet.properties.title + '!' + column(s.startColumn + at) + (s.startRow + 1),
        before: change.kind === 'sheet-cells' ? show(old[at]) : '표시 형식',
        after: change.kind === 'sheet-cells' ? show(change.cells[0][at]) : '날짜',
      }));
    });
    if (input.step === 'preview')
      return {
        kind: 'preview' as const,
        result: {
          key: manual?.challengeKey ?? key,
          serverPreview: manual?.preview,
          title,
          rows,
          target,
          email: account.email,
          external: p.exposure === 'external',
          availableAt: p.expiresAt,
          confirmation: !!manual,
        },
      };
    if (input.key !== (manual?.challengeKey ?? key) || (input.step === 'confirm') !== !!manual)
      throw conflict();
    // The ARTIWS proposal has no external cancellation/handoff. Its lifetime must end before a separate write can start.
    if (Date.parse(p.expiresAt) > Date.now())
      throw new SheetApprovalError('기존 ARTIWS 제안이 만료된 뒤 반영할 수 있습니다.');
    const args = {
      service: 'drive',
      action: 'apply_sheet_changes',
      target: { fileId: target, exposure: p.exposure, changes },
      ...(manual ? { confirmToken: decryptToken(manual.tokenCipher) } : {}),
    };
    // Commit an in-flight marker before dispatch. A crash, double-click or lost response cannot resend the write.
    p.phase = 'unknown';
    delete p.manual;
    await save(tx, state, '시트 반영 결과 확인 중');
    return {
      kind: 'dispatch' as const,
      args,
      key,
      revision: team.revision,
      version,
      proposal: p.proposalId,
    };
  });
  if (prepare.kind === 'preview') return prepare.result;
  const fresh = await read().catch(() => null);
  return withUserScope(user, async (tx) => {
    const { state, team } = await locked(tx);
    const p = state.pending;
    if (!p || p.phase !== 'unknown' || p.proposalId !== prepare.proposal) throw conflict();
    if (!fresh || team.revision !== prepare.revision || fresh.version !== prepare.version) {
      p.phase = 'review';
      await save(tx, state, '시트 변경 승인 필요 · 내용이 바뀌어 다시 확인해야 합니다.');
      return { message: '반영 전 확인을 마치지 못했습니다. 변경 내용을 다시 확인하세요.' };
    }
    let raw: unknown;
    try {
      raw = await callGwsTool(account.access, 'workspace_action', prepare.args);
    } catch (error) {
      if (
        error instanceof GwsError &&
        z.object({ status: z.literal('REJECTED') }).safeParse(error.payload).success
      )
        raw = error.payload;
      else return { message: '시트 실행 결과를 확인 중입니다. 처리 기록을 확인하세요.' };
    }
    const result = z
      .object({
        status: z.string(),
        confirmToken: z.string().optional(),
        confirm_token: z.string().optional(),
        preview: z.union([z.string(), z.record(z.unknown())]).optional(),
      })
      .safeParse(raw);
    if (!result.success) return { message: '시트 실행 결과를 확인 중입니다.' };
    const { status, confirmToken, confirm_token, preview } = result.data;
    if (status === 'CONFIRMATION_REQUIRED' && preview && (confirmToken || confirm_token)) {
      const targetPreview = typeof preview === 'object' && preview.target;
      const intended = prepare.args.target;
      const parsedTarget = z
        .object({
          fileId: z.string().optional(),
          exposure: z.string().optional(),
          changes: z.array(z.unknown()).optional(),
        })
        .safeParse(targetPreview);
      const mismatched =
        typeof preview === 'object' &&
        ((preview.service !== undefined && preview.service !== 'drive') ||
          (preview.action !== undefined && preview.action !== 'apply_sheet_changes') ||
          (preview.target !== undefined &&
            (!parsedTarget.success ||
              (parsedTarget.data.fileId !== undefined &&
                parsedTarget.data.fileId !== intended.fileId) ||
              (parsedTarget.data.exposure !== undefined &&
                parsedTarget.data.exposure !== intended.exposure) ||
              (parsedTarget.data.changes !== undefined &&
                !isDeepStrictEqual(parsedTarget.data.changes, intended.changes)))));
      const displayed = typeof preview === 'string' ? preview : JSON.stringify(preview, null, 2);
      if (
        mismatched ||
        displayed.length > 200000 ||
        displayed.includes((confirmToken || confirm_token)!)
      ) {
        p.phase = 'review';
        await save(tx, state, '시트 변경 승인 필요 · 서버 미리보기와 대상이 일치하지 않습니다.');
        return { message: '서버 확인 내용이 일치하지 않아 시트 반영을 중지했습니다.' };
      }
      const challengeKey = digest([prepare.key, displayed, confirmToken || confirm_token]);
      p.phase = 'review';
      p.manual = {
        reviewKey: prepare.key,
        challengeKey,
        preview: displayed,
        tokenCipher: encryptToken((confirmToken || confirm_token)!),
      };
      await save(tx, state, '시트 변경 승인 필요 · 서버 최종 확인 대기');
      return {
        confirmation: true,
        key: challengeKey,
        serverPreview: displayed,
        message: '서버가 최종 확인을 요청했습니다. 같은 변경 내용을 확인하고 반영하세요.',
      };
    }
    if (status === 'REJECTED') {
      p.phase = 'review';
      await save(tx, state, '시트 변경 승인 필요 · 서버가 요청을 거절했습니다.');
      return { message: '서버가 요청을 거절했습니다. 시트 권한과 변경 내용을 확인하세요.' };
    }
    if (status === 'OK' || status === 'DONE') {
      p.phase = 'check';
      await save(tx, state, '시트 반영 결과 확인 중');
    }
    return { message: '시트 반영 결과를 다시 읽어 확인합니다.' };
  });
}
