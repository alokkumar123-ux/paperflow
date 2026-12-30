import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:share_plus/share_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

import 'api.dart';
import 'ipp.dart';
import 'local_printer.dart';

import 'package:usb_print/usb_print.dart';

import 'print_worker.dart';

import 'package:flutter_foreground_task/flutter_foreground_task.dart';

const ink = Color(0xff191919),
    paper = Color(0xfff7f4eb),
    orange = Color(0xffe65325),
    green = Color(0xff007c60),
    line = Color(0xffdfdbd2);
String money(num value) => '₹${value.toStringAsFixed(2)}';
String errorText(Object e) => e.toString().replaceFirst('Exception: ', '');
String label(String value) => switch (value) {
  'queued' => 'Queued',
  'printing' => 'Sent to printer',
  'ready' => 'Ready',
  'completed' => 'Collected',
  'paid_online' => 'Paid online',
  'paid_offline' => 'Cash confirmed',
  'unpaid' => 'Unpaid',
  _ => value.replaceAll('_', ' '),
};
num n(dynamic value, [num fallback = 0]) => value is num ? value : fallback;
String ticket(Json order) =>
    order['ticketNumber']?.toString() ?? '#${order['ticketNum'] ?? '—'}';
List<Json> files(Json order) =>
    (order['files'] is List && (order['files'] as List).isNotEmpty)
    ? (order['files'] as List).map((e) => Json.from(e)).toList()
    : [
        {
          'name': order['fileName'] ?? 'Document',
          'pageCount': order['pageCount'] ?? 1,
        },
      ];

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  initializePrintWorker();
  runApp(const PaperFlowApp());
}

class PaperFlowApp extends StatelessWidget {
  const PaperFlowApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: 'PaperFlow',
    theme: ThemeData(
      useMaterial3: true,
      scaffoldBackgroundColor: paper,
      colorScheme:
          ColorScheme.fromSeed(
            seedColor: orange,
            surface: Colors.white,
            brightness: Brightness.light,
          ).copyWith(
            primary: orange,
            onPrimary: Colors.white,
            secondary: green,
            onSurface: ink,
          ),
      appBarTheme: const AppBarTheme(
        backgroundColor: paper,
        foregroundColor: ink,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        centerTitle: false,
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: orange,
          foregroundColor: Colors.white,
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 15),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(9)),
          textStyle: const TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: ink,
          side: const BorderSide(color: ink),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(9)),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: Colors.white,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(9),
          borderSide: const BorderSide(color: line),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(9),
          borderSide: const BorderSide(color: line),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(9),
          borderSide: const BorderSide(color: orange, width: 2),
        ),
        contentPadding: const EdgeInsets.all(15),
      ),
      dividerTheme: const DividerThemeData(color: line, thickness: 1, space: 1),
      textTheme: const TextTheme(
        headlineMedium: TextStyle(
          fontWeight: FontWeight.w800,
          fontSize: 29,
          letterSpacing: -0.8,
        ),
        titleLarge: TextStyle(
          fontWeight: FontWeight.w800,
          fontSize: 22,
          letterSpacing: -0.4,
        ),
        titleMedium: TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
        bodyMedium: TextStyle(fontSize: 14, height: 1.35),
      ),
    ),
    home: const SessionGate(),
  );
}

class Brand extends StatelessWidget {
  const Brand({super.key});
  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      Container(
        width: 36,
        height: 36,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: orange,
          borderRadius: BorderRadius.circular(8),
        ),
        child: const Text(
          'P',
          style: TextStyle(
            color: Colors.white,
            fontSize: 23,
            fontWeight: FontWeight.w900,
          ),
        ),
      ),
      const SizedBox(width: 10),
      const Text(
        'PaperFlow',
        style: TextStyle(
          fontSize: 20,
          fontWeight: FontWeight.w900,
          letterSpacing: -.5,
        ),
      ),
    ],
  );
}

class SessionGate extends StatefulWidget {
  const SessionGate({super.key});
  @override
  State<SessionGate> createState() => _SessionGateState();
}

class _SessionGateState extends State<SessionGate> {
  final api = PaperFlowApi();
  bool loading = true, signed = false;
  @override
  void initState() {
    super.initState();
    api.restore().then((value) {
      if (mounted) {
        setState(() {
          signed = value;
          loading = false;
        });
      }
    });
  }

  @override
  Widget build(BuildContext context) => loading
      ? const Scaffold(body: Center(child: CircularProgressIndicator()))
      : signed
      ? OwnerHome(
          api: api,
          onSignOut: () async {
            await stopPrintWorker();
            await api.signOut();
            if (mounted) setState(() => signed = false);
          },
        )
      : Login(api: api, onLogin: () => setState(() => signed = true));
}

class Login extends StatefulWidget {
  const Login({super.key, required this.api, required this.onLogin});
  final PaperFlowApi api;
  final VoidCallback onLogin;
  @override
  State<Login> createState() => _LoginState();
}

class _LoginState extends State<Login> {
  final email = TextEditingController(), password = TextEditingController();
  bool busy = false, hidden = true;
  String? error;
  @override
  void dispose() {
    email.dispose();
    password.dispose();
    super.dispose();
  }

