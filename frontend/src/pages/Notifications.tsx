import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { apiGet, apiPost } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type Notification = {
  id: string; kind: string; title: string; message: string; link: string;
  created_at: string; read_at: string | null;
};
type NotificationResponse = { items: Notification[]; unread_count: number };

export default function Notifications() {
  const qc = useQueryClient();
  const { data, isLoading, isError } = useQuery({
    queryKey: ["notifications"],
    queryFn: () => apiGet<NotificationResponse>("/notifications"),
    refetchInterval: 30_000,
    retry: false,
  });
  const markRead = useMutation({
    mutationFn: (id: string) => apiPost<Notification>(`/notifications/${id}/read`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }),
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not mark notification as read"),
  });
  const markAll = useMutation({
    mutationFn: () => apiPost<{ marked_read: number }>("/notifications/read-all"),
    onSuccess: (result) => {
      toast.success(`${result.marked_read} notification(s) marked as read`);
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not mark notifications as read"),
  });
  return <div className="space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">Notifications</h1><p className="text-sm text-muted-foreground">Patient updates, schedule changes and staff access notices.</p></div>
      <Button size="sm" variant="outline" onClick={() => markAll.mutate()} disabled={!data?.unread_count || markAll.isPending}><CheckCheck className="mr-1 h-4 w-4" />Mark all read</Button>
    </div>
    <Card><CardHeader><CardTitle className="flex items-center gap-2"><Bell className="h-4 w-4" />Inbox <Badge variant="secondary">{data?.unread_count ?? 0} unread</Badge></CardTitle><CardDescription>{isError ? "Notification service unavailable." : isLoading ? "Loading…" : `${data?.items.length ?? 0} recent notification(s)`}</CardDescription></CardHeader>
      <CardContent className="space-y-2">
        {isError && <p className="text-sm text-destructive">Could not load notifications.</p>}
        {data?.items.map((item) => <div key={item.id} className={`flex flex-wrap items-start gap-3 rounded-lg border p-3 ${item.read_at ? "" : "border-primary/40 bg-primary/[0.03]"}`}>
          <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-primary" style={{ opacity: item.read_at ? 0.15 : 1 }} aria-label={item.read_at ? "Read" : "Unread"} />
          <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><p className="font-medium">{item.title}</p>{!item.read_at && <Badge>New</Badge>}</div><p className="mt-1 text-sm text-muted-foreground">{item.message}</p><p className="mt-1 text-xs text-muted-foreground">{new Date(item.created_at).toLocaleString()}</p></div>
          <div className="flex items-center gap-2">
            {item.link && <Link className="inline-flex h-9 items-center justify-center rounded-md border px-3 text-sm font-medium transition-colors hover:bg-accent" to={item.link}>Open</Link>}
            {!item.read_at && <Button size="sm" variant="ghost" disabled={markRead.isPending} onClick={() => markRead.mutate(item.id)}>Mark read</Button>}
          </div>
        </div>)}
        {!isLoading && !isError && !data?.items.length && <div className="py-10 text-center"><Bell className="mx-auto h-8 w-8 text-muted-foreground/50" /><p className="mt-3 text-sm text-muted-foreground">You are all caught up.</p></div>}
      </CardContent></Card>
    <p className="text-xs text-muted-foreground">Notification messages intentionally avoid diagnosis, medication details and other sensitive clinical content. Open the authenticated patient workspace to review the record.</p>
  </div>;
}
