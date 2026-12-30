import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createContext, runInContext } from "node:vm";
import { createHash, createHmac, generateKeyPairSync, verify } from "node:crypto";
import { initializeApp } from "firebase/app";
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth, signInAnonymously } from "firebase/auth";
import { collection, connectFirestoreEmulator, doc, getDoc, getDocs, getFirestore, query, setDoc, updateDoc, where } from "firebase/firestore";
import { connectStorageEmulator, getStorage, ref, uploadBytes } from "firebase/storage";
import { PDFDocument } from "pdf-lib";

const projectId = "demo-paperflow";
const storageBucket = `${projectId}.appspot.com`;
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = keys.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
Object.assign(process.env, {
  NEXT_PUBLIC_PAPERFLOW_WHATSAPP_ENABLED: "true",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIREBASE_STORAGE_EMULATOR_HOST: "127.0.0.1:9199",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: storageBucket,
  FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: projectId,
    client_email: `emulator@${projectId}.iam.gserviceaccount.com`, private_key: pem }),
  QZ_PRIVATE_KEY: pem,
});

const id = crypto.randomUUID();
function client(name: string) {
  const app = initializeApp({ apiKey: "demo", projectId, storageBucket }, `${name}-${id}`);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const storage = getStorage(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  connectStorageEmulator(storage, "127.0.0.1", 9199);
  return { auth, db, storage };
}
function request(token: string, body: unknown, method = "POST") {
  return new Request("http://localhost/api", {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
async function result(response: Response, expected = 200) {
  const body = await response.json();
  assert.equal(response.status, expected, JSON.stringify(body));
  return body;
}

const { collections, uploadRoot } = await import("../src/lib/collections");
const { qzDefaults } = await import("../src/lib/print-options");
const create = await import("../src/app/api/orders/create/route");
const print = await import("../src/app/api/print/attempt/route");
const sign = await import("../src/app/api/print/sign/route");
const ready = await import("../src/app/api/orders/ready/route");
const cleanup = await import("../src/app/api/orders/cleanup/route");
const admin = await import("../src/app/api/admin/manage-shop/route");
const { adminDb, adminStorage } = await import("../src/lib/firebase-admin");

const ownerClient = client("owner");
const buyerClient = client("buyer");
const strangerClient = client("stranger");
const { user: owner } = await createUserWithEmailAndPassword(ownerClient.auth, `owner-${id}@example.test`, "test-owner-password");
const { user: buyer } = await signInAnonymously(buyerClient.auth);
const { user: stranger } = await signInAnonymously(strangerClient.auth);
const [ownerToken, buyerToken, strangerToken] = await Promise.all([owner.getIdToken(), buyer.getIdToken(), stranger.getIdToken()]);
const shopId = owner.uid;
await setDoc(doc(ownerClient.db, collections.shops, shopId), {
  name: "Test shop", ownerUid: owner.uid, ownerEmail: owner.email,
  isOpen: true, rateBw: 2, rateColor: 10, duplexDiscount: 0.15,
});
await assert.rejects(getDoc(doc(strangerClient.db, collections.shops, shopId)));
await assert.rejects(setDoc(doc(ownerClient.db, collections.admins, owner.uid), { role: "super_admin" }));
await result(await admin.POST(request(strangerToken, { shopId, action: "block" })), 403);

const pdf = await PDFDocument.create();
for (let page = 0; page < 3; page++) {
  pdf.addPage().drawRectangle({ x: 20 + page * 10, y: 30, width: 200, height: 400 });
}
const content = await pdf.save();
const path = `${uploadRoot}/${shopId}/${buyer.uid}/${id}/sample.pdf`;
await assert.rejects(uploadBytes(ref(strangerClient.storage, path), content, { contentType: "application/pdf" }));
await uploadBytes(ref(buyerClient.storage, path), content, { contentType: "application/pdf" });
const input = {
  shopId, submissionId: id, color: "bw", sides: "duplex", copies: 2,
  files: [{ name: "sample.pdf", path, pageRange: "1, 3" }],
};
await result(await create.POST(request(strangerToken, input)), 400);
const { orderId, amount } = await result(await create.POST(request(buyerToken, input)));
assert.equal(amount, 8);
assert.equal((await result(await create.POST(request(buyerToken, input)))).orderId, orderId);
assert.equal((await getDoc(doc(buyerClient.db, collections.orders, orderId))).get("status"), "queued");
await assert.rejects(getDoc(doc(strangerClient.db, collections.orders, orderId)));
const queue = await getDocs(query(collection(ownerClient.db, collections.orders), where("shopId", "==", shopId)));
assert.equal(queue.size, 1);
await assert.rejects(updateDoc(doc(buyerClient.db, collections.orders, orderId), { copies: 50 }));
await result(await print.POST(request(strangerToken, { orderId, printer: "Test printer" })), 403);

const printer = "Test printer";
const job = await result(await print.POST(request(ownerToken, { orderId, printer })));
assert.equal(job.options.colorType, "grayscale");
assert.equal(job.options.duplex, "long-edge");
assert.equal(job.options.copies, 2);
assert.deepEqual(job.data[0].options, { pageRanges: "1, 3" });
await result(await print.POST(request(ownerToken, { orderId, printer })), 409);
const params = { printer: { name: printer }, options: { ...qzDefaults, ...job.options }, data: job.data };
const payload = JSON.stringify({ call: "print", params, timestamp: Date.now() });
const badPayload = JSON.stringify({ call: "print", params: { ...params, options: { ...params.options, copies: 100 } }, timestamp: Date.now() });
await result(await sign.POST(request(ownerToken, { shopId, payload: badPayload, attemptId: job.id })), 403);
const findPayload = (timestamp: number) => JSON.stringify({ call: "printers.find", params: {}, timestamp });
const discovery = await sign.POST(request(ownerToken, { shopId, payload: findPayload(Date.now() - 2 * 60_000) }));
assert.equal(discovery.status, 200);
const stale = await result(await sign.POST(request(ownerToken, { shopId, payload: findPayload(Date.now() - 16 * 60_000) })), 400);
assert.match(stale.error, /16 minutes behind/);
const malformed = await result(await sign.POST(request(ownerToken, { shopId, payload: '{"call":"printers.find","params":{}}' })), 400);
assert.equal(malformed.error, "Invalid QZ Tray signing message.");
let capturedPrints = 0;
class QzSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = QzSocket.CONNECTING;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: Event) => void;
  constructor() {
    super();
    queueMicrotask(() => { this.readyState = QzSocket.OPEN; this.dispatchEvent(new Event("open")); });
  }
  send(raw: string) {
    const message = JSON.parse(raw);
    if (message.call === "print") {
      const signedPayload = JSON.stringify({ call: message.call, params: message.params, timestamp: message.timestamp });
      assert.deepEqual(message.params, params);
      const digest = createHash("sha256").update(signedPayload).digest("hex");
      assert.ok(verify("RSA-SHA512", Buffer.from(digest), keys.publicKey, Buffer.from(message.signature, "base64")));
      capturedPrints++;
    }
    const result = message.call === "getVersion" ? "2.3.0" : message.call === "printers.find" ? [printer] : null;
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ uid: message.uid, result }) }));
  }
  close() { this.readyState = QzSocket.CLOSED; queueMicrotask(() => this.onclose?.(new Event("close"))); }
}

