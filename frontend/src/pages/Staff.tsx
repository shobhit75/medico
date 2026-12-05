import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiGet, apiPatch } from "@/lib/api";
import type { Member, StaffRole, UsersList } from "@/lib/types";
import { ROLE_LABEL } from "@/lib/status";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const ROLES: StaffRole[] = ["admin", "doctor", "nurse", "lab_technician", "billing_officer", "front_desk"];

export default function Staff() {
  const qc = useQueryClient();
  const { data: member } = useQuery({ queryKey: ["me"], queryFn: () => apiGet<Member>("/me"), retry: false });
  const { data, isLoading, isError } = useQuery({
    queryKey: ["users"],
    queryFn: () => apiGet<UsersList>("/users"),
    enabled: member?.role === "admin",
    retry: false,
  });
  const updateRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: StaffRole }) => apiPatch<{ user_id: string; role: StaffRole }>(`/users/${encodeURIComponent(id)}/role`, { role }),
    onSuccess: () => { toast.success("Staff role updated"); qc.invalidateQueries({ queryKey: ["users"] }); qc.invalidateQueries({ queryKey: ["me"] }); qc.invalidateQueries({ queryKey: ["staff"] }); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Role update failed"),
  });
  if (member && member.role !== "admin") return <div className="rounded-lg border p-6"><h1 className="text-xl font-semibold">Staff management</h1><p className="mt-2 text-sm text-muted-foreground">Administrator access is required to manage staff roles.</p></div>;
  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-semibold">Staff & access</h1><p className="text-sm text-muted-foreground">Review registered staff accounts and assign least-privilege roles.</p></div>
      <Card>
        <CardHeader><CardTitle>Staff directory</CardTitle><CardDescription>{isError ? "Could not load staff directory." : isLoading ? "Loading…" : `${data?.users.length ?? 0} staff account(s)`}</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          {isError && <p className="text-sm text-destructive">The account needs administrator permission to view this directory.</p>}
          {data?.users.map((user) => (
            <div key={user.user_id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
              <div className="min-w-0 flex-1"><p className="font-medium">{user.name || "Unnamed staff member"}</p><p className="truncate text-xs text-muted-foreground">{user.email || user.user_id}</p></div>
              <Badge variant="outline">{ROLE_LABEL[user.role]}</Badge>
              <select
                aria-label={`Role for ${user.name || user.user_id}`}
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={user.role}
                disabled={updateRole.isPending || user.user_id === member?.user_id}
                onChange={(e) => updateRole.mutate({ id: user.user_id, role: e.target.value as StaffRole })}
              >
                {(data?.roles as StaffRole[] ?? ROLES).map((role) => <option key={role} value={role}>{ROLE_LABEL[role]}</option>)}
              </select>
            </div>
          ))}
          {!isLoading && !isError && !data?.users.length && <p className="py-8 text-center text-sm text-muted-foreground">No staff members have signed in yet.</p>}
        </CardContent>
      </Card>
    </div>
  );
}
