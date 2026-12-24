import "./shell/windowHooks";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { deleteSavedGitHubTokens } from "./platform/githubTokens";
import { watchForAppUpdates } from "./platform/appUpdate";
import { registerServiceWorker } from "./shell/serviceWorker";
import { watchWindowControls } from "./platform/windowControls";
import { SessionProvider, startSessionWatchers } from "./session";
import { currentSession } from "./shell/currentSession";
import { useUiStore } from "./store/uiStore";
import "./index.css";

watchForAppUpdates(() => useUiStore.setState({ appUpdated: true }));
registerServiceWorker();
watchWindowControls();

// A browser without IndexedDB never saved a token, so a failure here has nothing to clean up.
deleteSavedGitHubTokens().catch(() => {});

// The website's one session watches its project files and validates from the start; a shell that
// creates more sessions calls this for each.
const session = currentSession();
startSessionWatchers(session);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SessionProvider session={session}>
      <App />
    </SessionProvider>
  </StrictMode>,
);
