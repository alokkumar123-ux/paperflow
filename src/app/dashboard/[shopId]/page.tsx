"use client";

export const dynamic = "force-dynamic";

import { useState, useEffect, useEffectEvent, use, useRef } from "react";
import Link from "next/link";
import { auth, db } from "@/lib/firebase";
import { onAuthStateChanged, signOut, type User as FirebaseUser } from "firebase/auth";
import { collections } from "@/lib/collections";
import { authFetch, authPost } from "@/lib/auth-fetch";
import PrintLayoutDialog from "@/components/PrintLayoutDialog";
import ShopPayments from "@/components/ShopPayments";
import { whatsappEnabled } from "@/lib/whatsapp-feature";
import WhatsAppInbox, { useWhatsAppInbox } from "@/components/WhatsAppInbox";
import type { PrintLayout } from "@/lib/print-layout";
import type { PrintOptions } from "@/lib/print-options";
import { connectPrinter, inspectPrinter, sendPrintDocuments, sendTestPage } from "@/lib/qz-client";
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  updateDoc,
} from "firebase/firestore";
import {
  Store,
  Printer,
  Clock,
  CheckCircle2,
  FileText,
  User,
  ArrowLeft,
  Sliders,
  ExternalLink,
  Save,
  Download,
  Banknote,
  Sparkles,
  Loader2,
  MessageCircle,
  Wallet,
  Lock,
  AlertTriangle,
  X,
} from "lucide-react";

interface UploadedFileRef {
  name: string;
  url?: string;
  path?: string;
  size?: number;
  pageCount?: number;
  pageRange?: string;
  totalPages?: number;
}

interface Order {
  id: string;
  ticketNumber: string;
  shopId: string;
  fileName: string;
  files?: UploadedFileRef[];
  filePath?: string | null;
  fileDownloadUrl?: string | null;
  fileSize?: number;
  pageCount: number;
  color: "bw" | "color";
  sides: "single" | "duplex";
  copies: number;
  amount: number;
  notes?: string;
  source?: "whatsapp";
  paymentStatus: "unpaid" | "paid_offline" | "paid_online";
  paymentMode?: "online";
  status: "queued" | "printing" | "ready" | "completed";
  createdAt?: any;
  printAttempt?: { id: string; state: string; expiresAt: number };
  remotePrint?: { id: string; requestedAt: number; confirmRetry: boolean; layout?: PrintLayout };
}

interface Shop {
  id: string;
  name: string;
  isOpen: boolean;
  isBlocked?: boolean;
  remoteAutoPrint?: boolean;
  rateBw: number;
  rateColor: number;
  duplexDiscount: number;
}

