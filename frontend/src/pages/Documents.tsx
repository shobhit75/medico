import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { apiDelete, apiDownload, apiGet } from "@/lib/api";
import type { FileRec } from "@/lib/types";
import { CATEGORY_LABEL } from "@/lib/status";
import { fmtDate } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function Documents() {
  const qc = useQueryClient();
  const { data: files, isLoading, isError } = useQuery({
    queryKey: ["files"],
    queryFn: () => apiGet<FileRec[]>("/files"),
    retry: false,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiDelete<{ status: string }>(`/files/${id}`),
    onSuccess: () => { toast.success("Document removed from the active registry"); qc.invalidateQueries({ queryKey: ["files"] }); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not delete document"),
  });
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Documents</h1>
        <p className="text-sm text-muted-foreground">A hospital-wide index of patient documents. Upload documents from the patient's Documents tab.</p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Clinical document registry</CardTitle>
          <CardDescription>{isError ? "Document service unavailable." : isLoading ? "Loading…" : `${files?.length ?? 0} document(s)`}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {isError && <p className="text-sm text-destructive">Could not load documents.</p>}
          {!isLoading && !isError && !files?.length && <p className="py-8 text-center text-sm text-muted-foreground">No documents have been uploaded.</p>}
          {files?.map((file) => (
            <div key={file.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{file.original_filename}</p>
                <p className="text-xs text-muted-foreground">
                  <Link className="hover:underline" to={`/patients/${file.patient_id}`}>{file.patient_name || "Patient record"}</Link>
                  {" · "}{formatSize(file.size)}{" · "}{file.uploaded_by_name || "Staff"}{" · "}{fmtDate(file.created_at)}
                </p>
              </div>
              <Badge variant="outline">{CATEGORY_LABEL[file.category] ?? file.category}</Badge>
              <Button size="xs" variant="outline" onClick={() => apiDownload(`/files/${file.id}/download`, file.original_filename).catch((err) => toast.error(err instanceof Error ? err.message : "Download failed"))}>Download</Button>
              <Button size="xs" variant="ghost" disabled={remove.isPending} onClick={() => {
                if (window.confirm("Remove this document from the active patient registry?")) remove.mutate(file.id);
              }}>Delete</Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
