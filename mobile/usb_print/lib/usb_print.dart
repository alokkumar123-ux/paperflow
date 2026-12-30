import 'package:flutter/services.dart';

class UsbPrinter {
  UsbPrinter(this.address);
  final String address;
  static const _channel = MethodChannel('paperflow/usb_print');
  static Future<List<Map<String, dynamic>>> list() async =>
      (await _channel.invokeListMethod<Map>('list') ?? [])
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
  Future<void> permit() async {
    await _channel.invokeMethod('permission', {'key': address});
  }

  Future<Map<String, dynamic>> inspect() async => Map<String, dynamic>.from(
    (await _channel.invokeMapMethod('inspect', {'key': address}))!,
  );
  Future<void> test() async {
    final info = await inspect();
    if (info['language'] == 'unsupported') {
      throw Exception(
        'USB detected, but its command set requires a model-specific driver. ${info['deviceId']}',
      );
    }
  }

  Future<void> validate(Map<String, dynamic> options) async {
    await _channel.invokeMethod('validate', _settings(options));
  }

  Map<String, dynamic> _settings(Map<String, dynamic> options) => {
    'key': address,
    'color': options['colorType'] ?? 'grayscale',
    'duplex': options['duplex'] ?? 'one-sided',
    'copies': (options['copies'] as num?)?.toInt() ?? 1,
    'paper': options['size']?['width'] == 148
        ? 'A5'
        : options['size']?['width'] == 215.9
        ? 'Letter'
        : 'A4',
  };
  Future<void> print(Uint8List pdf, Map<String, dynamic> options) async {
    await _channel.invokeMethod('print', {..._settings(options), 'pdf': pdf});
  }
}
