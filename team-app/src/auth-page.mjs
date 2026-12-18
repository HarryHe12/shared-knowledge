export const authPage = String.raw`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>账号与管理 · 胡叨叨知识库</title>
  <style>
    :root {
      --bg: #f3f5f3;
      --surface: #ffffff;
      --surface-soft: #f7faf7;
      --surface-tint: #eaf1ec;
      --border: #dce5df;
      --border-strong: #c4d5cb;
      --ink: #183d36;
      --ink-strong: #102a25;
      --muted: #667c73;
      --primary: #235a47;
      --primary-hover: #173f31;
      --primary-soft: #e9f2ec;
      --amber-bg: #fef3c7;
      --amber-ink: #92400e;
      --amber-border: #f5d68a;
      --danger-bg: #fef2f2;
      --danger-ink: #b91c1c;
      --danger-border: #fecaca;
      --shadow-sm: 0 4px 14px rgba(24, 58, 41, 0.05);
      --shadow-md: 0 12px 36px rgba(24, 58, 41, 0.08);
      --radius-lg: 18px;
      --radius-md: 12px;
      --radius-sm: 8px;
    }

    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      font: 14px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--ink);
      -webkit-font-smoothing: antialiased;
    }
    [hidden], .is-hidden { display: none !important; }
    a {
      color: var(--primary);
      text-decoration: none;
      transition: color 0.15s, background 0.15s, border-color 0.15s;
    }
    a:hover { color: var(--primary-hover); }
    button, input, textarea, select { font: inherit; }

    .app-shell {
      max-width: 1260px;
      margin: 0 auto;
      padding: 20px 24px 56px;
    }

    /* Unified Topbar (aligned with /kb) */
    .topbar {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      padding: 14px 22px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      box-shadow: var(--shadow-sm);
      margin-bottom: 20px;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 700;
      font-size: 13px;
      letter-spacing: 1px;
      color: var(--ink-strong);
      text-decoration: none;
    }
    .brand-mark {
      display: inline-grid;
      place-items: center;
      width: 32px;
      height: 32px;
      border-radius: 9px;
      background: var(--primary);
      color: #ffffff;
      font-size: 15px;
      letter-spacing: 0;
    }
    .brand-sub {
      font-size: 12px;
      font-weight: 500;
      letter-spacing: 0;
      color: var(--muted);
      padding-left: 10px;
      border-left: 1px solid var(--border);
    }
    .top-nav {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .top-nav a {
      font-size: 13px;
      font-weight: 600;
      color: var(--muted);
      padding: 7px 13px;
      border-radius: 9px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .top-nav a:hover { background: var(--surface-soft); color: var(--ink-strong); }
    .top-nav a.current { background: var(--primary-soft); color: var(--primary); }
    .nav-dot {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 18px;
      height: 18px;
      padding: 0 5px;
      border-radius: 999px;
      background: #d97706;
      color: #ffffff;
      font-size: 11px;
      font-weight: 700;
    }
    .top-right {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .user-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 12px 5px 6px;
      background: var(--surface-soft);
      border: 1px solid var(--border);
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      color: var(--ink-strong);
    }
    .avatar {
      width: 24px;
      height: 24px;
      border-radius: 50%;
      background: var(--primary);
      color: #fff;
      display: inline-grid;
      place-items: center;
      font-size: 11px;
      font-weight: 700;
    }

    /* Notice / Toast */
    #message:empty { display: none; }
    #message:not(:empty) {
      margin: 0 0 18px;
      padding: 12px 16px;
      border-radius: var(--radius-md);
      border: 1px solid var(--border-strong);
      background: var(--primary-soft);
      color: var(--primary-hover);
      font-size: 13px;
      font-weight: 600;
    }
    #message[data-error="true"] {
      background: var(--danger-bg);
      border-color: var(--danger-border);
      color: var(--danger-ink);
    }

    /* Buttons */
    .btn {
      font-size: 13px;
      font-weight: 600;
      border-radius: 9px;
      padding: 8px 14px;
      border: 1px solid var(--border-strong);
      background: #ffffff;
      color: var(--ink);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      transition: all 0.15s;
    }
    .btn:hover { background: var(--surface-soft); border-color: #aebfb5; }
    .btn:focus-visible, a:focus-visible { outline: 3px solid #95b49c; outline-offset: 2px; }
    .btn:disabled { opacity: 0.55; cursor: wait; }
    .btn-primary {
      background: var(--primary);
      border-color: var(--primary);
      color: #ffffff;
    }
    .btn-primary:hover { background: var(--primary-hover); border-color: var(--primary-hover); }
    .btn-full { width: 100%; padding: 11px 16px; }
    .btn-soft {
      background: var(--primary-soft);
      border-color: transparent;
      color: var(--primary);
    }
    .btn-soft:hover { background: #dcebe1; }
    .btn-danger {
      background: var(--danger-bg);
      border-color: var(--danger-border);
      color: var(--danger-ink);
    }
    .btn-danger:hover { background: #fee2e2; }
    .btn-sm { padding: 5px 11px; font-size: 12px; border-radius: 7px; }

    /* Badges */
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 12px;
      font-weight: 600;
      padding: 2px 9px;
      border-radius: 999px;
      white-space: nowrap;
    }
    .badge-ok { background: var(--primary-soft); color: var(--primary); }
    .badge-pending { background: var(--amber-bg); color: var(--amber-ink); border: 1px solid var(--amber-border); }
    .badge-danger { background: var(--danger-bg); color: var(--danger-ink); }
    .badge-muted { background: #eef3f0; color: var(--muted); }
    .badge-role { background: #e6f0ec; color: #164e3d; border: 1px solid #c5ddd2; }

    /* Card */
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      padding: 24px 26px;
      box-shadow: var(--shadow-sm);
      margin-bottom: 20px;
    }
    .card-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 16px;
      flex-wrap: wrap;
    }
    .card-title {
      margin: 0;
      font-size: 20px;
      font-weight: 700;
      color: var(--ink-strong);
      letter-spacing: -0.3px;
    }
    .card-sub {
      margin: 4px 0 0;
      font-size: 13px;
      color: var(--muted);
    }

    /* Entry (Login / Register) */
    .welcome-hero {
      max-width: 640px;
      margin: 12px 0 22px;
    }
    .welcome-hero h1 {
      margin: 0 0 8px;
      font-size: 30px;
      line-height: 1.3;
      letter-spacing: -0.8px;
      color: var(--ink-strong);
    }
    .welcome-hero p { margin: 0 0 10px; color: var(--muted); }
    .inline-link-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      font-weight: 600;
      color: var(--primary);
      background: var(--primary-soft);
      padding: 6px 12px;
      border-radius: 999px;
    }
    .inline-link-pill:hover { background: #dcebe1; }

    #entry {
      display: grid;
      grid-template-columns: 0.92fr 1.08fr;
      padding: 0;
      overflow: hidden;
    }
    .intro {
      background: #e8efe9;
      padding: 38px 32px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .intro h2 {
      margin: 0 0 12px;
      font-size: 26px;
      line-height: 1.35;
      color: var(--ink-strong);
      letter-spacing: -0.5px;
    }
    .intro p { margin: 0 0 16px; color: var(--muted); }
    .steps { list-style: none; padding: 0; margin: 24px 0; }
    .steps li { display: flex; gap: 14px; margin: 20px 0; align-items: flex-start; }
    .step-number {
      border: 1px solid #b3c5b7;
      background: rgba(255,255,255,0.6);
      border-radius: 50%;
      min-width: 28px;
      height: 28px;
      text-align: center;
      font-size: 12px;
      font-weight: 700;
      line-height: 26px;
      color: var(--primary);
    }
    .steps small { display: block; color: var(--muted); font-size: 12px; margin-top: 2px; }
    .forms { padding: 34px 36px; }
    .tabs {
      display: flex;
      gap: 6px;
      background: #eef3ef;
      padding: 4px;
      border-radius: 10px;
      margin-bottom: 24px;
    }
    .tabs button {
      flex: 1;
      border: 0;
      background: transparent;
      color: var(--muted);
      padding: 9px 12px;
      border-radius: 8px;
      font-weight: 600;
      cursor: pointer;
    }
    .tabs button[aria-selected="true"] {
      background: #ffffff;
      color: var(--primary);
      box-shadow: 0 2px 6px rgba(16, 42, 37, 0.08);
    }
    .form-title { margin: 0 0 4px; font-size: 22px; color: var(--ink-strong); }
    .form-subtitle { margin: 0 0 20px; font-size: 13px; color: var(--muted); }
    label.field { display: block; font-size: 13px; font-weight: 600; margin: 0 0 16px; color: var(--ink); }
    label.field input, label.field textarea, label.field select,
    .input, .select {
      display: block;
      width: 100%;
      padding: 10px 12px;
      background: #ffffff;
      border: 1px solid var(--border-strong);
      border-radius: 9px;
      margin-top: 6px;
      color: var(--ink-strong);
      font-weight: 400;
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    label.field input:focus, label.field textarea:focus, label.field select:focus,
    .input:focus, .select:focus {
      outline: 0;
      border-color: var(--primary);
      box-shadow: 0 0 0 3px rgba(35, 90, 71, 0.12);
    }
    label.field textarea { resize: vertical; min-height: 82px; }
    .hint { font-size: 12px; color: var(--muted); margin-top: 6px; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }

    /* Profile & Quick Entry Grid */
    .meta-row {
      display: flex;
      flex-wrap: wrap;
      gap: 10px 22px;
      margin-top: 14px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      font-size: 13px;
    }
    .meta-item { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .meta-label { color: var(--muted); }
    .code-chip {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      background: var(--surface-soft);
      border: 1px solid var(--border);
      padding: 3px 8px;
      border-radius: 6px;
      color: var(--ink-strong);
      overflow-wrap: anywhere;
    }
    .scope-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .scope-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      border-radius: 8px;
      background: var(--surface-soft);
      border: 1px solid var(--border);
      font-size: 12px;
      font-weight: 600;
      color: var(--ink);
    }
    .scope-chip span {
      font-size: 11px;
      font-weight: 500;
      color: var(--primary);
      background: var(--primary-soft);
      padding: 1px 6px;
      border-radius: 4px;
    }
    .device-box {
      margin-top: 16px;
      padding: 16px 18px;
      border-radius: var(--radius-md);
      background: var(--amber-bg);
      border: 1px solid var(--amber-border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      flex-wrap: wrap;
    }

    .entry-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 14px;
      margin-bottom: 22px;
    }
    .entry-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px;
      text-decoration: none;
      color: inherit;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 10px;
      transition: transform 0.15s, border-color 0.15s, box-shadow 0.15s;
    }
    .entry-card:hover {
      transform: translateY(-2px);
      border-color: var(--primary);
      box-shadow: var(--shadow-md);
      color: inherit;
    }
    .entry-card.featured {
      background: linear-gradient(135deg, #235a47 0%, #173f31 100%);
      border-color: #173f31;
      color: #ffffff;
    }
    .entry-card.featured:hover { color: #ffffff; }
    .entry-card.featured .entry-desc { color: #cce3d8; }
    .entry-card.featured .entry-arrow { color: #a7f3d0; }
    .entry-icon {
      width: 34px;
      height: 34px;
      border-radius: 9px;
      background: var(--primary-soft);
      color: var(--primary);
      display: inline-grid;
      place-items: center;
      font-size: 16px;
    }
    .entry-card.featured .entry-icon { background: rgba(255,255,255,0.16); color: #ffffff; }
    .entry-title { font-size: 15px; font-weight: 700; margin: 10px 0 4px; }
    .entry-desc { font-size: 12px; color: var(--muted); margin: 0; line-height: 1.5; }
    .entry-arrow { font-size: 12px; font-weight: 600; color: var(--primary); }

    /* Admin Panel */
    .subtabs {
      display: flex;
      gap: 6px;
      padding: 5px;
      background: #e9efe9;
      border-radius: 12px;
      margin-bottom: 18px;
      width: fit-content;
      flex-wrap: wrap;
    }
    .subtabs button {
      border: 0;
      background: transparent;
      color: var(--muted);
      font-size: 13px;
      font-weight: 600;
      padding: 8px 15px;
      border-radius: 8px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .subtabs button.active {
      background: #ffffff;
      color: var(--primary);
      box-shadow: 0 2px 6px rgba(16, 42, 37, 0.08);
    }
    .toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 16px;
      flex-wrap: wrap;
    }
    .filter-pills { display: flex; gap: 6px; flex-wrap: wrap; }
    .pill {
      border: 1px solid var(--border);
      background: var(--surface-soft);
      color: var(--muted);
      font-size: 12px;
      font-weight: 600;
      padding: 6px 12px;
      border-radius: 999px;
      cursor: pointer;
    }
    .pill.active {
      background: var(--primary);
      border-color: var(--primary);
      color: #ffffff;
    }
    .search-input {
      padding: 8px 13px;
      border: 1px solid var(--border-strong);
      border-radius: 9px;
      font-size: 13px;
      min-width: 240px;
      background: #ffffff;
      color: var(--ink-strong);
    }
    .search-input:focus {
      outline: 0;
      border-color: var(--primary);
      box-shadow: 0 0 0 3px rgba(35, 90, 71, 0.12);
    }

    .account-list { display: flex; flex-direction: column; gap: 12px; }
    .account-item {
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px 20px;
      background: #ffffff;
    }
    .account-item.is-pending {
      border-color: var(--amber-border);
      background: #fffdf7;
    }
    .account-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    .account-who { display: flex; align-items: center; gap: 12px; }
    .account-avatar {
      width: 38px;
      height: 38px;
      border-radius: 10px;
      background: var(--primary-soft);
      color: var(--primary);
      display: inline-grid;
      place-items: center;
      font-weight: 700;
      font-size: 14px;
      flex-shrink: 0;
    }
    .account-name {
      font-size: 15px;
      font-weight: 700;
      color: var(--ink-strong);
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .account-email { font-size: 12px; color: var(--muted); margin-top: 2px; }
    .account-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .note-input {
      padding: 6px 10px;
      border: 1px solid var(--border-strong);
      border-radius: 8px;
      font-size: 12px;
      width: 190px;
      background: #ffffff;
      color: var(--ink-strong);
    }
    .account-meta {
      margin-top: 12px;
      padding-top: 12px;
      border-top: 1px dashed var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--muted);
    }
    .scope-drawer {
      margin-top: 14px;
      padding: 16px;
      background: var(--surface-soft);
      border: 1px solid var(--border);
      border-radius: 12px;
    }
    .scope-drawer-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
      margin-top: 10px;
    }
    .scope-control {
      background: #ffffff;
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 10px 12px;
    }
    .scope-control label {
      display: block;
      font-size: 12px;
      font-weight: 600;
      color: var(--ink-strong);
      margin-bottom: 6px;
    }
    .scope-control select {
      width: 100%;
      padding: 6px 8px;
      border: 1px solid var(--border-strong);
      border-radius: 7px;
      font-size: 12px;
      color: var(--ink);
      background: #ffffff;
    }

    .scroll { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th {
      text-align: left;
      font-weight: 600;
      color: var(--muted);
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
      background: var(--surface-soft);
      white-space: nowrap;
    }
    td {
      padding: 11px 12px;
      border-bottom: 1px solid #edf2ee;
      vertical-align: middle;
    }
    .empty-state {
      text-align: center;
      padding: 32px 16px;
      color: var(--muted);
      font-size: 13px;
    }
    .scope-create-form {
      display: flex;
      gap: 10px;
      margin-bottom: 16px;
      flex-wrap: wrap;
      align-items: center;
    }
    .scope-create-form input {
      flex: 1;
      min-width: 220px;
      max-width: 360px;
      padding: 8px 13px;
      border: 1px solid var(--border-strong);
      border-radius: 9px;
      background: #ffffff;
      color: var(--ink-strong);
    }
    footer {
      text-align: center;
      color: var(--muted);
      font-size: 12px;
      margin-top: 28px;
    }

    @media (max-width: 960px) {
      .entry-grid { grid-template-columns: 1fr 1fr; }
      .scope-drawer-grid { grid-template-columns: 1fr 1fr; }
    }
    @media (max-width: 720px) {
      .app-shell { padding: 16px 14px 40px; }
      #entry { grid-template-columns: 1fr; }
      .intro { padding: 26px 22px; }
      .steps { display: flex; gap: 10px; margin: 12px 0 0; }
      .steps li { margin: 4px 0; font-size: 12px; }
      .steps small, .intro .footnote { display: none; }
      .forms { padding: 26px 22px; }
      .row, .entry-grid, .scope-drawer-grid { grid-template-columns: 1fr; }
      .card { padding: 20px 18px; }
    }
  </style>
</head>
<body>
  <div class="app-shell">
    <header class="topbar">
      <a class="brand" href="/account">
        <span class="brand-mark">知</span>
        <span>胡叨叨知识库</span>
        <span class="brand-sub">账号与管理中心</span>
      </a>
      <nav class="top-nav" aria-label="主导航">
        <a href="/kb">知识库工作台</a>
        <a href="/account" class="current">账号与审批 <span id="nav-pending-dot" class="nav-dot is-hidden">0</span></a>
        <a href="/approvals">入职审核</a>
        <a href="/organization">组织与标签</a>
      </nav>
      <div class="top-right" id="top-user" hidden>
        <div class="user-pill">
          <span class="avatar" id="top-avatar">知</span>
          <span id="top-name"></span>
          <span class="badge badge-role is-hidden" id="top-role" style="padding:1px 7px;font-size:11px;">管理员</span>
        </div>
        <button type="button" class="btn btn-sm" id="top-logout">退出</button>
      </div>
    </header>

    <p id="message" role="status" aria-live="polite"></p>

    <div id="guest-wrap">
      <header class="welcome-hero">
        <h1>让团队的知识，持续积累。</h1>
        <p>连接你的团队，在日常对话中记录、查找与分享工作知识。</p>
        <a class="inline-link-pill" href="/join">收到负责人邀请？前往员工入职申请 →</a>
      </header>

      <section id="entry" class="card">
        <aside class="intro">
          <div>
            <h2>从一次连接开始，<br>让协作更有依据。</h2>
            <p>完成注册与审批后，即可通过工作台、Gemini 或 Skill 使用获准访问的知识。</p>
            <ol class="steps">
              <li><span class="step-number">01</span><div><strong>填写申请</strong><small>介绍你自己和所属团队</small></div></li>
              <li><span class="step-number">02</span><div><strong>等待审批</strong><small>负责人核实身份与岗位</small></div></li>
              <li><span class="step-number">03</span><div><strong>开始使用</strong><small>登录工作台或连接 Skill 存取知识</small></div></li>
            </ol>
          </div>
          <p class="hint footnote">你的密码只在账号页面填写。<br>知识访问范围由管理员与公司负责人授权。</p>
        </aside>
        <div class="forms">
          <div class="tabs" role="tablist" aria-label="账号操作">
            <button type="button" id="register-tab" role="tab" aria-controls="register" aria-selected="true">申请加入</button>
            <button type="button" id="login-tab" role="tab" aria-controls="login" aria-selected="false">已有账号</button>
          </div>
          <form id="login" method="post" action="/api/auth/login" hidden>
            <h2 class="form-title">欢迎回来</h2>
            <p class="form-subtitle">登录后查看审批进度、进入知识库工作台或管理团队。</p>
            <label class="field">公司邮箱<input name="email" type="email" placeholder="name@company.com" required autocomplete="username"></label>
            <label class="field">密码<input name="password" type="password" placeholder="请输入密码" required autocomplete="current-password"></label>
            <button class="btn btn-primary btn-full">登录</button>
          </form>
          <form id="register" method="post" action="/api/auth/register">
            <h2 class="form-title">申请加入知识库</h2>
            <p class="form-subtitle">填写基本信息，由负责人核实身份与岗位。</p>
            <div class="row">
              <label class="field">姓名<input name="name" placeholder="你的姓名" required maxlength="100" autocomplete="name"></label>
              <label class="field">所属部门<input name="department" placeholder="例如：产品团队" required maxlength="100" autocomplete="organization-title"></label>
            </div>
            <label class="field">公司邮箱<input name="email" type="email" placeholder="name@company.com" required autocomplete="email"></label>
            <label class="field">申请理由<textarea name="reason" placeholder="简单介绍你希望使用哪些知识或参与什么工作" required maxlength="300" rows="2"></textarea></label>
            <label class="field">设置密码<input name="password" type="password" placeholder="至少 12 个字符" minlength="12" maxlength="128" required autocomplete="new-password" aria-describedby="password-hint"><div class="hint" id="password-hint">使用 12—128 个字符，建议组合字母、数字和符号。</div></label>
            <button class="btn btn-primary btn-full">提交加入申请</button>
            <p class="hint" style="text-align:center;margin-top:12px;">提交后需等待审批，通过后方可访问授权知识。</p>
          </form>
        </div>
      </section>
    </div>

    <section id="profile" class="card" hidden></section>

    <section id="quick-entries" class="entry-grid" aria-label="快捷入口" hidden>
      <a class="entry-card featured" href="/kb">
        <div>
          <div class="entry-icon">📚</div>
          <div class="entry-title">进入知识库工作台</div>
          <p class="entry-desc">按授权范围浏览原始文档、上传文件入库，并查看自动整理的 Wiki 与原文出处。</p>
        </div>
        <div class="entry-arrow">打开工作台 →</div>
      </a>
      <a class="entry-card" href="/approvals">
        <div>
          <div class="entry-icon">✅</div>
          <div class="entry-title">主管审核与邀请</div>
          <p class="entry-desc">店员由店长审核、店长由品牌负责人审核、品牌负责人由公司负责人审核。</p>
        </div>
        <div class="entry-arrow">前往审核 →</div>
      </a>
      <a class="entry-card" href="/organization">
        <div>
          <div class="entry-icon">🏢</div>
          <div class="entry-title">组织与标签管理</div>
          <p class="entry-desc">管理公司门店架构、双层权限标签授权、企业微信与外部接入配置。</p>
        </div>
        <div class="entry-arrow">进入管理 →</div>
      </a>
      <a class="entry-card" href="/join">
        <div>
          <div class="entry-icon">🪪</div>
          <div class="entry-title">入职申请与进度</div>
          <p class="entry-desc">使用负责人发来的邀请申请真实岗位，审核通过后即开通对应知识范围。</p>
        </div>
        <div class="entry-arrow">查看进度 →</div>
      </a>
    </section>

    <section id="management" class="card" hidden>
      <div class="card-head">
        <div>
          <h2 class="card-title">管理后台</h2>
          <p class="card-sub">集中处理账号注册审批、知识范围授权、已登录设备与操作审计。</p>
        </div>
      </div>

      <div class="subtabs" role="tablist" aria-label="管理后台分页">
        <button type="button" class="active" data-subtab="accounts">账号与审批 <span id="tab-pending-badge" class="badge badge-pending is-hidden" style="padding:1px 7px;font-size:11px;">0 待审</span></button>
        <button type="button" data-subtab="scopes">知识范围 <span id="tab-scopes-count" class="badge badge-muted" style="padding:1px 7px;font-size:11px;">0</span></button>
        <button type="button" data-subtab="sessions">已登录设备 <span id="tab-sessions-count" class="badge badge-muted" style="padding:1px 7px;font-size:11px;">0</span></button>
        <button type="button" data-subtab="audit">操作日志</button>
      </div>

      <div id="subtab-accounts">
        <div class="toolbar">
          <div class="filter-pills" id="status-filters">
            <button type="button" class="pill active" data-filter="all">全部账号</button>
            <button type="button" class="pill" data-filter="pending">待审批</button>
            <button type="button" class="pill" data-filter="approved">已通过</button>
            <button type="button" class="pill" data-filter="rejected">已拒绝</button>
            <button type="button" class="pill" data-filter="disabled">已停用</button>
          </div>
          <input type="search" id="account-search" class="search-input" placeholder="按姓名、邮箱或部门搜索…" />
        </div>
        <div class="account-list" id="accounts"></div>
      </div>

      <div id="subtab-scopes" class="is-hidden">
        <form id="scope" method="post" class="scope-create-form">
          <input name="name" placeholder="输入新知识范围名称" required maxlength="80" />
          <button class="btn btn-primary">+ 创建知识范围</button>
        </form>
        <div class="scroll" id="scopes-list"></div>
      </div>

      <div id="subtab-sessions" class="is-hidden">
        <div class="scroll" id="sessions"></div>
      </div>

      <div id="subtab-audit" class="is-hidden">
        <div class="scroll" id="audit"></div>
      </div>
    </section>

    <footer>胡叨叨知识库 · 内部账号与权限管理中心</footer>
  </div>

  <script>
    const $ = id => document.getElementById(id);
    const statusMap = { pending: '待审批', approved: '已通过', rejected: '已拒绝', disabled: '已停用' };
    const statusClass = { pending: 'badge-pending', approved: 'badge-ok', rejected: 'badge-danger', disabled: 'badge-muted' };
    const roleText = { none: '无权限', reader: '只读', writer: '可写' };

    let adminData = null;
    let currentSubtab = 'accounts';
    let currentFilter = 'all';
    const expandedAccounts = new Set();

    function msg(text, isError = false) {
      const box = $('message');
      box.textContent = text || '';
      box.dataset.error = String(Boolean(isError));
    }

    function showForm(kind) {
      for (const name of ['register', 'login']) {
        $(name).hidden = name !== kind;
        $(name + '-tab').setAttribute('aria-selected', String(name === kind));
      }
    }
    for (const kind of ['register', 'login']) {
      $(kind + '-tab').onclick = () => showForm(kind);
    }
    if (location.pathname === '/admin') showForm('login');

    function el(tag, text, parent, className) {
      const n = document.createElement(tag);
      if (text !== undefined && text !== null) n.textContent = text;
      if (className) n.className = className;
      if (parent) parent.append(n);
      return n;
    }

    function button(text, parent, fn, className = 'btn btn-sm') {
      const b = el('button', text, parent, className);
      b.type = 'button';
      b.onclick = () => {
        b.disabled = true;
        Promise.resolve().then(fn).catch(e => msg(e.message, true)).finally(() => { b.disabled = false; });
      };
      return b;
    }

    async function api(path, body) {
      const r = await fetch('/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
      });
      const v = await r.json();
      if (!r.ok) throw Error(v.error || '请求失败');
      return v;
    }

    function switchSubtab(target) {
      currentSubtab = target;
      document.querySelectorAll('[data-subtab]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.subtab === target);
      });
      for (const name of ['accounts', 'scopes', 'sessions', 'audit']) {
        $('subtab-' + name).classList.toggle('is-hidden', name !== target);
      }
    }
    document.querySelectorAll('[data-subtab]').forEach(btn => {
      btn.onclick = () => switchSubtab(btn.dataset.subtab);
    });

    document.querySelectorAll('[data-filter]').forEach(btn => {
      btn.onclick = () => {
        currentFilter = btn.dataset.filter;
        document.querySelectorAll('[data-filter]').forEach(b => b.classList.toggle('active', b === btn));
        renderAccounts();
      };
    });
    $('account-search').oninput = () => renderAccounts();

    $('top-logout').onclick = async () => {
      try {
        await api('auth/logout', {});
        msg('已退出登录');
        await load();
      } catch (e) {
        msg(e.message, true);
      }
    };

    for (const kind of ['login', 'register']) {
      $(kind).onsubmit = async e => {
        e.preventDefault();
        try {
          await api('auth/' + kind, Object.fromEntries(new FormData(e.target)));
          e.target.reset();
          if (kind === 'register') {
            showForm('login');
            msg('申请已提交。请登录查看审核结果；身份由管理员核实。');
          } else {
            msg('');
            await load();
          }
        } catch (err) {
          msg(err.message, true);
        }
      };
    }

    $('scope').onsubmit = async e => {
      e.preventDefault();
      try {
        await api('admin', { action: 'scope', ...Object.fromEntries(new FormData(e.target)) });
        e.target.reset();
        msg('新知识范围已创建');
        await load();
      } catch (err) {
        msg(err.message, true);
      }
    };

    function renderProfile(me) {
      const box = $('profile');
      box.replaceChildren();

      const head = el('div', null, box, 'card-head');
      const titleWrap = el('div', null, head);
      const nameRow = el('div', null, titleWrap);
      nameRow.style.display = 'flex';
      nameRow.style.alignItems = 'center';
      nameRow.style.gap = '10px';
      nameRow.style.flexWrap = 'wrap';
      el('h1', me.name, nameRow, 'card-title');
      el('span', statusMap[me.status] || me.status, nameRow, 'badge ' + (statusClass[me.status] || 'badge-muted'));
      if (me.admin) el('span', '平台管理员', nameRow, 'badge badge-role');

      const subText = [me.email, me.department, '审核说明：' + (me.review_note || '无')].filter(Boolean).join(' · ');
      el('p', subText, titleWrap, 'card-sub');

      const actions = el('div', null, head);
      actions.style.display = 'flex';
      actions.style.gap = '8px';
      button('复制员工编号', actions, async () => {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(me.user_id);
        msg('已复制员工编号：' + me.user_id);
      }, 'btn btn-soft btn-sm');

      const meta = el('div', null, box, 'meta-row');
      const uidItem = el('div', null, meta, 'meta-item');
      el('span', '员工编号（加入公司时提供给负责人）：', uidItem, 'meta-label');
      el('code', me.user_id, uidItem, 'code-chip');

      const scopeWrap = el('div', null, box);
      scopeWrap.style.marginTop = '14px';
      el('div', '已开通的知识范围', scopeWrap, 'hint');
      const chips = el('div', null, scopeWrap, 'scope-chips');
      if (me.scopes && me.scopes.length) {
        for (const s of me.scopes) {
          const chip = el('span', s.name, chips, 'scope-chip');
          el('span', roleText[s.role] || s.role, chip);
        }
      } else {
        el('span', '暂无已开通范围，等待审批或联系负责人授权', chips, 'hint');
      }

      const code = new URL(location.href).searchParams.get('code');
      if (code) {
        const dev = el('div', null, box, 'device-box');
        const info = el('div', null, dev);
        el('strong', 'Skill 设备连接确认', info);
        el('div', '请核对客户端显示的设备码：' + code, info, 'hint');
        button('确认连接此设备', dev, async () => {
          await api('auth/device-bind', { code });
          msg('设备已绑定。审批通过后，在 Skill 再次执行登录即可领取会话。');
        }, 'btn btn-primary btn-sm');
      }
    }

    function renderAccounts() {
      if (!adminData) return;
      const list = $('accounts');
      list.replaceChildren();

      const q = ($('account-search').value || '').trim().toLowerCase();
      const order = { pending: 0, approved: 1, rejected: 2, disabled: 3 };
      const sorted = [...adminData.accounts].sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));

      const counts = { all: sorted.length, pending: 0, approved: 0, rejected: 0, disabled: 0 };
      for (const a of sorted) if (counts[a.status] !== undefined) counts[a.status]++;

      document.querySelectorAll('[data-filter]').forEach(btn => {
        const f = btn.dataset.filter;
        const baseLabel = { all: '全部账号', pending: '待审批', approved: '已通过', rejected: '已拒绝', disabled: '已停用' }[f];
        btn.textContent = baseLabel + ' (' + (counts[f] ?? 0) + ')';
      });

      const pendingCount = counts.pending;
      $('tab-pending-badge').textContent = pendingCount + ' 待审';
      $('tab-pending-badge').classList.toggle('is-hidden', pendingCount === 0);
      $('nav-pending-dot').textContent = String(pendingCount);
      $('nav-pending-dot').classList.toggle('is-hidden', pendingCount === 0);

      const filtered = sorted.filter(a => {
        if (currentFilter !== 'all' && a.status !== currentFilter) return false;
        if (q && !(a.name + ' ' + a.email + ' ' + (a.department || '')).toLowerCase().includes(q)) return false;
        return true;
      });

      if (!filtered.length) {
        el('div', '没有符合条件的账号记录', list, 'empty-state');
        return;
      }

      const scopeNameById = new Map(adminData.scopes.map(s => [s.id, s.name]));

      for (const a of filtered) {
        const card = el('article', null, list, 'account-item' + (a.status === 'pending' ? ' is-pending' : ''));
        const top = el('div', null, card, 'account-top');

        const who = el('div', null, top, 'account-who');
        el('span', (a.name || '?').slice(0, 1), who, 'account-avatar');
        const info = el('div', null, who);
        const nameRow = el('div', null, info, 'account-name');
        el('span', a.name, nameRow);
        el('span', statusMap[a.status] || a.status, nameRow, 'badge ' + (statusClass[a.status] || 'badge-muted'));
        if (a.admin) el('span', '管理员', nameRow, 'badge badge-role');
        el('div', a.email + ' · ' + (a.department || '未填部门') + ' · 申请理由：' + (a.reason || '无'), info, 'account-email');

        const actions = el('div', null, top, 'account-actions');
        if (!a.admin) {
          const note = el('input', null, actions, 'note-input');
          note.value = a.review_note || '';
          note.placeholder = '审核说明（请先核实身份）';
          const btns = [
            ['approved', '通过', 'btn btn-primary btn-sm'],
            ['rejected', '拒绝', 'btn btn-danger btn-sm'],
            ['disabled', '停用', 'btn btn-sm'],
            ['pending', '重新审核', 'btn btn-sm']
          ];
          for (const [status, label, cls] of btns) {
            if (a.status === status) continue;
            button(label, actions, async () => {
              await api('admin', { action: 'review', id: a.user_id, status, note: note.value });
              msg(a.name + ' 状态已更新为：' + (statusMap[status] || status));
              await load();
            }, cls);
          }
        } else {
          el('span', '管理员账号受保护', actions, 'hint');
        }

        const userGrants = adminData.grants.filter(g => g.user_id === a.user_id);
        const meta = el('div', null, card, 'account-meta');
        const grantSummary = el('div', null, meta);
        el('span', '直接授权范围：', grantSummary);
        if (userGrants.length) {
          for (const g of userGrants) {
            const label = (scopeNameById.get(g.scope_id) || g.scope_id) + ' (' + (roleText[g.role] || g.role) + ')';
            const b = el('span', label, grantSummary, 'badge badge-ok');
            b.style.marginRight = '5px';
            b.style.marginTop = '3px';
            b.style.fontSize = '11px';
          }
        } else {
          el('span', '无（组织托管范围请前往“组织与标签”查看）', grantSummary);
        }

        const isOpen = expandedAccounts.has(a.user_id);
        const toggleBtn = el('button', isOpen ? '收起范围权限 ▴' : '管理范围权限 (' + userGrants.length + ') ▾', meta, 'btn btn-soft btn-sm');
        toggleBtn.type = 'button';

        const drawer = el('div', null, card, 'scope-drawer' + (isOpen ? '' : ' is-hidden'));
        el('div', '为 ' + a.name + ' 分配直接知识范围权限（选择后立即生效）', drawer, 'hint');
        const grid = el('div', null, drawer, 'scope-drawer-grid');
        for (const scope of adminData.scopes) {
          const cell = el('div', null, grid, 'scope-control');
          const lbl = el('label', scope.name, cell);
          const select = el('select', null, lbl);
          for (const [value, text] of [['none', '无权限'], ['reader', '只读'], ['writer', '可提交及修改本人记录']]) {
            const opt = el('option', text, select);
            opt.value = value;
          }
          select.value = userGrants.find(g => g.scope_id === scope.id)?.role || 'none';
          select.onchange = async () => {
            try {
              await api('admin', { action: 'grant', id: a.user_id, scope: scope.id, role: select.value });
              msg('已更新 ' + a.name + ' 在「' + scope.name + '」的权限');
              await load();
            } catch (err) {
              msg(err.message, true);
              await load();
            }
          };
        }

        toggleBtn.onclick = () => {
          if (expandedAccounts.has(a.user_id)) expandedAccounts.delete(a.user_id);
          else expandedAccounts.add(a.user_id);
          const nowOpen = expandedAccounts.has(a.user_id);
          drawer.classList.toggle('is-hidden', !nowOpen);
          toggleBtn.textContent = nowOpen ? '收起范围权限 ▴' : '管理范围权限 (' + userGrants.length + ') ▾';
        };
      }
    }

    function renderTable(parent, headers, rows, emptyText) {
      parent.replaceChildren();
      if (!rows.length) {
        el('div', emptyText, parent, 'empty-state');
        return;
      }
      const table = el('table', null, parent);
      const thead = el('thead', null, table);
      const htr = el('tr', null, thead);
      for (const h of headers) el('th', h, htr);
      const tbody = el('tbody', null, table);
      for (const row of rows) {
        const tr = el('tr', null, tbody);
        for (const cell of row) {
          const td = el('td', null, tr);
          if (typeof cell === 'function') cell(td);
          else td.textContent = cell ?? '—';
        }
      }
    }

    function renderAdminTabs() {
      if (!adminData) return;
      const userNameById = new Map(adminData.accounts.map(a => [a.user_id, a.name + ' (' + a.email + ')']));

      $('tab-scopes-count').textContent = String(adminData.scopes.length);
      renderTable(
        $('scopes-list'),
        ['范围名称', '范围标识', '直接授权人数'],
        adminData.scopes.map(s => {
          const cnt = adminData.grants.filter(g => g.scope_id === s.id).length;
          return [
            td => el('strong', s.name, td),
            td => el('code', s.id, td, 'code-chip'),
            cnt + ' 人'
          ];
        }),
        '暂无知识范围'
      );

      $('tab-sessions-count').textContent = String(adminData.sessions.length);
      renderTable(
        $('sessions'),
        ['成员', '设备 / 客户端', '到期时间', '操作'],
        adminData.sessions.map(s => [
          userNameById.get(s.user_id) || s.user_id,
          s.device || '未知设备',
          new Date(s.expires).toLocaleString(),
          td => button('撤销设备', td, async () => {
            await api('admin', { action: 'revoke', id: s.hash });
            msg('已撤销设备会话');
            await load();
          }, 'btn btn-danger btn-sm')
        ]),
        '当前没有活跃的登录设备'
      );

      renderTable(
        $('audit'),
        ['时间', '操作人', '动作', '目标'],
        adminData.audit.map(a => [
          td => el('code', a.at, td, 'code-chip'),
          userNameById.get(a.actor) || a.actor,
          td => el('span', a.action, td, 'badge badge-muted'),
          userNameById.get(a.target) || a.target
        ]),
        '暂无操作日志'
      );
    }

    async function load() {
      let me;
      try {
        me = await api('auth/me');
      } catch {
        $('guest-wrap').hidden = false;
        $('top-user').hidden = true;
        $('profile').hidden = true;
        $('quick-entries').hidden = true;
        $('management').hidden = true;
        $('nav-pending-dot').classList.add('is-hidden');
        return;
      }

      $('guest-wrap').hidden = true;
      $('top-user').hidden = false;
      $('top-avatar').textContent = (me.name || '知').slice(0, 1);
      $('top-name').textContent = me.name;
      $('top-role').classList.toggle('is-hidden', !me.admin);

      $('profile').hidden = false;
      $('quick-entries').hidden = false;
      renderProfile(me);

      $('management').hidden = !me.admin;
      if (!me.admin) {
        $('nav-pending-dot').classList.add('is-hidden');
        return;
      }

      adminData = await api('admin');
      renderAccounts();
      renderAdminTabs();
      switchSubtab(currentSubtab);
    }

    load().catch(e => msg(e.message, true));
  </script>
</body>
</html>`;
