// 클로드 커넥터 로그인 (OAuth 2.1 + PKCE). vercel.json 에서 아래 주소들을 이 파일로 연결합니다.
//   /.well-known/oauth-protected-resource   → ?step=meta-resource
//   /.well-known/oauth-authorization-server → ?step=meta-as
//   /oauth/register  → ?step=register   (클로드가 자기 자신을 등록)
//   /oauth/authorize → ?step=authorize  (원장님이 구글 계정으로 로그인해 연결 허락)
//   /oauth/token     → ?step=token      (클로드가 사용권 토큰을 받음)
// 허용 계정은 _mcp_lib.js MCP_USERS (2026-12-02: dvmppiru@gmail.com 만)
const crypto = require('crypto');
const L = require('./_mcp_lib');

const err = (res, status, error, desc) => L.sendJson(res, status, { error, error_description: desc });

function checkAuthorizeParams(q) {
  if (q.response_type !== 'code') return '지원하지 않는 요청입니다 (response_type)';
  if (!q.client_id) return 'client_id 가 없습니다';
  if (!L.ALLOWED_REDIRECTS.includes(q.redirect_uri)) return '허용되지 않은 돌아갈 주소입니다';
  if (!q.code_challenge || (q.code_challenge_method || 'S256') !== 'S256') return 'PKCE(S256)가 필요합니다';
  return '';
}

