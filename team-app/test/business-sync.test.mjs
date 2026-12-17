import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {createKnowledgeServer} from '../src/http.mjs';
import {issueMcpToken} from '../src/mcp.mjs';
import {buildBusinessSyncDocuments, extractSyncDocKey, sanitizeExcerpt, syncBusinessDocuments} from '../src/business-sync.mjs';
import {extractFacts} from '../src/knowledge-facts.mjs';

function buildSyntheticSources(dir) {
  const whPath = join(dir, 'warehouse.sqlite');
  const fcPath = join(dir, 'forecast.sqlite');
  const opsPath = join(dir, 'ops.sqlite');

  const wh = new DatabaseSync(whPath);
  wh.exec(`
    CREATE TABLE store_kpi_daily (
      store_key TEXT, calendar_date TEXT, order_count INTEGER, income REAL, amount REAL,
      discount REAL, people REAL, refund_qty REAL, refund_amount REAL, gift_qty REAL,
      gift_amount REAL, review_count INTEGER, avg_star REAL
    );
    CREATE TABLE channel_kpi_daily (
      store_key TEXT, calendar_date TEXT, channel TEXT, order_count INTEGER, income REAL
    );
    CREATE TABLE fact_orders (
      store_key TEXT, business_date_source TEXT, meal_period TEXT, income REAL, is_current INTEGER
    );
    CREATE TABLE fact_dish_rank_daily (
      store_key TEXT, business_date TEXT, dish TEXT, qty REAL, sales REAL, income REAL, is_current INTEGER
    );
    CREATE TABLE sensitive_reason_daily (
      store_key TEXT, calendar_date TEXT, operation_type TEXT, reason TEXT, record_count INTEGER, qty REAL, amount REAL
    );
    CREATE TABLE fact_sensitive_ops (
      store_key TEXT, operation_type TEXT, operation_date TEXT, dish TEXT, qty REAL, amount REAL, reason TEXT, is_current INTEGER
    );
    CREATE TABLE fact_reviews (
      review_id TEXT, store_key TEXT, review_time TEXT, star REAL, text TEXT, is_current INTEGER
    );
    CREATE TABLE review_annotation_runs (
      annotation_run_id INTEGER, status TEXT
    );
    CREATE TABLE review_fact_annotations (
      review_id TEXT, annotation_run_id INTEGER, store_key TEXT, target_kind TEXT,
      target_name_raw TEXT, target_name_canonical TEXT, aspect TEXT, polarity TEXT
    );
    CREATE TABLE prep_forecast_runs (
      run_id INTEGER, start_date TEXT, end_date TEXT, generated_at TEXT
    );
    CREATE TABLE prep_forecast_rows (
      run_id INTEGER, store_key TEXT, dish_name TEXT, p50 REAL, final_forecast_qty REAL
    );

    INSERT INTO store_kpi_daily VALUES
      ('s1','2026-11-30',180,45000,48000,3000,360,2,120,1,40,10,4.5),
      ('s2','2026-11-30',140,32000,34000,2000,280,1,60,1,30,8,4.6),
      ('s1','2026-12-09',190,48000,51000,3000,390,2,100,1,50,12,4.4),
      ('s2','2026-12-09',150,35000,37000,2000,300,1,80,1,40,7,4.7),
      ('s1','2026-12-15',200,52000,55000,3000,410,3,220,2,90,15,4.3),
      ('s2','2026-12-15',160,38000,41000,3000,320,2,150,1,60,9,4.8),
      ('s1','2026-12-16',210,55000,58000,3000,430,4,260,2,110,18,4.4),
      ('s2','2026-12-16',165,39000,42000,3000,330,1,90,1,50,10,4.7);

    INSERT INTO channel_kpi_daily VALUES
      ('s1','2026-12-16','店内点餐',150,42000),
      ('s1','2026-12-16','美团外卖',60,13000),
      ('s2','2026-12-16','店内点餐',120,30000),
      ('s2','2026-12-16','美团外卖',45,9000);

    INSERT INTO fact_orders VALUES
      ('s1','2026-12-16','午市',24000,1),
      ('s1','2026-12-16','晚市',31000,1),
      ('s2','2026-12-16','午餐',17000,1),
      ('s2','2026-12-16','晚餐',22000,1);

    INSERT INTO fact_dish_rank_daily VALUES
      ('s1','2026-12-16','招牌焗海鲜',95,9500,9000,1),
      ('s1','2026-12-16','黑椒牛柳',70,5600,5200,1),
      ('s2','2026-12-16','招牌焗海鲜',80,8000,7600,1);

    INSERT INTO sensitive_reason_daily VALUES
      ('s1','2026-12-16','refund','上菜慢',3,3,210),
      ('s1','2026-12-16','gift','客诉安抚',2,2,110),
      ('s2','2026-12-16','refund','点错菜',1,1,90);

    INSERT INTO fact_sensitive_ops VALUES
      ('s1','refund','2026-12-16','招牌焗海鲜',2,160,'上菜慢',1),
      ('s2','refund','2026-12-16','黑椒牛柳',1,90,'点错菜',1);

    INSERT INTO fact_reviews VALUES
      ('r1','s1','2026-12-16 19:20:00',2.0,'上菜太慢了，联系我 13812345678 或 test@example.com 处理',1),
      ('r2','s1','2026-12-16 20:00:00',5.0,'味道很好',1),
      ('r3','s2','2026-12-16 18:30:00',4.8,'服务热情',1);

    INSERT INTO review_annotation_runs VALUES (30,'complete');
    INSERT INTO review_fact_annotations VALUES
      ('r1',30,'s1','dish','招牌焗海鲜','招牌焗海鲜','service.speed','negative'),
      ('r1',30,'s1','general',NULL,NULL,'queue.duration','negative');

    INSERT INTO prep_forecast_runs VALUES (10,'2026-12-17','2026-12-23','2026-12-16T13:00:00Z');
    INSERT INTO prep_forecast_rows VALUES
      (10,'s1','招牌焗海鲜',60,65),
      (10,'s2','招牌焗海鲜',48,50);
  `);
  wh.close();

  const fc = new DatabaseSync(fcPath);
  fc.exec(`
    CREATE TABLE order_forecast_daily (
      store_key TEXT, target_date TEXT, orders_p50 REAL, income_p50 REAL, confidence TEXT
    );
    INSERT INTO order_forecast_daily VALUES
      ('s1','2026-12-17',205,53000,'high'),
      ('s1','2026-12-18',220,58000,'high'),
      ('s2','2026-12-17',160,37500,'high'),
      ('s2','2026-12-18',175,41500,'high');
  `);
  fc.close();

  const ops = new DatabaseSync(opsPath);
  ops.exec(`
    CREATE TABLE mp_purchase_orders (order_id TEXT, store_key TEXT, supplier_id TEXT, status TEXT, created_at TEXT);
    CREATE TABLE mp_receipt_docs (receipt_id TEXT, store_key TEXT, supplier_id TEXT, supplier_name TEXT, biz_date TEXT, total_fen INTEGER, status TEXT);
    CREATE TABLE mp_suppliers (supplier_id TEXT, short_name TEXT);
    CREATE TABLE mp_platform_self_purchases (purchase_id TEXT, store_key TEXT, biz_date TEXT, platform TEXT, amount_fen INTEGER, reversed_at TEXT);
    CREATE TABLE mp_warehouse_transfer_orders (order_id TEXT, from_store_key TEXT, to_store_key TEXT, status TEXT, has_discrepancy INTEGER, requested_at TEXT);
    CREATE TABLE mp_locations (location_id TEXT, store_key TEXT, name TEXT, type TEXT, is_active INTEGER);
    CREATE TABLE mp_materials (material_id TEXT, store_key TEXT, name TEXT, default_unit TEXT, unit_cost_last REAL);
    CREATE TABLE mp_inventory_balance (store_key TEXT, material_id TEXT, location_id TEXT, unit TEXT, qty REAL, unit_cost_last REAL, updated_at TEXT);
    CREATE TABLE mp_daily_inventory_runs (run_id TEXT, store_key TEXT, as_of_date TEXT);
    CREATE TABLE mp_daily_inventory_lines (run_id TEXT, material_id TEXT, estimated_qty REAL);
    CREATE TABLE mp_sales_daily_material_usage (store_key TEXT, biz_date TEXT);
    CREATE TABLE mp_stocktake_batches (batch_id TEXT, store_key TEXT, count_date TEXT, mode TEXT, status TEXT, updated_at TEXT);
    CREATE TABLE mp_stocktake_items (batch_id TEXT, qty REAL);
    CREATE TABLE mp_dish_margin_baselines (store_key TEXT, dish_id TEXT, dish_name TEXT, cost_fen INTEGER, price_fen INTEGER, margin_rate REAL, updated_at TEXT);
    CREATE TABLE mp_dish_catalogue (id TEXT, store_key TEXT, name TEXT, deleted_at TEXT, updated_at TEXT);
    CREATE TABLE mp_dish_recipe_versions (store_key TEXT, dish_id TEXT, recipe_revision INTEGER);
    CREATE TABLE mp_store_material_costs (store_key TEXT, material_id TEXT, unit TEXT, unit_cost_last REAL, updated_at TEXT);
    CREATE TABLE mp_supply_relations (relation_id TEXT, store_key TEXT, material_id TEXT, pack_unit TEXT);
    CREATE TABLE mp_quote_versions (quote_id TEXT, relation_id TEXT, quote_fen INTEGER, created_at TEXT);

    INSERT INTO mp_suppliers VALUES ('sup1','示例生鲜直供');
    INSERT INTO mp_purchase_orders VALUES
      ('po1','s1','sup1','received','2026-11-20T03:00:00Z'),
      ('po2','s2','sup1','confirmed','2026-12-17T06:00:00Z'),
      ('po3','s2','sup1','received','2026-12-14T08:00:00Z');
    INSERT INTO mp_receipt_docs VALUES
      ('rc1','s1','sup1','示例生鲜直供','2026-11-20',1500000,'posted'),
      ('rc2','s2','sup1','示例生鲜直供','2026-12-14',1200000,'posted'),
      ('rc3','s2','sup1','示例生鲜直供','2026-12-15',NULL,'pending_review');
    INSERT INTO mp_platform_self_purchases VALUES ('sp1','s2','2026-12-14','示例集采平台',25000,NULL);
    INSERT INTO mp_warehouse_transfer_orders VALUES ('tr1','cw','s2','received',0,'2026-12-12T04:00:00Z');
    INSERT INTO mp_locations VALUES
      ('loc-cw','cw','示例中央仓','常温',1),
      ('loc-s1','s1','示例一店后厨','常温',1),
      ('loc-s2','s2','示例二店后厨','常温',1);
    INSERT INTO mp_materials VALUES
      ('m1','s1','深海大虾','斤',48.0),
      ('m1','s2','深海大虾','斤',50.0);
    INSERT INTO mp_inventory_balance VALUES
      ('s1','m1','loc-s1','斤',25,48.0,'2026-11-20T08:00:00Z'),
      ('s2','m1','loc-s2','斤',40,50.0,'2026-12-14T10:00:00Z');
    INSERT INTO mp_daily_inventory_runs VALUES ('run1','s2','2026-12-14');
    INSERT INTO mp_daily_inventory_lines VALUES ('run1','m1',38),('run1','m2',-2);
    INSERT INTO mp_sales_daily_material_usage VALUES ('s2','2026-12-14');
    INSERT INTO mp_stocktake_batches VALUES
      ('st1','s1','2026-11-03','full','approved','2026-11-03T15:00:00Z'),
      ('st2','s2','2026-11-03','full','approved','2026-11-03T15:00:00Z'),
      ('st3','s2','2026-11-30','full','draft','2026-11-30T15:00:00Z');
    INSERT INTO mp_stocktake_items VALUES ('st1',10),('st1',0),('st2',20);
    INSERT INTO mp_dish_margin_baselines VALUES
      ('s1','d1','招牌焗海鲜',3200,9800,67.35,'2026-11-20T10:00:00Z'),
      ('s1','d2','低毛利特价菜',2900,4500,35.56,'2026-11-20T10:00:00Z'),
      ('s2','d1','招牌焗海鲜',3100,9800,68.37,'2026-12-14T10:00:00Z');
    INSERT INTO mp_dish_catalogue VALUES ('d1','s1','招牌焗海鲜',NULL,'2026-12-11T08:00:00Z'),('d2','s1','低毛利特价菜',NULL,'2026-12-11T08:00:00Z');
    INSERT INTO mp_dish_recipe_versions VALUES ('s1','d1',1);
    INSERT INTO mp_store_material_costs VALUES ('s2','m1','斤',50.0,'2026-12-14T08:00:00Z');
    INSERT INTO mp_supply_relations VALUES ('rel1','s2','m1','箱');
    INSERT INTO mp_quote_versions VALUES
      ('q1','rel1',4000,'2026-12-01T00:00:00Z'),
      ('q2','rel1',5000,'2026-12-13T00:00:00Z');
  `);
  ops.close();

  return {whPath, fcPath, opsPath};
}