export default function DashboardShopPage({
  params,
}: {
  params: Promise<{ shopId: string }>;
}) {
  const resolvedParams = use(params);
  const shopId = resolvedParams.shopId;

  const [currentShop, setCurrentShop] = useState<Shop | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [onlineCheckout, setOnlineCheckout] = useState<boolean | "error" | null>(null);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [ordersLoadError, setOrdersLoadError] = useState(false);
  const [dashboardView, setDashboardView] = useState<"orders" | "payments" | "whatsapp">("orders");
  const [whatsappView, setWhatsAppView] = useState<"chats" | "orders">("chats");
  const [orderFilters, setOrderFilters] = useState({ orders: "all", whatsapp: "all" });
  const [isEditingRates, setIsEditingRates] = useState(false);
  const [loadingShop, setLoadingShop] = useState(true);
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);
  const [isSavingRates, setIsSavingRates] = useState(false);
  const [isTogglingOpen, setIsTogglingOpen] = useState(false);

  const [user, setUser] = useState<FirebaseUser | null>(null);
  const whatsappInbox = useWhatsAppInbox(whatsappEnabled && user && currentShop?.id === shopId ? shopId : undefined);
  const [accessError, setAccessError] = useState("");
  const [notice, setNotice] = useState("");
  const [showPrinterModal, setShowPrinterModal] = useState(false);
  const [printPreview, setPrintPreview] = useState<{ orderId: string; index: number } | null>(null);
  const [selectedPrinterInput, setSelectedPrinterInput] = useState("");
  const [activePrinter, setActivePrinter] = useState("");
  const [autoPrint, setAutoPrint] = useState(false);
  const [printers, setPrinters] = useState<string[]>([]);
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupMessage, setSetupMessage] = useState("");
  const printBusy = useRef(false);

  useEffect(() => onAuthStateChanged(auth, (account) => {
    setUser(account);
    if (!account) {
      setAccessError("Sign in to open the shop dashboard.");
      setLoadingShop(false);
    }
  }), []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(`paperflow-printer:${shopId}`) || "";
      setActivePrinter(saved);
      setSelectedPrinterInput(saved);
      setAutoPrint(localStorage.getItem(`paperflow-auto-print:${shopId}`) === "on");
    } catch {}
  }, [shopId]);

  async function loadPrinters() {
    setSetupBusy(true);
    setSetupMessage("");
    try {
      const qz = await connectPrinter(shopId);
      const installed = await qz.printers.find();
      setPrinters(installed);
      if (!installed.includes(selectedPrinterInput)) setSelectedPrinterInput(installed[0] || "");
      if (!installed.length) setSetupMessage("No installed printers were found.");
    } catch (error) {
      setSetupMessage(error instanceof Error ? error.message : "Could not find printers.");
    } finally { setSetupBusy(false); }
  }

  async function testPrinter() {
    setSetupBusy(true);
    setSetupMessage("");
    try {
      const qz = await connectPrinter(shopId);
      await inspectPrinter(qz, selectedPrinterInput);
      await sendTestPage(qz, selectedPrinterInput);
      setSetupMessage("Test page sent. Check the printer output, then save this printer.");
    } catch (error) {
      setSetupMessage(error instanceof Error ? error.message : "Test print failed.");
    } finally { setSetupBusy(false); }
  }

  function savePrinter() {
    if (!printers.includes(selectedPrinterInput)) return;
    try {
      localStorage.setItem(`paperflow-printer:${shopId}`, selectedPrinterInput);
      setActivePrinter(selectedPrinterInput);
      setShowPrinterModal(false);
    } catch {
      setSetupMessage("This browser blocked saving. Allow site storage and try again.");
    }
  }

  // Rate editor state
  const [rateBw, setRateBw] = useState(2.0);
  const [rateColor, setRateColor] = useState(10.0);
  const [duplexDiscount, setDuplexDiscount] = useState(0.15);

  // Printer action state
  const [checkingPrinterForOrderId, setCheckingPrinterForOrderId] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setLoadingShop(true);
    setAccessError("");
    return onSnapshot(doc(db, collections.shops, shopId), (snap) => {
      const data = snap.data();
      if (!data) {
        setAccessError("This shop could not be found.");
        setLoadingShop(false);
        return;
      }
      const shop = {
        id: snap.id, name: data.name || "Print Shop",
        isOpen: data.isOpen ?? data.is_open ?? true,
        isBlocked: !!(data.isBlocked || data.is_blocked),
        remoteAutoPrint: typeof data.remoteAutoPrint === "boolean" ? data.remoteAutoPrint : undefined,
        rateBw: data.rateBw ?? data.rate_bw ?? 2,
        rateColor: data.rateColor ?? data.rate_color ?? 10,
        duplexDiscount: data.duplexDiscount ?? data.duplex_discount ?? 0.15,
      };
      setCurrentShop(shop);
      setRateBw(shop.rateBw);
      setRateColor(shop.rateColor);
      setDuplexDiscount(shop.duplexDiscount);
      setLoadingShop(false);
    }, () => {
      setAccessError("You do not have access to this shop.");
      setLoadingShop(false);
    });
  }, [shopId, user]);

  useEffect(() => {
    setOnlineCheckout(null);
    const controller = new AbortController();
    async function loadCheckoutStatus() {
      try {
        const response = await fetch(`/api/shops/${encodeURIComponent(shopId)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Unable to load checkout status");
        const shop = await response.json();
        if (!controller.signal.aborted) setOnlineCheckout(shop.onlineCheckout === true);
      } catch {
        if (!controller.signal.aborted) setOnlineCheckout("error");
      }
    }
    void loadCheckoutStatus();
    return () => controller.abort();
  }, [shopId]);

  // 2. Real-time Firestore Queue Listener
  useEffect(() => {
    if (!user || currentShop?.id !== shopId || currentShop.isBlocked) return;
    setLoadingOrders(true);
    setOrdersLoadError(false);
    const q = query(collection(db, collections.orders), where("shopId", "==", shopId));

    const unsub = onSnapshot(q, (snapshot) => {
      const ords: Order[] = [];
      snapshot.forEach((d) => {
        const data = d.data();
        ords.push({
          id: d.id,
          ticketNumber: data.ticketNumber || `#TX-${data.ticketNum || 1001}`,
          shopId: data.shopId || "",
          fileName: data.fileName || "document.pdf",
          files: Array.isArray(data.files) ? data.files : [],
          filePath: data.filePath,
          fileDownloadUrl: data.fileDownloadUrl,
          fileSize: data.fileSize,
          pageCount: data.pageCount || 1,
          color: data.color || "bw",
          sides: data.sides || "single",
          copies: data.copies || 1,
          amount: data.amount || 0,
          notes: data.notes,
          source: data.source === "whatsapp" ? "whatsapp" : undefined,
          paymentStatus: data.paymentStatus || "unpaid",
          paymentMode: data.paymentMode === "online" ? "online" : undefined,
          status: data.status || "queued",
          printAttempt: data.printAttempt,
          remotePrint: data.remotePrint,
          createdAt: data.createdAt,
        });
      });

      // Sort client-side by status or date
      ords.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
      setOrders(ords);
      setLoadingOrders(false);
      setOrdersLoadError(false);
    }, () => {
      setLoadingOrders(false);
      setOrdersLoadError(true);
      setNotice("Could not load this shop’s order queue.");
    });

    return () => unsub();
  }, [currentShop?.id, currentShop?.isBlocked, shopId, user, autoPrint]);

  const handleToggleOpen = async () => {
    if (!currentShop) return;
    setIsTogglingOpen(true);
    try {
      await updateDoc(doc(db, collections.shops, currentShop.id), {
        isOpen: !currentShop.isOpen,
        is_open: !currentShop.isOpen,
      });
    } catch (e) {
      console.error(e);
    } finally {
      setIsTogglingOpen(false);
    }
  };

  const handleSaveRates = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentShop) return;
    setIsSavingRates(true);
    try {
      await updateDoc(doc(db, collections.shops, currentShop.id), {
        rateBw,
        rate_bw: rateBw,
        rateColor,
        rate_color: rateColor,
        duplexDiscount,
        duplex_discount: duplexDiscount,
      });
      setIsEditingRates(false);
    } catch (e) {
      console.error(e);
      alert("Failed to update rates");
    } finally {
      setIsSavingRates(false);
    }
  };

  // Status transitions
  const handleStatusChange = async (orderId: string, newStatus: Order["status"]) => {
    setUpdatingOrderId(orderId);
    setNotice("");
    try {
      if (newStatus === "completed") {
        // Trigger server cleanup to delete file from Firebase Storage
        await authPost("/api/orders/cleanup", { orderId });
      } else {
        await authPost("/api/orders/ready", { orderId, confirmed: true });
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not update this order.");
    } finally {
      setUpdatingOrderId(null);
    }
  };

  const handleConfirmCash = async (orderId: string) => {
    setUpdatingOrderId(orderId);
    setNotice("");
    try {
      await updateDoc(doc(db, collections.orders, orderId), {
        paymentStatus: "paid_offline",
      });
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not confirm cash for this order.");
    } finally {
      setUpdatingOrderId(null);
    }
  };

  async function downloadFile(orderId: string, index: number) {
    setNotice("");
    try {
      const response = await authPost("/api/orders/file", { orderId, index });
      const { url } = await response.json();
      const link = document.createElement("a");
      link.href = url;
      link.rel = "noopener noreferrer";
      link.click();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not download this file.");
    }
  }

  const handleStartPrinting = async (order: Order, layout?: PrintLayout, colorType?: PrintOptions["colorType"], automatic = false, remoteRequestId?: string) => {
    if (printBusy.current) return;
    if (order.paymentMode === "online" && order.paymentStatus !== "paid_online") return;
    if (!activePrinter) {
      setShowPrinterModal(true);
      return;
    }
    const attempt = order.printAttempt;
    if (automatic && attempt) return;
    const expired = attempt?.state === "active" && attempt.expiresAt <= Date.now();
    if (attempt?.state === "active" && !expired) {
      setNotice("This order already has a print attempt in progress.");
      return;
    }
    const retry = expired || attempt?.state === "unknown";
    if (retry && !remoteRequestId && !window.confirm("Check the Windows printer queue and printed pages first. Reprint this entire order?")) return;
    printBusy.current = true;
    setCheckingPrinterForOrderId(order.id);
    setNotice("");
    let attemptId: string | undefined;
    let submitted = 0;
    let sent = false;
    const report = () => authFetch("/api/print/attempt", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId: order.id, attemptId, submitted, acknowledgement: sent ? "sent" : "error" }),
    });
    try {
      const qz = await connectPrinter(shopId);
      await inspectPrinter(qz, activePrinter);
      const job = await (await authPost("/api/print/attempt", {
        orderId: order.id, printer: activePrinter, confirmRetry: retry, layout, colorType, automatic, remoteRequestId,
      })).json();
      attemptId = job.id;
      await sendPrintDocuments(qz, activePrinter, job, (count) => { submitted = count; });
      sent = true;
      await report();
      setNotice(`${order.ticketNumber} sent to printer. Check the output before marking ready.`);
    } catch (error) {
      let state: string | undefined;
      if (attemptId) {
        try { state = (await (await report()).json()).state; }
        catch { state = "unknown"; }
      }
      if (state === "sent") setNotice(`${order.ticketNumber} sent to printer.`);
      else if (state === "unknown") setNotice("Check the Windows printer queue and printed pages before reprinting.");
      else setNotice(error instanceof Error ? error.message : "Could not submit the print job.");
    } finally {
      printBusy.current = false;
      setCheckingPrinterForOrderId(null);
    }
  };

  const printNextPaidOrder = useEffectEvent(() => {
    if (!user || currentShop?.id !== shopId || !currentShop.isOpen || currentShop.isBlocked ||
        !activePrinter || printBusy.current || printPreview || showPrinterModal || setupBusy) return;
    const remote = orders.filter((order) => order.shopId === shopId && order.status === "queued" && order.remotePrint).sort((a, b) => a.remotePrint!.requestedAt - b.remotePrint!.requestedAt)[0];
    if (remote?.remotePrint) {
      void handleStartPrinting(remote, remote.remotePrint.layout, undefined, false, remote.remotePrint.id);
      return;
    }
    if (!(currentShop.remoteAutoPrint ?? autoPrint)) return;
    const next = orders.findLast((order) => order.shopId === shopId &&
      (whatsappEnabled || order.source !== "whatsapp") && order.paymentMode === "online" &&
      order.paymentStatus === "paid_online" && order.status === "queued" && !order.printAttempt && !order.remotePrint);
    if (next) void handleStartPrinting(next, undefined, undefined, true);
  });

  useEffect(() => {
    if (!activePrinter || currentShop?.id !== shopId || !currentShop.isOpen || currentShop.isBlocked) return;
    const interval = window.setInterval(printNextPaidOrder, 5_000);
    return () => window.clearInterval(interval);
  }, [activePrinter, autoPrint, currentShop?.id, currentShop?.isBlocked, currentShop?.isOpen, shopId]);

  useEffect(() => {
    if (!activePrinter || currentShop?.id !== shopId || currentShop.isBlocked || !user) return;
    const heartbeat = () => { if (printBusy.current) return; void connectPrinter(shopId).then((qz) => inspectPrinter(qz, activePrinter)).then(() => authPost("/api/print/remote", { shopId, action: "heartbeat", printer: activePrinter, automatic: autoPrint })).catch(() => {}); };
    heartbeat();
    const timer = window.setInterval(heartbeat, 30_000);
    return () => window.clearInterval(timer);
  }, [activePrinter, currentShop?.id, currentShop?.isBlocked, shopId, user, autoPrint]);

  const layoutOrder = orders.find((order) => order.id === printPreview?.orderId && order.status === "queued");

  const whatsappOrders = orders.filter((order) => order.source === "whatsapp");
  const inWhatsApp = whatsappEnabled && dashboardView === "whatsapp";
  const printOrders = orders.filter((order) => order.shopId === shopId && order.source !== "whatsapp");
  const viewOrders = inWhatsApp ? whatsappOrders : printOrders;
  const orderWorkspace = inWhatsApp ? "whatsapp" : "orders";
  const statusFilter = orderFilters[orderWorkspace];
  const filteredOrders = viewOrders.filter((order) => statusFilter === "all" || order.status === statusFilter);
  const pendingFiles = whatsappInbox.items.filter((item) => item.status !== "converted").length;

  if (accessError) return <main className="p-10 text-center"><p role="alert">{accessError}</p><Link href="/auth" className="underline">Shop sign in</Link></main>;

  if (loadingShop) {
    return (
      <div className="min-h-screen paper-grid bg-[var(--background)] flex items-center justify-center p-4 font-sans">
        <div className="bg-white border-3 border-[#191919] rounded-2xl p-6 sm:p-8 shadow-[6px_6px_0px_#191919] flex flex-col items-center gap-3 text-center max-w-sm w-full animate-in fade-in">
          <div className="w-12 h-12 rounded-xl bg-orange-50 border-2 border-[#e75325] flex items-center justify-center shadow-[2px_2px_0px_#191919]">
            <Loader2 className="w-6 h-6 text-[#e75325] animate-spin" />
          </div>
          <div>
            <h2 className="font-black text-sm text-[#191919]">Loading Operator Dashboard...</h2>
            <p className="text-xs text-neutral-500 font-mono mt-0.5">Connecting to counter &amp; live orders</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`min-h-screen paper-grid bg-[var(--background)] text-[#191919] flex flex-col font-sans relative ${currentShop?.isBlocked ? "overflow-hidden" : ""}`}>
      {notice && <p role="status" className="mx-4 mt-3 rounded-lg border border-neutral-300 bg-white p-3 text-sm font-semibold">{notice}</p>}
      {/* Blocked / Suspended Overlay */}
      {currentShop?.isBlocked && (
        <div className="fixed inset-0 z-50 bg-neutral-950/70 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-300">
          <div className="bg-white border-4 border-[#191919] rounded-3xl max-w-lg w-full p-8 shadow-[12px_12px_0px_#191919] text-center space-y-6 animate-in zoom-in-95">
            <div className="mx-auto w-24 h-24 rounded-3xl bg-rose-100 border-3 border-rose-500 flex items-center justify-center shadow-[6px_6px_0px_#e11d48]">
              <Lock className="w-12 h-12 text-rose-600 animate-pulse" />
            </div>

            <div className="space-y-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-600 text-white font-mono text-[11px] font-black uppercase tracking-wider shadow-xs">
                <span>●</span> Dashboard Locked
              </span>
              <h2 className="text-2xl sm:text-3xl font-black text-[#191919] tracking-tight">
                Shop Access Blocked
              </h2>
              <p className="text-xs sm:text-sm text-neutral-600 leading-relaxed max-w-sm mx-auto">
                The operations for <strong className="text-[#191919]">{currentShop?.name}</strong> have been suspended by the platform administrator. Access to the queue and printing is locked.
              </p>
            </div>

            <div className="p-4 bg-neutral-50 border-2 border-neutral-200 rounded-2xl text-xs font-mono space-y-1.5 text-left">
              <div className="flex justify-between items-center text-neutral-500">
                <span>Shop:</span>
                <span className="font-bold text-[#191919]">{currentShop?.name}</span>
              </div>
              <div className="flex justify-between items-center text-neutral-500">
                <span>Shop ID:</span>
                <span className="font-bold text-neutral-700">{currentShop?.id}</span>
              </div>
              <div className="flex justify-between items-center text-neutral-500">
                <span>Status:</span>
                <span className="font-bold text-rose-600 uppercase">Suspended by Admin</span>
              </div>
            </div>

            <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
              <Link
                href="/"
                className="w-full sm:w-auto px-5 py-2.5 bg-neutral-100 hover:bg-neutral-200 text-[#191919] font-bold text-xs rounded-xl border-2 border-[#191919] shadow-[2px_2px_0px_#191919] transition text-center"
              >
                Return to Home
              </Link>
              <a
                href="mailto:support@paperflow.com"
                className="w-full sm:w-auto px-5 py-2.5 bg-[#e75325] hover:bg-[#d9481c] text-white font-bold text-xs rounded-xl border-2 border-[#191919] shadow-[2px_2px_0px_#191919] transition flex items-center justify-center gap-1.5 text-center"
              >
                Contact Administrator
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Main Blurred Wrapper when blocked */}
      <div className={`flex flex-col flex-1 ${currentShop?.isBlocked ? "filter blur-sm pointer-events-none select-none transition-all duration-300" : ""}`}>
      {/* Top Header */}
      <header className="bg-[var(--background)] border-b-2 border-[#191919] sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="text-[#191919] font-semibold text-xs flex items-center gap-1.5 border border-[#191919] px-2.5 py-1 rounded bg-white hover:bg-neutral-100 transition shadow-[2px_2px_0px_#191919]"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Home
            </Link>
            <div className="h-4 w-px bg-neutral-300" />
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-md bg-[#e75325] text-white flex items-center justify-center font-bold text-sm">
                P
              </div>
              <div>
                <h1 className="text-base font-bold text-[#191919] flex items-center gap-2 flex-wrap">
                  {currentShop?.name || "Shop Dashboard"}
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                      currentShop?.isOpen
                        ? "bg-emerald-50 text-emerald-800 border-emerald-400"
                        : "bg-rose-50 text-rose-800 border-rose-400"
                    }`}
                  >
                    {currentShop?.isOpen ? "● OPEN" : "○ CLOSED"}
                  </span>

                  {/* Connected Printer Badge */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPrinterInput(activePrinter);
                      setShowPrinterModal(true);
                    }}
                    className="text-[11px] font-bold px-2.5 py-0.5 rounded-full border bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-400 flex items-center gap-1.5 transition shadow-[1px_1px_0px_#191919] cursor-pointer"
                    title="Configure the printer for this workstation"
                  >
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    <Printer className="w-3 h-3 text-emerald-700" />
                    <span>{activePrinter || "Set up printer"}</span>
                  </button>
                </h1>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleToggleOpen}
              disabled={isTogglingOpen}
              className={`text-xs font-bold px-3 py-1.5 rounded-lg border-2 border-[#191919] transition shadow-[2px_2px_0px_#191919] flex items-center gap-1.5 cursor-pointer disabled:opacity-75 ${
                currentShop?.isOpen
                  ? "bg-rose-50 text-rose-800 hover:bg-rose-100"
                  : "bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
              }`}
            >
              {isTogglingOpen ? (
                <>
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Updating...</span>
                </>
              ) : currentShop?.isOpen ? (
                "Close Shop"
              ) : (
                "Open Shop"
              )}
            </button>
            <button
              onClick={() => {
                setSelectedPrinterInput(activePrinter);
                setShowPrinterModal(true);
              }}
              className="text-xs font-bold px-3 py-1.5 rounded-lg border-2 border-[#191919] bg-white hover:bg-neutral-100 transition shadow-[2px_2px_0px_#191919] flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5 text-[#e75325]" />
              <span className="hidden sm:inline">Printer:</span>
              <span className="font-mono text-[11px] text-emerald-800 font-bold max-w-[130px] truncate">{activePrinter || "Set up printer"}</span>
            </button>
            <button
              type="button"
              onClick={() => { void signOut(auth).catch(() => setNotice("Could not sign out.")); }}
              disabled={checkingPrinterForOrderId !== null || setupBusy}
              className="rounded-lg border-2 border-[#191919] bg-white px-3 py-1.5 text-xs font-bold"
            >
              Sign out
            </button>
            <button
              onClick={() => setIsEditingRates(!isEditingRates)}
              className="text-xs font-bold px-3 py-1.5 rounded-lg border-2 border-[#191919] bg-white hover:bg-neutral-100 transition shadow-[2px_2px_0px_#191919] flex items-center gap-1.5"
            >
              <Sliders className="w-3.5 h-3.5" />
              Rates
            </button>
            {currentShop && (
              <Link
                href={`/shop/${currentShop.id}`}
                target="_blank"
                className="text-xs font-bold px-3 py-1.5 rounded-lg border-2 border-[#191919] bg-[#e75325] text-white hover:bg-[#d9481c] transition shadow-[2px_2px_0px_#191919] flex items-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Customer QR View
              </Link>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-6 space-y-6">
        <nav aria-label="Shop workspace" className="flex flex-wrap items-center gap-2">
          <button type="button" aria-pressed={dashboardView === "orders"} onClick={() => setDashboardView("orders")}
            className={`inline-flex items-center gap-2 rounded-lg border-2 border-[#191919] px-4 py-2 text-sm font-bold ${dashboardView === "orders" ? "bg-[#191919] text-white" : "bg-white hover:bg-neutral-100"}`}>
            <Printer size={16} /> Print orders
          </button>
          <button type="button" aria-pressed={dashboardView === "payments"} onClick={() => setDashboardView("payments")}
            className={`inline-flex items-center gap-2 rounded-lg border-2 border-[#191919] px-4 py-2 text-sm font-bold ${dashboardView === "payments" ? "bg-[#191919] text-white" : "bg-white hover:bg-neutral-100"}`}>
            <Wallet size={16} /> Payments
          </button>
          {whatsappEnabled && <button type="button" aria-pressed={dashboardView === "whatsapp"} onClick={() => setDashboardView("whatsapp")}
            className={`inline-flex items-center gap-2 rounded-lg border-2 border-[#191919] px-4 py-2 text-sm font-bold ${dashboardView === "whatsapp" ? "bg-[#191919] text-white" : "bg-white hover:bg-neutral-100"}`}>
            <MessageCircle size={16} /> WhatsApp Inbox
            {pendingFiles > 0 && <span className="rounded-full bg-emerald-100 px-2 text-xs text-emerald-900">{pendingFiles}</span>}
          </button>}
          {dashboardView === "orders" && (
            <label className="ml-auto inline-flex min-h-10 items-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 text-sm font-bold">
              <input type="checkbox" checked={currentShop?.remoteAutoPrint ?? autoPrint} disabled={!activePrinter} aria-describedby="shop-print-mode-help"
                onChange={async (event) => {
                  const enabled = event.target.checked;
                  try { await authPost("/api/print/remote", { shopId, action: "automatic", enabled }); }
                  catch (error) { setNotice(error instanceof Error ? error.message : "Could not update printing mode."); return; }
                  setAutoPrint(enabled);
                  try { localStorage.setItem(`paperflow-auto-print:${shopId}`, enabled ? "on" : "off"); } catch {}
                }} />
              Auto-print paid orders
            </label>
          )}
        </nav>
        {dashboardView === "orders" && (
          <p id="shop-print-mode-help" className="text-sm text-neutral-600">
            {!activePrinter ? "Set up a printer to enable automatic printing." : (currentShop?.remoteAutoPrint ?? autoPrint)
              ? "Paid online orders print automatically on this PC while the dashboard and QZ Tray are running. Cash orders print manually."
              : "Manual mode. Use Print on an order when you’re ready."}
            {onlineCheckout === false && (
              <span className="mt-1 block font-semibold text-amber-900">
                Online checkout is disabled for this shop. New customers can pay at the counter. Check this deployment’s Razorpay setup to accept online payments.
              </span>
            )}
            {onlineCheckout === "error" && <span className="mt-1 block">Could not check online checkout status.</span>}
          </p>
        )}
        {/* Rate Editor Panel (Collapsible) */}
        {isEditingRates && (
          <div className="bg-white border-2 border-[#191919] rounded-xl p-5 shadow-[5px_5px_0px_#191919] space-y-4">
            <div className="flex items-center justify-between border-b border-neutral-200 pb-2">
              <h3 className="font-black text-sm text-[#191919]">Shop Rate Configuration</h3>
              <button
                onClick={() => setIsEditingRates(false)}
                className="text-neutral-400 hover:text-black font-bold text-xs"
              >
                Close
              </button>
            </div>
            <form onSubmit={handleSaveRates} className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end text-xs">
              <div>
                <label className="block text-neutral-600 font-bold mb-1 font-mono">B&amp;W Rate (₹/page)</label>
                <input
                  type="number"
                  step="0.5"
                  value={rateBw}
                  onChange={(e) => setRateBw(parseFloat(e.target.value) || 0)}
                  className="w-full bg-[var(--background)] border-2 border-[#191919] rounded-lg px-3 py-2 font-mono font-bold"
                />
              </div>
              <div>
                <label className="block text-neutral-600 font-bold mb-1 font-mono">Color Rate (₹/page)</label>
                <input
                  type="number"
                  step="1"
                  value={rateColor}
                  onChange={(e) => setRateColor(parseFloat(e.target.value) || 0)}
                  className="w-full bg-[var(--background)] border-2 border-[#191919] rounded-lg px-3 py-2 font-mono font-bold"
                />
              </div>
              <div>
                <button
                  type="submit"
                  disabled={isSavingRates}
                  className="w-full py-2.5 px-4 bg-[#e75325] text-white font-bold rounded-lg border-2 border-[#191919] shadow-[2px_2px_0px_#191919] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-75"
                >
                  {isSavingRates ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving Rates...
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" /> Save Rates
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        )}

        {inWhatsApp && currentShop && (
          <>
            <nav aria-label="WhatsApp workspace" className="flex flex-wrap gap-2">
              <button type="button" aria-pressed={whatsappView === "chats"} onClick={() => setWhatsAppView("chats")}
                className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-bold hover:bg-emerald-50 aria-pressed:border-emerald-800 aria-pressed:bg-emerald-100">
                Conversations
              </button>
              <button type="button" aria-pressed={whatsappView === "orders"} onClick={() => setWhatsAppView("orders")}
                className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-bold hover:bg-emerald-50 aria-pressed:border-emerald-800 aria-pressed:bg-emerald-100">
                WhatsApp orders <span className="ml-1 text-xs text-neutral-600">{whatsappOrders.length}</span>
              </button>
            </nav>
            <div hidden={whatsappView !== "chats"}>
              <WhatsAppInbox key={shopId} shopId={shopId} inbox={whatsappInbox} rates={currentShop} onCreated={({ orderId, ticketNumber }) => {
                setPrintPreview({ orderId, index: 0 });
                setNotice(`${ticketNumber} created in WhatsApp orders.`);
              }} />
            </div>
          </>
        )}
        {dashboardView === "payments" && currentShop?.id === shopId && !currentShop.isBlocked && (
          <ShopPayments key={shopId} shopId={shopId} orders={printOrders} loading={loadingOrders}
            loadError={ordersLoadError} confirmingOrderId={updatingOrderId} onConfirmCash={handleConfirmCash} />
        )}
        {(dashboardView === "orders" || (inWhatsApp && whatsappView === "orders")) && <>
        {/* Counter Summary / Filter Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b-2 border-[#191919] pb-3">
          {[
            { key: "all", label: "All orders", count: viewOrders.length },
            { key: "queued", label: "Queued", color: "text-amber-700 bg-amber-50" },
            { key: "printing", label: "Sent to printer", color: "text-blue-700 bg-blue-50" },
            { key: "ready", label: "Ready", color: "text-emerald-700 bg-emerald-50" },
            { key: "completed", label: "Completed", color: "text-neutral-500 bg-neutral-100" },
          ].map((tab) => (
            <button
              key={tab.key}
              onClick={() => setOrderFilters((current) => ({ ...current, [orderWorkspace]: tab.key }))}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border-2 transition flex items-center gap-2 ${
                statusFilter === tab.key
                  ? "bg-[#191919] text-white border-[#191919] shadow-[2px_2px_0px_#e75325]"
                  : "bg-white text-neutral-700 border-neutral-300 hover:border-black"
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`text-[10px] font-mono font-bold px-1.5 py-0.2 rounded-full border border-black/10 ${
                  tab.color || "bg-white text-black"
                }`}
              >
                {tab.count ?? viewOrders.filter((order) => order.status === tab.key).length}
              </span>
            </button>
          ))}
        </div>

        {/* Live Queue Job Grid */}
        {filteredOrders.length === 0 ? (
          <div className="bg-white border-2 border-[#191919] rounded-xl p-12 text-center shadow-[4px_4px_0px_#191919] space-y-2">
            <Printer className="w-10 h-10 text-neutral-300 mx-auto" />
            <h3 className="font-black text-sm text-neutral-800">{inWhatsApp ? "No WhatsApp orders in this view" : "No print jobs in this view"}</h3>
            <p className="text-xs text-neutral-500 font-mono">
              {inWhatsApp ? "Create an order from a file in Conversations." : "Jobs appear here when customers submit through your counter QR code."}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredOrders.map((order) => (
              <div
                key={order.id}
                className="bg-white border-2 border-[#191919] rounded-xl p-5 shadow-[5px_5px_0px_#191919] flex flex-col justify-between space-y-4 hover:translate-x-0.5 hover:translate-y-0.5 transition-all"
              >
                <div className="space-y-3">
                  {/* Top card bar: Ticket Number & Status Badge */}
                  <div className="flex items-center justify-between border-b border-neutral-200 pb-2.5">
                    <span className="font-black font-mono text-base text-[#e75325]">
                      {order.ticketNumber}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`text-[10px] font-mono font-bold uppercase px-2 py-0.5 rounded-full border ${
                          order.status === "queued"
                            ? "bg-amber-100 text-amber-900 border-amber-300"
                            : order.status === "printing"
                            ? "bg-blue-100 text-blue-900 border-blue-300 animate-pulse"
                            : order.status === "ready"
                            ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                            : "bg-neutral-100 text-neutral-600 border-neutral-300"
                        }`}
                      >
                        {order.status === "printing" ? "Sent to printer" : order.status}
                      </span>
                    </div>
                  </div>

                  {/* Order Specs & Files */}
                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-start gap-1.5 text-neutral-800">
                      <FileText className="w-3.5 h-3.5 text-[#e75325] mt-0.5 shrink-0" />
                      <span className="font-mono text-[11px] font-bold break-all">{order.fileName}</span>
                    </div>

                    {/* Multiple files list with download links and page range badges */}
                    {order.files && order.files.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        {order.files.map((fileItem, fIdx) => (
                          <div
                            key={fIdx}
                            className="bg-neutral-50 border border-neutral-200 rounded-lg p-2 text-[11px] space-y-1"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-mono font-bold truncate max-w-[190px]">{fileItem.name}</span>
                              <div className="flex items-center gap-1">
                                {fileItem.path ? (
                                  <a
                                    onClick={() => downloadFile(order.id, fIdx)}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-neutral-600 hover:text-black font-bold font-mono shrink-0 flex items-center gap-0.5 bg-white border border-[#191919] px-2 py-0.5 rounded shadow-[1px_1px_0px_#191919]"
                                  >
                                    <Download className="w-3 h-3" />
                                    Download
                                  </a>
                                ) : null}
                                {order.status === "queued" && order.paymentMode !== "online" && fileItem.path && (
                                <button
                                  type="button"
                                  onClick={() => setPrintPreview({ orderId: order.id, index: fIdx })}
                                  disabled={checkingPrinterForOrderId !== null || setupBusy}
                                  className="text-[#e75325] hover:text-[#d9481c] font-bold font-mono shrink-0 flex items-center gap-0.5 bg-white border border-[#191919] px-2 py-0.5 rounded shadow-[1px_1px_0px_#191919] cursor-pointer"
                                  title="Preview print layout for this file"
                                >
                                  <Printer className="w-3 h-3 text-[#e75325]" />
                                  Preview
                                </button>
                                )}
                              </div>
                            </div>
                            {fileItem.pageRange && fileItem.totalPages && fileItem.totalPages > 1 ? (
                              <div className="flex items-center gap-1.5 font-mono text-[10px]">
                                <span className="bg-amber-100 text-amber-900 border border-amber-300 font-bold px-1.5 py-0.5 rounded">
                                  Print pp. {fileItem.pageRange}
                                </span>
                                <span className="text-neutral-500">
                                  ({fileItem.pageCount || 1} of {fileItem.totalPages} pages)
                                </span>
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <span className="bg-neutral-100 border border-neutral-300 text-neutral-700 px-2 py-0.5 rounded text-[10px] font-bold font-mono">
                        {order.pageCount} Pages
                      </span>
                      <span className="bg-neutral-100 border border-neutral-300 text-neutral-700 px-2 py-0.5 rounded text-[10px] font-bold font-mono">
                        {order.copies} {order.copies > 1 ? "Copies" : "Copy"}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold font-mono border ${
                          order.color === "color"
                            ? "bg-purple-50 text-purple-800 border-purple-300"
                            : "bg-neutral-100 text-neutral-700 border-neutral-300"
                        }`}
                      >
                        {order.color === "color" ? "Color" : "B&W"}
                      </span>
                      <span className="bg-neutral-100 border border-neutral-300 text-neutral-700 px-2 py-0.5 rounded text-[10px] font-bold font-mono">
                        {order.sides === "duplex" ? "Duplex" : "1-Sided"}
                      </span>
                    </div>

                    {order.notes && (
                      <div className="mt-2 p-2 bg-amber-50 text-amber-900 rounded border border-amber-200 text-[11px]">
                        <strong>Note:</strong> {order.notes}
                      </div>
                    )}

                    
                  </div>
                </div>

                {/* Bottom Card Controls: Payment status, download link, status action */}
                <div className="pt-3 border-t border-neutral-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[10px] text-neutral-500 uppercase font-mono font-bold">
                        {order.paymentMode === "online" ? "Order total" : "Cash total"}
                      </div>
                      <div className="text-xl font-black text-[#191919] font-mono">
                        ₹{order.amount.toFixed(2)}
                      </div>
                    </div>

                    {/* Offline Cash Status Badge / Action */}
                    <div>
                      {order.paymentMode === "online" ? (
                        <span className="rounded border border-neutral-300 bg-neutral-50 px-2 py-1 text-xs font-bold">
                          {order.paymentStatus === "paid_online" ? "Paid online" : "Awaiting payment"}
                        </span>
                      ) : order.paymentStatus === "paid_offline" ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-300 px-2 py-1 rounded">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Cash Received
                        </span>
                      ) : (
                        <button
                          onClick={() => handleConfirmCash(order.id)}
                          disabled={updatingOrderId === order.id}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-400 px-2.5 py-1 rounded transition shadow-sm disabled:opacity-75 cursor-pointer"
                        >
                          {updatingOrderId === order.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-700" />
                          ) : (
                            <Banknote className="w-3.5 h-3.5 text-amber-700" />
                          )}
                          <span>Confirm Cash</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Actions Row: Direct CDN Download + Status Button */}
                  <div className="flex items-center gap-2 pt-1">
                    {order.filePath ? (
                      <a
                        onClick={() => downloadFile(order.id, 0)}
                        target="_blank"
                        rel="noreferrer"
                        className="p-2 border-2 border-[#191919] bg-neutral-100 hover:bg-white text-neutral-800 rounded-lg shadow-[2px_2px_0px_#191919] transition"
                        title="Download Document"
                      >
                        <Download className="w-4 h-4" />
                      </a>
                    ) : (
                      <span className="text-[10px] text-neutral-400 font-mono italic">
                        {order.status === "completed" ? "Cleaned up" : order.source === "whatsapp" ? "WhatsApp" : "Storage upload"}
                      </span>
                    )}

                    <div className="flex-1 flex justify-end">
                      {order.status === "queued" && (order.paymentMode !== "online" || order.paymentStatus === "paid_online") && (
                        <div className="flex w-full gap-2">
                        {order.paymentMode !== "online" && <button
                          type="button"
                          onClick={() => setPrintPreview({ orderId: order.id, index: 0 })}
                          disabled={checkingPrinterForOrderId !== null || setupBusy || updatingOrderId === order.id}
                          className="rounded-lg border-2 border-[#191919] bg-white px-3 py-2 text-xs font-bold hover:bg-neutral-100 disabled:opacity-50"
                        >
                          Layout
                        </button>}
                        <button
                          type="button"
                          onClick={() => handleStartPrinting(order)}
                          disabled={checkingPrinterForOrderId !== null || setupBusy || updatingOrderId === order.id}
                          className="w-full bg-[#191919] hover:bg-neutral-800 text-white px-3 py-2 rounded-lg text-xs font-bold border-2 border-[#191919] shadow-[2px_2px_0px_#191919] transition flex items-center justify-center gap-1.5 hover:translate-x-0.5 hover:translate-y-0.5 disabled:opacity-75 cursor-pointer"
                        >
                          {checkingPrinterForOrderId === order.id || updatingOrderId === order.id ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#e75325]" /> Sending to printer…
                            </>
                          ) : (
                            <>
                              <Printer className="w-3.5 h-3.5 text-[#e75325]" /> Print
                            </>
                          )}
                        </button>
                        </div>
                      )}

                      {(order.status === "printing" || (order.status === "queued" && (order.printAttempt?.state === "unknown" ||
                        (order.printAttempt?.state === "active" && order.printAttempt.expiresAt <= Date.now())))) && (
                        <button
                          onClick={() => {
                            if (order.status === "printing" || window.confirm("Have you checked that all pages printed correctly?")) {
                              void handleStatusChange(order.id, "ready");
                            }
                          }}
                          disabled={updatingOrderId === order.id}
                          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-2 rounded-lg text-xs font-bold border-2 border-[#191919] shadow-[2px_2px_0px_#191919] transition flex items-center justify-center gap-1.5 disabled:opacity-75 cursor-pointer"
                        >
                          {updatingOrderId === order.id ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Updating...
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" /> Mark Ready
                            </>
                          )}
                        </button>
                      )}

                      {order.status === "ready" && (
                        <button
                          onClick={() => handleStatusChange(order.id, "completed")}
                          disabled={updatingOrderId === order.id}
                          className="w-full bg-[#e75325] hover:bg-[#d9481c] text-white px-3 py-2 rounded-lg text-xs font-bold border-2 border-[#191919] shadow-[2px_2px_0px_#191919] transition flex items-center justify-center gap-1.5 disabled:opacity-75 cursor-pointer"
                        >
                          {updatingOrderId === order.id ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Cleaning up...
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" /> Deliver &amp; Cleanup
                            </>
                          )}
                        </button>
                      )}

                      {order.status === "completed" && (
                        <span className="text-xs text-neutral-500 font-bold flex items-center gap-1 py-1">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Delivered
                        </span>
                      )}
                    </div>

                    <Link
                      href={`/ticket/${order.id}`}
                      target="_blank"
                      className="p-2 border border-[#191919] bg-white text-neutral-700 hover:bg-neutral-100 rounded-lg shadow-[1px_1px_0px_#191919]"
                      title="View Customer Ticket"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        </>}
      </main>


      {layoutOrder && printPreview && (
        <PrintLayoutDialog
          orderId={layoutOrder.id}
          ticketNumber={layoutOrder.ticketNumber}
          files={layoutOrder.files?.length ? layoutOrder.files.map((file) => file.name) : [layoutOrder.fileName]}
          initialIndex={printPreview.index}
          orderColor={layoutOrder.color === "color" ? "color" : "grayscale"}
          jobSummary={[
            layoutOrder.copies + (layoutOrder.copies === 1 ? " copy" : " copies"),
            layoutOrder.sides === "duplex" ? "Double-sided" : "Single-sided",
          ].join(" · ")}
          onClose={() => setPrintPreview(null)}
          onPrint={(layout, colorType) => {
            setPrintPreview(null);
            void handleStartPrinting(layoutOrder, layout, colorType);
          }}
        />
      )}
      {showPrinterModal && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="printer-setup-title" className="w-full max-w-md space-y-4 rounded-2xl border-2 border-black bg-white p-6 shadow-[6px_6px_0px_#191919]">
            <div className="flex items-center justify-between">
              <h2 id="printer-setup-title" className="font-black">Printer setup</h2>
              <button className="p-2" aria-label="Close printer setup" disabled={setupBusy} onClick={() => setShowPrinterModal(false)}><X size={18} /></button>
            </div>
            <p className="text-sm text-neutral-600">Install and start QZ Tray on this PC, then find your installed printers.</p>
            <div className="flex items-center gap-4">
              <button className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-60" disabled={setupBusy} onClick={loadPrinters}>
                {setupBusy ? "Working…" : "Find printers"}
              </button>
              <a href="https://qz.io/download/" target="_blank" rel="noreferrer" className="text-sm font-bold underline">Download QZ Tray</a>
            </div>
            <label className="block text-sm font-bold" htmlFor="printer-select">Installed printer</label>
            <select id="printer-select" value={selectedPrinterInput} onChange={(event) => setSelectedPrinterInput(event.target.value)} disabled={!printers.length || setupBusy} className="w-full rounded-lg border border-black bg-white p-2 text-sm">
              <option value="">Choose a printer</option>
              {printers.map((name) => <option key={name}>{name}</option>)}
            </select>
            {setupMessage && <p role="status" className="rounded-lg bg-neutral-100 p-3 text-sm">{setupMessage}</p>}
            <div className="flex gap-2">
              <button disabled={setupBusy || !printers.includes(selectedPrinterInput)} onClick={testPrinter} className="rounded-lg border border-black px-4 py-2 text-sm font-bold disabled:opacity-50">Test print</button>
              <button disabled={setupBusy || !printers.includes(selectedPrinterInput)} onClick={savePrinter} className="rounded-lg bg-[#a62e10] px-4 py-2 text-sm font-bold text-white disabled:opacity-50">Save printer</button>
            </div>
          </section>
        </div>
      )}
      </div>
    </div>
  );
}
