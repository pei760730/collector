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

type Run = { id: number; created_at: string; status?: string; conclusion?: string | null };
const H = 3600;
const iso = (epoch: number) => new Date(epoch * 1000).toISOString().replace(".000Z", "Z");
/** 2026-12-15 02:49:08Z = 台北 12/15 10:49。 */
const ME = Date.UTC(2026, 11, 15, 2, 49, 8) / 1000;
const mine: Run = { id: 500, created_at: iso(ME), status: "in_progress", conclusion: null };

/** apiFails = 前幾次查詢失敗。 */
function check(body: string, apiFails = 0) {
  const dir = mkdtempSync(join(tmpdir(), "retention-gap-"));
  const [output, summary, calls] = [join(dir, "output"), join(dir, "summary"), join(dir, "calls")];
  writeFileSync(output, "");
  writeFileSync(summary, "");
  const script = `
    sleep() { :; }
    gh() {
      echo call >> "$STUB_CALLS"
      [ "$1" = api ] && [ "$2" = "repos/stub/collector/actions/workflows/collect.yml/runs?per_page=30" ] || { echo "unexpected gh call: $*" >&2; return 2; }
      printf '%s\\n' "$STUB_BODY"
      if [ "$(grep -c . "$STUB_CALLS")" -le "$STUB_FAILS" ]; then echo private-cli-error >&2; return 1; fi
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
      STUB_CALLS: calls,
      STUB_FAILS: String(apiFails),
    },
  });
  expect(result.error).toBeUndefined();
  return { status: result.status, log: result.stdout + result.stderr, output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8") };
}

const runs = (...others: Run[]) => JSON.stringify({ total_count: others.length + 1, workflow_runs: [mine, ...others] });
const before = (seconds: number, id = 400, conclusion = "success"): Run => ({ id, created_at: iso(ME - seconds), status: "completed", conclusion });

describe("retention-gap", () => {
  it("超過 24 小時 → 講出可能消失的那段台北時間", () => {
    const r = check(runs(before(25.7 * H), before(40 * H, 300)));
    expect(r.status, r.log).toBe(0);
    // 上一輪 = 12/15 10:49 往前 25 小時 42 分;消失的那段到「這一輪往前 24 小時」為止。
    expect(r.output).toMatch(/^text=🟠 收片 bot 隔了 25 小時才收件.*\n$/);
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
    const twin = (id: number, seconds: number): Run => ({ ...mine, id, created_at: iso(ME + seconds) });
    const old = before(30 * H, 100);
    expect(check(runs(twin(501, 9), old)).output).toContain("隔了 30 小時"); // 我先建立
    expect(check(runs(twin(499, -9), old)).output).toBe(""); // 對方先建立,由它講
    expect(check(runs(twin(501, 0), old)).output).toContain("隔了 30 小時"); // 同一秒看 id
    expect(check(runs(twin(499, 0), old)).output).toBe("");
  });

  it.each(["failure", "cancelled", "timed_out"])("中間那輪 %s:可能一則都沒收,不能當成收過", (conclusion) => {
    const r = check(runs(before(6 * H, 400, conclusion), before(26 * H, 300)));
    expect(r.output).toContain("隔了 26 小時");
    expect(r.output).toContain("12/14 08:49～12/14 10:49");
    expect(check(runs(before(6 * H, 400, conclusion), before(12 * H, 300))).output).toBe("");
  });

  it("一直失敗:只在剛跨過 24 小時那輪講一次", () => {
    const failed = (hours: number, id: number) => before(hours * H, id, "failure");
    expect(check(runs(failed(5, 402), failed(10, 401), before(28 * H))).output).toContain("隔了 28 小時"); // 前一輪時才 23 小時
    const again = check(runs(failed(5, 402), failed(10, 401), before(30 * H)));
    expect(again.status, again.log).toBe(0);
    expect(again.output).toBe(""); // 前一輪時已經 25 小時
    expect(again.log).not.toContain("::warning::");
  });

  it("查詢偶爾失敗會再試,第三次才放棄", () => {
    const r = check(runs(before(30 * H)), 2);
    expect(r.output, r.log).toContain("隔了 30 小時");
    expect(check(runs(before(30 * H)), 3).log).toContain("::warning::");
  });

  it.each([["沒有更早的一輪", runs()], ["更早的都失敗", runs(before(30 * H, 400, "failure"))]])("%s → 不提醒", (_label, body) => {
    const r = check(body);
    expect(r.status, r.log).toBe(0);
    expect(r.output).toBe("");
  });

  it.each([
    ["查詢失敗", runs(before(30 * H)), 9],
    ["清單裡沒有這一輪", JSON.stringify({ workflow_runs: [before(30 * H)] }), 0],
    ["缺 workflow_runs", '{"message":"private-marker"}', 0],
    ["時間讀不懂", JSON.stringify({ workflow_runs: [mine, { id: 1, created_at: "private-marker" }] }), 0],
    ["不是 JSON", "private-marker", 0],
    ["空回應", "", 0],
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
  });

  it("接線:job 不會變紅、平常又不出聲,接錯了不會有人發現", () => {
    for (const line of [
      "        id: gap\n",
      "        shell: bash\n",
      "          GH_TOKEN: ${{ github.token }}\n",
      "          GH_REPO: ${{ github.repository }}\n",
      "          RUN_ID: ${{ github.run_id }}\n",
      "          RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}\n",
      "        if: steps.gap.outputs.text != ''\n        uses: pei760730/kai-notify@v1\n",
      "          KAI_NOTIFY_BOT_TOKEN: ${{ secrets.KAI_NOTIFY_BOT_TOKEN }}\n",
      "          KAI_NOTIFY_CHAT_ID: ${{ secrets.KAI_NOTIFY_CHAT_ID }}\n",
      "          text: ${{ steps.gap.outputs.text }}\n",
    ])
      expect(job).toContain(line);
  });
});
