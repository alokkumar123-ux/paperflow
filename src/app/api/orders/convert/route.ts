import { PDFDocument } from "pdf-lib";
import { apiError, RequestError, requireUser } from "@/lib/server-access";

export async function POST(request: Request) {
  try {
    await requireUser(request);
    const converter = process.env.PAPERFLOW_CONVERTER_URL;
    if (!converter) throw new RequestError(503, "Export the Office document to PDF and upload the PDF.");
    if (Number(request.headers.get("content-length")) > 4_250_000) {
      throw new RequestError(413, "Office conversion supports up to 4 MB. Export larger documents to PDF.");
    }
    const file = (await request.formData()).get("file");
    if (!(file instanceof File) || !/\.(docx?|xlsx?|pptx?)$/i.test(file.name) || !file.size || file.size > 4_000_000) {
      throw new RequestError(400, "Choose a Word, Excel, or PowerPoint document up to 4 MB.");
    }
    const input = new FormData();
    input.append("files", file);
    const token = process.env.PAPERFLOW_CONVERTER_AUTHORIZATION;
    const response = await fetch(new URL("/forms/libreoffice/convert", converter), {
      method: "POST", body: input, headers: token ? { Authorization: token } : {},
      redirect: "error", signal: AbortSignal.timeout(25_000),
    }).catch(() => { throw new RequestError(502, "Office conversion is unavailable. Try exporting the file to PDF."); });
    if (!response.ok) throw new RequestError(422, "Could not convert this file. Try exporting it to PDF.");
    const reader = response.body?.getReader();
    if (!reader) throw new RequestError(502, "The converter returned no PDF.");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((bytes += value.byteLength) > 4_000_000) {
        await reader.cancel();
        throw new RequestError(413, "The converted PDF is too large. Export it to PDF on your device.");
      }
      chunks.push(value);
    }
    const pdf = Buffer.concat(chunks);
    try { await PDFDocument.load(pdf, { updateMetadata: false }); }
    catch { throw new RequestError(502, "The converter returned an invalid PDF."); }
    return new Response(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf", "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
