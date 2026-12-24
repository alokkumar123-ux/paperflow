# PaperFlow

PaperFlow is a Next.js web dashboard for shop owners and a QR upload and ticket flow for customers. QZ Tray runs on the shop PC. The owner clicks **Print** in the dashboard, then checks the output and clicks **Mark Ready**.

## Local development

1. Run `bun install --frozen-lockfile`.
2. Create `.env.local` from `.env.example`. The default public Firebase configuration is the PaperFlow web app in `bola-f035f`. The server needs Firebase Admin credentials for the same project, supplied via Application Default Credentials or `FIREBASE_SERVICE_ACCOUNT_JSON`. Keep private keys off the client and out of Git.
3. Enable Email/Password and Anonymous sign-in in Firebase. Add your production domain to Firebase Auth.
4. Run `bun run dev`. For production verification, run `bun run build` and `bun run start`.

Analytics can be enabled with `NEXT_PUBLIC_FIREBASE_ANALYTICS_ENABLED=true` after consent is configured. It is disabled by default.

The print smoke test uses the Firebase emulators and a simulated QZ WebSocket. With Java 21 and Firebase CLI installed, run `firebase emulators:start --project demo-paperflow` in one terminal and `bun run test:print` in another. The test uses the emulators exclusively.

## Firebase deployment

Firestore uses `paperflow_shops`, `paperflow_orders`, `paperflow_counters`, `paperflow_admins`, and `paperflow_print_attempts`. The protected Storage prefix is `paperflow_uploads/`.

`firestore.rules` and `storage.rules` are the standalone PaperFlow rules and the local emulator configuration. **On the shared `bola-f035f` project, merge the PaperFlow matches into the currently deployed project rules.** Preserve unrelated apps' matches and ensure their catch-all rules exclude the `paperflow_` prefix. Deploying the standalone files to the shared project would replace its rules for every app.

To migrate a known legacy PaperFlow shop, run `bun scripts/migrate-legacy.ts SHOP_ID` to preview it, then add `--apply`. It uses the existing owner's Auth account, preserves the shop and order IDs, keeps ticket numbering, copies accessible source files to protected storage, and omits stored passwords and public download URLs. It leaves legacy records and objects in place. Tickets with no original Auth UID are available to the shop and administrators. Disable the old app and retire its legacy records and download links as a separate cutover. Any previously exposed owner password must be changed.

Use `bun scripts/set-admin.ts FIREBASE_AUTH_UID` to grant a verified, existing Firebase email/password account access to the PaperFlow administrator page. The admin role is server-managed.

## Silent printing rollout

1. On the server, set `QZ_CERTIFICATE` to the contents of the QZ signing certificate and `QZ_PRIVATE_KEY` to its matching private key in PEM format. Use a QZ-issued certificate or provision an organization-managed trusted certificate on each shop PC. QZ demo certificates are intended for the PC where they were generated. Restart the app after setting the secrets.
2. On each shop PC, install its native printer driver and QZ Tray 2.2.4 or newer, then open the shop dashboard in a supported browser. Allow access to local apps if asked. Open **Printer setup**, find installed printers, run **Test print**, and save the printer. The selection is stored per shop in that browser profile.
3. Run a real order with multiple files, multiple copies, a PDF page range, grayscale, and long-edge duplex. Compare the physical output. Test the offline or paper-out behavior on the actual driver.
4. **Sent to printer** means QZ accepted all file submissions. If the result is uncertain or only some files were submitted, check the Windows queue and the pages before confirming a reprint. Mark the order ready after checking all pages.

