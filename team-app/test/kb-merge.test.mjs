import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.mjs';
import {Auth} from '../src/auth.mjs';
import {createKnowledgeServer} from '../src/http.mjs';
import {mergeStoreKb, extractBusinessTopicTags} from '../src/kb-merge.mjs';
import {runMergeCli} from '../scripts/merge-store-kb.mjs';

test('extractBusinessTopicTags categorizes store reports, alerts, SOPs, and stocktakes accurately', () => {
  assert.ok(extractBusinessTopicTags('# 门店 2026-12-16 美团经营与客诉日报归档\n<!-- kb-key: hdd_daily_hs_2026-12-16 -->').includes('经营日报'));
  assert.ok(extractBusinessTopicTags('# 【红线客诉预警】一店 1.5星评价 <!-- kb-key: hdd-review-v2:hq:alert:1 -->').includes('客诉预警'));
  assert.ok(extractBusinessTopicTags('# 门店出品质量控制标准 SOP <!-- kb-key: hdd_sop_qc_01 -->').includes('制度SOP'));
  assert.ok(extractBusinessTopicTags('# 一店2026-11正式盘点明细台账 <!-- kb-key: hdd_mp_stocktake_1 -->').includes('盘点库存'));
});

test('mergeStoreKb dry-run, idempotent apply, tag-based ACL recall after merge, and CLI execution', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-merge-test-'));
  const targetPath = join(dir, 'target-main.sqlite');
  const sourcePath = join(dir, 'source-store.sqlite');

  try {
    // 1) Seed target main KB (simulating 5181 R&D KB)
    const targetStore = new Store(targetPath);
    const targetDefault = targetStore.defaultProject();
    const targetAuth = new Auth(targetStore, targetDefault);
    const admin = await targetAuth.register({name: '管理员', email: 'admin@example.test', department: 'IT', reason: 'init', password: 'password-123456'}, true);
    const owner = await targetAuth.register({name: '老板', email: 'owner@example.test', department: '总部', reason: 'owner', password: 'password-123456'});
    const dev = await targetAuth.register({name: '研发', email: 'dev@example.test', department: '研发', reason: 'dev', password: 'password-123456'});
    const staff1 = await targetAuth.register({name: '一店员工', email: 'staff1@example.test', department: '门店', reason: 's1', password: 'password-123456'});
    for (const u of [owner, dev, staff1]) {
      targetAuth.manage(admin, {action: 'review', id: u.id, status: 'approved', note: 'ok'});
    }
    const tenant = targetAuth.organization.manage(admin, {action: 'tenant', name: '示例公司'});
    targetAuth.organization.manage(admin, {action: 'member', tenant_id: tenant.id, user_id: owner.id, role: 'owner'});
    targetAuth.organization.manage(owner, {action: 'member', tenant_id: tenant.id, user_id: dev.id, role: 'member'});
    targetAuth.organization.manage(owner, {action: 'member', tenant_id: tenant.id, user_id: staff1.id, role: 'member'});
    const brand = targetAuth.organization.manage(owner, {action: 'brand', tenant_id: tenant.id, name: '示例品牌'});
    const store1 = targetAuth.organization.manage(owner, {action: 'store', tenant_id: tenant.id, brand_id: brand.id, name: '一店'});
    const s1StaffScope = targetAuth.organization.manage(owner, {action: 'scope', tenant_id: tenant.id, store_id: store1.id, level: 'staff', name: '一店 · 员工协作'});
    const rdScope = targetAuth.organization.manage(owner, {action: 'scope', tenant_id: tenant.id, brand_id: brand.id, level: 'staff', name: '小程序研发'});
    targetAuth.organization.manage(owner, {action: 'assignment', tenant_id: tenant.id, user_id: staff1.id, brand_id: brand.id, store_id: store1.id, role: 'staff'});

    const existingRdRec = targetStore.add(owner, rdScope.id, {
      text: '示例品牌小程序研发归档：2026-12-16 盘点模块上线并通过验收。',
      idempotency: 'rd-existing-1',
    });
    targetStore.close();

    // 2) Seed source legacy store KB (simulating 5281 store KB)
    const srcStore = new Store(sourcePath);
    const srcDefault = srcStore.defaultProject();
    const srcAuth = new Auth(srcStore, srcDefault);
    const srcAdmin = await srcAuth.register({name: '门店超管', email: 'srcadmin@example.test', department: '运营', reason: 'init', password: 'password-123456'}, true);
    const srcOwner = await srcAuth.register({name: '经营同步机器人', email: 'syncbot@example.test', department: '运营', reason: 'sync', password: 'password-123456'});
    srcAuth.manage(srcAdmin, {action: 'review', id: srcOwner.id, status: 'approved', note: 'ok'});
    const srcTenant = srcAuth.organization.manage(srcAdmin, {action: 'tenant', name: '示例门店公司'});
    srcAuth.organization.manage(srcAdmin, {action: 'member', tenant_id: srcTenant.id, user_id: srcOwner.id, role: 'owner'});
    const srcBrand = srcAuth.organization.manage(srcOwner, {action: 'brand', tenant_id: srcTenant.id, name: '示例品牌'});
    const srcStore1 = srcAuth.organization.manage(srcOwner, {action: 'store', tenant_id: srcTenant.id, brand_id: srcBrand.id, name: '一店'});
    const srcStore2 = srcAuth.organization.manage(srcOwner, {action: 'store', tenant_id: srcTenant.id, brand_id: srcBrand.id, name: '二店'});

    const srcHqExec = srcAuth.organization.manage(srcOwner, {action: 'scope', tenant_id: srcTenant.id, brand_id: srcBrand.id, level: 'executive', name: '总部·经营与高管机密库'});
    const srcHqPublic = srcAuth.organization.manage(srcOwner, {action: 'scope', tenant_id: srcTenant.id, brand_id: srcBrand.id, level: 'staff', name: '总部·公共制度与标准SOP库'});
    const srcS1Staff = srcAuth.organization.manage(srcOwner, {action: 'scope', tenant_id: srcTenant.id, store_id: srcStore1.id, level: 'staff', name: '一店·门店员工库'});
    const srcS2Mgmt = srcAuth.organization.manage(srcOwner, {action: 'scope', tenant_id: srcTenant.id, store_id: srcStore2.id, level: 'management', name: '二店·店长管理库'});

    const execDaily = srcStore.add(srcOwner, srcHqExec.id, {
      text: '# 示例品牌双店 2026-12-16 美团经营日报对比简报（高管版）\n<!-- kb-key: hdd_daily_hq_2026-12-16 -->\n双店总实收 6.8 万元。',
      occurred_at: '2026-12-16T22:20:00.000Z',
      idempotency: 'src-exec-1',
    });
    const publicSop = srcStore.add(srcOwner, srcHqPublic.id, {
      text: '# 示例品牌出品质量控制标准 SOP\n<!-- kb-key: hdd_sop_qc_01 -->\n热菜出锅温度不低于 75 度。',
      occurred_at: '2026-10-15T08:00:00.000Z',
      idempotency: 'src-sop-1',
    });
    const s1StaffGuide = srcStore.add(srcOwner, srcS1Staff.id, {
      text: '# 一店后厨每日菜品备料份数定额表\n<!-- kb-key: hdd_s1_staff_prep_quota -->\n示例品牌主力招牌菜每日备料 60 份。',
      occurred_at: '2026-12-16T21:00:00.000Z',
      idempotency: 'src-s1-1',
    });
    const s2MgmtAudit = srcStore.add(srcOwner, srcS2Mgmt.id, {
      text: '# 二店 2026-12-16 退赠菜异常审计台账\n<!-- kb-key: hdd_s2_mgmt_sensitive -->\n二店退菜金额 420 元。',
      occurred_at: '2026-12-16T21:30:00.000Z',
      idempotency: 'src-s2-1',
    });
    const withdrawnRec = srcStore.add(srcOwner, srcHqExec.id, {
      text: '已撤回的测试草稿，不应被迁入。',
      idempotency: 'src-withdrawn-1',
    });
    srcStore.withdraw(srcOwner, srcHqExec.id, {id: withdrawnRec.id, version: 1});
    srcStore.close();

    // 3) Dry-run via CLI makes zero modifications
    const dryLogs = [];
    const dryReport = runMergeCli([
      '--target', targetPath,
      '--source', sourcePath,
      '--tag-existing-scope', `${rdScope.id}=rd:研发:研发`,
    ], {log: s => dryLogs.push(s)});
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.sourceActiveRecords, 4); // withdrawn record excluded
    assert.equal(dryReport.recordsCreated, 4);
    assert.equal(dryReport.existingRetagged, 1);

    // Verify target still only has 1 record after dry-run
    const verifyDry = new Store(targetPath);
    assert.equal(verifyDry.db.prepare('SELECT COUNT(*) AS c FROM records').get().c, 1);
    verifyDry.close();

    // 4) Apply merge
    const applyReport = mergeStoreKb({
      targetDbPath: targetPath,
      sourceDbPath: sourcePath,
      tagExistingScopes: [{scopeId: rdScope.id, tagId: 'rd', tagName: '研发', topicTags: ['研发']}],
      dryRun: false,
    });
    assert.equal(applyReport.dryRun, false);
    assert.equal(applyReport.recordsCreated, 4);
    assert.equal(applyReport.recordsSkipped, 0);
    assert.equal(applyReport.integrityCheck, 'ok');
    assert.ok(applyReport.tagsCreated.includes('hq-exec'));
    assert.ok(applyReport.tagsCreated.includes('brand-public'));
    assert.ok(applyReport.tagsCreated.includes('rd'));

    // 5) Re-applying is 100% idempotent (0 new records, 4 skipped)
    const secondApply = mergeStoreKb({
      targetDbPath: targetPath,
      sourceDbPath: sourcePath,
      tagExistingScopes: [{scopeId: rdScope.id, tagId: 'rd', tagName: '研发', topicTags: ['研发']}],
      dryRun: false,
    });
    assert.equal(secondApply.recordsCreated, 0);
    assert.equal(secondApply.recordsSkipped, 4);

    // 6) Boot real HTTP server on merged unified KB and verify ACL recall!
    const mergedStore = new Store(targetPath);
    const mergedDefault = mergedStore.defaultProject();
    const server = createKnowledgeServer(mergedStore, async () => '{"facts":[]}', mergedDefault, {authRequired: true});
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
      const mergedAuth = new Auth(mergedStore, mergedDefault);
      const ownerToken = mergedAuth.session(owner.id, 'verify').token;
      const devToken = mergedAuth.session(dev.id, 'verify').token;
      const staff1Token = mergedAuth.session(staff1.id, 'verify').token;

      // Grant dev custom 'rd' tag only
      const grantRes = await fetch(`${baseUrl}/api/v1/admin/tags`, {
        method: 'POST',
        headers: {Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json'},
        body: JSON.stringify({action: 'grant', user_id: dev.id, tag_id: 'rd', role: 'reader'}),
      });
      assert.equal(grantRes.status, 200);

      const search = async (token, body) => {
        const res = await fetch(`${baseUrl}/api/v1/search`, {
          method: 'POST',
          headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
          body: JSON.stringify(body),
        });
        return {status: res.status, data: await res.json()};
      };

      // Owner searches '示例品牌' ONCE -> recalls R&D + exec daily report + SOP + store1 staff guide!
      const ownerHits = await search(ownerToken, {query: '示例品牌'});
      const ownerHitIds = ownerHits.data.records.map(r => r.id);
      assert.ok(ownerHitIds.includes(existingRdRec.id));
      assert.ok(ownerHitIds.includes(execDaily.id));
      assert.ok(ownerHitIds.includes(publicSop.id));
      assert.ok(ownerHitIds.includes(s1StaffGuide.id));
      assert.ok(!ownerHitIds.includes(withdrawnRec.id));

      // Owner filters by topic_tags: ['经营日报'] -> ONLY execDaily
      const dailyOnly = await search(ownerToken, {query: '示例品牌', topic_tags: ['经营日报']});
      assert.deepEqual(dailyOnly.data.records.map(r => r.id), [execDaily.id]);

      // Dev searches '示例品牌' -> ONLY existingRdRec (ZERO leakage of execDaily or s2MgmtAudit!)
      const devHits = await search(devToken, {query: '示例品牌'});
      assert.deepEqual(devHits.data.records.map(r => r.id), [existingRdRec.id]);
      const devTryS2 = await search(devToken, {query: '二店 退菜'});
      assert.equal(devTryS2.data.records.length, 0);

      // Staff1 (matched to 一店 · 员工协作 scope tag!) searches '示例品牌' -> sees s1StaffGuide + existingRdRec (brand staff scope), ZERO execDaily / s2MgmtAudit!
      const staff1Hits = await search(staff1Token, {query: '示例品牌'});
      const staff1HitIds = staff1Hits.data.records.map(r => r.id);
      assert.ok(staff1HitIds.includes(s1StaffGuide.id));
      assert.ok(!staff1HitIds.includes(execDaily.id));
      assert.ok(!staff1HitIds.includes(s2MgmtAudit.id));

      // Historical imported author was NOT turned into a loginable account
      const importedAccount = mergedStore.db.prepare('SELECT 1 FROM accounts WHERE user_id=?').get(srcOwner.id);
      assert.equal(importedAccount, undefined);
    } finally {
      await new Promise(resolve => server.close(resolve));
      mergedStore.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
