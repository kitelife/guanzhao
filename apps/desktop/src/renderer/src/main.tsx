import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { installBridge } from "./api/bridge";
import { applyTheme, cachedTheme } from "./lib/theme";
import { applyFonts, cachedFonts } from "./lib/fonts";
import "./styles.css";

applyTheme(cachedTheme());
applyFonts(cachedFonts());
installBridge();

// Not using StrictMode: Monaco's create/dispose is sensitive to container state, and the
// double-invoked effects in dev mode mount the editor onto an already-cleaned-up container.
ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
