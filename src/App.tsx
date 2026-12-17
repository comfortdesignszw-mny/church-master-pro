/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { lazy, Suspense, type ReactNode } from "react";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { AppLayout } from "./components/AppLayout";
import { AuthProvider } from "./lib/auth";
import { StandaloneLegalPage } from "./components/LegalDocsModal";

const Dashboard = lazy(() => import("./pages/Dashboard").then((m) => ({ default: m.Dashboard })));
const Members = lazy(() => import("./pages/Members").then((m) => ({ default: m.Members })));
const Events = lazy(() => import("./pages/Events").then((m) => ({ default: m.Events })));
const Accounting = lazy(() => import("./pages/Accounting").then((m) => ({ default: m.Accounting })));
const Settings = lazy(() => import("./pages/Settings").then((m) => ({ default: m.Settings })));
const BibleStudy = lazy(() => import("./pages/BibleStudy").then((m) => ({ default: m.BibleStudy })));
const NoticeBoard = lazy(() => import("./pages/NoticeBoard").then((m) => ({ default: m.NoticeBoard })));

function PageLoader() {
  return (
    <div className="flex items-center justify-center min-h-[45vh]">
      <div className="flex flex-col items-center gap-3 text-slate-400">
        <div className="w-7 h-7 rounded-full border-2 border-gold-500/30 border-t-gold-500 animate-spin" />
        <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">Loading module...</p>
      </div>
    </div>
  );
}

const withSuspense = (element: ReactNode) => (
  <Suspense fallback={<PageLoader />}>{element}</Suspense>
);

const router = createBrowserRouter([
  {
    path: "/terms",
    element: <StandaloneLegalPage initialDoc="terms" />,
  },
  {
    path: "/privacy",
    element: <StandaloneLegalPage initialDoc="privacy" />,
  },
  {
    path: "/",
    element: <AppLayout />,
    children: [
      { path: "/", element: withSuspense(<Dashboard />) },
      { path: "members", element: withSuspense(<Members />) },
      { path: "events", element: withSuspense(<Events />) },
      { path: "accounting", element: withSuspense(<Accounting />) },
      { path: "notices", element: withSuspense(<NoticeBoard />) },
      { path: "settings", element: withSuspense(<Settings />) },
      { path: "bible-study", element: withSuspense(<BibleStudy />) },
    ],
  },
]);

export default function App() {
  return (
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
}
