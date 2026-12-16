import { Loader2 } from "lucide-react";
import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import { AccessGate } from "./components/AccessGate.js";
import { SkipLink } from "./components/SkipLink.js";
import { useFocusReset } from "./hooks/useFocusReset.ts";

const HomePage = lazy(async () => {
  const module = await import("./pages/HomePage.tsx");
  return { default: module.HomePage };
});

const JoinPage = lazy(async () => {
  const module = await import("./pages/JoinPage.tsx");
  return { default: module.JoinPage };
});

const RoomSessionPage = lazy(async () => {
  const module = await import("./pages/RoomSessionPage.tsx");
  return { default: module.RoomSessionPage };
});

const ProblemsPage = lazy(async () => {
  const module = await import("./pages/ProblemsPage.tsx");
  return { default: module.ProblemsPage };
});

const SolverPage = lazy(async () => {
  const module = await import("./pages/SolverPage.tsx");
  return { default: module.SolverPage };
});

const StatusPage = lazy(async () => {
  const module = await import("./pages/StatusPage.tsx");
  return { default: module.StatusPage };
});

const NotFoundPage = lazy(async () => {
  const module = await import("./pages/NotFoundPage.tsx");
  return { default: module.NotFoundPage };
});

const PrivacyPage = lazy(async () => {
  const module = await import("./pages/PrivacyPage.tsx");
  return { default: module.PrivacyPage };
});

const TermsPage = lazy(async () => {
  const module = await import("./pages/TermsPage.tsx");
  return { default: module.TermsPage };
});

export function App() {
  useFocusReset();
  return (
    <>
      <span id="page-start" className="sr-only" tabIndex={-1} />
      <SkipLink />
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          {/* Public: status and legal pages must stay reachable without an invite. */}
          <Route path="/status" element={<StatusPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route
            path="*"
            element={
              <AccessGate>
                <Routes>
                  <Route path="/" element={<HomePage />} />
                  <Route path="/room/:roomCode" element={<JoinPage />} />
                  <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
                    <Route index element={<ProblemsPage />} />
                    <Route path="solve" element={<SolverPage />} />
                  </Route>
                  <Route path="*" element={<NotFoundPage />} />
                </Routes>
              </AccessGate>
            }
          />
        </Routes>
      </Suspense>
    </>
  );
}

function RouteFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--color-bg-primary)]">
      <div className="flex items-center gap-2 text-sm text-[var(--color-text-tertiary)]">
        <Loader2 size={16} className="animate-spin" />
        Loading...
      </div>
    </div>
  );
}
