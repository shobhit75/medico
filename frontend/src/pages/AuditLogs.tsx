import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api";
import type { Member } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type AuditRecord = {
  actor_id: string; actor_name: string; actor_role: string; action: string;
  entity: string; entity_id: string; details: Record<string, unknown>; created_at: string;
};
type AuditResponse = { items: AuditRecord[]; count: number };

export default function AuditLogs() {
  const [entity, setEntity] = useState("");
  const [actor, setActor] = useState("");
  const { data: member } = useQuery({ queryKey: ["me"], queryFn: () => apiGet<Member>("/me"), retry: false });
  const params = new URLSearchParams();
  if (entity) params.set("entity", entity);
  if (actor.trim()) params.set("actor_id", actor.trim());
  params.set("limit", "200");
  const search = params.toString();
  const { data, isLoading, isError } = useQuery({
    queryKey: ["audit-logs", search],
    queryFn: () => apiGet<AuditResponse>(`/audit-logs?${search}`),
    enabled: member?.role === "admin",
    retry: false,
  });
  if (member && member.role !== "admin") return <div className="rounded-lg border p-6"><h1 className="text-xl font-semibold">Audit log</h1><p className="mt-2 text-sm text-muted-foreground">Administrator access is required to review operational audit records.</p></div>;
  return <div className="space-y-6">
    <div><h1 className="text-2xl font-semibold">Audit log</h1><p className="text-sm text-muted-foreground">Review administrative and clinical-operation actions recorded by MediCore.</p></div>
    <Card><CardContent className="flex flex-wrap items-end gap-3 pt-5">
      <label className="grid gap-1 text-sm">Entity
        <select className="h-9 rounded-md border bg-background px-3 text-sm" value={entity} onChange={(e) => setEntity(e.target.value)}>
          <option value="">All entities</option>{["prescription", "lab_order", "admission", "invoice", "file"].map((item) => <option key={item} value={item}>{item.replace("_", " ")}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">Actor ID<Input value={actor} onChange={(e) => setActor(e.target.value)} placeholder="Clerk user ID" /></label>
      <Button size="sm" variant="outline" onClick={() => { setEntity(""); setActor(""); }}>Clear</Button>
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Recorded actions</CardTitle><CardDescription>{isError ? "Audit service unavailable." : isLoading ? "Loading…" : `${data?.count ?? 0} record(s), newest first`}</CardDescription></CardHeader>
      <CardContent className="space-y-2">
        {isError && <p className="text-sm text-destructive">Could not load audit records.</p>}
        {data?.items.map((item, index) => <div key={`${item.entity}-${item.entity_id}-${item.created_at}-${index}`} className="flex flex-wrap items-start gap-3 rounded-lg border p-3">
          <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><b className="text-sm">{item.action.replaceAll("_", " ")}</b><Badge variant="outline">{item.entity}</Badge><Badge variant="secondary">{item.actor_role}</Badge></div>
            <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{item.entity_id}</p>
            <p className="mt-1 text-xs text-muted-foreground">{item.actor_name || item.actor_id} · {new Date(item.created_at).toLocaleString()}</p>
            {Object.keys(item.details ?? {}).length > 0 && <details className="mt-2 text-xs"><summary className="cursor-pointer text-muted-foreground">Safe audit metadata</summary><pre className="mt-2 overflow-auto rounded bg-muted p-2">{JSON.stringify(item.details, null, 2)}</pre></details>}
          </div>
        </div>)}
        {!isLoading && !isError && !data?.items.length && <p className="py-8 text-center text-sm text-muted-foreground">No audit entries match these filters.</p>}
      </CardContent></Card>
    <p className="text-xs text-muted-foreground">The audit feed covers implemented operational events; it does not yet provide tamper-evident, externally retained audit storage.</p>
  </div>;
}
