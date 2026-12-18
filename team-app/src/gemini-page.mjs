export const geminiPage = nonce => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>连接 Gemini · 胡叨叨知识库</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f5f3;color:#203b32;font:16px/1.6 system-ui,"PingFang SC",sans-serif}
main{width:min(100%,520px);margin:clamp(12px,9vh,100px) auto;padding:24px}
header,.actions{display:flex;align-items:center;gap:12px}header{font-weight:600}
header b{background:#254e3e;color:white;border-radius:9px;text-align:center;width:36px;line-height:36px}
section{background:white;border:1px solid #d7dfd8;border-radius:18px;padding:clamp(18px,5vw,32px);margin-top:22px;overflow-wrap:anywhere}
h1{font-size:26px;margin:0 0 10px}p{margin:10px 0 18px}small,label{display:block;color:#456256;font-size:14px}
label{margin:18px 0}input,button{font:inherit;min-height:46px;padding:10px 12px;border:1px solid #aebfb5;border-radius:9px;color:inherit;background:white}
input{display:block;width:100%;margin-top:4px;font-size:16px}button,summary{cursor:pointer;font-weight:600}
button{flex:1}button.primary{flex:2;background:#254e3e;border-color:#254e3e;color:white}button:hover{filter:brightness(.93)}button:disabled{opacity:.55}
:focus-visible{outline:3px solid #387859;outline-offset:3px}
details{margin:16px 0;background:#edf4ef;padding:6px 14px;border-radius:10px}summary{line-height:44px}
ul{max-height:24vh;overflow:auto;padding-left:22px;margin:0 0 8px}#message:not(:empty){margin:16px 0;color:#963423}
.actions{margin-top:22px}#change{border:0;padding:0;text-decoration:underline;font-size:14px}
@media(max-width:440px){main{padding:16px;margin:8px auto}h1{font-size:23px}}
</style></head><body><main>
<header><b>知</b>胡叨叨知识库</header>
<section><h1>连接 Gemini</h1>
<p>Gemini 可以查询你有权查看的资料和原文，不能新增、修改或删除记录。</p>
<div id="message" role="status">正在检查登录状态…</div>
<form id="login" method="post" hidden>
<label>知识库账号<input name="email" required autocomplete="username" placeholder="邮箱或已绑定的账号"></label>
<label>密码<input type="password" name="password" required maxlength="128" autocomplete="current-password"></label>
<div class="actions"><button type="button" id="cancelLogin">取消</button><button class="primary">登录知识库</button></div>
</form>
<div id="consent" hidden>
<strong id="account"></strong> <button id="change">切换账号</button>
<details><summary id="summary"></summary><ul id="scopes"></ul></details>
<small>访问范围随你的岗位权限变化。查询结果将发送给 Google，可请管理员在「已登录设备」中撤销。仅在你本人刚从 Gemini 发起连接时允许。</small>
<div class="actions"><button id="cancel">取消</button><button id="allow" class="primary">允许只读访问</button></div>
</div></section></main>
<script nonce="${nonce}">
const el = id => document.getElementById(id);
const message = text => {el('message').textContent = text};
let user;
function signIn() {
  el('consent').hidden = true;
  el('login').hidden = false;
  message('');
  el('login').elements.email.focus();
}
async function post(path, data) {
  const res = await fetch(path, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)});
  const value = await res.json();
  if (!res.ok) throw Error(path === '/api/auth/login' ? value.error : '授权失败，请从 Gemini 重新连接。');
  return value;
}
async function load() {
  const res = await fetch('/api/auth/me');
  if (res.status === 401) return signIn();
  if (!res.ok) throw Error('暂时无法读取账号，请刷新重试。');
  user = await res.json();
  el('account').textContent = user.name + ' · ' + user.email;
  el('summary').textContent = '当前可读范围（' + user.scopes.length + '）';
  el('scopes').replaceChildren(...user.scopes.map(scope => {
    const item = document.createElement('li');
    item.textContent = scope.name;
    return item;
  }));
  el('login').hidden = true;
  el('consent').hidden = false;
  el('allow').disabled = user.status !== 'approved' || !user.scopes.length;
  message(el('allow').disabled ? '账号尚未获批或暂无可读资料，请联系管理员。' : '');
}
el('change').onclick = signIn;
el('login').onsubmit = async event => {
  event.preventDefault();
  const button = el('login').querySelector('.primary');
  button.disabled = true;
  message('正在登录…');
  try {
    await post('/api/auth/login', Object.fromEntries(new FormData(el('login'))));
    el('login').reset();
    await load();
  } catch (error) { message(error.message); }
  finally { button.disabled = false; }
};
async function decide(allow) {
  const controls = [...document.querySelectorAll('button:enabled')];
  controls.forEach(button => button.disabled = true);
  message('正在返回 Gemini…');
  try {
    const result = await post(location.pathname + location.search, {allow, user_id:user?.user_id});
    location.replace(result.redirect);
  } catch (error) {
    controls.forEach(button => button.disabled = false);
    message(error.message);
  }
}
el('cancelLogin').onclick = el('cancel').onclick = () => decide(false);
el('allow').onclick = () => decide(true);
load().catch(() => { signIn(); message('无法读取登录状态，请重新登录。'); });
</script></body></html>`;
