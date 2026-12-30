import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'api.dart';

/// IPP Print-Job, with attribute fidelity so unsupported paid settings fail visibly.
class IppPrinter {
  IppPrinter(this.address);
  final String address;
  Uri get uri {
    final parsed = Uri.parse(address.trim());
    if (!['ipp', 'ipps'].contains(parsed.scheme) ||
        parsed.host.isEmpty ||
        parsed.userInfo.isNotEmpty ||
        parsed.path.isEmpty ||
        parsed.hasQuery ||
        parsed.hasFragment) {
      throw Exception(
        'Enter an IPP printer address, such as ipp://192.168.1.20/ipp/print.',
      );
    }
    final ip = InternetAddress.tryParse(parsed.host);
    final local =
        parsed.host.endsWith('.local') ||
        (ip != null &&
            ip.type == InternetAddressType.IPv4 &&
            (ip.rawAddress[0] == 10 ||
                (ip.rawAddress[0] == 192 && ip.rawAddress[1] == 168) ||
                (ip.rawAddress[0] == 172 &&
                    ip.rawAddress[1] >= 16 &&
                    ip.rawAddress[1] <= 31)));
    if (!local) throw Exception('Use a printer on your local Wi-Fi network.');
    return parsed;
  }

  Uri get transport => uri.replace(
    scheme: uri.scheme == 'ipps' ? 'https' : 'http',
    port: uri.hasPort ? uri.port : 631,
  );
  Future<void> test() async => _send(0x000b, null, const {});
  Future<void> print(Uint8List pdf, Json options) async =>
      _send(0x0002, pdf, options);
  Future<void> _send(int operation, Uint8List? pdf, Json options) async {
    final request = BytesBuilder();
    void short(int value) => request.add([value >> 8 & 255, value & 255]);
    void integer(int value) => request.add([
      value >> 24 & 255,
      value >> 16 & 255,
      value >> 8 & 255,
      value & 255,
    ]);
    void attr(int tag, String name, List<int> value) {
      request.addByte(tag);
      final encoded = utf8.encode(name);
      short(encoded.length);
      request.add(encoded);
      short(value.length);
      request.add(value);
    }

    void text(int tag, String key, String value) =>
        attr(tag, key, utf8.encode(value));
    List<int> number(int value) => [
      value >> 24 & 255,
      value >> 16 & 255,
      value >> 8 & 255,
      value & 255,
    ];
    request.add([1, 1]);
    short(operation);
    integer(1);
    request.addByte(1);
    text(0x47, 'attributes-charset', 'utf-8');
    text(0x48, 'attributes-natural-language', 'en');
    text(0x45, 'printer-uri', uri.toString());
    text(0x42, 'requesting-user-name', 'PaperFlow');
    if (pdf != null) {
      text(0x42, 'job-name', options['jobName']?.toString() ?? 'PaperFlow');
      text(0x49, 'document-format', 'application/pdf');
      attr(0x22, 'ipp-attribute-fidelity', [1]);
      request.addByte(2);
      attr(0x21, 'copies', number((options['copies'] as num?)?.toInt() ?? 1));
      text(
        0x44,
        'sides',
        options['duplex'] == 'long-edge' ? 'two-sided-long-edge' : 'one-sided',
      );
      text(
        0x44,
        'print-color-mode',
        options['colorType'] == 'color' ? 'color' : 'monochrome',
      );
      final size = options['size'] as Map?;
      final width = size?['width'];
      text(
        0x44,
        'media',
        width == 148
            ? 'iso_a5_148x210mm'
            : width == 215.9
            ? 'na_letter_8.5x11in'
            : 'iso_a4_210x297mm',
      );
      if (options['orientation'] != null) {
        attr(
          0x23,
          'orientation-requested',
          number(options['orientation'] == 'landscape' ? 4 : 3),
        );
      }
    }
    request.addByte(3);
    if (pdf != null) request.add(pdf);
    final client = http.Client();
    try {
      final response = await client
          .post(
            transport,
            headers: {'Content-Type': 'application/ipp'},
            body: request.takeBytes(),
          )
          .timeout(const Duration(seconds: 45));
      final bytes = response.bodyBytes;
      if (response.statusCode != 200 ||
          bytes.length < 8 ||
          bytes[0] < 1 ||
          bytes[0] > 2) {
        throw Exception('Printer did not return a valid IPP response.');
      }
      final status = (bytes[2] << 8) | bytes[3];
      if (status != 0) {
        throw Exception(
          'Printer rejected or changed job settings (IPP 0x${status.toRadixString(16)}). Check the printer queue.',
        );
      }
    } finally {
      client.close();
    }
  }
}
