import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { deleteSavedGitHubTokens } from "./platform/githubTokens";
import { watchForAppUpdates } from "./platform/appUpdate";
import { registerServiceWorker } from "./shell/serviceWorker";
import { installWindowHooks } from "./shell/windowHooks";
import { watchConnectivity } from "./shell/connectivity";
import { watchWindowControls } from "./platform/windowControls";
import { CurrentSessionProvider } from "./shell/CurrentSessionProvider";
import { replaceSession } from "./shell/currentSession";
import { useUiStore } from "./store/uiStore";
import { startWebsiteTheme } from "./shell/websiteTheme";
import { installSettings } from "./settings/install";
import { websiteSettings } from "./shell/websiteSettings";
import "./index.css";

// The E2E hooks come before the first session is published.
installWindowHooks();

// The theme goes on <html> before the first render (the pre-paint script has already painted it in <head>).
installSettings(websiteSettings());
startWebsiteTheme();

watchForAppUpdates(() => useUiStore.setState({ appUpdated: true }));
// The store hears the worker's first report.
watchConnectivity();
registerServiceWorker();
watchWindowControls();

// A browser without IndexedDB never saved a token, so a failure here has nothing to clean up.
deleteSavedGitHubTokens().catch(() => {});

// Each website session is made by replaceSession(), which loads its built-in types and starts its watchers (its
// project files watched, validation run as it changes). This is the first; each open makes the next.
replaceSession();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CurrentSessionProvider>
      <App />
    </CurrentSessionProvider>
  </StrictMode>,
);
