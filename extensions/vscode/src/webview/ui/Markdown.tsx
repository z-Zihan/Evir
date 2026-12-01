/**
 * Markdown for assistant replies (react-markdown + remark-gfm, already in the repo).
 * Links go through the host (the webview CSP forbids navigation); code blocks get a copy button.
 */
import { Check, Copy } from "lucide-react";
import { isValidElement, memo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { cn } from "@/components/ui/utils";

import { post } from "../main";

/** Only http(s) links leave the webview; anything else is rendered as plain text. */
function SafeLink({ href, children }: { href?: string | undefined; children?: ReactNode }) {
  if (!href || !/^https?:\/\//i.test(href)) return <span>{children}</span>;
  return (
    <a
      href={href}
      className="text-accent underline-offset-2 hover:underline"
      onClick={(event) => {
        event.preventDefault();
        post({ type: "open-link", url: href });
      }}
    >
      {children}
    </a>
  );
}

/** Flattens React children (string | number | element | array) to plain text. */
function nodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return "";
}

function CodeBlock({ className, children }: { className?: string; children?: ReactNode }) {
  const language = /language-([\w+#-]+)/.exec(className ?? "")?.[1];
  const code = nodeText(children).replace(/\n$/, "");
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="group/code relative my-2 overflow-hidden rounded-lg border border-border bg-code-background">
      <div className="flex items-center justify-between border-b border-border px-3 py-1 text-[10.5px] text-muted">
        <span>{language ?? "text"}</span>
        <button
          type="button"
          onClick={copy}
          aria-label="Copy code"
          className="flex cursor-pointer items-center gap-1 text-muted hover:text-foreground"
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          {copied ? "copied" : "copy"}
        </button>
      </div>
      <pre className="m-0 overflow-x-auto px-3 py-2 font-mono text-[12px] leading-relaxed text-foreground">
        {code}
      </pre>
    </div>
  );
}

export const Markdown = memo(function Markdown({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "min-w-0 text-[13px] leading-relaxed text-foreground [&_*::selection]:bg-[var(--vscode-editor-selectionBackground,#264f78)]",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: SafeLink,
          pre: ({ children }) => <>{children}</>,
          code: ({ className: codeClassName, children }) =>
            codeClassName ? (
              <CodeBlock className={codeClassName}>{children}</CodeBlock>
            ) : (
              <code className="rounded bg-surface-hover px-1 py-0.5 font-mono text-[12px]">
                {children}
              </code>
            ),
          table: ({ children }) => (
            <table className="my-2 w-full border-collapse text-[12px] [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-surface-subtle [&_th]:px-2 [&_th]:py-1 [&_th]:text-left">
              {children}
            </table>
          ),
          ul: ({ children }) => <ul className="my-1 list-disc pl-5">{children}</ul>,
          ol: ({ children }) => <ol className="my-1 list-decimal pl-5">{children}</ol>,
          p: ({ children }) => <p className="my-1.5">{children}</p>,
          h1: ({ children }) => <h3 className="my-2 text-[14px] font-semibold">{children}</h3>,
          h2: ({ children }) => <h3 className="my-2 text-[14px] font-semibold">{children}</h3>,
          h3: ({ children }) => <h4 className="my-1.5 text-[13px] font-semibold">{children}</h4>,
          blockquote: ({ children }) => (
            <blockquote className="my-1.5 border-l-2 border-border-strong pl-3 text-muted">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-2 border-border" />,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