const window = {};
const sandbox = createContext({
  window, WebSocket: QzSocket, console, setTimeout, clearTimeout, setInterval, clearInterval,
  document: { createElement: () => ({ href: "" }) },
  location: { protocol: "https:" }, strOptions: JSON.stringify(job.options), strData: JSON.stringify(job.data), printer,
});
runInContext(readFileSync(createRequire(import.meta.url).resolve("qz-tray"), "utf8"), sandbox);
const messages = new Map<string, string>();
const qz = runInContext("window.qz", sandbox);
qz.security.setCertificatePromise((resolve: (value: string) => void) => resolve("mock test certificate"));
qz.security.setSignatureAlgorithm("SHA512");
qz.api.setSha256Type((message: string) => {
  const digest = createHash("sha256").update(message).digest("hex");
  messages.set(digest, message);
  return digest;
});
qz.security.setSignaturePromise((digest: string) => (resolve: (value: string) => void, reject: (error: unknown) => void) => {
  const payload = messages.get(digest)!;
  messages.delete(digest);
  sign.POST(request(ownerToken, { shopId, payload, attemptId: job.id })).then(async (response) => {
    if (!response.ok) throw new Error(await response.text());
    return response.text();
  }).then(resolve, reject);
});
await qz.websocket.connect({ host: ["localhost"], usingSecure: true, keepAlive: 0 });
assert.deepEqual(Array.from(await qz.printers.find()), [printer]);
await runInContext("window.qz.print(window.qz.configs.create(printer, JSON.parse(strOptions)), JSON.parse(strData))", sandbox);
assert.equal(capturedPrints, 1);
await qz.websocket.disconnect();
await result(await sign.POST(request(ownerToken, { shopId, payload, attemptId: job.id })), 403);

const report = { orderId, attemptId: job.id, submitted: 1, acknowledgement: "sent" };
assert.equal((await result(await print.PATCH(request(ownerToken, report, "PATCH")))).state, "sent");
assert.equal((await result(await print.PATCH(request(ownerToken, report, "PATCH")))).state, "sent");
assert.equal((await getDoc(doc(ownerClient.db, collections.orders, orderId))).get("status"), "printing");
await result(await cleanup.POST(request(ownerToken, { orderId })), 409);
await result(await ready.POST(request(ownerToken, { orderId })));
await result(await cleanup.POST(request(ownerToken, { orderId })));
assert.equal((await getDoc(doc(buyerClient.db, collections.orders, orderId))).get("status"), "completed");
assert.equal((await adminStorage.bucket().file(path).exists())[0], false);

