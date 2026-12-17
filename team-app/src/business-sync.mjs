import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const DEFAULT_MAX_DOC_CHARS = 9000;
const HARD_RECORD_MAX_CHARS = 19500;

const ASPECT_LABELS = {
  'food.taste': '口味总体',
  'food.texture': '口感软硬',
  'food.portion': '分量',
  'food.oily': '油腻偏重',
  'food.salt': '咸淡失衡',
  'food.sweet': '甜度失衡',
  'food.spicy': '辣度失衡',
  'food.fresh': '鲜度与异味',
  'food.temperature': '上桌温度',
  'food.doneness': '生熟火候',
  'food.consistency': '出品稳定性',
  'safety.foreign_object': '异物',
  'safety.illness_report': '食安不适',
  'safety.hygiene': '卫生问题',
  'queue.duration': '等位时长',
  'queue.booking': '预约取号规则',
  'service.speed': '上菜速度',
  'service.attitude': '服务态度',
  'service.accuracy': '错漏单与备注',
  'service.cleanliness': '桌面与餐具卫生',
  'env.seating': '座位与空间',
  'env.noise': '环境嘈杂',
  'env.ventilation': '油烟与通风',
  'value.price': '价格与性价比',
  'value.promotion': '优惠券与活动规则',
  'experience.expectation': '体验预期落差',
};

const PO_STATUS_LABELS = {
  confirmed: '已确认待收货',
  partially_received: '部分收货',
  received: '已收货完成',
  cancelled: '已取消',
  draft: '草稿',
  pending_approval: '待审批',
};

const RECEIPT_STATUS_LABELS = {
  posted: '已过账入库',
  pending_review: '待复核',
  draft: '草稿未提交',
  failed: '异常失败',
};

export function sha256(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

export function fmtMoney(value) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '0.00元';
  return `${n.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}元`;
}

export function fmtInt(value) {
  const n = Math.round(Number(value ?? 0));
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('en-US');
}

export function fmtNum(value, digits = 1) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('en-US', {minimumFractionDigits: digits, maximumFractionDigits: digits});
}

export function fmtPct(ratio, digits = 1) {
  const n = Number(ratio);
  if (!Number.isFinite(n)) return '-';
  return `${(n * 100).toFixed(digits)}%`;
}