  Future<void> submit({bool reset = false}) async {
    if (busy) return;
    if (!email.text.contains('@') || (!reset && password.text.isEmpty)) {
      setState(() => error = 'Enter your email and password.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (reset) {
        await widget.api.resetPassword(email.text.trim());
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Password reset email sent.')),
          );
        }
      } else {
        await widget.api.signIn(email.text.trim(), password.text);
        widget.onLogin();
      }
    } catch (e) {
      if (mounted) setState(() => error = errorText(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 480),
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.all(24),
            children: [
              const Brand(),
              const SizedBox(height: 48),
              Text(
                'Your print shop',
                style: Theme.of(context).textTheme.headlineMedium,
              ),
              const SizedBox(height: 8),
              const Text(
                'Sign in to manage orders, printers and payments.',
                style: TextStyle(color: Colors.black54),
              ),
              const SizedBox(height: 30),
              TextField(
                controller: email,
                keyboardType: TextInputType.emailAddress,
                autofillHints: const [AutofillHints.email],
                textInputAction: TextInputAction.next,
                decoration: const InputDecoration(
                  labelText: 'Email address',
                  prefixIcon: Icon(Icons.mail_outline),
                ),
              ),
              const SizedBox(height: 14),
              TextField(
                controller: password,
                obscureText: hidden,
                autofillHints: const [AutofillHints.password],
                onSubmitted: (_) => submit(),
                decoration: InputDecoration(
                  labelText: 'Password',
                  prefixIcon: const Icon(Icons.lock_outline),
                  suffixIcon: IconButton(
                    onPressed: () => setState(() => hidden = !hidden),
                    icon: Icon(
                      hidden
                          ? Icons.visibility_outlined
                          : Icons.visibility_off_outlined,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 18),
              if (error != null) Notice(error!, error: true),
              FilledButton(
                onPressed: busy ? null : () => submit(),
                child: busy
                    ? const SizedBox.square(
                        dimension: 20,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Text('Sign in'),
              ),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(
                  onPressed: busy ? null : () => submit(reset: true),
                  child: const Text('Forgot password?'),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}

class Notice extends StatelessWidget {
  const Notice(this.message, {super.key, this.error = false});
  final String message;
  final bool error;
  @override
  Widget build(BuildContext context) => Container(
    margin: const EdgeInsets.only(bottom: 12),
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: error ? const Color(0xffffe9e6) : const Color(0xffe6f5ed),
      borderRadius: BorderRadius.circular(6),
    ),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(
          error ? Icons.error_outline : Icons.info_outline,
          color: error ? Colors.red.shade800 : green,
          size: 20,
        ),
        const SizedBox(width: 9),
        Expanded(child: Text(message)),
      ],
    ),
  );
}

class StatusTag extends StatelessWidget {
  const StatusTag(this.text, {super.key, this.color = green});
  final String text;
  final Color color;
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
    decoration: BoxDecoration(
      color: color.withValues(alpha: .10),
      borderRadius: BorderRadius.circular(5),
    ),
    child: Text(
      text,
      style: TextStyle(fontSize: 11, color: color, fontWeight: FontWeight.w700),
    ),
  );
}

class OwnerHome extends StatefulWidget {
  const OwnerHome({super.key, required this.api, required this.onSignOut});
  final PaperFlowApi api;
  final Future<void> Function() onSignOut;
  @override
  State<OwnerHome> createState() => _OwnerHomeState();
}

class _OwnerHomeState extends State<OwnerHome> with WidgetsBindingObserver {
  PaperFlowApi get api => widget.api;
  final prefs = SharedPreferencesAsync();
  List<Json> shops = [], orders = [];
  Json? shop, payout;
  int tab = 0;
  String filter = 'all', search = '', printer = '', mode = 'usb';
  bool localAuto = false,
      loading = true,
      syncing = false,
      actionBusy = false,
      payoutBusy = false,
      foreground = true;
  String? error, busyOrder;
  Timer? timer;

  String? payoutRequestId;
  int? payoutRequestAmount;
  String get shopId => shop!['id'];
  bool get open => shop?['isOpen'] ?? shop?['is_open'] ?? false;
  bool get remoteOnline =>
      shop?['remotePrinter'] is Map &&
      DateTime.now().millisecondsSinceEpoch -
              n(shop!['remotePrinter']['seenAt']) <
          90000;
  bool get automatic =>
      mode == 'computer' ? (shop?['remoteAutoPrint'] == true) : localAuto;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    load();
    timer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (foreground && !loading) refresh();
    });
  }

  @override
  void dispose() {
    timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    foreground = state == AppLifecycleState.resumed;
    if (foreground) refresh();
  }

  Future<void> load() async {
    try {
      final list = await api.query('paperflow_shops', 'ownerUid', api.uid!);
      if (!mounted) return;
      setState(() {
        shops = list;
        shop = list
            .where((s) => s['isBlocked'] != true && s['is_blocked'] != true)
            .firstOrNull;
      });
      if (shop != null) await selectShop(shop!);
    } catch (e) {
      if (mounted) setState(() => error = errorText(e));
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> selectShop(Json selected) async {
    final id = selected['id'];
    if (await FlutterForegroundTask.isRunningService &&
        await FlutterForegroundTask.getData<String>(key: 'printShop') != id) {
      await stopPrintWorker();
    }
    final deviceMode = await prefs.getString('mode.$id') ?? 'usb';
    final address =
        await prefs.getString(
          deviceMode == 'usb' ? 'usb.$id' : 'printer.$id',
        ) ??
        '';
    final auto =
        await FlutterForegroundTask.isRunningService &&
        await FlutterForegroundTask.getData<String>(key: 'printShop') == id;
    if (!mounted) return;
    setState(() {
      shop = selected;
      orders = [];
      payout = null;
      mode = deviceMode;
      printer = address;
      localAuto = auto;
      error = null;
    });
    await refresh();
    if (tab == 1) await loadPayout();
  }

  Future<void> refresh() async {
    if (syncing || shop == null || !mounted) return;
    syncing = true;
    final id = shopId;
    try {
      final results = await Future.wait([
        api.query('paperflow_shops', 'ownerUid', api.uid!),
        api.query('paperflow_orders', 'shopId', id),
      ]);
      final current = results[0].where((s) => s['id'] == id).firstOrNull;
      if (!mounted || shop?['id'] != id) return;
      if (current == null ||
          current['isBlocked'] == true ||
          current['is_blocked'] == true) {
        setState(() {
          shop = null;
          orders = [];
          error = 'This shop is unavailable.';
        });
        return;
      }
      final next = results[1].where((o) => o['source'] != 'whatsapp').toList()
        ..sort(
          (a, b) => (b['createdAt'] ?? '').toString().compareTo(
            (a['createdAt'] ?? '').toString(),
          ),
        );
      setState(() {
        shops = results[0];
        shop = current;
        orders = next;
        error = null;
      });
      final running = await FlutterForegroundTask.isRunningService;
      final workerShop = await FlutterForegroundTask.getData<String>(
        key: 'printShop',
      );
      if (mounted && shop?["id"] == id) {
        setState(() => localAuto = running && workerShop == id);
      }
    } catch (e) {
      if (mounted) setState(() => error = errorText(e));
    } finally {
      syncing = false;
    }
  }

  void message(String text) {
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
    }
  }

  Future<void> action(Future<void> Function() run) async {
    if (actionBusy) return;
    setState(() => actionBusy = true);
    try {
      await run();
      await refresh();
    } catch (e) {
      message(errorText(e));
    } finally {
      if (mounted) setState(() => actionBusy = false);
    }
  }

  Future<void> toggleAuto(bool value) async => action(() async {
    if (mode == 'computer') {
      await api.post('/api/print/remote', {
        'shopId': shopId,
        'action': 'automatic',
        'enabled': value,
      });
    } else {
      if (value && printer.isEmpty) {
        throw Exception('Configure a printer first.');
      }
      if (value) {
        await LocalPrinter(printer).test();
        await startPrintWorker(shopId, printer);
      } else {
        await stopPrintWorker();
      }
      if (mounted) setState(() => localAuto = value);
    }
  });
  Future<bool> confirm(String title, String body, String button) async =>
      await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(
          title: Text(title),
          content: Text(body),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(c, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(c, true),
              child: Text(button),
            ),
          ],
        ),
      ) ??
      false;
  Future<void> printOrder(
    Json order, {
    Json? layout,
    bool automatic = false,
  }) async {
    if (busyOrder != null) return;
    final attempt = order['printAttempt'] as Map?;
    final retry = attempt != null && attempt['state'] != 'failed';
    if (retry &&
        !automatic &&
        !await confirm(
          'Reprint order?',
          'Check the printer queue and pages already printed before sending this job again.',
          'Reprint',
        )) {
      return;
    }
    if (!mounted) return;
    setState(() => busyOrder = order['id']);
    String? attemptId;
    int submitted = 0;
    bool sent = false;
    try {
      if (mode == 'computer') {
        await api.post('/api/print/remote', {
          'shopId': shopId,
          'orderId': order['id'],
          'action': 'queue',
          'confirmRetry': retry,
          'layout': ?layout,
        });
        message('Print request queued for the shop computer.');
      } else {
        final ipp = LocalPrinter(printer);
        await ipp.test();
        await ipp.validate(order);
        final job = await api.post('/api/print/attempt', {
          'orderId': order['id'],
          'printer': printer,
          'transport': 'ipp',
          'automatic': automatic,
          'confirmRetry': retry,
          'layout': ?layout,
        });
        attemptId = job['id'];
        for (var slot = 0; slot < (job['data'] as List).length; slot++) {
          final bytes = await api.bytes('/api/print/mobile-file', {
            'orderId': order['id'],
            'attemptId': attemptId,
            'slot': slot,
          });
          await ipp.print(bytes, Json.from(job['options']));
          submitted++;
        }
        sent = true;
        message('Sent to printer. Check the printed pages.');
      }
    } catch (e) {
      message(errorText(e));
    } finally {
      if (attemptId != null) {
        try {
          await api.post('/api/print/attempt', {
            'orderId': order['id'],
            'attemptId': attemptId,
            'submitted': submitted,
            'acknowledgement': sent ? 'sent' : 'error',
          }, method: 'PATCH');
        } catch (_) {
          message(
            'Print status is uncertain. Check the printer queue before retrying.',
          );
        }
      }
      if (mounted) {
        setState(() => busyOrder = null);
        await refresh();
      }
    }
  }

  Future<void> loadPayout() async {
    if (payoutBusy || shop == null) return;
    final id = shopId;
    setState(() => payoutBusy = true);
    try {
      final data = await api.post('/api/payouts', {
        'shopId': id,
        'action': 'overview',
      });
      if (mounted && shop?['id'] == id) setState(() => payout = data);
    } catch (e) {
      message(errorText(e));
    } finally {
      if (mounted) setState(() => payoutBusy = false);
    }
  }

  Future<void> requestPayout() async {
    final amount = TextEditingController();
    final value = await showDialog<int>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Request payout'),
        content: TextField(
          controller: amount,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: const InputDecoration(
            labelText: 'Amount (₹)',
            prefixText: '₹ ',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () {
              final a = double.tryParse(amount.text);
              if (a != null &&
                  a >= 1 &&
                  a.isFinite &&
                  a * 100 <= n(payout?['available'])) {
                Navigator.pop(c, (a * 100).round());
              }
            },
            child: const Text('Request'),
          ),
        ],
      ),
    );
    amount.dispose();
    if (value == null) return;
    if (payoutRequestAmount != value || payoutRequestId == null) {
      payoutRequestId = const Uuid().v4();
      payoutRequestAmount = value;
    }
    await action(() async {
      await api.post('/api/payouts', {
        'shopId': shopId,
        'action': 'request',
        'amount': value,
        'requestId': payoutRequestId,
      });
      payoutRequestId = null;
      payoutRequestAmount = null;
      message('Payout requested.');
      await loadPayout();
    });
  }

  Future<void> showOrder(Json order) async {
    await Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => OrderDetail(
          api: api,
          order: order,
          onPrint: (layout) async {
            await printOrder(order, layout: layout);
          },
          onRefresh: refresh,
        ),
      ),
    );
    await refresh();
  }

  @override
  Widget build(BuildContext context) {
    if (loading) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    if (shop == null) {
      return Scaffold(
        appBar: AppBar(
          title: const Brand(),
          actions: [
            IconButton(
              onPressed: widget.onSignOut,
              icon: const Icon(Icons.logout),
            ),
          ],
        ),
        body: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Your shops',
                style: Theme.of(context).textTheme.headlineMedium,
              ),
              const SizedBox(height: 16),
              Notice(
                error ?? 'No active shop is assigned to your account.',
                error: error != null,
              ),
              OutlinedButton(onPressed: load, child: const Text('Refresh')),
            ],
          ),
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(
        title: const Brand(),
        actions: [
          IconButton(
            tooltip: 'Customer QR',
            onPressed: showQr,
            icon: const Icon(Icons.qr_code_2),
          ),
          IconButton(
            tooltip: 'Refresh',
            onPressed: () {
              refresh();
              if (tab == 1) loadPayout();
            },
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: RefreshIndicator(
          onRefresh: () async {
            await refresh();
            if (tab == 1) await loadPayout();
          },
          child: ListView(
            padding: const EdgeInsets.fromLTRB(18, 12, 18, 24),
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      shop!['name']?.toString() ?? 'Print shop',
                      style: Theme.of(context).textTheme.headlineMedium,
                    ),
                  ),
                  StatusTag(
                    open ? 'OPEN' : 'CLOSED',
                    color: open ? green : Colors.red.shade800,
                  ),
                ],
              ),
              if (shops.length > 1)
                DropdownButton<String>(
                  isExpanded: true,
                  value: shopId,
                  items: shops
                      .where(
                        (s) =>
                            s['isBlocked'] != true && s['is_blocked'] != true,
                      )
                      .map(
                        (s) => DropdownMenuItem<String>(
                          value: s['id'],
                          child: Text(s['name'] ?? 'Print shop'),
                        ),
                      )
                      .toList(),
                  onChanged: (id) {
                    if (id != null && busyOrder == null) {
                      selectShop(shops.firstWhere((s) => s['id'] == id));
                    }
                  },
                ),
              const SizedBox(height: 16),
              if (error != null) Notice(error!, error: true),
              AnimatedSwitcher(
                duration: const Duration(milliseconds: 180),
                child: KeyedSubtree(
                  key: ValueKey(tab),
                  child: switch (tab) {
                    0 => orderPage(),
                    1 => paymentPage(),
                    2 => printerPage(),
                    _ => settingsPage(),
                  },
                ),
              ),
            ],
          ),
        ),
      ),
      bottomNavigationBar: NavigationBar(
        backgroundColor: Colors.white,
        indicatorColor: const Color(0xffffe4d9),
        selectedIndex: tab,
        onDestinationSelected: (i) {
          setState(() => tab = i);
          if (i == 1) loadPayout();
        },
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.receipt_long_outlined),
            selectedIcon: Icon(Icons.receipt_long),
            label: 'Orders',
          ),
          NavigationDestination(
            icon: Icon(Icons.account_balance_wallet_outlined),
            selectedIcon: Icon(Icons.account_balance_wallet),
            label: 'Payments',
          ),
          NavigationDestination(
            icon: Icon(Icons.print_outlined),
            selectedIcon: Icon(Icons.print),
            label: 'Printer',
          ),
          NavigationDestination(
            icon: Icon(Icons.settings_outlined),
            selectedIcon: Icon(Icons.settings),
            label: 'Settings',
          ),
        ],
      ),
    );
  }

  Widget section(String title) => Padding(
    padding: const EdgeInsets.only(top: 8, bottom: 12),
    child: Text(title, style: Theme.of(context).textTheme.titleLarge),
  );
  Widget orderPage() {
    final visible = orders
        .where(
          (o) =>
              (filter == 'all' || o['status'] == filter) &&
              (search.isEmpty ||
                  '${ticket(o)} ${files(o).map((f) => f['name']).join(' ')}'
                      .toLowerCase()
                      .contains(search.toLowerCase())),
        )
        .toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: Colors.white,
            border: Border.all(color: ink),
            borderRadius: BorderRadius.circular(9),
            boxShadow: const [BoxShadow(color: ink, offset: Offset(3, 3))],
          ),
          child: Row(
            children: [
              Icon(
                Icons.print_outlined,
                color: mode == 'computer' && remoteOnline ? green : orange,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      mode == 'computer'
                          ? (remoteOnline
                                ? shop!['remotePrinter']['name']
                                : 'Shop PC')
                          : printer.isEmpty
                          ? 'Set up printer'
                          : mode == 'usb'
                          ? 'USB OTG printer'
                          : 'Network printer',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontWeight: FontWeight.w800),
                    ),
                    Text(
                      automatic ? 'Auto-print on' : 'Manual printing',
                      style: const TextStyle(
                        color: Colors.black54,
                        fontSize: 12,
                      ),
                    ),
                  ],
                ),
              ),
              Switch(
                value: automatic,
                onChanged: actionBusy ? null : toggleAuto,
              ),
            ],
          ),
        ),
        const SizedBox(height: 24),
        section('Print orders'),
        TextField(
          onChanged: (v) => setState(() => search = v),
          decoration: const InputDecoration(
            prefixIcon: Icon(Icons.search),
            hintText: 'Search ticket or document',
          ),
        ),
        const SizedBox(height: 12),
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Row(
            children: ['all', 'queued', 'printing', 'ready', 'completed']
                .map(
                  (status) => Padding(
                    padding: const EdgeInsets.only(right: 7),
                    child: ChoiceChip(
                      selected: filter == status,
                      selectedColor: ink,
                      labelStyle: TextStyle(
                        color: filter == status ? Colors.white : ink,
                        fontWeight: FontWeight.w600,
                      ),
                      label: Text(
                        '${status == 'all' ? 'All' : label(status)} ${status == 'all' ? orders.length : orders.where((o) => o['status'] == status).length}',
                      ),
                      onSelected: (_) => setState(() => filter = status),
                    ),
                  ),
                )
                .toList(),
          ),
        ),
        const SizedBox(height: 14),
        if (visible.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 32),
            child: Text('No matching print orders.'),
          ),
        ...visible.map(orderTile),
      ],
    );
  }

  Widget orderTile(Json o) {
    final queued = o['status'] == 'queued';
    final online = o['paymentMode'] == 'online';
    final paid = o['paymentStatus'] == 'paid_online';
    final remote = o['remotePrint'] as Map?;
    final attempt = o['printAttempt'] as Map?;
    final active =
        attempt?['state'] == 'active' &&
        n(attempt?['expiresAt']) > DateTime.now().millisecondsSinceEpoch;
    return Container(
      margin: const EdgeInsets.only(bottom: 11),
      decoration: BoxDecoration(
        color: Colors.white,
        border: Border.all(color: line),
        borderRadius: BorderRadius.circular(9),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          InkWell(
            borderRadius: BorderRadius.circular(9),
            onTap: () => showOrder(o),
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Text(
                        ticket(o),
                        style: const TextStyle(
                          color: orange,
                          fontWeight: FontWeight.w900,
                          fontSize: 17,
                        ),
                      ),
                      const Spacer(),
                      StatusTag(
                        label(o['status'] ?? 'queued'),
                        color: queued ? const Color(0xffa75a13) : green,
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      const Icon(
                        Icons.description_outlined,
                        size: 20,
                        color: orange,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          '${files(o).first['name']}${files(o).length > 1 ? ' (+${files(o).length - 1})' : ''}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                      ),
                      const Icon(Icons.chevron_right),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Text(
                    '${n(o['pageCount'], 1)} pages  ·  ${n(o['copies'], 1)} copies  ·  ${o['color'] == 'color' ? 'Color' : 'B&W'}  ·  ${o['sides'] == 'duplex' ? 'Double-sided' : 'Single-sided'}',
                    style: const TextStyle(fontSize: 12, color: Colors.black54),
                  ),
                ],
              ),
            ),
          ),
          const Divider(),
          Padding(
            padding: const EdgeInsets.all(12),
            child: Row(
              children: [
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      money(n(o['amount'])),
                      style: const TextStyle(
                        fontSize: 20,
                        fontWeight: FontWeight.w900,
                      ),
                    ),
                    Text(
                      label(o['paymentStatus'] ?? 'unpaid'),
                      style: const TextStyle(
                        fontSize: 11,
                        color: Colors.black54,
                      ),
                    ),
                  ],
                ),
                const Spacer(),
                if (remote != null)
                  TextButton(
                    onPressed: actionBusy
                        ? null
                        : () => action(() async {
                            await api.post('/api/print/remote', {
                              'shopId': shopId,
                              'action': 'cancel',
                              'orderId': o['id'],
                              'requestId': remote['id'],
                            });
                          }),
                    child: const Text('Cancel request'),
                  )
                else if (queued && (!online || paid))
                  FilledButton.icon(
                    onPressed: busyOrder != null || active
                        ? null
                        : () => printOrder(o),
                    icon: busyOrder == o['id']
                        ? const SizedBox.square(
                            dimension: 16,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : const Icon(Icons.print_outlined, size: 18),
                    label: Text(active ? 'Printing' : 'Print'),
                  )
                else if (queued)
                  const StatusTag('Awaiting payment', color: Colors.orange)
                else if (o['status'] == 'printing')
                  OutlinedButton(
                    onPressed: actionBusy
                        ? null
                        : () async {
                            if (await confirm(
                              'Mark ready?',
                              'Confirm all printed pages have been checked.',
                              'Mark ready',
                            )) {
                              await action(() async {
                                await api.post('/api/orders/ready', {
                                  'orderId': o['id'],
                                  'confirmed': true,
                                });
                              });
                            }
                          },
                    child: const Text('Mark ready'),
                  )
                else if (o['status'] == 'ready')
                  OutlinedButton(
                    onPressed: actionBusy
                        ? null
                        : () async {
                            if (await confirm(
                              'Mark collected?',
                              'Confirm the customer has collected the print order.',
                              'Collected',
                            )) {
                              await action(() async {
                                await api.post('/api/orders/cleanup', {
                                  'orderId': o['id'],
                                });
                              });
                            }
                          },
                    child: const Text('Collected'),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget paymentPage() {
    final online = orders
        .where((o) => o['paymentStatus'] == 'paid_online')
        .fold<num>(0, (a, o) => a + n(o['amount']));
    final cash = orders
        .where((o) => o['paymentStatus'] == 'paid_offline')
        .fold<num>(0, (a, o) => a + n(o['amount']));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        section('Payments'),
        Container(
          padding: const EdgeInsets.all(18),
          color: ink,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'Available for payout',
                style: TextStyle(color: Colors.white70),
              ),
              const SizedBox(height: 6),
              Text(
                payout?['available'] == null
                    ? '—'
                    : money(n(payout!['available']) / 100),
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 32,
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(height: 14),
              FilledButton.icon(
                onPressed:
                    payout?['enabled'] == true &&
                        !actionBusy &&
                        n(payout?['available']) >= 100
                    ? requestPayout
                    : null,
                icon: const Icon(Icons.account_balance_outlined),
                label: const Text('Request payout'),
              ),
              if (payoutBusy)
                const Padding(
                  padding: EdgeInsets.only(top: 10),
                  child: LinearProgressIndicator(),
                ),
              if (!payoutBusy && payout?['enabled'] != true)
                Padding(
                  padding: const EdgeInsets.only(top: 10),
                  child: Text(
                    payout?['method'] == 'manual'
                        ? (payout?['approved'] == true
                              ? 'Ask your administrator to verify your bank details.'
                              : 'Manual payouts await Razorpay approval.')
                        : 'Payouts require a verified linked account and Route activation.',
                    style: TextStyle(color: Colors.white70, fontSize: 12),
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        Row(
          children: [
            Expanded(child: metric('Online paid', money(online))),
            const SizedBox(width: 10),
            Expanded(child: metric('Cash recorded', money(cash))),
          ],
        ),
        const SizedBox(height: 20),
        section('Payout history'),
        if ((payout?['requests'] as List? ?? []).isEmpty)
          const Text('No payout requests yet.'),
        ...((payout?['requests'] as List? ?? []).map(
          (r) => ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.account_balance_outlined),
            title: Text(money(n(r['amount']) / 100)),
            subtitle: r['reference'] != null
                ? Text('UTR: ${r['reference']}')
                : null,
            trailing: StatusTag(label(r['status'] ?? 'requested')),
          ),
        )),
        const SizedBox(height: 20),
        section('Order payments'),
        ...orders.map(
          (o) => ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(ticket(o)),
            subtitle: Text(label(o['paymentStatus'] ?? 'unpaid')),
            trailing: Text(
              money(n(o['amount'])),
              style: const TextStyle(fontWeight: FontWeight.w700),
            ),
            onTap: () => showOrder(o),
          ),
        ),
      ],
    );
  }

  Widget metric(String name, String value) => Container(
    padding: const EdgeInsets.all(13),
    decoration: BoxDecoration(
      color: Colors.white,
      border: Border.all(color: line),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(name, style: const TextStyle(color: Colors.black54, fontSize: 12)),
        const SizedBox(height: 6),
        Text(
          value,
          style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 21),
        ),
      ],
    ),
  );
  Widget printerPage() => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      section('Printer'),
      RadioGroup<String>(
        groupValue: mode,
        onChanged: (v) async {
          if (v == null || v == mode || busyOrder != null || actionBusy) return;
          await action(() async {
            if (mode != 'computer') await stopPrintWorker();
            if (v != 'computer' && shop?['remoteAutoPrint'] == true) {
              await api.post('/api/print/remote', {
                'shopId': shopId,
                'action': 'automatic',
                'enabled': false,
              });
            }
            await prefs.setString('mode.$shopId', v);
            final address =
                await prefs.getString(
                  v == 'usb' ? 'usb.$shopId' : 'printer.$shopId',
                ) ??
                '';
            if (mounted) {
              setState(() {
                mode = v;
                printer = address;
                localAuto = false;
              });
            }
          });
        },
        child: const Column(
          children: [
            RadioListTile(
              value: 'usb',
              title: Text('USB OTG printer'),
              subtitle: Text('Direct cable connection'),
              contentPadding: EdgeInsets.zero,
            ),
            RadioListTile(
              value: 'network',
              title: Text('Network printer'),
              subtitle: Text('Direct IPP / PDF over Wi-Fi'),
              contentPadding: EdgeInsets.zero,
            ),
            RadioListTile(
              value: 'computer',
              title: Text('Shop PC'),
              subtitle: Text('USB printer through QZ Tray'),
              contentPadding: EdgeInsets.zero,
            ),
          ],
        ),
      ),
      const Divider(),
      const SizedBox(height: 16),
      if (mode == 'computer') ...[
        StatusTag(
          remoteOnline ? 'Connected' : 'Computer offline',
          color: remoteOnline ? green : Colors.orange,
        ),
        const SizedBox(height: 12),
        Text(
          remoteOnline ? shop!['remotePrinter']['name'] : 'Open the PaperFlow dashboard on the shop computer and configure your printer.',
        ),
        const SizedBox(height: 12),
        const Text(
          'The computer can continue automatic printing while your phone is locked or away.',
        ),
      ] else ...[
        Text(
          printer.isEmpty ? 'No printer configured' : printer,
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 12),
        OutlinedButton.icon(
          onPressed: mode == 'usb' ? configureUsb : configurePrinter,
          icon: const Icon(Icons.settings_ethernet),
          label: Text(
            mode == 'usb' ? 'Find USB printers' : 'Configure network printer',
          ),
        ),
        const SizedBox(height: 8),
        OutlinedButton.icon(
          onPressed: printer.isEmpty || actionBusy || busyOrder != null
              ? null
              : () => action(() async {
                  final ipp = LocalPrinter(printer);
                  await ipp.test();
                  final doc = pw.Document();
                  doc.addPage(
                    pw.Page(build: (_) => pw.Text('PaperFlow printer test')),
                  );
                  await ipp.print(await doc.save(), {
                    'copies': 1,
                    'colorType': await ipp.testColor(),
                    'duplex': 'one-sided',
                    'jobName': 'PaperFlow test',
                  });
                  message('Test page sent.');
                }),
          icon: const Icon(Icons.print_outlined),
          label: const Text('Test print'),
        ),
        const SizedBox(height: 10),
        Text(
          mode == 'usb'
              ? 'Connect a USB printer using OTG and allow access. Automatic mode supports compatible IPP-over-USB, PostScript, PCL5 and PDF/PJL devices. Keep the cable connected.'
              : 'Automatic printing uses an Android foreground service. Keep the phone on the shop Wi-Fi. The printer must accept PDF over IPP.',
        ),
      ],
      const SizedBox(height: 20),
      SwitchListTile(
        contentPadding: EdgeInsets.zero,
        value: automatic,
        onChanged: actionBusy ? null : toggleAuto,
        title: const Text('Auto-print paid orders'),
        subtitle: const Text(
          'Only confirmed online payments print automatically.',
        ),
      ),
    ],
  );
  Future<void> configureUsb() async {
    await action(() async {
      final devices = await UsbPrinter.list();
      if (!mounted) return;
      if (devices.isEmpty) {
        throw Exception(
          'No USB printer found. Connect and power on the printer using an OTG adapter.',
        );
      }
      final selected = await showDialog<Map<String, dynamic>>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('USB printers'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: devices
                .map(
                  (d) => ListTile(
                    leading: const Icon(Icons.usb),
                    title: Text(d['name']),
                    onTap: () => Navigator.pop(ctx, d),
                  ),
                )
                .toList(),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Cancel'),
            ),
          ],
        ),
      );
      if (selected == null) return;
      final address = selected['key'] as String;
      final usb = UsbPrinter(address);
      await usb.permit();
      final info = await usb.inspect();
      if (!mounted) return;
      if (info['language'] == 'unsupported') {
        await showDialog<void>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('Driver required'),
            content: SelectableText(
              '${info['name']} was detected. Its USB command set requires a model-specific driver.\n\n${info['deviceId']}',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Close'),
              ),
            ],
          ),
        );
        return;
      }
      if (localAuto) await startPrintWorker(shopId, address);
      await prefs.setString('usb.$shopId', address);
      if (mounted) setState(() => printer = address);
      message('USB printer connected (${info['language']}).');
    });
  }

  Future<void> configurePrinter() async {
    final c = TextEditingController(text: printer);
    final value = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Network printer'),
        content: TextField(
          controller: c,
          keyboardType: TextInputType.url,
          decoration: const InputDecoration(
            labelText: 'IPP address',
            hintText: 'ipp://192.168.1.20/ipp/print',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, c.text.trim()),
            child: const Text('Connect'),
          ),
        ],
      ),
    );
    c.dispose();
    if (value == null) return;
    await action(() async {
      await IppPrinter(value).test();
      if (localAuto) await startPrintWorker(shopId, value);
      await prefs.setString('printer.$shopId', value);
      if (mounted) setState(() => printer = value);
      message('Network printer connected.');
    });
  }

  Widget settingsPage() => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      section('Shop settings'),
      SwitchListTile(
        contentPadding: EdgeInsets.zero,
        title: const Text('Shop open'),
        subtitle: const Text('Accept new print orders.'),
        value: open,
        onChanged: actionBusy
            ? null
            : (v) => action(
                () => api.update('paperflow_shops', shopId, {
                  'isOpen': v,
                  'is_open': v,
                }),
              ),
      ),
      const Divider(),
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.price_change_outlined),
        title: const Text('Print rates'),
        subtitle: Text(
          'B&W ${money(n(shop!['rateBw'], 2))}  ·  Color ${money(n(shop!['rateColor'], 10))}',
        ),
        trailing: const Icon(Icons.chevron_right),
        onTap: editRates,
      ),
      const Divider(),
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.qr_code_2),
        title: const Text('Customer QR'),
        trailing: const Icon(Icons.chevron_right),
        onTap: showQr,
      ),
      const Divider(),
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.account_circle_outlined),
        title: Text(api.email ?? 'Shop owner'),
        subtitle: const Text('Signed in'),
        trailing: TextButton(
          onPressed: busyOrder != null ? null : widget.onSignOut,
          child: const Text('Sign out'),
        ),
      ),
      const SizedBox(height: 20),
    ],
  );
  Future<void> editRates() async {
    final bw = TextEditingController(text: '${n(shop!['rateBw'], 2)}'),
        color = TextEditingController(text: '${n(shop!['rateColor'], 10)}'),
        discount = TextEditingController(
          text: '${n(shop!['duplexDiscount'], .15) * 100}',
        );
    final values = await showDialog<List<double>>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Print rates'),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              for (final entry in [
                (bw, 'B&W per page (₹)'),
                (color, 'Color per page (₹)'),
                (discount, 'Duplex discount (%)'),
              ])
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: TextField(
                    controller: entry.$1,
                    keyboardType: const TextInputType.numberWithOptions(
                      decimal: true,
                    ),
                    decoration: InputDecoration(labelText: entry.$2),
                  ),
                ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () {
              final values = [
                bw,
                color,
                discount,
              ].map((e) => double.tryParse(e.text)).toList();
              if (values.every((v) => v != null && v.isFinite && v >= 0) &&
                  values[0]! <= 10000 &&
                  values[1]! <= 10000 &&
                  values[2]! <= 100) {
                Navigator.pop(c, values.cast<double>());
              }
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
    bw.dispose();
    color.dispose();
    discount.dispose();
    if (values != null) {
      await action(
        () => api.update('paperflow_shops', shopId, {
          'rateBw': values[0],
          'rate_bw': values[0],
          'rateColor': values[1],
          'rate_color': values[1],
          'duplexDiscount': values[2] / 100,
          'duplex_discount': values[2] / 100,
        }),
      );
    }
  }

  Future<void> showQr() async {
    final url = '${PaperFlowApi.base}/shop/$shopId';
    await showDialog(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Customer QR'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            QrImageView(data: url, size: 220),
            const SizedBox(height: 10),
            SelectableText(url),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c),
            child: const Text('Close'),
          ),
          FilledButton.icon(
            onPressed: () => SharePlus.instance.share(ShareParams(text: url)),
            icon: const Icon(Icons.share_outlined),
            label: const Text('Share'),
          ),
        ],
      ),
    );
  }
}

