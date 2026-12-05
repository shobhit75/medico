import { Outlet } from "react-router-dom";
import { SidebarNav } from "./SidebarNav";
import { WorkspaceHeader } from "./WorkspaceHeader";

export default function AppLayout() {
  return (
    <div className="min-h-svh bg-background">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 lg:block" data-testid="sidebar">
        <SidebarNav />
      </aside>
      <div className="lg:pl-60">
        <WorkspaceHeader />
        <main className="mx-auto w-full max-w-7xl px-4 py-6 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}