const layoutRoute = await import("../src/app/api/print/layout/route");
const { margin, initialPrintLayout, parsePrintLayout, layoutPrintOptions } = await import("../src/lib/print-layout");
const { renderPrintLayout } = await import("../src/lib/laid-out-document");
const crop = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 };
const frame = { x: 0.12, y: 0.25, width: 0.7, height: 0.3 };
const orientation = "landscape" as const;
const layout = { ...initialPrintLayout, orientation, edits: { 0: { 3: { crop, frame } } } };
assert.deepEqual(parsePrintLayout(layout), layout);
assert.equal(parsePrintLayout({ ...layout, edits: { 0: { 3: { frame: { ...frame, x: 0.6 } } } } }), null);
assert.equal(parsePrintLayout({ ...layout, trim: { left: 70, top: 0, right: 35, bottom: 0 } }), null);
assert.equal(parsePrintLayout({ ...initialPrintLayout, edits: { 0: { 1: { rotation: 400 } } } }), null);
const sourceWithRotation = await PDFDocument.create();
const sourcePage = sourceWithRotation.addPage([500, 720]);
const { degrees, decodePDFRawStream, PDFRawStream } = await import("pdf-lib");
sourcePage.setRotation(degrees(90));
sourcePage.drawRectangle({ x: 25, y: 30, width: 200, height: 400 });
const rotated = await PDFDocument.load(await renderPrintLayout(
  await sourceWithRotation.save(), "pdf", "1", initialPrintLayout,
));
function transforms(document: typeof rotated, index: number) {
  const contents = document.getPage(index).node.Contents();
  const streamRef = contents && "get" in contents ? contents.get(0) : contents;
  const stream = document.context.lookup(streamRef);
  assert.ok(stream instanceof PDFRawStream);
  const draw = new TextDecoder().decode(decodePDFRawStream(stream).decode());
  return draw.split("\n").filter((line) => line.endsWith(" cm"))
    .map((line) => line.split(" ").slice(0, 6).map(Number));
}
const [translate, rotate, rescale] = transforms(rotated, 0);
assert.equal(rotate[1], -1);
assert.equal(rotate[2], 1);
const sheet = rotated.getPage(0).getSize();
const renderedWidth = 720 * rescale[0];
const renderedHeight = 500 * rescale[3];
assert.ok(Math.abs(translate[4] + renderedWidth / 2 - sheet.width / 2) < 0.001);
assert.ok(Math.abs(translate[5] - renderedHeight / 2 - sheet.height / 2) < 0.001);
const layoutSubmission = crypto.randomUUID();
const layoutPath = `${uploadRoot}/${shopId}/${buyer.uid}/${layoutSubmission}/layout.pdf`;
await uploadBytes(ref(buyerClient.storage, layoutPath), content, { contentType: "application/pdf" });
const { orderId: layoutOrderId } = await result(await create.POST(request(buyerToken, {
  ...input, submissionId: layoutSubmission, files: [{ name: "layout.pdf", path: layoutPath, pageRange: "1, 3" }],
})));
await result(await layoutRoute.POST(request(strangerToken, { orderId: layoutOrderId, index: 0, layout })), 403);
const sourceRequest = { orderId: layoutOrderId, index: 0, mode: "source" };
await result(await layoutRoute.POST(request(strangerToken, sourceRequest)), 403);
const layoutSource = await layoutRoute.POST(request(ownerToken, sourceRequest));
assert.equal(layoutSource.status, 200);
assert.equal(layoutSource.headers.get("Cache-Control"), "private, no-store");
assert.equal(decodeURIComponent(layoutSource.headers.get("X-PaperFlow-Page-Range") ?? ""), "1, 3");
assert.deepEqual(new Uint8Array(await layoutSource.arrayBuffer()), content);
const layoutPreview = await layoutRoute.POST(request(ownerToken, { orderId: layoutOrderId, index: 0, layout }));
assert.equal(layoutPreview.status, 200);
const previewPdf = await PDFDocument.load(await layoutPreview.arrayBuffer());
assert.equal(previewPdf.getPageCount(), 1);
assert.equal(Math.round(previewPdf.getPage(0).getWidth()), 842);
await result(await print.POST(request(ownerToken, { orderId: layoutOrderId, printer, layout, colorType: "sepia" })), 400);
const layoutJob = await result(await print.POST(request(ownerToken, { orderId: layoutOrderId, printer, layout, colorType: "color" })));
assert.equal(layoutJob.options.colorType, "color");
assert.equal((await getDoc(doc(buyerClient.db, collections.orders, layoutOrderId))).get("color"), "bw");
assert.deepEqual(
  { size: layoutJob.options.size, units: layoutJob.options.units,
    orientation: layoutJob.options.orientation, scaleContent: layoutJob.options.scaleContent },
  layoutPrintOptions(layout),
);
assert.equal(layoutJob.data[0].options, undefined);
const layoutUrl = new URL(layoutJob.data[0].data);
await result(await layoutRoute.GET(new Request(layoutUrl)), 404);
const layoutPayload = JSON.stringify({ call: "print", params: {
  printer: { name: printer }, options: { ...qzDefaults, ...layoutJob.options }, data: layoutJob.data,
}, timestamp: Date.now() });
const layoutSignature = await sign.POST(request(ownerToken, { shopId, payload: layoutPayload, attemptId: layoutJob.id }));
assert.equal(layoutSignature.status, 200);
const prepared = await layoutRoute.GET(new Request(layoutUrl));
assert.equal(prepared.status, 200);
const preparedPdf = await PDFDocument.load(await prepared.arrayBuffer());
assert.equal(preparedPdf.getPageCount(), 2);
assert.equal(Math.round(preparedPdf.getPage(0).getWidth()), 842);
const uneditedPdf = await PDFDocument.load(await renderPrintLayout(content, "pdf", "1,3", { ...initialPrintLayout, orientation }));
assert.deepEqual(transforms(preparedPdf, 0), transforms(uneditedPdf, 0));
const [placement, , stretch] = transforms(preparedPdf, 1);
const sourceSize = (await PDFDocument.load(content)).getPage(2).getSize();
const editedSheet = preparedPdf.getPage(1).getSize();
const printableWidth = editedSheet.width - 2 * margin, printableHeight = editedSheet.height - 2 * margin;
assert.ok(Math.abs(placement[4] - (margin + frame.x * printableWidth)) < 0.001);
assert.ok(Math.abs(placement[5] - (margin + (1 - frame.y - frame.height) * printableHeight)) < 0.001);
assert.ok(Math.abs(stretch[0] * sourceSize.width * crop.width - frame.width * printableWidth) < 0.001);
assert.ok(Math.abs(stretch[3] * sourceSize.height * crop.height - frame.height * printableHeight) < 0.001);
const [originalFile] = await adminStorage.bucket().file(layoutPath).download();
assert.equal((await PDFDocument.load(originalFile)).getPageCount(), 3);
await result(await print.PATCH(request(ownerToken, {
  orderId: layoutOrderId, attemptId: layoutJob.id, submitted: 1, acknowledgement: "sent",
}, "PATCH")));
await result(await layoutRoute.GET(new Request(layoutUrl)), 404);
const removalSubmission = crypto.randomUUID();
const removalFiles = ["first.pdf", "second.pdf"].map((name, index) => ({
  name, path: `${uploadRoot}/${shopId}/${buyer.uid}/${removalSubmission}/${name}`,
  pageRange: index === 0 ? "2" : "1,3",
}));
await Promise.all(removalFiles.map((file) => uploadBytes(ref(buyerClient.storage, file.path), content, { contentType: "application/pdf" })));
const { orderId: removalOrderId } = await result(await create.POST(request(buyerToken, {
  ...input, color: "color", submissionId: removalSubmission, files: removalFiles,
})));
const removed = { removed: true } as const;
const pastedFrame = { x: 0.2, y: 0.5, width: 0.3, height: 0.4 };
const crossFileCopy = { file: 0, page: 2, crop, frame: pastedFrame, rotation: -90 };
const sameFileCopy = { file: 1, page: 3, crop, frame: pastedFrame };
const removalLayout = {
  ...initialPrintLayout, edits: { 0: { 2: removed }, 1: { 1: removed, 3: {
    crop, frame, rotation: 30, copies: [crossFileCopy, sameFileCopy],
  } } },
};
assert.deepEqual(parsePrintLayout(removalLayout), removalLayout);
assert.equal(parsePrintLayout({ ...initialPrintLayout, edits: { 0: { 1: { removed: "true" } } } }), null);
await result(await print.POST(request(ownerToken, { orderId: removalOrderId, printer, layout: {
  ...removalLayout, edits: { 0: { 2: removed }, 1: { 1: removed, 3: removed } },
} })), 422);
const removalJob = await result(await print.POST(request(ownerToken, {
  orderId: removalOrderId, printer, layout: removalLayout, colorType: "grayscale",
})));
assert.equal(removalJob.options.colorType, "grayscale");
assert.equal(removalJob.data.length, 1);
const removalUrl = new URL(removalJob.data[0].data);
await result(await layoutRoute.GET(new Request(removalUrl)), 404);
const removalSignature = await sign.POST(request(ownerToken, { shopId, attemptId: removalJob.id,
  payload: JSON.stringify({ call: "print", params: { printer: { name: printer },
    options: { ...qzDefaults, ...removalJob.options }, data: removalJob.data }, timestamp: Date.now() }),
}));
assert.equal(removalSignature.status, 200);
const remaining = await layoutRoute.GET(new Request(removalUrl));
assert.equal(remaining.status, 200);
const remainingPdf = await PDFDocument.load(await remaining.arrayBuffer());
assert.equal(remainingPdf.getPageCount(), 1);
const drawn = transforms(remainingPdf, 0);
const [rotationMatrix, localOrigin, , localScale] = drawn;
assert.equal(drawn.length, 14);
assert.ok(drawn[5][1] > 0 && drawn[5][2] < 0);
const remainingSheet = remainingPdf.getPage(0).getSize();
const croppedWidth = sourceSize.width * crop.width, croppedHeight = sourceSize.height * crop.height;
const targetWidth = (remainingSheet.width - 2 * margin) * frame.width;
const targetHeight = (remainingSheet.height - 2 * margin) * frame.height;
assert.ok(rotationMatrix[1] < 0 && rotationMatrix[2] > 0);
assert.ok(Math.abs(rotationMatrix[2] / rotationMatrix[0] - Math.tan(Math.PI / 6)) < 0.001);
assert.ok(Math.abs(rotationMatrix[4] - (margin + (remainingSheet.width - 2 * margin) * (frame.x + frame.width / 2))) < 0.001);
assert.ok(Math.abs(rotationMatrix[5] - (margin + (remainingSheet.height - 2 * margin) * (1 - frame.y - frame.height / 2))) < 0.001);
assert.ok(Math.abs(rotationMatrix[0] * croppedWidth + rotationMatrix[2] * croppedHeight - targetWidth) < 0.001);
assert.ok(Math.abs(-rotationMatrix[1] * croppedWidth + rotationMatrix[3] * croppedHeight - targetHeight) < 0.001);
assert.ok(Math.abs(localOrigin[4] + croppedWidth / 2) < 0.001);
assert.ok(Math.abs(localOrigin[5] + croppedHeight / 2) < 0.001);
assert.deepEqual(localScale.slice(0, 4), [1, 0, 0, 1]);
assert.ok(Math.abs(drawn[10][4] - (margin + (remainingSheet.width - 2 * margin) * pastedFrame.x)) < 0.001);

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/0VwAAAAASUVORK5CYII=", "base64");
const rotatedImage = await PDFDocument.load(await renderPrintLayout(png, "image", "", {
  ...initialPrintLayout, edits: { 0: { 1: { rotation: -90 } } },
}));
const [imageRotation] = transforms(rotatedImage, 0);
assert.ok(Math.abs(imageRotation[0]) < 0.001 && Math.abs(imageRotation[3]) < 0.001);
assert.ok(imageRotation[1] > 0 && imageRotation[2] < 0);
const [removalOriginal] = await adminStorage.bucket().file(removalFiles[1].path).download();
assert.deepEqual(new Uint8Array(removalOriginal), content);
const { cleanPersonMask, personMaskSize, packPersonMask, packHdMask, unpackPersonMask, hdMaskSize } = await import("../src/lib/person-mask");
const { makePersonCutout } = await import("../src/lib/print-person-cutout");
const { default: sharp } = await import("sharp");
const { PDFName } = await import("pdf-lib");
const personAlpha = Uint8Array.from({ length: personMaskSize ** 2 }, (_, pixel) => pixel % personMaskSize < personMaskSize / 2 ? 255 : 0);
const backgroundMask = packPersonMask(personAlpha);
const cutoutLayout = { ...initialPrintLayout, backgroundMasks: { 0: backgroundMask } };
const smallMask = new Uint8Array(100);
for (let y = 3; y <= 7; y++) for (let x = 3; x <= 7; x++) smallMask[y * 10 + x] = 255;
smallMask[0] = smallMask[1] = 255;
const cleanedSample = cleanPersonMask(smallMask, 10);
assert.equal(cleanedSample[0], 0);
assert.equal(cleanedSample[55], 255);
assert.ok(cleanedSample[33] < cleanedSample[55]);
assert.ok(parsePrintLayout({ ...initialPrintLayout, backgroundMasks: { 0: packPersonMask(new Uint8Array(128 ** 2)) } }));
assert.deepEqual(parsePrintLayout(cutoutLayout), cutoutLayout);
assert.equal(parsePrintLayout({ ...initialPrintLayout, backgroundMasks: { 0: "invalid" } }), null);
const testPhoto = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#d88c61" } }).jpeg().toBuffer();
const cutout = await makePersonCutout(testPhoto, backgroundMask);
assert.equal(cutout.width, 64);
assert.equal(cutout.height, 48);
const { data: rgba, info: cutoutInfo } = await sharp(cutout.png).raw().toBuffer({ resolveWithObject: true });
assert.equal(cutoutInfo.channels, 4);
assert.equal(rgba[3], 255);
assert.equal(rgba[4 * 63 + 3], 0);
const hdAlpha = Uint8Array.from({ length: hdMaskSize ** 2 }, (_, pixel) => pixel % hdMaskSize < hdMaskSize / 2 ? 255 : 0);
hdAlpha[hdMaskSize / 2] = 127;
const hdMask = packHdMask(hdAlpha);
assert.deepEqual(unpackPersonMask(hdMask), hdAlpha);
const replacedLayout = { ...initialPrintLayout, backgroundMasks: { 0: hdMask }, photoBackgrounds: { 0: "#cce7ff" } };
assert.deepEqual(parsePrintLayout(replacedLayout), replacedLayout);
assert.equal(parsePrintLayout({ ...initialPrintLayout, photoBackgrounds: { 0: "#cce7ff" } }), null);
const tallPhoto = await sharp({ create: { width: 128, height: 4000, channels: 3, background: "#d88c61" } }).jpeg().toBuffer();
const replacement = await makePersonCutout(tallPhoto, hdMask, "#cce7ff");
assert.equal(replacement.height, 4000);
const replacementPixels = await sharp(replacement.png).raw().toBuffer({ resolveWithObject: true });
assert.equal(replacementPixels.info.height, 4000);
assert.deepEqual([...replacementPixels.data.subarray(3 * 127, 3 * 128)], [204, 231, 255]);
const exifPhoto = await sharp(testPhoto).withMetadata({ orientation: 6 }).jpeg().toBuffer();
const orientedCutout = await makePersonCutout(exifPhoto, hdMask);
assert.deepEqual([orientedCutout.width, orientedCutout.height], [48, 64]);
const customJpeg = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#843c9a" } }).jpeg().toBuffer();
const customBackground = "data:image/jpeg;base64," + customJpeg.toString("base64");
const customLayout = { ...replacedLayout, photoBackgrounds: { 0: customBackground } };
assert.deepEqual(parsePrintLayout(customLayout), customLayout);
const customCutout = await makePersonCutout(testPhoto, hdMask, customBackground);
const customPixels = await sharp(customCutout.png).raw().toBuffer({ resolveWithObject: true });
const customColor = customPixels.data.subarray(customPixels.info.channels * 63, customPixels.info.channels * 64);
assert.ok(customColor[0] > 120 && customColor[1] < 70 && customColor[2] > 145);
const cutoutPdf = await PDFDocument.load(await renderPrintLayout(testPhoto, "image", "", cutoutLayout));
assert.equal(cutoutPdf.getPageCount(), 1);
assert.ok(cutoutPdf.context.enumerateIndirectObjects().some(([, object]) =>
  object instanceof PDFRawStream && object.dict.has(PDFName.of("SMask"))));