export function fmtChangePct(current, previous) {
  const c = Number(current);
  const p = Number(previous);
  if (!Number.isFinite(c) || !Number.isFinite(p) || p <= 0) return '无可比基期';
  const pct = ((c - p) / p) * 100;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

export function sanitizeExcerpt(raw, maxLen = 72) {
  const cleaned = String(raw ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[手机号已脱敏]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[邮箱已脱敏]')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

export function extractSyncDocKey(text) {
  const match = /<!--\s*sync-doc-key:\s*([A-Za-z0-9_.:-]+)\s*-->/.exec(String(text ?? ''));
  return match ? match[1] : null;
}

function addDays(isoDate, delta) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(d.valueOf())) return isoDate;
  return new Date(d.valueOf() + delta * 86400000).toISOString().slice(0, 10);
}

function toOccurredAt(isoDate) {
  if (typeof isoDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return `${isoDate}T22:00:00+08:00`;
  }
  return new Date().toISOString();
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function hasColumn(db, table, column) {
  if (!hasTable(db, table)) return false;
  return db.prepare(`PRAGMA table_info(${table})`).all().some(col => col.name === column);
}

function openReadOnly(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  return new DatabaseSync(filePath, {readOnly: true});
}

function normalizeStores(stores = {}) {
  const map = new Map();
  if (stores && typeof stores === 'object') {
    for (const [key, val] of Object.entries(stores)) {
      if (typeof val === 'string') map.set(key, {key, name: val, role: 'store'});
      else if (val && typeof val === 'object') {
        map.set(key, {key, name: String(val.name || key), role: String(val.role || 'store')});
      }
    }
  }
  return map;
}

function storeLabel(storeMap, key) {
  return storeMap.get(key)?.name || key;
}

function orderedStoreKeys(storeMap, discoveredKeys) {
  const seen = new Set();
  const out = [];
  for (const key of storeMap.keys()) {
    if (discoveredKeys.includes(key) && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  for (const key of [...discoveredKeys].sort()) {
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

function normalizeMealPeriod(raw) {
  const s = String(raw ?? '').trim();
  if (s === '午市' || s === '午餐') return '午市';
  if (s === '晚市' || s === '晚餐') return '晚市';
  if (!s || s === '未设置餐段') return '其他时段';
  return s;
}

function finalizeDoc(key, title, occurredDate, lines, maxChars = DEFAULT_MAX_DOC_CHARS) {
  const limit = Math.min(Math.max(Number(maxChars) || DEFAULT_MAX_DOC_CHARS, 1000), HARD_RECORD_MAX_CHARS);
  const body = [`<!-- sync-doc-key: ${key} -->`, `# ${title}`, '', ...lines].join('\n').trim();
  const text = body.length <= limit ? body : `${body.slice(0, limit - 40).trimEnd()}\n\n（注：超出单篇长度上限部分已截断）`;
  return {
    key,
    title,
    occurredAt: toOccurredAt(occurredDate),
    latestDate: occurredDate || null,
    text,
    sha256: sha256(text),
  };
}

function queryWarehouseMetrics(whDb, fcDb, storeMap, recentDays) {
  if (!whDb || !hasTable(whDb, 'store_kpi_daily')) return null;

  const span = whDb.prepare(
    'SELECT MIN(calendar_date) AS min_date, MAX(calendar_date) AS max_date, COUNT(DISTINCT calendar_date) AS days FROM store_kpi_daily'
  ).get();
  if (!span?.max_date) return null;

  const latestDate = span.max_date;
  const start7 = addDays(latestDate, -6);
  const prev7Start = addDays(latestDate, -13);
  const prev7End = addDays(latestDate, -7);
  const startRecent = addDays(latestDate, -(recentDays - 1));
  const currentMonth = latestDate.slice(0, 7);

  const storeSpans = whDb.prepare(`
    SELECT store_key, MIN(calendar_date) AS min_date, MAX(calendar_date) AS max_date, COUNT(*) AS days
    FROM store_kpi_daily GROUP BY store_key
  `).all();
  const storeKeys = orderedStoreKeys(storeMap, storeSpans.map(r => r.store_key));

  const aggRange = (fromDate, toDate) => whDb.prepare(`
    SELECT store_key,
      COUNT(*) AS days,
      COALESCE(SUM(order_count), 0) AS orders,
      COALESCE(SUM(income), 0) AS income,
      COALESCE(SUM(amount), 0) AS amount,
      COALESCE(SUM(discount), 0) AS discount,
      COALESCE(SUM(people), 0) AS people,
      COALESCE(SUM(refund_qty), 0) AS refund_qty,
      COALESCE(SUM(refund_amount), 0) AS refund_amount,
      COALESCE(SUM(gift_qty), 0) AS gift_qty,
      COALESCE(SUM(gift_amount), 0) AS gift_amount,
      COALESCE(SUM(review_count), 0) AS reviews,
      CASE WHEN SUM(CASE WHEN avg_star IS NOT NULL AND review_count > 0 THEN review_count ELSE 0 END) > 0
        THEN SUM(CASE WHEN avg_star IS NOT NULL AND review_count > 0 THEN avg_star * review_count ELSE 0 END)
           / SUM(CASE WHEN avg_star IS NOT NULL AND review_count > 0 THEN review_count ELSE 0 END)
        ELSE AVG(avg_star) END AS avg_star
    FROM store_kpi_daily
    WHERE calendar_date >= ? AND calendar_date <= ?
    GROUP BY store_key
  `).all(fromDate, toDate);

  const latestDayRows = aggRange(latestDate, latestDate);
  const last7Rows = aggRange(start7, latestDate);
  const prev7Rows = aggRange(prev7Start, prev7End);
  const recentRows = aggRange(startRecent, latestDate);
  const mtdRows = aggRange(`${currentMonth}-01`, latestDate);

  const monthlyRows = whDb.prepare(`
    SELECT substr(calendar_date, 1, 7) AS ym, store_key,
      COUNT(*) AS days,
      MIN(calendar_date) AS min_date,
      MAX(calendar_date) AS max_date,
      COALESCE(SUM(order_count), 0) AS orders,
      COALESCE(SUM(income), 0) AS income,
      COALESCE(SUM(people), 0) AS people,
      COALESCE(SUM(refund_amount), 0) AS refund_amount,
      COALESCE(SUM(gift_amount), 0) AS gift_amount
    FROM store_kpi_daily
    GROUP BY ym, store_key
    ORDER BY ym DESC, store_key
  `).all();

  const channels = hasTable(whDb, 'channel_kpi_daily')
    ? whDb.prepare(`
        SELECT channel, COALESCE(SUM(order_count), 0) AS orders, COALESCE(SUM(income), 0) AS income
        FROM channel_kpi_daily
        WHERE calendar_date >= ? AND calendar_date <= ?
        GROUP BY channel
        ORDER BY income DESC LIMIT 8
      `).all(startRecent, latestDate)
    : [];

  let mealPeriods = [];
  if (hasTable(whDb, 'fact_orders') && hasColumn(whDb, 'fact_orders', 'meal_period')) {
    const dateCol = hasColumn(whDb, 'fact_orders', 'business_date_source') ? 'business_date_source' : 'business_date';
    const currentFilter = hasColumn(whDb, 'fact_orders', 'is_current') ? 'AND is_current = 1' : '';
    const rawPeriods = whDb.prepare(`
      SELECT meal_period, COUNT(*) AS orders, COALESCE(SUM(income), 0) AS income
      FROM fact_orders
      WHERE ${dateCol} >= ? AND ${dateCol} <= ? ${currentFilter}
      GROUP BY meal_period
    `).all(startRecent, latestDate);
    const merged = new Map();
    for (const r of rawPeriods) {
      const label = normalizeMealPeriod(r.meal_period);
      const prev = merged.get(label) || {period: label, orders: 0, income: 0};
      prev.orders += Number(r.orders || 0);
      prev.income += Number(r.income || 0);
      merged.set(label, prev);
    }
    mealPeriods = [...merged.values()].sort((a, b) => b.income - a.income);
  }

  const topDishesByStore = new Map();
  if (hasTable(whDb, 'fact_dish_rank_daily')) {
    const currentFilter = hasColumn(whDb, 'fact_dish_rank_daily', 'is_current') ? 'AND is_current = 1' : '';
    for (const sk of storeKeys) {
      topDishesByStore.set(sk, whDb.prepare(`
        SELECT dish, COALESCE(SUM(qty), 0) AS qty, COALESCE(SUM(income), 0) AS income
        FROM fact_dish_rank_daily
        WHERE store_key = ? AND business_date >= ? AND business_date <= ? ${currentFilter}
        GROUP BY dish
        ORDER BY income DESC, qty DESC LIMIT 10
      `).all(sk, startRecent, latestDate));
    }
  }

  const sensitiveSummaryByStore = new Map();
  const topRefundDishesByStore = new Map();
  if (hasTable(whDb, 'sensitive_reason_daily')) {
    for (const sk of storeKeys) {
      sensitiveSummaryByStore.set(sk, whDb.prepare(`
        SELECT operation_type, reason,
          COALESCE(SUM(record_count), 0) AS cnt,
          COALESCE(SUM(amount), 0) AS amount
        FROM sensitive_reason_daily
        WHERE store_key = ? AND calendar_date >= ? AND calendar_date <= ?
        GROUP BY operation_type, reason
        ORDER BY amount DESC, cnt DESC
      `).all(sk, startRecent, latestDate));
    }
  }
  if (hasTable(whDb, 'fact_sensitive_ops')) {
    const currentFilter = hasColumn(whDb, 'fact_sensitive_ops', 'is_current') ? 'AND is_current = 1' : '';
    for (const sk of storeKeys) {
      topRefundDishesByStore.set(sk, whDb.prepare(`
        SELECT dish, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS amount
        FROM fact_sensitive_ops
        WHERE store_key = ? AND operation_type = 'refund'
          AND operation_date >= ? AND operation_date <= ? ${currentFilter}
          AND dish IS NOT NULL AND trim(dish) != ''
        GROUP BY dish
        ORDER BY amount DESC, cnt DESC LIMIT 6
      `).all(sk, startRecent, latestDate));
    }
  }

  // Reviews & AI 33-aspect annotations
  const reviewStatsByStore = new Map();
  const negativeAspectsByStore = new Map();
  const negativeDishesByStore = new Map();
  const recentLowReviewsByStore = new Map();
  let annotationRunId = null;

  if (hasTable(whDb, 'fact_reviews')) {
    const currentFilter = hasColumn(whDb, 'fact_reviews', 'is_current') ? 'AND is_current = 1' : '';
    if (hasTable(whDb, 'review_annotation_runs')) {
      const run = whDb.prepare("SELECT annotation_run_id FROM review_annotation_runs WHERE status = 'complete' ORDER BY annotation_run_id DESC LIMIT 1").get();
      annotationRunId = run?.annotation_run_id ?? null;
    }
    for (const sk of storeKeys) {
      const s7 = whDb.prepare(`
        SELECT COUNT(*) AS cnt, AVG(star) AS avg_star,
          SUM(CASE WHEN star <= 3.5 THEN 1 ELSE 0 END) AS bad_cnt
        FROM fact_reviews
        WHERE store_key = ? AND substr(review_time, 1, 10) >= ? AND substr(review_time, 1, 10) <= ? ${currentFilter}
      `).get(sk, start7, latestDate);
      const s30 = whDb.prepare(`
        SELECT COUNT(*) AS cnt, AVG(star) AS avg_star,
          SUM(CASE WHEN star <= 3.5 THEN 1 ELSE 0 END) AS bad_cnt
        FROM fact_reviews
        WHERE store_key = ? AND substr(review_time, 1, 10) >= ? AND substr(review_time, 1, 10) <= ? ${currentFilter}
      `).get(sk, startRecent, latestDate);
      reviewStatsByStore.set(sk, {last7: s7, recent: s30});

      recentLowReviewsByStore.set(sk, whDb.prepare(`
        SELECT substr(review_time, 1, 10) AS day, star, text
        FROM fact_reviews
        WHERE store_key = ? AND star <= 3.5
          AND substr(review_time, 1, 10) >= ? AND substr(review_time, 1, 10) <= ? ${currentFilter}
          AND text IS NOT NULL AND trim(text) != ''
        ORDER BY review_time DESC LIMIT 5
      `).all(sk, startRecent, latestDate));

      if (annotationRunId !== null && hasTable(whDb, 'review_fact_annotations')) {
        negativeAspectsByStore.set(sk, whDb.prepare(`
          SELECT a.aspect, COUNT(*) AS cnt
          FROM review_fact_annotations a
          JOIN fact_reviews r ON r.review_id = a.review_id AND r.store_key = a.store_key
          WHERE a.annotation_run_id = ? AND a.store_key = ? AND a.polarity = 'negative'
            AND substr(r.review_time, 1, 10) >= ? AND substr(r.review_time, 1, 10) <= ? ${currentFilter.replace('is_current', 'r.is_current')}
          GROUP BY a.aspect
          ORDER BY cnt DESC LIMIT 6
        `).all(annotationRunId, sk, startRecent, latestDate));

        negativeDishesByStore.set(sk, whDb.prepare(`
          SELECT COALESCE(NULLIF(trim(a.target_name_canonical), ''), trim(a.target_name_raw)) AS dish, COUNT(*) AS cnt
          FROM review_fact_annotations a
          JOIN fact_reviews r ON r.review_id = a.review_id AND r.store_key = a.store_key
          WHERE a.annotation_run_id = ? AND a.store_key = ? AND a.polarity = 'negative'
            AND a.target_kind = 'dish'
            AND substr(r.review_time, 1, 10) >= ? AND substr(r.review_time, 1, 10) <= ? ${currentFilter.replace('is_current', 'r.is_current')}
            AND COALESCE(NULLIF(trim(a.target_name_canonical), ''), trim(a.target_name_raw)) IS NOT NULL
          GROUP BY dish
          ORDER BY cnt DESC LIMIT 6
        `).all(annotationRunId, sk, startRecent, latestDate));
      }
    }
  }

  // Forecast (order_forecast.sqlite + prep_forecast_runs)
  let orderForecast = [];
  if (fcDb && hasTable(fcDb, 'order_forecast_daily')) {
    const nextStart = addDays(latestDate, 1);
    const nextEnd = addDays(latestDate, 7);
    orderForecast = fcDb.prepare(`
      SELECT store_key, target_date, orders_p50, income_p50, confidence
      FROM order_forecast_daily
      WHERE target_date >= ? AND target_date <= ?
      ORDER BY target_date, store_key
    `).all(nextStart, nextEnd);
  }

  let prepForecast = null;
  if (hasTable(whDb, 'prep_forecast_runs') && hasTable(whDb, 'prep_forecast_rows')) {
    const latestRun = whDb.prepare('SELECT run_id, start_date, end_date, generated_at FROM prep_forecast_runs ORDER BY run_id DESC LIMIT 1').get();
    if (latestRun) {
      const topPrep = new Map();
      for (const sk of storeKeys) {
        topPrep.set(sk, whDb.prepare(`
          SELECT dish_name, COALESCE(SUM(COALESCE(final_forecast_qty, p50)), 0) AS total_qty
          FROM prep_forecast_rows
          WHERE run_id = ? AND store_key = ?
          GROUP BY dish_name
          ORDER BY total_qty DESC LIMIT 8
        `).all(latestRun.run_id, sk));
      }
      prepForecast = {run: latestRun, topPrep};
    }
  }

  return {
    span,
    latestDate,
    start7,
    prev7Start,
    prev7End,
    startRecent,
    recentDays,
    currentMonth,
    storeKeys,
    storeSpans,
    latestDayRows,
    last7Rows,
    prev7Rows,
    recentRows,
    mtdRows,
    monthlyRows,
    channels,
    mealPeriods,
    topDishesByStore,
    sensitiveSummaryByStore,
    topRefundDishesByStore,
    reviewStatsByStore,
    negativeAspectsByStore,
    negativeDishesByStore,
    recentLowReviewsByStore,
    annotationRunId,
    orderForecast,
    prepForecast,
  };
}

function queryOpsMetrics(opsDb, storeMap) {
  if (!opsDb) return null;

  const discovered = new Set();
  const maxDates = [];
  const trackDate = value => {
    const s = String(value ?? '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) maxDates.push(s);
  };

  // 1. Purchase Orders
  const poByStoreStatus = hasTable(opsDb, 'mp_purchase_orders')
    ? opsDb.prepare(`
        SELECT store_key, status, COUNT(*) AS cnt, MAX(substr(created_at, 1, 10)) AS max_date
        FROM mp_purchase_orders GROUP BY store_key, status
      `).all()
    : [];
  for (const r of poByStoreStatus) {
    discovered.add(r.store_key);
    trackDate(r.max_date);
  }

  // 2. Posted Receipts & Pending Receipts
  const receiptStatusRows = hasTable(opsDb, 'mp_receipt_docs')
    ? opsDb.prepare(`
        SELECT store_key, status, COUNT(*) AS cnt, MIN(biz_date) AS min_date, MAX(biz_date) AS max_date
        FROM mp_receipt_docs GROUP BY store_key, status
      `).all()
    : [];
  for (const r of receiptStatusRows) {
    discovered.add(r.store_key);
    trackDate(r.max_date);
  }

  const receiptMonthlyRows = hasTable(opsDb, 'mp_receipt_docs')
    ? opsDb.prepare(`
        SELECT store_key, substr(biz_date, 1, 7) AS ym,
          COUNT(*) AS cnt,
          SUM(CASE WHEN total_fen IS NULL THEN 1 ELSE 0 END) AS missing_amt_cnt,
          COALESCE(SUM(COALESCE(total_fen, 0)), 0) / 100.0 AS amount_yuan,
          MIN(biz_date) AS min_date,
          MAX(biz_date) AS max_date
        FROM mp_receipt_docs
        WHERE status = 'posted' AND biz_date IS NOT NULL AND length(biz_date) >= 7
        GROUP BY store_key, ym
        ORDER BY ym DESC, store_key
      `).all()
    : [];

  const topSuppliersByStore = new Map();
  if (hasTable(opsDb, 'mp_receipt_docs')) {
    const receiptStores = [...new Set(receiptMonthlyRows.map(r => r.store_key))];
    const hasSupTable = hasTable(opsDb, 'mp_suppliers');
    for (const sk of receiptStores) {
      const latestBiz = receiptMonthlyRows.find(r => r.store_key === sk)?.max_date;
      if (!latestBiz) continue;
      const from30 = addDays(latestBiz, -29);
      const sql = hasSupTable
        ? `SELECT COALESCE(NULLIF(trim(s.short_name), ''), NULLIF(trim(d.supplier_name), ''), '未命名供应商') AS supplier,
             COUNT(*) AS cnt, COALESCE(SUM(COALESCE(d.total_fen, 0)), 0) / 100.0 AS amount_yuan
           FROM mp_receipt_docs d
           LEFT JOIN mp_suppliers s ON s.supplier_id = d.supplier_id
           WHERE d.store_key = ? AND d.status = 'posted' AND d.biz_date >= ? AND d.biz_date <= ?
           GROUP BY supplier ORDER BY amount_yuan DESC, cnt DESC LIMIT 6`
        : `SELECT COALESCE(NULLIF(trim(supplier_name), ''), '未命名供应商') AS supplier,
             COUNT(*) AS cnt, COALESCE(SUM(COALESCE(total_fen, 0)), 0) / 100.0 AS amount_yuan
           FROM mp_receipt_docs
           WHERE store_key = ? AND status = 'posted' AND biz_date >= ? AND biz_date <= ?
           GROUP BY supplier ORDER BY amount_yuan DESC, cnt DESC LIMIT 6`;
      topSuppliersByStore.set(sk, {fromDate: from30, toDate: latestBiz, rows: opsDb.prepare(sql).all(sk, from30, latestBiz)});
    }
  }

  // 3. Platform self purchases & Transfers
  const selfPurchases = hasTable(opsDb, 'mp_platform_self_purchases')
    ? opsDb.prepare(`
        SELECT store_key, platform, COUNT(*) AS cnt,
          COALESCE(SUM(COALESCE(amount_fen, 0)), 0) / 100.0 AS amount_yuan,
          MAX(biz_date) AS max_date
        FROM mp_platform_self_purchases
        WHERE reversed_at IS NULL
        GROUP BY store_key, platform
      `).all()
    : [];
  for (const r of selfPurchases) {
    discovered.add(r.store_key);
    trackDate(r.max_date);
  }

  const transfers = hasTable(opsDb, 'mp_warehouse_transfer_orders')
    ? opsDb.prepare(`
        SELECT status, COUNT(*) AS cnt,
          SUM(CASE WHEN COALESCE(has_discrepancy, 0) != 0 THEN 1 ELSE 0 END) AS disc_cnt,
          MAX(substr(requested_at, 1, 10)) AS max_date
        FROM mp_warehouse_transfer_orders GROUP BY status
      `).all()
    : [];
  for (const r of transfers) trackDate(r.max_date);

  // 4. Locations & Inventory balance
  const locations = hasTable(opsDb, 'mp_locations')
    ? opsDb.prepare('SELECT location_id, store_key, name, type FROM mp_locations WHERE COALESCE(is_active, 1) = 1 ORDER BY store_key, name').all()
    : [];
  for (const l of locations) discovered.add(l.store_key);

  const invSummaryByStore = [];
  const topInvItemsByStore = new Map();
  if (hasTable(opsDb, 'mp_inventory_balance')) {
    const hasMat = hasTable(opsDb, 'mp_materials');
    const summarySql = hasMat
      ? `SELECT b.store_key,
           COUNT(*) AS total_rows,
           SUM(CASE WHEN b.qty > 0 THEN 1 ELSE 0 END) AS pos_rows,
           SUM(CASE WHEN b.qty < 0 THEN 1 ELSE 0 END) AS neg_rows,
           COALESCE(SUM(CASE WHEN b.qty > 0 THEN b.qty * COALESCE(NULLIF(b.unit_cost_last, 0), NULLIF(m.unit_cost_last, 0), 0) ELSE 0 END), 0) AS est_value,
           MAX(substr(b.updated_at, 1, 10)) AS max_date
         FROM mp_inventory_balance b
         LEFT JOIN mp_materials m ON m.material_id = b.material_id AND m.store_key = b.store_key
         GROUP BY b.store_key`
      : `SELECT store_key,
           COUNT(*) AS total_rows,
           SUM(CASE WHEN qty > 0 THEN 1 ELSE 0 END) AS pos_rows,
           SUM(CASE WHEN qty < 0 THEN 1 ELSE 0 END) AS neg_rows,
           COALESCE(SUM(CASE WHEN qty > 0 THEN qty * COALESCE(unit_cost_last, 0) ELSE 0 END), 0) AS est_value,
           MAX(substr(updated_at, 1, 10)) AS max_date
         FROM mp_inventory_balance
         GROUP BY store_key`;
    for (const r of opsDb.prepare(summarySql).all()) {
      invSummaryByStore.push(r);
      discovered.add(r.store_key);
      trackDate(r.max_date);
      if (hasMat) {
        topInvItemsByStore.set(r.store_key, opsDb.prepare(`
          SELECT COALESCE(NULLIF(trim(m.name), ''), b.material_id) AS name,
            SUM(b.qty) AS qty,
            COALESCE(MAX(b.unit), MAX(m.default_unit), '') AS unit,
            SUM(b.qty * COALESCE(NULLIF(b.unit_cost_last, 0), NULLIF(m.unit_cost_last, 0), 0)) AS est_value
          FROM mp_inventory_balance b
          LEFT JOIN mp_materials m ON m.material_id = b.material_id AND m.store_key = b.store_key
          WHERE b.store_key = ? AND b.qty > 0
          GROUP BY name
          ORDER BY est_value DESC LIMIT 6
        `).all(r.store_key));
      }
    }
  }

  // 5. Daily inventory runs & sales material usage
  const dailyInvRuns = hasTable(opsDb, 'mp_daily_inventory_runs')
    ? opsDb.prepare(`
        SELECT r.store_key, r.as_of_date, r.run_id,
          (SELECT COUNT(*) FROM mp_daily_inventory_lines l WHERE l.run_id = r.run_id) AS line_cnt,
          (SELECT SUM(CASE WHEN l.estimated_qty < 0 THEN 1 ELSE 0 END) FROM mp_daily_inventory_lines l WHERE l.run_id = r.run_id) AS neg_est_cnt
        FROM mp_daily_inventory_runs r
        JOIN (SELECT store_key, MAX(as_of_date) AS max_d FROM mp_daily_inventory_runs GROUP BY store_key) latest
          ON latest.store_key = r.store_key AND latest.max_d = r.as_of_date
        GROUP BY r.store_key
      `).all()
    : [];
  for (const r of dailyInvRuns) trackDate(r.as_of_date);

  const salesUsage = hasTable(opsDb, 'mp_sales_daily_material_usage')
    ? opsDb.prepare(`
        SELECT store_key, COUNT(*) AS days, MIN(biz_date) AS min_date, MAX(biz_date) AS max_date
        FROM mp_sales_daily_material_usage GROUP BY store_key
      `).all()
    : [];
  for (const r of salesUsage) trackDate(r.max_date);

  // 6. Stocktake batches
  const stocktakeApproved = hasTable(opsDb, 'mp_stocktake_batches')
    ? opsDb.prepare(`
        SELECT b.store_key, b.batch_id, b.count_date, b.mode,
          (SELECT COUNT(*) FROM mp_stocktake_items i WHERE i.batch_id = b.batch_id) AS item_cnt,
          (SELECT COUNT(*) FROM mp_stocktake_items i WHERE i.batch_id = b.batch_id AND COALESCE(i.qty, 0) > 0) AS nonzero_cnt
        FROM mp_stocktake_batches b
        WHERE b.status = 'approved'
        ORDER BY b.count_date DESC, b.updated_at DESC
      `).all()
    : [];
  const stocktakePending = hasTable(opsDb, 'mp_stocktake_batches')
    ? opsDb.prepare(`
        SELECT store_key, status, COUNT(*) AS cnt, MAX(count_date) AS max_date
        FROM mp_stocktake_batches WHERE status != 'approved' GROUP BY store_key, status
      `).all()
    : [];
  for (const r of stocktakeApproved) trackDate(r.count_date);

  // 7. Dish margins, recipe coverage, and material cost / quote changes
  const marginByStore = new Map();
  if (hasTable(opsDb, 'mp_dish_margin_baselines')) {
    const stores = opsDb.prepare('SELECT DISTINCT store_key FROM mp_dish_margin_baselines').all().map(r => r.store_key);
    for (const sk of stores) {
      const summary = opsDb.prepare(`
        SELECT COUNT(*) AS cnt, AVG(margin_rate) AS avg_margin,
          MIN(margin_rate) AS min_margin, MAX(margin_rate) AS max_margin,
          MAX(substr(updated_at, 1, 10)) AS max_date
        FROM mp_dish_margin_baselines
        WHERE store_key = ? AND margin_rate IS NOT NULL
      `).get(sk);
      if (!summary?.cnt) continue;
      discovered.add(sk);
      trackDate(summary.max_date);
      const lowest = opsDb.prepare(`
        SELECT dish_name, cost_fen, price_fen, margin_rate
        FROM mp_dish_margin_baselines
        WHERE store_key = ? AND margin_rate IS NOT NULL
        ORDER BY margin_rate ASC LIMIT 5
      `).all(sk);
      const highest = opsDb.prepare(`
        SELECT dish_name, cost_fen, price_fen, margin_rate
        FROM mp_dish_margin_baselines
        WHERE store_key = ? AND margin_rate IS NOT NULL
        ORDER BY margin_rate DESC LIMIT 5
      `).all(sk);
      marginByStore.set(sk, {summary, lowest, highest});
    }
  }

  const recipeCoverage = [];
  if (hasTable(opsDb, 'mp_dish_catalogue') && hasTable(opsDb, 'mp_dish_recipe_versions')) {
    const rows = opsDb.prepare(`
      SELECT c.store_key,
        COUNT(*) AS dish_cnt,
        SUM(CASE WHEN EXISTS(SELECT 1 FROM mp_dish_recipe_versions v WHERE v.store_key = c.store_key AND v.dish_id = c.id) THEN 1 ELSE 0 END) AS recipe_cnt,
        MAX(substr(c.updated_at, 1, 10)) AS max_date
      FROM mp_dish_catalogue c
      WHERE c.deleted_at IS NULL
      GROUP BY c.store_key
    `).all();
    for (const r of rows) {
      recipeCoverage.push(r);
      discovered.add(r.store_key);
      trackDate(r.max_date);
    }
  }

  const costUpdatesByStore = hasTable(opsDb, 'mp_store_material_costs')
    ? opsDb.prepare(`
        SELECT store_key, COUNT(*) AS cnt, MAX(substr(updated_at, 1, 10)) AS max_date
        FROM mp_store_material_costs GROUP BY store_key
      `).all()
    : [];
  for (const r of costUpdatesByStore) trackDate(r.max_date);

  let quoteChanges = [];
  if (hasTable(opsDb, 'mp_quote_versions') && hasTable(opsDb, 'mp_supply_relations') && hasTable(opsDb, 'mp_materials')) {
    quoteChanges = opsDb.prepare(`
      WITH ranked AS (
        SELECT relation_id, quote_fen, created_at,
          ROW_NUMBER() OVER (PARTITION BY relation_id ORDER BY created_at DESC, quote_id DESC) AS rn
        FROM mp_quote_versions
        WHERE quote_fen IS NOT NULL AND quote_fen > 0
      )
      SELECT sr.store_key, m.name AS material_name, sr.pack_unit,
        r1.quote_fen / 100.0 AS latest_yuan,
        r2.quote_fen / 100.0 AS prev_yuan,
        ((r1.quote_fen - r2.quote_fen) * 100.0 / r2.quote_fen) AS pct_change,
        substr(r1.created_at, 1, 10) AS changed_date
      FROM ranked r1
      JOIN ranked r2 ON r2.relation_id = r1.relation_id AND r2.rn = 2
      JOIN mp_supply_relations sr ON sr.relation_id = r1.relation_id
      LEFT JOIN mp_materials m ON m.material_id = sr.material_id AND m.store_key = sr.store_key
      WHERE r1.rn = 1 AND r2.quote_fen > 0 AND ABS((r1.quote_fen - r2.quote_fen) * 100.0 / r2.quote_fen) >= 5
      ORDER BY r1.created_at DESC, ABS((r1.quote_fen - r2.quote_fen) * 100.0 / r2.quote_fen) DESC
      LIMIT 10
    `).all();
  }

  const latestDate = maxDates.length ? [...maxDates].sort().at(-1) : null;
  const storeKeys = orderedStoreKeys(storeMap, [...discovered]);

  return {
    latestDate,
    storeKeys,
    poByStoreStatus,
    receiptStatusRows,
    receiptMonthlyRows,
    topSuppliersByStore,
    selfPurchases,
    transfers,
    locations,
    invSummaryByStore,
    topInvItemsByStore,
    dailyInvRuns,
    salesUsage,
    stocktakeApproved,
    stocktakePending,
    marginByStore,
    recipeCoverage,
    costUpdatesByStore,
    quoteChanges,
  };
}

function sumRows(rows) {
  let orders = 0;
  let income = 0;
  let amount = 0;
  let people = 0;
  let refundAmount = 0;
  let giftAmount = 0;
  let reviews = 0;
  let weightedStar = 0;
  let starDenom = 0;
  for (const r of rows) {
    orders += Number(r.orders || 0);
    income += Number(r.income || 0);
    amount += Number(r.amount || 0);
    people += Number(r.people || 0);
    refundAmount += Number(r.refund_amount || 0);
    giftAmount += Number(r.gift_amount || 0);
    const rev = Number(r.reviews || 0);
    reviews += rev;
    if (r.avg_star !== null && r.avg_star !== undefined && rev > 0) {
      weightedStar += Number(r.avg_star) * rev;
      starDenom += rev;
    }
  }
  return {
    orders,
    income,
    amount,
    people,
    refundAmount,
    giftAmount,
    reviews,
    avgStar: starDenom > 0 ? weightedStar / starDenom : null,
  };
}

function buildRevenueDoc(brandName, storeMap, wh, maxChars) {
  const lines = [];
  const totalDay = sumRows(wh.latestDayRows);
  const total7 = sumRows(wh.last7Rows);
  const totalPrev7 = sumRows(wh.prev7Rows);
  const totalRecent = sumRows(wh.recentRows);
  const totalMtd = sumRows(wh.mtdRows);

  lines.push(`> 数据来源：每日自动同步经营数仓（覆盖 ${wh.span.min_date} 至 ${wh.latestDate}，共 ${wh.span.days} 天）。`);
  lines.push('');
  lines.push('## 一、最新营业日与近7天/近30天核心营收');
  lines.push(
    `- ${brandName}全品牌最新营业日（${wh.latestDate}）实收：${fmtMoney(totalDay.income)}，订单数：${fmtInt(totalDay.orders)}单，客单价：${totalDay.orders ? fmtMoney(totalDay.income / totalDay.orders) : '-'}，客流：${fmtInt(totalDay.people)}人，退菜：${fmtMoney(totalDay.refundAmount)}，赠菜：${fmtMoney(totalDay.giftAmount)}。`
  );
  for (const sk of wh.storeKeys) {
    const r = wh.latestDayRows.find(x => x.store_key === sk);
    if (!r) continue;
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, sk)}最新营业日（${wh.latestDate}）实收：${fmtMoney(r.income)}，订单数：${fmtInt(r.orders)}单，客单价：${r.orders ? fmtMoney(r.income / r.orders) : '-'}，客流：${fmtInt(r.people)}人，退菜：${fmtMoney(r.refund_amount)}，赠菜：${fmtMoney(r.gift_amount)}，当日评价均分：${r.avg_star ? `${fmtNum(r.avg_star, 2)}分（${fmtInt(r.reviews)}条）` : '暂无'}。`
    );
  }
  lines.push(
    `- ${brandName}全品牌近7天（${wh.start7} 至 ${wh.latestDate}）累计实收：${fmtMoney(total7.income)}（环比前7天 ${fmtChangePct(total7.income, totalPrev7.income)}），累计订单：${fmtInt(total7.orders)}单，日均实收：${fmtMoney(total7.income / 7)}。`
  );
  for (const sk of wh.storeKeys) {
    const r7 = wh.last7Rows.find(x => x.store_key === sk);
    const p7 = wh.prev7Rows.find(x => x.store_key === sk);
    if (!r7) continue;
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, sk)}近7天（${wh.start7} 至 ${wh.latestDate}）实收：${fmtMoney(r7.income)}（环比 ${fmtChangePct(r7.income, p7?.income)}），订单：${fmtInt(r7.orders)}单，日均实收：${fmtMoney(r7.income / Math.max(1, r7.days))}。`
    );
  }
  lines.push(
    `- ${brandName}全品牌近${wh.recentDays}天（${wh.startRecent} 至 ${wh.latestDate}）累计实收：${fmtMoney(totalRecent.income)}，订单：${fmtInt(totalRecent.orders)}单，客单价：${totalRecent.orders ? fmtMoney(totalRecent.income / totalRecent.orders) : '-'}，日均实收：${fmtMoney(totalRecent.income / wh.recentDays)}。`
  );
  lines.push(
    `- ${brandName}全品牌 ${wh.currentMonth} 当月累计（截至 ${wh.latestDate}）实收：${fmtMoney(totalMtd.income)}，订单：${fmtInt(totalMtd.orders)}单。`
  );

  lines.push('');
  lines.push('## 二、近6个月月度营收趋势（按店对比）');
  const months = [...new Set(wh.monthlyRows.map(r => r.ym))].slice(0, 6);
  for (const ym of months) {
    const rows = wh.monthlyRows.filter(r => r.ym === ym);
    const total = sumRows(rows);
    const maxDay = rows.map(r => r.max_date).sort().at(-1);
    const tag = ym === wh.currentMonth ? `截至 ${maxDay}` : `共 ${Math.max(...rows.map(r => Number(r.days || 0)))} 天`;
    const perStore = wh.storeKeys
      .map(sk => {
        const sr = rows.find(x => x.store_key === sk);
        return sr ? `${storeLabel(storeMap, sk)} ${fmtMoney(sr.income)}（${fmtInt(sr.orders)}单）` : null;
      })
      .filter(Boolean)
      .join('；');
    lines.push(`- ${brandName} ${ym}（${tag}）全品牌实收：${fmtMoney(total.income)}，订单：${fmtInt(total.orders)}单；分店：${perStore}。`);
  }

  if (wh.channels.length) {
    const chTotal = wh.channels.reduce((s, r) => s + Number(r.income || 0), 0);
    lines.push('');
    lines.push(`## 三、近${wh.recentDays}天营收渠道与餐段结构`);
    lines.push(
      `- 渠道构成：${wh.channels
        .slice(0, 6)
        .map(r => `${r.channel} ${fmtMoney(r.income)}（占比 ${fmtPct(chTotal ? r.income / chTotal : 0)}，${fmtInt(r.orders)}单）`)
        .join('；')}。`
    );
  }
  if (wh.mealPeriods.length) {
    const mpTotal = wh.mealPeriods.reduce((s, r) => s + Number(r.income || 0), 0);
    lines.push(
      `- 餐段构成：${wh.mealPeriods
        .map(r => `${r.period} ${fmtMoney(r.income)}（占比 ${fmtPct(mpTotal ? r.income / mpTotal : 0)}，${fmtInt(r.orders)}单）`)
        .join('；')}。`
    );
  }

  return finalizeDoc('biz-sync:revenue-overview', `${brandName}经营营收总览与月度趋势（截至 ${wh.latestDate}）`, wh.latestDate, lines, maxChars);
}

function buildDishesAndForecastDoc(brandName, storeMap, wh, maxChars) {
  const lines = [];
  lines.push(`> 数据窗口：近${wh.recentDays}天（${wh.startRecent} 至 ${wh.latestDate}）菜品销售与退赠异常 + 最新未来7天预测。`);
  lines.push('');
  lines.push(`## 一、近${wh.recentDays}天畅销菜品 TOP 8`);
  for (const sk of wh.storeKeys) {
    const dishes = wh.topDishesByStore.get(sk) || [];
    if (!dishes.length) continue;
    const summary = dishes
      .slice(0, 8)
      .map((d, i) => `${i + 1}.${d.dish}（${fmtInt(d.qty)}份/${fmtMoney(d.income)}）`)
      .join('；');
    lines.push(`- ${brandName} · ${storeLabel(storeMap, sk)}近${wh.recentDays}天畅销菜品：${summary}。`);
  }

  lines.push('');
  lines.push(`## 二、近${wh.recentDays}天退菜与赠菜异常统计`);
  for (const sk of wh.storeKeys) {
    const sens = wh.sensitiveSummaryByStore.get(sk) || [];
    const refunds = sens.filter(r => r.operation_type === 'refund');
    const gifts = sens.filter(r => r.operation_type === 'gift');
    const refundAmt = refunds.reduce((s, r) => s + Number(r.amount || 0), 0);
    const refundCnt = refunds.reduce((s, r) => s + Number(r.cnt || 0), 0);
    const giftAmt = gifts.reduce((s, r) => s + Number(r.amount || 0), 0);
    const giftCnt = gifts.reduce((s, r) => s + Number(r.cnt || 0), 0);
    const topReasons = refunds
      .slice(0, 4)
      .map(r => `${r.reason || '未填原因'}（${fmtInt(r.cnt)}笔/${fmtMoney(r.amount)}）`)
      .join('、');
    const topDishes = (wh.topRefundDishesByStore.get(sk) || [])
      .slice(0, 5)
      .map(d => `${d.dish}（${fmtInt(d.cnt)}笔/${fmtMoney(d.amount)}）`)
      .join('、');
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, sk)}近${wh.recentDays}天退菜累计：${fmtInt(refundCnt)}笔 / ${fmtMoney(refundAmt)}，赠菜累计：${fmtInt(giftCnt)}笔 / ${fmtMoney(giftAmt)}。主要退菜原因：${topReasons || '暂无'}。`
    );
    if (topDishes) {
      lines.push(`- ${brandName} · ${storeLabel(storeMap, sk)}退菜金额最高菜品：${topDishes}。`);
    }
  }

  if (wh.orderForecast.length) {
    lines.push('');
    lines.push('## 三、未来7天 AI 营收与订单预测（P50）');
    const dates = [...new Set(wh.orderForecast.map(r => r.target_date))].sort();
    const totalIncome = wh.orderForecast.reduce((s, r) => s + Number(r.income_p50 || 0), 0);
    const totalOrders = wh.orderForecast.reduce((s, r) => s + Number(r.orders_p50 || 0), 0);
    lines.push(
      `- ${brandName}全品牌未来7天（${dates[0]} 至 ${dates.at(-1)}）预计总实收（P50）：${fmtMoney(totalIncome)}，预计总订单：${fmtInt(totalOrders)}单。`
    );
    for (const sk of wh.storeKeys) {
      const rows = wh.orderForecast.filter(r => r.store_key === sk);
      if (!rows.length) continue;
      const inc = rows.reduce((s, r) => s + Number(r.income_p50 || 0), 0);
      const ord = rows.reduce((s, r) => s + Number(r.orders_p50 || 0), 0);
      const peak = [...rows].sort((a, b) => Number(b.income_p50 || 0) - Number(a.income_p50 || 0))[0];
      lines.push(
        `- ${brandName} · ${storeLabel(storeMap, sk)}未来7天预测实收：${fmtMoney(inc)}（${fmtInt(ord)}单），预计峰值日：${peak.target_date}（${fmtMoney(peak.income_p50)} / ${fmtInt(peak.orders_p50)}单）。`
      );
    }
  }

  if (wh.prepForecast?.run) {
    lines.push('');
    lines.push(`## 四、备料预测主力菜品（${wh.prepForecast.run.start_date} 至 ${wh.prepForecast.run.end_date}）`);
    for (const sk of wh.storeKeys) {
      const dishes = wh.prepForecast.topPrep.get(sk) || [];
      if (!dishes.length) continue;
      lines.push(
        `- ${brandName} · ${storeLabel(storeMap, sk)}7天备料需求最高菜品：${dishes
          .slice(0, 6)
          .map(d => `${d.dish_name}（约${fmtInt(d.total_qty)}份）`)
          .join('、')}。`
      );
    }
  }

  return finalizeDoc('biz-sync:dishes-forecast', `${brandName}畅销菜品、退赠异常与7天预测（截至 ${wh.latestDate}）`, wh.latestDate, lines, maxChars);
}

function buildReviewsDoc(brandName, storeMap, wh, maxChars) {
  const lines = [];
  lines.push(`> 数据窗口：近7天（${wh.start7} 至 ${wh.latestDate}）与近${wh.recentDays}天（${wh.startRecent} 至 ${wh.latestDate}）顾客评价及 AI 语义诊断。`);
  lines.push('');
  lines.push('## 一、双店口碑评分与中差评率');
  for (const sk of wh.storeKeys) {
    const stat = wh.reviewStatsByStore.get(sk);
    if (!stat) continue;
    const r7 = stat.last7;
    const r30 = stat.recent;
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, sk)}近7天评价：${fmtInt(r7?.cnt)}条，均分 ${r7?.avg_star ? fmtNum(r7.avg_star, 2) : '-'}分，中差评（<=3.5星）${fmtInt(r7?.bad_cnt)}条（占比 ${r7?.cnt ? fmtPct(r7.bad_cnt / r7.cnt) : '0.0%'}）。`
    );
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, sk)}近${wh.recentDays}天评价：${fmtInt(r30?.cnt)}条，均分 ${r30?.avg_star ? fmtNum(r30.avg_star, 2) : '-'}分，中差评（<=3.5星）${fmtInt(r30?.bad_cnt)}条（占比 ${r30?.cnt ? fmtPct(r30.bad_cnt / r30.cnt) : '0.0%'}）。`
    );
  }

  lines.push('');
  lines.push(`## 二、近${wh.recentDays}天 AI 负面维度与差评点名菜品`);
  for (const sk of wh.storeKeys) {
    const aspects = wh.negativeAspectsByStore.get(sk) || [];
    const dishes = wh.negativeDishesByStore.get(sk) || [];
    if (aspects.length) {
      lines.push(
        `- ${brandName} · ${storeLabel(storeMap, sk)}负面反馈最高维度：${aspects
          .map(a => `${ASPECT_LABELS[a.aspect] || a.aspect}（${fmtInt(a.cnt)}次）`)
          .join('、')}。`
      );
    }
    if (dishes.length) {
      lines.push(
        `- ${brandName} · ${storeLabel(storeMap, sk)}差评点名最多菜品：${dishes
          .map(d => `${d.dish}（${fmtInt(d.cnt)}次）`)
          .join('、')}。`
      );
    }
  }

  lines.push('');
  lines.push('## 三、近期低分评价脱敏摘录（<=3.5星）');
  let anyLow = false;
  for (const sk of wh.storeKeys) {
    const lows = wh.recentLowReviewsByStore.get(sk) || [];
    for (const rev of lows.slice(0, 4)) {
      const excerpt = sanitizeExcerpt(rev.text, 68);
      if (!excerpt) continue;
      anyLow = true;
      lines.push(`- [${storeLabel(storeMap, sk)} ${rev.day} ${fmtNum(rev.star, 1)}星] ${excerpt}`);
    }
  }
  if (!anyLow) lines.push('- 近30天暂无低分文本评价记录。');

  return finalizeDoc('biz-sync:reviews', `${brandName}顾客口碑评分与AI差评诊断（截至 ${wh.latestDate}）`, wh.latestDate, lines, maxChars);
}

