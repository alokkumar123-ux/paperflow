import { apiError, documentId, requireAdmin, RequestError } from "@/lib/server-access";
import { decidePayout, linkPayoutAccount, payoutAccounts, payoutRequests, payoutView } from "@/lib/route-payouts";
import { routeEnabled } from "@/lib/print-payments";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin(request);
    const body = await request.json();
    if (body.action === "list") {
      const [accounts, requests] = await Promise.all([payoutAccounts.get(), payoutRequests.get()]);
      return Response.json({
        enabled: routeEnabled(),
        accounts: accounts.docs.map((account) => ({ shopId: account.id, accountId: account.get("accountId"), productId: account.get("productId"), name: account.get("name") })),
        requests: requests.docs.map(payoutView).sort((a, b) => b.createdAt - a.createdAt),
      });
    }
    if (body.action === "link") {
      await linkPayoutAccount(documentId(body.shopId), body.accountId, body.productId);
      return Response.json({ success: true });
    }
    if (!["approve", "reject", "refresh"].includes(body.action)) throw new RequestError(400, "Unknown payout action.");
    return Response.json(await decidePayout(documentId(body.id), admin.uid, body.action, body.reason));
  } catch (error) {
    return apiError(error);
  }
}
