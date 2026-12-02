// 클로드 커넥터(MCP) 공통: 허용 계정, 토큰 암호화, Firebase 읽기·쓰기, 통화요청 정리
// '_'로 시작하는 파일은 Vercel 이 주소로 만들지 않습니다.
const crypto = require('crypto');

const FIREBASE_WEB_API_KEY = 'AIzaSyCh6OcS4h2Y8SaELU0Xm-HnlV3kxyER8uY';   // 공개값 (config.js 와 같음)
const DB_URL = 'https://bs-monitor-45946-default-rtdb.asia-southeast1.firebasedatabase.app';

// 커넥터를 쓸 수 있는 계정 → 처리자 이름 (2026-12-02: 원장님 계정만)
const MCP_USERS = { 'dvmppiru@gmail.com': '김형준' };

// 클로드가 로그인 뒤 돌아갈 주소 (이 외의 주소로는 로그인 코드를 보내지 않음)
const ALLOWED_REDIRECTS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];

const ACCESS_TTL = 60 * 60 * 1000;            // 1시간
const REFRESH_TTL = 180 * 24 * 60 * 60 * 1000; // 180일
const CODE_TTL = 5 * 60 * 1000;               // 5분

// ── 응답 도우미 ─────────────────────────────────────────────
function baseUrl(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${host}`;
}
function sendJson(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  for (const k in headers) res.setHeader(k, headers[k]);
  res.end(body === undefined ? '' : JSON.stringify(body));
}
async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    return parseBody(String(req.body), req.headers['content-type']);
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return parseBody(Buffer.concat(chunks).toString('utf8'), req.headers['content-type']);
}
function parseBody(raw, type = '') {
  if (!raw) return {};
  if (/x-www-form-urlencoded/.test(type)) return Object.fromEntries(new URLSearchParams(raw));
  try { return JSON.parse(raw); } catch { return Object.fromEntries(new URLSearchParams(raw)); }
}

// ── 토큰 암호화 (AES-256-GCM) ──────────────────────────────
// 토큰 안에 계정·만료·Firebase 갱신 토큰이 암호화돼 들어 있어 서버에 따로 저장하지 않습니다.
// 암호화 키: Vercel 환경변수 MCP_SECRET 이 있으면 그것, 없으면 이미 Vercel 에만 있는
// 비밀값(FLOW_API_KEY + FLOW_WEBHOOK_TOKEN)에서 만듦 → 새 비밀값을 따로 다룰 필요 없음.
// 이 값들을 바꾸면 이미 발급한 연결이 끊깁니다(클로드 설정에서 커넥터 다시 연결).
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
function key() {
  const own = process.env.MCP_SECRET;
  const s = own && own.length >= 32 ? 'own:' + own
    : (process.env.FLOW_API_KEY && process.env.FLOW_WEBHOOK_TOKEN ? 'flow:' + process.env.FLOW_API_KEY + '\n' + process.env.FLOW_WEBHOOK_TOKEN : '');
  if (!s) throw new Error('서버 비밀값이 없습니다 (Vercel 환경변수 MCP_SECRET 또는 FLOW_API_KEY·FLOW_WEBHOOK_TOKEN)');
  return crypto.createHash('sha256').update('bsm-mcp-v1:' + s).digest();
}
function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return b64u(Buffer.concat([iv, c.getAuthTag(), enc]));
}
function open(token) {
  try {
    const b = unb64u(token);
    if (b.length < 29) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  } catch { return null; }
}
const allowedUser = (email) => Object.prototype.hasOwnProperty.call(MCP_USERS, String(email || '').toLowerCase());

// ── Firebase (원장님 계정 권한으로 Realtime Database REST 사용) ────────────
async function lookupIdToken(idToken) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_WEB_API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  const j = await r.json().catch(() => ({}));
  const u = j && j.users && j.users[0];
  if (!r.ok || !u || !u.emailVerified) return null;
  return String(u.email || '').toLowerCase();
}
const idCache = new Map();   // Firebase 갱신 토큰 → {idToken, exp}
async function firebaseIdToken(refreshToken) {
  const hit = idCache.get(refreshToken);
  if (hit && hit.exp > Date.now() + 60000) return hit.idToken;
  const r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${FIREBASE_WEB_API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }).toString(),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id_token) throw new Error('Firebase 로그인이 만료되었습니다. 클로드 설정에서 BS모니터 커넥터를 다시 연결해 주세요.');
  idCache.set(refreshToken, { idToken: j.id_token, exp: Date.now() + Number(j.expires_in || 3600) * 1000 });
  return j.id_token;
}
async function db(method, path, idToken, body) {
  const r = await fetch(`${DB_URL}/${path}.json?auth=${encodeURIComponent(idToken)}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`모니터 데이터 ${method === 'GET' ? '읽기' : '저장'} 실패 (HTTP ${r.status})`);
  return j;
}