PDF, PNG, and JPEG work directly. For Word, Excel, or PowerPoint, set `PAPERFLOW_CONVERTER_URL` to a trusted [Gotenberg](https://gotenberg.dev/docs/routes) service and, if needed, `PAPERFLOW_CONVERTER_AUTHORIZATION` to its Authorization header value. Office uploads and converted results are capped at 4 MB on this route to fit serverless request and response limits. Customers can export larger files to PDF and upload them directly to Firebase Storage.

QZ references: [signing](https://qz.io/docs/signing), [certificate provisioning](https://qz.io/docs/provisioning), and [browser local access](https://qz.io/docs/lna).

## Paid QR print orders

Customers can review their files in the print layout editor, submit the order, and pay the server-calculated total from the ticket. In live mode, **Pay** opens the selected UPI app on supported phones. When the browser cannot open an app, Razorpay presents the order’s UPI QR on its payment page. Test keys use Razorpay’s sandbox checkout. PaperFlow prepares edited pages before checkout and sends the paid print settings to QZ Tray after Razorpay confirms capture. WhatsApp orders keep their owner-managed workflow.

1. Set the shop ID and Razorpay test credentials from .env.example on a test deployment. The configured Razorpay account receives the payments for that shop. Set a webhook secret and configure the payment.captured event on the public /api/payments/webhook endpoint. Enable automatic capture in Razorpay.
2. Apply the PaperFlow Firestore rule changes. Payment records in paperflow_print_payments must remain server-only.
3. On the shop PC, test and save the physical printer, enable **Auto-print paid orders**, and keep the shop open with the dashboard and QZ Tray running. Use a trusted QZ signing certificate for unattended submission.
4. Confirm that an unpaid order stays queued, then make a Razorpay test payment and verify that exactly one job reaches the Windows print queue with the expected layout. Check the physical pages before marking the order ready. Switch to live credentials only after confirming the merchant account and the physical print test.

[Razorpay mobile UPI Intent](https://razorpay.com/docs/payments/payment-gateway/web-integration/custom/payment-methods/upi-intent-mweb/) · [Razorpay desktop UPI QR](https://razorpay.com/docs/payments/payment-gateway/web-integration/custom/payment-methods/#redirect-flow) · [Razorpay webhook verification](https://razorpay.com/docs/webhooks/validate-test/)

The owner’s **Payments** tab shows print order payment totals and history, and lets the owner confirm cash. Use **Open Razorpay** to manage the merchant account and bank settlements. PaperFlow does not keep a separate balance.

## WhatsApp Inbox

WhatsApp is paused by default. To re-enable the inbox and intake, set `NEXT_PUBLIC_PAPERFLOW_WHATSAPP_ENABLED=true` and rebuild. WhatsApp deliveries received during the pause are skipped.

Each shop owner can connect one WhatsApp Business number. PaperFlow accepts new direct PDF, JPEG, and PNG attachments and routes them to the shop that connected the receiving number. Owners review the file and caption in **WhatsApp Inbox**, confirm the print settings, and create an order. PaperFlow opens the print layout editor for that order. Printing begins when the owner clicks **Print**.

1. Create a WhatsApp Embedded Signup v4 configuration in Meta’s Facebook Login for Business settings. Add the exact PaperFlow dashboard HTTPS origin to the allowed domains and add the required OAuth settings from [Meta’s implementation guide](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation). Complete Tech Provider verification and App Review before onboarding owners outside the app team.
2. Set the Meta app ID, signup configuration ID, app secret and webhook verification token from `.env.example`. Generate `PAPERFLOW_WHATSAPP_TOKEN_KEY` with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` and save it as a deployment secret. Keep the same encryption key across redeployments that share a Firebase project so existing credentials stay readable.
3. Deploy and apply the WhatsApp Firestore and Storage rules. On a shared Firebase project, merge the PaperFlow rules into the current rules. The connections and phone-number mappings are server-only and must be excluded from any permissive wildcard rules.
4. In Meta, register `https://<paperflow-domain>/api/whatsapp/webhook` with the matching verification token and subscribe to `messages`. Also enable Meta’s [Coexistence fields](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/) for eligible WhatsApp Business app numbers. PaperFlow subscribes the app to each shop’s Meta Messaging account when the owner connects.
5. Sign in as a shop owner, open **WhatsApp Inbox**, and click **Connect WhatsApp**. Complete Meta’s prompts with an existing WhatsApp Business app number or a number already registered with the Cloud API. Keep the mobile app open while Meta synchronizes the connection. Send a PDF and a photo from another number and check that only the intended shop sees them. Use **Reconnect WhatsApp** to reauthorize the same number.

The optional test-number environment variables continue to route the Meta test number to the configured shop until that shop connects its own number. For Coexistence, PaperFlow starts Meta’s required synchronization and acknowledges its events without storing past chats or contacts. The print inbox imports new direct attachments up to 20 MB. It sends no WhatsApp replies. Converted attachments follow the normal order cleanup flow.
