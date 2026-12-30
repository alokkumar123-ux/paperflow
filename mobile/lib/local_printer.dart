import 'dart:typed_data';

import 'package:usb_print/usb_print.dart';

import 'ipp.dart';
import 'api.dart';

class LocalPrinter {
  LocalPrinter(this.address);
  final String address;
  bool get usb => address.startsWith('usb:');
  Future<void> test() =>
      usb ? UsbPrinter(address).test() : IppPrinter(address).test();
  Future<void> validate(Json order) async {
    if (usb) {
      await UsbPrinter(address).validate({
        'colorType': order['color'] == 'color' ? 'color' : 'grayscale',
        'duplex': order['sides'] == 'duplex' ? 'long-edge' : 'one-sided',
        'copies': order['copies'] ?? 1,
        'size': order['printPaper']?['size'],
      });
    }
  }

  Future<void> print(Uint8List pdf, Json options) => usb
      ? UsbPrinter(address).print(pdf, options)
      : IppPrinter(address).print(pdf, options);
  Future<String> testColor() async =>
      usb && (await UsbPrinter(address).inspect())['language'] == 'pdf'
      ? 'color'
      : 'grayscale';
}
