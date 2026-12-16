import { z } from 'zod';
import { callGwsTool } from './gwsTransport';
import { TeamJoinError } from './workspaceSetup';
import { isNamedEditor, missingEditor, teamDriveId } from './teamDrive';

// AX_TF shared drive containing the team's production ledger. Check the drive's
// named members, not anyone who happens to have a link to an individual sheet.
const pageSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    items: z.array(z.object({ type: z.string(), email: z.string().nullish(), role: z.string() })),
    nextCursor: z.string().min(1).nullable(),
    meta: z.object({
      state: z.literal('fresh'),
      binding: z.object({ connectionId: z.string(), googleSubject: z.string(), epoch: z.number() }),
    }),
  }),
});

export async function verifyFirstTeamJoin(
  access: string,
  osEmail: string,
  profile: { connectionId: string; googleSubject: string; epoch: number },
) {
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const raw = await callGwsTool(access, 'artiws_gws_read', {
      operation: 'drive.permissions.list',
      input: { fileId: teamDriveId, ...(cursor ? { cursor } : {}) },
    });
    const { data } = pageSchema.parse(raw);
    const binding = data.meta.binding;
    if (
      binding.connectionId !== profile.connectionId ||
      binding.googleSubject !== profile.googleSubject ||
      binding.epoch !== profile.epoch
    )
      throw new TeamJoinError('확인 중인 업무 계정이 바뀌었습니다. 다시 연결해 주세요.');
    if (data.items.some((member) => isNamedEditor(member.type, member.role, member.email, osEmail)))
      return;
    cursor = data.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('Repeated drive permissions cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  throw new TeamJoinError(missingEditor);
}
