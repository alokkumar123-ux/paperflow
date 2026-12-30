# PaperFlow USB transport

Android-only Flutter plugin. Enumerates USB printer-class interfaces, requests Android USB permission, reads IEEE 1284 device IDs, and writes to bulk OUT endpoints on a background thread. Compatible devices explicitly advertising PCL5/5e/5c can receive monochrome simplex raster pages. PDF/PJL devices receive color or rasterized grayscale simplex PDF jobs. Unsupported command sets and settings are rejected before a paid print attempt is claimed. USB acceptance indicates transmission, not verified physical output.

The Canon PIXMA G2010 is host-based and requires a model-specific driver. This plugin can identify its USB interface and command set but does not implement Canon's proprietary raster language. No third-party GPL driver code is included. Device IDs are diagnostic evidence for selecting and testing subsequent drivers.

Version 1.0.3 adds IPP-over-USB (USB printer protocol 4) with framed HTTP responses, PDF or negotiated PWG raster documents, and capability checks for media, color, copies and duplex. PWG raster is simplex, sRGB/sGray only. Explicit PostScript devices support simplex RGB/grayscale raster jobs. Reconnect after a malformed or timed-out response and inspect any existing job before resubmission. These standard-language drivers still require a physical compatibility test per model.
