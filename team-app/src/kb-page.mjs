export const kbPage = String.raw`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>知识库工作台 · SHARED KNOWLEDGE</title>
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
      --shadow-md: 0 12px 36px rgba(24, 58, 41, 0.09);
      --radius-lg: 18px;
      --radius-md: 12px;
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
    .is-hidden { display: none !important; }

    .app-shell {
      max-width: 1340px;
      margin: 0 auto;
      padding: 20px 24px 48px;
    }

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
      margin-bottom: 18px;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 700;
      font-size: 13px;
      letter-spacing: 1.5px;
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
      text-decoration: none;
      font-size: 13px;
      font-weight: 600;
      color: var(--muted);
      padding: 6px 12px;
      border-radius: 8px;
    }
    .top-nav a.current {
      background: var(--primary-soft);
      color: var(--primary);
    }
    .top-nav a:hover { background: var(--surface-soft); color: var(--ink); }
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
    }

    .gate-card {
      max-width: 560px;
      margin: 48px auto;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      padding: 32px;
      box-shadow: var(--shadow-sm);
    }
    .gate-card h1 { margin: 0 0 10px; font-size: 22px; color: var(--ink-strong); }
    .gate-card p { margin: 0 0 18px; color: var(--muted); }

    .workspace {
      display: grid;
      grid-template-columns: 270px minmax(0, 1fr);
      gap: 18px;
      align-items: start;
    }

    .sidebar {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      padding: 16px;
      box-shadow: var(--shadow-sm);
    }
    .sidebar-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 12px;
    }
    .sidebar-title {
      font-size: 12px;
      font-weight: 700;
      color: var(--muted);
      letter-spacing: 0.6px;
    }
    .scope-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 440px;
      overflow-y: auto;
    }
    .scope-item {
      width: 100%;
      text-align: left;
      background: transparent;
      border: 1px solid transparent;
      border-radius: 11px;
      padding: 10px 12px;
      cursor: pointer;
      transition: all 0.14s;
      display: flex;
      flex-direction: column;
      gap: 4px;
      color: var(--ink);
    }
    .scope-item:hover { background: var(--surface-soft); border-color: var(--border); }
    .scope-item.active { background: var(--primary-soft); border-color: #b7d2c3; }
    .scope-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .scope-name {
      font-size: 13px;
      font-weight: 600;
      color: var(--ink-strong);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .scope-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: var(--muted);
    }
    .sidebar-foot {
      margin-top: 14px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      font-size: 12px;
      color: var(--muted);
    }
    .sidebar-foot .btn-primary { width: 100%; margin-bottom: 10px; }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 6px;
      white-space: nowrap;
    }
    .badge-write { background: #dff0e6; color: #1b4d3c; }
    .badge-read { background: #edf1ef; color: #5b6d66; }
    .badge-sync { background: #e8f5ee; color: #1d5c45; }
    .badge-updating { background: var(--amber-bg); color: var(--amber-ink); border: 1px solid var(--amber-border); }

    .main-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      box-shadow: var(--shadow-sm);
      overflow: hidden;
      min-height: 640px;
      display: flex;
      flex-direction: column;
    }
    .main-head {
      padding: 18px 22px 0;
      border-bottom: 1px solid var(--border);
      background: linear-gradient(180deg, #fafcfa 0%, #ffffff 100%);
    }
    .scope-banner {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .scope-banner h1 {
      margin: 0 0 4px;
      font-size: 20px;
      letter-spacing: -0.3px;
      color: var(--ink-strong);
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .scope-desc { margin: 0; font-size: 12px; color: var(--muted); }
    .head-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }

    .main-tabs { display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap; }
    .tab-btn {
      border: 0;
      background: transparent;
      color: var(--muted);
      font: inherit;
      font-size: 14px;
      font-weight: 600;
      padding: 10px 16px 12px;
      border-bottom: 2.5px solid transparent;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 7px;
    }
    .tab-btn:hover { color: var(--ink); }
    .tab-btn.active { color: var(--primary); border-bottom-color: var(--primary); }
    .tab-count {
      font-size: 11px;
      font-weight: 700;
      background: var(--surface-tint);
      color: var(--primary);
      padding: 1px 7px;
      border-radius: 999px;
    }

    .btn {
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      padding: 8px 14px;
      border-radius: 9px;
      border: 1px solid var(--border-strong);
      background: #ffffff;
      color: var(--primary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      text-decoration: none;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .btn:hover { background: var(--surface-soft); }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-primary { background: var(--primary); color: #ffffff; border-color: var(--primary); }
    .btn-primary:hover { background: var(--primary-hover); border-color: var(--primary-hover); }
    .btn-sm { padding: 5px 10px; font-size: 12px; border-radius: 7px; }
    .btn-danger { color: var(--danger-ink); border-color: var(--danger-border); background: var(--danger-bg); }
    .btn-danger:hover { background: #fee2e2; }

    .toast-bar {
      margin: 14px 22px 0;
      padding: 11px 16px;
      border-radius: 10px;
      background: #e7f3ec;
      border: 1px solid #b6d6c3;
      color: #164434;
      font-size: 13px;
      font-weight: 500;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .toast-bar.error {
      background: var(--danger-bg);
      border-color: var(--danger-border);
      color: var(--danger-ink);
    }

    .panel-body { padding: 18px 22px 24px; flex: 1; }
    .toolbar {
      display: flex;
      gap: 10px;
      align-items: center;
      margin-bottom: 16px;
      flex-wrap: wrap;
    }
    .search-box { flex: 1; min-width: 240px; position: relative; }
    .search-box input {
      width: 100%;
      padding: 9px 14px 9px 34px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      font: inherit;
      background: #ffffff;
      color: var(--ink);
    }
    .search-box input:focus {
      outline: 0;
      border-color: var(--primary);
      box-shadow: 0 0 0 3px rgba(35, 90, 71, 0.12);
    }
    .search-icon {
      position: absolute;
      left: 12px;
      top: 50%;
      transform: translateY(-50%);
      color: var(--muted);
      font-size: 14px;
      pointer-events: none;
    }
    .split-view {
      display: grid;
      grid-template-columns: 360px minmax(0, 1fr);
      gap: 16px;
      min-height: 490px;
    }
    .doc-list {
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      background: var(--surface-soft);
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 580px;
      overflow-y: auto;
    }
    .doc-item {
      background: #ffffff;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 13px;
      cursor: pointer;
      text-align: left;
      width: 100%;
      color: var(--ink);
    }
    .doc-item:hover { border-color: #9ec0ae; }
    .doc-item.active {
      border-color: var(--primary);
      box-shadow: 0 0 0 2px rgba(35, 90, 71, 0.12);
      background: #f9fcf9;
    }
    .doc-item-title {
      font-size: 13.5px;
      font-weight: 700;
      color: var(--ink-strong);
      margin-bottom: 5px;
      line-height: 1.4;
      overflow-wrap: anywhere;
    }
    .doc-item-snippet {
      font-size: 12px;
      color: var(--muted);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      margin-bottom: 8px;
      overflow-wrap: anywhere;
    }
    .doc-item-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: var(--muted);
      gap: 8px;
      flex-wrap: wrap;
    }

    .doc-reader {
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      background: #ffffff;
      padding: 20px 22px;
      display: flex;
      flex-direction: column;
      max-height: 580px;
      overflow-y: auto;
    }
    .reader-head {
      padding-bottom: 14px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 16px;
    }
    .reader-head h2 {
      margin: 0 0 8px;
      font-size: 18px;
      color: var(--ink-strong);
      line-height: 1.35;
      overflow-wrap: anywhere;
    }
    .reader-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      font-size: 12px;
      color: var(--muted);
      align-items: center;
    }
    .reader-actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; align-items: center; }

    .md-body { font-size: 14px; line-height: 1.75; color: #213a33; overflow-wrap: anywhere; }
    .md-body h1, .md-body h2, .md-body h3, .md-body h4 { margin: 16px 0 8px; color: var(--ink-strong); }
    .md-body h1 { font-size: 18px; }
    .md-body h2 { font-size: 16px; }
    .md-body h3 { font-size: 15px; }
    .md-body p { margin: 0 0 10px; }
    .md-body ul { margin: 0 0 12px; padding-left: 20px; }
    .md-body li { margin-bottom: 5px; }
    .md-body blockquote {
      margin: 8px 0 12px;
      padding: 8px 12px;
      background: #f4f8f5;
      border-left: 3px solid var(--primary);
      border-radius: 6px;
      font-size: 12.5px;
      color: #4f665d;
    }
    .md-body pre {
      background: #f4f7f5;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      overflow-x: auto;
      font-size: 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .md-body table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.5px;
      margin: 10px 0 14px;
      display: block;
      overflow-x: auto;
    }
    .md-body th, .md-body td {
      border: 1px solid var(--border);
      padding: 7px 10px;
      text-align: left;
      white-space: nowrap;
    }
    .md-body th { background: var(--surface-soft); font-weight: 600; }

    .wiki-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      background: #f4f9f6;
      border: 1px solid #d0e2d7;
      border-radius: 11px;
      padding: 12px 16px;
      margin-bottom: 16px;
      flex-wrap: wrap;
    }
    .wiki-fact-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .wiki-fact {
      background: var(--surface-soft);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
      line-height: 1.65;
      overflow-wrap: anywhere;
    }
    .cite-btn {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      margin-left: 6px;
      padding: 1px 7px;
      border-radius: 6px;
      border: 1px solid #b6d2c3;
      background: #e9f4ee;
      color: #194d3b;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .cite-btn:hover { background: #d4e9dd; }
    .cite-drawer {
      margin-top: 10px;
      padding: 11px 13px;
      background: #ffffff;
      border: 1px solid #c4dacd;
      border-left: 3.5px solid var(--primary);
      border-radius: 8px;
      font-size: 12.5px;
    }
    .cite-drawer-head {
      display: flex;
      justify-content: space-between;
      color: var(--muted);
      font-size: 11.5px;
      margin-bottom: 6px;
      flex-wrap: wrap;
      gap: 6px;
    }

    .ingest-grid {
      display: grid;
      grid-template-columns: 1.05fr 0.95fr;
      gap: 18px;
      align-items: start;
    }
    .ingest-box {
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      padding: 18px;
      background: #ffffff;
    }
    .sub-tabs {
      display: inline-flex;
      background: var(--surface-soft);
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 3px;
      margin-bottom: 16px;
      gap: 4px;
    }
    .sub-tab-btn {
      border: 0;
      background: transparent;
      color: var(--muted);
      font: inherit;
      font-size: 12.5px;
      font-weight: 600;
      padding: 6px 14px;
      border-radius: 7px;
      cursor: pointer;
    }
    .sub-tab-btn.active {
      background: #ffffff;
      color: var(--primary);
      box-shadow: 0 1px 4px rgba(24,58,41,0.08);
    }
    .dropzone {
      border: 2px dashed #adc6b8;
      border-radius: 14px;
      background: #f7fbf8;
      padding: 28px 20px;
      text-align: center;
      cursor: pointer;
      margin-bottom: 14px;
    }
    .dropzone:hover, .dropzone.dragover { border-color: var(--primary); background: #edf6f0; }
    .drop-icon {
      width: 44px;
      height: 44px;
      margin: 0 auto 10px;
      border-radius: 12px;
      background: var(--primary-soft);
      color: var(--primary);
      display: grid;
      place-items: center;
      font-size: 20px;
      font-weight: 700;
    }
    .drop-title { font-size: 15px; font-weight: 700; color: var(--ink-strong); margin-bottom: 4px; }
    .drop-sub { font-size: 12px; color: var(--muted); margin-bottom: 12px; }
    .format-pills { display: flex; justify-content: center; gap: 6px; flex-wrap: wrap; }
    .format-pill {
      font-size: 11px;
      font-weight: 600;
      background: #ffffff;
      border: 1px solid var(--border);
      color: var(--ink);
      padding: 2px 8px;
      border-radius: 6px;
    }
    .field-group { margin-bottom: 14px; }
    .field-group label { display: block; font-size: 12.5px; font-weight: 600; margin-bottom: 6px; color: var(--ink-strong); }
    .field-group input, .field-group select, .field-group textarea {
      width: 100%;
      padding: 9px 12px;
      border: 1px solid var(--border-strong);
      border-radius: 9px;
      font: inherit;
      color: var(--ink);
      background: #ffffff;
    }
    .field-group textarea { min-height: 170px; resize: vertical; }
    .field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }

    .preview-card {
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      background: var(--surface-soft);
      padding: 16px;
    }
    .preview-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 10px;
      gap: 8px;
      flex-wrap: wrap;
    }
    .chunk-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
    .chunk-tab-btn { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .context-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      background: #ffffff;
      border: 1px solid #cfe0d6;
      border-radius: 9px;
      padding: 8px 11px;
      margin-bottom: 10px;
      font-size: 12px;
      color: var(--ink);
    }
    .context-label {
      font-size: 11px;
      font-weight: 700;
      color: var(--primary);
      background: var(--primary-soft);
      padding: 2px 7px;
      border-radius: 6px;
      white-space: nowrap;
    }
    .context-crumb {
      font-weight: 600;
      color: var(--ink-strong);
      overflow-wrap: anywhere;
    }
    .context-sep { color: #8aa397; font-size: 12px; }
    .context-pill {
      font-size: 11px;
      font-weight: 600;
      background: var(--surface-tint);
      color: var(--ink);
      padding: 2px 7px;
      border-radius: 6px;
      white-space: nowrap;
    }
    .preview-pre {
      background: #ffffff;
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 12px 14px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      line-height: 1.65;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      max-height: 300px;
      overflow-y: auto;
      color: #213a33;
      margin: 0 0 12px;
    }
    .notice-box {
      background: #edf6f0;
      border: 1px solid #bfd8c9;
      border-radius: 9px;
      padding: 10px 12px;
      font-size: 12px;
      color: #1c4c3b;
      margin-bottom: 12px;
    }
    .notice-box.warn {
      background: var(--amber-bg);
      border-color: var(--amber-border);
      color: var(--amber-ink);
    }

    .modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 60;
      background: rgba(16, 42, 37, 0.45);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .modal-card {
      width: 100%;
      max-width: 640px;
      max-height: 85vh;
      overflow-y: auto;
      background: #ffffff;
      border-radius: 16px;
      border: 1px solid var(--border);
      box-shadow: var(--shadow-md);
      padding: 22px 24px;
    }
    .modal-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 14px;
      gap: 12px;
    }
    .modal-head h3 { margin: 0; font-size: 17px; color: var(--ink-strong); }
    .rev-item {
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 11px 13px;
      margin-bottom: 10px;
      background: var(--surface-soft);
      font-size: 13px;
    }

    @media (max-width: 1060px) {
      .workspace { grid-template-columns: 1fr; }
      .split-view { grid-template-columns: 1fr; }
      .ingest-grid { grid-template-columns: 1fr; }
      .field-row { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div class="app-shell">
    <header class="topbar">
      <a href="/kb" class="brand">
        <span class="brand-mark">知</span>
        <span>SHARED KNOWLEDGE</span>
        <span class="brand-sub">知识库工作台</span>
      </a>
      <nav class="top-nav" aria-label="页面导航">
        <a href="/kb" class="current">知识库</a>
        <a href="/account">账号与审批</a>
        <a href="/organization">组织与接入</a>
        <a href="/approvals">入职审核</a>
      </nav>
      <div id="user-pill" class="user-pill is-hidden">
        <span id="user-avatar" class="avatar">员</span>
        <span id="user-name">未登录</span>
      </div>
    </header>

    <!-- 未登录或无权限门禁 -->
    <section id="gate-view" class="gate-card is-hidden">
      <h1 id="gate-title">请先登录员工账号</h1>
      <p id="gate-desc">知识库仅供公司内部获准员工使用。登录后可浏览已授权范围的文档、Wiki 整理稿，以及上传新文件。</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <a href="/account" class="btn btn-primary">前往登录 / 账号页 →</a>
        <a href="/join" class="btn">凭邀请链接申请加入</a>
      </div>
    </section>

    <!-- 主工作台 -->
    <div id="workspace-view" class="workspace is-hidden">
      <aside class="sidebar">
        <div class="sidebar-header">
          <span class="sidebar-title">我可访问的知识范围</span>
          <span class="badge badge-sync" id="scope-count-badge">0 个范围</span>
        </div>
        <div id="scope-list" class="scope-list"></div>
        <div class="sidebar-foot">
          <button type="button" id="quick-upload-btn" class="btn btn-primary">+ 塞入新知识 / 上传文件</button>
          <div>仅展示当前账号获准访问的范围；写入后自动触发后台生效整理与 Wiki 更新。</div>
        </div>
      </aside>

      <main class="main-card">
        <div class="main-head">
          <div class="scope-banner">
            <div>
              <h1>
                <span id="active-scope-title">加载中…</span>
                <span id="active-scope-role" class="badge badge-read">只读</span>
                <span id="active-scope-status" class="badge badge-sync">● 状态加载中</span>
              </h1>
              <p class="scope-desc" id="active-scope-desc">所有读写请求均实时校验当前员工与范围权限。</p>
            </div>
            <div class="head-actions">
              <button type="button" id="jump-ingest-btn" class="btn btn-primary btn-sm">↑ 上传文件 / 录入</button>
              <button type="button" id="refresh-scope-btn" class="btn btn-sm">刷新</button>
            </div>
          </div>

          <div class="main-tabs" role="tablist" aria-label="知识库视图">
            <button type="button" id="tab-btn-docs" class="tab-btn active" data-tab="docs">
              原始文档 <span class="tab-count" id="count-docs">0</span>
            </button>
            <button type="button" id="tab-btn-wiki" class="tab-btn" data-tab="wiki">
              Wiki 整理稿 <span class="tab-count" id="count-wiki">0</span>
            </button>
            <button type="button" id="tab-btn-ingest" class="tab-btn" data-tab="ingest">
              塞入新知识（文件 / 文本）
            </button>
          </div>
        </div>

        <div id="toast-bar" class="toast-bar is-hidden" role="status" aria-live="polite">
          <span id="toast-text"></span>
          <button type="button" id="toast-close-btn" class="btn btn-sm">关闭</button>
        </div>

        <!-- TAB 1：原始文档 -->
        <section id="panel-docs" class="panel-body">
          <div class="toolbar">
            <form id="doc-search-form" class="search-box" style="display:flex;gap:8px;align-items:center">
              <span class="search-icon">⌕</span>
              <input id="doc-search-input" type="search" placeholder="输入关键词回车搜索当前范围文档…" />
              <button type="submit" class="btn btn-sm">搜索</button>
            </form>
            <button type="button" id="doc-search-clear" class="btn btn-sm is-hidden">返回全部文档</button>
            <span id="doc-search-meta" style="font-size:12px;color:var(--muted)">按最新录入倒序</span>
          </div>

          <div class="split-view">
            <div>
              <div id="doc-list" class="doc-list"></div>
              <div style="margin-top:10px;text-align:center">
                <button type="button" id="load-more-docs-btn" class="btn btn-sm is-hidden">加载更多文档</button>
              </div>
            </div>
            <div id="doc-reader" class="doc-reader"></div>
          </div>
        </section>

        <!-- TAB 2：Wiki 整理稿 -->
        <section id="panel-wiki" class="panel-body is-hidden">
          <div class="wiki-banner">
            <div>
              <strong style="color:var(--ink-strong)">Wiki 自动整理文档</strong>
              <div id="wiki-banner-sub" style="font-size:12px;color:var(--muted)">
                按主题归并当前范围的有效知识；点击每条后的 <code>[^短ID]</code> 脚标可直接展开对应原始文档。
              </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              <span id="wiki-sync-pill" class="badge badge-sync">加载中…</span>
              <button type="button" id="wiki-refresh-btn" class="btn btn-sm">刷新 Wiki</button>
            </div>
          </div>

          <div class="toolbar">
            <div class="search-box">
              <span class="search-icon">⌕</span>
              <input id="wiki-filter-input" type="search" placeholder="筛选当前范围的 Wiki 主题或事实关键词…" />
            </div>
            <span id="wiki-filter-meta" style="font-size:12px;color:var(--muted)"></span>
          </div>

          <div class="split-view">
            <div id="wiki-list" class="doc-list"></div>
            <div id="wiki-reader" class="doc-reader"></div>
          </div>
        </section>

        <!-- TAB 3：塞入新知识（文件 / 文本） -->
        <section id="panel-ingest" class="panel-body is-hidden">
          <div id="readonly-warning" class="notice-box warn is-hidden">
            当前浏览范围你只有「只读」权限。下方已自动切到你有写入权限的范围；若没有任何可写范围，请联系负责人授权。
          </div>

          <div class="ingest-grid">
            <div class="ingest-box">
              <div class="sub-tabs" role="tablist">
                <button type="button" id="ingest-mode-file" class="sub-tab-btn active">上传文件入库</button>
                <button type="button" id="ingest-mode-text" class="sub-tab-btn">直接写 / 粘贴文字</button>
              </div>

              <div id="ingest-file-box">
                <div id="dropzone" class="dropzone" tabindex="0">
                  <div class="drop-icon">↑</div>
                  <div class="drop-title">拖拽文件到这里，或点击选择本地文件</div>
                  <div class="drop-sub">单文件最大 10 MB · 服务端本地提取为 Markdown（不外发第三方）</div>
                  <div class="format-pills">
                    <span class="format-pill">.md</span>
                    <span class="format-pill">.txt</span>
                    <span class="format-pill">.csv</span>
                    <span class="format-pill">.docx</span>
                    <span class="format-pill">.xlsx</span>
                    <span class="format-pill">.pdf (文字版)</span>
                  </div>
                  <input id="file-input" type="file" accept=".md,.markdown,.txt,.csv,.docx,.xlsx,.pdf" class="is-hidden" />
                </div>
                <div class="field-row">
                  <div class="field-group">
                    <label for="file-title-input">自定义标题（可选）</label>
                    <input id="file-title-input" type="text" maxlength="120" placeholder="留空则使用文件名" />
                  </div>
                  <div class="field-group">
                    <label for="file-topic-input">业务主题（可选）</label>
                    <input id="file-topic-input" type="text" maxlength="80" placeholder="如：冷链SOP、报价" />
                  </div>
                </div>
              </div>

              <div id="ingest-text-box" class="is-hidden">
                <div class="field-row">
                  <div class="field-group">
                    <label for="manual-title-input">文档标题（可选）</label>
                    <input id="manual-title-input" type="text" maxlength="120" placeholder="如：一店节假日排班" />
                  </div>
                  <div class="field-group">
                    <label for="manual-topic-input">业务主题（可选）</label>
                    <input id="manual-topic-input" type="text" maxlength="80" placeholder="如：排班规范、复盘" />
                  </div>
                </div>
                <div class="field-group">
                  <label for="manual-body-input">知识正文（支持 Markdown；超过 19,000 字将按章节自动分段）</label>
                  <textarea id="manual-body-input" placeholder="粘贴会议纪要、SOP 更新、运营复盘或业务规则…"></textarea>
                </div>
              </div>

              <div class="field-row">
                <div class="field-group">
                  <label for="ingest-scope-select">写入目标范围</label>
                  <select id="ingest-scope-select"></select>
                </div>
                <div class="field-group">
                  <label for="ingest-date-input">业务发生日期（可选）</label>
                  <input id="ingest-date-input" type="date" />
                </div>
              </div>

              <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:6px">
                <button type="button" id="ingest-reset-btn" class="btn">清空</button>
                <button type="button" id="ingest-submit-btn" class="btn btn-primary">确认存入知识库</button>
              </div>
            </div>

            <div class="preview-card">
              <div class="preview-head">
                <strong style="font-size:13.5px;color:var(--ink-strong)">入库前预览</strong>
                <span id="preview-badge" class="badge badge-read">等待选择文件或输入</span>
              </div>
              <div id="chunk-notice" class="notice-box is-hidden"></div>
              <div id="chunk-tabs" class="chunk-tabs is-hidden"></div>
              <div id="chunk-context-bar" class="context-bar is-hidden"></div>
              <pre id="ingest-preview" class="preview-pre">选择左侧文件或填写文字后，这里会展示即将写入知识库的正文与分段计划。</pre>
              <div style="font-size:12px;color:var(--muted);line-height:1.6">
                <strong>说明：</strong><br />
                1. 每次提交使用独立幂等键，重试不会造成重复入库；<br />
                2. 超长文件自动按章节层级切分，每节保留文档名、章节路径与必要的上文锚点；<br />
                3. 存入后若服务启用了生效知识模式，后台会自动更新「Wiki 整理稿」。
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  </div>

  <!-- 修订历史弹窗 -->
  <div id="history-modal" class="modal-backdrop is-hidden" role="dialog" aria-modal="true">
    <div class="modal-card">
      <div class="modal-head">
        <h3 id="history-modal-title">修订历史</h3>
        <button type="button" id="close-history-btn" class="btn btn-sm">关闭</button>
      </div>
      <div id="history-list"></div>
    </div>
  </div>

  <!-- 更正记录弹窗 -->
  <div id="correct-modal" class="modal-backdrop is-hidden" role="dialog" aria-modal="true">
    <div class="modal-card">
      <div class="modal-head">
        <h3 id="correct-modal-title">更正文档内容</h3>
        <button type="button" id="close-correct-btn" class="btn btn-sm">关闭</button>
      </div>
      <form id="correct-form">
        <div class="field-group">
          <label for="correct-date">业务发生日期</label>
          <input id="correct-date" type="date" />
        </div>
        <div class="field-group">
          <label for="correct-text">更正后正文（1—20,000 字符）</label>
          <textarea id="correct-text" style="min-height:240px" required></textarea>
        </div>
        <div style="display:flex;gap:10px;justify-content:flex-end">
          <button type="button" id="cancel-correct-btn" class="btn">取消</button>
          <button type="submit" id="save-correct-btn" class="btn btn-primary">保存新版本</button>
        </div>
      </form>
    </div>
  </div>

  <script>
    const $ = id => document.getElementById(id);
    const MAX_FILE_BYTES = 10 * 1024 * 1024;
    const state = {
      user: null,
      scopes: [],
      activeScopeId: null,
      activeTab: 'docs',
      docs: [],
      nextAfter: null,
      searchQuery: '',
      searchMode: false,
      selectedDoc: null,
      wikiData: null,
      wikiFilter: '',
      selectedWikiIdx: 0,
      openCitations: new Set(),
      statusInfo: null,
      ingestMode: 'file',
      selectedFile: null,
      parseSeq: 0,
      parsedFile: null,
      previewChunkIdx: 0,
      draftKey: '',
      wikiPollTimer: null,
    };

    function newIdempotencyKey() {
      if (crypto?.randomUUID) return 'webkb-' + crypto.randomUUID();
      return 'webkb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    }

    function fmtTime(iso) {
      if (!iso) return '—';
      const d = new Date(iso);
      if (Number.isNaN(d.valueOf())) return String(iso);
      return d.toLocaleString('zh-CN', {hour12: false});
    }

    function fmtDate(iso) {
      if (!iso) return '—';
      return String(iso).slice(0, 10);
    }

    function docTitleOf(record) {
      const lines = String(record?.text || '').split('\n');
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('<!--')) continue;
        return line.replace(/^#+\s*/, '').slice(0, 90);
      }
      return '未命名记录';
    }

    function showToast(text, isError = false) {
      $('toast-text').textContent = text;
      $('toast-bar').classList.toggle('error', Boolean(isError));
      $('toast-bar').classList.remove('is-hidden');
    }

    function hideToast() {
      $('toast-bar').classList.add('is-hidden');
    }

    async function api(path, {method = 'GET', body} = {}) {
      const res = await fetch('/api/v1/' + path, {
        method,
        headers: body !== undefined ? {'Content-Type': 'application/json'} : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data.error || ('请求失败 (' + res.status + ')'));
        err.status = res.status;
        throw err;
      }
      return data;
    }

    function currentScope() {
      return state.scopes.find(s => s.id === state.activeScopeId) || null;
    }

    function clearWikiPoll() {
      if (state.wikiPollTimer) {
        clearInterval(state.wikiPollTimer);
        state.wikiPollTimer = null;
      }
    }

    function renderSafeMarkdown(container, rawText) {
      container.replaceChildren();
      const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
      let i = 0;
      while (i < lines.length) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed) { i++; continue; }

        const fence = String.fromCharCode(96, 96, 96);
        if (trimmed.startsWith(fence)) {
          i++;
          const codeLines = [];
          while (i < lines.length && !lines[i].trim().startsWith(fence)) {
            codeLines.push(lines[i]);
            i++;
          }
          if (i < lines.length) i++;
          const pre = document.createElement('pre');
          pre.textContent = codeLines.join('\n');
          container.appendChild(pre);
          continue;
        }

        const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
        if (heading) {
          const el = document.createElement('h' + Math.min(4, heading[1].length));
          el.textContent = heading[2];
          container.appendChild(el);
          i++;
          continue;
        }

        if (trimmed.startsWith('>')) {
          const bqLines = [];
          while (i < lines.length && lines[i].trim().startsWith('>')) {
            bqLines.push(lines[i].trim().replace(/^>\s?/, ''));
            i++;
          }
          const bq = document.createElement('blockquote');
          bq.textContent = bqLines.join('\n');
          container.appendChild(bq);
          continue;
        }

        if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|?$/.test(lines[i + 1].trim())) {
          const parseRow = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
          const headers = parseRow(lines[i]);
          i += 2;
          const bodyRows = [];
          while (i < lines.length && lines[i].trim().startsWith('|')) {
            bodyRows.push(parseRow(lines[i]));
            i++;
          }
          const table = document.createElement('table');
          const thead = document.createElement('thead');
          const htr = document.createElement('tr');
          headers.forEach(h => { const th = document.createElement('th'); th.textContent = h; htr.appendChild(th); });
          thead.appendChild(htr);
          table.appendChild(thead);
          const tbody = document.createElement('tbody');
          bodyRows.forEach(r => {
            const tr = document.createElement('tr');
            headers.forEach((_, idx) => { const td = document.createElement('td'); td.textContent = r[idx] ?? ''; tr.appendChild(td); });
            tbody.appendChild(tr);
          });
          table.appendChild(tbody);
          container.appendChild(table);
          continue;
        }

        if (/^[-*]\s+/.test(trimmed)) {
          const ul = document.createElement('ul');
          while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
            const li = document.createElement('li');
            li.textContent = lines[i].trim().replace(/^[-*]\s+/, '');
            ul.appendChild(li);
            i++;
          }
          container.appendChild(ul);
          continue;
        }

        const p = document.createElement('p');
        p.textContent = trimmed;
        container.appendChild(p);
        i++;
      }
    }

    function renderSidebar() {
      const box = $('scope-list');
      box.replaceChildren();
      $('scope-count-badge').textContent = state.scopes.length + ' 个范围';
      for (const s of state.scopes) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'scope-item' + (s.id === state.activeScopeId ? ' active' : '');
        btn.setAttribute('data-scope-id', s.id);

        const row = document.createElement('div');
        row.className = 'scope-row';
        const name = document.createElement('span');
        name.className = 'scope-name';
        name.textContent = s.name;
        const badge = document.createElement('span');
        badge.className = 'badge ' + (s.role === 'writer' ? 'badge-write' : 'badge-read');
        badge.textContent = s.role === 'writer' ? '可写' : '只读';
        row.append(name, badge);

        const meta = document.createElement('div');
        meta.className = 'scope-meta';
        const lvl = document.createElement('span');
        lvl.textContent = s.level === 'executive' ? '负责人级' : s.level === 'management' ? '管理层' : s.level === 'staff' ? '员工协作' : '独立范围';
        const shortId = document.createElement('span');
        shortId.textContent = s.id.slice(0, 8);
        meta.append(lvl, shortId);

        btn.append(row, meta);
        btn.onclick = () => selectScope(s.id);
        box.appendChild(btn);
      }
    }

    function renderHeader() {
      const scope = currentScope();
      if (!scope) return;
      $('active-scope-title').textContent = scope.name;
      const roleEl = $('active-scope-role');
      roleEl.textContent = scope.role === 'writer' ? '可读写' : '仅只读';
      roleEl.className = 'badge ' + (scope.role === 'writer' ? 'badge-write' : 'badge-read');

      const st = state.statusInfo;
      const stEl = $('active-scope-status');
      if (st?.updating) {
        stEl.textContent = '◐ 正在后台整理新记录…';
        stEl.className = 'badge badge-updating';
      } else if (st?.mode === 'current') {
        stEl.textContent = '● 生效知识 + Wiki 已就绪';
        stEl.className = 'badge badge-sync';
      } else if (st?.mode === 'backfill') {
        stEl.textContent = '◐ 历史回填模式';
        stEl.className = 'badge badge-updating';
      } else {
        stEl.textContent = '● 标准模式';
        stEl.className = 'badge badge-read';
      }

      $('count-docs').textContent = String(state.docs.length) + (state.nextAfter ? '+' : '');
      $('count-wiki').textContent = String(state.wikiData?.pages?.length ?? 0);
    }

    function renderDocsListAndReader() {
      const scope = currentScope();
      $('doc-search-clear').classList.toggle('is-hidden', !state.searchMode);
      $('doc-search-meta').textContent = state.searchMode
        ? '关键词「' + state.searchQuery + '」命中 ' + state.docs.length + ' 条（非穷尽）'
        : '已加载 ' + state.docs.length + ' 条有效记录 · 按最新录入倒序';
      $('load-more-docs-btn').classList.toggle('is-hidden', state.searchMode || !state.nextAfter);

      const listEl = $('doc-list');
      listEl.replaceChildren();
      if (!state.docs.length) {
        const empty = document.createElement('div');
        empty.style.cssText = 'padding:28px 14px;text-align:center;color:var(--muted)';
        empty.textContent = state.searchMode ? '当前范围未检索到匹配记录' : '当前范围还没有记录，点上方「塞入新知识」上传第一份文档';
        listEl.appendChild(empty);
        const reader = $('doc-reader');
        reader.replaceChildren();
        const rEmpty = document.createElement('div');
        rEmpty.style.cssText = 'padding:40px 20px;text-align:center;color:var(--muted)';
        rEmpty.textContent = '选择左侧文档以阅读完整正文';
        reader.appendChild(rEmpty);
        return;
      }

      if (!state.selectedDoc || !state.docs.some(d => d.id === state.selectedDoc.id)) {
        state.selectedDoc = state.docs[0];
      }

      for (const doc of state.docs) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'doc-item' + (doc.id === state.selectedDoc.id ? ' active' : '');
        item.setAttribute('data-doc-id', doc.id);

        const t = document.createElement('div');
        t.className = 'doc-item-title';
        t.textContent = docTitleOf(doc);

        const snip = document.createElement('div');
        snip.className = 'doc-item-snippet';
        const bodyLines = String(doc.text || '').split('\n').map(l => l.trim()).filter(Boolean);
        const titleLine = docTitleOf(doc);
        const snipSource = bodyLines.length > 1 && bodyLines[0].replace(/^#+\s*/, '').slice(0, 90) === titleLine
          ? bodyLines.slice(1).join(' ')
          : bodyLines.join(' ');
        snip.textContent = snipSource.replace(/[#>*\x60]/g, '').replace(/\s+/g, ' ').trim().slice(0, 110);

        const foot = document.createElement('div');
        foot.className = 'doc-item-foot';
        const left = document.createElement('span');
        left.textContent = (doc.author || '成员') + ' · ' + fmtDate(doc.occurred_at);
        const ver = document.createElement('span');
        ver.className = 'badge badge-read';
        ver.textContent = 'v' + (doc.version ?? 1);
        foot.append(left, ver);

        item.append(t, snip, foot);
        item.onclick = () => {
          state.selectedDoc = doc;
          renderDocsListAndReader();
        };
        listEl.appendChild(item);
      }

      const doc = state.selectedDoc;
      const reader = $('doc-reader');
      reader.replaceChildren();

      const head = document.createElement('div');
      head.className = 'reader-head';
      const h2 = document.createElement('h2');
      h2.textContent = docTitleOf(doc);
      const meta = document.createElement('div');
      meta.className = 'reader-meta';
      [
        '作者：' + (doc.author || '成员'),
        '发生时间：' + fmtDate(doc.occurred_at),
        '录入时间：' + fmtTime(doc.recorded_at),
        'v' + (doc.version ?? 1),
        'ID: ' + doc.id.slice(0, 8),
      ].forEach((txt, idx) => {
        const s = document.createElement('span');
        if (idx >= 3) s.className = 'badge badge-read';
        s.textContent = txt;
        meta.appendChild(s);
      });

      const actions = document.createElement('div');
      actions.className = 'reader-actions';
      const histBtn = document.createElement('button');
      histBtn.type = 'button';
      histBtn.className = 'btn btn-sm';
      histBtn.textContent = '查看修订历史';
      histBtn.onclick = () => openHistoryModal(doc);
      actions.appendChild(histBtn);

      const isOwnerAuthor = state.user && doc.author_id === state.user.id && scope?.role === 'writer';
      if (isOwnerAuthor) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-sm';
        editBtn.textContent = '更正内容';
        editBtn.onclick = () => openCorrectModal(doc);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-sm btn-danger';
        delBtn.textContent = '撤回记录';
        delBtn.onclick = () => withdrawRecord(doc);
        actions.append(editBtn, delBtn);
      } else if (scope?.role !== 'writer') {
        const ro = document.createElement('span');
        ro.className = 'badge badge-read';
        ro.textContent = '当前范围仅只读';
        actions.appendChild(ro);
      }

      head.append(h2, meta, actions);
      const body = document.createElement('div');
      body.className = 'md-body';
      renderSafeMarkdown(body, doc.text);
      reader.append(head, body);
    }

    function renderWikiView() {
      const data = state.wikiData;
      const pill = $('wiki-sync-pill');
      const listEl = $('wiki-list');
      const reader = $('wiki-reader');
      listEl.replaceChildren();
      reader.replaceChildren();

      if (!data) {
        pill.textContent = '加载中…';
        pill.className = 'badge badge-read';
        return;
      }

      if (data.updating) {
        pill.textContent = '◐ 正在后台整理新记录…';
        pill.className = 'badge badge-updating';
      } else if (data.mode === 'current') {
        pill.textContent = '● 生效知识 Wiki（' + data.pages.length + ' 页）';
        pill.className = 'badge badge-sync';
      } else if (data.mode === 'compiled') {
        pill.textContent = data.stale ? '◐ 原文已变更，等待重编' : '● 已编译快照（' + data.pages.length + ' 页）';
        pill.className = 'badge ' + (data.stale ? 'badge-updating' : 'badge-sync');
      } else {
        pill.textContent = '未启用自动 Wiki';
        pill.className = 'badge badge-read';
      }

      const q = state.wikiFilter.trim().toLowerCase();
      const pages = (data.pages || []).filter(p => !q || (p.title + ' ' + p.text).toLowerCase().includes(q));
      $('wiki-filter-meta').textContent = pages.length
        ? '显示 ' + pages.length + ' / ' + data.pages.length + ' 个整理主题'
        : '';

      if (!pages.length) {
        const empty = document.createElement('div');
        empty.style.cssText = 'padding:28px 14px;text-align:center;color:var(--muted)';
        if (data.updating) {
          empty.textContent = '当前范围有新文档正在由后台整理，整理期间旧 Wiki 暂退展示，稍后会自动刷新。';
        } else if (data.mode === 'unavailable') {
          empty.textContent = '服务尚未开启生效知识模式（TEAM_CURRENT_KNOWLEDGE=1）或 Wiki 目录（TEAM_WIKI_DIR）。';
        } else if (q) {
          empty.textContent = '没有匹配的 Wiki 主题';
        } else {
          empty.textContent = '当前范围暂无已整理的 Wiki 页面；上传包含清晰事实的文档后会自动生成。';
        }
        listEl.appendChild(empty);
        const rEmpty = document.createElement('div');
        rEmpty.style.cssText = 'padding:40px 20px;text-align:center;color:var(--muted)';
        rEmpty.textContent = empty.textContent;
        reader.appendChild(rEmpty);
        return;
      }

      if (state.selectedWikiIdx >= pages.length) state.selectedWikiIdx = 0;

      pages.forEach((page, idx) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'doc-item' + (idx === state.selectedWikiIdx ? ' active' : '');
        item.setAttribute('data-wiki-idx', String(idx));

        const t = document.createElement('div');
        t.className = 'doc-item-title';
        t.textContent = page.title;

        const foot = document.createElement('div');
        foot.className = 'doc-item-foot';
        const linesCount = String(page.text || '').split('\n').filter(Boolean).length;
        const left = document.createElement('span');
        left.textContent = linesCount + ' 条整理内容';
        const right = document.createElement('span');
        right.textContent = (page.sources?.length || 0) + ' 份原文来源';
        foot.append(left, right);

        item.append(t, foot);
        item.onclick = () => {
          state.selectedWikiIdx = idx;
          state.openCitations.clear();
          renderWikiView();
        };
        listEl.appendChild(item);
      });

      const page = pages[state.selectedWikiIdx];
      const byShortId = new Map((page.sources || []).map(s => [s.short_id.toLowerCase(), s]));

      const head = document.createElement('div');
      head.className = 'reader-head';
      const h2 = document.createElement('h2');
      h2.textContent = page.title;
      const meta = document.createElement('div');
      meta.className = 'reader-meta';
      const m1 = document.createElement('span');
      m1.textContent = '关联原文：' + (page.sources?.length || 0) + ' 条';
      const m2 = document.createElement('span');
      m2.className = 'badge badge-sync';
      m2.textContent = data.mode === 'current' ? '生效知识自动覆盖' : '已校验快照';
      meta.append(m1, m2);
      head.append(h2, meta);
      reader.appendChild(head);

      const ul = document.createElement('ul');
      ul.className = 'wiki-fact-list';
      const factLines = String(page.text || '').split('\n').map(l => l.trim()).filter(Boolean);
      factLines.forEach((rawLine, fIdx) => {
        const li = document.createElement('li');
        li.className = 'wiki-fact';
        const cleaned = rawLine.replace(/^[-*]\s+/, '').replace(/\\([\\<>&\[\]\x60*_])/g, '$1');
        const citeIds = [...new Set([...cleaned.matchAll(/\[\^([a-z0-9]{8})\]/gi)].map(m => m[1].toLowerCase()))];
        const plain = cleaned.replace(/\s*\[\^[a-z0-9]{8}\]/gi, '').trim();

        const lineDiv = document.createElement('div');
        lineDiv.append(document.createTextNode(plain));
        citeIds.forEach(sid => {
          const citeKey = state.selectedWikiIdx + ':' + fIdx + ':' + sid;
          const isOpen = state.openCitations.has(citeKey);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cite-btn';
          btn.setAttribute('data-cite', citeKey);
          btn.textContent = '[^' + sid + '] ' + (isOpen ? '收起原文' : '溯源');
          btn.onclick = () => {
            if (state.openCitations.has(citeKey)) state.openCitations.delete(citeKey);
            else state.openCitations.add(citeKey);
            renderWikiView();
          };
          lineDiv.appendChild(btn);
        });
        li.appendChild(lineDiv);

        citeIds.forEach(sid => {
          const citeKey = state.selectedWikiIdx + ':' + fIdx + ':' + sid;
          const isOpen = state.openCitations.has(citeKey);
          const src = byShortId.get(sid);
          const drawer = document.createElement('div');
          drawer.className = 'cite-drawer' + (isOpen ? '' : ' is-hidden');
          if (src) {
            const dh = document.createElement('div');
            dh.className = 'cite-drawer-head';
            const left = document.createElement('strong');
            left.textContent = '来源：' + (src.author || '成员') + ' · ' + fmtDate(src.occurred_at) + ' · v' + src.version;
            const jump = document.createElement('button');
            jump.type = 'button';
            jump.className = 'btn btn-sm';
            jump.textContent = '查看完整原文 →';
            jump.onclick = () => jumpToRecord(src.id);
            dh.append(left, jump);

            const body = document.createElement('div');
            body.textContent = src.excerpt + (src.excerpt.length >= 260 ? '…' : '');
            drawer.append(dh, body);
          } else {
            drawer.textContent = '记录编号 ' + sid + '（可在原始文档页检索查看）';
          }
          li.appendChild(drawer);
        });

        ul.appendChild(li);
      });
      reader.appendChild(ul);
    }

    async function jumpToRecord(recordId) {
      const scope = currentScope();
      if (!scope) return;
      try {
        const res = await api('get-records', {method: 'POST', body: {scope_id: scope.id, ids: [recordId]}});
        const found = res.records?.[0];
        if (!found) {
          showToast('未找到该原始记录（可能已撤回或删除）', true);
          return;
        }
        if (!state.docs.some(d => d.id === found.id)) {
          state.docs.unshift(found);
        }
        state.selectedDoc = found;
        switchTab('docs');
      } catch (err) {
        showToast(err.message, true);
      }
    }

    function renderIngestView() {
      const scope = currentScope();
      const writable = state.scopes.filter(s => s.role === 'writer');
      const select = $('ingest-scope-select');
      const prev = select.value;
      select.replaceChildren();
      for (const s of writable) {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.name;
        select.appendChild(opt);
      }
      if (scope?.role === 'writer') {
        select.value = scope.id;
        $('readonly-warning').classList.add('is-hidden');
      } else {
        if (writable.some(s => s.id === prev)) select.value = prev;
        $('readonly-warning').classList.remove('is-hidden');
      }
      $('ingest-submit-btn').disabled = !writable.length;

      const isFile = state.ingestMode === 'file';
      $('ingest-file-box').classList.toggle('is-hidden', !isFile);
      $('ingest-text-box').classList.toggle('is-hidden', isFile);
      $('ingest-mode-file').classList.toggle('active', isFile);
      $('ingest-mode-text').classList.toggle('active', !isFile);
      renderIngestPreview();
    }

    function renderContextBar(chunk, fallbackMeta = null) {
      const bar = $('chunk-context-bar');
      bar.replaceChildren();
      const pathParts = Array.isArray(chunk?.heading_path) && chunk.heading_path.length
        ? chunk.heading_path
        : (chunk?.section_path ? chunk.section_path.split(/\s*>\s*/).filter(Boolean) : (fallbackMeta?.heading_path || []));
      const topic = chunk?.topic || fallbackMeta?.topic || '';
      const pageRange = chunk?.page_range || '';
      const hasOverlap = Boolean(chunk?.has_overlap);
      if (!pathParts.length && !topic && !pageRange && !hasOverlap) {
        bar.classList.add('is-hidden');
        return;
      }
      const label = document.createElement('span');
      label.className = 'context-label';
      label.textContent = '章节上下文';
      bar.appendChild(label);
      pathParts.forEach((seg, idx) => {
        if (idx > 0) {
          const sep = document.createElement('span');
          sep.className = 'context-sep';
          sep.textContent = '›';
          bar.appendChild(sep);
        }
        const crumb = document.createElement('span');
        crumb.className = 'context-crumb';
        crumb.textContent = seg;
        bar.appendChild(crumb);
      });
      if (topic) {
        const pill = document.createElement('span');
        pill.className = 'context-pill';
        pill.textContent = '主题：' + topic;
        bar.appendChild(pill);
      }
      if (pageRange) {
        const pill = document.createElement('span');
        pill.className = 'context-pill';
        pill.textContent = '第 ' + pageRange + ' 页';
        bar.appendChild(pill);
      }
      if (hasOverlap) {
        const pill = document.createElement('span');
        pill.className = 'context-pill';
        pill.textContent = '承接上文 ' + (chunk.overlap_chars || 0) + ' 字';
        bar.appendChild(pill);
      }
      bar.classList.remove('is-hidden');
    }

    function shortChunkLabel(chunk) {
      const leaf = Array.isArray(chunk?.heading_path) && chunk.heading_path.length > 1
        ? chunk.heading_path[chunk.heading_path.length - 1]
        : '';
      const trimmedLeaf = leaf.length > 9 ? leaf.slice(0, 8) + '…' : leaf;
      return '第 ' + chunk.index + '/' + chunk.total + ' 节' +
        (trimmedLeaf ? ' · ' + trimmedLeaf : '') +
        ' (' + chunk.char_count + '字)';
    }

    function renderIngestPreview() {
      const notice = $('chunk-notice');
      const tabs = $('chunk-tabs');
      tabs.replaceChildren();

      if (state.ingestMode === 'file') {
        const p = state.parsedFile;
        if (!p) {
          $('preview-badge').textContent = '等待选择文件';
          $('preview-badge').className = 'badge badge-read';
          notice.classList.add('is-hidden');
          tabs.classList.add('is-hidden');
          $('chunk-context-bar').classList.add('is-hidden');
          $('ingest-preview').textContent = '拖拽或选择左侧文件后，服务端会在本地提取 Markdown 内容并展示在这里，确认后再存入。';
          return;
        }
        $('preview-badge').textContent = p.filename + ' · ' + p.char_count + ' 字 / ' + p.chunk_count + ' 节';
        $('preview-badge').className = 'badge badge-write';
        if (p.warnings?.length) {
          notice.textContent = p.warnings.join('；');
          notice.classList.remove('is-hidden');
        } else {
          notice.classList.add('is-hidden');
        }
        if (p.chunks.length > 1) {
          tabs.classList.remove('is-hidden');
          p.chunks.forEach((c, idx) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'btn btn-sm chunk-tab-btn' + (idx === state.previewChunkIdx ? ' btn-primary' : '');
            b.textContent = shortChunkLabel(c);
            if (c.section_path) b.title = c.section_path;
            b.onclick = () => { state.previewChunkIdx = idx; renderIngestPreview(); };
            tabs.appendChild(b);
          });
        } else {
          tabs.classList.add('is-hidden');
        }
        const activeChunk = p.chunks[state.previewChunkIdx] || p.chunks[0];
        renderContextBar(activeChunk);
        $('ingest-preview').textContent = activeChunk?.text || '';
      } else {
        notice.classList.add('is-hidden');
        tabs.classList.add('is-hidden');
        const title = $('manual-title-input').value.trim();
        const topic = $('manual-topic-input').value.trim();
        const body = $('manual-body-input').value.trim();
        if (!body) {
          $('preview-badge').textContent = '等待输入正文';
          $('preview-badge').className = 'badge badge-read';
          $('chunk-context-bar').classList.add('is-hidden');
          $('ingest-preview').textContent = '在左侧粘贴或填写正文后，这里将同步展示最终写入格式。';
        } else {
          const estChunks = Math.max(1, Math.ceil(body.length / 18400));
          $('preview-badge').textContent = body.length + ' 字' + (estChunks > 1 ? ' · 预计分 ' + estChunks + ' 节' : '');
          $('preview-badge').className = 'badge badge-write';
          if (estChunks > 1) {
            notice.textContent = '正文超过单条上限，提交时服务端将自动按章节层级切分为约 ' + estChunks + ' 条关联记录，并注入上下文路径。';
            notice.classList.remove('is-hidden');
          }
          const headingLine = body.split('\n').map(l => l.trim()).find(l => /^#{1,6}\s+/.test(l));
          const previewPath = [];
          if (title) previewPath.push(title);
          if (headingLine) {
            const hText = headingLine.replace(/^#{1,6}\s+/, '').trim();
            if (hText && hText !== title) previewPath.push(hText);
          }
          renderContextBar(null, {heading_path: previewPath, topic});
          const headerParts = [];
          if (topic) headerParts.push('主题：' + topic);
          const metaBlock = headerParts.length ? '> ' + headerParts.join(' ｜ ') + '\n\n' : '';
          $('ingest-preview').textContent = (title && !body.startsWith('# ') ? '# ' + title + '\n\n' : '') + metaBlock + body;
        }
      }
    }

    async function handleLocalFile(file) {
      if (!file) return;
      if (file.size > MAX_FILE_BYTES) {
        showToast('文件超过 10 MB 限制，请拆分后上传', true);
        return;
      }
      const targetScopeId = $('ingest-scope-select').value;
      if (!targetScopeId) {
        showToast('当前账号没有可写入的知识范围', true);
        return;
      }
      state.selectedFile = file;
      const seq = ++state.parseSeq;
      $('preview-badge').textContent = '正在本地解析文件…';
      $('preview-badge').className = 'badge badge-updating';
      $('ingest-preview').textContent = '正在读取并提取 ' + file.name + ' …';

      try {
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('读取本地文件失败'));
          reader.readAsDataURL(file);
        });
        const title = $('file-title-input').value.trim();
        const topic = $('file-topic-input').value.trim();
        const parsed = await api('documents/parse', {
          method: 'POST',
          body: {
            scope_id: targetScopeId,
            filename: file.name,
            content_base64: base64,
            ...(title ? {title} : {}),
            ...(topic ? {topic} : {}),
          },
        });
        if (seq !== state.parseSeq) return;
        state.parsedFile = parsed;
        state.previewChunkIdx = 0;
        state.draftKey = newIdempotencyKey();
        hideToast();
        renderIngestPreview();
      } catch (err) {
        if (seq !== state.parseSeq) return;
        state.parsedFile = null;
        renderIngestPreview();
        showToast(err.message, true);
      }
    }

    async function submitIngest() {
      const targetScopeId = $('ingest-scope-select').value;
      if (!targetScopeId) {
        showToast('没有可写入的目标范围', true);
        return;
      }
      const occurredDate = $('ingest-date-input').value;
      const occurred_at = occurredDate ? occurredDate + 'T12:00:00.000Z' : undefined;
      if (!state.draftKey) state.draftKey = newIdempotencyKey();

      let payload;
      if (state.ingestMode === 'file') {
        if (!state.parsedFile?.chunks?.length) {
          showToast('请先选择并解析一个文件', true);
          return;
        }
        payload = {
          scope_id: targetScopeId,
          filename: state.parsedFile.filename,
          title: state.parsedFile.title,
          ...(state.parsedFile.topic ? {topic: state.parsedFile.topic} : {}),
          chunks: state.parsedFile.chunks.map(c => c.text),
          occurred_at,
          idempotency_key: state.draftKey,
        };
      } else {
        const text = $('manual-body-input').value.trim();
        if (!text) {
          showToast('请填写要存入的知识正文', true);
          return;
        }
        payload = {
          scope_id: targetScopeId,
          title: $('manual-title-input').value.trim() || undefined,
          topic: $('manual-topic-input').value.trim() || undefined,
          text,
          occurred_at,
          idempotency_key: state.draftKey,
        };
      }

      const btn = $('ingest-submit-btn');
      btn.disabled = true;
      btn.textContent = '正在写入…';
      try {
        const res = await api('documents/import', {method: 'POST', body: payload});
        state.selectedFile = null;
        state.parsedFile = null;
        state.previewChunkIdx = 0;
        state.draftKey = '';
        $('file-input').value = '';
        $('file-title-input').value = '';
        $('file-topic-input').value = '';
        $('manual-title-input').value = '';
        $('manual-topic-input').value = '';
        $('manual-body-input').value = '';
        const targetScope = state.scopes.find(s => s.id === targetScopeId);
        const firstId = res.records?.[0]?.id?.slice(0, 8) || '';
        showToast(
          '已成功存入「' + (targetScope?.name || '') + '」（共 ' + res.created_count + ' 条，首条 ' + firstId + '）' +
          (res.knowledge_updating ? '；后台正在整理最新 Wiki…' : '')
        );
        state.activeScopeId = targetScopeId;
        state.activeTab = 'docs';
        await loadScopeData(targetScopeId);
        switchTab('docs');
      } catch (err) {
        showToast(err.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = '确认存入知识库';
      }
    }

    async function openHistoryModal(doc) {
      const scope = currentScope();
      if (!scope) return;
      $('history-modal-title').textContent = '修订历史 · ' + docTitleOf(doc).slice(0, 28);
      const list = $('history-list');
      list.replaceChildren();
      list.textContent = '加载中…';
      $('history-modal').classList.remove('is-hidden');
      try {
        const data = await api('record-history?scope_id=' + encodeURIComponent(scope.id) + '&id=' + encodeURIComponent(doc.id));
        list.replaceChildren();
        const cur = document.createElement('div');
        cur.className = 'rev-item';
        const curHead = document.createElement('strong');
        curHead.textContent = '当前版本 v' + data.record.version + ' · 录入于 ' + fmtTime(data.record.recorded_at);
        const curTxt = document.createElement('div');
        curTxt.style.cssText = 'margin-top:6px;color:var(--muted);white-space:pre-wrap';
        curTxt.textContent = String(data.record.text || '').slice(0, 240);
        cur.append(curHead, curTxt);
        list.appendChild(cur);

        for (const rev of (data.revisions || []).slice().reverse()) {
          const item = document.createElement('div');
          item.className = 'rev-item';
          const h = document.createElement('strong');
          h.textContent = '历史版本 v' + rev.version + '（操作：' + rev.action + ' · ' + fmtTime(rev.changed_at) + '）';
          const body = document.createElement('div');
          body.style.cssText = 'margin-top:6px;color:var(--muted);white-space:pre-wrap';
          body.textContent = String(rev.snapshot?.record?.text || '').slice(0, 240);
          item.append(h, body);
          list.appendChild(item);
        }
      } catch (err) {
        list.textContent = err.message;
      }
    }

    function openCorrectModal(doc) {
      $('correct-modal-title').textContent = '更正文档 · v' + (doc.version ?? 1);
      $('correct-date').value = fmtDate(doc.occurred_at);
      $('correct-text').value = doc.text || '';
      $('correct-modal').setAttribute('data-record-id', doc.id);
      $('correct-modal').setAttribute('data-record-version', String(doc.version ?? 1));
      $('correct-modal').classList.remove('is-hidden');
    }

    async function withdrawRecord(doc) {
      const scope = currentScope();
      if (!scope) return;
      if (!confirm('确认撤回「' + docTitleOf(doc) + '」？撤回后不再参与检索与 Wiki 整理，可按历史恢复。')) return;
      try {
        await api('withdraw', {method: 'POST', body: {scope_id: scope.id, id: doc.id, version: doc.version ?? 1}});
        showToast('记录已撤回');
        await loadScopeData(scope.id);
      } catch (err) {
        showToast(err.message, true);
      }
    }

    async function loadRecords(scopeId, {append = false} = {}) {
      const params = new URLSearchParams({scope_id: scopeId, limit: '30', order: 'desc'});
      if (append && state.nextAfter) params.set('after', state.nextAfter);
      const data = await api('records?' + params.toString());
      state.docs = append ? [...state.docs, ...(data.records || [])] : (data.records || []);
      state.nextAfter = data.next_after || null;
      state.searchMode = false;
      renderHeader();
      renderDocsListAndReader();
    }

    async function loadWiki(scopeId) {
      state.wikiData = await api('wiki-pages?scope_id=' + encodeURIComponent(scopeId));
      state.statusInfo = {
        mode: state.wikiData.mode,
        updating: state.wikiData.updating,
        rejected_facts: state.wikiData.rejected_facts,
      };
      renderHeader();
      if (state.activeTab === 'wiki') renderWikiView();
      if (state.wikiData.updating && state.activeTab === 'wiki') {
        if (!state.wikiPollTimer) {
          state.wikiPollTimer = setInterval(() => {
            if (state.activeScopeId && state.activeTab === 'wiki') {
              loadWiki(state.activeScopeId).catch(() => {});
            } else {
              clearWikiPoll();
            }
          }, 5000);
        }
      } else {
        clearWikiPoll();
      }
    }

    async function loadScopeData(scopeId) {
      state.activeScopeId = scopeId;
      state.selectedDoc = null;
      state.selectedWikiIdx = 0;
      state.openCitations.clear();
      state.searchQuery = '';
      $('doc-search-input').value = '';
      renderSidebar();
      await Promise.all([loadRecords(scopeId), loadWiki(scopeId)]);
      renderIngestView();
    }

    async function selectScope(scopeId) {
      clearWikiPoll();
      try {
        await loadScopeData(scopeId);
      } catch (err) {
        showToast(err.message, true);
      }
    }

    function switchTab(tab) {
      state.activeTab = tab;
      for (const name of ['docs', 'wiki', 'ingest']) {
        const active = name === tab;
        $('panel-' + name).classList.toggle('is-hidden', !active);
        $('tab-btn-' + name).classList.toggle('active', active);
      }
      if (tab === 'docs') renderDocsListAndReader();
      if (tab === 'wiki') {
        renderWikiView();
        if (state.activeScopeId) loadWiki(state.activeScopeId).catch(e => showToast(e.message, true));
      } else {
        clearWikiPoll();
      }
      if (tab === 'ingest') renderIngestView();
    }

    async function bootstrap() {
      $('ingest-date-input').value = new Date().toISOString().slice(0, 10);
      try {
        const me = await api('me');
        state.user = me.user;
        state.scopes = me.scopes || [];
        $('user-pill').classList.remove('is-hidden');
        $('user-name').textContent = me.user.name;
        $('user-avatar').textContent = (me.user.name || '员').slice(0, 1);

        if (!state.scopes.length) {
          $('gate-title').textContent = '当前账号暂无可访问的知识范围';
          $('gate-desc').textContent = '账号状态：' + me.user.status + '。请通过负责人发来的邀请链接申请岗位，或在组织管理页分配范围后再刷新。';
          $('gate-view').classList.remove('is-hidden');
          $('workspace-view').classList.add('is-hidden');
          return;
        }

        $('gate-view').classList.add('is-hidden');
        $('workspace-view').classList.remove('is-hidden');
        const requestedScope = new URL(location.href).searchParams.get('scope');
        const initialScope = state.scopes.find(s => s.id === requestedScope)?.id || state.scopes[0].id;
        await loadScopeData(initialScope);
      } catch (err) {
        $('gate-view').classList.remove('is-hidden');
        $('workspace-view').classList.add('is-hidden');
        if (err.status && err.status !== 401) {
          $('gate-title').textContent = '无法加载知识库';
          $('gate-desc').textContent = err.message;
        }
      }
    }

    // 绑定交互事件
    $('toast-close-btn').onclick = hideToast;
    $('tab-btn-docs').onclick = () => switchTab('docs');
    $('tab-btn-wiki').onclick = () => switchTab('wiki');
    $('tab-btn-ingest').onclick = () => switchTab('ingest');
    $('quick-upload-btn').onclick = () => switchTab('ingest');
    $('jump-ingest-btn').onclick = () => switchTab('ingest');
    $('refresh-scope-btn').onclick = () => state.activeScopeId && selectScope(state.activeScopeId);
    $('wiki-refresh-btn').onclick = () => state.activeScopeId && loadWiki(state.activeScopeId).catch(e => showToast(e.message, true));

    $('doc-search-form').onsubmit = async e => {
      e.preventDefault();
      const q = $('doc-search-input').value.trim();
      const scope = currentScope();
      if (!scope) return;
      if (!q) {
        await loadRecords(scope.id).catch(err => showToast(err.message, true));
        return;
      }
      try {
        const res = await api('search', {method: 'POST', body: {scope_id: scope.id, query: q, limit: 30}});
        const hits = res.results?.[0]?.evidence || [];
        state.searchQuery = q;
        state.searchMode = true;
        state.docs = hits;
        state.nextAfter = null;
        state.selectedDoc = hits[0] || null;
        renderHeader();
        renderDocsListAndReader();
      } catch (err) {
        showToast(err.message, true);
      }
    };
    $('doc-search-clear').onclick = () => {
      $('doc-search-input').value = '';
      if (state.activeScopeId) loadRecords(state.activeScopeId).catch(e => showToast(e.message, true));
    };
    $('load-more-docs-btn').onclick = () => state.activeScopeId && loadRecords(state.activeScopeId, {append: true}).catch(e => showToast(e.message, true));

    $('wiki-filter-input').oninput = e => {
      state.wikiFilter = e.target.value;
      state.selectedWikiIdx = 0;
      renderWikiView();
    };

    $('ingest-mode-file').onclick = () => { state.ingestMode = 'file'; renderIngestView(); };
    $('ingest-mode-text').onclick = () => { state.ingestMode = 'text'; state.draftKey = newIdempotencyKey(); renderIngestView(); };
    $('file-title-input').onchange = () => { if (state.selectedFile) handleLocalFile(state.selectedFile); };
    $('file-topic-input').onchange = () => { if (state.selectedFile) handleLocalFile(state.selectedFile); };
    $('manual-title-input').oninput = () => { state.draftKey = newIdempotencyKey(); renderIngestPreview(); };
    $('manual-topic-input').oninput = () => { state.draftKey = newIdempotencyKey(); renderIngestPreview(); };
    $('manual-body-input').oninput = () => { state.draftKey = newIdempotencyKey(); renderIngestPreview(); };

    $('dropzone').onclick = () => $('file-input').click();
    $('dropzone').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file-input').click(); } };
    $('dropzone').ondragover = e => { e.preventDefault(); $('dropzone').classList.add('dragover'); };
    $('dropzone').ondragleave = () => $('dropzone').classList.remove('dragover');
    $('dropzone').ondrop = e => {
      e.preventDefault();
      $('dropzone').classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) handleLocalFile(file);
    };
    $('file-input').onchange = e => {
      const file = e.target.files?.[0];
      if (file) handleLocalFile(file);
    };
    $('ingest-reset-btn').onclick = () => {
      state.selectedFile = null;
      state.parseSeq++;
      state.parsedFile = null;
      state.previewChunkIdx = 0;
      state.draftKey = '';
      $('file-input').value = '';
      $('file-title-input').value = '';
      $('file-topic-input').value = '';
      $('manual-title-input').value = '';
      $('manual-topic-input').value = '';
      $('manual-body-input').value = '';
      renderIngestPreview();
    };
    $('ingest-submit-btn').onclick = submitIngest;

    $('close-history-btn').onclick = () => $('history-modal').classList.add('is-hidden');
    $('history-modal').onclick = e => { if (e.target === $('history-modal')) $('history-modal').classList.add('is-hidden'); };

    $('close-correct-btn').onclick = () => $('correct-modal').classList.add('is-hidden');
    $('cancel-correct-btn').onclick = () => $('correct-modal').classList.add('is-hidden');
    $('correct-modal').onclick = e => { if (e.target === $('correct-modal')) $('correct-modal').classList.add('is-hidden'); };
    $('correct-form').onsubmit = async e => {
      e.preventDefault();
      const scope = currentScope();
      if (!scope) return;
      const id = $('correct-modal').getAttribute('data-record-id');
      const version = Number($('correct-modal').getAttribute('data-record-version'));
      const text = $('correct-text').value;
      const d = $('correct-date').value;
      const occurred_at = d ? d + 'T12:00:00.000Z' : undefined;
      $('save-correct-btn').disabled = true;
      try {
        await api('correct', {method: 'POST', body: {scope_id: scope.id, id, version, text, occurred_at}});
        $('correct-modal').classList.add('is-hidden');
        showToast('文档已更正为新版本，后台将自动更新生效知识与 Wiki');
        await loadScopeData(scope.id);
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('save-correct-btn').disabled = false;
      }
    };

    bootstrap();
  </script>
</body>
</html>`;
