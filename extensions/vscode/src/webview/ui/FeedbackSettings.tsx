import { useEffect, useState } from "react";

import type { Strings } from "../../localization";
import { post } from "../host";
import { Button, Checkbox, Input, Textarea } from "./primitives";

export function useFeedback() {
  const [fbTitle, setFbTitle] = useState("");
  const [fbBody, setFbBody] = useState("");
  const [fbDiag, setFbDiag] = useState(true);
  const [fbBusy, setFbBusy] = useState(false);
  const [fbToken, setFbToken] = useState("");
  const [hasToken, setHasToken] = useState(false);

  useEffect(() => {
    const onHost = (event: Event) => {
      const message = (event as CustomEvent<{ type: string; hasToken?: boolean }>).detail;
      if (message?.type === "feedback-token") setHasToken(Boolean(message.hasToken));
    };
    window.addEventListener("evir-host", onHost);
    return () => window.removeEventListener("evir-host", onHost);
  }, []);

  const submit = () => {
    const title = fbTitle.trim();
    if (!title) {
      document.getElementById("fb-title")?.focus();
      return;
    }
    setFbBusy(true);
    post({ type: "feedback", title, body: fbBody, includeDiagnostics: fbDiag });
    setTimeout(() => setFbBusy(false), 8000);
  };

  return {
    fbTitle,
    setFbTitle,
    fbBody,
    setFbBody,
    fbDiag,
    setFbDiag,
    fbBusy,
    fbToken,
    setFbToken,
    hasToken,
    submit,
  };
}

type FeedbackProps = { labels: Strings; feedback: ReturnType<typeof useFeedback> };

export function FeedbackSettings({ labels, feedback }: FeedbackProps) {
  const { fbTitle, setFbTitle, fbBody, setFbBody, fbDiag, setFbDiag, fbBusy, hasToken, submit } =
    feedback;
  return (
    <div className="grid gap-1.5 p-4">
      <Input
        id="fb-title"
        type="text"
        maxLength={120}
        placeholder={labels.feedbackTitlePlaceholder}
        value={fbTitle}
        onChange={(e) => setFbTitle(e.target.value)}
      />
      <Textarea
        id="fb-body"
        rows={4}
        placeholder={labels.feedbackBodyPlaceholder}
        value={fbBody}
        onChange={(e) => setFbBody(e.target.value)}
        className="field-sizing-content min-h-20 resize-none"
      />
      <label className="flex items-center gap-2 text-[12.5px]">
        <Checkbox
          id="fb-diag"
          aria-label={labels.feedbackDiagnostics}
          checked={fbDiag}
          onCheckedChange={(checked) => setFbDiag(Boolean(checked))}
        />
        {labels.feedbackDiagnostics}
      </label>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          id="fb-submit"
          type="button"
          variant="secondary"
          size="sm"
          disabled={fbBusy}
          onClick={submit}
        >
          {hasToken ? labels.feedbackSubmit : labels.feedbackBrowser}
        </Button>
        <FeedbackTokenFields labels={labels} feedback={feedback} />
      </div>
      <p id="fb-hint" className="text-[11px] text-muted">
        {hasToken ? `${labels.feedbackHasToken} ` : ""}
        {labels.feedbackTokenHint}
      </p>
    </div>
  );
}

function FeedbackTokenFields({ labels, feedback }: FeedbackProps) {
  const { fbToken, setFbToken } = feedback;
  return (
    <>
      <Input
        id="fb-token"
        type="password"
        placeholder={labels.feedbackToken}
        value={fbToken}
        onChange={(e) => setFbToken(e.target.value)}
        className="min-w-30 flex-1"
      />
      <Button
        id="fb-token-save"
        type="button"
        variant="ghost"
        size="sm"
        className="text-muted"
        onClick={() => {
          if (fbToken.trim()) post({ type: "feedback-token", token: fbToken.trim() });
        }}
      >
        {labels.save}
      </Button>
      <Button
        id="fb-token-clear"
        type="button"
        variant="ghost"
        size="sm"
        className="text-muted"
        onClick={() => {
          setFbToken("");
          post({ type: "feedback-token", token: "" });
        }}
      >
        {labels.clear}
      </Button>
    </>
  );
}