const whatsappPhoneId = "123456789";
const whatsappSecret = "test-app-secret";
Object.assign(process.env, {
  PAPERFLOW_WHATSAPP_SHOP_ID: shopId,
  PAPERFLOW_WHATSAPP_PHONE_ID: whatsappPhoneId,
  PAPERFLOW_WHATSAPP_APP_SECRET: whatsappSecret,
  PAPERFLOW_WHATSAPP_VERIFY_TOKEN: "test-verification-token",
  PAPERFLOW_WHATSAPP_ACCESS_TOKEN: "test-access-token",
  PAPERFLOW_WHATSAPP_META_APP_ID: "1111",
  PAPERFLOW_WHATSAPP_SIGNUP_CONFIG_ID: "2222",
  PAPERFLOW_WHATSAPP_TOKEN_KEY: "a1".repeat(32),
});
const webhook = await import("../src/app/api/whatsapp/webhook/route");
const whatsapp = await import("../src/app/api/whatsapp/inbox/route");
const whatsappConnect = await import("../src/app/api/whatsapp/connect/route");
const livePhoneId = "56789";
const liveWabaId = "98765";
const liveAccessToken = "separate-shop-token";
const verifyUrl = "http://localhost/api/whatsapp/webhook?hub.mode=subscribe&hub.challenge=123456";
assert.equal(await webhook.GET(new Request(`${verifyUrl}&hub.verify_token=test-verification-token`)).text(), "123456");
assert.equal(webhook.GET(new Request(`${verifyUrl}&hub.verify_token=wrong`)).status, 403);
const webhookRequest = (phoneId: string, type: "document" | "image", media: object, signature?: string, wabaId = liveWabaId) => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: wabaId, changes: [{ field: "messages", value: {
    metadata: { phone_number_id: phoneId }, contacts: [{ wa_id: "911234567890", profile: { name: "Test customer" } }],
    messages: [{ id: `wamid.${id}.${JSON.stringify(media)}`, from: "911234567890", type, [type]: media }],
  } }] }] });
  const digest = createHmac("sha256", whatsappSecret).update(body).digest("hex");
  return new Request("http://localhost/api/whatsapp/webhook", { method: "POST", body,
    headers: { "x-hub-signature-256": signature ?? `sha256=${digest}` } });
};
const originalFetch = globalThis.fetch;
let mediaDownloads = 0;
const syncRequests: string[] = [];
globalThis.fetch = async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === "graph.facebook.com") {
    const auth = new Headers(init?.headers).get("authorization");
    const asset = url.pathname.split("/").at(-1);
    if (asset === "access_token") {
      assert.equal(url.searchParams.get("client_secret"), whatsappSecret);
      return Response.json({ access_token: liveAccessToken });
    }
    if (asset === "phone_numbers" || asset === "subscribed_apps" || asset === livePhoneId || asset === "smb_app_data") {
      assert.equal(auth, "Bearer " + liveAccessToken);
      if (asset === "phone_numbers") return Response.json({ data: [{ id: livePhoneId }] });
      if (asset === livePhoneId) return Response.json({ display_phone_number: "+91 55555 01111", platform_type: "CLOUD_API", is_on_biz_app: true });
      if (asset === "smb_app_data") {
        const { sync_type } = JSON.parse(String(init?.body));
        syncRequests.push(sync_type);
        return Response.json({ request_id: sync_type + "_id" });
      }
      assert.equal(init?.method, "POST");
      return Response.json({ success: true });
    }
    const receivingPhone = url.searchParams.get("phone_number_id");
    if (receivingPhone === livePhoneId) assert.equal(auth, "Bearer " + liveAccessToken);
    else {
      assert.equal(receivingPhone, whatsappPhoneId);
      assert.equal(auth, "Bearer test-access-token");
    }
    const image = url.pathname.endsWith("/222");
    return Response.json({ url: `https://lookaside.fbsbx.com/${image ? "image" : "pdf"}`,
      mime_type: image ? "image/jpeg" : "application/pdf", file_size: image ? testPhoto.length : content.length });
  }
  if (url.hostname === "lookaside.fbsbx.com") {
    mediaDownloads++;
    return new Response(Uint8Array.from(url.pathname === "/image" ? testPhoto : content));
  }
  return originalFetch(input, init);
};