function buildProcurementDoc(brandName, storeMap, ops, maxChars) {
  const lines = [];
  lines.push(`> 数据来源：生产业务库只读一致性快照（最新业务日期：${ops.latestDate || '未知'}；各店实际更新日期在下方分别标明）。`);
  lines.push('');
  lines.push('## 一、各店采购单状态统计');
  const poStores = orderedStoreKeys(storeMap, [...new Set(ops.poByStoreStatus.map(r => r.store_key))]);
  if (!poStores.length) {
    lines.push('- 暂无采购单记录。');
  } else {
    for (const sk of poStores) {
      const rows = ops.poByStoreStatus.filter(r => r.store_key === sk);
      const latest = rows.map(r => r.max_date).filter(Boolean).sort().at(-1) || '未知';
      const total = rows.reduce((s, r) => s + Number(r.cnt || 0), 0);
      const breakdown = rows
        .map(r => `${PO_STATUS_LABELS[r.status] || r.status} ${fmtInt(r.cnt)}单`)
        .join('、');
      lines.push(`- ${brandName} · ${storeLabel(storeMap, sk)}采购单（最新下单日期 ${latest}）：累计 ${fmtInt(total)}单（${breakdown}）。`);
    }
  }

  lines.push('');
  lines.push('## 二、已过账收货入库金额与待核单据');
  const recStores = orderedStoreKeys(storeMap, [...new Set(ops.receiptStatusRows.map(r => r.store_key))]);
  for (const sk of recStores) {
    const statusRows = ops.receiptStatusRows.filter(r => r.store_key === sk);
    const posted = statusRows.find(r => r.status === 'posted');
    const pending = statusRows.filter(r => r.status !== 'posted');
    const pendingDesc = pending.length
      ? pending.map(r => `${RECEIPT_STATUS_LABELS[r.status] || r.status} ${fmtInt(r.cnt)}单`).join('、')
      : '无待处理单据';
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, sk)}收货单状态：已过账 ${fmtInt(posted?.cnt || 0)}单（覆盖 ${posted?.min_date || '-'} 至 ${posted?.max_date || '-'}）；未完结：${pendingDesc}。`
    );
    const months = ops.receiptMonthlyRows.filter(r => r.store_key === sk).slice(0, 4);
    if (months.length) {
      lines.push(
        `- ${brandName} · ${storeLabel(storeMap, sk)}近期按月已过账采购入库额：${months
          .map(m => `${m.ym}（截至 ${m.max_date}）${fmtMoney(m.amount_yuan)}/${fmtInt(m.cnt)}单${m.missing_amt_cnt ? `（含${m.missing_amt_cnt}单待补金额）` : ''}`)
          .join('；')}。`
      );
    }
    const sup = ops.topSuppliersByStore.get(sk);
    if (sup?.rows?.length) {
      lines.push(
        `- ${brandName} · ${storeLabel(storeMap, sk)}近30天活跃窗口（${sup.fromDate} 至 ${sup.toDate}）核心供货商 TOP 5：${sup.rows
          .slice(0, 5)
          .map(s => `${s.supplier}（${fmtMoney(s.amount_yuan)}/${fmtInt(s.cnt)}单）`)
          .join('、')}。`
      );
    }
  }

  if (ops.selfPurchases.length || ops.transfers.length) {
    lines.push('');
    lines.push('## 三、平台自采与仓店调拨');
    for (const sp of ops.selfPurchases) {
      lines.push(
        `- ${brandName} · ${storeLabel(storeMap, sp.store_key)}平台自采（${sp.platform}，最新 ${sp.max_date}）：${fmtInt(sp.cnt)}单，合计 ${fmtMoney(sp.amount_yuan)}。`
      );
    }
    if (ops.transfers.length) {
      lines.push(
        `- 仓店调拨单：${ops.transfers
          .map(t => `${PO_STATUS_LABELS[t.status] || t.status} ${fmtInt(t.cnt)}单（差异单 ${fmtInt(t.disc_cnt)}单，最新 ${t.max_date || '-'}）`)
          .join('；')}。`
      );
    }
  }

  return finalizeDoc('biz-sync:procurement', `${brandName}采购下单、收货入库与供应商台账（最新 ${ops.latestDate || '未知'}）`, ops.latestDate, lines, maxChars);
}

function buildInventoryStocktakeDoc(brandName, storeMap, ops, maxChars) {
  const lines = [];
  lines.push(`> 数据来源：生产业务库只读一致性快照（库存结存、日估算、销量耗用与正式盘点归档）。`);
  lines.push('');
  lines.push('## 一、各店当前账面库存结存与库位');
  if (ops.locations.length) {
    const byStore = new Map();
    for (const loc of ops.locations) {
      const list = byStore.get(loc.store_key) || [];
      list.push(loc.name);
      byStore.set(loc.store_key, list);
    }
    for (const [sk, names] of byStore) {
      lines.push(`- ${brandName} · ${storeLabel(storeMap, sk)}启用库位：${names.join('、')}。`);
    }
  }
  for (const inv of ops.invSummaryByStore) {
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, inv.store_key)}账面库存（最新更新 ${inv.max_date || '未知'}）：在册物料 ${fmtInt(inv.total_rows)}项，正库存 ${fmtInt(inv.pos_rows)}项，负库存异常 ${fmtInt(inv.neg_rows)}项，正库存按最近进价估值约 ${fmtMoney(inv.est_value)}。`
    );
    const tops = ops.topInvItemsByStore.get(inv.store_key) || [];
    if (tops.length) {
      lines.push(
        `- ${brandName} · ${storeLabel(storeMap, inv.store_key)}高价值库存主力物料：${tops
          .slice(0, 6)
          .map(t => `${t.name}（${fmtNum(t.qty, 1)}${t.unit} / 约${fmtMoney(t.est_value)}）`)
          .join('、')}。`
      );
    }
  }

  lines.push('');
  lines.push('## 二、每日结存估算、销量扣料与正式盘点');
  for (const run of ops.dailyInvRuns) {
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, run.store_key)}最新日结存估算日期：${run.as_of_date}，跟踪物料 ${fmtInt(run.line_cnt)}项，估算余量偏负异常 ${fmtInt(run.neg_est_cnt)}项。`
    );
  }
  for (const usage of ops.salesUsage) {
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, usage.store_key)}销量理论耗料记录：共 ${fmtInt(usage.days)}天（覆盖 ${usage.min_date} 至 ${usage.max_date}）。`
    );
  }
  const latestApprovedByStore = new Map();
  for (const b of ops.stocktakeApproved) {
    if (!latestApprovedByStore.has(b.store_key)) latestApprovedByStore.set(b.store_key, b);
  }
  for (const [sk, b] of latestApprovedByStore) {
    const pend = ops.stocktakePending.filter(p => p.store_key === sk);
    const pendDesc = pend.length ? `；另有未审结草稿 ${pend.map(p => `${p.status} ${p.cnt}批（最新 ${p.max_date || '-'}）`).join('、')}` : '';
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, sk)}最近一次已审核正式盘点：${b.count_date}（共 ${fmtInt(b.item_cnt)}项，有量 ${fmtInt(b.nonzero_cnt)}项）${pendDesc}。`
    );
  }

  return finalizeDoc('biz-sync:inventory-stocktake', `${brandName}库存结存、消耗与正式盘点总览（最新 ${ops.latestDate || '未知'}）`, ops.latestDate, lines, maxChars);
}

function buildMarginAndCostDoc(brandName, storeMap, ops, maxChars) {
  const lines = [];
  lines.push(`> 数据来源：生产业务库只读一致性快照（菜品毛利基线、配方覆盖率、门店原料成本与近期报价变动）。`);
  lines.push('');
  lines.push('## 一、菜品毛利率基线与配方覆盖');
  for (const sk of orderedStoreKeys(storeMap, [...ops.marginByStore.keys()])) {
    const m = ops.marginByStore.get(sk);
    if (!m) continue;
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, sk)}菜品毛利基线（最新更新 ${m.summary.max_date || '未知'}）：已核算 ${fmtInt(m.summary.cnt)}道菜，平均毛利率 ${fmtNum(m.summary.avg_margin, 1)}%（区间 ${fmtNum(m.summary.min_margin, 1)}% ~ ${fmtNum(m.summary.max_margin, 1)}%）。`
    );
    if (m.lowest.length) {
      lines.push(
        `- ${brandName} · ${storeLabel(storeMap, sk)}低毛利预警菜品 TOP 5：${m.lowest
          .map(d => `${d.dish_name}（毛利率 ${fmtNum(d.margin_rate, 1)}%，成本 ${fmtMoney(d.cost_fen / 100)} / 售价 ${fmtMoney(d.price_fen / 100)}）`)
          .join('；')}。`
      );
    }
    if (m.highest.length) {
      lines.push(
        `- ${brandName} · ${storeLabel(storeMap, sk)}高毛利主力菜品 TOP 5：${m.highest
          .map(d => `${d.dish_name}（毛利率 ${fmtNum(d.margin_rate, 1)}%，售价 ${fmtMoney(d.price_fen / 100)}）`)
          .join('；')}。`
      );
    }
  }
  for (const cov of ops.recipeCoverage) {
    const rate = cov.dish_cnt ? fmtPct(cov.recipe_cnt / cov.dish_cnt) : '0.0%';
    lines.push(
      `- ${brandName} · ${storeLabel(storeMap, cov.store_key)}线上菜品配方覆盖（最新 ${cov.max_date || '未知'}）：在售菜品 ${fmtInt(cov.dish_cnt)}道，已录标准配方 ${fmtInt(cov.recipe_cnt)}道（覆盖率 ${rate}）。`
    );
  }

  lines.push('');
  lines.push('## 二、食材进价与供应商报价变动');
  for (const cu of ops.costUpdatesByStore) {
    lines.push(`- ${brandName} · ${storeLabel(storeMap, cu.store_key)}门店原料成本档：${fmtInt(cu.cnt)}项（最新更新 ${cu.max_date || '未知'}）。`);
  }
  if (ops.quoteChanges.length) {
    lines.push('- 近期供应商报价波动显著项（变动幅度 >= 5%）：');
    for (const q of ops.quoteChanges.slice(0, 8)) {
      const sign = q.pct_change >= 0 ? '+' : '';
      lines.push(
        `  - [${storeLabel(storeMap, q.store_key)} ${q.changed_date}] ${q.material_name || '未命名物料'}：由 ${fmtMoney(q.prev_yuan)} 变动至 ${fmtMoney(q.latest_yuan)}（${sign}${fmtNum(q.pct_change, 1)}%）。`
      );
    }
  } else {
    lines.push('- 近期暂无变动幅度 >= 5% 的报价版本记录。');
  }

  return finalizeDoc('biz-sync:margin-cost', `${brandName}菜品毛利基线与食材进价变动（最新 ${ops.latestDate || '未知'}）`, ops.latestDate, lines, maxChars);
}

