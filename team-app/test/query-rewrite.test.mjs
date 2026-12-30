import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/store.mjs';
import {ChatService} from '../src/chat.mjs';
import {
  REWRITE_TIMEOUT_MS,
  needsQueryRewrite,
  resolveRewriteTimeoutMs,
  rewriteQuery,
} from '../src/query-rewrite.mjs';

const error = (message, status) => Object.assign(new Error(message), {status});
const sampleHistory = [
  {role: 'user', text: '胡叨叨一店上周冷柜维修花了多少钱？'},
  {role: 'assistant', text: '一店上周冷柜维修报价1800元。'},
];

function fixture(t, model) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const user = store.user('店长甲', 'qr-one');
  const other = store.user('店员乙', 'qr-two');
  const project = store.project(user, '胡叨叨运营');
  const allowed = new Set([project.id]);
  const auth = {
    authorize(actor, scope) {
      store.access(actor, scope);
      if (!allowed.has(scope)) throw error('权限已撤回', 403);
    },
  };
  const chat = new ChatService(store, model, auth);
  return {store, user, other, project, allowed, auth, chat};
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}

test('needsQueryRewrite：准确识别指代、省略与追问，跳过无历史与自包含提问', () => {
  assert.equal(needsQueryRewrite('它呢', []), false);
  assert.equal(needsQueryRewrite('多少钱', undefined), false);
  assert.equal(needsQueryRewrite('   ', sampleHistory), false);

  const shouldTrigger = [
    '它呢',
    '它什么时候修好',
    '这个怎么用',
    '那家店营业额多少',
    '他们确认了吗',
    '刚才那件事后来呢',
    '该事项谁跟进',
    '其中最贵的是哪项',
    '上面说的那条靠谱吗',
    '二店呢',
    '二店呢？',
    '清河万象汇呢？',
    '后来呢',
    '那上周三呢',
    '换成外卖呢',
    '怎么处理的',
    '怎么处理的？',
    '多少钱',
    '大概多少钱？',
    '改时间了吗',
    '谁负责',
    '修好了没',
    '现在怎么样了',
    '后续进展',
  ];
  for (const q of shouldTrigger) {
    assert.equal(needsQueryRewrite(q, sampleHistory), true, `应触发改写: ${q}`);
  }

  const shouldSkip = [
    '冷柜什么时候修',
    '一店今天营收多少？',
    '盘点情况怎么样？',
    '换货流程怎么操作',
    '其他门店的营业时间',
    '这个月合生汇营业额多少？',
    '这些天客流怎么样',
    '客单价50元以上的订单有多少',
    '为什么合生汇上周客流下降了呢？',
    '怎么操作才能申请退货呢？',
    '昨天冷柜维修花了多少钱？',
    '这周排班表发了吗？',
  ];
  for (const q of shouldSkip) {
    assert.equal(needsQueryRewrite(q, sampleHistory), false, `不应触发改写: ${q}`);
  }
});

test('rewriteQuery：单轮与独立问句零调用直通，支持多轮改写与边界解析', async () => {
  let calls = 0;
  const model = async (_system, input) => {
    calls++;
    assert.equal(input.format, 'rewrite');
    assert.equal(input.history.length, 2);
    return '```json\n{"query":"  “胡叨叨二店上周冷柜维修花了多少钱？”  "}\n```';
  };
  assert.deepEqual(await rewriteQuery(model, '它后来呢', []), {
    query: '它后来呢', original_query: '它后来呢', rewritten_query: null, rewritten: false, reason: 'no_history',
  });
  assert.deepEqual(await rewriteQuery(model, '一店今天营收多少？', sampleHistory), {
    query: '一店今天营收多少？', original_query: '一店今天营收多少？', rewritten_query: null, rewritten: false, reason: 'self_contained',
  });
  assert.equal(calls, 0);

  const rewritten = await rewriteQuery(model, '二店呢？', sampleHistory, {today: '2026-12-30'});
  assert.equal(calls, 1);
  assert.deepEqual(rewritten, {
    query: '胡叨叨二店上周冷柜维修花了多少钱？',
    original_query: '二店呢？',
    rewritten_query: '胡叨叨二店上周冷柜维修花了多少钱？',
    rewritten: true,
    reason: 'rewritten',
  });

  const unchanged = await rewriteQuery(async () => JSON.stringify({rewritten_query: '二店呢？'}), '二店呢？', sampleHistory);
  assert.equal(unchanged.rewritten, false);
  assert.equal(unchanged.reason, 'unchanged');

  assert.equal(resolveRewriteTimeoutMs(undefined), REWRITE_TIMEOUT_MS);
  assert.equal(resolveRewriteTimeoutMs('bad'), REWRITE_TIMEOUT_MS);
  assert.equal(resolveRewriteTimeoutMs(120000), 60000);
  assert.equal(resolveRewriteTimeoutMs(500), 500);
});