try {
  const attachment = { id: "111", mime_type: "application/pdf", filename: "admit.pdf", caption: "Two copies" };
  assert.equal((await webhook.POST(webhookRequest(whatsappPhoneId, "document", attachment, "bad signature"))).status, 403);
  assert.equal((await webhook.POST(webhookRequest("999", "document", attachment))).status, 200);
  assert.equal(mediaDownloads, 0);
  assert.equal((await webhook.POST(webhookRequest(whatsappPhoneId, "document", attachment))).status, 200);
  assert.equal((await webhook.POST(webhookRequest(whatsappPhoneId, "document", attachment))).status, 200);
  assert.equal(mediaDownloads, 1);
  const inboxPath = [collections.whatsappInbox, shopId, collections.whatsappAttachments] as const;
  const inboxQuery = collection(ownerClient.db, ...inboxPath);
  const [item] = (await getDocs(inboxQuery)).docs;
  assert.equal(item.get("caption"), "Two copies");
  assert.equal(item.get("totalPages"), 3);
  await assert.rejects(getDocs(collection(strangerClient.db, ...inboxPath)));
  await assert.rejects(updateDoc(item.ref, { totalPages: 1000 }));
  const preview = { shopId, id: item.id, action: "preview" };
  await result(await whatsapp.POST(request(strangerToken, preview)), 403);
  const previewResponse = await whatsapp.POST(request(ownerToken, preview));
  assert.equal(previewResponse.headers.get("content-type"), "application/pdf");
  assert.deepEqual(new Uint8Array(await previewResponse.arrayBuffer()), content);

  const convert = { shopId, id: item.id, action: "create-order", copies: 2, color: "bw", sides: "duplex", pageRange: "1, 3" };
  await result(await whatsapp.POST(request(strangerToken, convert)), 403);
  await result(await whatsapp.POST(request(ownerToken, { ...convert, pageRange: "4" })), 400);
  const conversions = await Promise.all([1, 2].map(async () => result(await whatsapp.POST(request(ownerToken, convert)))));
  assert.equal(conversions[0].orderId, conversions[1].orderId);
  assert.equal(conversions[0].amount, 8);
  const converted = await getDoc(doc(ownerClient.db, collections.orders, conversions[0].orderId));
  assert.equal(converted.get("source"), "whatsapp");
  assert.equal(converted.get("notes"), "Two copies");
  const convertedJob = await result(await print.POST(request(ownerToken, { orderId: converted.id, printer })));
  assert.equal(convertedJob.options.copies, 2);
  assert.equal(convertedJob.options.duplex, "long-edge");
  assert.deepEqual(convertedJob.data[0].options, { pageRanges: "1, 3" });
  const convertedAttachment = await getDoc(item.ref);
  assert.equal(convertedAttachment.get("status"), "converted");
  assert.equal(convertedAttachment.get("sender"), item.get("sender"));
  assert.equal(convertedAttachment.get("name"), "admit.pdf");
  assert.equal(convertedAttachment.get("ticketNumber"), conversions[0].ticketNumber);
  assert.ok(convertedAttachment.get("receivedAt"));
  assert.equal(convertedAttachment.get("path"), undefined);

  assert.equal((await webhook.POST(webhookRequest(whatsappPhoneId, "image", { id: "222", mime_type: "image/jpeg" }))).status, 200);
  const photo = (await getDocs(inboxQuery)).docs.find((entry) => entry.get("format") === "image")!;
  assert.equal(photo.get("totalPages"), 1);
  const photoPath = photo.get("path");
  const discard = { shopId, id: photo.id, action: "discard" };
  await result(await whatsapp.POST(request(ownerToken, discard)));
  await result(await whatsapp.POST(request(ownerToken, discard)));
  assert.equal((await adminStorage.bucket().file(photoPath).exists())[0], false);
  assert.equal((await getDoc(photo.ref)).get("status"), "discarded");

  assert.equal((await webhook.POST(webhookRequest(whatsappPhoneId, "document", { id: "333", mime_type: "application/zip" }))).status, 200);
  const unsupported = (await getDocs(inboxQuery)).docs.find((entry) => entry.get("status") === "unsupported");
  assert.match(unsupported?.get("error"), /resend/);
  assert.equal(mediaDownloads, 2);

  const secondClient = client("second-shop");
  const { user: secondOwner } = await createUserWithEmailAndPassword(secondClient.auth, "second-" + id + "@example.test", "test-owner-password");
  const secondToken = await secondOwner.getIdToken();
  await setDoc(doc(secondClient.db, collections.shops, secondOwner.uid), {
    name: "Second shop", ownerUid: secondOwner.uid, ownerEmail: secondOwner.email,
    isOpen: true, rateBw: 2, rateColor: 10, duplexDiscount: 0.15,
  });
  const connect = { shopId: secondOwner.uid, code: "mock-meta-code", wabaId: liveWabaId };
  await result(await whatsappConnect.POST(request(ownerToken, connect)), 403);
  await result(await whatsappConnect.POST(request(secondToken, { ...connect, phoneId: "999" })), 422);
  await result(await whatsappConnect.POST(request(secondToken, connect)));
  await result(await whatsappConnect.POST(request(secondToken, connect)));
  assert.deepEqual(syncRequests, ["smb_app_state_sync", "history"]);
  await result(await whatsappConnect.POST(request(ownerToken, { ...connect, shopId })), 409);
  const credential = await adminDb.collection(collections.whatsappNumbers).doc(livePhoneId).get();
  assert.notEqual(credential.get("token"), liveAccessToken);
  await assert.rejects(getDoc(doc(secondClient.db, collections.whatsappNumbers, livePhoneId)));

  assert.equal((await webhook.POST(webhookRequest(livePhoneId, "document", attachment, undefined, "999"))).status, 200);
  assert.equal(mediaDownloads, 2);
  assert.equal((await webhook.POST(webhookRequest(livePhoneId, "document", attachment))).status, 200);
  assert.equal(mediaDownloads, 3);
  const secondInbox = [collections.whatsappInbox, secondOwner.uid, collections.whatsappAttachments] as const;
  assert.equal((await getDocs(collection(secondClient.db, ...secondInbox))).size, 1);
  await assert.rejects(getDocs(collection(ownerClient.db, ...secondInbox)));
} finally {
  globalThis.fetch = originalFetch;
}

