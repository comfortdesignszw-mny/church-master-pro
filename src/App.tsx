/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { AppLayout } from "./components/AppLayout";
import { Dashboard } from "./pages/Dashboard";
import { Members } from "./pages/Members";
import { Events } from "./pages/Events";
import { Accounting } from "./pages/Accounting";
import { Settings } from "./pages/Settings";
import { BibleStudy } from "./pages/BibleStudy";
import { NoticeBoard } from "./pages/NoticeBoard";
import { AuthProvider } from "./lib/auth";
import { StandaloneLegalPage } from "./components/LegalDocsModal";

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
      { path: "/", element: <Dashboard /> },
      { path: "members", element: <Members /> },
      { path: "events", element: <Events /> },
      { path: "accounting", element: <Accounting /> },
      { path: "notices", element: <NoticeBoard /> },
      { path: "settings", element: <Settings /> },
      { path: "bible-study", element: <BibleStudy /> },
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
