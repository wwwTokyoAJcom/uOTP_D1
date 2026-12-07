// Static assets for the public demo (/demo/). Kept as strings so the Worker serves them
// without touching ./public (the admin Console build output). DOM updates use textContent only.
// CSP allows no external origins, so the page uses system fonts and inline SVG only.

export const DEMO_PAGE_HTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#f6f7fb" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0b0d14" media="(prefers-color-scheme: dark)">
<title>uOTP · 2단계 인증 체험</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f7fb; --bg-glow: rgba(99, 102, 241, .14);
    --surface: #ffffff; --surface-2: #f3f4f8; --line: #e4e6ee;
    --fg: #0f1222; --fg-2: #4a4f66; --fg-3: #8a8fa5;
    --accent: #4f46e5; --accent-2: #7c3aed; --accent-soft: #eef0ff; --on-accent: #ffffff;
    --ok: #0f9d58; --ok-soft: #e7f7ee; --warn: #b45309; --warn-soft: #fff6e5; --err: #dc2626; --err-soft: #fdecec;
    --radius: 18px; --shadow: 0 1px 2px rgba(15, 18, 34, .04), 0 8px 24px rgba(15, 18, 34, .06);
    --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b0d14; --bg-glow: rgba(124, 58, 237, .20);
      --surface: #141724; --surface-2: #1b1f2f; --line: #262b3d;
      --fg: #eef0f8; --fg-2: #b4b8cc; --fg-3: #7d8299;
      --accent: #818cf8; --accent-2: #a78bfa; --accent-soft: #1e2140; --on-accent: #0b0d14;
      --ok: #34d399; --ok-soft: #0f2a22; --warn: #fbbf24; --warn-soft: #2b2312; --err: #f87171; --err-soft: #2e1618;
      --shadow: 0 1px 2px rgba(0, 0, 0, .3), 0 12px 32px rgba(0, 0, 0, .35);
    }
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0; min-height: 100vh; color: var(--fg);
    font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Pretendard", "Noto Sans KR", "Segoe UI", sans-serif;
    background: radial-gradient(1200px 520px at 50% -180px, var(--bg-glow), transparent 70%), var(--bg);
    -webkit-font-smoothing: antialiased;
  }
  main { max-width: 680px; margin: 0 auto; padding: 28px 18px 96px; }
  h1, h2, h3, p { margin: 0; }
  a { color: var(--accent); }
  button { font: inherit; }

  /* header */
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: -.01em; }
  .brand svg { width: 30px; height: 30px; }
  .tag { margin-left: auto; font-size: 11px; font-weight: 700; letter-spacing: .08em; color: var(--warn); background: var(--warn-soft); padding: 4px 10px; border-radius: 999px; }
  .hero { padding: 36px 0 22px; }
  .hero h1 { font-size: clamp(26px, 5vw, 34px); line-height: 1.25; letter-spacing: -.025em; font-weight: 800; }
  .hero h1 em { font-style: normal; background: linear-gradient(90deg, var(--accent), var(--accent-2)); -webkit-background-clip: text; background-clip: text; color: transparent; }
  .hero p { margin-top: 10px; color: var(--fg-2); max-width: 52ch; }

  /* stepper */
  .stepper { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; list-style: none; padding: 0; margin: 0 0 16px; counter-reset: s; }
  .stepper li { counter-increment: s; display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--fg-3); padding: 10px 12px; border-radius: 12px; background: var(--surface); border: 1px solid var(--line); transition: all .2s; }
  .stepper li::before { content: counter(s); display: grid; place-items: center; flex: none; width: 22px; height: 22px; border-radius: 50%; font-size: 12px; background: var(--surface-2); color: var(--fg-3); }
  .stepper li.current { color: var(--fg); border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
  .stepper li.current::before { background: var(--accent); color: var(--on-accent); }
  .stepper li.done { color: var(--fg-2); }
  .stepper li.done::before { content: "✓"; background: var(--ok-soft); color: var(--ok); }

  /* cards */
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow); padding: 22px; margin-top: 14px; }
  .card-head { display: flex; gap: 14px; align-items: flex-start; margin-bottom: 18px; }
  .card-head .icon { flex: none; width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; background: var(--accent-soft); color: var(--accent); }
  .card-head .icon svg { width: 22px; height: 22px; }
  .card-head h2 { font-size: 18px; letter-spacing: -.01em; }
  .card-head p { color: var(--fg-2); font-size: 14px; margin-top: 2px; }

  /* status bar */
  .statusbar { display: flex; align-items: center; gap: 12px; padding: 14px 16px; }
  .statusbar .label { font-size: 12px; color: var(--fg-3); }
  .statusbar .value { font-weight: 700; }
  .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--fg-3); flex: none; box-shadow: 0 0 0 4px var(--surface-2); }
  .dot.pending { background: var(--warn); box-shadow: 0 0 0 4px var(--warn-soft); }
  .dot.active { background: var(--ok); box-shadow: 0 0 0 4px var(--ok-soft); }
  .dot.locked { background: var(--err); box-shadow: 0 0 0 4px var(--err-soft); }
  .lock { margin-top: 12px; padding: 12px 14px; border-radius: 12px; background: var(--err-soft); color: var(--err); font-size: 14px; font-weight: 600; }
  .lock .track { margin-top: 8px; }

  /* buttons */
  .btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; border: 0; border-radius: 12px; padding: 12px 18px; font-weight: 700; cursor: pointer; text-decoration: none; transition: transform .06s, filter .15s, background .15s; }
  .btn:active { transform: translateY(1px); }
  .btn:disabled { opacity: .55; cursor: default; }
  .btn:focus-visible, .tab:focus-visible, .otp input:focus-visible, .linkbtn:focus-visible { outline: 3px solid var(--accent-soft); outline-offset: 2px; }
  .btn-primary { color: #fff; background: linear-gradient(135deg, var(--accent), var(--accent-2)); box-shadow: 0 6px 16px rgba(79, 70, 229, .28); }
  .btn-primary:hover:not(:disabled) { filter: brightness(1.06); }
  .btn-ghost { background: var(--surface-2); color: var(--fg); }
  .btn-ghost:hover:not(:disabled) { background: var(--line); }
  .btn-sm { padding: 8px 12px; font-size: 13px; border-radius: 10px; }
  .btn-block { width: 100%; }
  .linkbtn { background: none; border: 0; padding: 0; color: var(--accent); font-weight: 600; cursor: pointer; }
  .ml-auto { margin-left: auto; }

  /* enroll */
  .apps { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 18px; }
  .chip { font-size: 12px; font-weight: 600; color: var(--fg-2); background: var(--surface-2); padding: 5px 10px; border-radius: 999px; }
  .enroll-grid { display: grid; gap: 20px; }
  @media (min-width: 600px) { .enroll-grid { grid-template-columns: 220px 1fr; align-items: start; } }
  .qr-frame { margin: 0; padding: 14px; background: #fff; border-radius: 16px; border: 1px solid var(--line); justify-self: center; }
  .qr-frame img { display: block; width: 190px; height: 190px; image-rendering: pixelated; }
  .steps { margin: 0 0 14px; padding: 0; list-style: none; display: grid; gap: 8px; }
  .steps li { display: flex; gap: 10px; font-size: 14px; color: var(--fg-2); }
  .steps b { flex: none; width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; background: var(--accent-soft); color: var(--accent); margin-top: 2px; }
  .secret { margin: 10px 0 0; font-size: 13px; }
  .secret summary { cursor: pointer; color: var(--fg-2); }
  .secret-box { display: flex; align-items: center; gap: 8px; margin-top: 8px; padding: 10px 12px; border-radius: 10px; background: var(--surface-2); font-family: var(--mono); font-size: 13px; word-break: break-all; }
  .timer { font-size: 13px; color: var(--fg-3); margin-top: 12px; }
  .timer.expired { color: var(--err); font-weight: 600; }
  .field-label { display: block; font-size: 13px; font-weight: 700; color: var(--fg-2); margin: 16px 0 8px; }

  /* OTP boxes */
  .otp { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; max-width: 360px; }
  .otp input { width: 100%; aspect-ratio: 1 / 1.15; text-align: center; font: 700 24px/1 var(--mono); color: var(--fg); background: var(--surface-2); border: 1.5px solid var(--line); border-radius: 12px; caret-color: var(--accent); transition: border-color .15s, background .15s; }
  .otp input:focus { outline: none; border-color: var(--accent); background: var(--surface); }
  .otp input:nth-child(3) { margin-right: 6px; }
  .otp.error input { border-color: var(--err); animation: shake .3s; }
  @keyframes shake { 25% { transform: translateX(-4px); } 75% { transform: translateX(4px); } }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 14px; }

  /* recovery */
  .callout { display: flex; gap: 10px; padding: 12px 14px; border-radius: 12px; background: var(--warn-soft); color: var(--warn); font-size: 14px; font-weight: 600; margin-bottom: 14px; }
  .codes { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; grid-template-columns: 1fr; counter-reset: c; }
  @media (min-width: 640px) { .codes { grid-template-columns: 1fr 1fr; } }
  .codes li { counter-increment: c; display: flex; gap: 10px; align-items: center; padding: 9px 10px; border-radius: 10px; background: var(--surface-2); font: 500 12.5px/1.3 var(--mono); letter-spacing: -.01em; white-space: nowrap; overflow-x: auto; scrollbar-width: none; }
  .codes li::-webkit-scrollbar { display: none; }
  .codes li::before { content: counter(c, decimal-leading-zero); color: var(--fg-3); font-size: 11px; }

  /* login tabs */
  .tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; padding: 4px; border-radius: 12px; background: var(--surface-2); margin-bottom: 18px; }
  .tab { border: 0; background: transparent; color: var(--fg-2); font-weight: 700; font-size: 13px; padding: 9px 8px; border-radius: 9px; cursor: pointer; }
  .tab[aria-selected="true"] { background: var(--surface); color: var(--fg); box-shadow: 0 1px 3px rgba(15, 18, 34, .12); }
  .hint { font-size: 13px; color: var(--fg-3); margin-top: 6px; }
  .text-input { width: 100%; padding: 12px 14px; border-radius: 12px; border: 1.5px solid var(--line); background: var(--surface-2); color: var(--fg); font: 500 15px/1.4 var(--mono); }
  .text-input:focus { outline: none; border-color: var(--accent); background: var(--surface); }
  .cycle { display: flex; align-items: center; gap: 10px; margin-top: 16px; font-size: 12px; color: var(--fg-3); }
  .track { flex: 1; height: 6px; border-radius: 999px; background: var(--surface-2); overflow: hidden; }
  .lock .track { background: rgba(220, 38, 38, .15); }
  .bar { height: 100%; width: 100%; border-radius: inherit; background: linear-gradient(90deg, var(--accent), var(--accent-2)); transition: width 1s linear; }
  .lock .bar { background: var(--err); }
  .tips { margin: 16px 0 0; padding: 12px 14px; border-radius: 12px; border: 1px dashed var(--line); font-size: 13px; color: var(--fg-2); }
  .tips b { color: var(--fg); }

  /* history */
  .history { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
  .history li { display: grid; grid-template-columns: 24px 1fr auto; gap: 10px; align-items: start; padding: 10px 12px; border-radius: 12px; background: var(--surface-2); font-size: 13px; }
  .history .h-icon { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 800; }
  .history li.ok .h-icon { background: var(--ok-soft); color: var(--ok); }
  .history li.err .h-icon { background: var(--err-soft); color: var(--err); }
  .history strong { display: block; font-size: 13px; }
  .history span { color: var(--fg-2); }
  .history time { color: var(--fg-3); font-size: 12px; font-variant-numeric: tabular-nums; }

  footer { margin-top: 28px; text-align: center; font-size: 12px; color: var(--fg-3); }

  /* toast */
  .toast { position: fixed; left: 50%; bottom: max(20px, env(safe-area-inset-bottom)); transform: translate(-50%, 0); width: min(560px, calc(100% - 32px)); display: flex; gap: 10px; align-items: flex-start; padding: 14px 16px; border-radius: 14px; font-size: 14px; font-weight: 600; background: var(--fg); color: var(--bg); box-shadow: 0 16px 40px rgba(0, 0, 0, .25); animation: rise .25s ease-out; z-index: 10; }
  .toast .t-icon { flex: none; width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 800; }
  .toast.ok .t-icon { background: var(--ok); color: #fff; }
  .toast.err .t-icon { background: var(--err); color: #fff; }
  @keyframes rise { from { opacity: 0; transform: translate(-50%, 12px); } }
  @media (prefers-reduced-motion: reduce) { *, *::before { animation: none !important; transition: none !important; } }
</style>
</head>
<body>
<main>
  <div class="brand">
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4f46e5"/><stop offset="1" stop-color="#7c3aed"/></linearGradient></defs>
      <path d="M16 2.5 4.5 7v8.2c0 7 4.8 12.6 11.5 14.3 6.7-1.7 11.5-7.3 11.5-14.3V7L16 2.5Z" fill="url(#g)"/>
      <path d="m11 16.2 3.4 3.4 6.8-7" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <span>uOTP</span>
    <span class="tag">DEMO</span>
  </div>

  <header class="hero">
    <h1>비밀번호 다음 한 단계,<br><em>2단계 인증</em>을 직접 체험해 보세요</h1>
    <p>휴대폰의 인증 앱으로 등록부터 로그인, 분실 대비 복구까지 실제 서비스와 같은 흐름을 3분 안에 경험할 수 있습니다.</p>
  </header>

  <ol class="stepper" aria-label="진행 단계">
    <li id="step1">앱 등록</li>
    <li id="step2">복구 코드</li>
    <li id="step3">로그인 체험</li>
  </ol>

  <section class="card statusbar" aria-live="polite">
    <span id="statusDot" class="dot"></span>
    <div>
      <div class="label">현재 상태</div>
      <div class="value" id="statusText">확인 중…</div>
    </div>
    <button id="restart" class="btn btn-ghost btn-sm ml-auto" type="button">처음부터 다시</button>
  </section>
  <div id="lockBox" class="lock" hidden>
    <span id="lockText"></span>
    <div class="track"><div id="lockBar" class="bar"></div></div>
  </div>

  <section id="enroll" class="card" hidden>
    <div class="card-head">
      <div class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/></svg></div>
      <div>
        <h2>인증 앱 등록</h2>
        <p>QR 코드를 스캔하면 앱이 30초마다 새 6자리 숫자를 만들어 줍니다.</p>
      </div>
    </div>

    <div id="enrollIntro">
      <div class="apps" aria-label="사용 가능한 인증 앱">
        <span class="chip">Google Authenticator</span>
        <span class="chip">Microsoft Authenticator</span>
        <span class="chip">1Password</span>
        <span class="chip">Authy</span>
        <span class="chip">iOS 암호 앱</span>
      </div>
      <button id="setup" class="btn btn-primary btn-block" type="button">QR 코드 받기</button>
    </div>

    <div id="qrBox" class="enroll-grid" hidden>
      <figure class="qr-frame"><img id="qr" alt="인증 앱으로 스캔할 QR 코드"></figure>
      <div>
        <ol class="steps">
          <li><b>1</b><span>인증 앱에서 <strong>+</strong> 또는 "QR 코드 스캔"을 누릅니다.</span></li>
          <li><b>2</b><span>왼쪽 QR 코드를 스캔합니다.</span></li>
          <li><b>3</b><span>앱에 나타난 6자리 숫자를 아래에 입력합니다.</span></li>
        </ol>
        <a id="otpLink" class="btn btn-ghost btn-sm" href="#">휴대폰이라면: 인증 앱에서 바로 열기</a>
        <details class="secret">
          <summary>QR을 스캔할 수 없나요? 설정 키 직접 입력</summary>
          <div class="secret-box"><span id="secret"></span><button id="copySecret" class="linkbtn ml-auto" type="button">복사</button></div>
        </details>
        <label class="field-label" for="activateOtp-0">앱에 표시된 6자리</label>
        <div class="otp" id="activateOtp" data-name="activateOtp"></div>
        <button id="activate" class="btn btn-primary btn-block" type="button" style="margin-top:14px">등록 완료</button>
        <p id="expires" class="timer"></p>
      </div>
    </div>
  </section>

  <section id="recoveryShow" class="card" hidden>
    <div class="card-head">
      <div class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.7-8.7M16 7l3 3M18.5 4.5l2 2"/></svg></div>
      <div>
        <h2>복구 코드</h2>
        <p>휴대폰을 잃어버렸을 때 한 번씩 쓸 수 있는 예비 열쇠입니다.</p>
      </div>
    </div>
    <div class="callout"><span aria-hidden="true">⚠</span><span>이 화면을 벗어나면 다시 볼 수 없습니다. 실제 서비스에서는 안전한 곳에 보관하세요.</span></div>
    <ol id="codes" class="codes"></ol>
    <div class="row">
      <button id="copyCodes" class="btn btn-ghost" type="button">전체 복사</button>
      <button id="codesDone" class="btn btn-primary ml-auto" type="button">보관했어요, 로그인 체험하기</button>
    </div>
  </section>

  <section id="login" class="card" hidden>
    <div class="card-head">
      <div class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="10.5" width="16" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg></div>
      <div>
        <h2>로그인 체험</h2>
        <p>실제 서비스에서 비밀번호 다음에 나오는 화면입니다.</p>
      </div>
    </div>

    <div class="tabs" role="tablist">
      <button class="tab" role="tab" id="tab-otp" aria-selected="true" aria-controls="panel-otp" type="button">인증 앱 코드</button>
      <button class="tab" role="tab" id="tab-recovery" aria-selected="false" aria-controls="panel-recovery" type="button">복구 코드</button>
      <button class="tab" role="tab" id="tab-disable" aria-selected="false" aria-controls="panel-disable" type="button">해제</button>
    </div>

    <div id="panel-otp" role="tabpanel" aria-labelledby="tab-otp">
      <label class="field-label" for="verifyOtp-0" style="margin-top:0">인증 앱의 6자리</label>
      <div class="otp" id="verifyOtp" data-name="verifyOtp"></div>
      <button id="verify" class="btn btn-primary btn-block" type="button" style="margin-top:14px">로그인</button>
      <div class="cycle" aria-hidden="true"><span id="cycleText">코드 갱신까지 30초</span><div class="track"><div id="cycleBar" class="bar"></div></div></div>
      <div class="tips"><b>이것도 해보세요</b> · 같은 코드를 한 번 더 넣으면 재사용으로 거부됩니다. 틀린 코드를 5번 넣으면 5분간 잠깁니다.</div>
    </div>

    <div id="panel-recovery" role="tabpanel" aria-labelledby="tab-recovery" hidden>
      <label class="field-label" for="recoveryCode" style="margin-top:0">복구 코드</label>
      <input id="recoveryCode" class="text-input" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXXX">
      <p class="hint">하이픈과 대소문자는 구분하지 않습니다. 한 번 쓴 코드는 다시 쓸 수 없습니다.</p>
      <button id="recover" class="btn btn-primary btn-block" type="button" style="margin-top:14px">복구 코드로 로그인</button>
    </div>

    <div id="panel-disable" role="tabpanel" aria-labelledby="tab-disable" hidden>
      <p class="hint" style="margin:0 0 4px">해제하려면 지금 인증 앱의 코드가 필요합니다. 해제 후에는 처음부터 다시 등록할 수 있습니다.</p>
      <label class="field-label" for="disableOtp-0">인증 앱의 6자리</label>
      <div class="otp" id="disableOtp" data-name="disableOtp"></div>
      <button id="disable" class="btn btn-ghost btn-block" type="button" style="margin-top:14px">2단계 인증 해제</button>
    </div>
  </section>

  <section id="historyCard" class="card" hidden>
    <div class="card-head" style="margin-bottom:12px">
      <div class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/></svg></div>
      <div>
        <h2>체험 기록</h2>
        <p>서버가 돌려준 결과를 순서대로 보여줍니다.</p>
      </div>
    </div>
    <ol id="history" class="history"></ol>
  </section>

  <footer>테스트 환경입니다. 실제 계정과 연결되지 않으며, 입력한 정보는 체험 용도로만 사용됩니다.</footer>
</main>
<div id="toast" class="toast" role="status" aria-live="polite" hidden><span id="toastIcon" class="t-icon"></span><span id="toastText"></span></div>
<script src="/demo/app.js"></script>
</body>
</html>
`;

export const DEMO_PAGE_JS = `'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const PERIOD = 30;
  const LOCK_SECONDS = 300;
  const MESSAGES = {
    INVALID_OTP: '코드가 맞지 않습니다. 이미 사용한 코드도 다시 쓸 수 없어요. 앱의 다음 숫자로 다시 시도하세요.',
    INVALID_RECOVERY_CODE: '복구 코드가 맞지 않거나 이미 사용한 코드입니다.',
    ACCOUNT_LOCKED: '실패가 반복되어 잠겼습니다.',
    ENROLLMENT_EXPIRED: '등록 시간(10분)이 지났습니다. QR 코드를 다시 받으세요.',
    ENROLLMENT_NOT_FOUND: '등록 정보가 없습니다. QR 코드를 다시 받으세요.',
    CREDENTIAL_NOT_FOUND: '등록된 인증 앱이 없습니다. 먼저 등록하세요.',
    ALREADY_ACTIVE: '이미 등록되어 있습니다.',
    STATE_CONFLICT: '다른 요청과 겹쳤습니다. 다시 시도하세요.',
    RATE_LIMITED: '요청이 너무 많습니다. 1분 뒤 다시 시도하세요.',
    INVALID_REQUEST: '입력 형식을 확인하세요.',
    SERVICE_UNAVAILABLE: '서비스가 일시적으로 응답하지 않습니다.',
  };
  const STATUS = {
    NOT_ENROLLED: ['아직 등록하지 않았어요', ''],
    PENDING: ['등록 진행 중', 'pending'],
    ACTIVE: ['2단계 인증 사용 중', 'active'],
  };

  let enrollmentId = null;
  let enrollExpiresAt = 0;
  let lockedUntil = 0;
  let showingCodes = false;
  let toastTimer = null;

  // ---------- helpers ----------
  const nowSec = () => Math.floor(Date.now() / 1000);
  const fmt = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');

  function toast(text, ok) {
    $('toastText').textContent = text;
    $('toastIcon').textContent = ok ? '✓' : '!';
    $('toast').className = 'toast ' + (ok ? 'ok' : 'err');
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
  }

  function addHistory(label, ok, detail) {
    const li = document.createElement('li');
    li.className = ok ? 'ok' : 'err';
    const icon = document.createElement('span');
    icon.className = 'h-icon';
    icon.textContent = ok ? '✓' : '✕';
    const body = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = label;
    const desc = document.createElement('span');
    desc.textContent = detail;
    body.append(title, desc);
    const time = document.createElement('time');
    time.textContent = new Date().toLocaleTimeString();
    li.append(icon, body, time);
    const list = $('history');
    list.prepend(li);
    while (list.children.length > 8) list.lastElementChild.remove();
    $('historyCard').hidden = false;
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('복사했습니다.', true); }
    catch { toast('복사할 수 없습니다. 직접 선택해 복사하세요.', false); }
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
    if (code === 'ACCOUNT_LOCKED' && retry > 0) message += ' ' + fmt(retry) + ' 뒤 다시 시도하세요.';
    throw { code, message };
  }

  /** Runs an action, reports it as a toast and a history entry. fn returns the success text. */
  async function run(button, label, fn, field) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const text = await fn();
      if (text) { toast(text, true); addHistory(label, true, text); }
    } catch (e) {
      const message = (e && e.message) || '알 수 없는 오류';
      toast(message, false);
      if (e && e.code !== 'LOCAL') addHistory(label, false, message);
      if (field) field.shake();
      await refresh();
    } finally {
      button.disabled = false;
    }
  }

  // ---------- 6-digit OTP field ----------
  function otpField(root, submit) {
    const boxes = [];
    for (let i = 0; i < 6; i++) {
      const input = document.createElement('input');
      input.id = root.dataset.name + '-' + i;
      input.inputMode = 'numeric';
      input.autocomplete = i === 0 ? 'one-time-code' : 'off';
      input.maxLength = 6;
      input.setAttribute('aria-label', (i + 1) + '번째 숫자');
      boxes.push(input);
      root.append(input);
    }
    const value = () => boxes.map((b) => b.value).join('');
    const fill = (digits, from) => {
      let i = from;
      for (const d of digits) { if (i > 5) break; boxes[i].value = d; i++; }
      boxes[Math.min(i, 5)].focus();
      if (value().length === 6) submit();
    };
    boxes.forEach((box, i) => {
      box.addEventListener('input', () => {
        const digits = box.value.replace(/\\D/g, '');
        box.value = '';
        if (digits) fill(digits.split(''), i);
        root.classList.remove('error');
      });
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !box.value && i > 0) { boxes[i - 1].value = ''; boxes[i - 1].focus(); e.preventDefault(); }
        else if (e.key === 'ArrowLeft' && i > 0) boxes[i - 1].focus();
        else if (e.key === 'ArrowRight' && i < 5) boxes[i + 1].focus();
        else if (e.key === 'Enter') submit();
      });
      box.addEventListener('paste', (e) => {
        const text = (e.clipboardData ? e.clipboardData.getData('text') : '').replace(/\\D/g, '');
        if (!text) return;
        e.preventDefault();
        boxes.forEach((b) => { b.value = ''; });
        fill(text.slice(0, 6).split(''), 0);
      });
      box.addEventListener('focus', () => box.select());
    });
    return {
      take() {
        const v = value();
        if (v.length !== 6) throw { code: 'LOCAL', message: '6자리 숫자를 모두 입력하세요.' };
        boxes.forEach((b) => { b.value = ''; });
        return v;
      },
      clear() { boxes.forEach((b) => { b.value = ''; }); },
      focus() { boxes[0].focus(); },
      shake() { root.classList.remove('error'); void root.offsetWidth; root.classList.add('error'); boxes[0].focus(); },
    };
  }

  const activateOtp = otpField($('activateOtp'), () => $('activate').click());
  const verifyOtp = otpField($('verifyOtp'), () => $('verify').click());
  const disableOtp = otpField($('disableOtp'), () => $('disable').click());

  // ---------- rendering ----------
  function setSteps(current) {
    for (let n = 1; n <= 3; n++) {
      const li = $('step' + n);
      li.className = n < current ? 'done' : n === current ? 'current' : '';
      if (n === current) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    }
  }

  function render(s) {
    const meta = STATUS[s.status] || [s.status, ''];
    $('statusText').textContent = meta[0] + (s.locked ? ' · 잠김' : '');
    $('statusDot').className = 'dot ' + (s.locked ? 'locked' : meta[1]);
    const active = s.status === 'ACTIVE';
    $('enroll').hidden = active;
    $('login').hidden = !active || showingCodes;
    if (!active) showingCodes = false;
    $('recoveryShow').hidden = !showingCodes;
    if (s.status === 'NOT_ENROLLED') {
      $('qrBox').hidden = true;
      $('enrollIntro').hidden = false;
      enrollmentId = null;
    }
    setSteps(showingCodes ? 2 : active ? 3 : 1);
    lockedUntil = s.locked && s.locked_until ? s.locked_until : 0;
    tick();
  }

  async function refresh() {
    try { render(await call('status')); }
    catch { $('statusText').textContent = '상태를 확인할 수 없습니다'; }
  }

  function tick() {
    const now = nowSec();
    const left = PERIOD - (now % PERIOD);
    $('cycleText').textContent = '코드 갱신까지 ' + left + '초';
    $('cycleBar').style.width = (left / PERIOD * 100) + '%';

    if (lockedUntil > now) {
      const remain = lockedUntil - now;
      $('lockText').textContent = '보호를 위해 잠겼습니다. ' + fmt(remain) + ' 뒤 다시 시도할 수 있어요.';
      $('lockBar').style.width = Math.min(100, remain / LOCK_SECONDS * 100) + '%';
      $('lockBox').hidden = false;
    } else if (lockedUntil) {
      lockedUntil = 0;
      $('lockBox').hidden = true;
      refresh();
    } else {
      $('lockBox').hidden = true;
    }

    if (enrollExpiresAt && !$('qrBox').hidden) {
      const remain = enrollExpiresAt - now;
      const el = $('expires');
      el.classList.toggle('expired', remain <= 0);
      el.textContent = remain > 0 ? fmt(remain) + ' 안에 등록을 완료하세요.' : '등록 시간이 지났습니다. QR 코드를 다시 받으세요.';
    }
  }
  setInterval(tick, 1000);

  // ---------- tabs ----------
  const tabs = ['otp', 'recovery', 'disable'];
  function selectTab(name) {
    for (const t of tabs) {
      $('tab-' + t).setAttribute('aria-selected', String(t === name));
      $('panel-' + t).hidden = t !== name;
    }
    if (name === 'otp') verifyOtp.focus();
    else if (name === 'recovery') $('recoveryCode').focus();
    else disableOtp.focus();
  }
  for (const t of tabs) $('tab-' + t).addEventListener('click', () => selectTab(t));

  // ---------- actions ----------
  $('setup').addEventListener('click', (ev) => run(ev.currentTarget, 'QR 발급', async () => {
    const d = await call('setup');
    enrollmentId = d.enrollment_id;
    enrollExpiresAt = d.expires_at;
    $('qr').src = d.qr_data_url;
    $('otpLink').href = d.otpauth_uri;
    $('secret').textContent = d.secret.replace(/(.{4})/g, '$1 ').trim();
    $('enrollIntro').hidden = true;
    $('qrBox').hidden = false;
    activateOtp.clear();
    await refresh();
    activateOtp.focus();
    return 'QR 코드를 발급했습니다. 10분 안에 등록을 완료하세요.';
  }));

  $('copySecret').addEventListener('click', () => copy($('secret').textContent.replace(/\\s/g, '')));

  $('activate').addEventListener('click', (ev) => run(ev.currentTarget, '등록 완료', async () => {
    if (!enrollmentId) throw { code: 'LOCAL', message: '먼저 QR 코드를 받으세요.' };
    const d = await call('activate', { enrollment_id: enrollmentId, code: activateOtp.take() });
    enrollmentId = null;
    enrollExpiresAt = 0;
    $('codes').replaceChildren(...d.recovery_codes.map((c) => { const li = document.createElement('li'); li.textContent = c; return li; }));
    showingCodes = true;
    await refresh();
    $('recoveryShow').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return '등록되었습니다. 복구 코드를 확인하세요.';
  }, activateOtp));

  $('copyCodes').addEventListener('click', () => copy(Array.from($('codes').children, (li) => li.textContent).join('\\n')));

  $('codesDone').addEventListener('click', async () => {
    showingCodes = false;
    await refresh();
    selectTab('otp');
    $('login').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  $('verify').addEventListener('click', (ev) => run(ev.currentTarget, '로그인', async () => {
    await call('verify', { code: verifyOtp.take() });
    await refresh();
    return '로그인 성공! 같은 코드를 한 번 더 넣어 보세요.';
  }, verifyOtp));

  $('recover').addEventListener('click', (ev) => run(ev.currentTarget, '복구 코드 로그인', async () => {
    const value = $('recoveryCode').value.trim();
    if (!value) throw { code: 'LOCAL', message: '복구 코드를 입력하세요.' };
    const d = await call('recovery', { recovery_code: value });
    $('recoveryCode').value = '';
    await refresh();
    return '복구 코드로 로그인했습니다. 남은 복구 코드 ' + d.remaining_codes + '개.';
  }));
  $('recoveryCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('recover').click(); });

  $('disable').addEventListener('click', (ev) => run(ev.currentTarget, '해제', async () => {
    await call('disable', { code: disableOtp.take() });
    selectTab('otp');
    await refresh();
    return '2단계 인증을 해제했습니다. 인증 앱의 항목은 지워도 됩니다.';
  }, disableOtp));

  $('restart').addEventListener('click', (ev) => run(ev.currentTarget, '처음부터 다시', async () => {
    await call('restart');
    enrollmentId = null;
    enrollExpiresAt = 0;
    showingCodes = false;
    $('qrBox').hidden = true;
    $('enrollIntro').hidden = false;
    $('history').replaceChildren();
    $('historyCard').hidden = true;
    await refresh();
    return '새 체험 사용자로 시작합니다. 인증 앱의 이전 항목은 지워도 됩니다.';
  }));

  refresh();
})();
`;
