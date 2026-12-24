import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const args = ['scripts/reconcile-updates.mjs'];
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function run(doc: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'collector-reconcile-test-'));
  dirs.push(dir);
  const f = join(dir, 'input.json'); writeFileSync(f, JSON.stringify(doc));
  return spawnSync(process.execPath, [...args, f, '--json'], { encoding: 'utf8' });
}
const update = { target: 'voc', updateId: 10, receivedAt: '2026-12-01T16:00:00Z', key: 'do-not-print', kind: 'stable' };
const event = { target: 'voc', updateId: 10, at: update.receivedAt };
const row = { target: 'voc', key: update.key, kind: update.kind, row: 2, day: '2026-12-02', observedAt: update.receivedAt };
const doc = (observations: unknown[], rows: unknown[] = []) => ({ version: 1, updates: [update], observations, rows });
it('demo separates targets and preserves different updates and candidates across Taipei midnight', () => {
  const records = JSON.parse(execFileSync(process.execPath, [...args, '--demo', '--json'], { encoding: 'utf8' }));
  expect(records.map((x: { decision: string }) => x.decision)).toEqual(['found', 'verify', 'verify', 'verify', 'hold']);
  expect(records[0]).toMatchObject({ ack: 'not-proven', append: 'accepted' });
  expect(records[1]).toMatchObject({ ack: 'confirmed', rows: [] });
  expect(records[2].rows.map((x: { day: string }) => x.day)).toEqual(['2026-12-01','2026-12-02']);
  expect(records[3]).toMatchObject({ updateId: 203, ack: 'not-proven' });
  expect(records[4].rows).toEqual([]);
});
it('stable content is found without claiming receipt or echoing private keys', () => {
  const out = run(doc([], [row])); expect(out.status).toBe(0);
  expect(out.stdout).not.toContain(update.key);
  expect(JSON.parse(out.stdout)[0]).toMatchObject({ receivedDayTaipei: '2026-12-02', decision: 'found', ack: 'not-proven', append: 'not-proven' });
});
it('does not mistake a lost response for a commit or an ack', () => {
  const out = run(doc([{ ...event, type: 'append-unknown' }, { ...event, type: 'poll-unknown', offset: 11 }]));
  expect(JSON.parse(out.stdout)[0]).toMatchObject({ decision: 'hold', ack: 'unknown', append: 'unknown' });
});
it('summary-only evidence, unknown target, wrong offset and stale observations fail closed', () => {
  for (const bad of [{ ...event, type: 'summary', count: 1 }, { ...event, type: 'append-ok', target: 'tbvoc' },
    { ...event, type: 'poll-ok', offset: 10 }, { ...event, type: 'append-ok', at: '2026-12-01T15:59:59Z' }]) {
    const out = run(doc([bad])); expect(out.status).toBe(1); expect(out.stdout).toBe('');
  }
});
it('does not count the same row twice, accept mismatched types, or turn no evidence into a zero', () => {
  expect(run(doc([], [row, row])).status).toBe(1);
  expect(run(doc([], [{ ...row, kind: 'raw' }])).status).toBe(1);
  expect(JSON.parse(run(doc([])).stdout)[0].decision).toBe('verify');
});
const decide = (d: unknown) => JSON.parse(run(d).stdout).map((x: { decision: string; reason: string }) => x.decision);
it('a Telegram ack ends the wait: acknowledged updates are never told to wait for a redelivery', () => {
  const ack = { ...event, type: 'poll-ok', offset: 11 };
  for (const other of ['append-unknown', 'drain-stopped']) {
    const out = JSON.parse(run(doc([ack, { ...event, type: other }])).stdout)[0];
    expect(out).toMatchObject({ decision: 'verify', ack: 'confirmed' });
    expect(out.reason).toContain('Telegram 已確認');
  }
});
it('each unresolved signal alone holds a repost', () => {
  expect(decide(doc([{ ...event, type: 'append-unknown' }]))).toEqual(['hold']);
  expect(decide(doc([{ ...event, type: 'poll-unknown', offset: 11 }]))).toEqual(['hold']);
  expect(decide(doc([{ ...event, type: 'drain-stopped' }]))).toEqual(['hold']);
});
it('a per-update append receipt is found on its own, even with an acknowledged poll or a raw link', () => {
  const ack = { ...event, type: 'poll-ok', offset: 11 };
  expect(decide(doc([{ ...event, type: 'append-ok' }, ack]))).toEqual(['found']);
  const raw = { ...update, target: 'of', kind: 'raw' };
  const ev = { ...event, target: 'of' };
  const rawRow = { ...row, target: 'of', kind: 'raw' };
  expect(decide({ version: 1, updates: [raw], observations: [{ ...ev, type: 'append-ok' }], rows: [rawRow] })).toEqual(['found']);
  // Without its own receipt a single raw candidate row stays a candidate, even if the append is merely unknown.
  expect(decide({ version: 1, updates: [raw], observations: [{ ...ev, type: 'append-unknown' }], rows: [rawRow] })).toEqual(['verify']);
});
it('raw and stable keys never match each other, and a row cannot be dated after its snapshot', () => {
  const raw = { ...update, target: 'of', kind: 'raw' };
  const stableRow = { ...row, target: 'of', kind: 'stable' };
  expect(JSON.parse(run({ version: 1, updates: [raw], observations: [], rows: [stableRow] }).stdout)[0].rows).toEqual([]);
  expect(run(doc([], [{ ...row, day: '2026-12-03' }])).status).toBe(1);
});
it('does not promote a stale snapshot to evidence for a newer arrival or normalize impossible dates', () => {
  const stale = { ...row, day: '2026-11-30', observedAt: '2026-11-30T16:00:00Z' };
  expect(JSON.parse(run(doc([], [stale])).stdout)[0].decision).toBe('verify');
  expect(run(doc([], [{ ...row, observedAt: '2026-02-30T00:00:00Z' }])).status).toBe(1);
  expect(run(doc([], [row, { ...stale, row: 3 }])).status).toBe(1);
});
it('runs the same through a junction or symlinked checkout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'collector-reconcile-test-'));
  dirs.push(dir);
  const link = join(dir, 'checkout');
  symlinkSync(resolve('.'), link, 'junction');
  try {
    const direct = spawnSync(process.execPath, [...args, '--demo'], { encoding: 'utf8' });
    const linked = spawnSync(process.execPath, [join(link, args[0]!), '--demo'], { encoding: 'utf8' });
    expect(direct.stdout).toContain('離線逐筆對帳');
    expect(linked).toMatchObject({ status: 0, stderr: '', stdout: direct.stdout });
  } finally { unlinkSync(link); } // the link only, before the recursive cleanup
});
it('importing never runs the CLI, with no argv[1] or one that is not this file', () => {
  const url = JSON.stringify(pathToFileURL(resolve(args[0]!)).href);
  const code = `const m = await import(${url}); console.log(process.argv[1], typeof m.reconcile);`;
  for (const [extra, argv1] of [[[], 'undefined'], [['no-such-file'], 'no-such-file'], [['package.json'], 'package.json']] as const) {
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', code, ...extra], { encoding: 'utf8' });
    expect(out).toMatchObject({ status: 0, stderr: '', stdout: `${argv1} function\n` });
  }
});