function buildExecutiveHealthDoc(brandName, storeMap, wh, ops, maxChars) {
  const latestDate = [wh?.latestDate, ops?.latestDate].filter(Boolean).sort().at(-1) || null;
  const lines = [];
  lines.push(`> 汇总说明：自动联算经营数仓（截至 ${wh?.latestDate || '未接入'}）与生产业务库（最新业务日期 ${ops?.latestDate || '未接入'}），供快速掌握${brandName}整体经营现状与关键风险。`);
  lines.push('');
  lines.push('## 一、当前核心经营健康快照');

  if (wh) {
    const d1 = sumRows(wh.latestDayRows);
    const d7 = sumRows(wh.last7Rows);
    const p7 = sumRows(wh.prev7Rows);
    const mtd = sumRows(wh.mtdRows);
    lines.push(
      `- ${brandName}最新完整营业日（${wh.latestDate}）双店/全品牌实收：${fmtMoney(d1.income)}（${fmtInt(d1.orders)}单），近7天实收：${fmtMoney(d7.income)}（环比前7天 ${fmtChangePct(d7.income, p7.income)}），${wh.currentMonth} 当月累计实收：${fmtMoney(mtd.income)}（${fmtInt(mtd.orders)}单）。`
    );
    const storeCompare = wh.storeKeys
      .map(sk => {
        const r = wh.mtdRows.find(x => x.store_key === sk);
        return r ? `${storeLabel(storeMap, sk)} ${fmtMoney(r.income)}（${fmtInt(r.orders)}单）` : null;
      })
      .filter(Boolean)
      .join('；');
    if (storeCompare) {
      lines.push(`- ${brandName} ${wh.currentMonth} 分店实收对比（截至 ${wh.latestDate}）：${storeCompare}。`);
    }
    if (wh.orderForecast.length) {
      const fcInc = wh.orderForecast.reduce((s, r) => s + Number(r.income_p50 || 0), 0);
      const fcOrd = wh.orderForecast.reduce((s, r) => s + Number(r.orders_p50 || 0), 0);
      const fcDates = [...new Set(wh.orderForecast.map(r => r.target_date))].sort();
      lines.push(`- ${brandName}未来7天（${fcDates[0]} 至 ${fcDates.at(-1)}）AI 预测总实收：${fmtMoney(fcInc)}（约 ${fmtInt(fcOrd)}单）。`);
    }
  }

  if (wh && ops) {
    lines.push('');
    lines.push('## 二、营收与采购入库同月对照（仅在双侧均有记录的门店月份计算占比）');
    let pairedCount = 0;
    for (const sk of wh.storeKeys) {
      const recMonths = ops.receiptMonthlyRows.filter(r => r.store_key === sk).slice(0, 3);
      for (const rm of recMonths) {
        const revRow = wh.monthlyRows.find(r => r.store_key === sk && r.ym === rm.ym);
        if (!revRow || Number(revRow.income || 0) <= 0) continue;
        pairedCount += 1;
        const ratio = Number(rm.amount_yuan || 0) / Number(revRow.income);
        const partialNote = rm.max_date < revRow.max_date ? `（注意：收货仅过账至 ${rm.max_date}，营收至 ${revRow.max_date}）` : '';
        lines.push(
          `- ${brandName} · ${storeLabel(storeMap, sk)} ${rm.ym}：实收 ${fmtMoney(revRow.income)} vs 已过账采购入库 ${fmtMoney(rm.amount_yuan)}（采购/实收比约 ${fmtPct(ratio)}）${partialNote}。`
        );
      }
    }
    if (!pairedCount) lines.push('- 暂无同店同月可对照的营收与采购数据。');
  }

  lines.push('');
  lines.push('## 三、重点关注与风险信号');
  if (wh) {
    for (const sk of wh.storeKeys) {
      const rev = wh.reviewStatsByStore.get(sk)?.recent;
      const topNeg = (wh.negativeAspectsByStore.get(sk) || []).slice(0, 3).map(a => ASPECT_LABELS[a.aspect] || a.aspect).join('、');
      if (rev?.cnt) {
        lines.push(
          `- 口碑监控（${storeLabel(storeMap, sk)}近${wh.recentDays}天）：均分 ${rev.avg_star ? fmtNum(rev.avg_star, 2) : '-'}分，中差评 ${fmtInt(rev.bad_cnt)}/${fmtInt(rev.cnt)}条；首要负面痛点：${topNeg || '暂无集中痛点'}。`
        );
      }
    }
  }
  if (ops) {
    const pendingReceipts = ops.receiptStatusRows.filter(r => r.status !== 'posted' && Number(r.cnt || 0) > 0);
    if (pendingReceipts.length) {
      lines.push(
        `- 未过账收货单提醒：${pendingReceipts
          .map(r => `${storeLabel(storeMap, r.store_key)} ${RECEIPT_STATUS_LABELS[r.status] || r.status} ${fmtInt(r.cnt)}单（最新 ${r.max_date || '-'}）`)
          .join('；')}。`
      );
    }
    for (const sk of orderedStoreKeys(storeMap, [...ops.marginByStore.keys()])) {
      const m = ops.marginByStore.get(sk);
      if (!m?.lowest?.length) continue;
      const low = m.lowest[0];
      lines.push(
        `- 毛利基线（${storeLabel(storeMap, sk)}）：平均毛利率 ${fmtNum(m.summary.avg_margin, 1)}%，最低毛利菜品为「${low.dish_name}」（${fmtNum(low.margin_rate, 1)}%）。`
      );
    }
  }

  return finalizeDoc('biz-sync:executive-health', `${brandName}经营健康度综合快照（最新 ${latestDate || '未知'}）`, latestDate, lines, maxChars);
}

