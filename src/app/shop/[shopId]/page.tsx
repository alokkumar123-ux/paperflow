"use client";

export const dynamic = "force-dynamic";

import { useState, useEffect, use, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { browserUuid } from "@/lib/browser-uuid";
import { auth, storage } from "@/lib/firebase";
import { signInAnonymously } from "firebase/auth";
import { ref, uploadBytesResumable } from "firebase/storage";
import { authFetch, authPost } from "@/lib/auth-fetch";
import { maxFiles, maxFileBytes, uploadRoot } from "@/lib/collections";
import {
  Upload,
  FileText,
  Image as ImageIcon,
  CheckCircle,
  AlertCircle,
  ArrowLeft,
  Receipt,
  Loader2,
  Trash2,
  Plus,
  Files,
  FileCode,
  ChevronRight,
  Eye,
  Lock,
} from "lucide-react";
import PdfPageSelectorModal from "@/components/PdfPageSelectorModal";
import PrintLayoutDialog from "@/components/PrintLayoutDialog";
import type { PrintLayout } from "@/lib/print-layout";
import { calculatePrice, formatFileSize, getSelectedPageNumbers, parsePageRange } from "@/lib/utils";

interface ShopData {
  id: string;
  name: string;
  rateBw: number;
  rateColor: number;
  duplexDiscount: number;
  isOpen: boolean;
  isBlocked?: boolean;
  officeConversion?: boolean;
  onlineCheckout?: boolean;
}

interface UploadedFileItem {
  id: string;
  file: File;
  name: string;
  size: number;
  totalPages: number; // actual pages detected in file
  pageCount: number;  // effective pages to print (from range)
  pageRange: string;  // e.g. "1-24" or "4-7"
  type: string;
}

export default function ShopCustomerPage({
  params,
}: {
  params: Promise<{ shopId: string }>;
}) {
  const resolvedParams = use(params);
  const shopId = resolvedParams.shopId;
  const router = useRouter();

  const [shop, setShop] = useState<ShopData | null>(null);
  const [loadingShop, setLoadingShop] = useState(true);
  const [fileError, setFileError] = useState("");

  // Multi-file state
  const [fileList, setFileList] = useState<UploadedFileItem[]>([]);
  const [activePdfModalItem, setActivePdfModalItem] = useState<UploadedFileItem | null>(null);
  const [isDetectingFiles, setIsDetectingFiles] = useState(false);
  const [editingLayout, setEditingLayout] = useState(false);
  const [printLayout, setPrintLayout] = useState<PrintLayout>();

  // Print Specifications
  const [colorMode, setColorMode] = useState<"bw" | "color">("bw");
  const [sides, setSides] = useState<"single" | "duplex">("single");
  const [copies, setCopies] = useState<number>(1);
  const [notes, setNotes] = useState("");

  // Upload & submission progress
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef(false);
  const pendingUpload = useRef<{ key: string; id: string; files: { name: string; path: string; pageRange: string }[] } | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadedBytes, setUploadedBytes] = useState(0);
  const [uploadStatus, setUploadStatus] = useState<string>("");

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/shops/${encodeURIComponent(shopId)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => setShop(response.ok ? await response.json() : null))
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) setLoadingShop(false); });
    return () => controller.abort();
  }, [shopId]);

  async function customer() {
    await auth.authStateReady();
    return auth.currentUser || (await signInAnonymously(auth)).user;
  }

  async function prepareFile(file: File) {
    if (/\.(docx?|xlsx?|pptx?)$/i.test(file.name)) {
      if (!shop?.officeConversion) throw new Error("Export Office documents to PDF before uploading.");
      if (file.size > 4_000_000) throw new Error("Export Office documents over 4 MB to PDF before uploading.");
      await customer();
      const form = new FormData();
      form.append("file", file);
      const response = await authFetch("/api/orders/convert", { method: "POST", body: form });
      file = new File([await response.blob()], file.name.replace(/\.[^.]+$/, ".pdf"), { type: "application/pdf" });
    }
    const type = /\.pdf$/i.test(file.name) ? "application/pdf" : /\.png$/i.test(file.name)
      ? "image/png" : /\.jpe?g$/i.test(file.name) ? "image/jpeg" : "";
    if (!type || !file.size || file.size > maxFileBytes) throw new Error("Choose a PDF, PNG, or JPEG up to 20 MB.");
    file = new File([file], file.name, { type });
    if (type !== "application/pdf") return { file, pages: 1 };
    const { PDFDocument } = await import("pdf-lib");
    const pages = (await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })).getPageCount();
    if (pages < 1 || pages > 1000) throw new Error("Use an unencrypted PDF with 1–1,000 pages.");
    return { file, pages };
  }

  // Handle adding one or multiple files
  const handleFilesAdded = async (filesToAdd: FileList | null) => {
    if (!filesToAdd || filesToAdd.length === 0) return;
    setIsDetectingFiles(true);
    try {
      setFileError("");
      if (fileList.length + filesToAdd.length > maxFiles) throw new Error("Choose at most 10 files per order.");
      const newItems: UploadedFileItem[] = [];
      for (const source of Array.from(filesToAdd)) {
        const { file, pages } = await prepareFile(source);
        newItems.push({
          id: browserUuid(), file, name: file.name, size: file.size,
          totalPages: pages, pageCount: pages, pageRange: pages > 1 ? `1-${pages}` : "1", type: file.type,
        });
      }
      setFileList((prev) => [...prev, ...newItems]);
      setPrintLayout(undefined);
    } catch (error) {
      setFileError(error instanceof Error ? error.message : "Could not read this document.");
    } finally {
      setIsDetectingFiles(false);
    }
  };

  const removeFile = (id: string) => {
    setPrintLayout(undefined);
    setFileList((prev) => prev.filter((item) => item.id !== id));
  };

  const updateFilePageRange = (id: string, rangeStr: string) => {
    setPrintLayout(undefined);
    setFileList((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const parsed = parsePageRange(rangeStr, item.totalPages);
        return { ...item, pageRange: rangeStr, pageCount: parsed.count };
      })
    );
  };

  // Aggregate totals
  const totalPages = fileList.reduce((total, item, index) => {
    if (!printLayout?.edits?.[index]) return total + item.pageCount;
    return total + getSelectedPageNumbers(item.pageRange, item.totalPages)
      .filter((page) => !printLayout.edits?.[index]?.[page]?.removed).length;
  }, 0);
  const totalBytes = fileList.reduce((acc, item) => acc + item.size, 0);

  const currentRateBw = shop?.rateBw ?? 2.0;
  const currentRateColor = shop?.rateColor ?? 10.0;
  const currentDiscount = shop?.duplexDiscount ?? 0.15;

  const priceDetails = calculatePrice(
    currentRateBw,
    currentRateColor,
    currentDiscount,
    colorMode,
    sides,
    fileList.length > 0 ? totalPages : 0,
    copies
  );

  const submitOrder = async (layout: PrintLayout, color: "bw" | "color") => {
    if (!shop || submitting.current || isDetectingFiles) return;
    if (shop.isBlocked) {
      alert("This print shop is currently suspended by the administrator.");
      return;
    }
    if (fileList.length === 0) {
      alert("Please upload at least one document or image to proceed.");
      return;
    }

    submitting.current = true;
    setIsSubmitting(true);
    setUploadStatus(`Preparing to upload ${fileList.length} files (${formatFileSize(totalBytes)})...`);
    setUploadProgress(5);
    setUploadedBytes(0);

    try {
      if (totalBytes > 50 * 1024 * 1024) throw new Error("Keep each order under 50 MB.");
      const user = await customer();
      const key = JSON.stringify([shop.id, user.uid, color, sides, copies, notes, layout,
        fileList.map(({ id, pageRange }) => [id, pageRange])]);
      if (pendingUpload.current?.key !== key) {
        pendingUpload.current = { key, id: browserUuid(), files: [] };
      }
      const { id: submissionId, files: uploadedResults } = pendingUpload.current;
      let completedBytes = fileList.slice(0, uploadedResults.length).reduce((sum, item) => sum + item.size, 0);

      for (let index = uploadedResults.length; index < fileList.length; index++) {
        const item = fileList[index];
        const name = item.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120);
        const path = `${uploadRoot}/${shop.id}/${user.uid}/${submissionId}/${index}_${browserUuid()}_${name}`;
        setUploadStatus(`Uploading ${index + 1} of ${fileList.length} · ${item.name}`);
        const task = uploadBytesResumable(ref(storage, path), item.file);
        await new Promise<void>((resolve, reject) => {
          task.on("state_changed", (snapshot) => {
            const uploaded = completedBytes + snapshot.bytesTransferred;
            setUploadedBytes(uploaded);
            setUploadProgress(Math.min(90, Math.max(5, Math.round(uploaded / totalBytes * 90))));
          }, reject, resolve);
        });
        completedBytes += item.size;
        uploadedResults.push({ name: item.name, path, pageRange: item.pageRange });
      }

      setUploadStatus("Preparing your print layout…");
      const response = await authPost("/api/orders/create", {
        shopId: shop.id, submissionId, files: uploadedResults, color, sides, copies, notes,
        layout, online: shop.onlineCheckout,
      });
      const { orderId: finalOrderId, pendingPayment } = await response.json();
      setUploadProgress(100);
      setUploadStatus(pendingPayment ? "Opening payment…" : "Opening your print ticket…");
      router.push(`/${pendingPayment ? "checkout" : "ticket"}/${finalOrderId}`);
    } catch (err: any) {
      console.error("Order submission error:", err);
      alert(err.message || "Failed to submit print job. Please try again.");
      submitting.current = false;
      setIsSubmitting(false);
    }
  };

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (isSubmitting || isDetectingFiles || totalPages === 0) return;
    if (printLayout) void submitOrder(printLayout, colorMode);
    else setEditingLayout(true);
  }

  if (loadingShop) {
    return (
      <div className="min-h-screen paper-grid bg-[var(--background)] flex items-center justify-center p-4 font-sans">
        <div className="bg-white border-3 border-[#191919] rounded-2xl p-6 sm:p-8 shadow-[6px_6px_0px_#191919] flex flex-col items-center gap-3 text-center max-w-sm w-full animate-in fade-in">
          <div className="w-12 h-12 rounded-xl bg-orange-50 border-2 border-[#e75325] flex items-center justify-center shadow-[2px_2px_0px_#191919]">
            <Loader2 className="w-6 h-6 text-[#e75325] animate-spin" />
          </div>
          <div>
            <h2 className="font-black text-sm text-[#191919]">Connecting to Print Counter...</h2>
            <p className="text-xs text-neutral-500 font-mono mt-0.5">Fetching rates &amp; print specs</p>
          </div>
        </div>
      </div>
    );
  }

  if (!shop) return <main className="p-10 text-center"><h1 className="text-xl font-black">Print shop unavailable</h1><p>Check the shop’s QR code and try again.</p></main>;

  return (
    <div className="min-h-screen paper-grid bg-[var(--background)] text-[#191919] flex flex-col font-sans">
      {/* Mobile-Friendly Sleek Top Header */}
      <header className="border-b-2 border-[#191919] bg-[var(--background)] sticky top-0 z-30 shadow-xs">
        <div className="max-w-4xl mx-auto px-4 h-14 flex items-center justify-between gap-2">
          {/* Left: Back Arrow + Shop Name */}
          <div className="flex items-center gap-2.5 min-w-0">
            <Link
              href="/"
              className="p-1.5 rounded-lg border border-[#191919] bg-white text-[#191919] hover:bg-neutral-100 transition shadow-[1px_1px_0px_#191919] shrink-0"
              title="Home"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-md bg-[#e75325] text-white flex items-center justify-center font-bold text-sm shadow-xs shrink-0">
                P
              </div>
              <h1 className="text-sm font-black text-[#191919] truncate leading-tight">
                {shop?.name || "Campus Print Hub"}
              </h1>
            </div>
          </div>

          {/* Right: Shop Open/Closed Status Badge */}
          <div className="shrink-0">
            {shop?.isBlocked ? (
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-full border bg-rose-600 text-white border-rose-700 shadow-[1px_1px_0px_#191919] flex items-center gap-1">
                <Lock className="w-3 h-3" /> Suspended
              </span>
            ) : (
              <span
                className={`text-[11px] font-bold px-2.5 py-1 rounded-full border ${shop?.isOpen
                  ? "bg-emerald-50 text-emerald-800 border-emerald-500 shadow-[1px_1px_0px_#191919]"
                  : "bg-rose-50 text-rose-800 border-rose-500 shadow-[1px_1px_0px_#191919]"
                  }`}
              >
                {shop?.isOpen ? "● Open" : "○ Closed"}
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Main Content: Single clean mobile column (grid on desktop) */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 py-5 space-y-5">
        {shop?.isBlocked ? (
          <div className="bg-white rounded-3xl border-3 border-[#191919] p-8 sm:p-12 text-center space-y-5 shadow-[8px_8px_0px_#191919] animate-in fade-in">
            <div className="w-20 h-20 rounded-2xl bg-rose-100 border-2 border-rose-500 flex items-center justify-center mx-auto text-rose-600 shadow-[4px_4px_0px_#e11d48]">
              <Lock className="w-10 h-10 animate-pulse" />
            </div>
            <div className="space-y-2">
              <span className="font-mono text-xs font-black uppercase tracking-wider px-3 py-1 bg-rose-600 text-white rounded-full">
                Counter Inactive
              </span>
              <h2 className="text-2xl font-black text-[#191919]">Print Counter Suspended</h2>
              <p className="text-xs sm:text-sm text-neutral-600 max-w-md mx-auto leading-relaxed">
                This print shop has been temporarily suspended by the campus administrator. Document uploads and new print tickets cannot be submitted at this time.
              </p>
            </div>
            <div className="pt-2">
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-neutral-100 hover:bg-neutral-200 border-2 border-[#191919] text-xs font-bold shadow-[2px_2px_0px_#191919] transition"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Return to Homepage
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
          {/* STEP 1: Upload Documents (Multi-file Support) */}
          <section className="bg-white rounded-2xl border-2 border-[#191919] p-4 sm:p-5 shadow-[4px_4px_0px_#191919] space-y-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-full bg-blue-600 text-white font-bold text-xs flex items-center justify-center font-mono">
                  1
                </span>
                <h2 className="font-black text-sm sm:text-base text-[#191919]">
                  Upload Documents & Images
                </h2>
              </div>
              <span className="text-[10px] font-mono font-bold bg-neutral-100 text-neutral-600 px-2 py-0.5 rounded border border-neutral-300">
                PDF / IMAGES
              </span>
            </div>

            {/* Dropzone */}
            <label className={`border-2 border-dashed border-neutral-300 hover:border-[#e75325] rounded-xl p-5 sm:p-6 flex flex-col items-center justify-center gap-2.5 cursor-pointer bg-neutral-50/60 hover:bg-neutral-50 transition-all text-center ${isDetectingFiles ? "opacity-75 pointer-events-none" : ""}`}>
              {isDetectingFiles ? (
                <div className="flex flex-col items-center gap-2 py-2">
                  <div className="w-11 h-11 rounded-full bg-orange-50 border border-orange-200 flex items-center justify-center shadow-xs">
                    <Loader2 className="w-5 h-5 text-[#e75325] animate-spin" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-[#e75325] block">
                      Analyzing files &amp; detecting page counts...
                    </span>
                    <span className="text-[11px] text-neutral-400 font-mono">
                      Please wait a moment
                    </span>
                  </div>
                </div>
              ) : (
                <>
                  <div className="w-11 h-11 rounded-full bg-white border border-neutral-200 flex items-center justify-center text-blue-600 shadow-xs">
                    <Upload className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-[#191919] block">
                      Tap to upload files (multiple allowed)
                    </span>
                    <span className="text-[11px] text-neutral-400 font-mono">
                      {shop?.officeConversion ? "Select PDFs, JPGs, PNGs, or Office documents" : "Select PDFs, JPGs, or PNGs"}
                    </span>
                  </div>
                </>
              )}
              <input
                type="file"
                multiple
                accept={shop?.officeConversion ? ".pdf,.png,.jpg,.jpeg,.doc,.docx,.xls,.xlsx,.ppt,.pptx" : ".pdf,.png,.jpg,.jpeg"}
                className="hidden"
                disabled={isDetectingFiles || isSubmitting}
                onChange={(e) => handleFilesAdded(e.target.files)}
              />
            </label>

            {fileError && <p role="alert" className="text-sm text-rose-700">{fileError}</p>}
          {/* Uploaded Files List */}
            {fileList.length > 0 && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between text-xs font-mono font-bold text-neutral-600 px-1">
                  <span>FILES READY ({fileList.length})</span>
                  <span>
                    TOTAL {totalPages} PAGES • <span className="text-[#e75325]">{formatFileSize(totalBytes)}</span>
                  </span>
                </div>

                <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                  {fileList.map((item, idx) => {
                    const isImg = item.type.startsWith("image/") || /\.(jpg|jpeg|png|webp)$/i.test(item.name);
                    return (
                      <div
                        key={item.id}
                        className="p-3 bg-neutral-50 border-2 border-[#191919] rounded-xl space-y-2.5 shadow-[2px_2px_0px_#191919]"
                      >
                        {/* Top: Icon + Name + Size + Delete */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-8 h-8 rounded-lg bg-white border border-neutral-300 flex items-center justify-center shrink-0">
                              {isImg ? (
                                <ImageIcon className="w-4 h-4 text-purple-600" />
                              ) : (
                                <FileText className="w-4 h-4 text-blue-600" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-[#191919] truncate">
                                {item.name}
                              </p>
                              <p className="text-[10px] text-neutral-500 font-mono">
                                {formatFileSize(item.size)}
                                {item.totalPages > 1 ? ` • ${item.totalPages} pages total` : ""}
                              </p>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => removeFile(item.id)}
                            className="p-1.5 text-neutral-400 hover:text-rose-600 transition shrink-0"
                            title="Remove file"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                        {/* Bottom: Visual Page Selection Bar */}
                        {item.totalPages > 1 && (
                          <div className="bg-white border border-neutral-300 rounded-lg p-2.5 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 font-mono text-xs">
                                <span className="text-neutral-500 font-bold">Selected:</span>
                                <span className="text-[#e75325] bg-orange-50 border border-orange-200 px-2 py-0.5 rounded font-black text-xs">
                                  pp. {item.pageRange} ({item.pageCount} {item.pageCount === 1 ? "page" : "pages"})
                                </span>
                              </div>

                              <button
                                type="button"
                                onClick={() => setActivePdfModalItem(item)}
                                className="px-3 py-1.5 bg-[#191919] hover:bg-neutral-800 text-white rounded-lg text-xs font-bold font-mono flex items-center gap-1.5 shadow-[2px_2px_0px_#e75325] transition hover:translate-x-0.5 hover:translate-y-0.5 active:translate-x-1 active:translate-y-1 active:shadow-none shrink-0"
                              >
                                <Eye className="w-3.5 h-3.5 text-[#e75325]" />
                                View & Select Pages
                              </button>
                            </div>

                            {/* Secondary fast-typing input with All button */}
                            <div className="flex items-center justify-between text-[11px] pt-1.5 border-t border-neutral-100 font-mono">
                              <div className="flex items-center gap-1.5 text-neutral-500">
                                <span>Or type range:</span>
                                <input
                                  type="text"
                                  value={item.pageRange}
                                  onChange={(e) => updateFilePageRange(item.id, e.target.value)}
                                  placeholder={`1-${item.totalPages}`}
                                  className="w-24 text-center font-bold border border-neutral-300 rounded px-1.5 py-0.5 bg-neutral-50 focus:bg-white focus:outline-none focus:border-[#191919]"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => updateFilePageRange(item.id, `1-${item.totalPages}`)}
                                className="text-[10px] text-neutral-500 hover:text-black font-bold underline"
                              >
                                Select All ({item.totalPages})
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Add More Files Button */}
                <label className={`w-full py-2 bg-white hover:bg-neutral-50 border-2 border-dashed border-[#191919] rounded-xl flex items-center justify-center gap-1.5 text-xs font-bold text-[#191919] cursor-pointer transition shadow-xs ${isDetectingFiles ? "opacity-60 pointer-events-none" : ""}`}>
                  {isDetectingFiles ? (
                    <>
                      <Loader2 className="w-4 h-4 text-[#e75325] animate-spin" />
                      <span>Reading files...</span>
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4 text-[#e75325]" />
                      <span>Add More Files</span>
                    </>
                  )}
                  <input
                    type="file"
                    multiple
                    accept={shop?.officeConversion ? ".pdf,.png,.jpg,.jpeg,.doc,.docx,.xls,.xlsx,.ppt,.pptx" : ".pdf,.png,.jpg,.jpeg"}
                    className="hidden"
                    disabled={isDetectingFiles || isSubmitting}
                    onChange={(e) => handleFilesAdded(e.target.files)}
                  />
                </label>
              </div>
            )}

            {/* WhatsApp-Style Live Cloud Upload Progress Card */}
            {isSubmitting && (
              <div className="p-3.5 bg-neutral-900 text-white rounded-xl border-2 border-[#191919] shadow-[3px_3px_0px_#e75325] space-y-2.5 animate-in fade-in">
                <div className="flex items-center justify-between text-xs font-mono">
                  <div className="flex items-center gap-2 truncate pr-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                    <span className="font-bold truncate text-white">{uploadStatus}</span>
                  </div>
                  <span className="font-bold text-emerald-400 font-mono shrink-0">
                    {uploadProgress}%
                  </span>
                </div>

                {/* Progress bar track */}
                <div className="w-full bg-neutral-800 rounded-full h-3 overflow-hidden border border-neutral-700 p-0.5">
                  <div
                    className="bg-gradient-to-r from-[#e75325] to-emerald-500 h-full rounded-full transition-all duration-200"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>

                {/* WhatsApp-style live byte counter */}
                <div className="flex items-center justify-between text-[11px] font-mono text-neutral-400 pt-0.5">
                  <span className="flex items-center gap-1 text-emerald-400">
                    <span>☁️ Saving to cloud...</span>
                  </span>
                  <span className="font-bold text-white bg-white/10 px-2.5 py-0.5 rounded border border-white/20">
                    {formatFileSize(uploadedBytes)} / {formatFileSize(totalBytes)}
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* STEP 2: Mobile-Friendly Print Specifications */}
          <section className="bg-white rounded-2xl border-2 border-[#191919] p-4 sm:p-5 shadow-[4px_4px_0px_#191919] space-y-4">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-full bg-blue-600 text-white font-bold text-xs flex items-center justify-center font-mono">
                2
              </span>
              <h2 className="font-black text-sm sm:text-base text-[#191919]">Print Specifications</h2>
            </div>

            {/* Color Mode: Clean Full-width Cards */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-mono font-bold uppercase tracking-wider text-neutral-500 block">
                COLOR MODE
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setColorMode("bw")}
                  className={`p-3 rounded-xl border-2 text-left transition flex flex-col justify-between cursor-pointer ${colorMode === "bw"
                    ? "border-[#191919] bg-neutral-100 shadow-[3px_3px_0px_#191919]"
                    : "border-neutral-200 bg-white hover:border-neutral-400"
                    }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="font-bold text-xs text-[#191919]">Black & White</span>
                    <span
                      className={`w-3.5 h-3.5 rounded-full border-2 ${colorMode === "bw"
                        ? "border-[#e75325] bg-[#e75325]"
                        : "border-neutral-300 bg-white"
                        }`}
                    />
                  </div>
                  <div className="mt-2 font-mono text-xs font-bold text-neutral-700">
                    ₹{currentRateBw.toFixed(2)}<span className="text-[10px] text-neutral-500 font-normal">/pg</span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setColorMode("color")}
                  className={`p-3 rounded-xl border-2 text-left transition flex flex-col justify-between cursor-pointer ${colorMode === "color"
                    ? "border-[#191919] bg-purple-50 shadow-[3px_3px_0px_#191919]"
                    : "border-neutral-200 bg-white hover:border-neutral-400"
                    }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="font-bold text-xs text-[#191919]">Full Color</span>
                    <span
                      className={`w-3.5 h-3.5 rounded-full border-2 ${colorMode === "color"
                        ? "border-[#e75325] bg-[#e75325]"
                        : "border-neutral-300 bg-white"
                        }`}
                    />
                  </div>
                  <div className="mt-2 font-mono text-xs font-bold text-purple-700">
                    ₹{currentRateColor.toFixed(2)}<span className="text-[10px] text-neutral-500 font-normal">/pg</span>
                  </div>
                </button>
              </div>
            </div>

            {/* Printing Sides: Clean Full-width Cards */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-mono font-bold uppercase tracking-wider text-neutral-500 block">
                PRINTING SIDES
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setSides("single")}
                  className={`p-3 rounded-xl border-2 text-left transition flex flex-col justify-between cursor-pointer ${sides === "single"
                    ? "border-[#191919] bg-neutral-100 shadow-[3px_3px_0px_#191919]"
                    : "border-neutral-200 bg-white hover:border-neutral-400"
                    }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="font-bold text-xs text-[#191919]">Single Sided</span>
                    <span
                      className={`w-3.5 h-3.5 rounded-full border-2 ${sides === "single"
                        ? "border-[#e75325] bg-[#e75325]"
                        : "border-neutral-300 bg-white"
                        }`}
                    />
                  </div>
                  <span className="text-[10px] text-neutral-500 mt-2">1 page per sheet</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSides("duplex")}
                  className={`p-3 rounded-xl border-2 text-left transition flex flex-col justify-between cursor-pointer ${sides === "duplex"
                    ? "border-[#191919] bg-neutral-100 shadow-[3px_3px_0px_#191919]"
                    : "border-neutral-200 bg-white hover:border-neutral-400"
                    }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="font-bold text-xs text-[#191919]">Double Sided</span>
                    <span
                      className={`w-3.5 h-3.5 rounded-full border-2 ${sides === "duplex"
                        ? "border-[#e75325] bg-[#e75325]"
                        : "border-neutral-300 bg-white"
                        }`}
                    />
                  </div>
                  <span className="text-[10px] text-neutral-500 mt-2">Front &amp; back (2 pages/sheet)</span>
                </button>
              </div>
            </div>

            {/* Copies Stepper */}
            <div className="space-y-1.5 pt-1">
              <label className="text-[11px] font-mono font-bold uppercase tracking-wider text-neutral-500 block">
                NUMBER OF COPIES
              </label>
              <div className="flex items-center border-2 border-[#191919] rounded-xl overflow-hidden bg-white max-w-[200px] shadow-[2px_2px_0px_#191919]">
                <button
                  type="button"
                  onClick={() => setCopies(Math.max(1, copies - 1))}
                  className="w-12 h-11 flex items-center justify-center font-bold text-lg hover:bg-neutral-100 transition text-[#191919] cursor-pointer"
                >
                  -
                </button>
                <span className="flex-1 text-center font-mono font-black text-base text-[#191919]">
                  {copies}
                </span>
                <button
                  type="button"
                  onClick={() => setCopies(copies + 1)}
                  className="w-12 h-11 flex items-center justify-center font-bold text-lg hover:bg-neutral-100 transition text-[#191919] cursor-pointer"
                >
                  +
                </button>
              </div>
            </div>

            {/* Special Instructions (Optional notes - NO customer name/phone) */}
            <div className="space-y-1.5 pt-1">
              <label className="text-[11px] font-mono font-bold uppercase tracking-wider text-neutral-500 block">
                OPERATOR INSTRUCTIONS (OPTIONAL)
              </label>
              <input
                type="text"
                placeholder="e.g. Staple corner, page 2 to 5 only..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full bg-[var(--background)] border-2 border-[#191919] rounded-xl px-3 py-2.5 text-xs text-neutral-900 focus:outline-none"
              />
            </div>
          </section>

          {/* STEP 3: Order Summary & Instant Ticket Generation */}
          <section className="bg-white rounded-2xl border-2 border-[#191919] shadow-[5px_5px_0px_#191919] overflow-hidden">
            <div className="bg-[#e75325] text-white p-3.5 border-b-2 border-[#191919] flex items-center justify-between">
              <div className="flex items-center gap-2 font-black text-xs uppercase tracking-wider font-mono">
                <Receipt className="w-4 h-4" />
                Price Breakdown
              </div>
              <span className="font-mono text-[10px] bg-white/20 px-2 py-0.5 rounded border border-white/30 font-bold">
                {shop.onlineCheckout ? "PAY ONLINE" : "PAY AT COUNTER"}
              </span>
            </div>

            <div className="p-4 sm:p-5 space-y-3 text-xs font-sans">
              <div className="flex justify-between py-1 border-b border-neutral-100">
                <span className="text-neutral-500 font-mono">Total Files:</span>
                <span className="font-bold text-[#191919]">
                  {fileList.length > 0 ? `${fileList.length} files` : "None selected"}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-neutral-100">
                <span className="text-neutral-500 font-mono">Total Upload Size:</span>
                <span className="font-mono font-bold text-[#191919]">
                  {fileList.length > 0 ? formatFileSize(totalBytes) : "0 B"}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-neutral-100">
                <span className="text-neutral-500 font-mono">Total Pages:</span>
                <span className="font-mono font-bold text-[#191919]">
                  {fileList.length > 0 ? `${totalPages} pages` : "0 pages"}
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-neutral-100">
                <span className="text-neutral-500 font-mono">Print Specs:</span>
                <span className="font-bold text-[#191919]">
                  {colorMode === "color" ? "Color" : "B&W"} • {sides === "duplex" ? "Duplex" : "Single"} • {copies}x
                </span>
              </div>

              {/* Total Row */}
              <div className="pt-3 border-t-2 border-dashed border-[#191919] flex justify-between items-baseline">
                <div>
                  <div className="text-[11px] font-mono font-bold text-neutral-500 uppercase">
                    Total Due
                  </div>
                  <div className="text-[10px] text-neutral-500">{shop.onlineCheckout ? "Final price shown before payment" : "Cash upon collection"}</div>
                </div>
                <div className="text-3xl font-black text-[#e75325] font-mono tracking-tight">
                  ₹{priceDetails.total.toFixed(2)}
                </div>
              </div>

              {/* Submit Button */}
              <div className="space-y-2 pt-3">
                {printLayout && <button type="button" disabled={isSubmitting || isDetectingFiles}
                  onClick={() => setEditingLayout(true)}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-neutral-800 bg-white px-4 py-2.5 text-sm font-bold hover:bg-neutral-50 disabled:opacity-50">
                  <Eye size={16} /> Review layouts again
                </button>}
                <button
                  type="submit"
                  disabled={isSubmitting || isDetectingFiles || totalPages === 0}
                  className={`w-full py-3.5 px-4 rounded-xl font-black text-sm text-white border-2 border-[#191919] transition-all flex items-center justify-center gap-2 cursor-pointer ${fileList.length === 0
                    ? "bg-neutral-300 text-neutral-500 border-neutral-400 cursor-not-allowed shadow-none"
                    : isSubmitting
                      ? "bg-[#e75325]/70 cursor-wait shadow-none"
                      : "bg-[#e75325] hover:bg-[#d9481c] shadow-[4px_4px_0px_#191919] hover:translate-x-0.5 hover:translate-y-0.5 active:translate-x-1 active:translate-y-1 active:shadow-none"
                    }`}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-white" />
                      <span className="font-mono text-xs">
                        Saving {formatFileSize(uploadedBytes)} / {formatFileSize(totalBytes)} ({uploadProgress}%)
                      </span>
                    </>
                  ) : (
                    <>
                      {printLayout ? <CheckCircle size={16} /> : <ChevronRight size={16} />}
                      {printLayout ? shop.onlineCheckout ? "Continue to payment" : "Place cash order" : "Next"}
                    </>
                  )}
                </button>
              </div>

              <p className="text-[11px] text-neutral-400 text-center font-mono pt-1">
                Zero personal data required • Identified by Ticket Number
              </p>
            </div>
          </section>
        </form>
        )}
      </main>

      {editingLayout && fileList.length > 0 && (
        <PrintLayoutDialog ticketNumber={shop.name} files={fileList.map((item) => item.name)}
          localFiles={fileList} savedLayout={printLayout} initialIndex={0} reviewFiles checkoutAfterReview={shop.onlineCheckout}
          jobSummary={`${copies} ${copies === 1 ? "copy" : "copies"} · ${sides === "duplex" ? "Double-sided" : "Single-sided"}`}
          orderColor={colorMode === "color" ? "color" : "grayscale"}
          onClose={() => setEditingLayout(false)}
          onPrint={(layout, color) => {
            if (!layout) return;
            const selectedColor = color === "color" ? "color" : "bw";
            setPrintLayout(layout);
            setColorMode(selectedColor);
            setEditingLayout(false);
            if (shop.onlineCheckout) void submitOrder(layout, selectedColor);
          }} />
      )}

      {/* Visual PDF Page Selector Modal */}
      {activePdfModalItem && (
        <PdfPageSelectorModal
          isOpen={!!activePdfModalItem}
          file={activePdfModalItem.file}
          fileName={activePdfModalItem.name}
          totalPages={activePdfModalItem.totalPages}
          currentRange={activePdfModalItem.pageRange}
          ratePerPage={colorMode === "color" ? currentRateColor : currentRateBw}
          onClose={() => setActivePdfModalItem(null)}
          onApply={(pages, formattedRange) => {
            updateFilePageRange(activePdfModalItem.id, formattedRange);
            setActivePdfModalItem(null);
          }}
        />
      )}
    </div>
  );
}
