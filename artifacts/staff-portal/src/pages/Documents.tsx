import React, { useState } from "react";
import { Link } from "wouter";
import {
  FileText, Plus, Search, Eye, Trash2,
  FolderOpen, FileClock, CheckCircle2, ArrowRightLeft,
} from "lucide-react";
import { useListDocuments, getListDocumentsQueryKey, useDeleteDocument } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { format } from "date-fns";

const ku: React.CSSProperties = { fontFamily: "'Noto Kufi Arabic', sans-serif" };

const statusOptions = ["نوێ", "لە پێداچوونەوەدایە", "پەسەندکراوە", "ڕەتکراوەتەوە", "کۆتاییهاتووە"];

function statusBadge(status: string) {
  if (status === "پەسەندکراوە")
    return "bg-emerald-500/12 text-emerald-700 border-emerald-500/25 dark:text-emerald-400";
  if (status === "ڕەتکراوەتەوە")
    return "bg-rose-500/12 text-rose-700 border-rose-500/25 dark:text-rose-400";
  if (status === "لە پێداچوونەوەدایە" || status.includes("ئاڕاستەکرا"))
    return "bg-amber-500/12 text-amber-700 border-amber-500/25 dark:text-amber-400";
  if (status === "کۆتاییهاتووە")
    return "bg-slate-500/12 text-slate-600 border-slate-500/25";
  return "bg-violet-500/12 text-violet-700 border-violet-500/25 dark:text-violet-400";
}