class OrderDetail extends StatefulWidget {
  const OrderDetail({
    super.key,
    required this.api,
    required this.order,
    required this.onPrint,
    required this.onRefresh,
  });
  final PaperFlowApi api;
  final Json order;
  final Future<void> Function(Json?) onPrint;
  final Future<void> Function() onRefresh;
  @override
  State<OrderDetail> createState() => _OrderDetailState();
}

class _OrderDetailState extends State<OrderDetail> {
  late Json order = Map.of(widget.order);
  bool busy = false;
  String? error;
  bool get canEdit =>
      order['status'] == 'queued' &&
      order['paymentMode'] != 'online' &&
      order['remotePrint'] == null;
  bool get canPrint =>
      order['status'] == 'queued' &&
      (order['paymentMode'] != 'online' ||
          order['paymentStatus'] == 'paid_online') &&
      order['remotePrint'] == null;
  Json? layout;
  Future<void> run(Future<void> Function() operation) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await operation();
      await widget.onRefresh();
    } catch (e) {
      if (mounted) setState(() => error = errorText(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(ticket(order))),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(18),
        children: [
          Row(
            children: [
              Text(
                money(n(order['amount'])),
                style: Theme.of(context).textTheme.headlineMedium,
              ),
              const Spacer(),
              StatusTag(label(order['status'] ?? 'queued')),
            ],
          ),
          const SizedBox(height: 12),
          Text(
            '${n(order['pageCount'], 1)} pages · ${n(order['copies'], 1)} copies · ${order['color'] == 'color' ? 'Color' : 'B&W'} · ${order['sides'] == 'duplex' ? 'Double-sided' : 'Single-sided'}',
          ),
          const SizedBox(height: 12),
          if (error != null) Notice(error!, error: true),
          if (order['notes']?.toString().isNotEmpty == true)
            Notice(order['notes'].toString()),
          const Divider(),
          const SizedBox(height: 18),
          Text('Documents', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          for (final (index, file) in files(order).indexed)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.description_outlined, color: orange),
              title: Text(file['name']?.toString() ?? 'Document'),
              subtitle: Text(
                '${n(file['pageCount'], 1)} pages${file['pageRange']?.toString().isNotEmpty == true ? ' • ${file['pageRange']}' : ''}',
              ),
              trailing: const Icon(Icons.visibility_outlined),
              enabled: order['status'] != 'completed',
              onTap: () => Navigator.push(
                context,
                MaterialPageRoute(
                  builder: (_) => LayoutScreen(
                    api: widget.api,
                    order: order,
                    initialIndex: index,
                    initialLayout: layout,
                    editable: false,
                  ),
                ),
              ),
            ),
          const Divider(),
          const SizedBox(height: 18),
          Text('Payment', style: Theme.of(context).textTheme.titleLarge),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.payments_outlined),
            title: Text(label(order['paymentStatus'] ?? 'unpaid')),
            trailing:
                order['paymentMode'] != 'online' &&
                    order['paymentStatus'] == 'unpaid' &&
                    order['status'] != 'completed'
                ? OutlinedButton(
                    onPressed: busy
                        ? null
                        : () => run(() async {
                            await widget.api.update(
                              'paperflow_orders',
                              order['id'],
                              {'paymentStatus': 'paid_offline'},
                            );
                            if (mounted) {
                              setState(
                                () => order['paymentStatus'] = 'paid_offline',
                              );
                            }
                          }),
                    child: const Text('Confirm cash'),
                  )
                : null,
          ),
          const SizedBox(height: 14),
          if (canEdit)
            OutlinedButton.icon(
              onPressed: busy
                  ? null
                  : () async {
                      final updated = await Navigator.push<Json>(
                        context,
                        MaterialPageRoute(
                          builder: (_) => LayoutScreen(
                            api: widget.api,
                            order: order,
                            initialIndex: 0,
                            initialLayout: layout,
                            editable: true,
                          ),
                        ),
                      );
                      if (updated != null && mounted) {
                        setState(() => layout = updated);
                      }
                    },
              icon: const Icon(Icons.tune),
              label: Text(
                layout == null ? 'Edit layout' : 'Review saved layout',
              ),
            ),
          const SizedBox(height: 10),
          if (canPrint)
            FilledButton.icon(
              onPressed: busy
                  ? null
                  : () async {
                      setState(() => busy = true);
                      await widget.onPrint(layout);
                      if (context.mounted) Navigator.pop(context);
                    },
              icon: const Icon(Icons.print_outlined),
              label: Text(busy ? 'Sending…' : 'Print order'),
            ),
          if (order['status'] == 'queued' &&
              (order['printAttempt']?['state'] == 'unknown' ||
                  (order['printAttempt']?['state'] == 'active' &&
                      n(order['printAttempt']?['expiresAt']) <=
                          DateTime.now().millisecondsSinceEpoch)))
            OutlinedButton(
              onPressed: busy
                  ? null
                  : () async {
                      final confirmed = await showDialog<bool>(
                        context: context,
                        builder: (c) => AlertDialog(
                          title: const Text('Confirm printed pages'),
                          content: const Text(
                            'Check that all pages were printed successfully.',
                          ),
                          actions: [
                            TextButton(
                              onPressed: () => Navigator.pop(c, false),
                              child: const Text('Cancel'),
                            ),
                            FilledButton(
                              onPressed: () => Navigator.pop(c, true),
                              child: const Text('Mark ready'),
                            ),
                          ],
                        ),
                      );
                      if (confirmed == true) {
                        await run(() async {
                          await widget.api.post('/api/orders/ready', {
                            'orderId': order['id'],
                            'confirmed': true,
                          });
                          if (mounted) {
                            setState(() => order['status'] = 'ready');
                          }
                        });
                      }
                    },
              child: const Text('Mark ready'),
            ),
        ],
      ),
    ),
  );
}

