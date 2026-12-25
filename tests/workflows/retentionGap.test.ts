/**
 * collect.yml 的 `retention-gap` job:這一輪收件成功、距上一輪成功超過 Telegram 的 24 小時保留期時,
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

type Run = { id: number; run_started_at: string; conclusion: string | null };
const H = 3600;
const iso = (epoch: number) => new Date(epoch * 1000).toISOString().replace(".000Z", "Z");
/** 2026-12-15 02:49:08Z = 台北 12/15 10:49。 */
const NOW = Date.UTC(2026, 11, 15, 2, 49, 8) / 1000;

/** apiFails = 前幾次查詢失敗。 */
function check(body: string, apiFails = 0) {
  const dir = mkdtempSync(join(tmpdir(), "retention-gap-"));
  const [output, summary, calls] = [join(dir, "output"), join(dir, "summary"), join(dir, "calls")];
  writeFileSync(output, "");
  writeFileSync(summary, "");
  const script = `
    sleep() { :; }
    date() { if [ "$1" = +%s ]; then echo "$STUB_NOW"; else command date "$@"; fi; }
    gh() {
      echo call >> "$STUB_CALLS"
      [ "$1" = api ] && [ "$2" = "repos/stub/collector/actions/workflows/collect.yml/runs?status=success&per_page=10" ] || { echo "unexpected gh call: $*" >&2; return 2; }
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
      RUN_URL: "https://example.com/runs/500",
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      STUB_NOW: String(NOW),
      STUB_BODY: body,
      STUB_CALLS: calls,
      STUB_FAILS: String(apiFails),
    },
  });
  expect(result.error).toBeUndefined();
  return { status: result.status, log: result.stdout + result.stderr, output: readFileSync(output, "utf8"), summary: readFileSync(summary, "utf8") };
}

const runs = (...list: Run[]) => JSON.stringify({ total_count: list.length, workflow_runs: list });
const before = (seconds: number, id = 400, conclusion: string | null = "success"): Run => ({ id, run_started_at: iso(NOW - seconds), conclusion });

describe("retention-gap", () => {
  it("超過 24 小時 → 講出可能消失的那段台北時間", () => {
    const r = check(runs(before(25.7 * H), before(40 * H, 300)));
    expect(r.status, r.log).toBe(0);
    // 上一輪 = 12/15 10:49 往前 25 小時 42 分;消失的那段到「這一輪往前 24 小時」為止。
    expect(r.output).toMatch(/^text=🟠 至少一隻收片 bot 隔了 25 小時才收件成功.*\n$/);
    expect(r.output).toContain("12/14 09:07～12/14 10:49");
    expect(r.output).toContain("https://example.com/runs/500");
    expect(r.summary).toContain("12/14 09:07～12/14 10:49");
  });

  it("連續失敗三天才恢復:整段都講,不是只講最後幾小時", () => {
    expect(check(runs(before(72 * H))).output).toContain("12/12 10:49～12/14 10:49");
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

  it("取開始時間最晚的成功輪(重跑過的舊輪次會排在後面)", () => {
    expect(check(runs(before(30 * H), before(2 * H, 300))).output).toBe("");
  });

  it.each(["failure", "cancelled", "timed_out", null])("混進 %s 的輪次:可能一則都沒收,不能當成收過", (conclusion) => {
    const r = check(runs(before(6 * H, 400, conclusion), before(26 * H, 300)));
    expect(r.output).toContain("隔了 26 小時");
    expect(r.output).toContain("12/14 08:49～12/14 10:49");
  });

  it("查詢偶爾失敗會再試,第三次才放棄", () => {
    const r = check(runs(before(30 * H)), 2);
    expect(r.output, r.log).toContain("隔了 30 小時");
    expect(check(runs(before(30 * H)), 3).log).toContain("::warning::");
  });

  it.each([
    ["查詢失敗", runs(before(30 * H)), 9],
    ["一輪成功的都沒有", runs(), 0],
    ["缺 workflow_runs", '{"message":"private-marker"}', 0],
    ["時間讀不懂", JSON.stringify({ workflow_runs: [{ id: 1, conclusion: "success", run_started_at: "private-marker" }] }), 0],
    ["不是 JSON", "private-marker", 0],
    ["空回應", "", 0],
  ] as const)("%s → 留一行 warning,不讓收件這一輪變紅,也不印出回應內容", (_label, body, apiFails) => {
    const r = check(body, apiFails);
    expect(r.status, r.log).toBe(0);
    expect(r.log).toContain("::warning::");
    expect(r.output).toBe("");
    expect(r.log).not.toMatch(/private-(marker|cli-error)/);
  });

  it("這一輪收成功才比、不擋收件、不讓這一輪變紅", () => {
    expect(job).toContain("    needs: drain\n");
    expect(job).not.toMatch(/^ {4}if:/m); // 有 if: always() 之類就會在沒收成功時也報
    expect(job).toContain("    continue-on-error: true\n");
    expect(workflow).not.toMatch(/needs: .*retention-gap/);
    expect(job).toMatch(/permissions:\n {6}actions: read\n/);
  });

  it("接線:job 不會變紅、平常又不出聲,接錯了不會有人發現", () => {
    for (const line of [
      "        id: gap\n",
      "        shell: bash\n",
      "          GH_TOKEN: ${{ github.token }}\n",
      "          GH_REPO: ${{ github.repository }}\n",
      "          RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}\n",
      "        if: steps.gap.outputs.text != ''\n        uses: pei760730/kai-notify@v1\n",
      "          KAI_NOTIFY_BOT_TOKEN: ${{ secrets.KAI_NOTIFY_BOT_TOKEN }}\n",
      "          KAI_NOTIFY_CHAT_ID: ${{ secrets.KAI_NOTIFY_CHAT_ID }}\n",
      "          text: ${{ steps.gap.outputs.text }}\n",
    ])
      expect(job).toContain(line);
  });
});
