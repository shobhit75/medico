import { NavLink } from "react-router-dom";
import { BarChart3, Bell, Building2, CalendarDays, FileText, HeartPulse, LayoutDashboard, ScrollText, ShieldCheck, Stethoscope, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { UserButton } from "@clerk/react";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api";
import type { Member, StaffRole } from "@/lib/types";
import { DASHBOARD_ROLES } from "@/lib/roleRoutes";
import { ROLE_LABEL } from "@/lib/status";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

interface NavItem { to: string; label: string; icon: LucideIcon; end?: boolean; adminOnly?: boolean; roles?: StaffRole[]; }
const ITEMS: NavItem[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true, roles: DASHBOARD_ROLES },
  { to: "/patients", label: "Patients", icon: Users, roles: ["admin", "doctor", "nurse", "front_desk"] },
  { to: "/appointments", label: "Appointments", icon: CalendarDays, roles: ["admin", "doctor", "nurse", "front_desk"] },
  { to: "/documents", label: "Documents", icon: FileText, roles: ["admin", "doctor", "nurse", "front_desk"] },
  { to: "/clinical", label: "Clinical operations", icon: Stethoscope, roles: ["admin", "doctor", "nurse", "front_desk", "lab_technician", "billing_officer"] },
  { to: "/resources", label: "Hospital resources", icon: Building2, roles: ["admin", "doctor", "nurse"] },
  { to: "/reports", label: "Reports", icon: BarChart3, roles: ["admin", "doctor", "nurse", "front_desk"] },
  { to: "/notifications", label: "Notifications", icon: Bell },
  { to: "/audit", label: "Audit log", icon: ScrollText, adminOnly: true },
  { to: "/users", label: "Users & roles", icon: ShieldCheck, adminOnly: true },
];

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const { data: member } = useQuery({ queryKey: ["me"], queryFn: () => apiGet<Member>("/me"), retry: false, staleTime: 60_000 });
  const { data: notices } = useQuery({
    queryKey: ["notifications"],
    queryFn: () => apiGet<{ unread_count: number }>("/notifications"),
    enabled: !!member,
    refetchInterval: 30_000,
    retry: false,
  });
  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex items-center gap-3 px-5 pt-6 pb-5">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground"><HeartPulse className="h-5 w-5" /></span>
        <div><p className="font-heading text-lg font-semibold leading-none">MediCore</p><p className="mt-1 text-xs text-white/60">Patient care workspace</p></div>
      </div>
      <nav className="flex-1 space-y-1 px-3" data-testid="sidebar-nav">
        {ITEMS.filter((item) => ((!item.adminOnly || member?.role === "admin") && (!item.roles || !member || item.roles.includes(member.role)))).map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} onClick={onNavigate}
            data-testid={`nav-link-${item.label.toLowerCase().replace(/[^a-z]+/g, "-")}`}
            className={({ isActive }) => cn("flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors duration-150",
              isActive ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-white/70 hover:bg-white/10 hover:text-white")}>
            <item.icon className="h-4 w-4" />{item.label}{item.to === "/notifications" && !!notices?.unread_count && <span className="ml-auto rounded-full bg-primary px-2 py-0.5 text-[10px] leading-none text-primary-foreground">{notices.unread_count > 99 ? "99+" : notices.unread_count}</span>}
          </NavLink>
        ))}
      </nav>
      <div className="border-t border-sidebar-border px-5 py-4">
        {member ? <div className="flex items-center justify-between gap-2"><div className="min-w-0">
          <p className="truncate text-sm font-medium text-white">{member.name || "Staff"}</p>
          <Badge variant="outline" className="mt-1 border-white/20 bg-white/10 text-[11px] font-normal text-white" data-testid="sidebar-role-badge">{ROLE_LABEL[member.role]}</Badge>
        </div><UserButton /></div> : <div className="h-9" />}
      </div>
    </div>
  );
}
