// The reason is supplied by the validator and must never contain source or model text.
export class JudgmentRejected extends Error {
  readonly status = 502;
}
