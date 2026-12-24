import { JudgmentRejected } from './judgmentRejected';
import { promptFor, type ModelTask } from './workerPrompts';
import { requestWorkerJudgment } from './judgmentRelay';
import { z } from 'zod';
import { runAiGenerate } from '@/lib/ai/aiGateway';
import { classifyWithCodex } from './codexJudgment';
import { EXCLUSION_REASONS, PROJECT_LIFECYCLES, QUESTION_KINDS } from './ledgerTypes';

const label = z.string().trim().min(1).max(120);
const summary = z.string().trim().min(1).max(160);
const ref = z.number().int().nonnegative();
const proof = z.object({ ref, quote: z.string().trim().min(2).max(180) }).strict();
const day = z.string().date();
const signal = z.enum(['workspace', 'goal', 'multiple_days', 'assignment', 'wbs']);
const project = z
  .object({
    name: label,
    kind: z.enum(['core', 'ops']),
    lifecycle: z.enum(PROJECT_LIFECYCLES).optional(),
    signals: z.array(proof.extend({ type: signal })).max(5),
  })
  .strict();
const work = z
  .object({ title: label, summary, proof, actor: label.optional(), worklogId: label.optional() })
  .strict();
const task = z
  .object({
    proofs: z.array(proof).min(1).max(12),
    confidence: z.number().min(0).max(1),
    taskId: label.optional(),
    projectId: label.optional(),
    project: project.optional(),
    title: label,
    summary,
    category: z.enum(['기획·설계', '조사·분석', '제작·구현', '검증', '운영·지원']),
    stage: z.enum(['리서치', '기획', '프로토타입', '개발·테스트', '출시·운영']).optional(),
    owner: label.optional(),
    plan: z
      .object({
        start: day.optional(),
        due: day.optional(),
        eta: day.optional(),
        decidedAt: day.optional(),
        assignedAt: day.optional(),
        assignee: label.optional(),
        assignees: z.array(label).optional(),
        proof,
        basis: summary.optional(),
        weekly: summary.optional(),
        wbsCode: z.string().trim().min(1).max(16).optional(),
        groups: z.array(label).max(4).optional(),
      })
      .strict(),
    completion: z
      .object({ status: z.enum(['completed', 'rework']), proof, basis: summary })
      .strict()
      .optional(),
    work: z.array(work).max(12),
  })
  .strict();
export const judgment = z
  .object({
    tasks: z.array(task.extend({ plan: task.shape.plan.optional() })).max(48),
    candidates: z.array(project).max(12).optional(),
    questions: z
      .array(
        z
          .object({
            title: label,
            summary,
            proofs: z.array(proof).min(1).max(12),
            taskId: label.optional(),
            projectId: label.optional(),
            projectName: label.optional(),
            kind: z.enum(QUESTION_KINDS),
            // Ignored: each kind has fixed answers (D03). Accepted in any shape so a model
            // that still writes choices (long or many) does not fail the whole judgment.
            choices: z.unknown().optional(),
          })
          .strict(),
      )
      .max(12)
      .optional(),
    ignored: z.array(z.object({ ref, reason: z.enum(EXCLUSION_REASONS) }).strict()).max(12),
  })
  .strict();
export type TeamDecision = z.infer<typeof judgment>;
export type TaskDecision = TeamDecision['tasks'][number];
export type Proof = z.infer<typeof proof>;

function unavailable(message: string, status = 503) {
  return Object.assign(new Error(message), { status });
}

function localChatUrl() {
  const base = new URL(process.env.AX_MANAGER_OLLAMA_URL || 'http://localhost:11434');
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw unavailable('AX 관리장의 사내 모델 주소 설정을 확인하세요.');
  return new URL(base.pathname.replace(/\/$/, '') + '/api/chat', base.origin);
}

export function requestJudgment(input: object): Promise<TeamDecision> {
  return requestModel('judgment', input, judgment);
}

const quote = z.string().trim().min(2).max(200);
export const cardBatch = z
  .object({
    cards: z
      .array(
        z
          .object({
            ref,
            kind: z.enum(['meeting', 'plan', 'proposal', 'report', 'code', 'message', 'ai_chat', 'document']),
            skip: z.boolean().optional(),
            goal: quote.optional(),
            deliverable: quote.optional(),
            actions: z.array(quote).max(8).optional(),
            plans: z.array(quote).max(8).optional(),
            decisions: z.array(quote).max(6).optional(),
            completion: quote.optional(),
            people: z.array(z.string().trim().min(1).max(60)).max(8).optional(),
          })
          .passthrough(),
      )
      .max(40),
  })
  .passthrough();
