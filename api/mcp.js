// 클로드 커넥터(MCP, Streamable HTTP) — 주소: /mcp (vercel.json 에서 이 파일로 연결)
// 도구: list_open_calls (미완료 통화요청 보기), complete_call (통화 완료 처리 → 플로우 게시 + 모니터 완료)
// 로그인: /oauth/* (oauth.js). 원장님 계정(_mcp_lib.js MCP_USERS)만 사용 가능
const L = require('./_mcp_lib');

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = `백산 고양이 동물병원 'BS 보호자 모니터'의 플로우 통화요청을 다루는 도구입니다.
- 사용자가 "내 앞으로 온 통화요청", "김형준 앞" 등을 말하면 list_open_calls 로 미완료 요청을 찾습니다. 담당 수의사 이름(김형준·조문주·송애라·유수민·정소연, 또는 Joon·Jo·Song·Yu·So)으로 걸러 볼 수 있습니다.
- 통화를 끝냈다고 하면 complete_call 을 confirm 없이 먼저 불러 플로우에 올라갈 문구를 받아 사용자에게 읽어 주고, 사용자가 맞다고 하면 confirm=true 로 다시 불러 완료합니다. 확인 없이 confirm=true 로 바로 부르지 마세요.
- 어느 요청인지 애매하면(여러 건) 보호자·고양이 이름으로 사용자에게 물어봅니다.
- 통화 결과(예: "내일 예약하고 오시기로 함")는 memo 에 짧게 정리해 넣습니다.`;

