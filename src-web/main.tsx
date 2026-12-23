import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { deleteSavedGitHubTokens } from "./platform/githubTokens";
import { watchForAppUpdates } from "./platform/appUpdate";
import { registerServiceWorker } from "./platform/serviceWorker";
import { watchWindowControls } from "./platform/windowControls";
import { defaultSession, SessionProvider } from "./session";
import { useUiStore } from "./store/uiStore";
import "./index.css";

watchForAppUpdates(() => useUiStore.setState({ appUpdated: true }));
registerServiceWorker();
watchWindowControls();

// A browser without IndexedDB never saved a token, so a failure here has nothing to clean up.
deleteSavedGitHubTokens().catch(() => {});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SessionProvider session={defaultSession()}>
      <App />
    </SessionProvider>
  </StrictMode>,
);
