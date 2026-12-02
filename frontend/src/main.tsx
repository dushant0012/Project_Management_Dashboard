import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { Provider } from "react-redux";
import { store } from "./store";
import { ThemeProvider } from "./context/ThemeContext";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { installChunkRecovery } from "./lib/chunkRecovery";
import { BuildVersionChecker } from "./components/BuildVersionChecker";
import "./index.css";

/* Before React mounts: a stale chunk can fail during the very first import,
   which is earlier than any ErrorBoundary exists to catch it. */
installChunkRecovery();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Provider store={store}>
      <ThemeProvider>
        <BuildVersionChecker>
          <BrowserRouter>
            {/* Last line of defence: a crash in the shell shows a message, never a blank page. */}
            <ErrorBoundary>
              <App />
            </ErrorBoundary>
          </BrowserRouter>
        </BuildVersionChecker>
      </ThemeProvider>
    </Provider>
  </React.StrictMode>,
);
