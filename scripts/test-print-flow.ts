import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createContext, runInContext } from "node:vm";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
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
const { adminStorage } = await import("../src/lib/firebase-admin");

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
console.log("PaperFlow emulator smoke test passed: roles, uploads, order pricing, settings, signed print, page removal, page rotation, pasted pages, photo cutouts, centred layouts, readiness and cleanup.");
process.exit(0);