Object.assign(process.env, {
  PAPERFLOW_RAZORPAY_SHOP_ID: shopId,
  PAPERFLOW_RAZORPAY_KEY_ID: "rzp_test_paperflow",
  PAPERFLOW_RAZORPAY_KEY_SECRET: "checkout-test-secret",
  PAPERFLOW_RAZORPAY_WEBHOOK_SECRET: "webhook-test-secret",
});
const checkoutRoute = await import("../src/app/api/payments/checkout/route");
const paymentWebhook = await import("../src/app/api/payments/webhook/route");
const paidSubmission = crypto.randomUUID();
const sourcePath = uploadRoot + "/" + shopId + "/" + buyer.uid + "/" + paidSubmission + "/online.pdf";
await uploadBytes(ref(buyerClient.storage, sourcePath), content, { contentType: "application/pdf" });
const counterRef = adminDb.collection(collections.counters).doc(`shop_${shopId}`);
const beforePayment = (await counterRef.get()).get("current");
const onlineInput = {
  ...input, submissionId: paidSubmission, copies: 1, online: true, files: [{ name: "online.pdf", path: sourcePath }],
  layout: { paper: "A5", orientation: "landscape", scale: "fit", edits: { 0: { 2: { removed: true } } } },
};
const onlineOrder = await result(await create.POST(request(buyerToken, onlineInput)));
assert.equal(onlineOrder.paymentMode, "online");
assert.equal(onlineOrder.amount, 4);
assert.equal(onlineOrder.pendingPayment, true);
assert.equal(onlineOrder.ticketNumber, undefined);
assert.deepEqual(await result(await create.POST(request(buyerToken, onlineInput))), onlineOrder);
const onlineDoc = doc(ownerClient.db, collections.orders, onlineOrder.orderId);
const onlineRef = adminDb.collection(collections.orders).doc(onlineOrder.orderId);
const draftRef = adminDb.collection(collections.printPayments).doc(onlineOrder.orderId);
assert.equal((await onlineRef.get()).exists, false);
assert.equal((await counterRef.get()).get("current"), beforePayment);
const printReadyPath = (await draftRef.get()).get("draft.files")[0].path;
const [editedPdf] = await adminStorage.bucket().file(printReadyPath).download();
assert.equal((await PDFDocument.load(editedPdf)).getPageCount(), 2);
await assert.rejects(updateDoc(onlineDoc, { paymentStatus: "paid_offline" }));
const paidPrintRequest = { orderId: onlineOrder.orderId, printer, automatic: true };
await result(await print.POST(request(ownerToken, paidPrintRequest)), 404);
await result(await checkoutRoute.POST(request(strangerToken, { orderId: onlineOrder.orderId })), 404);

