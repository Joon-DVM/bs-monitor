// BS 보호자 모니터 — 플로우 '통화요청방' 연동 패널 (리셉션·의국 공용)
//  · 플로우 → 여기: 통화요청방의 새 요청을 주기적으로 가져와 카드로 표시
//  · 여기 → 플로우: [통화 완료] + 처리자(필수) + 메모 → 'BS모니터' 봇이 통화요청방에 완료 메시지 작성
import { SETTINGS, Sound, NOW, esc, fmtHM, fmtElapsed, toast, desktopNotify, parseCallMessage, vetLabel, CALL_DUE_HOUR, parseFlowTime, confirmDialog } from './common.js';

const STAFF_KEY = 'bsm.callStaff';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

// 플로우에 올라가는 완료 메시지 (12-02 간소화: 요청자 줄 없음)
//   ✅ 통화완료 – 배은지(배콩이) by 유수민 : 아이 상태 관련   ← 용건이 없으면 ' : …' 생략
//   문의사항 : *오늘 구토하였는데 …      ← 원글에 * 메모가 있을 때만
//   통화메모: …                          ← 완료할 때 메모를 쓴 경우만
// '김형준 원장님' → '김형준' (완료 목록에 이름만 짧게)
const shortName = (n) => String(n || '').replace(/\s*(대표)?\s*(원장님|선생님|원장|쌤|님)\s*$/, '').trim();

export function completionText(c, who, memo) {
  const title = shortName(who);  // 호칭 없이 이름만
  const reason = (c.reason || '').trim();
  // 12-02: 요청자 줄 없앰 → "✅ 통화완료 – 보호자(고양이) by 통화한 사람 : 용건"
  const lines = [`✅ 통화완료 – ${c.owner}(${c.pet}) by ${title}${reason ? ` : ${reason}` : ''}`];
  const note = (c.note || '').trim();
  if (note) lines.push(`문의사항 : ${note.split('\n').map((l) => '*' + l.trim()).join('\n')}`);
  if (memo) lines.push(`통화메모: ${memo}`);
  return lines.join('\n');
}

// 부재중 (12-04): 콜백했는데 보호자가 안 받음 → 플로우에 남기고 요청은 미완료로 둠
//   📵 부재중 – 보호자(고양이) by 시도한 사람 : 용건 (2회째)
//   메모: 문자 남김
export const missList = (c) => Object.values(c.misses || {}).filter((m) => m && m.at).sort((a, b) => a.at - b.at);
// 지금 '부재중' 상태인지: 마지막 부재중이 [재통화요청](recallAt) 뒤에 있으면 부재중 (12-04)
export const isMissed = (c) => { const ms = missList(c); return ms.length > 0 && ms[ms.length - 1].at > (c.recallAt || 0); };
export function missText(c, who, memo) {
  const reason = (c.reason || '').trim();
  const n = missList(c).length + 1;
  const lines = [`📵 부재중 – ${c.owner}(${c.pet}) by ${shortName(who)}${reason ? ` : ${reason}` : ''}${n > 1 ? ` (${n}회째)` : ''}`];
  if (memo) lines.push(`메모: ${memo}`);
  return lines.join('\n');
}

// 통화요청 인식 방식을 고치면 이 번호를 올림 → 새로고침 안 한 예전 화면이 확인 담당을 차지해도
// 새 화면이 따로 확인함 (예전 화면은 예전 방식대로 계속 확인, 같은 요청은 한 번만 저장됨)
const FLOW_LEASE = 'flowSync_p3';

// 예약 통화의 알림 시각: 저장된 dueAt, 없으면(예전 기록) '내일 요청'은 접수 다음 날 오전 9시
export function callDue(c) {
  if (c.dueAt) return c.dueAt;
  if (!c.tomorrow) return 0;
  const d = new Date(c.at); d.setDate(d.getDate() + 1); d.setHours(CALL_DUE_HOUR, 0, 0, 0);
  return d.getTime();
}
const fmtMD = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
// 예약일 이름: 내일 / 모레 / 12/3(목)
function dueDayName(t, now) {
  const d = new Date(t), n = new Date(now);
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 86400000);
  if (diff === 1) return '내일';
  if (diff === 2) return '모레';
  return `${d.getMonth() + 1}/${d.getDate()}(${'일월화수목금토'[d.getDay()]})`;
}

