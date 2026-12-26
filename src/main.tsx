import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";

// The toast host belongs to the main window only.
const Toaster = lazy(() => import("./components/ui/sonner").then((m) => ({ default: m.Toaster })));
import { ErrorBoundary } from "./app/ErrorBoundary";
import "./i18n/config";
import "./styles/app.css";
// Feature-scoped CSS (§8): each file serves one feature domain; shared tokens
// and reset live in app.css, preview renderers in styles/preview.css.
import "./styles/features/shell/shell-layout.css";
import "./styles/features/sidebar/sidebar.css";
import "./styles/features/chat/conversation.css";
import "./styles/features/chat/markdown.css";
import "./styles/features/orchestration/workbench.css";
import "./styles/features/settings/settings-shell.css";
import "./styles/features/settings/identity.css";
import "./styles/features/settings/personalization.css";
import "./styles/features/settings/usage.css";
import "./styles/features/settings/provider.css";
import "./styles/features/settings/skills.css";
import "./styles/features/workspace/preview.css";
import "./styles/features/workspace/browser.css";
import "./styles/preview.css";

function renderWindow(content: React.ReactNode): void {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <ErrorBoundary>{content}</ErrorBoundary>
    </React.StrictMode>,
  );
}

async function bootstrap(): Promise<void> {
  // Browser chrome has its own capabilities. It needs no profile, chat
  // stores, database initialization or background notifications.
  if (window.location.hash === "#browser") {
    const { BrowserWorkbench } = await import("./app/BrowserWorkbench");
    renderWindow(<BrowserWorkbench />);
    return;
  }

  // Resolve the profile before importing stores that read the Dexie namespace
  // and profile-specific localStorage keys at module initialization.
  try {
    const { useProfileStore } = await import("./features/profiles/profile-service");
    await useProfileStore.getState().init();
  } catch {
    /* default profile */
  }
  const [{ App }, { startRunToastBridge }] = await Promise.all([
    import("./app/App"),
    import("./features/chat/run-toast-bridge"),
  ]);

  renderWindow(
    <>
      <App />
      <Suspense fallback={null}>
        <Toaster />
      </Suspense>
    </>,
  );

  // Background-run toasts (sidebar badges remain the primary status surface).
  startRunToastBridge();
}

void bootstrap();
