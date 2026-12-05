import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { Menu, Moon, Plus, Search, Sun } from "lucide-react";
import { apiGet } from "@/lib/api";
import type { Member } from "@/lib/types";
import { can } from "@/lib/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { NewPatientDialog } from "@/components/patients/NewPatientDialog";
import { SidebarNav } from "./SidebarNav";

export function WorkspaceHeader() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [newPatient, setNewPatient] = useState(false);
  const { theme, setTheme } = useTheme();
  const { data: member } = useQuery({
    queryKey: ["me"],
    queryFn: () => apiGet<Member>("/me"),
    retry: false,
    staleTime: 60_000,
  });

  return (
    <header className="sticky top-0 z-30 flex items-center gap-3 border-b bg-background/95 px-4 py-3 backdrop-blur lg:px-8">
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              aria-label="Open navigation"
              data-testid="mobile-menu-button"
            >
              <Menu className="h-5 w-5" />
            </Button>
          }
        />
        <SheetContent side="left" className="w-72 p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SidebarNav onNavigate={() => setMobileOpen(false)} />
        </SheetContent>
      </Sheet>

      <form
        className="max-w-md flex-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) navigate(`/patients?q=${encodeURIComponent(q.trim())}`);
        }}
      >
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search patients by name or MRN…"
            className="pl-9"
            aria-label="Search patients"
            data-testid="patient-search-input"
          />
        </div>
      </form>

      <div className="ml-auto flex items-center gap-2">
        {can(member?.role, "patients.create") && (
          <Button size="sm" onClick={() => setNewPatient(true)} data-testid="new-patient-btn">
            <Plus className="h-4 w-4" /> New patient
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          aria-label="Toggle theme"
          data-testid="theme-toggle"
        >
          {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>
      </div>

      <NewPatientDialog open={newPatient} onOpenChange={setNewPatient} />
    </header>
  );
}