test('rewriteQuery：无模型、无效输出、异常与超时优雅降级；权限/版本错误立即上抛', async () => {
  assert.equal((await rewriteQuery(null, '它呢', sampleHistory)).reason, 'no_model');

  for (const bad of ['', '   ', '这是直接回答不是JSON', JSON.stringify({query: ''}), JSON.stringify({query: '字'.repeat(301)}), JSON.stringify({query: '{"bad":1}'})]) {
    const res = await rewriteQuery(async () => bad, '它呢', sampleHistory);
    assert.equal(res.rewritten, false);
    assert.equal(res.query, '它呢');
    assert.equal(res.reason, 'invalid_output');
  }

  const failed = await rewriteQuery(async () => { throw error('provider down', 503); }, '多少钱', sampleHistory);
  assert.equal(failed.rewritten, false);
  assert.equal(failed.query, '多少钱');
  assert.equal(failed.reason, 'error');

  const late = deferred();
  const timedOut = await rewriteQuery(async () => late.promise, '后来呢', sampleHistory, {timeoutMs: 15});
  assert.equal(timedOut.rewritten, false);
  assert.equal(timedOut.query, '后来呢');
  assert.equal(timedOut.reason, 'timeout');
  late.reject(new Error('late provider failure'));
  await new Promise(resolve => setImmediate(resolve));

  for (const status of [403, 404, 409]) {
    await assert.rejects(
      rewriteQuery(async () => { throw error('revoked', status); }, '它呢', sampleHistory),
      {status},
    );
  }
});

test('ChatService：单轮直通、多轮实体与门店继承、保留原问句并记录 rewritten_query', async t => {
  const f = fixture(t);
  const storeOneRec = f.store.add(f.user, f.project.id, {text: '胡叨叨一店上周冷柜维修完成，报价1800元'});
  const storeTwoRec = f.store.add(f.user, f.project.id, {text: '胡叨叨二店上周冷柜维修完成，报价2600元'});
  // 添加足够多的噪声记录，确保“二店呢？”若不改写很难靠关键词命中二店冷柜维修记录。
  for (let i = 0; i < 20; i++) {
    f.store.add(f.user, f.project.id, {text: `胡叨叨二店日常巡检第${i}条：卫生合格，客流平稳，无设备异常`});
  }
  const rewriteInputs = [];
  const answerInputs = [];
  f.chat.model = async (_system, input) => {
    if (input.format === 'rewrite') {
      rewriteInputs.push(input);
      return JSON.stringify({query: '胡叨叨二店上周冷柜维修报价多少钱'});
    }
    answerInputs.push(input);
    const ids = input.evidence.map(row => row.id);
    if (answerInputs.length === 1) {
      assert.ok(ids.includes(storeOneRec.id));
      return '一店冷柜维修报价1800元 [1]。';
    }
    if (answerInputs.length === 2) {
      const idx = input.evidence.findIndex(row => row.id === storeTwoRec.id) + 1;
      assert.ok(idx > 0, '改写后应命中二店冷柜维修记录');
      return `二店冷柜维修报价2600元 [${idx}]。`;
    }
    return '今天巡检一切正常 [1]。';
  };

  const conv = f.chat.create(f.user, {scope_id: f.project.id});
  const first = await f.chat.send(f.user, conv.id, {text: '胡叨叨一店上周冷柜维修多少钱？', intent: 'query', idempotency_key: 'q1'});
  assert.equal(rewriteInputs.length, 0);
  assert.equal(first.result.coverage.rewritten_query, undefined);

  const second = await f.chat.send(f.user, conv.id, {text: '二店呢？', intent: 'query', idempotency_key: 'q2'});
  assert.equal(rewriteInputs.length, 1);
  assert.equal(rewriteInputs[0].question, '二店呢？');
  assert.equal(second.result.coverage.rewritten_query, '胡叨叨二店上周冷柜维修报价多少钱');
  assert.equal(second.messages[0].text, '二店呢？');
  assert.equal(answerInputs[1].question, '二店呢？');
  assert.deepEqual(second.result.citations.map(row => row.id), [storeTwoRec.id]);
  assert.equal(f.chat.messages(f.user, conv.id).messages[2].text, '二店呢？');

  // 多轮但语义完整的问题也不应触发改写调用。
  const third = await f.chat.send(f.user, conv.id, {text: '胡叨叨二店日常巡检情况怎么样？', intent: 'query', idempotency_key: 'q3'});
  assert.equal(rewriteInputs.length, 1);
  assert.equal(third.result.coverage.rewritten_query, undefined);
});

