import { authPost } from "@/lib/auth-fetch";
import { testOptions, testPage, type PrintDocument, type PrintOptions } from "@/lib/print-options";

type Qz = (typeof import("qz-tray"))["default"];
let client: Qz | undefined;
let currentShop: string | undefined;
let connection: Promise<Qz> | undefined;
let activeAttempt: string | undefined;
let pendingStatusPrinter: string | undefined;
let currentStatus: string | undefined;
const payloads = new Map<string, string[]>();
const blocking = new Map([
  ["OFFLINE", "Printer offline"], ["PAPER_JAM", "Printer paper jam"],
  ["PAPER_OUT", "Printer out of paper"], ["PAPEROUT", "Printer out of paper"],
  ["NO_TONER", "Printer out of toner"], ["NOT_AVAILABLE", "Printer unavailable"],
  ["PAUSED", "Printer paused"], ["DOOR_OPEN", "Printer door open"], ["ERROR", "Printer reported an error"],
]);

export async function connectPrinter(shopId: string) {
  if (connection) await connection;
  if (client?.websocket.isActive() && currentShop === shopId) return client;
  connection = (async () => {
    const qz = (await import("qz-tray")).default;
    if (qz.websocket.isActive()) await qz.websocket.disconnect();
    const certificate = await (await authPost("/api/print/config", { shopId })).text();
    qz.security.setCertificatePromise((resolve) => resolve(certificate), { rejectOnFailure: true });
    qz.security.setSignatureAlgorithm("SHA512");
    qz.api.setSha256Type(async (payload) => {
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
      const digest = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const pending = payloads.get(digest) || [];
      pending.push(payload);
      payloads.set(digest, pending);
      return digest;
    });
    qz.security.setSignaturePromise((digest) => (resolve, reject) => {
      const pending = payloads.get(digest);
      const payload = pending?.shift();
      if (!pending?.length) payloads.delete(digest);
      if (!payload) { reject(new Error("Missing QZ signature request.")); return; }
      authPost("/api/print/sign", { shopId, payload, attemptId: activeAttempt })
        .then((response) => response.text()).then(resolve, reject);
    });
    try {
      await qz.websocket.connect({ host: ["localhost"], usingSecure: true });
    } catch {
      throw new Error("Could not connect to QZ Tray. Start it on this PC and allow PaperFlow to access local apps if your browser asks.");
    }
    const [major, minor, patch] = (await qz.api.getVersion()).split(".").map((part) => parseInt(part, 10));
    if (major < 2 || (major === 2 && (minor < 2 || (minor === 2 && patch < 4)))) {
      await qz.websocket.disconnect();
      throw new Error("Update QZ Tray to version 2.2.4 or newer.");
    }
    qz.printers.setPrinterCallbacks((event) => {
      if (event.eventType === "PRINTER" && event.printerName === pendingStatusPrinter) {
        currentStatus = blocking.get(event.statusText) ?? currentStatus;
      }
    });
    client = qz;
    currentShop = shopId;
    return qz;
  })();
  try { return await connection; }
  finally { connection = undefined; }
}

export async function inspectPrinter(qz: Qz, printer: string) {
  if (!(await qz.printers.find()).includes(printer)) {
    throw new Error("The selected printer is missing. Choose a printer in Printer setup.");
  }
  currentStatus = undefined;
  pendingStatusPrinter = printer;
  let listening = false;
  try {
    await qz.printers.startListening(printer);
    listening = true;
    await qz.printers.getStatus();
    await new Promise((resolve) => setTimeout(resolve, 350));
  } catch {
    // Some drivers cannot report a status. The job result still comes from QZ.
  } finally {
    if (listening) await qz.printers.stopListening().catch(() => {});
    pendingStatusPrinter = undefined;
  }
  if (currentStatus) throw new Error(currentStatus);
}

export function sendTestPage(qz: Qz, printer: string) {
  return qz.print(qz.configs.create(printer, testOptions), [{ ...testPage }]);
}

export async function sendPrintDocuments(
  qz: Qz, printer: string, job: { id: string; options: PrintOptions; data: PrintDocument[] },
  report: (count: number) => void,
) {
  if (activeAttempt) throw new Error("Another print job is in progress in this tab.");
  activeAttempt = job.id;
  try {
    for (const [index, data] of job.data.entries()) {
      await qz.print(qz.configs.create(printer, job.options), [data]);
      report(index + 1);
    }
  } finally { activeAttempt = undefined; }
}