function issueTokens(email, rt, clientId) {
  const now = Date.now();
  return {
    access_token: L.seal({ t: 'at', email, rt, cid: clientId, exp: now + L.ACCESS_TTL }),
    token_type: 'Bearer',
    expires_in: Math.floor(L.ACCESS_TTL / 1000),
    refresh_token: L.seal({ t: 'rt', email, rt, cid: clientId, exp: now + L.REFRESH_TTL }),
    scope: 'calls',
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function authorizePage(problem) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BS모니터 · 클로드 연결</title><link rel="icon" href="/icons/internal/icon-32.png">
<style>
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;background:#f3f8fa;color:#1f2937;display:flex;min-height:100vh;align-items:center;justify-content:center}
.box{background:#fff;border-radius:18px;box-shadow:0 6px 30px rgba(0,0,0,.08);padding:32px 28px;max-width:420px;width:calc(100% - 40px);text-align:center}
img{width:72px;height:72px;border-radius:16px}h1{font-size:20px;margin:14px 0 6px}p{color:#4b5563;line-height:1.55;margin:8px 0}
.who{font-weight:700;color:#0f5f73}.btn{display:block;width:100%;margin-top:18px;padding:14px;border:0;border-radius:12px;font-size:16px;font-weight:700;cursor:pointer}
.ok{background:#3c91a6;color:#fff}.sub{background:#eef2f5;color:#374151}.err{color:#b91c1c;font-weight:600}.small{font-size:13px;color:#6b7280}
</style></head><body><div class="box">
<img src="/icons/reception/icon-192.png" alt=""><h1>BS모니터를 클로드에 연결</h1>
<div id="msg">${problem ? `<p class="err">${esc(problem)}</p>` : '<p>로그인 상태를 확인하는 중…</p>'}</div>
<div id="acts"></div>
<p class="small">연결하면 클로드가 미완료 통화요청을 보고, 원장님이 확인한 뒤 통화 완료를 플로우에 올릴 수 있습니다.</p>
</div>
${problem ? '' : `<script type="module">
const CDN = 'https://www.gstatic.com/firebasejs/10.12.2';
const [fa, fau] = await Promise.all([import(CDN + '/firebase-app.js'), import(CDN + '/firebase-auth.js')]);
const cfg = { apiKey: 'AIzaSyCh6OcS4h2Y8SaELU0Xm-HnlV3kxyER8uY', authDomain: location.host, projectId: 'bs-monitor-45946', appId: '1:706414454444:web:c29a9a0176591a08e8a109' };
const auth = fau.getAuth(fa.initializeApp(cfg));
const provider = new fau.GoogleAuthProvider(); provider.setCustomParameters({ prompt: 'select_account' });
const msg = document.getElementById('msg'), acts = document.getElementById('acts');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function login() {
  try { await fau.signInWithPopup(auth, provider); }
  catch (e) { if (/popup|operation-not-supported|web-storage/.test(e.code || '')) return fau.signInWithRedirect(auth, provider); msg.innerHTML = '<p class="err">로그인 실패: ' + esc(e.message) + '</p>'; }
}
async function allow(user) {
  acts.querySelector('.ok').disabled = true; acts.querySelector('.ok').textContent = '연결하는 중…';
  const r = await fetch('/oauth/authorize' + location.search, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken: await user.getIdToken(true), refreshToken: user.refreshToken }) });
  const j = await r.json().catch(() => ({}));
  if (j.redirect) { msg.innerHTML = '<p>연결되었습니다. 클로드로 돌아갑니다…</p>'; acts.innerHTML = ''; location.replace(j.redirect); }
  else { msg.innerHTML = '<p class="err">' + esc(j.error_description || '연결하지 못했습니다') + '</p>'; render(user); }
}
function render(user) {
  if (!user) {
    msg.innerHTML = '<p>원장님 구글 계정으로 로그인해 주세요.</p>';
    acts.innerHTML = '<button class="btn ok">구글 계정으로 로그인</button>';
    acts.querySelector('.ok').onclick = login; return;
  }
  msg.innerHTML = '<p><span class="who">' + esc(user.email) + '</span> 계정으로<br>클로드에 BS모니터를 연결할까요?</p>';
  acts.innerHTML = '<button class="btn ok">연결 허락</button><button class="btn sub">다른 계정으로 로그인</button>';
  acts.querySelector('.ok').onclick = () => allow(user);
  acts.querySelector('.sub').onclick = async () => { await fau.signOut(auth); login(); };
}
fau.getRedirectResult(auth).catch(() => {});
fau.onAuthStateChanged(auth, render);
</script>`}
</body></html>`;
}

module.exports = async (req, res) => {
  const step = (req.query && req.query.step) || '';
  const base = L.baseUrl(req);
  if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', '*'); res.statusCode = 204; return res.end(); }
  try {
    if (step === 'meta-resource') {
      return L.sendJson(res, 200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ['calls'], bearer_methods_supported: ['header'], resource_name: 'BS모니터' });
    }
    if (step === 'meta-as') {
      return L.sendJson(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        registration_endpoint: `${base}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
        scopes_supported: ['calls'],
      });
    }
    if (step === 'register') {
      if (req.method !== 'POST') return err(res, 405, 'invalid_request', 'POST only');
      const b = await L.readBody(req);
      const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris : [];
      if (!uris.length || uris.some((u) => !L.ALLOWED_REDIRECTS.includes(u))) return err(res, 400, 'invalid_redirect_uri', '허용되지 않은 돌아갈 주소입니다');
      return L.sendJson(res, 201, {
        client_id: 'bsm_' + L.b64u(crypto.randomBytes(12)),
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: b.client_name || 'Claude',
        redirect_uris: uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      });
    }
    if (step === 'authorize') {
      const q = req.query || {};
      const problem = checkAuthorizeParams(q);
      if (req.method === 'GET') {
        res.statusCode = problem ? 400 : 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Frame-Options', 'DENY');
        return res.end(authorizePage(problem));
      }
      if (req.method !== 'POST') return err(res, 405, 'invalid_request', 'GET/POST only');
      if (problem) return err(res, 400, 'invalid_request', problem);
      const b = await L.readBody(req);
      const email = b.idToken ? await L.lookupIdToken(String(b.idToken)) : null;
      if (!email) return err(res, 401, 'access_denied', '로그인을 확인하지 못했습니다. 다시 로그인해 주세요.');
      if (!L.allowedUser(email)) return err(res, 403, 'access_denied', `${email} 계정은 이 연결을 쓸 수 없습니다 (원장님 계정만 가능)`);
      if (!b.refreshToken) return err(res, 400, 'invalid_request', '로그인 정보가 부족합니다. 다시 로그인해 주세요.');
      const code = L.seal({ t: 'code', email, rt: String(b.refreshToken), cid: q.client_id, ru: q.redirect_uri, cc: q.code_challenge, exp: Date.now() + L.CODE_TTL });
      const u = new URL(q.redirect_uri);
      u.searchParams.set('code', code);
      if (q.state) u.searchParams.set('state', q.state);
      return L.sendJson(res, 200, { redirect: u.toString() });
    }
    if (step === 'token') {
      if (req.method !== 'POST') return err(res, 405, 'invalid_request', 'POST only');
      const b = await L.readBody(req);
      let clientId = b.client_id;
      const basic = (req.headers.authorization || '').match(/^Basic\s+(.+)$/i);
      if (!clientId && basic) clientId = decodeURIComponent(Buffer.from(basic[1], 'base64').toString('utf8').split(':')[0]);
      if (b.grant_type === 'authorization_code') {
        const c = L.open(b.code);
        if (!c || c.t !== 'code' || c.exp < Date.now()) return err(res, 400, 'invalid_grant', '로그인 코드가 만료되었거나 올바르지 않습니다');
        if (clientId && clientId !== c.cid) return err(res, 400, 'invalid_grant', 'client_id 가 다릅니다');
        if (b.redirect_uri && b.redirect_uri !== c.ru) return err(res, 400, 'invalid_grant', '돌아갈 주소가 다릅니다');
        const want = L.b64u(crypto.createHash('sha256').update(String(b.code_verifier || '')).digest());
        if (!b.code_verifier || want !== c.cc) return err(res, 400, 'invalid_grant', 'PKCE 확인 실패');
        if (!L.allowedUser(c.email)) return err(res, 400, 'invalid_grant', '허용되지 않은 계정입니다');
        return L.sendJson(res, 200, issueTokens(c.email, c.rt, c.cid));
      }
      if (b.grant_type === 'refresh_token') {
        const r = L.open(b.refresh_token);
        if (!r || r.t !== 'rt' || r.exp < Date.now()) return err(res, 400, 'invalid_grant', '연결이 만료되었습니다. 다시 연결해 주세요.');
        if (!L.allowedUser(r.email)) return err(res, 400, 'invalid_grant', '허용되지 않은 계정입니다');
        return L.sendJson(res, 200, issueTokens(r.email, r.rt, r.cid));
      }
      return err(res, 400, 'unsupported_grant_type', '지원하지 않는 grant_type');
    }
    return err(res, 404, 'not_found', '알 수 없는 주소');
  } catch (e) {
    return err(res, 500, 'server_error', e.message);
  }
};