export function buildBusinessSyncDocuments({
  brandName = '默认品牌',
  stores = {},
  warehouseDb = null,
  forecastDb = null,
  opsDb = null,
  recentDays = 30,
  maxDocChars = DEFAULT_MAX_DOC_CHARS,
} = {}) {
  const days = Math.min(Math.max(Number(recentDays) || 30, 7), 90);
  const storeMap = normalizeStores(stores);
  const whConn = openReadOnly(warehouseDb);
  const fcConn = openReadOnly(forecastDb);
  const opsConn = openReadOnly(opsDb);

  try {
    const wh = queryWarehouseMetrics(whConn, fcConn, storeMap, days);
    const ops = queryOpsMetrics(opsConn, storeMap);
    const docs = [];

    if (wh || ops) {
      docs.push(buildExecutiveHealthDoc(brandName, storeMap, wh, ops, maxDocChars));
    }
    if (wh) {
      docs.push(buildRevenueDoc(brandName, storeMap, wh, maxDocChars));
      docs.push(buildDishesAndForecastDoc(brandName, storeMap, wh, maxDocChars));
      docs.push(buildReviewsDoc(brandName, storeMap, wh, maxDocChars));
    }
    if (ops) {
      docs.push(buildProcurementDoc(brandName, storeMap, ops, maxDocChars));
      docs.push(buildInventoryStocktakeDoc(brandName, storeMap, ops, maxDocChars));
      docs.push(buildMarginAndCostDoc(brandName, storeMap, ops, maxDocChars));
    }

    return {
      documents: docs,
      metadata: {
        brandName,
        warehouseLatestDate: wh?.latestDate ?? null,
        opsLatestDate: ops?.latestDate ?? null,
        documentCount: docs.length,
      },
    };
  } finally {
    whConn?.close();
    fcConn?.close();
    opsConn?.close();
  }
}