class LayoutScreen extends StatefulWidget {
  const LayoutScreen({
    super.key,
    required this.api,
    required this.order,
    required this.initialIndex,
    this.initialLayout,
    required this.editable,
  });
  final PaperFlowApi api;
  final Json order;
  final int initialIndex;
  final Json? initialLayout;
  final bool editable;
  @override
  State<LayoutScreen> createState() => _LayoutScreenState();
}

class _LayoutScreenState extends State<LayoutScreen> {
  late int index = widget.initialIndex;
  late Json layout = widget.initialLayout == null
      ? {'paper': 'A4', 'orientation': 'portrait', 'scale': 'fit'}
      : Json.from(widget.initialLayout!);
  late Future<Uint8List> preview = load();
  int page = 1;
  Future<Uint8List> load() => widget.api.bytes('/api/print/layout', {
    'orderId': widget.order['id'],
    'index': index,
    if (widget.editable) ...{
      'layout': layout,
      'mode': 'full',
    } else
      'mode': 'source',
  });
  void change(VoidCallback update) => setState(() {
    update();
    preview = load();
  });
  void editPage(String field, dynamic value) {
    final edits = Json.from(layout['edits'] ?? {}),
        pages = Json.from(edits['$index'] ?? {}),
        edit = Json.from(pages['$page'] ?? {});
    if (value == null || value == false || value == 0) {
      edit.remove(field);
    } else {
      edit[field] = value;
    }
    if (edit.isEmpty) {
      pages.remove('$page');
    } else {
      pages['$page'] = edit;
    }
    if (pages.isEmpty) {
      edits.remove('$index');
    } else {
      edits['$index'] = pages;
    }
    if (edits.isEmpty) {
      layout.remove('edits');
    } else {
      layout['edits'] = edits;
    }
  }

