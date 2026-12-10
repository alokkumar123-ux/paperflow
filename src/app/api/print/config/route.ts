import { apiError, RequestError, requireShop, requireUser } from "@/lib/server-access";

export async function POST(request: Request) {
  try {
    const { shopId } = await request.json();
    await requireShop(await requireUser(request), shopId);
    const certificate = process.env.QZ_CERTIFICATE?.replace(/\\n/g, "\n");
    if (!certificate || !process.env.QZ_PRIVATE_KEY) {
      throw new RequestError(503, "PaperFlow silent printing has not been configured. Contact your administrator.");
    }
    return new Response(certificate, { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
