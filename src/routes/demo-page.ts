// Static assets for the public demo (/demo/). Kept as strings so the Worker serves them
// without touching ./public (the admin Console build output). DOM updates use textContent only.

export const DEMO_PAGE_HTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>uOTP 2단계 인증 체험</title>
<style>
  :root { color-scheme: light dark; --fg:#1d1d1f; --muted:#6e6e73; --bg:#f5f5f7; --card:#fff; --line:#d2d2d7; --accent:#0a66d8; --ok:#1a7f37; --err:#c62828; }
  @media (prefers-color-scheme: dark) { :root { --fg:#f5f5f7; --muted:#a1a1a6; --bg:#111; --card:#1c1c1e; --line:#3a3a3c; --accent:#4c9bff; --ok:#3fb950; --err:#ff6b6b; } }
  * { box-sizing: border-box; }
  body { margin:0; font:16px/1.55 -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; background:var(--bg); color:var(--fg); }
  main { max-width: 560px; margin: 0 auto; padding: 32px 16px 64px; }
  h1 { font-size: 1.5rem; margin: 0 0 4px; }
  h2 { font-size: 1.1rem; margin: 0 0 12px; }
  p { margin: 0 0 12px; }
  .muted { color: var(--muted); font-size: .9rem; }
  section { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 20px; margin-top: 16px; }
  [hidden] { display: none !important; }
  label { display:block; font-weight:600; margin-bottom:6px; }
  input { width:100%; font-size:1.25rem; padding:10px 12px; border:1px solid var(--line); border-radius:8px; background:transparent; color:inherit; letter-spacing:.15em; }
  input.text { letter-spacing: normal; font-size: 1rem; }
  button { font: inherit; font-weight:600; padding:10px 16px; border-radius:8px; border:1px solid var(--accent); background:var(--accent); color:#fff; cursor:pointer; margin-top:10px; }
  button.secondary { background:transparent; color:var(--accent); }
  button:disabled { opacity:.5; cursor:default; }
  .row { display:flex; gap:8px; flex-wrap:wrap; }
  .qr { display:block; margin: 8px auto; width: 220px; height: 220px; image-rendering: pixelated; background:#fff; border-radius:8px; }
  code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
  .codes { padding-left: 28px; margin: 8px 0; }
  .codes li { white-space: nowrap; }
  .msg { position: sticky; bottom: 16px; box-shadow: 0 4px 16px rgba(0,0,0,.15); margin-top:12px; padding:10px 12px; border-radius:8px; font-weight:600; }
  .msg.ok { background: color-mix(in srgb, var(--ok) 15%, var(--card)); color: var(--ok); }
  .msg.err { background: color-mix(in srgb, var(--err) 15%, var(--card)); color: var(--err); }
  .badge { display:inline-block; padding:2px 10px; border-radius:999px; border:1px solid var(--line); font-size:.85rem; font-weight:600; }
  ol.steps { padding-left: 20px; margin: 0; }
  details { margin-top: 8px; }
</style>
</head>
<body>
<main>
  <h1>2단계 인증(OTP) 체험</h1>
  <p class="muted">Google Authenticator, Microsoft Authenticator 등 인증 앱으로 등록부터 로그인까지 직접 해볼 수 있습니다. 테스트 환경이며 실제 계정과 연결되지 않습니다.</p>

  <section>
    <div class="row" style="justify-content:space-between;align-items:center">
      <span>현재 상태: <span id="status" class="badge">확인 중…</span></span>
      <button id="restart" class="secondary" type="button" style="margin-top:0">처음부터 다시</button>
    </div>
    <p id="lockInfo" class="muted" hidden style="margin-top:8px"></p>
  </section>

  <section id="enroll" hidden>
    <h2>1. 인증 앱 등록</h2>
    <ol class="steps">
      <li>휴대폰에 인증 앱을 설치합니다.</li>
      <li>아래 버튼을 눌러 QR 코드를 받습니다.</li>
      <li>앱에서 QR을 스캔하고, 표시된 6자리 숫자를 입력합니다.</li>
    </ol>
    <button id="setup" type="button">QR 코드 받기</button>
    <div id="qrBox" hidden>
      <img id="qr" class="qr" alt="인증 앱으로 스캔할 QR 코드">
      <p class="muted">휴대폰에서 보고 있다면 <a id="otpLink" href="#">인증 앱으로 열기</a></p>
      <details><summary class="muted">QR을 스캔할 수 없나요? (직접 입력용 키)</summary><p class="mono" id="secret"></p></details>
      <p class="muted" id="expires"></p>
      <label for="activateCode">앱에 표시된 6자리</label>
      <input id="activateCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}">
      <button id="activate" type="button">등록 완료</button>
    </div>
  </section>

  <section id="recoveryShow" hidden>
    <h2>복구 코드</h2>
    <p>휴대폰을 잃어버렸을 때 쓰는 일회용 코드입니다. 이 화면을 벗어나면 다시 볼 수 없습니다. 아래 "복구 코드로 로그인"을 체험할 때 하나를 사용해 보세요.</p>
    <ol id="codes" class="codes mono"></ol>
  </section>

  <section id="login" hidden>
    <h2>2. 로그인 체험</h2>
    <p class="muted">실제 서비스에서 비밀번호 다음에 나오는 단계입니다. 같은 숫자를 두 번 넣거나 틀린 숫자를 5번 넣으면 어떻게 되는지도 확인해 보세요.</p>
    <label for="verifyCode">인증 앱의 6자리</label>
    <input id="verifyCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}">
    <button id="verify" type="button">로그인</button>

    <details>
      <summary>복구 코드로 로그인</summary>
      <label for="recoveryCode" style="margin-top:8px">복구 코드</label>
      <input id="recoveryCode" class="text mono" autocomplete="off" placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXXX">
      <button id="recover" type="button" class="secondary">복구 코드로 로그인</button>
    </details>

    <details>
      <summary>2단계 인증 해제</summary>
      <p class="muted" style="margin-top:8px">해제하려면 현재 코드가 필요합니다.</p>
      <label for="disableCode">인증 앱의 6자리</label>
      <input id="disableCode" inputmode="numeric" maxlength="6" pattern="[0-9]{6}">
      <button id="disable" type="button" class="secondary">해제</button>
    </details>
  </section>

  <div id="msg" class="msg" role="status" aria-live="polite" hidden></div>
</main>
<script src="/demo/app.js"></script>
</body>
</html>
`;

export const DEMO_PAGE_JS = `'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const MESSAGES = {
    INVALID_OTP: '코드가 맞지 않습니다. 이미 사용한 코드도 다시 쓸 수 없습니다. 앱의 다음 숫자를 기다려 다시 시도하세요.',
    INVALID_RECOVERY_CODE: '복구 코드가 맞지 않거나 이미 사용한 코드입니다.',
    ACCOUNT_LOCKED: '여러 번 실패해 잠겼습니다.',
    ENROLLMENT_EXPIRED: '등록 시간(10분)이 지났습니다. QR 코드를 다시 받으세요.',
    ENROLLMENT_NOT_FOUND: '등록 정보가 없습니다. QR 코드를 다시 받으세요.',
    CREDENTIAL_NOT_FOUND: '등록된 인증 앱이 없습니다. 먼저 등록하세요.',
    ALREADY_ACTIVE: '이미 등록되어 있습니다.',
    STATE_CONFLICT: '다른 요청과 겹쳤습니다. 다시 시도하세요.',
    RATE_LIMITED: '요청이 너무 많습니다. 1분 뒤 다시 시도하세요.',
    INVALID_REQUEST: '입력 형식을 확인하세요. (OTP는 숫자 6자리)',
    SERVICE_UNAVAILABLE: '서비스가 일시적으로 응답하지 않습니다.',
  };
  let enrollmentId = null;
  let lockTimer = null;
  let msgTimer = null;

  function show(text, ok) {
    const el = $('msg');
    el.textContent = text;
    el.className = 'msg ' + (ok ? 'ok' : 'err');
    el.hidden = false;
    // The banner is sticky over the form, so it clears itself rather than covering inputs.
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { el.hidden = true; }, 8000);
  }

  async function call(path, body) {
    let res;
    try {
      res = await fetch('/demo/api/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body || {}),
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      throw { code: 'NETWORK', message: '서버에 연결할 수 없습니다.' };
    }
    let json = null;
    try { json = await res.json(); } catch { /* non-JSON (e.g. WAF block) */ }
    if (json && json.success) return json.data;
    const code = json && json.error ? json.error.code : 'HTTP_' + res.status;
    let message = MESSAGES[code] || ('요청이 실패했습니다 (' + code + ')');
    const retry = Number(res.headers.get('Retry-After'));
    if (code === 'ACCOUNT_LOCKED' && retry > 0) message += ' ' + retry + '초 뒤 다시 시도하세요.';
    throw { code, message };
  }

  async function run(button, fn) {
    button.disabled = true;
    try { await fn(); } catch (e) { show(e.message || '알 수 없는 오류', false); await refresh(); }
    finally { button.disabled = false; }
  }

  function render(s) {
    const labels = { NOT_ENROLLED: '미등록', PENDING: '등록 진행 중', ACTIVE: '사용 중' };
    $('status').textContent = (labels[s.status] || s.status) + (s.locked ? ' · 잠김' : '');
    $('enroll').hidden = s.status === 'ACTIVE';
    $('login').hidden = s.status !== 'ACTIVE';
    if (s.status !== 'PENDING' && s.status !== 'ACTIVE') $('qrBox').hidden = true;
    clearInterval(lockTimer);
    const info = $('lockInfo');
    if (s.locked && s.locked_until) {
      const tick = () => {
        const left = s.locked_until - Math.floor(Date.now() / 1000);
        if (left <= 0) { clearInterval(lockTimer); info.hidden = true; refresh(); return; }
        info.textContent = '잠금 해제까지 ' + left + '초';
        info.hidden = false;
      };
      tick();
      lockTimer = setInterval(tick, 1000);
    } else {
      info.hidden = true;
    }
  }

  async function refresh() {
    try { render(await call('status')); } catch (e) { $('status').textContent = '확인 실패'; }
  }

  function readCode(id) {
    const value = $(id).value.replace(/\\s/g, '');
    $(id).value = '';
    return value;
  }

  $('setup').addEventListener('click', (ev) => run(ev.currentTarget, async () => {
    const d = await call('setup');
    enrollmentId = d.enrollment_id;
    $('qr').src = d.qr_data_url;
    $('otpLink').href = d.otpauth_uri;
    $('secret').textContent = d.secret.replace(/(.{4})/g, '$1 ').trim();
    $('expires').textContent = new Date(d.expires_at * 1000).toLocaleTimeString() + '까지 등록을 완료하세요.';
    $('qrBox').hidden = false;
    $('msg').hidden = true;
    $('activateCode').focus();
    await refresh();
  }));

  $('activate').addEventListener('click', (ev) => run(ev.currentTarget, async () => {
    if (!enrollmentId) throw { message: '먼저 QR 코드를 받으세요.' };
    const d = await call('activate', { enrollment_id: enrollmentId, code: readCode('activateCode') });
    enrollmentId = null;
    const list = $('codes');
    list.replaceChildren(...d.recovery_codes.map((c) => { const li = document.createElement('li'); li.textContent = c; return li; }));
    $('recoveryShow').hidden = false;
    show('등록되었습니다. 이제 로그인을 체험해 보세요.', true);
    await refresh();
  }));

  $('verify').addEventListener('click', (ev) => run(ev.currentTarget, async () => {
    await call('verify', { code: readCode('verifyCode') });
    show('로그인 성공! 같은 숫자를 한 번 더 넣어 보세요. 재사용은 거부됩니다.', true);
    await refresh();
  }));

  $('recover').addEventListener('click', (ev) => run(ev.currentTarget, async () => {
    const d = await call('recovery', { recovery_code: $('recoveryCode').value });
    $('recoveryCode').value = '';
    show('복구 코드로 로그인했습니다. 남은 복구 코드: ' + d.remaining_codes + '개', true);
    await refresh();
  }));

  $('disable').addEventListener('click', (ev) => run(ev.currentTarget, async () => {
    await call('disable', { code: readCode('disableCode') });
    $('recoveryShow').hidden = true;
    show('2단계 인증을 해제했습니다. 인증 앱의 항목은 지워도 됩니다.', true);
    await refresh();
  }));

  $('restart').addEventListener('click', (ev) => run(ev.currentTarget, async () => {
    await call('restart');
    enrollmentId = null;
    $('qrBox').hidden = true;
    $('recoveryShow').hidden = true;
    show('새 체험 사용자로 시작합니다. 인증 앱의 이전 항목은 지워도 됩니다.', true);
    await refresh();
  }));

  for (const id of ['activateCode', 'verifyCode', 'disableCode']) {
    $(id).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') ({ activateCode: $('activate'), verifyCode: $('verify'), disableCode: $('disable') })[id].click();
    });
  }

  refresh();
})();
`;
