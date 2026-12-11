import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./index.css";

const isPetMode =
  typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mode") === "pet";

const LazyMainApp = lazy(() => import("./App").then((m) => ({ default: m.App })));
const LazyDesktopPetApp = lazy(() =>
  import("./components/pet/DesktopPetApp").then((m) => ({ default: m.DesktopPetApp })),
);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary scope={isPetMode ? "桌面宠物" : "应用"}>
      <Suspense fallback={null}>
        {isPetMode ? <LazyDesktopPetApp /> : <LazyMainApp />}
      </Suspense>
    </ErrorBoundary>
  </React.StrictMode>,
);
