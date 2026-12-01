/**
 * 反馈 → GitHub Issue（纯逻辑）：预填 URL、诊断信息（已脱敏）。
 */

export interface FeedbackDiagnosticsInput {
  extensionVersion: string;
  vscodeVersion: string;
  os: string;
  arch: string;
  locale: string;
  profiles: number;
  /** protocols in use, no base URLs / model names / keys */
  protocols: string[];
  settings: Record<string, unknown>;
}

export function diagnosticsMarkdown(input: FeedbackDiagnosticsInput): string {
  return [
    "<details>",
    "<summary>Diagnostics (attached automatically; no keys, base URLs or conversation content)</summary>",
    "",
    `- Evir for VS Code: ${input.extensionVersion}`,
    `- VS Code: ${input.vscodeVersion} (${input.os} ${input.arch}, ${input.locale})`,
    `- Model profiles: ${input.profiles} (${input.protocols.join(", ") || "none"})`,
    `- Settings: \`${JSON.stringify(input.settings)}\``,
    "",
    "</details>",
  ].join("\n");
}

export function buildIssueBody(feedback: string, diagnostics?: string): string {
  const trimmed = feedback.trim() || "(no content)";
  return diagnostics ? `${trimmed}\n\n---\n${diagnostics}` : trimmed;
}

export function buildIssueUrl(
  repo: string,
  title: string,
  body: string,
  labels: string[] = ["feedback"],
): string {
  const params = new URLSearchParams({ title, body });
  if (labels.length) {
    params.set("labels", labels.join(","));
  }
  return `https://github.com/${repo}/issues/new?${params.toString()}`;
}

export function issueUrlOf(repo: string, number: number): string {
  return `https://github.com/${repo}/issues/${number}`;
}

/** 直接建 Issue：token 需要对仓库有 issues:write（fine-grained）或 public_repo（classic）。 */
export async function createIssue(
  repo: string,
  title: string,
  body: string,
  labels: string[],
  token: string,
): Promise<{ number: number; url: string }> {
  const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "evir-vscode",
    },
    body: JSON.stringify({ title, body, labels }),
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => ({}))) as { message?: string };
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `GitHub rejected the token (HTTP ${res.status}). Check that it is valid and has Issues read/write on ${repo}.`,
      );
    }
    throw new Error(
      `GitHub returned HTTP ${res.status}${detail.message ? `: ${detail.message}` : ""}`,
    );
  }
  const issue = (await res.json()) as { number: number; html_url: string };
  return { number: issue.number, url: issue.html_url };
}