async function setupKbServer(dir) {
  const store = new Store(join(dir, 'team.sqlite'));
  const defaultProject = store.defaultProject();
  const auth = new Auth(store, defaultProject);

  const admin = await auth.register({
    name: '管理员', email: 'admin@example.test', department: '管理', reason: '初始化', password: 'AdminPassword123!',
  }, true);
  const owner = await auth.register({
    name: '负责人', email: 'owner@example.test', department: '总部', reason: '负责人', password: 'OwnerPassword123!',
  });
  auth.manage(admin, {action: 'review', id: owner.id, status: 'approved', note: '通过'});
  const member = await auth.register({
    name: '同事', email: 'member@example.test', department: '研发', reason: '成员', password: 'MemberPassword123!',
  });
  auth.manage(admin, {action: 'review', id: member.id, status: 'approved', note: '通过'});

  const tenant = auth.organization.manage(admin, {action: 'tenant', name: '示例公司'});
  auth.organization.manage(admin, {action: 'member', tenant_id: tenant.id, user_id: owner.id, role: 'owner'});
  auth.organization.manage(admin, {action: 'member', tenant_id: tenant.id, user_id: member.id, role: 'member'});
  const bizScope = auth.organization.manage(admin, {
    action: 'scope', tenant_id: tenant.id, name: '示例品牌 · 经营数据', level: 'staff',
  });

  const ownerToken = issueMcpToken(auth, {email: 'owner@example.test', label: 'DailySync'}).token;
  const memberToken = issueMcpToken(auth, {email: 'member@example.test', label: 'WorkBuddy'}).token;

  const server = createKnowledgeServer(store, async () => { throw new Error('no model'); }, defaultProject);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  return {
    store,
    auth,
    server,
    baseUrl,
    bizScope,
    owner,
    ownerToken,
    memberToken,
    close: async () => {
      await new Promise(resolve => server.close(resolve));
      store.close();
    },
  };
}