test('ChatService：生效知识模式下继承改写后的时间范围，显式“今天”优先', async t => {
  const f = fixture(t);
  const seenAsOf = [];
  f.store.knowledge = {
    pending: () => false,
    entries: (_scope, asOf) => { seenAsOf.push(asOf); return []; },
    evidence: () => [],
    stateRows: () => [],
    search: async (_view, _user, scope, input) => {
      seenAsOf.push(input.as_of);
      return {
        query: input.query, scope: {project_id: scope}, records: [],
        retrieval: {mode: 'current-knowledge', strategy: 'hybrid', as_of: input.as_of, anchors: []},
        coverage: {status: 'current', total_records: 0, returned: 0, limit: 12, exhaustive: false},
      };
    },
  };
  let step = 0;
  f.chat.model = async (_system, input) => {
    if (input.format === 'rewrite') {
      step++;
      return JSON.stringify({query: step === 1 ? '胡叨叨二店 2026-10-20 开门时间' : '胡叨叨二店 2026-10-20 开门时间'});
    }
    return '收到，目前没查到对应记录。';
  };

  const conv = f.chat.create(f.user, {scope_id: f.project.id});
  await f.chat.send(f.user, conv.id, {text: '胡叨叨一店 2026-10-20 开门时间', intent: 'query', idempotency_key: 'tk1'});
  seenAsOf.length = 0;
  const second = await f.chat.send(f.user, conv.id, {text: '二店呢？', intent: 'query', idempotency_key: 'tk2'});
  assert.equal(second.result.coverage.as_of, '2026-10-20');
  assert.equal(second.result.coverage.rewritten_query, '胡叨叨二店 2026-10-20 开门时间');
  assert.ok(seenAsOf.includes('2026-10-20'));

  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const third = await f.chat.send(f.user, conv.id, {text: '今天呢？', intent: 'query', idempotency_key: 'tk3'});
  assert.equal(third.result.coverage.as_of, today);
});

test('ChatService：改写超时或异常时降级回原检索词，不影响主流程', async t => {
  const f = fixture(t);
  const rec = f.store.add(f.user, f.project.id, {text: '冷柜供应商老王电话已更新'});
  f.chat.queryRewriteTimeoutMs = 15;
  const late = deferred();
  let mode = 'timeout';
  f.chat.model = async (_system, input) => {
    if (input.format === 'rewrite') {
      if (mode === 'timeout') return late.promise;
      throw error('rewrite backend down', 503);
    }
    return '冷柜是老王负责的 [1]。';
  };

  const conv = f.chat.create(f.user, {scope_id: f.project.id});
  await f.chat.send(f.user, conv.id, {text: '冷柜谁修的', intent: 'query', idempotency_key: 'fb1'});
  const timedOut = await f.chat.send(f.user, conv.id, {text: '后来呢？', intent: 'query', idempotency_key: 'fb2'});
  assert.equal(timedOut.status, 'completed');
  assert.equal(timedOut.result.coverage.rewritten_query, undefined);
  assert.deepEqual(timedOut.result.citations.map(row => row.id), [rec.id]);
  late.resolve(JSON.stringify({query: '迟到改写'}));
  await new Promise(resolve => setImmediate(resolve));

  mode = 'error';
  // 再从明确提问出发验证异常降级回原检索词 + 上一句兜底。
  const conv2 = f.chat.create(f.user, {scope_id: f.project.id});
  await f.chat.send(f.user, conv2.id, {text: '冷柜谁修的', intent: 'query', idempotency_key: 'fb3-seed'});
  const errored = await f.chat.send(f.user, conv2.id, {text: '怎么处理的？', intent: 'query', idempotency_key: 'fb3'});
  assert.equal(errored.status, 'completed');
  assert.equal(errored.result.coverage.rewritten_query, undefined);
  assert.deepEqual(errored.result.citations.map(row => row.id), [rec.id]);
});

