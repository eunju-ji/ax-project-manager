const maxVideo = 16 * 1024 * 1024;
const headPattern = /^[a-f0-9]{40}$/;
export type Video = { mime: string; bytes: Buffer };

async function limited(response: Response, limit: number) {
  if (!response.ok) throw new Error('demo_http_' + response.status);
  if (!response.body || Number(response.headers.get('content-length')) > limit)
    throw new Error('demo_size_limit');
  const reader = response.body.getReader(),
    parts: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) throw new Error('demo_size_limit');
      parts.push(Buffer.from(value));
    }
    return Buffer.concat(parts, total);
  } finally {
    await reader.cancel();
  }
}
export function video(bytes: Buffer): Video {
  if (
    bytes.length > 12 &&
    bytes.readUInt32BE(0) === 0x1a45dfa3 &&
    bytes.subarray(0, 128).includes(Buffer.from('webm'))
  )
    return { mime: 'video/webm', bytes };
  if (bytes.length > 12 && bytes.toString('ascii', 4, 8) === 'ftyp')
    return { mime: 'video/mp4', bytes };
  throw new Error('demo_invalid_video');
}

async function attachment(html: string, token: string) {
  // Only media GitHub rendered as video, not arbitrary links in the author's text.
  const match = html.match(/<(?:video|source)\b[^>]*?\bsrc="([^"]+)"/i);
  if (!match) return null;
  let url = new URL(match[1].replace(/&amp;/g, '&'));
  for (let i = 0; i < 4; i++) {
    const github =
      url.hostname === 'github.com' &&
      /^\/user-attachments\/assets\/[a-f0-9-]{36}$/i.test(url.pathname);
    const cdn = [
      'private-user-images.githubusercontent.com',
      'user-images.githubusercontent.com',
      'github-production-user-asset-6210df.s3.amazonaws.com',
    ].includes(url.hostname);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || (!github && !cdn))
      return null;
    const r = await fetch(url, {
      redirect: 'manual',
      headers: github ? { Authorization: 'Bearer ' + token } : {},
      signal: AbortSignal.timeout(30000),
    });
    if (r.status >= 300 && r.status < 400 && r.headers.has('location')) {
      url = new URL(r.headers.get('location')!, url);
      await r.body?.cancel();
      continue;
    }
    return video(await limited(r, maxVideo));
  }
  throw new Error('demo_redirect_limit');
}

export async function prepareDemo(
  repo: string,
  source: string,
  revision: string,
  token: string,
): Promise<Video | null> {
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
    !/^(pull\/[1-9][0-9]*|commit\/[a-f0-9]{40})$/.test(source)
  )
    throw new Error('demo_invalid_source');
  const api = 'https://api.github.com/repos/' + repo + '/';
  async function get(path: string, accept = 'application/vnd.github+json') {
    return fetch(api + path, {
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: accept,
        'User-Agent': 'Ontology-AX-demo',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
  }
  const head = revision.split('/')[0];
  if (!headPattern.test(head)) throw new Error('demo_invalid_revision');
  let schema = false;
  let selection = false;
  const [type, id] = source.split('/');
  if (type === 'pull') {
    const pr = JSON.parse(
      (
        await limited(await get('pulls/' + id, 'application/vnd.github.full+json'), 3 * 1024 * 1024)
      ).toString(),
    );
    if (pr.head.sha !== head || head + '/' + pr.updated_at !== revision) return null;
    const existing = await attachment(pr.body_html || '', token);
    if (existing) return existing;
    if (
      repo.toLowerCase() !== 'eunju-ji/data_lab' ||
      pr.head.repo?.full_name?.toLowerCase() !== repo.toLowerCase()
    )
      return null;
  } else {
    if (repo.toLowerCase() !== 'eunju-ji/data_lab' || id !== head) return null;
    const pulls = JSON.parse(
      (await limited(await get('commits/' + head + '/pulls?per_page=1'), 512 * 1024)).toString(),
    );
    if (pulls.length) return null;
  }
  for (let page = 1; page <= 30; page++) {
    const endpoint = type === 'pull' ? 'pulls/' + id + '/files' : 'commits/' + head;
    const data = JSON.parse(
      (
        await limited(await get(endpoint + '?per_page=100&page=' + page), 8 * 1024 * 1024)
      ).toString(),
    );
    const rows = type === 'pull' ? data : data.files;
    for (const file of rows) {
      if (file.status === 'removed') continue;
      if (file.filename === 'ui2/public/storage-schema.html') schema = true;
      if (!/^ui2\/public\/(?:index\.html|app\.mjs|data\.mjs|style\.css|lab-menu\.mjs)$/.test(file.filename)) continue;
      // Match changed lines only. A change elsewhere in the same app is insufficient.
      const touched = (file.patch || '').split('\n').filter((line: string) => /^[+-](?![+-])/.test(line));
      if (touched.some((line: string) => /\bfcard\b|\/lab\/catalog\.json|#\/data\b|시연용 비교 문서/.test(line))) selection = true;
    }
    if (rows.length < 100) break;
  }
  // The registered scenario demonstrates document selection; unrelated PRs must not get that movie.
  if (!schema && !selection) return null;
  const endpoint = process.env.AX_MANAGER_DEMO_RENDER_URL;
  if (!endpoint) throw new Error('demo_renderer_unconfigured');
  const folder = 'ui2/public/';
  const entries = JSON.parse(
    (await limited(await get('contents/' + folder + '?ref=' + head), 1024 * 1024)).toString(),
  );
  const files: Record<string, string> = {};
  let total = 0;
  for (const entry of entries) {
    if (
      entry.type !== 'file' ||
      !headPattern.test(entry.sha) ||
      !/^[\w-]+\.(?:html|mjs|js|css)$/.test(entry.name)
    )
      continue;
    if (schema && entry.name !== 'storage-schema.html') continue;
    if (entry.size > 1024 * 1024 || Object.keys(files).length >= 75)
      throw new Error('demo_bundle_limit');
    const bytes = await limited(
      await get('git/blobs/' + entry.sha, 'application/vnd.github.raw+json'),
      1024 * 1024,
    );
    total += bytes.length;
    if (total > 4 * 1024 * 1024) throw new Error('demo_bundle_limit');
    files[entry.name] = bytes.toString('utf8');
  }
  const result = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenario: schema ? 'storage-schema' : 'document-selection', files }),
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  });
  return video(await limited(result, maxVideo));
}