  Map get pageEdit => layout['edits']?['$index']?['$page'] ?? {};
  @override
  Widget build(BuildContext context) {
    final list = files(widget.order);
    final file = list[index];
    final total = n(
      file['totalPages'],
      n(file['pageCount'], 1),
    ).toInt().clamp(1, 999999999);
    final isPdf =
        file['format'] == 'pdf' ||
        file['name'].toString().toLowerCase().endsWith('.pdf');
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.editable ? 'Edit layout' : 'Preview'),
        actions: [
          if (widget.editable)
            TextButton(
              onPressed: () => change(() {
                layout = {
                  'paper': 'A4',
                  'orientation': 'portrait',
                  'scale': 'fit',
                };
              }),
              child: const Text('Reset'),
            ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      file['name']?.toString() ?? 'Document',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                  ),
                  IconButton(
                    onPressed: index == 0
                        ? null
                        : () => change(() {
                            index--;
                            page = 1;
                          }),
                    icon: const Icon(Icons.chevron_left),
                  ),
                  Text('${index + 1}/${list.length}'),
                  IconButton(
                    onPressed: index == list.length - 1
                        ? null
                        : () => change(() {
                            index++;
                            page = 1;
                          }),
                    icon: const Icon(Icons.chevron_right),
                  ),
                ],
              ),
            ),
            if (widget.editable)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    DropdownButton<String>(
                      value: layout['paper'],
                      items: ['A4', 'A5', 'Letter']
                          .map(
                            (v) => DropdownMenuItem(value: v, child: Text(v)),
                          )
                          .toList(),
                      onChanged: (v) => change(() => layout['paper'] = v),
                    ),
                    DropdownButton<String>(
                      value: layout['orientation'],
                      items: const [
                        DropdownMenuItem(
                          value: 'portrait',
                          child: Text('Portrait'),
                        ),
                        DropdownMenuItem(
                          value: 'landscape',
                          child: Text('Landscape'),
                        ),
                      ],
                      onChanged: (v) => change(() => layout['orientation'] = v),
                    ),
                    FilterChip(
                      label: const Text('Fit'),
                      selected: layout['scale'] == 'fit',
                      onSelected: (v) =>
                          change(() => layout['scale'] = v ? 'fit' : 'actual'),
                    ),
                    IconButton(
                      tooltip: 'Trim edges',
                      onPressed: trim,
                      icon: const Icon(Icons.crop),
                    ),
                    IconButton(
                      tooltip: 'Rotate page',
                      onPressed: () => change(
                        () => editPage(
                          'rotation',
                          ((n(pageEdit['rotation']).toInt() + 90 + 180) % 360) -
                              180,
                        ),
                      ),
                      icon: const Icon(Icons.rotate_right),
                    ),
                  ],
                ),
              ),
            if (widget.editable)
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  IconButton(
                    onPressed: page > 1 ? () => setState(() => page--) : null,
                    icon: const Icon(Icons.chevron_left),
                  ),
                  Text('Page $page of $total'),
                  IconButton(
                    onPressed: page < total
                        ? () => setState(() => page++)
                        : null,
                    icon: const Icon(Icons.chevron_right),
                  ),
                  TextButton(
                    onPressed: total > 1
                        ? () => change(
                            () => editPage(
                              'removed',
                              pageEdit['removed'] != true,
                            ),
                          )
                        : null,
                    child: Text(
                      pageEdit['removed'] == true ? 'Restore' : 'Remove',
                    ),
                  ),
                ],
              ),
            Expanded(
              child: FutureBuilder<Uint8List>(
                future: preview,
                builder: (context, snapshot) {
                  if (snapshot.connectionState != ConnectionState.done) {
                    return const Center(child: CircularProgressIndicator());
                  }
                  if (snapshot.hasError) {
                    return Padding(
                      padding: const EdgeInsets.all(18),
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Notice(errorText(snapshot.error!), error: true),
                          OutlinedButton(
                            onPressed: () => change(() {}),
                            child: const Text('Retry preview'),
                          ),
                        ],
                      ),
                    );
                  }
                  final bytes = snapshot.data!;
                  if (!widget.editable && !isPdf) {
                    return InteractiveViewer(
                      child: Image.memory(
                        bytes,
                        fit: BoxFit.contain,
                        errorBuilder: (_, _, _) =>
                            const Text('Photo preview unavailable.'),
                      ),
                    );
                  }
                  return PdfPreview(
                    key: ValueKey(preview),
                    build: (_) => bytes,
                    allowPrinting: false,
                    allowSharing: false,
                    canChangePageFormat: false,
                    canChangeOrientation: false,
                    canDebug: false,
                    useActions: false,
                    pdfFileName: file['name']?.toString(),
                  );
                },
              ),
            ),
            if (widget.editable)
              Padding(
                padding: const EdgeInsets.all(16),
                child: SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: () => Navigator.pop(context, layout),
                    child: const Text('Save layout'),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Future<void> trim() async {
    final values = Json.from(
      layout['trim'] ?? {'left': 0, 'top': 0, 'right': 0, 'bottom': 0},
    );
    final result = await showDialog<Json>(
      context: context,
      builder: (c) => StatefulBuilder(
        builder: (c, set) => AlertDialog(
          title: const Text('Trim edges'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (final edge in ['left', 'top', 'right', 'bottom']) ...[
                  Text(
                    '${edge[0].toUpperCase()}${edge.substring(1)} ${values[edge]}%',
                  ),
                  Slider(
                    value: n(values[edge]).toDouble(),
                    max: 40,
                    divisions: 40,
                    onChanged: (v) => set(() => values[edge] = v.round()),
                  ),
                ],
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(c),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(c, values),
              child: const Text('Apply'),
            ),
          ],
        ),
      ),
    );
    if (result != null) change(() => layout['trim'] = result);
  }
}
