import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { deleteSavedGitHubTokens } from "./platform/githubTokens";
import "./index.css";

// A browser without IndexedDB never saved a token, so a failure here has nothing to clean up.
deleteSavedGitHubTokens().catch(() => {});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
