import 'dart:async';
import 'dart:ui';

import 'package:flutter_foreground_task/flutter_foreground_task.dart';

import 'api.dart';
import 'local_printer.dart';

void initializePrintWorker() {
  FlutterForegroundTask.initCommunicationPort();
  FlutterForegroundTask.init(
    androidNotificationOptions: AndroidNotificationOptions(
      channelId: 'paperflow_printer',
      channelName: 'Automatic printing',
      channelDescription:
          'Prints confirmed PaperFlow orders on your network printer.',
    ),
    iosNotificationOptions: const IOSNotificationOptions(
      showNotification: false,
    ),
    foregroundTaskOptions: ForegroundTaskOptions(
      eventAction: ForegroundTaskEventAction.repeat(10000),
      autoRunOnBoot: false,
      autoRunOnMyPackageReplaced: false,
      allowWakeLock: true,
      allowWifiLock: true,
    ),
  );
}

Future<void> startPrintWorker(String shopId, String printer) async {
  if (await FlutterForegroundTask.isRunningService) await stopPrintWorker();
  if (await FlutterForegroundTask.checkNotificationPermission() !=
      NotificationPermission.granted) {
    await FlutterForegroundTask.requestNotificationPermission();
  }
  await FlutterForegroundTask.saveData(key: 'printShop', value: shopId);
  await FlutterForegroundTask.saveData(key: 'printPrinter', value: printer);
  final result = await FlutterForegroundTask.startService(
    serviceId: 420,
    serviceTypes: [ForegroundServiceTypes.connectedDevice],
    notificationTitle: 'PaperFlow automatic printing',
    notificationText: 'Waiting for paid print orders',
    notificationButtons: [const NotificationButton(id: 'stop', text: 'Stop')],
    callback: printWorkerCallback,
  );
  if (result is ServiceRequestFailure) {
    throw Exception('Could not start automatic printing: ${result.error}');
  }
}

Future<void> stopPrintWorker() async {
  if (await FlutterForegroundTask.isRunningService) {
    final result = await FlutterForegroundTask.stopService();
    if (result is ServiceRequestFailure) {
      throw Exception('Could not stop automatic printing.');
    }
  }
}

@pragma('vm:entry-point')
void printWorkerCallback() {
  DartPluginRegistrant.ensureInitialized();
  FlutterForegroundTask.setTaskHandler(PrintWorker());
}

class PrintWorker extends TaskHandler {
  final api = PaperFlowApi();
  String? shopId, address;
  bool busy = false, stopping = false;
  @override
  Future<void> onStart(DateTime timestamp, TaskStarter starter) async {
    shopId = await FlutterForegroundTask.getData<String>(key: 'printShop');
    address = await FlutterForegroundTask.getData<String>(key: 'printPrinter');
    await checkOrders();
  }

  @override
  void onRepeatEvent(DateTime timestamp) => unawaited(checkOrders());
  @override
  Future<void> onDestroy(DateTime timestamp, bool isTimeout) async {
    stopping = true;
  }

  @override
  void onNotificationButtonPressed(String id) {
    if (id == 'stop') {
      stopping = true;
      unawaited(FlutterForegroundTask.stopService());
    }
  }

  Future<void> update(String text) async {
    await FlutterForegroundTask.updateService(notificationText: text);
  }

  Future<void> checkOrders() async {
    if (busy || stopping || shopId == null || address == null) return;
    busy = true;
    String? orderId, attemptId;
    var submitted = 0;
    var sent = false;
    try {
      if (!api.signedIn && !await api.restore(clearOnFailure: false)) {
        await update('Waiting for connection or sign-in');
        return;
      }
      final shops = await api.query('paperflow_shops', 'ownerUid', api.uid!);
      final shop = shops.where((shop) => shop['id'] == shopId).firstOrNull;
      if (shop == null ||
          shop['isBlocked'] == true ||
          shop['is_blocked'] == true ||
          (shop['isOpen'] ?? shop['is_open']) != true) {
        await update('Shop closed or unavailable');
        return;
      }
      final orders = await api.query('paperflow_orders', 'shopId', shopId!);
      final paid =
          orders
              .where(
                (order) =>
                    order['source'] != 'whatsapp' &&
                    order['paymentMode'] == 'online' &&
                    order['paymentStatus'] == 'paid_online' &&
                    order['status'] == 'queued' &&
                    order['printAttempt'] == null &&
                    order['remotePrint'] == null,
              )
              .toList()
            ..sort(
              (a, b) => (a['createdAt'] ?? '').toString().compareTo(
                (b['createdAt'] ?? '').toString(),
              ),
            );
      if (paid.isEmpty) {
        await update('Waiting for paid print orders');
        return;
      }
      final printer = LocalPrinter(address!);
      await printer.test();
      Json? selected;
      String? blocked;
      for (final candidate in paid) {
        try {
          await printer.validate(candidate);
          selected = candidate;
          break;
        } catch (e) {
          blocked = "${candidate['ticketNumber'] ?? 'Order'}: $e";
        }
      }
      if (selected == null) {
        await update(blocked ?? "No compatible paid orders");
        return;
      }
      if (stopping) return;
      orderId = selected['id'];
      final job = await api.post('/api/print/attempt', {
        'orderId': orderId,
        'printer': address,
        'transport': 'ipp',
        'automatic': true,
      });
      attemptId = job['id'];
      await update('Printing ${selected['ticketNumber'] ?? 'order'}');
      FlutterForegroundTask.sendDataToMain({'printing': orderId});
      for (var slot = 0; slot < (job['data'] as List).length; slot++) {
        if (stopping) {
          throw Exception('Printing stopped; check the printer queue.');
        }
        final pdf = await api.bytes('/api/print/mobile-file', {
          'orderId': orderId,
          'attemptId': attemptId,
          'slot': slot,
        });
        await printer.print(pdf, Json.from(job['options']));
        submitted++;
      }
      sent = true;
      await update('Order sent. Check the printed pages.');
    } catch (e) {
      await update('Printer or connection needs attention');
      FlutterForegroundTask.sendDataToMain({'error': e.toString()});
    } finally {
      if (attemptId != null) {
        try {
          await api.post('/api/print/attempt', {
            'orderId': orderId,
            'attemptId': attemptId,
            'submitted': submitted,
            'acknowledgement': sent ? 'sent' : 'error',
          }, method: 'PATCH');
        } catch (_) {
          await update('Check the printer queue before retrying');
        }
      }
      busy = false;
      FlutterForegroundTask.sendDataToMain({'finished': true});
    }
  }
}
