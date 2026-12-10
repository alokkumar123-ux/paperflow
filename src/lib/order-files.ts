import { adminStorage } from "@/lib/firebase-admin";
import { uploadRoot } from "@/lib/collections";
import { RequestError } from "@/lib/server-access";
import type { DocumentData } from "firebase-admin/firestore";

export function orderFiles(order: DocumentData): { name: string; path: string; pageRange: string; format: "pdf" | "image" | null; size?: number; pageCount?: number; totalPages?: number }[] {
  const files = Array.isArray(order.files) && order.files.length
    ? order.files
    : order.filePath
      ? [{ name: order.fileName, path: order.filePath, pageRange: order.pageRange }]
      : [];
  return files.map((file) => ({
    name: String(file.name || "Document"),
    path: typeof file.path === "string" ? file.path : "",
    pageRange: typeof file.pageRange === "string" ? file.pageRange : "",
    ...(Number.isFinite(file.size) ? { size: file.size } : {}),
    ...(Number.isFinite(file.pageCount) ? { pageCount: file.pageCount } : {}),
    ...(Number.isFinite(file.totalPages) ? { totalPages: file.totalPages } : {}),
    format: file.format === "pdf" || /\.pdf$/i.test(file.name || file.path || "") ? "pdf"
      : /\.(jpe?g|png|webp)$/i.test(file.name || file.path || "") || file.format === "image" ? "image" : null,
  }));
}

export function shopObject(path: string, shopId: string) {
  if ((!path.startsWith(`${uploadRoot}/${shopId}/`) && !path.startsWith(`orders/${shopId}/`)) ||
      path.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) {
    throw new RequestError(409, "This order contains an invalid file reference.");
  }
  return adminStorage.bucket().file(path);
}

export async function signedFile(path: string, shopId: string, expires: number, downloadName?: string) {
  const [url] = await shopObject(path, shopId).getSignedUrl({
    version: "v4",
    action: "read",
    expires,
    ...(downloadName ? { responseDisposition: `attachment; filename="${downloadName.replace(/[^a-zA-Z0-9._ -]/g, "_")}"` } : {}),
  });
  return url;
}