async function apiJson(fetchImpl, baseUrl, token, path, {method = 'GET', body, timeoutMs = 30000} = {}) {
  const url = `${String(baseUrl).replace(/\/+$/, '')}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? {'Content-Type': 'application/json'} : {}),
      },
      ...(body !== undefined ? {body: JSON.stringify(body)} : {}),
      signal: controller.signal,
    });
    const raw = await res.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch { data = {raw}; }
    if (!res.ok) {
      const err = new Error(data?.error || `HTTP ${res.status} (${path})`);
      err.status = res.status;
      err.payload = data;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function scanExistingByDocKey(fetchImpl, baseUrl, token, scopeId, timeoutMs) {
  const index = new Map();
  let after = null;
  for (let page = 0; page < 50; page += 1) {
    const qs = new URLSearchParams({scope_id: scopeId, limit: '100'});
    if (after) qs.set('after', after);
    const data = await apiJson(fetchImpl, baseUrl, token, `/api/v1/records?${qs.toString()}`, {timeoutMs});
    const records = Array.isArray(data?.records) ? data.records : [];
    for (const rec of records) {
      if (rec?.deleted) continue;
      const key = extractSyncDocKey(rec.text);
      if (!key) continue;
      index.set(key, {
        recordId: rec.id,
        version: Number(rec.version || 1),
        sha256: sha256(rec.text),
      });
    }
    if (!data?.next_after || !records.length) break;
    after = data.next_after;
  }
  return index;
}

function readState(stateFile) {
  if (!stateFile || !existsSync(stateFile)) return {};
  try {
    const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStateAtomic(stateFile, state) {
  if (!stateFile) return;
  mkdirSync(dirname(stateFile), {recursive: true, mode: 0o700});
  const tmp = `${stateFile}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, {mode: 0o600});
  renameSync(tmp, stateFile);
}