// [플로우에서 이미 완료됨] 확인용: 요청 이후 플로우 방에 올라온 통화완료 메시지 찾기
//  strong = 보호자·고양이 이름 + 완료 표현이 함께 있는 메시지 (또는 BS모니터가 올린 이 요청의 ✅)
//  weak   = 이름 없이 '통완' 등 완료 표현만 있는 메시지 (요청 후 12시간 안)
const DONE_RE = /통완|통화\s*완료|통화\s*했|통화\s*함|통화\s*드렸|통화\s*끝|연락\s*완료|연락\s*드렸|전화\s*완료|전화\s*드렸|안내\s*완료/;
export function findFlowCompletion(c, messages) {
  const names = [c.owner, c.pet].map((s) => String(s || '').trim()).filter((s) => s.length >= 2);
  const strong = [], weak = [];
  for (const m of messages || []) {
    const at = parseFlowTime(m.at), text = String(m.text || '');
    if (!at || at <= (c.at || 0)) continue;
    const mine = m.sender === 'BS모니터';
    if (mine && !/✅/.test(text)) continue;
    if (!mine && (/^\s*</.test(text) || parseCallMessage(m).length)) continue;  // 다른 요청·요청 정리 목록
    const hasName = names.some((n) => text.includes(n));
    if (mine) { if (hasName) strong.push({ ...m, atMs: at }); continue; }
    if (!DONE_RE.test(text)) continue;
    if (hasName) strong.push({ ...m, atMs: at });
    else if (at - (c.at || 0) < 12 * 3600 * 1000) weak.push({ ...m, atMs: at });
  }
  return { strong, weak };
}
const msgLine = (m) => `${fmtHM(m.atMs)} ${m.sender}: ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 40)}`;

