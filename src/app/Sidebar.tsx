import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronRight,
  Clock,
  FolderPlus,
  Inbox,
  MessageSquarePlus,
  Search,
  Settings2,
  X,
} from "lucide-react";
import { Button, Input, Tip } from "../components/ui";
import type { PersonalizationPreferences } from "../core/personalization/types";
import { isMac } from "../core/shortcuts/platform";
import type { ProjectRecord } from "../core/storage/db";
import { useChatStore } from "../features/chat/chat-store";
import { useProjectStore } from "../features/projects/project-store";
import { useReviewInboxStore } from "../features/review/review-comments-store";
import { useScrollNewProjectIntoView } from "./useScrollNewProjectIntoView";
import { useProviderStore } from "../features/provider/provider-store";
import { activeProfileOrDefault, useProfileStore } from "../features/profiles/profile-service";
import { loadPersonalizationPreferences } from "../features/settings/personalization-settings";
import { getRuntime } from "../runtime/use-runtime";
import type { SettingsTab } from "./SettingsModal";
import { ProjectPermissionPanel } from "./ProjectPermissionPanel";
import { SidebarConversationItem } from "./SidebarConversationItem";
import { useConversationStatusIndex } from "./useConversationStatus";
import { SidebarProjectItem } from "./SidebarProjectItem";
import { useConfirmationDialog } from "./useConfirmationDialog";

interface SidebarProps {
  onOpenSettings: (tab?: SettingsTab) => void;
  onNewConversation: () => void;
  onClose: () => void;
  onOpenReviewInbox?: () => void;
  onOpenAutomations?: () => void;
}

const EXPANDED_KEY = "evir-sidebar-expanded-projects";
// Removed SortOrder persistence (§33): ordering is time-only now. Drop the
// stale key so old installs don't carry dead state.
const LEGACY_SORT_KEY = "evir-sidebar-sort";