// ── 통화요청 정리 (calls.js·config.js 와 같은 규칙, 바꿀 때 같이 바꿀 것) ──────
const VETS = ['김형준', '조문주', '송애라', '유수민', '정소연'];
const VET_SHORT = { '김형준': 'Joon', '조문주': 'Jo', '송애라': 'Song', '유수민': 'Yu', '정소연': 'So' };
const shortName = (n) => String(n || '').replace(/\s*(대표)?\s*(원장님|선생님|원장|쌤|님)\s*$/, '').trim();
function vetCanonical(n) {
  const s = shortName(n);
  const low = s.toLowerCase();
  for (const v of VETS) if (VET_SHORT[v].toLowerCase() === low || v === s) return v;
  return s;
}
// calls.js completionText 와 같은 형식
function completionText(c, who, memo) {
  const title = shortName(who);
  const reason = (c.reason || '').trim();
  const lines = [`✅ 통화완료 – ${c.owner}(${c.pet}) by ${title}${reason ? ` : ${reason}` : ''}`];
  const note = (c.note || '').trim();
  if (note) lines.push(`문의사항 : ${note.split('\n').map((l) => '*' + l.trim()).join('\n')}`);
  if (memo) lines.push(`통화메모: ${memo}`);
  return lines.join('\n');
}
// 예약 통화 알림 시각 (한국 시간 기준, calls.js callDue 와 같음)
const DAY = 86400000, KST = 9 * 3600000;
function callDue(c) {
  if (c.dueAt) return c.dueAt;
  if (!c.tomorrow) return 0;
  const kstMidnight = Math.floor((c.at + KST) / DAY) * DAY - KST;
  return kstMidnight + DAY + 9 * 3600000;
}
const fmt = (t, opt) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', ...opt }).format(new Date(t));
const fmtHM = (t) => fmt(t, { hour: '2-digit', minute: '2-digit', hour12: false });
function fmtMDHM(t) {   // 12/2 15:19
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
}

async function postFlow(text) {
  if (!process.env.FLOW_WEBHOOK_TOKEN) throw new Error('Vercel 환경변수 FLOW_WEBHOOK_TOKEN 이 없습니다');
  const hookId = process.env.FLOW_HOOK_ID || '4d7b79c7-441f-49fc-b743-7cf28872a1b3';
  const r = await fetch(`https://api.flow.team/webhook/${encodeURIComponent(hookId)}/service`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-flow-webhook-token': process.env.FLOW_WEBHOOK_TOKEN },
    body: JSON.stringify({ text: String(text).slice(0, 2000) }),
  });
  if (!r.ok) throw new Error(`플로우 전송 실패 (HTTP ${r.status})`);
}

module.exports = {
  MCP_USERS, ALLOWED_REDIRECTS, ACCESS_TTL, REFRESH_TTL, CODE_TTL,
  baseUrl, sendJson, readBody, b64u, seal, open, allowedUser,
  lookupIdToken, firebaseIdToken, db, shortName, vetCanonical, completionText, callDue, fmtHM, fmtMDHM, postFlow,
};