export function setupCalls({ store, mount }) {
  if (!mount) return;
  let calls = {}, first = true, formId = null, syncError = '', showDone = false, showOpen = false, showSched = false;
  let formMode = 'done';   // 'done' = 통화 완료, 'missed' = 부재중
  let openShown = false, freshShownId = null;
  // 새 요청은 SHOW_NEW_MS(10분) 동안만 펼쳐 보이고(가장 최근 1건), 그 뒤엔 접힘 → [미완료 통화요청 n건 보기]
  const SHOW_NEW_MS = 10 * 60 * 1000;
  const seenAt = new Map();  // 이 화면에서 처음 본 시각 (화면을 켤 때 이미 있던 요청은 0 = 접힌 상태)
  // 예약 통화: 알림 시각이 되면 새 요청처럼 띵 + 10분 펼침 + 깜빡임. 다른 PC가 먼저 울렸어도 90초 안이면 이 PC도 울림,
  // 그 뒤에 켠(새로고침한) 화면은 다시 울리지 않음 (dueAlertedAt)
  const dueFired = new Set();
  const isScheduled = (c, now = store.now()) => callDue(c) > now;
  function checkDue() {
    const now = store.now();
    for (const [id, c] of Object.entries(calls)) {
      if (!c || c.status !== 'open' || dueFired.has(id)) continue;
      const due = callDue(c);
      if (!due || due > now) continue;
      dueFired.add(id);
      if (now - due > 2 * 3600 * 1000) continue;                 // 2시간 넘게 지난 예약은 조용히
      if (c.dueAlertedAt && now - c.dueAlertedAt > 90 * 1000) continue;  // 이미 울린 뒤 새로 켠 화면
      seenAt.set(id, Date.now());
      Sound.play('phone');  // 사나운 고양이
      toast(`📅 예약 통화 시간 — ${c.owner}(${c.pet})${c.doctor ? ' / ' + shortName(c.doctor) : ''}`);
      desktopNotify('📅 예약 통화 시간', `${c.owner}(${c.pet}) ${c.reason}${c.doctor ? ' / ' + shortName(c.doctor) : ''}`);
      if (!c.dueAlertedAt) store.updateCall(id, { dueAlertedAt: NOW }).catch(() => {});
      setTimeout(render, SHOW_NEW_MS + 200);
      render();
    }
  }
  setInterval(checkDue, 15000);
  // 새 요청 10분 펼침이 끝났는지 15초마다 확인해 접음 (setTimeout 하나만 믿으면 백그라운드·절전에서 밀려 안 접히던 문제, 12-02)
  setInterval(() => { if (freshShownId && Date.now() - (seenAt.get(freshShownId) || 0) >= SHOW_NEW_MS) render(); }, 15000);
  setTimeout(checkDue, 3000);
  const since = Date.parse(SETTINGS.flowSince || '') || 0;

  // ── 서버 호출 (로그인 토큰 첨부) ──
  async function api(path, opts = {}) {
    const token = store.auth ? await store.auth.idToken() : null;
    const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } });
    const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
    if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  // ── 플로우 → 여기 (한 PC만 flowPollSec 간격으로) ──
  // 잠깐 끊긴 것(와이파이·Firebase 재연결 'disconnect' 등)은 표시하지 않고 다시 시도.
  // 연속 3번(약 30초) 실패해야 오류 표시, 다른 PC가 확인을 맡고 있거나 한 번이라도 성공하면 오류 지움
  let failCount = 0;
  // 진료 시간(SETTINGS.flowBusyHours)에는 flowPollSec(30초), 그 밖에는 flowPollOffSec(5분) 간격 (12-18)
  const flowPollMs = () => {
    const [a, b] = (SETTINGS.flowBusyHours || ['08:30', '21:00']).map((t) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); });
    const d = new Date(), mins = d.getHours() * 60 + d.getMinutes();
    const busy = a <= b ? mins >= a && mins < b : mins >= a || mins < b;
    return (busy ? SETTINGS.flowPollSec || 30 : SETTINGS.flowPollOffSec || 300) * 1000;
  };
  const setErr = (msg) => { if (msg !== syncError) { syncError = msg; render(); } };
  const friendly = (m) => (/disconnect|network|failed to fetch|load failed|timeout|offline/i.test(m) ? '인터넷/서버 연결이 잠시 끊겼습니다 (자동 재시도 중)' : m);
  async function sync(force = false) {
    if (store.mode !== 'firebase') return;
    try {
      if (!force && !(await store.tryLease(FLOW_LEASE, flowPollMs() - 2000))) { failCount = 0; setErr(''); return; }
      if (first) return;   // 기존 요청 목록을 받기 전에는 같은 보호자 확인을 못 하므로 기다림
      const { messages } = await api('/api/flow-messages');
      for (const msg of messages) {
        for (const req of parseCallMessage(msg)) {
          if (req.at < since || calls[req.id]) continue;
          // 12-04: 같은 보호자·고양이의 미완료 요청이 이미 있으면 새 카드 대신 그 카드를 '재통화요청'으로 다시 살림
          const target = mergeTarget(req);
          if (target) {
            const made = await store.ensureCall(req.id, { gone: true, at: req.at, mergedInto: target.id, owner: req.owner, pet: req.pet });
            if (made) await store.updateCall(target.id, recallFields(target, req));
            continue;
          }
          await store.ensureCall(req.id, { ...req, status: 'open', createdAt: NOW });
        }
      }
      failCount = 0; setErr('');
    } catch (e) {
      failCount++;
      if (failCount >= 3) setErr(friendly(e.message || String(e)));
    }
  }
  if (store.mode === 'firebase') { sync(); setInterval(() => sync(), 10000); }

  // ── 같은 보호자 재요청 합치기 (12-04) ──
  const nameKey = (s) => String(s || '').replace(/\s+/g, '');
  function mergeTarget(req) {
    if (req.dueAt && req.dueAt > Date.now()) return null;   // 내일·지정일 예약 요청은 따로
    const key = nameKey(req.owner) + '|' + nameKey(req.pet);
    return Object.entries(calls).map(([id, c]) => ({ id, ...c }))
      .filter((c) => c.status === 'open' && !isScheduled(c) && c.at < req.at && nameKey(c.owner) + '|' + nameKey(c.pet) === key)
      .sort((a, b) => b.at - a.at)[0] || null;
  }
  function recallFields(c, req) {
    const f = { recallAt: NOW, [`recalls/${req.id}/at`]: req.at, [`recalls/${req.id}/by`]: req.sender || '', [`recalls/${req.id}/reason`]: req.reason || '' };
    const note = (req.note || '').trim();
    if (note && !String(c.note || '').includes(note)) f.note = c.note ? `${c.note}\n${note}` : note;
    if (!c.doctor && req.doctor) f.doctor = req.doctor;
    if (!c.phone && req.phone) f.phone = req.phone;
    return f;
  }

  // ── 데이터 수신 ──
  store.onCalls((data) => {
    const prev = calls;
    calls = data || {};
    for (const [id, c] of Object.entries(calls)) {
      const pr = (prev[id] && prev[id].recallAt) || 0;
      if (!first && prev[id] && c.status === 'open' && c.recallAt && c.recallAt - pr > 60000) {   // 재통화요청 (서버 시각 보정으로 두 번 오는 것 무시)
        seenAt.set(id, Date.now());
        Sound.play('phone');
        toast(`🔁 부재후 재통화요청 — ${c.owner}(${c.pet})${c.doctor ? ' / ' + shortName(c.doctor) : ''}`);
        desktopNotify('🔁 부재후 재통화요청', `${c.owner}(${c.pet}) ${c.reason || ''}${c.doctor ? ' / ' + shortName(c.doctor) : ''}`);
        setTimeout(render, SHOW_NEW_MS + 200);
        continue;
      }
      if (seenAt.has(id)) continue;
      const isNew = !first && !prev[id] && c.status === 'open' && !isScheduled(c);
      seenAt.set(id, isNew ? Date.now() : 0);
      if (isNew) {
        Sound.play('phone');  // 사나운 고양이
        toast(`📞 통화 요청 — ${c.owner}(${c.pet})${c.doctor ? ' / ' + shortName(c.doctor) : ''}`);
        desktopNotify('📞 통화 요청', `${c.owner}(${c.pet}) ${c.reason}${c.doctor ? ' / ' + shortName(c.doctor) : ''}`);
        setTimeout(render, SHOW_NEW_MS + 200);  // 10분 뒤 접기
      }
    }
    first = false;
    render();
  });

  // ── 처리자 목록 ──
  function staffList() {
    const names = new Set(SETTINGS.callStaff || []);
    for (const c of Object.values(calls)) {
      if (c.sender) names.add(c.sender);
      const d = String(c.doctor || '').replace(/\s*(대표)?(원장님|선생님|원장|쌤)\s*$/, '').trim();
      if (d && d.length <= 5 && !/통화|가능/.test(d)) names.add(d);
      if (c.doneBy) names.add(c.doneBy);
      for (const m of missList(c)) if (m.by) names.add(m.by);
    }
    return [...names];
  }

  // ── 화면 ──
  function card(c) {
    const tags = [
      c.inpatient ? '<span class="ct ct-in">입원</span>' : '',
      callDue(c) ? (isScheduled(c)
        ? `<span class="ct ct-tm">📅 ${dueDayName(callDue(c), store.now())} 예약 · 오전 ${CALL_DUE_HOUR}시 알림</span>`
        : `<span class="ct ct-tm">📅 예약 통화 · ${fmtMD(c.at)} 접수</span>`) : '',
      (() => { const ms = missList(c);
        const rs = Object.values(c.recalls || {}).filter((r) => r && r.at).sort((a, b) => a.at - b.at);
        const hist = esc([...ms.map((m) => ({ t: m.at, s: `📵 ${fmtHM(m.at)} 부재중 ${shortName(m.by)}${m.memo ? ' · ' + m.memo : ''}` })),
          ...rs.map((r) => ({ t: r.at, s: `🔁 ${fmtHM(r.at)} 플로우 재요청 ${shortName(r.by)}${r.reason ? ' · ' + r.reason : ''}` })),
          ...(c.recallAt && !rs.some((r) => Math.abs(r.at - c.recallAt) < 120000) ? [{ t: c.recallAt, s: `🔁 ${fmtHM(c.recallAt)} 재통화요청` }] : [])]
          .sort((a, b) => a.t - b.t).map((x) => x.s).join('\n'));
        if (!ms.length) return c.recallAt ? `<span class="ct ct-recall" title="${hist}">🔁 재요청 · ${fmtHM(c.recallAt)}</span>` : '';
        const l = ms[ms.length - 1];
        return isMissed(c)
          ? `<span class="ct ct-miss" title="${hist}">📵 부재중${ms.length > 1 ? ` ${ms.length}회` : ''} · ${fmtHM(l.at)} ${esc(vetLabel(shortName(l.by)))}</span>`
          : `<span class="ct ct-recall" title="${hist}">🔁 부재후 재통화요청${ms.length > 1 ? ` (부재 ${ms.length}회)` : ''} · ${fmtHM(c.recallAt)}</span>`; })(),
    ].join('');
    const form = formId === c.id ? formHtml(c) : '';
    return `<div class="call-card${formId === c.id ? ' editing' : ''}" data-id="${esc(c.id)}">
      <div class="cc-h"><span class="cc-nm">📞 ${esc(c.owner)}(${esc(c.pet)})</span>${tags}<span class="cc-sp"></span>${c.doctor ? `<span class="cc-doc">${esc(shortName(c.doctor))}</span>` : ''}</div>
      <div class="cc-r">${esc(c.reason)}${c.phone ? ` · <span class="cc-ph">${esc(c.phone)}</span>` : ''}</div>
      ${c.note ? `<div class="cc-note">* ${esc(c.note)}</div>` : ''}
      <div class="cc-m">요청 ${fmtHM(c.at)} · ${esc(c.sender || '')} · <span class="tick" data-k="ago" data-t="${c.at}"></span> 전</div>
      ${form || `<div class="cc-acts"><button class="btn ok" data-cact="open" data-id="${esc(c.id)}">✓ 통화 완료</button>${isMissed(c)
        ? `<button class="btn recall" data-cact="recall" data-id="${esc(c.id)}" title="부재를 확인했고 다시 전화해야 함 — 통화요청을 다시 시작합니다 (모든 모니터에 알림·깜빡임)">🔁 부재확인 후 재통화요청</button>`
        : `<button class="btn miss" data-cact="missOpen" data-id="${esc(c.id)}" title="콜백했지만 보호자가 받지 않음 — 플로우에 부재중을 남기고 요청은 그대로 둡니다">📵 부재중</button>`}<button class="btn" data-cact="flowdone" data-id="${esc(c.id)}" title="플로우 채팅방에서 이미 '통완'으로 처리한 건을 목록에서 정리합니다 (플로우에는 아무것도 올리지 않음)">플로우에서 이미 완료됨</button></div>`}
    </div>`;
  }
  function formHtml(c) {
    const last = lsGet(STAFF_KEY) || '';
    const list = staffList();
    const opts = ['<option value="">처리자 선택 (필수)</option>']
      .concat(list.map((n) => `<option ${n === last ? 'selected' : ''}>${esc(n)}</option>`))
      .concat(['<option value="__other">직접 입력…</option>']).join('');
    const miss = formMode === 'missed';
    return `<div class="cc-form${miss ? ' missed' : ''}">
      ${miss ? '<div class="cc-mode">📵 부재중 — 전화한 사람을 골라 주세요 (요청은 미완료로 남음)</div>' : ''}
      <div class="cc-row"><select class="inp cc-who">${opts.replace('처리자 선택 (필수)', miss ? '전화한 사람 선택 (필수)' : '처리자 선택 (필수)')}</select><input class="inp cc-who-other" placeholder="${miss ? '전화한 사람 이름' : '처리자 이름'}" style="display:none"></div>
      <div class="cc-row"><input class="inp cc-memo" placeholder="${miss ? '메모 (선택) — 예: 문자 남김, 30분 뒤 다시 전화' : '통화 메모 (선택) — 예: 동일 용량 확인 안내'}"></div>
      <div class="cc-row">${miss
        ? `<button class="btn miss" data-cact="sendMiss" data-id="${esc(c.id)}">플로우에 부재중 올리기</button>`
        : `<button class="btn ok" data-cact="send" data-id="${esc(c.id)}">플로우에 완료 올리기</button>`}<button class="btn" data-cact="cancel">취소</button></div>
    </div>`;
  }

  function render() {
    const all = Object.entries(calls).map(([id, c]) => ({ id, ...c }));
    const nowS = store.now();
    const allOpen = all.filter((c) => c.status === 'open');
    // 예약(알림 시각 전)은 깜빡임·담당자 건수·미완료 건수에서 빼고 따로 '예약 n건'
    const open = allOpen.filter((c) => !isScheduled(c, nowS)).sort((a, b) => (a.at - b.at));
    const sched = allOpen.filter((c) => isScheduled(c, nowS)).sort((a, b) => callDue(a) - callDue(b) || a.at - b.at);
    const today = new Date().toDateString();
    const done = all.filter((c) => c.status !== 'open' && c.doneAt && new Date(c.doneAt).toDateString() === today).sort((a, b) => b.doneAt - a.doneAt);
    if (!open.length && !sched.length && !done.length && !syncError) { mount.innerHTML = ''; return; }
    // 입력 중인 내용 보존
    const keep = formId && mount.querySelector('.cc-form') ? {
      who: mount.querySelector('.cc-who')?.value, other: mount.querySelector('.cc-who-other')?.value, memo: mount.querySelector('.cc-memo')?.value,
    } : null;
    // 펼쳐 보일 요청: [보기]를 누른 상태면 전부, 아니면 30초 안에 들어온 가장 최근 1건 (+ 완료 입력 중인 건)
    const nowL = Date.now();
    // 12-04: 부재중 처리한 요청은 펼침·깜빡임에서 뺌 (미완료로는 남고 기록·건수는 그대로)
    const fresh = open.filter((c) => !isMissed(c) && nowL - (seenAt.get(c.id) || 0) < SHOW_NEW_MS).sort((a, b) => (seenAt.get(b.id) - seenAt.get(a.id)) || (b.at - a.at))[0];
    if (!open.length) showOpen = false;
    if (!sched.length) showSched = false;
    // 미완료(오늘 할 통화)와 예약(내일·지정일)은 따로 펼침
    const shown = [...(showOpen ? open : open.filter((c) => c === fresh || c.id === formId)), ...(showSched ? sched : sched.filter((c) => c.id === formId))];
    // 12-02: 펼쳐진 미완료가 하나라도 있으면 버튼은 '숨기기' (새 요청 10분 펼침 중에도 바로 접을 수 있게)
    openShown = shown.some((c) => open.includes(c));
    freshShownId = !showOpen && fresh ? fresh.id : null;
    // 예약 칩: '📅 예약 통화 · 내일 1건 · 12/3(목) 2건'
    const schedDays = [];
    for (const c of sched) { const k = dueDayName(callDue(c), nowS); const g = schedDays.find((x) => x.k === k); if (g) g.n++; else schedDays.push({ k, n: 1 }); }
    // 미완료 요청을 담당자별로 세어 진료 카드의 수의사 배지와 같은 모양으로 (예: Joon 1건 · Jo 2건)
    const byDoc = new Map();
    for (const c of open) { if (isMissed(c)) continue;   // 12-04: 부재중은 담당자별 건수에서 뺌
      const k = c.doctor ? vetLabel(shortName(c.doctor)) : '담당 미지정'; byDoc.set(k, (byDoc.get(k) || 0) + 1); }
    const docOrder = (SETTINGS.vets || []).map((n) => vetLabel(n));
    const byDocHtml = [...byDoc.entries()]
      .sort((a, b) => ((docOrder.indexOf(a[0]) + 1 || 99) - (docOrder.indexOf(b[0]) + 1 || 99)) || a[0].localeCompare(b[0], 'ko'))
      .map(([k, n]) => `<span class="vet">${esc(k)} ${n}건</span>`).join('');
    const blink = open.some((c) => !isMissed(c));
    // 12-04: 부재중은 따로 셈 → '미완료 통화요청 2건 · 부재중 1건' / 부재중만 있으면 '부재중 1건'
    const nMiss = open.filter((c) => isMissed(c)).length, nNew = open.length - nMiss;
    const openLabel = [nNew ? `미완료 통화요청 ${nNew}건` : '', nMiss ? `📵 부재중 ${nMiss}건` : ''].filter(Boolean).join(' · ');
    mount.innerHTML = `<div class="calls${blink ? ' pending' : ''}">
      <div class="calls-h"><b>📞 플로우 통화 요청</b>
        ${byDocHtml ? `<span class="calls-by">${byDocHtml}</span>` : ''}
        ${syncError ? `<span class="calls-err" title="${esc(syncError)}">⚠ 플로우 연결 오류: ${esc(syncError)}</span>` : ''}
        <span class="cc-sp"></span>
        ${open.length ? `<button class="btn calls-tg calls-open-tg${nMiss && !nNew ? ' miss' : ''}" data-cact="toggleOpen">${openLabel} ${openShown ? '숨기기' : '보기'}</button>` : ''}
        ${sched.length ? `<button class="calls-sched${showSched ? ' on' : ''}" data-cact="toggleSched" title="그날 오전 ${CALL_DUE_HOUR}시에 알림이 울리고 미완료 통화요청으로 바뀝니다 (누르면 ${showSched ? '숨기기' : '보기'})">📅 예약 통화 · ${schedDays.map((g) => `${esc(g.k)} ${g.n}건`).join(' · ')}</button>` : ''}
        ${done.length ? `<button class="btn calls-tg" data-cact="toggleDone">오늘 완료 ${done.length}건 ${showDone ? '숨기기' : '보기'}</button>` : ''}</div>
      ${shown.length ? `<div class="calls-list">${shown.map(card).join('')}</div>` : open.length ? '' : `<div class="calls-empty">${sched.length ? '오늘 남은 통화 요청이 없습니다' : '남은 통화 요청이 없습니다'}</div>`}
      ${showDone && done.length ? `<div class="calls-done">${done.map((c) => `<div class="cd-row">✓ ${fmtHM(c.doneAt)} ${esc(c.owner)}(${esc(c.pet)})${c.doctor ? ' · To ' + esc(shortName(c.doctor)) : ''} / ${c.status === 'flowdone' ? '플로우에서 완료' : '처리 ' + esc(shortName(c.doneBy || ''))}${c.doneMemo ? ' · ' + esc(c.doneMemo) : ''}</div>`).join('')}</div>` : ''}
    </div>`;
    if (keep) {
      const w = mount.querySelector('.cc-who'), o = mount.querySelector('.cc-who-other'), m = mount.querySelector('.cc-memo');
      if (w && keep.who != null) w.value = keep.who;
      if (o) { o.value = keep.other || ''; o.style.display = w && w.value === '__other' ? '' : 'none'; }
      if (m) m.value = keep.memo || '';
    }
    const now = store.now();
    mount.querySelectorAll('.tick[data-k="ago"]').forEach((el) => { el.textContent = fmtElapsed(now - Number(el.dataset.t)); });
  }
  setInterval(() => {
    const now = store.now();
    mount.querySelectorAll('.tick[data-k="ago"]').forEach((el) => { el.textContent = fmtElapsed(now - Number(el.dataset.t)); });
  }, 30000);

  // ── 동작 ──
  mount.addEventListener('change', (e) => {
    if (e.target.classList.contains('cc-who')) {
      const o = mount.querySelector('.cc-who-other');
      if (o) { o.style.display = e.target.value === '__other' ? '' : 'none'; if (e.target.value === '__other') o.focus(); }
    }
  });
  mount.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.target.classList.contains('cc-memo')) {
      e.preventDefault(); mount.querySelector('[data-cact="send"], [data-cact="sendMiss"]')?.click();
    }
  });
  mount.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-cact]'); if (!b) return;
    const act = b.dataset.cact, id = b.dataset.id, c = id && calls[id];
    if (act === 'toggleDone') { showDone = !showDone; render(); return; }
    if (act === 'toggleOpen') {
      if (openShown) {             // 접기: 새 요청 10분 펼침도 함께 끝냄 (12-02, 예전엔 10분 동안 다시 펼쳐짐)
        showOpen = false;
        for (const k of Object.keys(calls)) if (k !== formId && seenAt.get(k)) seenAt.set(k, 0);
      } else showOpen = true;
      render(); return;
    }
    if (act === 'toggleSched') { showSched = !showSched; render(); return; }
    if (act === 'cancel') { formId = null; formMode = 'done'; render(); return; }
    if (act === 'open') { formId = id; formMode = 'done'; render(); mount.querySelector('.cc-who')?.focus(); return; }
    if (act === 'recall') {   // 부재확인 후 재통화요청 → 다시 통화요청 시작 (깜빡임·담당자 배지·10분 펼침·알림)
      b.disabled = true;
      seenAt.set(id, Date.now()); showOpen = false;   // 이 PC에서도 바로 10분 펼침
      await store.updateCall(id, { recallAt: NOW });
      render();
      return;
    }
    if (act === 'missOpen') { formId = id; formMode = 'missed'; render(); mount.querySelector('.cc-who')?.focus(); return; }
    if (act === 'sendMiss') {
      const sel = mount.querySelector('.cc-who').value;
      const who = (sel === '__other' ? mount.querySelector('.cc-who-other').value : sel).trim();
      const memo = mount.querySelector('.cc-memo').value.trim();
      if (!who) { toast('전화한 사람을 선택해 주세요'); mount.querySelector('.cc-who').focus(); return; }
      lsSet(STAFF_KEY, who);
      const text = missText(c, who, memo);
      b.disabled = true; b.textContent = '올리는 중…';
      try {
        if (store.mode === 'firebase') await api('/api/flow-complete', { method: 'POST', body: JSON.stringify({ text }) });
        const k = 'm' + Date.now();
        await store.updateCall(id, { [`misses/${k}/at`]: NOW, [`misses/${k}/by`]: who, [`misses/${k}/memo`]: memo });
        formId = null; formMode = 'done'; showOpen = false; seenAt.set(id, 0); render();   // 부재중 → 창 접기
        toast(store.mode === 'firebase' ? '플로우에 부재중을 올렸습니다 (요청은 미완료로 남아 있음)' : '데모: 부재중 기록 (플로우에는 올리지 않음)');
      } catch (err) {
        b.disabled = false; b.textContent = '플로우에 부재중 올리기';
        toast('플로우에 올리지 못했습니다: ' + (err.message || err), { ms: 8000 });
      }
      return;
    }
    if (!c) return;
    if (act === 'flowdone') {
      // 플로우 방에서 이 요청의 통화완료 메시지를 먼저 찾아봄 → 있으면 목록만 정리, 없으면 완료를 올릴지 물어봄
      const markDone = async (found) => {
        await store.updateCall(id, { status: 'flowdone', doneAt: NOW, ...(found ? { flowMsg: msgLine(found) } : {}) });
        toast(`${c.owner}(${c.pet}) 목록에서 정리됨${found ? ' — 플로우: ' + msgLine(found) : ''}`, { ms: 7000, action: { label: '되돌리기', run: () => store.updateCall(id, { status: 'open', doneAt: null, flowMsg: null }) } });
      };
      const label = b.textContent; b.disabled = true; b.textContent = '플로우 확인 중…';
      let res = null, err = '';
      try { if (store.mode === 'firebase') res = findFlowCompletion(c, (await api('/api/flow-messages')).messages); else res = { strong: [], weak: [] }; }
      catch (e) { err = e.message || String(e); }
      b.disabled = false; b.textContent = label;
      if (err) {
        if (await confirmDialog({ title: '플로우를 확인하지 못했습니다', message: `${err}\n\n확인 없이 목록만 정리할까요? (플로우에는 아무것도 올리지 않습니다)`, ok: '목록만 정리', cancel: '취소' })) await markDone(null);
        return;
      }
      if (res.strong.length) { await markDone(res.strong[res.strong.length - 1]); return; }
      if (res.weak.length) {
        const ok = await confirmDialog({
          title: '이름 없는 통화완료 메시지가 있습니다',
          message: `${res.weak.slice(-3).map(msgLine).join('\n')}\n\n이 메시지가 ${c.owner}(${c.pet}) 요청의 완료가 맞나요?`,
          ok: '맞아요 · 목록만 정리', cancel: '아니요',
        });
        if (ok) { await markDone(res.weak[res.weak.length - 1]); return; }
      }
      const post = await confirmDialog({
        title: '관련된 통화완료 메시지가 없습니다',
        message: `플로우 통화요청방에서 ${c.owner}(${c.pet}) 통화완료 메시지를 찾지 못했습니다.\n플로우에 통화완료를 올릴까요?`,
        ok: '올리기 (처리자 선택)', cancel: '취소',
      });
      if (post) { formId = id; formMode = 'done'; render(); setTimeout(() => mount.querySelector('.cc-who')?.focus(), 50); }
      return;
    }
    if (act === 'send') {
      const sel = mount.querySelector('.cc-who').value;
      const who = (sel === '__other' ? mount.querySelector('.cc-who-other').value : sel).trim();
      const memo = mount.querySelector('.cc-memo').value.trim();
      if (!who) { toast('처리자를 선택해 주세요'); mount.querySelector('.cc-who').focus(); return; }
      lsSet(STAFF_KEY, who);
      const text = completionText(c, who, memo);
      b.disabled = true; b.textContent = '올리는 중…';
      try {
        if (store.mode === 'firebase') await api('/api/flow-complete', { method: 'POST', body: JSON.stringify({ text }) });
        await store.updateCall(id, { status: 'done', doneAt: NOW, doneBy: who, doneMemo: memo });
        formId = null;
        toast(store.mode === 'firebase' ? '플로우 통화요청방에 완료를 올렸습니다' : '데모: 완료 처리 (플로우에는 올리지 않음)');
      } catch (err) {
        b.disabled = false; b.textContent = '플로우에 완료 올리기';
        toast('플로우에 올리지 못했습니다: ' + (err.message || err), { ms: 8000 });
      }
    }
  });

  render();
  return { sync: () => sync(true) };
}