export async function syncBusinessDocuments({
  kbUrl,
  scopeId,
  token,
  documents = [],
  stateFile = null,
  dryRun = false,
  waitKnowledge = false,
  waitTimeoutMs = 120000,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
} = {}) {
  if (!Array.isArray(documents)) throw new Error('documents 须为数组');
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      created: 0,
      updated: 0,
      unchanged: 0,
      items: documents.map(d => ({key: d.key, title: d.title, chars: d.text.length, sha256: d.sha256, action: 'dry-run'})),
    };
  }

  if (!kbUrl || !scopeId || !token) {
    throw new Error('缺少 kbUrl、scopeId 或 token');
  }

  const state = readState(stateFile);
  const scopeState = state[scopeId] && typeof state[scopeId] === 'object' ? {...state[scopeId]} : {};
  const needsScan = documents.some(doc => !scopeState[doc.key]?.recordId);
  const remoteIndex = needsScan ? await scanExistingByDocKey(fetchImpl, kbUrl, token, scopeId, timeoutMs) : new Map();

  let created = 0;
  let updated = 0;
  let unchanged = 0;
  const items = [];

  for (const doc of documents) {
    const known = scopeState[doc.key] || remoteIndex.get(doc.key) || null;
    if (known && known.sha256 === doc.sha256) {
      unchanged += 1;
      scopeState[doc.key] = known;
      items.push({key: doc.key, recordId: known.recordId, version: known.version, action: 'unchanged'});
      continue;
    }

    if (known?.recordId) {
      let version = Number(known.version || 1);
      let res;
      try {
        res = await apiJson(fetchImpl, kbUrl, token, '/api/v1/correct', {
          method: 'POST',
          timeoutMs,
          body: {
            scope_id: scopeId,
            id: known.recordId,
            version,
            text: doc.text,
            occurred_at: doc.occurredAt,
            changes: [],
          },
        });
      } catch (err) {
        if (err.status === 409) {
          const hist = await apiJson(
            fetchImpl,
            kbUrl,
            token,
            `/api/v1/record-history?scope_id=${encodeURIComponent(scopeId)}&id=${encodeURIComponent(known.recordId)}`,
            {timeoutMs}
          );
          if (hist?.record?.deleted) {
            throw new Error(`同步记录 ${known.recordId} (${doc.key}) 已被撤回，请核对后恢复或清理状态文件`);
          }
          version = Number(hist?.record?.version || version);
          if (sha256(hist?.record?.text) === doc.sha256) {
            unchanged += 1;
            scopeState[doc.key] = {recordId: known.recordId, version, sha256: doc.sha256, updatedAt: new Date().toISOString()};
            items.push({key: doc.key, recordId: known.recordId, version, action: 'unchanged'});
            continue;
          }
          res = await apiJson(fetchImpl, kbUrl, token, '/api/v1/correct', {
            method: 'POST',
            timeoutMs,
            body: {
              scope_id: scopeId,
              id: known.recordId,
              version,
              text: doc.text,
              occurred_at: doc.occurredAt,
              changes: [],
            },
          });
        } else {
          throw err;
        }
      }
      updated += 1;
      const nextVersion = Number(res?.version || version + 1);
      scopeState[doc.key] = {recordId: known.recordId, version: nextVersion, sha256: doc.sha256, updatedAt: new Date().toISOString()};
      items.push({key: doc.key, recordId: known.recordId, version: nextVersion, action: 'updated'});
    } else {
      const idempotencyKey = `bizsync:${doc.key}:${doc.sha256.slice(0, 16)}`.slice(0, 128);
      const res = await apiJson(fetchImpl, kbUrl, token, '/api/v1/records', {
        method: 'POST',
        timeoutMs,
        body: {
          scope_id: scopeId,
          text: doc.text,
          occurred_at: doc.occurredAt,
          idempotency_key: idempotencyKey,
        },
      });
      const recordId = res?.record?.id || res?.id;
      if (!recordId) throw new Error(`创建记录 ${doc.key} 未返回 record id`);
      created += 1;
      scopeState[doc.key] = {recordId, version: 1, sha256: doc.sha256, updatedAt: new Date().toISOString()};
      items.push({key: doc.key, recordId, version: 1, action: 'created'});
    }
  }

  state[scopeId] = scopeState;
  writeStateAtomic(stateFile, state);

  let knowledgeStatus = null;
  if (waitKnowledge && (created > 0 || updated > 0)) {
    const deadline = Date.now() + waitTimeoutMs;
    while (Date.now() <= deadline) {
      knowledgeStatus = await apiJson(
        fetchImpl,
        kbUrl,
        token,
        `/api/v1/knowledge-status?scope_id=${encodeURIComponent(scopeId)}`,
        {timeoutMs}
      );
      if (!knowledgeStatus?.updating) break;
      await new Promise(r => setTimeout(r, 2000));
    }
  }

  return {
    ok: true,
    dryRun: false,
    scopeId,
    created,
    updated,
    unchanged,
    items,
    ...(knowledgeStatus ? {knowledgeStatus} : {}),
  };
}