export default function Documents() {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const { toast } = useToast();

  const queryParams = {
    ...(search && { search }),
    ...(statusFilter !== "all" && { status: statusFilter }),
  };

  const { data: documents, isLoading, refetch } = useListDocuments(queryParams, {
    query: { queryKey: getListDocumentsQueryKey(queryParams) },
  });

  const deleteMutation = useDeleteDocument({
    mutation: {
      onSuccess: () => { toast({ title: "نوسراوەکە بە سەرکەوتوویی سڕایەوە." }); refetch(); setDeleteId(null); },
      onError: (err: any) => { toast({ title: "هەڵە لە سڕینەوە.", description: err.message, variant: "destructive" }); setDeleteId(null); },
    },
  });

  // Stat counters
  const total = documents?.length ?? 0;
  const forwarded = documents?.filter((d) => d.current_status.includes("ئاڕاستەکرا")).length ?? 0;
  const approved = documents?.filter((d) => d.current_status === "پەسەندکراوە").length ?? 0;
  const pending = documents?.filter((d) => d.current_status === "لە پێداچوونەوەدایە").length ?? 0;

  return (
    <div className="space-y-6" data-testid="page-documents" style={ku}>

      {/* ── Header ── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="rounded-2xl bg-gradient-to-br from-violet-500 to-violet-700 p-2.5 shadow-md shadow-violet-500/20">
            <FileText className="h-6 w-6 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">بەڕێوەبردنی نوسراوەکان</h1>
            <p className="text-sm text-muted-foreground mt-0.5">نوسراوی فەرمی و کاغەزەکانی ڕێکخراوەکە بەدواداچوون بکە.</p>
          </div>
        </div>
        <Button asChild className="bg-violet-600 hover:bg-violet-700 text-white gap-2 shadow-sm rounded-xl h-10 px-5">
          <Link href="/documents/new">
            <Plus className="h-4 w-4" />
            زیادکردنی نوسراوی نوێ
          </Link>
        </Button>
      </div>

      {/* ── Stat cards ── */}
      {!isLoading && total > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { label: "کۆی نوسراوەکان", value: total, icon: FolderOpen, color: "text-violet-600", bg: "bg-violet-500/10" },
            { label: "لە پێداچوونەوەدایە", value: pending, icon: FileClock, color: "text-amber-600", bg: "bg-amber-500/10" },
            { label: "ئاڕاستەکراوەکان", value: forwarded, icon: ArrowRightLeft, color: "text-blue-600", bg: "bg-blue-500/10" },
            { label: "پەسەندکراوەکان", value: approved, icon: CheckCircle2, color: "text-emerald-600", bg: "bg-emerald-500/10" },
          ].map(({ label, value, icon: Icon, color, bg }) => (
            <div key={label} className="bg-card border border-border rounded-2xl px-4 py-3.5 flex items-center gap-3 shadow-sm">
              <div className={`${bg} rounded-xl p-2 shrink-0`}>
                <Icon className={`h-4 w-4 ${color}`} />
              </div>
              <div className="min-w-0">
                <p className="text-xl font-bold leading-none">{value}</p>
                <p className="text-xs text-muted-foreground mt-1 truncate">{label}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── Filters ── */}
      <div className="flex flex-col sm:flex-row gap-3 p-4 bg-card border border-border rounded-2xl shadow-sm">
        <div className="relative flex-1">
          <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            placeholder="گەڕان بە بابەت..."
            className="pr-9 text-right bg-background rounded-xl border-border/70 h-10"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={ku}
          />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-full sm:w-[210px] bg-background rounded-xl border-border/70 h-10" style={ku}>
            <SelectValue placeholder="دۆخی نوسراو" />
          </SelectTrigger>
          <SelectContent style={ku}>
            <SelectItem value="all">هەموو دۆخەکان</SelectItem>
            {statusOptions.map((s) => (
              <SelectItem key={s} value={s}>{s}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* ── Table ── */}
      <div className="bg-card border border-border rounded-2xl shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/30">
                <th className="px-5 py-3.5 font-semibold text-right text-xs text-muted-foreground uppercase tracking-wide">ژ. نوسراو</th>
                <th className="px-5 py-3.5 font-semibold text-right text-xs text-muted-foreground uppercase tracking-wide">ڕێکەوت</th>
                <th className="px-5 py-3.5 font-semibold text-right text-xs text-muted-foreground uppercase tracking-wide">بابەت</th>
                <th className="px-5 py-3.5 font-semibold text-right text-xs text-muted-foreground uppercase tracking-wide hidden md:table-cell">دروستکەر</th>
                <th className="px-5 py-3.5 font-semibold text-right text-xs text-muted-foreground uppercase tracking-wide">دۆخ</th>
                <th className="px-5 py-3.5 font-semibold text-right text-xs text-muted-foreground uppercase tracking-wide">کردار</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="px-5 py-16 text-center">
                    <div className="flex flex-col items-center gap-3 text-muted-foreground">
                      <div className="h-8 w-8 rounded-full border-2 border-violet-400 border-t-transparent animate-spin" />
                      <span className="text-sm">چاوەڕێ بکە...</span>
                    </div>
                  </td>
                </tr>
              ) : !documents?.length ? (
                <tr>
                  <td colSpan={6} className="px-5 py-16 text-center">
                    <div className="flex flex-col items-center gap-3">
                      <div className="rounded-2xl bg-muted/60 p-5">
                        <FolderOpen className="h-10 w-10 text-muted-foreground/40" />
                      </div>
                      <div>
                        <p className="font-semibold text-foreground">هیچ نوسراوێک نەدۆزرایەوە</p>
                        <p className="text-sm text-muted-foreground mt-1">
                          {search || statusFilter !== "all" ? "گۆڕانکاری لە فلتەرەکان بکە" : "نوسراوی نوێ زیاد بکە"}
                        </p>
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                documents.map((doc) => (
                  <tr
                    key={doc.id}
                    className="border-b border-border/50 last:border-0 hover:bg-muted/25 transition-colors group"
                  >
                    <td className="px-5 py-4 text-right">
                      <Link
                        href={`/documents/${doc.id}`}
                        className="font-bold text-violet-600 hover:text-violet-700 hover:underline underline-offset-2 transition-colors"
                      >
                        {doc.document_number}
                      </Link>
                    </td>
                    <td className="px-5 py-4 text-right text-muted-foreground text-xs tabular-nums">
                      {format(new Date(doc.document_date), "yyyy/MM/dd")}
                    </td>
                    <td className="px-5 py-4 text-right max-w-[220px]">
                      <span className="truncate block text-foreground/90">{doc.subject}</span>
                    </td>
                    <td className="px-5 py-4 text-right text-muted-foreground text-xs hidden md:table-cell">
                      {doc.creator_name || "—"}
                    </td>
                    <td className="px-5 py-4 text-right">
                      <span className={`inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-semibold border ${statusBadge(doc.current_status)}`}>
                        {doc.current_status}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-right">
                      <div className="flex items-center justify-end gap-1.5 opacity-80 group-hover:opacity-100 transition-opacity">
                        <Button variant="ghost" size="sm" asChild className="h-8 rounded-lg text-xs gap-1.5 hover:bg-violet-500/10 hover:text-violet-700" style={ku}>
                          <Link href={`/documents/${doc.id}`}>
                            <Eye className="h-3.5 w-3.5" /> بینین
                          </Link>
                        </Button>
                        <Button
                          variant="ghost" size="icon"
                          onClick={() => setDeleteId(doc.id)}
                          className="h-8 w-8 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                          aria-label="سڕینەوەی نوسراو"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {documents && documents.length > 0 && (
          <div className="px-5 py-3 border-t border-border bg-muted/20 text-xs text-muted-foreground text-right">
            کۆی <span className="font-semibold text-foreground">{documents.length}</span> نوسراو نیشاندراوە
          </div>
        )}
      </div>

      {/* ── Delete dialog ── */}
      <AlertDialog open={deleteId !== null} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent style={ku} className="rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <div className="rounded-xl bg-destructive/10 p-1.5">
                <Trash2 className="h-4 w-4 text-destructive" />
              </div>
              دڵنیایت لە سڕینەوە؟
            </AlertDialogTitle>
            <AlertDialogDescription>
              ئەم کردارە گەڕانەوەی نییە. نوسراوەکە و هەموو تۆمارەکانی بە تەواوی دەسڕێتەوە.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-row-reverse gap-2">
            <AlertDialogCancel style={ku} className="rounded-xl">پاشگەزبوونەوە</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteId && deleteMutation.mutate({ id: deleteId })}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90 rounded-xl"
              disabled={deleteMutation.isPending}
              style={ku}
            >
              {deleteMutation.isPending ? "چاوەڕێ بکە..." : "سڕینەوە"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