function capturedPayment(amount: number, signed = true) {
  const body = JSON.stringify({ event: "payment.captured", payload: { payment: {
    entity: { id: "pay_TestCapture", order_id: "order_TestCapture", amount, currency: "INR", status: "captured" },
  } } });
  return new Request("http://localhost/api/payments/webhook", { method: "POST", body, headers: {
    "x-razorpay-signature": signed ? createHmac("sha256", "webhook-test-secret").update(body).digest("hex") : "0".repeat(64),
  } });
}

let providerCreates = 0;
let providerPaymentStatus = "authorized";
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== "api.razorpay.com") return originalFetch(input, init);
  assert.equal(new Headers(init?.headers).get("authorization"), "Basic " + Buffer.from("rzp_test_paperflow:checkout-test-secret").toString("base64"));
  if (url.pathname === "/v1/orders/order_TestCapture/payments") {
    return Response.json({ items: [{ id: "pay_TestCapture", order_id: "order_TestCapture",
      amount: 400, currency: "INR", status: providerPaymentStatus }] });
  }
  assert.equal(url.pathname, "/v1/orders");
  const body = JSON.parse(String(init?.body));
  assert.equal(body.amount, 400);
  assert.equal(body.currency, "INR");
  providerCreates++;
  return Response.json({ id: "order_TestCapture", amount: 400, currency: "INR" });
};
try {
  const paymentInput = { orderId: onlineOrder.orderId };
  assert.equal((await result(await checkoutRoute.POST(request(buyerToken, paymentInput)))).providerOrderId, "order_TestCapture");
  await result(await checkoutRoute.POST(request(buyerToken, paymentInput)));
  assert.equal(providerCreates, 1);
  const checkPayment = { ...paymentInput, action: "status" };
  assert.equal((await result(await checkoutRoute.POST(request(buyerToken, checkPayment)))).paid, false);
  await result(await checkoutRoute.POST(request(buyerToken, { ...paymentInput, action: "verify", payment: {
    razorpay_order_id: "order_TestCapture", razorpay_payment_id: "pay_TestCapture", razorpay_signature: "0".repeat(64),
  } })), 400);
  assert.equal((await paymentWebhook.POST(capturedPayment(400, false))).status, 401);
  assert.equal((await paymentWebhook.POST(capturedPayment(401))).status, 409);
  assert.equal((await onlineRef.get()).exists, false);
  assert.equal((await counterRef.get()).get("current"), beforePayment);
  await result(await print.POST(request(ownerToken, paidPrintRequest)), 404);
  providerPaymentStatus = "captured";
  const [verified, webhook] = await Promise.all([
    checkoutRoute.POST(request(buyerToken, checkPayment)),
    paymentWebhook.POST(capturedPayment(400)),
  ]);
  assert.equal((await result(verified)).paid, true);
  assert.equal(webhook.status, 204);
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal((await paymentWebhook.POST(capturedPayment(400))).status, 204);
assert.equal((await paymentWebhook.POST(capturedPayment(400))).status, 204);
const paidOrder = await getDoc(onlineDoc);
assert.equal(paidOrder.get("paymentStatus"), "paid_online");
assert.equal(paidOrder.get("ticketNumber"), `TX-${beforePayment + 1}`);
assert.equal((await counterRef.get()).get("current"), beforePayment + 1);
assert.equal((await draftRef.get()).get("draft"), undefined);
assert.equal((await result(await create.POST(request(buyerToken, onlineInput)))).ticketNumber, paidOrder.get("ticketNumber"));
await result(await print.POST(request(ownerToken, { ...paidPrintRequest, colorType: "color" })), 409);
const paidAttempts = await Promise.all([1, 2].map(() => print.POST(request(ownerToken, paidPrintRequest))));
assert.deepEqual(paidAttempts.map((attempt) => attempt.status).sort(), [200, 409]);
const paidJob = await result(paidAttempts.find((attempt) => attempt.ok)!);
assert.equal(paidJob.options.orientation, "landscape");
assert.deepEqual(paidJob.options.size, { width: 148, height: 210 });
assert.equal(paidJob.options.colorType, "grayscale");
const paidPayload = JSON.stringify({ call: "print", params: { printer: { name: printer },
  options: { ...qzDefaults, ...paidJob.options }, data: paidJob.data }, timestamp: Date.now() });
assert.equal((await sign.POST(request(ownerToken, { shopId, payload: paidPayload, attemptId: paidJob.id }))).status, 200);
await result(await print.PATCH(request(ownerToken, {
  orderId: onlineOrder.orderId, attemptId: paidJob.id, submitted: 1, acknowledgement: "sent",
}, "PATCH")));
await result(await ready.POST(request(ownerToken, { orderId: onlineOrder.orderId, confirmed: true })));
await result(await cleanup.POST(request(ownerToken, { orderId: onlineOrder.orderId })));
for (const path of [sourcePath, printReadyPath]) assert.equal((await adminStorage.bucket().file(path).exists())[0], false);

console.log("PaperFlow emulator smoke test passed, including payment verification, paid layout pricing and duplicate print prevention.");


Object.assign(process.env, {
  PAPERFLOW_RAZORPAY_ROUTE_ENABLED: "true",
  PAPERFLOW_RAZORPAY_ROUTE_FEE_BPS: "25",
  PAPERFLOW_RAZORPAY_KEY_ID: "rzp_live_mock",
  PAPERFLOW_RAZORPAY_KEY_SECRET: "route-test-secret",
});
const ownerPayout = await import("../src/app/api/payouts/route");
const adminPayout = await import("../src/app/api/admin/payouts/route");
const routeAccount = "acc_TestRoute";
const routeProduct = "acc_prd_TestRoute";
const liveOrder = adminDb.collection(collections.orders).doc("payout_test_live");
await liveOrder.set({ shopId, customerUid: buyer.uid, paymentMode: "online", paymentStatus: "paid_online", amount: 100, status: "completed" });
await adminDb.collection(collections.printPayments).doc(liveOrder.id).set({
  paymentId: "pay_LivePayout", providerOrderId: "order_LivePayout", amount: 10_000, shopId, providerMode: "live",
});
await adminDb.collection(collections.admins).doc(owner.uid).set({ role: "super_admin" });
const transferByKey = new Map<string, object>();
let transferCalls = 0;
let dropTransferResponse = true;
let settled = false;
let refund = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== "api.razorpay.com") return originalFetch(input, init);
  assert.equal(new Headers(init?.headers).get("authorization"), "Basic " + Buffer.from("rzp_live_mock:route-test-secret").toString("base64"));
  if (url.pathname === "/v2/accounts/" + routeAccount) return Response.json({ id: routeAccount, type: "route", legal_business_name: "Test shop" });
  if (url.pathname === "/v2/accounts/" + routeAccount + "/products/" + routeProduct) return Response.json({ id: routeProduct, product_name: "route", activation_status: "activated", merchant_id: routeAccount });
  if (url.pathname === "/v1/payments/pay_LivePayout") return Response.json({
    id: "pay_LivePayout", order_id: "order_LivePayout", amount: 10000, currency: "INR", status: "captured", fee: 236, amount_refunded: refund,
  });
  if (url.pathname === "/v1/transfers/trf_TestRoute") return Response.json({ ...transferByKey.values().next().value, settlement_status: settled ? "settled" : "pending" });
  assert.equal(url.pathname, "/v1/transfers");
  const key = new Headers(init?.headers).get("X-Transfer-Idempotency")!;
  assert.match(key, /^[0-9a-f-]{36}$/);
  const body = JSON.parse(String(init?.body));
  assert.equal(body.account, routeAccount);
  assert.equal(body.amount, 9000);
  if (!transferByKey.has(key)) {
    transferCalls++;
    transferByKey.set(key, { id: "trf_TestRoute", status: "processed", settlement_status: "pending", recipient: routeAccount, currency: "INR", amount: body.amount });
  }
  if (dropTransferResponse) {
    dropTransferResponse = false;
    throw new Error("Simulated lost transfer response");
  }
  return Response.json(transferByKey.get(key));
};
try {
  await result(await adminPayout.POST(request(strangerToken, { action: "list" })), 403);
  await result(await ownerPayout.POST(request(strangerToken, { action: "overview", shopId })), 403);
  await result(await adminPayout.POST(request(ownerToken, { action: "link", shopId, accountId: routeAccount, productId: routeProduct })));
  const secondaryShop = stranger.uid;
  await adminDb.collection(collections.shops).doc(secondaryShop).set({ ownerUid: stranger.uid, name: "Other shop", isOpen: true, rateBw: 2, rateColor: 10 });
  await result(await adminPayout.POST(request(ownerToken, { action: "link", shopId: secondaryShop, accountId: routeAccount, productId: routeProduct })), 409);
  const { onlineCheckoutEnabled } = await import("../src/lib/print-payments");
  assert.equal(await onlineCheckoutEnabled(secondaryShop), false);
  await adminDb.collection(collections.payoutAccounts).doc(secondaryShop).set({ accountId: "acc_OtherShop", productId: "acc_prd_OtherShop", keyId: "rzp_live_mock", reservedPaise: 0 });
  assert.equal(await onlineCheckoutEnabled(secondaryShop), true);
  const overview = () => ownerPayout.POST(request(ownerToken, { action: "overview", shopId })).then((response) => result(response));
  assert.equal((await overview()).available, 9735);
  const payoutIds = [crypto.randomUUID(), crypto.randomUUID()];
  const requestWithdrawal = (id: string, amount: number) => ownerPayout.POST(request(ownerToken, { action: "request", shopId, requestId: id, amount }));
  const competing = await Promise.all(payoutIds.map(id => requestWithdrawal(id, 6000)));
  assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
  const first = await result(competing.find(response => response.ok)!);
  const repeat = await result(await requestWithdrawal(first.id, 6000));
  assert.equal(repeat.id, first.id);
  await result(await adminPayout.POST(request(ownerToken, { action: "reject", id: first.id, reason: "Test rejection" })));
  assert.equal((await overview()).available, 9735);
  const second = await result(await requestWithdrawal(crypto.randomUUID(), 9000));
  refund = 1000;
  await result(await adminPayout.POST(request(ownerToken, { action: "approve", id: second.id })), 409);
  assert.equal(transferCalls, 0);
  refund = 0;
  await result(await adminPayout.POST(request(ownerToken, { action: "approve", id: second.id })), 500);
  assert.equal((await adminDb.collection(collections.payoutRequests).doc(second.id).get()).get("status"), "processing");
  const approval = await result(await adminPayout.POST(request(ownerToken, { action: "approve", id: second.id })));
  assert.equal(approval.status, "transferred");
  await result(await adminPayout.POST(request(ownerToken, { action: "approve", id: second.id })));
  assert.equal(transferCalls, 1);
  await result(await adminPayout.POST(request(ownerToken, { action: "reject", id: second.id, reason: "Too late" })), 409);
  settled = true;
  const updated = await result(await adminPayout.POST(request(ownerToken, { action: "refresh", id: second.id })));
  assert.equal(updated.status, "settled");
  assert.equal((await overview()).available, 734);
} finally {
  globalThis.fetch = originalFetch;
}
console.log("Route payout authorization, balance reservations, refund recheck, approval, and settlement tests passed.");

process.exit(0);