export function loadSyncConfig({configPath, cli = {}, env = process.env} = {}) {
  const fileCfg = configPath ? JSON.parse(readFileSync(configPath, 'utf8')) : {};
  let stores = fileCfg.stores || {};
  if (cli.storesJson) stores = JSON.parse(cli.storesJson);

  const tokenFile = cli.tokenFile ?? env.KB_SYNC_TOKEN_FILE ?? fileCfg.tokenFile ?? null;
  let token = cli.token ?? env.KB_SYNC_TOKEN ?? fileCfg.token ?? '';
  if (!token && tokenFile && existsSync(tokenFile)) {
    token = readFileSync(tokenFile, 'utf8').trim();
  }

  return {
    brandName: cli.brand ?? env.KB_SYNC_BRAND ?? fileCfg.brandName ?? '默认品牌',
    stores,
    warehouseDb: cli.warehouseDb ?? env.KB_SYNC_WAREHOUSE_DB ?? fileCfg.warehouseDb ?? null,
    forecastDb: cli.forecastDb ?? env.KB_SYNC_FORECAST_DB ?? fileCfg.forecastDb ?? null,
    opsDb: cli.opsDb ?? env.KB_SYNC_OPS_DB ?? fileCfg.opsDb ?? null,
    kbUrl: cli.url ?? env.KB_SYNC_URL ?? fileCfg.kbUrl ?? null,
    scopeId: cli.scope ?? env.KB_SYNC_SCOPE ?? fileCfg.scopeId ?? null,
    token,
    stateFile: cli.stateFile ?? env.KB_SYNC_STATE_FILE ?? fileCfg.stateFile ?? null,
    recentDays: Number(cli.recentDays ?? env.KB_SYNC_RECENT_DAYS ?? fileCfg.recentDays ?? 30),
    maxDocChars: Number(cli.maxDocChars ?? env.KB_SYNC_MAX_DOC_CHARS ?? fileCfg.maxDocChars ?? DEFAULT_MAX_DOC_CHARS),
    dryRun: Boolean(cli.dryRun),
    waitKnowledge: Boolean(cli.waitKnowledge ?? fileCfg.waitKnowledge),
  };
}
