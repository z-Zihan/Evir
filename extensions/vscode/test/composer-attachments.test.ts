// @vitest-environment jsdom
import { fireEvent } from "@testing-library/react";
import { expect, it } from "vitest";
import { mountWebview } from "./mount-webview";

it("sends the same file reference via Enter, the configured modifier or the Send button without a draft", async () => {
  const { receive, posted } = await mountWebview();
  const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
  const send = document.querySelector<HTMLButtonElement>("#send")!;
  const attach = () =>
    receive({
      type: "insert-text",
      text: "",
      attachment: { label: "src/a.ts", text: "@src/a.ts\n" },
    });
  const sends = () => posted.filter((message) => message.type === "send");
  const expected = { type: "send", text: "@src/a.ts", mode: "ask" };

  attach();
  expect(sends()).toEqual([]);
  fireEvent.keyDown(prompt, { key: "Enter" });
  expect(sends()).toEqual([expected]);
  expect(send.disabled).toBe(true);

  receive({
    type: "state",
    configured: true,
    settings: {
      sendKey: "mod+enter",
      language: "auto",
      maxSteps: 10,
      showActivity: true,
      autoApprove: { edits: false, safeCommands: false, allCommands: false },
      rules: "",
      defaultMode: "ask",
    },
  });
  attach();
  fireEvent.keyDown(prompt, { key: "Enter" });
  expect(sends()).toEqual([expected]);
  fireEvent.keyDown(prompt, { key: "Enter", metaKey: true });
  expect(sends()).toEqual([expected, expected]);

  fireEvent.change(prompt, { target: { value: "  " } });
  expect(send.disabled).toBe(true);
  attach();
  receive({ type: "state", configured: true, running: true });
  expect(send.disabled).toBe(true);
  fireEvent.keyDown(prompt, { key: "Enter", ctrlKey: true });
  expect(sends()).toHaveLength(2);
  receive({ type: "state", configured: true, running: false });
  expect(send.disabled).toBe(false);
  fireEvent.click(send);
  expect(sends()).toEqual([expected, expected, expected]);
  expect(document.getElementById("attachments")).toBeNull();
  expect(send.disabled).toBe(true);
});
