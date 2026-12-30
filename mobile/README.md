# PaperFlow owner app

Android shop-owner app using existing Firebase accounts and PaperFlow APIs. Flutter 3.47 or compatible.

## Run

From `mobile/`, run `flutter pub get` and `flutter run`. The default API origin is `https://paperflow-dev.vercel.app`; for a private staging server, pass `--dart-define=PAPERFLOW_URL=https://your-staging-host`. Auth uses the existing public Firebase web API key and refresh tokens are stored in Android secure storage. No server credentials are embedded.

Deploy the corresponding PaperFlow server changes before testing printing from the APK. Existing Firebase rules need no additional client write permission: remote printer status, remote requests and print attempts are written by authenticated server endpoints.

## Printers

- **Shop computer:** Open the web owner dashboard on the printer PC, run QZ Tray, select and test the printer. It receives mobile print requests and optionally auto-prints captured online orders. This supports the Canon G2010 through its Windows driver.
- **Network printer:** Enter a local `ipp://` or `ipps://` printer URL. The printer must accept PDF and the IPP attributes for copies, sides, color, and media. Use Test print. Android automatic mode runs a connected-device foreground service with a persistent notification. Turning it off or signing out stops the service. Android force-stop or loss of power/network interrupts automatic printing; the server retains attempts to prevent automatic duplicate retries.

Manual layout editing is available for unpaid/manual orders with paper choice, orientation, scaling, rotation, page removal and trim. Paid orders use their purchased layout. Confirm actual output before marking an order ready. If a job result is uncertain, check the printer before reprinting.

## Verification

Run `flutter analyze`, `flutter test`, and `flutter build apk --debug`. The debug APK is for internal testing. Use a properly signed release build for distribution. Test on a physical Android phone and each printer model before unattended use.

## USB OTG printing

Select **Printer > USB OTG printer > Find USB printers**. Connect the powered printer by USB OTG, grant access and select a detected printer. Direct USB supports explicit PCL5 monochrome simplex or PDF/PJL simplex devices. Unsupported models (including the Canon G2010 without a driver) display their USB device ID and require a compatible driver. USB duplex and other unsupported settings remain queued for manual handling. Test the actual printer before enabling automatic printing. Regrant access if Android revokes permission after disconnecting.