function readExpanded(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

export function Sidebar({
  onOpenSettings,
  onNewConversation,
  onClose,
  onOpenReviewInbox,
  onOpenAutomations,
}: SidebarProps) {
  const { t } = useTranslation();
  const pendingReviewCount = useReviewInboxStore(
    (state) => state.dbItems.filter((i) => i.status === "pending").length,
  );
  // Field selectors keep the sidebar out of per-frame streaming re-renders;
  // only conversation/project list changes repaint it.
  const conversations = useChatStore((state) => state.conversations);
  const currentConversationId = useChatStore((state) => state.currentConversationId);
  const selectConversation = useChatStore((state) => state.selectConversation);
  const deleteConversation = useChatStore((state) => state.deleteConversation);
  const renameConversation = useChatStore((state) => state.renameConversation);
  const togglePin = useChatStore((state) => state.togglePin);
  const createConversation = useChatStore((state) => state.createConversation);
  const projects = useProjectStore((state) => state.projects);
  const currentProjectId = useProjectStore((state) => state.currentProjectId);
  const folderMissing = useProjectStore((state) => state.folderMissing);
  const loadProjects = useProjectStore((state) => state.load);
  const addProject = useProjectStore((state) => state.addProject);
  const selectProject = useProjectStore((state) => state.selectProject);
  const renameProject = useProjectStore((state) => state.renameProject);
  const togglePinProject = useProjectStore((state) => state.togglePinProject);
  const rebindProject = useProjectStore((state) => state.rebindProject);
  const removeProject = useProjectStore((state) => state.removeProject);
  // Live per-row run status (running / approval / failed / unread). The hook's
  // projections stay stable across streaming deltas, so the sidebar tree does
  // not repaint on every token.
  const statusIndex = useConversationStatusIndex();
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  const [permissionProjectId, setPermissionProjectId] = useState<string | null>(null);
  const [identity, setIdentity] = useState<
    Pick<PersonalizationPreferences, "displayName" | "avatarColor" | "avatarImage">
  >({ displayName: "", avatarColor: "sage", avatarImage: "" });
  // Registry user wins for the sidebar chip (§50); personalization fallback
  // keeps legacy installs looking unchanged.
  const registryProfile = useProfileStore((state) =>
    state.snapshot
      ? (state.snapshot.profiles.find((item) => item.id === state.snapshot?.activeProfileId) ??
        null)
      : null,
  );
  const listProfiles = useProfileStore((state) => state.list);
  // Single-profile installs are not a login product: the identity row only
  // appears as a current-user cue when more than one profile exists (§50);
  // otherwise the footer is just Settings.
  const profileCount = useProfileStore((state) => state.snapshot?.profiles.length ?? 1);
  useEffect(() => {
    void listProfiles().catch(() => undefined);
  }, [listProfiles]);
  const { requestConfirmation, confirmationDialog } = useConfirmationDialog();
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    let mounted = true;
    const loadIdentity = () => {
      void loadPersonalizationPreferences().then((preferences) => {
        if (mounted) setIdentity(preferences);
      });
    };
    loadIdentity();
    window.addEventListener("evir:personalization-updated", loadIdentity);
    return () => {
      mounted = false;
      window.removeEventListener("evir:personalization-updated", loadIdentity);
    };
  }, []);

  useEffect(() => {
    window.localStorage?.removeItem(LEGACY_SORT_KEY);
  }, []);

  const persistExpanded = (next: Set<string>) => {
    setExpanded(next);
    localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]));
  };

  const shortcutModifier = isMac() ? "⌘" : "Ctrl+";
  const registry = registryProfile ?? activeProfileOrDefault();
  const registryName = registry.displayName.trim();
  const localName = registryName || identity.displayName.trim() || t("chat.localUser");
  const localInitial = Array.from(localName)[0] ?? "•";

  const query = search.trim().toLowerCase();
  const matches = (...values: Array<string | undefined>) =>
    query.length === 0 || values.some((value) => value?.toLowerCase().includes(query));

  // Time-only ordering (§33-35): pinned items keep their group-first semantics,
  // within each group everything sorts by latest activity, newest first.
  const sortProjects = (items: ProjectRecord[]) =>
    [...items].sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0) || b.lastOpenedAt - a.lastOpenedAt);

  const sortConversations = <T extends { pinned?: number; updatedAt: number }>(items: T[]) =>
    [...items].sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0) || b.updatedAt - a.updatedAt);

  const visibleProjects = useMemo(
    () =>
      sortProjects(
        projects.filter(
          (project) =>
            query.length === 0 ||
            matches(project.displayName, project.rootPath) ||
            conversations.some((c) => c.projectId === project.id && matches(c.title)),
        ),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projects, conversations, query],
  );

  const projectsScrollRef = useScrollNewProjectIntoView(visibleProjects);

  const standaloneChats = useMemo(
    () => sortConversations(conversations.filter((c) => !c.projectId && matches(c.title))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversations, query],
  );

  const threadsOf = useMemo(
    () => (projectId: string) =>
      sortConversations(conversations.filter((c) => c.projectId === projectId && matches(c.title))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversations, query],
  );

  const handleAddProject = async () => {
    const runtime = getRuntime();
    const selected = await runtime.selectWorkspaceDirectory?.();
    if (!selected) return;
    const result = await addProject(selected);
    if (result.error === "folder-missing") {
      requestConfirmation(
        {
          title: t("project.folderInvalidTitle"),
          description: t("project.folderInvalidDescription"),
          confirmLabel: t("common.ok"),
        },
        () => undefined,
      );
    }
  };

  const handleNewTask = (project: ProjectRecord) => {
    selectProject(project.id);
    if (!expandedRef.current.has(project.id))
      persistExpanded(new Set([...expandedRef.current, project.id]));
    const provider = useProviderStore.getState().getDefaultProvider();
    if (!provider) {
      onOpenSettings("providers");
      return;
    }
    void createConversation(provider.id, provider.modelId, project.id);
    window.dispatchEvent(new CustomEvent("evir:focus-composer"));
  };

  const handleNewChat = () => {
    // Standalone chats are never bound to a project, even while a project is open.
    selectProject(null);
    onNewConversation();
  };

  const handleSelectConversation = (projectId: string | null) => (conversationId: string) => {
    selectProject(projectId);
    void selectConversation(conversationId);
  };

  const handleLocate = (project: ProjectRecord) => {
    requestConfirmation(
      {
        title: t("project.locateTitle"),
        description: t("project.locateDescription", { name: project.displayName }),
        confirmLabel: t("sidebar.locateFolder"),
      },
      async () => {
        const runtime = getRuntime();
        const selected = await runtime.selectWorkspaceDirectory?.();
        if (!selected) return;
        await rebindProject(project.id, selected);
      },
    );
  };

  const handleRemoveProject = (project: ProjectRecord) => {
    requestConfirmation(
      {
        title: t("project.removeTitle"),
        description: t("project.removeDescription", { name: project.displayName }),
        confirmLabel: t("sidebar.removeProject"),
        tone: "warning",
      },
      () => void removeProject(project.id),
    );
  };

  const permissionProject = projects.find(({ id }) => id === permissionProjectId) ?? null;

  return (
    <>
      <aside className="sidebar flex h-full min-h-0 flex-col gap-2 overflow-hidden bg-sidebar px-2.5 pt-3 pb-2.5">
        <div className="brand-row flex h-8 shrink-0 items-center gap-2 px-1">
          <div
            className="brand-mark grid size-6 shrink-0 place-items-center overflow-hidden rounded-md"
            aria-hidden="true"
          >
            <img src="/evir-mark.svg" alt="" className="size-5" />
          </div>
          <div className="brand-lockup flex min-w-0 flex-1 items-baseline gap-1.5">
            <strong className="brand-name text-[13.5px] font-bold tracking-tight text-foreground">
              Evir
            </strong>
            <span className="brand-caption truncate text-[10.5px] text-muted">
              {t("sidebar.localAi")}
            </span>
          </div>
          <Tip content={t("sidebar.hide")} side="bottom">
            <Button
              variant="ghost"
              size="icon-sm"
              className="sidebar-close"
              onClick={onClose}
              aria-label={t("sidebar.hide")}
            >
              <X size={15} />
            </Button>
          </Tip>
        </div>

        <div className="sidebar-search relative flex h-8 shrink-0 items-center">
          <Search
            size={13}
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 text-muted"
          />
          <Input
            type="search"
            value={search}
            placeholder={t("sidebar.searchPlaceholder")}
            aria-label={t("sidebar.searchPlaceholder")}
            onChange={(event) => setSearch(event.target.value)}
            className={`h-8 rounded-lg bg-surface pl-7 text-[12px] placeholder:truncate ${
              search.length > 0 ? "pr-7" : "pr-3"
            }`}
          />
          {search.length > 0 && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("common.close")}
              onClick={() => setSearch("")}
              className="absolute right-1 text-muted hover:text-foreground"
            >
              <X size={11} />
            </Button>
          )}
        </div>

        {getRuntime().target === "desktop" && (onOpenReviewInbox || onOpenAutomations) && (
          <div className="grid shrink-0 grid-cols-2 gap-1 px-0.5">
            {onOpenReviewInbox && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 justify-start gap-1.5 px-2 text-[11.5px] text-muted hover:text-foreground"
                onClick={onOpenReviewInbox}
              >
                <Inbox size={13} className="shrink-0 text-primary" aria-hidden="true" />
                <span className="truncate">{t("reviewInbox.topbarLabel")}</span>
                {pendingReviewCount > 0 && (
                  <span className="ml-auto rounded-full bg-warning/20 px-1.5 text-[10px] font-semibold text-warning">
                    {pendingReviewCount}
                  </span>
                )}
              </Button>
            )}
            {onOpenAutomations && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 justify-start gap-1.5 px-2 text-[11.5px] text-muted hover:text-foreground"
                onClick={onOpenAutomations}
              >
                <Clock size={13} className="shrink-0 text-primary" aria-hidden="true" />
                <span className="truncate">{t("sidebar.automations")}</span>
              </Button>
            )}
          </div>
        )}

        <div className="sidebar-scroll flex min-h-0 flex-1 flex-col overflow-hidden">
          {getRuntime().target === "desktop" && (
            <section
              ref={projectsScrollRef}
              className="sidebar-section sidebar-section-projects flex min-h-0 shrink basis-1/2 flex-col overflow-y-auto pb-1"
              aria-label={t("sidebar.projects")}
            >
              <div className="section-label-row flex h-7 shrink-0 items-center justify-between pl-1.5">
                <div className="section-label text-[10.5px] font-semibold tracking-wide text-muted uppercase">
                  {t("sidebar.projects")}
                </div>
                <Tip content={t("sidebar.addProject")}>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => void handleAddProject()}
                    aria-label={t("sidebar.addProject")}
                  >
                    <FolderPlus size={13} />
                  </Button>
                </Tip>
              </div>
              {visibleProjects.length === 0 ? (
                <div className="empty-list px-2 py-2 text-[11.5px] text-muted">
                  {t("sidebar.noProjects")}
                </div>
              ) : (
                visibleProjects.map((project) => {
                  const isOpen = expanded.has(project.id);
                  const threads = threadsOf(project.id);
                  return (
                    <div key={project.id} className="project-group" data-project-id={project.id}>
                      <SidebarProjectItem
                        project={project}
                        expanded={isOpen}
                        active={currentProjectId === project.id}
                        folderMissing={folderMissing[project.id] ?? false}
                        onToggleExpand={() => {
                          const next = new Set(expandedRef.current);
                          if (next.has(project.id)) next.delete(project.id);
                          else next.add(project.id);
                          persistExpanded(next);
                        }}
                        onSelect={() => selectProject(project.id)}
                        onNewTask={() => handleNewTask(project)}
                        onTogglePin={() => void togglePinProject(project.id)}
                        onRename={(name) => void renameProject(project.id, name)}
                        onLocate={() => handleLocate(project)}
                        onPermission={() => setPermissionProjectId(project.id)}
                        onRemove={() => handleRemoveProject(project)}
                      />
                      {isOpen &&
                        (threads.length > 0 ? (
                          <div className="project-thread-list ml-3 flex flex-col border-l border-border/70 pl-1">
                            {threads.map((conversation) => (
                              <SidebarConversationItem
                                key={conversation.id}
                                conversation={conversation}
                                variant="thread"
                                status={statusIndex.statusOf(
                                  conversation.id,
                                  conversation.updatedAt,
                                )}
                                isActive={conversation.id === currentConversationId}
                                onSelect={() =>
                                  handleSelectConversation(project.id)(conversation.id)
                                }
                                onRename={(title) =>
                                  void renameConversation(conversation.id, title)
                                }
                                onTogglePin={() => void togglePin(conversation.id)}
                                onDelete={() =>
                                  requestConfirmation(
                                    {
                                      title: t("confirmation.deleteTitle"),
                                      description: t("confirmation.deleteDescription", {
                                        item: conversation.title || t("chat.title"),
                                      }),
                                      confirmLabel: t("provider.delete"),
                                    },
                                    () => deleteConversation(conversation.id),
                                  )
                                }
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="empty-list project-empty px-3 py-1.5 text-[11.5px] text-muted">
                            {t("sidebar.emptyProject")}
                          </div>
                        ))}
                    </div>
                  );
                })
              )}
            </section>
          )}

          <section
            className="sidebar-section sidebar-section-chats flex min-h-0 flex-1 flex-col overflow-hidden"
            aria-label={t("sidebar.chats")}
          >
            <div className="section-label-row flex h-7 shrink-0 items-center justify-between pl-1.5">
              <div className="section-label text-[10.5px] font-semibold tracking-wide text-muted uppercase">
                {t("sidebar.chats")}
              </div>
              <Tip content={`${t("sidebar.newChat")} (${shortcutModifier}N)`}>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={handleNewChat}
                  aria-label={t("sidebar.newChat")}
                >
                  <MessageSquarePlus size={13} />
                </Button>
              </Tip>
            </div>
            {standaloneChats.length === 0 ? (
              <div className="empty-list px-2 py-2 text-[11.5px] text-muted">
                {t("sidebar.noConversations")}
              </div>
            ) : (
              <div className="conversation-list flex min-h-0 flex-1 flex-col overflow-y-auto pb-1">
                {standaloneChats.map((conversation) => (
                  <SidebarConversationItem
                    key={conversation.id}
                    conversation={conversation}
                    status={statusIndex.statusOf(conversation.id, conversation.updatedAt)}
                    isActive={conversation.id === currentConversationId}
                    onSelect={() => handleSelectConversation(null)(conversation.id)}
                    onRename={(title) => void renameConversation(conversation.id, title)}
                    onTogglePin={() => void togglePin(conversation.id)}
                    onDelete={() =>
                      requestConfirmation(
                        {
                          title: t("confirmation.deleteTitle"),
                          description: t("confirmation.deleteDescription", {
                            item: conversation.title || t("chat.title"),
                          }),
                          confirmLabel: t("provider.delete"),
                        },
                        () => deleteConversation(conversation.id),
                      )
                    }
                  />
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="sidebar-footer flex shrink-0 flex-col gap-1 border-t border-border pt-2">
          {profileCount > 1 && (
            <button
              className="sidebar-identity flex w-full cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors select-none hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
              type="button"
              onClick={() => onOpenSettings("users")}
              aria-label={t("sidebar.editIdentity")}
            >
              <span
                className={`sidebar-identity-avatar grid size-7 shrink-0 place-items-center overflow-hidden rounded-full text-[11.5px] font-semibold text-white avatar-${identity.avatarColor}`}
              >
                {registry.avatar || identity.avatarImage ? (
                  <img
                    src={registry.avatar || identity.avatarImage}
                    alt=""
                    className="size-full object-cover"
                  />
                ) : (
                  localInitial
                )}
              </span>
              <span className="sidebar-identity-copy flex min-w-0 flex-1 items-center leading-tight">
                <strong className="truncate text-[12px] font-medium text-foreground">
                  {localName}
                </strong>
              </span>
              <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-muted" />
            </button>
          )}
          <Button
            variant="ghost"
            className="settings-button h-8 justify-start gap-2 px-1.5 text-[12px] font-normal text-muted hover:text-foreground"
            onClick={() => onOpenSettings()}
            aria-label={t("settings.title")}
          >
            <Settings2 size={15} />
            <span>{t("settings.title")}</span>
            <span className="settings-shortcut ml-auto text-[10px] text-muted" aria-hidden="true">
              {shortcutModifier},
            </span>
          </Button>
        </div>
      </aside>
      {permissionProject && (
        <ProjectPermissionPanel
          project={permissionProject}
          onClose={() => setPermissionProjectId(null)}
        />
      )}
      {confirmationDialog}
    </>
  );
}
