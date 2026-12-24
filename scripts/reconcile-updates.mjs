/** Offline advisory only. No production imports, credentials, storage, or network. */
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const targets = ['voc', 'tbvoc', 'of', 'ofgay'];
const choices = (x, allowed) => allowed.includes(x);
const text = x => typeof x === 'string' && x.length > 0;
const integer = x => Number.isSafeInteger(x) && x >= 0;
const keyOf = ({ target, updateId }) => target + ':' + updateId;
const validDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const timestamp = x => typeof x === 'string' && validDay(x.slice(0,10)) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(x) && Number.isFinite(Date.parse(x));
const day = time => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date(time));
const must = (condition, message) => { if (!condition) throw new Error(message); };
function shape(value, fields, path) {
  must(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => fields.includes(k)) &&
    fields.every(k => Object.hasOwn(value, k)), path + ': 欄位缺漏或不在格式內');
}
function array(x, path) { must(Array.isArray(x), path + ': 應為陣列'); return x; }

export function reconcile(doc) {
  shape(doc, ['version', 'updates', 'observations', 'rows'], 'input');
  must(doc.version === 1, '不支援的格式版本');
  const cases = new Map();
  for (const [i, u] of array(doc.updates, 'updates').entries()) {
    const path = 'updates[' + i + ']';
    shape(u, ['target', 'updateId', 'receivedAt', 'key', 'kind'], path);
    must(choices(u.target, targets) && integer(u.updateId) && timestamp(u.receivedAt) &&
      text(u.key) && (u.kind === 'stable' || (u.kind === 'raw' && ['of', 'ofgay'].includes(u.target))), path + ': 身分、時間或識別方式無效');
    must(!cases.has(keyOf(u)), path + ': 同 target 重複的 updateId');
    cases.set(keyOf(u), { u, observations: [] });
  }
  // Observations must be attributable to this update AND this target. Never project a run tally
  // or another bot's offset onto individual messages; offsets must be strictly higher.
  for (const [i, e] of array(doc.observations, 'observations').entries()) {
    const path = 'observations[' + i + ']';
    const poll = ['poll-ok', 'poll-unknown'].includes(e?.type);
    shape(e, ['target', 'updateId', 'at', 'type', ...(poll ? ['offset'] : [])], path);
    const c = cases.get(keyOf(e));
    must(integer(e.updateId) && c && timestamp(e.at) && Date.parse(e.at) >= Date.parse(c.u.receivedAt), path + ': 找不到相符 update 或時間不符');
    must(choices(e.type, ['append-ok', 'append-unknown', 'poll-ok', 'poll-unknown', 'drain-stopped']), path + ': 未知證據類型');
    if (poll) must(integer(e.offset) && e.offset > e.updateId, path + ': offset 必須大於該 updateId');
    c.observations.push(e);
  }
  // Source rows are one operator-supplied snapshot of each target; historical DATE is not
  // an update identity. Two different updates sharing a link must stay separate.
  const keyRows = new Map();
  const rowIds = new Set();
  const snapshots = new Map();
  for (const [i, r] of array(doc.rows, 'rows').entries()) {
    const path = 'rows[' + i + ']';
    shape(r, ['target', 'key', 'kind', 'row', 'day', 'observedAt'], path);
    must(choices(r.target, targets) && text(r.key) && (r.kind === 'stable' ||
      (r.kind === 'raw' && ['of', 'ofgay'].includes(r.target))) && integer(r.row) && r.row >= 2 &&
      validDay(r.day) && timestamp(r.observedAt) && r.day <= day(r.observedAt), path + ': Sheet 列資料無效');
    const observedAt = new Date(r.observedAt).toISOString();
    must(!snapshots.has(r.target) || snapshots.get(r.target) === observedAt, path + ': 同一 target 的列不可混用不同時間的快照');
    snapshots.set(r.target, observedAt);
    const unique = r.target + ':' + r.row;
    must(!rowIds.has(unique), path + ': 單一快照不應重複收錄同一列');
    rowIds.add(unique);
    const k = JSON.stringify([r.target, r.kind, r.key]);
    if (!keyRows.has(k)) keyRows.set(k, []);
    keyRows.get(k).push({ row: r.row, day: r.day, observedAt });
  }
  return [...cases.values()].map(({ u, observations: es }) => {
    const has = t => es.some(e => e.type === t);
    const rows = keyRows.get(JSON.stringify([u.target, u.kind, u.key])) ?? [];
    const ack = has('poll-ok') ? 'confirmed' : has('poll-unknown') ? 'unknown' : 'not-proven';
    const append = has('append-ok') ? 'accepted' : has('append-unknown') ? 'unknown' : 'not-proven';
    const ambiguous = rows.length > 1 || (u.kind === 'raw' && rows.length === 1 && append !== 'accepted');
    const stableMatch = u.kind === 'stable' && rows.length === 1 && Date.parse(rows[0].observedAt) >= Date.parse(u.receivedAt);
    const [decision, reason] = ambiguous ? ['verify', '快照有候選列，但不能唯一歸給這筆 update，請人工核對。'] :
      append === 'accepted' ? ['found', '有本筆追加成功回執；這是歷史寫入證據，不保證該列現在仍在。'] :
      stableMatch ? ['found', '快照中已有同一項目；不能據此說是這筆 update 寫的。'] :
      ack === 'confirmed' ? ['verify', 'Telegram 已確認這筆；沒有證據證明內容入表。請先查目的地，不要直接重貼。'] :
      (has('drain-stopped') || has('append-unknown') || has('poll-unknown')) ?
        ['hold', '可能已寫入或仍會重領，請先不要重貼；需取得目的地或下一輪的證據。'] :
        ['verify', '沒有足夠的逐筆證據，請人工核對。'];
    return { target: u.target, updateId: u.updateId, receivedDayTaipei: day(u.receivedAt), ack, append, rows, decision, reason };
  });
}

