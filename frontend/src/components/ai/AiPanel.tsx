import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bot, Loader2, Send, Sparkles } from "lucide-react";
import { apiGet, apiStream } from "@/lib/api";
import type { AiMessage, FileRec, Member } from "@/lib/types";
import { can } from "@/lib/status";
import { fmtTime } from "@/lib/format";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Entry = { role: "user" | "assistant"; content: string };

const QUICK_PROMPTS = [
  "Review the record and timeline for recent lab or measurement anomalies and list them.",
  "Suggest a discharge protocol for this patient based on the record, as a short checklist.",
  "Based on allergies, chronic conditions and documented medications, flag possible drug interactions to double-check.",
];

export function AiPanel({ patientId, patientName, initialFileId = "" }: { patientId: string; patientName: string; initialFileId?: string }) {
  const qc = useQueryClient();
  const [localExtras, setLocalExtras] = useState<Entry[]>([]);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [fileId, setFileId] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const { data: member } = useQuery({
    queryKey: ["me"],
    queryFn: () => apiGet<Member>("/me"),
    retry: false,
    staleTime: 60_000,
  });
  const allowed = can(member?.role, "ai.use");

  const { data: history } = useQuery({
    queryKey: ["ai-messages", patientId],
    queryFn: () => apiGet<AiMessage[]>(`/patients/${patientId}/ai/messages`),
    enabled: allowed,
  });

  const { data: files } = useQuery({
    queryKey: ["files", patientId],
    queryFn: () => apiGet<FileRec[]>(`/patients/${patientId}/files`),
    enabled: allowed,
  });

  useEffect(() => {
    if (initialFileId) setFileId(initialFileId);
  }, [initialFileId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [streaming, localExtras.length, history?.length]);

  const run = useMutation({
    mutationFn: async (vars: { intent: "chat" | "summary" | "extract"; question?: string; fileId?: string }) => {
      let acc = "";
      setStreaming("");
      await apiStream(`/patients/${patientId}/ai/stream`, {
        intent: vars.intent,
        question: vars.question ?? "",
        file_id: vars.fileId || null,
      }, {
        onDelta: (delta) => {
          acc += delta;
          setStreaming(acc);
        },
        onError: (message) => toast.error(message),
      });
      return { intent: vars.intent, text: acc };
    },
    onSuccess: ({ intent, text }) => {
      if (text) {
        if (intent === "chat") {
          setLocalExtras((x) => [...x, { role: "assistant", content: text }]);
        } else {
          setLocalExtras((x) => [...x, { role: "assistant", content: text }]);
          qc.invalidateQueries({ queryKey: ["events", patientId] });
        }
      }
    },
    onError: () => toast.error("The AI request failed — please try again"),
    onSettled: () => setStreaming(null),
  });

  if (!allowed) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Bot className="h-5 w-5" /> AI clinical assistant</CardTitle>
          <CardDescription>AI assistance is reserved for clinical staff (doctors, nurses and administrators).</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const busy = run.isPending;
  const entries: Entry[] = [
    ...(history ?? []).map((m) => ({ role: m.role, content: m.content })),
    ...localExtras,
  ];

  const send = (intent: "chat" | "summary" | "extract", question = "", id = "") => {
    if (busy) return;
    if (intent === "chat" && !question.trim()) return;
    if (intent === "extract" && !id) {
      toast.error("Choose a document first");
      return;
    }
    run.mutate({ intent, question, fileId: id });
  };

  return (
    <Card className="flex h-full flex-col border-[#A7F3D0] bg-[#F0FDF4]">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-[#064E3B]">
          <Sparkles className="h-5 w-5" /> AI clinical assistant
        </CardTitle>
        <CardDescription className="text-[#047857]">
          Scoped to {patientName}'s record, timeline and documents. Answers stream live.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <div className="flex flex-wrap gap-2" data-testid="ai-quick-prompts">
          <Button size="xs" variant="outline" disabled={busy} onClick={() => send("summary")} data-testid="ai-summary-button">
            Summarise record
          </Button>
          {QUICK_PROMPTS.map((p, i) => (
            <Button key={i} size="xs" variant="outline" disabled={busy} onClick={() => send("chat", p)} data-testid={`ai-quick-prompt-${i}`}>
              {p.split(",")[0].replace("Review the record and timeline for recent ", "Recent ")}
            </Button>
          ))}
        </div>

        <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="grid gap-1">
            <Label className="text-[#064E3B]">Extract from document</Label>
            <Select value={fileId} onValueChange={(v: string) => setFileId(v)}>
              <SelectTrigger data-testid="ai-file-select">
                <SelectValue>{(v: string) => (v ? files?.find((f) => f.id === v)?.original_filename || "Document" : "Choose a document")}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(files ?? []).map((f) => (
                  <SelectItem key={f.id} value={f.id}>{f.original_filename}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button variant="secondary" disabled={busy || !fileId} onClick={() => send("extract", "", fileId)} data-testid="ai-extract-button">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Extract details
          </Button>
        </div>

        <div ref={scrollRef} className="min-h-[280px] flex-1 space-y-3 overflow-y-auto rounded-lg border border-[#A7F3D0] bg-white p-3" data-testid="ai-messages">
          {entries.length === 0 && !streaming && (
            <p className="pt-16 text-center text-sm text-[#047857]">
              Ask about this patient, summarise the record, or extract details from a document.
            </p>
          )}
          {entries.map((m, i) => (
            <div key={i} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
              <div
                className={
                  m.role === "user"
                    ? "max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground whitespace-pre-wrap"
                    : "max-w-[85%] rounded-2xl rounded-bl-sm bg-[#ECFDF5] px-3 py-2 text-sm text-[#064E3B] whitespace-pre-wrap"
                }
                data-testid={m.role === "user" ? "ai-message-user" : "ai-message-assistant"}
              >
                {m.content}
              </div>
            </div>
          ))}
          {streaming !== null && (
            <div className="flex justify-start">
              <div className="max-w-[85%] rounded-2xl rounded-bl-sm bg-[#ECFDF5] px-3 py-2 text-sm text-[#064E3B] whitespace-pre-wrap" data-testid="ai-message-streaming">
                {streaming || <Loader2 className="h-4 w-4 animate-spin text-[#047857]" />}
              </div>
            </div>
          )}
        </div>

        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const q = input;
            setInput("");
            send("chat", q);
          }}
        >
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={busy ? "Assistant is responding…" : "Ask about this patient…"}
            disabled={busy}
            data-testid="ai-input"
          />
          <Button type="submit" size="icon" disabled={busy || !input.trim()} aria-label="Send" data-testid="ai-send-button">
            <Send className="h-4 w-4" />
          </Button>
        </form>
        <p className="text-center text-xs text-[#047857]">
          AI suggestions are clinical aids. Final decisions rest with the attending medical team. · {fmtTime(new Date().toISOString())}
        </p>
      </CardContent>
    </Card>
  );
}
