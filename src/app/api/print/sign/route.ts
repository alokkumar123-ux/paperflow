import { createHash, sign } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { apiError, documentId, RequestError, requireShop, requireUser } from "@/lib/server-access";
import { qzDefaults, testOptions, testPage } from "@/lib/print-options";

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const { shopId, payload, attemptId } = await request.json();
    await requireShop(user, shopId);
    if (typeof payload !== "string" || payload.length > 12_000) throw new RequestError(400, "Invalid print signature request.");
    const message = JSON.parse(payload);
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      throw new RequestError(400, "Invalid QZ Tray signing message.");
    }
    const { call, params, timestamp } = message;
    if (Object.keys(message).length !== 3 || typeof call !== "string" ||
        !params || typeof params !== "object" || Array.isArray(params) || !Number.isSafeInteger(timestamp)) {
      throw new RequestError(400, "Invalid QZ Tray signing message.");
    }
    // Match QZ Tray 2.3's timestamp window. Print attempts have their own server-side expiry.
    const clockOffset = timestamp - Date.now();
    if (Math.abs(clockOffset) > 15 * 60_000) {
      const minutes = Math.round(Math.abs(clockOffset) / 60_000);
      const direction = clockOffset > 0 ? "ahead of" : "behind";
      throw new RequestError(400, `The printer PC clock is about ${minutes} minutes ${direction} the PaperFlow server. Sync Windows time, then try again.`);
    }
    const key = process.env.QZ_PRIVATE_KEY?.replace(/\\n/g, "\n");
    if (!key) throw new RequestError(503, "PaperFlow silent printing has not been configured.");
    const signature = () => sign("RSA-SHA512", Buffer.from(createHash("sha256").update(payload).digest("hex")), key).toString("base64");
    const printer = params?.printer?.name;
    const localName = (name: unknown) => typeof name === "string" && name.length > 0 && name.length <= 255;
    const invalid = () => new RequestError(403, "PaperFlow could not authorize this printer request.");
    const permitted = (options: object, data: object) => localName(printer) &&
      isDeepStrictEqual(params, { printer: { name: printer }, options: { ...qzDefaults, ...options }, data: [data] });
    let result: string;
    if ((call === "printers.find" && isDeepStrictEqual(params, {})) ||
        (call === "printers.startListening" && Array.isArray(params?.printerNames) &&
          params.printerNames.length === 1 && localName(params.printerNames[0]) && Object.keys(params).length === 1)) {
      result = signature();
    } else if (call === "print" && !attemptId && permitted(testOptions, testPage)) {
      result = signature();
    } else if (call === "print" && attemptId) {
      const attemptRef = adminDb.collection(collections.printAttempts).doc(documentId(attemptId));
      result = await adminDb.runTransaction(async (tx) => {
        const attempt = (await tx.get(attemptRef)).data();
        if (!attempt || attempt.transport === "ipp" || attempt.uid !== user.uid || attempt.shopId !== shopId || attempt.printer !== printer ||
            attempt.state !== "active" || attempt.expiresAt.toMillis() <= Date.now() ||
            attempt.signed >= attempt.data.length || !permitted(attempt.options, attempt.data[attempt.signed])) throw invalid();
        const order = (await tx.get(adminDb.collection(collections.orders).doc(attempt.orderId))).data();
        if (order?.status !== "queued" || order.printAttempt?.id !== attemptId) throw invalid();
        const signed = signature();
        tx.update(attemptRef, { signed: attempt.signed + 1 });
        return signed;
      });
    } else throw invalid();
    return new Response(result, { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
