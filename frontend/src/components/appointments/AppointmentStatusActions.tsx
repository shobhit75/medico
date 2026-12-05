import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiGet, apiPost } from "@/lib/api";
import type { Appointment, AppointmentStatus, Member } from "@/lib/types";
import { apptNextActions } from "@/lib/status";
import { Button } from "@/components/ui/button";

// The one or two next actions for an appointment, filtered by the viewer's role.
export function AppointmentStatusActions({ id, status }: { id: string; status: AppointmentStatus }) {
  const qc = useQueryClient();
  const { data: member } = useQuery({ queryKey: ["me"], queryFn: () => apiGet<Member>("/me"), retry: false, staleTime: 60_000 });
  const mutation = useMutation({
    mutationFn: (to: AppointmentStatus) => apiPost<Appointment>(`/appointments/${id}/status`, { to_status: to }),
    onSuccess: (appt) => {
      toast.success(`Appointment ${appt.status.replace("_", " ")}`);
      qc.invalidateQueries({ queryKey: ["appointments"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["events", appt.patient_id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not update appointment"),
  });

  const actions = apptNextActions(status, member?.role);
  if (actions.length === 0) return null;

  return (
    <span className="flex gap-1.5">
      {actions.map((a) => (
        <Button
          key={a.to}
          size="xs"
          variant={a.to === "cancelled" || a.to === "no_show" ? "ghost" : "outline"}
          disabled={mutation.isPending}
          onClick={() => mutation.mutate(a.to)}
          data-testid={`appointment-action-${a.to}-${id}`}
        >
          {a.label}
        </Button>
      ))}
    </span>
  );
}