const TOOLS = [
  {
    name: 'list_open_calls',
    title: '미완료 통화요청 보기',
    description: '모니터에 남아 있는 미완료 통화요청 목록을 보여 줍니다. vet 으로 담당 수의사를 지정하면 그 사람 앞으로 온 요청만 보여 줍니다. 각 요청의 id 는 complete_call 에 씁니다.',
    inputSchema: {
      type: 'object',
      properties: {
        vet: { type: 'string', description: '담당 수의사 이름 또는 영문 표시명 (예: 김형준, Joon). 비우면 전체' },
        include_scheduled: { type: 'boolean', description: '아직 알림 시각(오전 9시) 전인 내일·지정일 예약 요청도 포함할지 (기본 false)' },
      },
      additionalProperties: false,
    },
    annotations: { title: '미완료 통화요청 보기', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'complete_call',
    title: '통화 완료 처리',
    description: '통화요청을 완료 처리합니다. confirm 없이 부르면 플로우에 올라갈 문구만 미리 보여 주고 아무것도 바꾸지 않습니다. 사용자가 문구를 확인한 뒤 confirm=true 로 부르면 플로우 통화요청방에 BS모니터 이름으로 완료 글을 올리고 모니터의 요청을 완료로 바꿉니다.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'list_open_calls 에서 받은 요청 id' },
        memo: { type: 'string', description: '통화 결과 메모 (예: 내일 예약 후 내원하기로 함). 없으면 비움' },
        handler: { type: 'string', description: '통화한 사람 이름. 비우면 로그인한 원장님(김형준)' },
        confirm: { type: 'boolean', description: 'true 일 때만 실제로 올리고 완료 처리. 사용자가 미리보기 문구를 확인한 뒤에만 true' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { title: '통화 완료 처리', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
];

const text = (s, isError = false) => ({ content: [{ type: 'text', text: s }], ...(isError ? { isError: true } : {}) });

function describe(c, now) {
  const due = L.callDue(c);
  const parts = [`id=${c.id}`, `${L.fmtMDHM(c.at)} 접수`, `${c.owner}(${c.pet})`];
  if (c.reason) parts.push(`용건: ${c.reason}`);
  parts.push(`담당: ${c.doctor ? L.shortName(c.doctor) : '미지정'}`);
  if (c.sender) parts.push(`올린 사람: ${L.shortName(c.sender)}`);
  if (due && due > now) parts.push(`예약 통화(${L.fmtMDHM(due)} 알림 예정)`);
  const ms = Object.values(c.misses || {}).filter((m) => m && m.at).sort((x, y) => x.at - y.at);
  if (ms.length) parts.push(`부재중 ${ms.length}회 (마지막 ${L.fmtHM(ms[ms.length - 1].at)} ${L.shortName(ms[ms.length - 1].by)})${c.recallAt && c.recallAt > ms[ms.length - 1].at ? ` → ${L.fmtHM(c.recallAt)} 부재후 재통화요청` : ''}`);
  let s = '- ' + parts.join(' · ');
  if (c.note) s += `\n  문의사항: ${String(c.note).replace(/\n/g, ' / ')}`;
  return s;
}

async function listOpen(user, args) {
  const idToken = await L.firebaseIdToken(user.rt);
  const all = (await L.db('GET', 'bsm/calls', idToken)) || {};
  const now = Date.now();
  const want = args.vet ? L.vetCanonical(args.vet) : '';
  let list = Object.entries(all).map(([id, c]) => ({ id, ...c })).filter((c) => c && c.status === 'open');
  if (!args.include_scheduled) list = list.filter((c) => !(L.callDue(c) > now));
  if (want) list = list.filter((c) => L.vetCanonical(c.doctor) === want);
  list.sort((a, b) => a.at - b.at);
  const who = want ? `${want} 앞으로 온 ` : '';
  if (!list.length) return text(`${who}미완료 통화요청이 없습니다.`);
  return text(`${who}미완료 통화요청 ${list.length}건 (오래된 순):\n${list.map((c) => describe(c, now)).join('\n')}`);
}

async function complete(user, args) {
  const id = String(args.id || '').trim();
  if (!id || /[.#$\[\]/]/.test(id)) return text('요청 id 가 올바르지 않습니다. list_open_calls 로 다시 확인해 주세요.', true);
  const idToken = await L.firebaseIdToken(user.rt);
  const c = await L.db('GET', `bsm/calls/${id}`, idToken);
  if (!c || !c.owner) return text('그 통화요청을 찾지 못했습니다. list_open_calls 로 다시 확인해 주세요.', true);
  if (c.status !== 'open') return text(`${c.owner}(${c.pet}) 요청은 이미 완료된 상태입니다${c.doneBy ? ` (처리: ${L.shortName(c.doneBy)})` : ''}. 다시 올리지 않았습니다.`, true);
  const handler = L.shortName(args.handler || L.MCP_USERS[user.email] || '');
  const memo = String(args.memo || '').trim().slice(0, 500);
  const msg = L.completionText(c, handler, memo);
  if (args.confirm !== true) {
    return text(`[미리보기 — 아직 올리지 않음]\n플로우 통화요청방에 아래 문구로 올리고 모니터에서 완료 처리합니다:\n\n${msg}\n\n사용자에게 이 내용이 맞는지 확인받은 뒤 confirm=true 로 다시 호출하세요.`);
  }
  await L.postFlow(msg);
  await L.db('PATCH', `bsm/calls/${id}`, idToken, { status: 'done', doneAt: { '.sv': 'timestamp' }, doneBy: handler, doneMemo: memo, doneVia: 'claude' });
  return text(`완료했습니다. 플로우 통화요청방에 올렸고, 모니터에서도 ${c.owner}(${c.pet}) 요청이 완료로 바뀌었습니다.\n\n올린 문구:\n${msg}`);
}

async function handle(msg, user) {
  const { id, method, params = {} } = msg;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (id === undefined || id === null) return null;   // 알림(notifications/*)은 응답 없음
  switch (method) {
    case 'initialize': {
      const v = PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0];
      return ok({ protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'bs-monitor', title: 'BS모니터', version: '1.0.0' }, instructions: INSTRUCTIONS });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS });
    case 'tools/call': {
      const args = params.arguments || {};
      try {
        if (params.name === 'list_open_calls') return ok(await listOpen(user, args));
        if (params.name === 'complete_call') return ok(await complete(user, args));
        return fail(-32602, `알 수 없는 도구: ${params.name}`);
      } catch (e) {
        return ok(text('처리하지 못했습니다: ' + e.message, true));
      }
    }
    case 'resources/list': return ok({ resources: [] });
    case 'prompts/list': return ok({ prompts: [] });
    default: return fail(-32601, `지원하지 않는 기능: ${method}`);
  }
}

module.exports = async (req, res) => {
  const base = L.baseUrl(req);
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
    res.statusCode = 204; return res.end();
  }
  // 로그인 확인 (없거나 만료면 401 → 클로드가 /oauth 로그인 절차를 시작)
  const h = req.headers.authorization || '';
  const tok = h.startsWith('Bearer ') ? L.open(h.slice(7)) : null;
  if (!tok || tok.t !== 'at' || tok.exp < Date.now() || !L.allowedUser(tok.email)) {
    return L.sendJson(res, 401, { error: 'invalid_token', error_description: '로그인이 필요합니다' }, {
      'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
    });
  }
  if (req.method === 'GET') return L.sendJson(res, 405, { error: 'SSE 스트림은 지원하지 않습니다' }, { Allow: 'POST' });
  if (req.method === 'DELETE') return L.sendJson(res, 200, {});
  if (req.method !== 'POST') return L.sendJson(res, 405, { error: 'POST only' });
  const body = await L.readBody(req);
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handle(m, tok)))).filter(Boolean);
    return out.length ? L.sendJson(res, 200, out) : L.sendJson(res, 202);
  }
  if (!body || body.jsonrpc !== '2.0' || !body.method) return L.sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: '잘못된 요청' } });
  const out = await handle(body, tok);
  return out ? L.sendJson(res, 200, out) : L.sendJson(res, 202);
};