export function render(report) {
  const names = { found: '已找到', hold: '先不要重貼', verify: '需人工核對' };
  const ack = { confirmed: '已確認', unknown: '回應不明', 'not-proven': '無逐筆證據' };
  const append = { accepted: '有成功回執', unknown: '追加結果不明', 'not-proven': '無逐筆成功證據' };
  return ['離線逐筆對帳（不會重貼、寫表或清除佇列）', ...report.map(r =>
    '\n' + r.target + ' #' + r.updateId + '｜' + names[r.decision] + '｜台北 ' + r.receivedDayTaipei +
    '\n  Telegram 確認：' + ack[r.ack] + '；Sheet 追加：' + append[r.append] +
    '\n  快照候選：' + (r.rows.map(x => x.day + ' 第 ' + x.row + ' 列（快照 ' + x.observedAt + '）').join('、') || '沒有提供相符列（不代表未寫入）') +
    '\n  ' + r.reason)].join('\n');
}

// Node resolves links in import.meta.url but not in argv[1]; compare real paths, or running
// through a junction/symlink prints nothing and exits 0. No (or a non-file) argv[1] = imported.
function runDirectly() {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (runDirectly()) {
  try {
    let args = process.argv.slice(2);
    if (args.includes('--help') || args.length === 0) {
      console.log('node scripts/reconcile-updates.mjs --demo | <離線證據.json> [--json]');
    } else {
      const json = args.at(-1) === '--json';
      if (json) args = args.slice(0, -1);
      must(args.length === 1 && (args[0] === '--demo' || !args[0].startsWith('-')), '請用 --help 查看用法');
      let doc;
      try { doc = JSON.parse(readFileSync(args[0] === '--demo' ? new URL('../examples/reconcile.synthetic.json', import.meta.url) : args[0], 'utf8').replace(/^\uFEFF/, '')); }
      catch { throw new Error('無法讀取本機 JSON，請核對檔案格式與位置。'); }
      const result = reconcile(doc);
      console.log(json ? JSON.stringify(result, null, 2) : render(result));
    }
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
