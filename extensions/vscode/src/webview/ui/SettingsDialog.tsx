import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import type { Strings } from "../../localization";
import type { State } from "../host";
import { ConversationSettings } from "./ConversationSettings";
import { DialogShell } from "./DialogShell";
import { FeedbackSettings, useFeedback } from "./FeedbackSettings";
import { McpSettings } from "./McpSettings";
import { SkillsSettings } from "./SkillsSettings";

export function SettingsDialog({ state, labels }: { state: State; labels: Strings }) {
  // Keep the draft and host listener alive while the feedback panel is unmounted.
  const feedback = useFeedback();
  const close = () =>
    (document.getElementById("settings-dialog") as HTMLDialogElement | null)?.close();

  return (
    <DialogShell
      id="settings-dialog"
      closeId="close-settings"
      titleId="settings-title"
      title={labels.settingsTitle}
      onClose={close}
      wide
    >
      <Tabs defaultValue="conversation" className="gap-0">
        <SettingsTabs labels={labels} />
        <TabsPanel value="conversation">
          <ConversationSettings state={state} labels={labels} onClose={close} />
        </TabsPanel>

        <TabsPanel value="skills">
          <SkillsSettings state={state} labels={labels} />
        </TabsPanel>

        <TabsPanel value="mcp">
          <McpSettings state={state} labels={labels} />
        </TabsPanel>

        <TabsPanel value="feedback">
          <FeedbackSettings labels={labels} feedback={feedback} />
        </TabsPanel>

        <TabsPanel value="about">
          <AboutSettings state={state} labels={labels} />
        </TabsPanel>
      </Tabs>
    </DialogShell>
  );
}

function SettingsTabs({ labels }: { labels: Strings }) {
  return (
    <TabsList
      aria-labelledby="settings-title"
      className="w-full flex-wrap justify-start rounded-none border-b border-border bg-transparent p-0 px-4"
    >
      <TabsTab value="conversation" className="shrink-0 whitespace-nowrap pt-3">
        {labels.settingsTabConversation}
      </TabsTab>
      <TabsTab value="skills" className="shrink-0 whitespace-nowrap pt-3">
        {labels.settingsTabSkills}
      </TabsTab>
      <TabsTab value="mcp" className="shrink-0 whitespace-nowrap pt-3">
        {labels.settingsTabMcp}
      </TabsTab>
      <TabsTab value="feedback" className="shrink-0 whitespace-nowrap pt-3">
        {labels.settingsTabFeedback}
      </TabsTab>
      <TabsTab value="about" className="shrink-0 whitespace-nowrap pt-3">
        {labels.settingsTabAbout}
      </TabsTab>
    </TabsList>
  );
}

function AboutSettings({ state, labels }: { state: State; labels: Strings }) {
  return (
    <dl id="about-panel" className="grid gap-3 p-4 text-[12.5px]">
      <div className="flex items-center justify-between gap-4">
        <dt className="text-muted">{labels.aboutVersion}</dt>
        <dd>
          <Badge variant="secondary">Evir {state.version}</Badge>
        </dd>
      </div>
      <Separator />
      <div className="flex items-center justify-between gap-4">
        <dt className="text-muted">{labels.aboutMarketplace}</dt>
        <dd>
          <a
            href="https://marketplace.visualstudio.com/items?itemName=zZihan.evir"
            className="text-accent underline-offset-2 hover:underline"
          >
            zZihan.evir
          </a>
        </dd>
      </div>
      <div className="flex items-center justify-between gap-4">
        <dt className="text-muted">{labels.aboutRepo}</dt>
        <dd>
          <a
            href="https://github.com/z-Zihan/Evir"
            className="text-accent underline-offset-2 hover:underline"
          >
            z-Zihan/Evir
          </a>
        </dd>
      </div>
      <div className="flex items-center justify-between gap-4">
        <dt className="text-muted">{labels.aboutDesktop}</dt>
        <dd>
          <a
            href="https://github.com/z-Zihan/Evir/releases"
            className="text-accent underline-offset-2 hover:underline"
          >
            {labels.aboutDesktop}
          </a>
        </dd>
      </div>
      <Separator />
      <p className="text-[11.5px] leading-relaxed text-muted">{labels.aboutBody}</p>
    </dl>
  );
}
