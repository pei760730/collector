/**
 * collect.yml 的 `retention-gap` job:上一輪收件距這一輪超過 Telegram 的 24 小時保留期時,
 * 要講出「哪一段時間傳的訊息可能收不到」。抽出實際的 run block、以 stub gh 執行。
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const bash = process.platform === "win32" ? "C:/Program Files/Git/usr/bin/bash.exe" : "bash";
const workflow = readFileSync(new URL("../../.github/workflows/collect.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const job = workflow.match(/\n {2}retention-gap:\n((?: {4}.*\n|\n)+)/)?.[1] ?? "";

function gapScript(): string {
  const block = job.match(/ {8}run: \|\n((?: {10}.*\n|\n)+)/)?.[1];
  if (!block) throw new Error("collect.yml 缺少 retention-gap 的 run block");
  return block.replace(/^ {10}/gm, "");
}

type Run = { id: number; created_at: string };
const H = 3600;
const iso = (epoch: number) => new Date(epoch * 1000).toISOString().replace(".000Z", "Z");
/** 2026-12-15 02:49:08Z = 台北 12/15 10:49。 */
const ME = Date.UTC(2026, 11, 15, 2, 49, 8) / 1000;
const mine: Run = { id: 500, created_at: iso(ME) };

function check(body: string, apiFails = false) {
  const dir = mkdtempSync(join(tmpdir(), "retention-gap-"));
  const [output, summary] = [join(dir, "output"), join(dir, "summary")];
  writeFileSync(output, "");
  writeFileSync(summary, "");
  const script = `
    gh() {
      [ "$1" = api ] && [ "$2" = "repos/stub/collector/actions/workflows/collect.yml/runs?per_page=30" ] || { echo "unexpected gh call: $*" >&2; return 2; }
      printf '%s\\n' "$STUB_BODY"
      if [ "$STUB_FAILS" = true ]; then echo private-cli-error >&2; return 1; fi
    }
    ${gapScript()}
  `;
  const result = spawnSync(bash, ["-e", "-o", "pipefail", "-c", script], {
    encoding: "utf8",
    env: {
      ...process.env,
      GH_REPO: "stub/collector",
      GH_TOKEN: "stub-token",
      RUN_ID: "500",
      RUN_URL: "https://example.com/runs/500",
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      STUB_BODY: body,
      STUB_FAILS: String(apiFails),
    },
  });
  expect(result.error).toBeUndefined();
  return { status: result.status, log: result.stdout + result.stderr, output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8") };
}

const runs = (...others: Run[]) => JSON.stringify({ total_count: others.length + 1, workflow_runs: [mine, ...others] });
const before = (seconds: number, id = 400): Run => ({ id, created_at: iso(ME - seconds) });

describe("retention-gap", () => {
  it("超過 24 小時 → 講出可能消失的那段台北時間", () => {
    const r = check(runs(before(25.7 * H), before(40 * H, 300)));
    expect(r.status, r.log).toBe(0);
    // 上一輪 = 12/15 10:49 往前 25 小時 42 分;消失的那段到「這一輪往前 24 小時」為止。
    expect(r.output).toContain("隔了 25 小時才收件");
    expect(r.output).toContain("12/14 09:07～12/14 10:49");
    expect(r.output).toContain("https://example.com/runs/500");
    expect(r.summary).toContain("12/14 09:07～12/14 10:49");
  });

  it.each([
    ["剛好 24 小時:還在保留期內", 24 * H, false],
    ["多 1 秒", 24 * H + 1, true],
    ["12/14 那次實際的 20.1 小時", 20.1 * H, false],
    ["一般間隔", 4 * H, false],
  ] as const)("%s", (_label, gap, alert) => {
    const r = check(runs(before(gap)));
    expect(r.status, r.log).toBe(0);
    expect(r.output !== "").toBe(alert);
  });

  it("排程與補觸發同時放行兩輪:只有先建立的那輪提醒,不會兩輪都以為對方是上一輪", () => {
    const twin = (id: number, seconds: number): Run => ({ id, created_at: iso(ME + seconds) });
    const old = before(30 * H, 100);
    expect(check(runs(twin(501, 9), old)).output).toContain("隔了 30 小時"); // 我先建立
    expect(check(runs(twin(499, -9), old)).output).toBe(""); // 對方先建立,由它講
    expect(check(runs(twin(501, 0), old)).output).toContain("隔了 30 小時"); // 同一秒看 id
    expect(check(runs(twin(499, 0), old)).output).toBe("");
  });

  it("沒有更早的一輪 → 不提醒", () => {
    const r = check(runs());
    expect(r.status, r.log).toBe(0);
    expect(r.output).toBe("");
  });

  it.each([
    ["查詢失敗", runs(before(30 * H)), true],
    ["清單裡沒有這一輪", JSON.stringify({ workflow_runs: [before(30 * H)] }), false],
    ["缺 workflow_runs", '{"message":"private-marker"}', false],
    ["時間讀不懂", JSON.stringify({ workflow_runs: [mine, { id: 1, created_at: "private-marker" }] }), false],
    ["不是 JSON", "private-marker", false],
    ["空回應", "", false],
  ] as const)("%s → 留一行 warning,不讓收件這一輪變紅,也不印出回應內容", (_label, body, apiFails) => {
    const r = check(body, apiFails);
    expect(r.status, r.log).toBe(0);
    expect(r.log).toContain("::warning::");
    expect(r.output).toBe("");
    expect(r.log).not.toMatch(/private-(marker|cli-error)/);
  });

  it("只提醒:不擋收件、重跑不重複喊、只有算出空檔才送", () => {
    expect(job).toContain("    if: github.run_attempt == 1\n");
    expect(job).toContain("    continue-on-error: true\n");
    expect(job).not.toMatch(/ {4}needs:/);
    expect(workflow).not.toMatch(/needs: .*retention-gap/);
    expect(job).toMatch(/permissions:\n {6}actions: read\n/);
    expect(job).toContain("if: steps.gap.outputs.text != ''");
    expect(job).toContain("text: ${{ steps.gap.outputs.text }}");
  });
});