test('ChatService：权限隔离与撤销边界不变（不读他人对话，不吞403/409，排除已删记录）', async t => {
  const f = fixture(t);
  f.store.grant(f.project.id, f.other.id);
  const secretRec = f.store.add(f.other, f.project.id, {text: '机密供应商B-999报价'});
  const normalRec = f.store.add(f.user, f.project.id, {text: '普通设备维修记录'});
  const rewriteHistories = [];
  f.chat.model = async (_system, input) => {
    if (input.format === 'rewrite') {
      rewriteHistories.push(JSON.stringify(input.history));
      return JSON.stringify({query: '普通设备维修怎么处理的'});
    }
    return '已登记维修 [1]。';
  };

  // 同事乙在自己私密对话里讨论了机密记录
  const otherConv = f.chat.create(f.other, {scope_id: f.project.id});
  await f.chat.send(f.other, otherConv.id, {text: '机密供应商B-999情况', intent: 'query', idempotency_key: 'ob1'});

  // 员工甲保存一条随后被删除的记录，再发多轮追问
  const convA = f.chat.create(f.user, {scope_id: f.project.id});
  const saved = await f.chat.send(f.user, convA.id, {text: '临时草稿SecretXYZ', intent: 'save', idempotency_key: 'a-save'});
  f.store.purge(f.user, f.project.id, {id: saved.result.record.id, version: 1});
  await f.chat.send(f.user, convA.id, {text: '普通设备维修什么时候完成', intent: 'query', idempotency_key: 'a1'});
  await f.chat.send(f.user, convA.id, {text: '怎么处理的？', intent: 'query', idempotency_key: 'a2'});
  assert.equal(rewriteHistories.length, 1);
  assert.ok(!rewriteHistories[0].includes('机密供应商B-999'), '改写历史不得混入其他员工对话');
  assert.ok(!rewriteHistories[0].includes('临时草稿SecretXYZ'), '改写历史不得包含已删除记录');
  assert.ok(secretRec.id !== normalRec.id);

  // 改写期间权限被撤销 -> 必须返回 403，不落库
  f.chat.model = async (_system, input) => {
    if (input.format === 'rewrite') {
      f.allowed.clear();
      return JSON.stringify({query: '普通设备维修结果'});
    }
    throw new Error('权限撤销后不应继续回答');
  };
  await assert.rejects(
    f.chat.send(f.user, convA.id, {text: '后来呢？', intent: 'query', idempotency_key: 'a-revoked'}),
    {status: 403},
  );
  f.allowed.add(f.project.id);
  assert.equal(f.store.db.prepare('SELECT status FROM chat_requests WHERE idempotency_key=?').get('a-revoked').status, 'failed');

  // 改写期间记录变更（epoch 改变） -> 必须返回 409
  f.chat.model = async (_system, input) => {
    if (input.format === 'rewrite') {
      f.store.purge(f.user, f.project.id, {id: normalRec.id, version: 1});
      return JSON.stringify({query: '普通设备维修结果'});
    }
    throw new Error('epoch 变化后不应继续回答');
  };
  await assert.rejects(
    f.chat.send(f.user, convA.id, {text: '多少钱？', intent: 'query', idempotency_key: 'a-epoch'}),
    {status: 409},
  );
});