test('sanitizeExcerpt masks phone numbers and email addresses', () => {
  const cleaned = sanitizeExcerpt('请打 13812345678 或发到 demo@example.com\n谢谢');
  assert.equal(cleaned.includes('13812345678'), false);
  assert.equal(cleaned.includes('demo@example.com'), false);
  assert.match(cleaned, /手机号已脱敏/);
  assert.match(cleaned, /邮箱已脱敏/);
});

test('buildBusinessSyncDocuments aggregates multi-DB metrics with explicit freshness and sanitization', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sk-biz-build-'));
  try {
    const {whPath, fcPath, opsPath} = buildSyntheticSources(dir);
    const result = buildBusinessSyncDocuments({
      brandName: '示例品牌',
      stores: {s1: {name: '示例一店'}, s2: {name: '示例二店'}, cw: {name: '示例中央仓', role: 'warehouse'}},
      warehouseDb: whPath,
      forecastDb: fcPath,
      opsDb: opsPath,
    });

    assert.equal(result.metadata.warehouseLatestDate, '2026-12-16');
    assert.equal(result.metadata.opsLatestDate, '2026-12-17');
    assert.equal(result.documents.length, 7);

    const byKey = new Map(result.documents.map(d => [d.key, d]));
    assert.ok(byKey.has('biz-sync:executive-health'));
    assert.ok(byKey.has('biz-sync:revenue-overview'));
    assert.ok(byKey.has('biz-sync:dishes-forecast'));
    assert.ok(byKey.has('biz-sync:reviews'));
    assert.ok(byKey.has('biz-sync:procurement'));
    assert.ok(byKey.has('biz-sync:inventory-stocktake'));
    assert.ok(byKey.has('biz-sync:margin-cost'));

    for (const doc of result.documents) {
      assert.equal(extractSyncDocKey(doc.text), doc.key);
      assert.ok(doc.text.length < 10000);
    }

    assert.match(byKey.get('biz-sync:revenue-overview').text, /94,000\.00元/);
    assert.match(byKey.get('biz-sync:dishes-forecast').text, /190,000\.00元/);
    assert.doesNotMatch(byKey.get('biz-sync:reviews').text, /13812345678|test@example\.com/);
    assert.match(byKey.get('biz-sync:reviews').text, /手机号已脱敏/);
    assert.match(byKey.get('biz-sync:procurement').text, /示例生鲜直供/);
    assert.match(byKey.get('biz-sync:procurement').text, /2026-11-20/);
    assert.match(byKey.get('biz-sync:procurement').text, /2026-12-14/);
    assert.match(byKey.get('biz-sync:inventory-stocktake').text, /3,200\.00元|2,000\.00元/);
    assert.match(byKey.get('biz-sync:margin-cost').text, /\+25\.0%/);
    assert.match(byKey.get('biz-sync:executive-health').text, /收货仅过账至 2026-12-14/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('syncBusinessDocuments creates, skips unchanged, reconciles without state file, corrects updates, and is searchable via MCP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sk-biz-sync-'));
  const kb = await setupKbServer(dir);
  try {
    const {whPath, fcPath, opsPath} = buildSyntheticSources(dir);
    const stateFile = join(dir, 'sync-state.json');
    const cfg = {
      brandName: '示例品牌',
      stores: {s1: {name: '示例一店'}, s2: {name: '示例二店'}, cw: {name: '示例中央仓'}},
      warehouseDb: whPath,
      forecastDb: fcPath,
      opsDb: opsPath,
    };

    const built1 = buildBusinessSyncDocuments(cfg);
    const run1 = await syncBusinessDocuments({
      kbUrl: kb.baseUrl,
      scopeId: kb.bizScope.id,
      token: kb.ownerToken,
      documents: built1.documents,
      stateFile,
    });
    assert.equal(run1.created, 7);
    assert.equal(run1.updated, 0);
    assert.equal(run1.unchanged, 0);

    // Run 2: identical data -> zero writes
    const run2 = await syncBusinessDocuments({
      kbUrl: kb.baseUrl,
      scopeId: kb.bizScope.id,
      token: kb.ownerToken,
      documents: built1.documents,
      stateFile,
    });
    assert.equal(run2.created, 0);
    assert.equal(run2.updated, 0);
    assert.equal(run2.unchanged, 7);

    // Run 3: remove local state file -> reconciles from server records without duplicating
    rmSync(stateFile);
    const run3 = await syncBusinessDocuments({
      kbUrl: kb.baseUrl,
      scopeId: kb.bizScope.id,
      token: kb.ownerToken,
      documents: built1.documents,
      stateFile,
    });
    assert.equal(run3.created, 0);
    assert.equal(run3.updated, 0);
    assert.equal(run3.unchanged, 7);

    // Simulate external version bump on one record, then mutate warehouse DB to trigger 409 recovery + correct
    const revItem = run1.items.find(i => i.key === 'biz-sync:revenue-overview');
    kb.store.correct(kb.owner, kb.bizScope.id, {
      id: revItem.recordId,
      version: 1,
      text: `${built1.documents.find(d => d.key === 'biz-sync:revenue-overview').text}\n（临时人工备注）`,
      changes: [],
    });

    const whWrite = new DatabaseSync(whPath);
    whWrite.exec(`
      INSERT INTO store_kpi_daily VALUES
        ('s1','2026-12-17',230,61000,64000,3000,460,2,120,1,50,14,4.6),
        ('s2','2026-12-17',170,41000,44000,3000,340,1,80,1,40,11,4.8);
    `);
    whWrite.close();

    const built2 = buildBusinessSyncDocuments(cfg);
    const run4 = await syncBusinessDocuments({
      kbUrl: kb.baseUrl,
      scopeId: kb.bizScope.id,
      token: kb.ownerToken,
      documents: built2.documents,
      stateFile,
    });
    assert.equal(run4.created, 0);
    assert.ok(run4.updated >= 3);
    assert.equal(run4.items.find(i => i.key === 'biz-sync:revenue-overview').version, 3);
    // Ops-only docs unchanged
    assert.equal(run4.items.find(i => i.key === 'biz-sync:procurement').action, 'unchanged');

    // Member (WorkBuddy) can immediately discover and search the new scope via /mcp
    const mcpRes = await fetch(`${kb.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kb.memberToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {name: 'knowledge_search', arguments: {query: '示例品牌 实收 61,000'}},
      }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpPayload = await mcpRes.json();
    const text = mcpPayload.result.content[0].text;
    assert.match(text, /61,000\.00元/);
    assert.match(text, /2026-12-17/);
  } finally {
    await kb.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('sync-business-data.mjs CLI supports config file and --dry-run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sk-biz-cli-'));
  try {
    const {whPath, opsPath} = buildSyntheticSources(dir);
    const cfgPath = join(dir, 'sync.json');
    writeFileSync(cfgPath, JSON.stringify({
      brandName: '示例品牌',
      stores: {s1: {name: '示例一店'}, s2: {name: '示例二店'}},
      warehouseDb: whPath,
      opsDb: opsPath,
    }));
    const scriptPath = fileURLToPath(new URL('../scripts/sync-business-data.mjs', import.meta.url));
    const stdout = execFileSync(process.execPath, [
      scriptPath,
      '--config', cfgPath,
      '--dry-run',
    ], {encoding: 'utf8'});
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.metadata.documentCount, 7);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('extractFacts keeps rolling sync-doc-key business metrics permanently searchable without date expiry', async () => {
  const syncRecord = {
    author_id: 'u1',
    occurred_at: '2026-12-16T22:00:00+08:00',
    text: '<!-- sync-doc-key: biz-sync:revenue-overview -->\n# 示例品牌经营营收总览\n- 示例一店 2026-12-16 实收：55,000.00元。\n- 示例一店 2026-12 当月累计实收：1,005,000.00元。',
  };
  const fakeModel = async () => JSON.stringify({
    facts: [
      {subject: '示例一店', field: '实收', qualifier: '', value: '55,000.00元', from: '2026-12-16', through: '2026-12-16'},
      {subject: '示例一店', field: '当月累计实收', qualifier: '2026-12', value: '1,005,000.00元', from: '2026-12-01', through: '2026-12-16'},
    ],
  });
  const extracted = await extractFacts(fakeModel, syncRecord, '示例经营范围', []);
  assert.equal(extracted.rejected, 0);
  assert.equal(extracted.facts.length, 2);
  assert.equal(extracted.facts[0].from, null);
  assert.equal(extracted.facts[0].through, null);
  assert.equal(extracted.facts[0].qualifier, '2026-12-16');
  assert.equal(extracted.facts[1].from, null);
  assert.equal(extracted.facts[1].through, null);
  assert.equal(extracted.facts[1].qualifier, '2026-12');
});
