// Shared OpenAI-compatible proxy. Uses only web standard APIs so the same code
// runs in Node 18+ (server.mjs) and in a Cloudflare Worker (worker.mjs).

export const DEFAULT_BASE = 'https://api.tokenrouter.com/v1';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export function resolveBase(env = {}) {
  const raw = (env.TOKENROUTER_BASE_URL || env.API_BASE_URL || DEFAULT_BASE).trim();
  return raw.replace(/\/+$/, '');
}

export function resolveKey(request, env = {}) {
  const fromEnv = (env.TOKENROUTER_API_KEY || env.API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  const header = (request.headers.get('x-api-key') || '').trim();
  return header;
}

export function health(env = {}) {
  return json({
    ok: true,
    keyConfigured: Boolean((env.TOKENROUTER_API_KEY || env.API_KEY || '').trim()),
    baseUrl: resolveBase(env),
  });
}

export async function handleChat(request, env = {}) {
  if (request.method !== 'POST') return json({ error: { message: 'Use POST.' } }, 405);

  const key = resolveKey(request, env);
  if (!key) {
    return json(
      {
        error: {
          message:
            'No API key configured. Add one in Settings, or set TOKENROUTER_API_KEY on the server.',
        },
      },
      401,
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: { message: 'Request body was not valid JSON.' } }, 400);
  }

  const upstream = `${resolveBase(env)}/chat/completions`;
  let upstreamRes;
  try {
    upstreamRes = await fetch(upstream, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: payload.stream ? 'text/event-stream' : 'application/json',
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    return json(
      {
        error: {
          message: `Could not reach ${upstream}: ${err && err.message ? err.message : String(err)}`,
        },
      },
      502,
    );
  }

  const headers = new Headers({
    'content-type': upstreamRes.headers.get('content-type') || 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no',
  });

  const body = upstreamRes.body;
  if (!body) return new Response(null, { status: upstreamRes.status, headers });
  return new Response(body, { status: upstreamRes.status, headers });
}

export async function handleModels(request, env = {}) {
  const key = resolveKey(request, env);
  const upstream = `${resolveBase(env)}/models`;
  try {
    const res = await fetch(upstream, {
      headers: key ? { authorization: `Bearer ${key}` } : {},
    });
    const text = await res.text();
    return new Response(text, {
      status: res.status,
      headers: {
        'content-type': res.headers.get('content-type') || 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    return json({ error: { message: `Could not reach ${upstream}: ${err && err.message ? err.message : String(err)}` } }, 502);
  }
}