export type CardBatch = z.infer<typeof cardBatch>;

// Cards use a lighter model of the same provider (ADR 2026-12-14 work cards).
export function cardModel() {
  return (
    process.env.AX_MANAGER_CARD_MODEL?.trim() ||
    (['codex', 'codex-worker'].includes(process.env.AX_MANAGER_AI_PROVIDER || '')
      ? 'gpt-6-luna'
      : undefined)
  );
}
export function requestCards(input: object): Promise<CardBatch> {
  return requestModel('card', input, cardBatch, cardModel());
}

// Per-kind call counters for measuring the pipeline. Never holds content.
export const modelStats: Record<string, { calls: number; ms: number; inChars: number; outChars: number }> = {};
function countCall(kind: string, started: number, input: string, output: string) {
  const s = (modelStats[kind] ??= { calls: 0, ms: 0, inChars: 0, outChars: 0 });
  s.calls++;
  s.ms += Date.now() - started;
  s.inChars += input.length;
  s.outChars += output.length;
}

// Every model task goes through the configured provider. The worker receives only the
// task kind and runs the matching prompt it bundles.
export async function requestModel<T>(
  kind: ModelTask,
  input: object,
  schema: z.ZodType<T>,
  modelOverride?: string,
): Promise<T> {
  const rules = promptFor(kind);
  if (rules === null) throw unavailable('AX 관리장의 AI 작업 종류를 확인하세요.');
  const provider = process.env.AX_MANAGER_AI_PROVIDER || 'ollama';
  const model = modelOverride || process.env.AX_MANAGER_AI_MODEL?.trim();
  const userContent = JSON.stringify(input);
  const started = Date.now();
  if (userContent.length > 160_000)
    throw unavailable('한 번에 판별할 수 있는 팀 자료의 크기를 넘었습니다.', 422);
  let raw: string;
  if (provider === 'codex-worker') {
    raw = await requestWorkerJudgment(userContent, model, kind);
  } else if (provider === 'codex') {
    raw = await classifyWithCodex(rules, userContent, model);
  } else if (provider === 'ollama') {
    if (!model) throw unavailable('AX 관리장에 사용할 사내 AI 모델을 설정하세요.');
    const url = localChatUrl();
    try {
      const response = await fetch(url, {
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(90_000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          format: 'json',
          options: { temperature: 0, num_ctx: 32768, num_predict: 8192 },
          messages: [
            { role: 'system', content: rules },
            { role: 'user', content: userContent },
          ],
        }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (typeof result.message?.content !== 'string' || result.done === false) throw new Error();
      raw = result.message.content;
    } catch {
      throw unavailable('사내 AI 모델 응답을 받지 못했습니다. 모델과 연결 상태를 확인하세요.');
    }
  } else {
    const providers = {
      openai: 'OPENAI_API_KEY',
      gemini: 'GEMINI_API_KEY',
      anthropic: 'ANTHROPIC_API_KEY',
    } as const;
    if (provider !== 'openai' && provider !== 'gemini' && provider !== 'anthropic')
      throw unavailable('AX 관리장의 AI 공급자 설정을 확인하세요.');
    // A concrete, configured preference is a single-provider chain in the OS gateway.
    if (!process.env[providers[provider]]?.trim())
      throw unavailable('선택한 OS AI 공급자의 연결 정보를 설정하세요.');
    try {
      raw = await runAiGenerate({
        provider,
        model,
        userContent,
        systemInstruction: rules,
        temperature: 0,
        maxOutputTokens: 8192,
        timeoutMs: 60_000,
        deadlineMs: 90_000,
      });
    } catch {
      throw unavailable('선택한 OS AI 공급자의 응답을 받지 못했습니다.');
    }
  }
  countCall(kind, started, userContent, raw);
  try {
    if (raw.length > 128_000) throw new Error();
    return schema.parse(
      JSON.parse(
        raw
          .trim()
          .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
          .replace(/\s*\x60\x60\x60$/, ''),
      ),
    );
  } catch {
    throw new JudgmentRejected('응답 형식 불일치');
  }
}
