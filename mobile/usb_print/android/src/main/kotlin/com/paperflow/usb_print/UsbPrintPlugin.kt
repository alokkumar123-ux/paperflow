package com.paperflow.usb_print

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.graphics.pdf.PdfDocument
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.Rect
import java.io.ByteArrayOutputStream
import android.hardware.usb.*
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors

/** Registered with the UI engine and the foreground printing engine. */
class UsbPrintPlugin : FlutterPlugin, MethodChannel.MethodCallHandler {
    private lateinit var context: Context
    private lateinit var channel: MethodChannel
    private val manager get() = context.getSystemService(Context.USB_SERVICE) as UsbManager
    private val main = Handler(Looper.getMainLooper())
    private val permissionAction get() = "${context.packageName}.USB_PRINT_PERMISSION"
    private var pending: MethodChannel.Result? = null
    private var permissionDevice: String? = null
    companion object { private val executor = Executors.newSingleThreadExecutor() }

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action != permissionAction) return
            val device = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java) else @Suppress("DEPRECATION") intent.getParcelableExtra<UsbDevice>(UsbManager.EXTRA_DEVICE)
            if (device == null || device.deviceName != permissionDevice) return
            val result = pending ?: return
            pending = null; permissionDevice = null
            if (manager.hasPermission(device)) result.success(true) else result.error("permission", "USB permission was denied.", null)
        }
    }
    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        context = binding.applicationContext; channel = MethodChannel(binding.binaryMessenger, "paperflow/usb_print"); channel.setMethodCallHandler(this)
        if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, IntentFilter(permissionAction), Context.RECEIVER_NOT_EXPORTED) else @Suppress("DEPRECATION") context.registerReceiver(receiver, IntentFilter(permissionAction))
    }
    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel.setMethodCallHandler(null); context.unregisterReceiver(receiver); pending?.error("detached", "USB request cancelled.", null); pending = null
    }
    private fun printerInterface(device: UsbDevice): UsbInterface? = (0 until device.interfaceCount).map(device::getInterface).sortedByDescending { it.interfaceProtocol == 4 }.firstOrNull { intf -> intf.interfaceClass == UsbConstants.USB_CLASS_PRINTER && (0 until intf.endpointCount).map(intf::getEndpoint).any { it.direction == UsbConstants.USB_DIR_OUT && it.type == UsbConstants.USB_ENDPOINT_XFER_BULK } }
    private fun devices() = manager.deviceList.values.filter { printerInterface(it) != null }
    private fun device(key: String): UsbDevice {
        val ids = key.removePrefix("usb:").split(":")
        if (!key.startsWith("usb:") || ids.size < 2) throw IOException("Invalid USB printer selection.")
        val matching = devices().filter { it.vendorId.toString() == ids[0] && it.productId.toString() == ids[1] }
        val exact = matching.firstOrNull { it.deviceName == ids.drop(2).joinToString(":") }
        return exact ?: matching.singleOrNull() ?: throw IOException("Reconnect the selected USB printer. If multiple identical printers are connected, select it again.")
    }
    private fun key(d: UsbDevice) = "usb:${d.vendorId}:${d.productId}:${d.deviceName}"
    private fun <T> withPrinter(d: UsbDevice, block: (UsbDeviceConnection, UsbInterface, UsbEndpoint) -> T): T {
        if (!manager.hasPermission(d)) throw IOException("Allow USB access in Printer settings first.")
        val intf = printerInterface(d) ?: throw IOException("USB printer interface unavailable.")
        val out = (0 until intf.endpointCount).map(intf::getEndpoint).first { it.direction == UsbConstants.USB_DIR_OUT && it.type == UsbConstants.USB_ENDPOINT_XFER_BULK }
        val conn = manager.openDevice(d) ?: throw IOException("Cannot open USB printer.")
        try {
            if (!conn.claimInterface(intf, true)) throw IOException("USB printer is busy.")
            try { if (intf.alternateSetting != 0 && !conn.setInterface(intf)) throw IOException("Cannot select USB printer interface."); return block(conn, intf, out) } finally { conn.releaseInterface(intf) }
        } finally { conn.close() }
    }
    private fun identity(d: UsbDevice, conn: UsbDeviceConnection, intf: UsbInterface): String {
        val buf = ByteArray(2048)
        val count = conn.controlTransfer(0xa1, 0, d.getConfiguration(0).id, (intf.id shl 8) or intf.alternateSetting, buf, buf.size, 3000)
        if (count < 2) return ""
        val len = minOf(count, ((buf[0].toInt() and 255) shl 8) or (buf[1].toInt() and 255))
        return if (len > 2) String(buf, 2, len - 2, Charsets.ISO_8859_1).trim('\u0000', ' ') else ""
    }
    private fun language(id: String): String {
        val commands = id.split(';').firstOrNull { it.trim().substringBefore(':').uppercase() in listOf("CMD", "COMMAND SET") }?.substringAfter(':')?.split(',')?.map { it.trim().uppercase().replace(" ", "") } ?: emptyList()
        return when {
            commands.any { it == "PDF" || it == "PDFDIRECT" } && commands.contains("PJL") -> "pdf"
            commands.any { it in listOf("POSTSCRIPT", "POSTSCRIPT2", "POSTSCRIPT3", "PS", "PS2", "PS3") } -> "postscript"
            commands.any { it in listOf("PCL5", "PCL5E", "PCL5C") } -> "pcl5"
            else -> "unsupported"
        }
    }
    private fun ipp(conn:UsbDeviceConnection,intf:UsbInterface,out:UsbEndpoint): UsbIpp {
        val input=(0 until intf.endpointCount).map(intf::getEndpoint).firstOrNull { it.direction==UsbConstants.USB_DIR_IN && it.type==UsbConstants.USB_ENDPOINT_XFER_BULK } ?: throw IOException("USB IPP input endpoint missing.")
        return UsbIpp(conn,out,input)
    }
    private fun inspect(d: UsbDevice): Map<String, Any> = withPrinter(d) { conn, intf, out ->
        val id = identity(d, conn, intf)
        val lang = if(intf.interfaceProtocol == 4) { ipp(conn,intf,out).capabilities(); "ipp-usb" } else language(id)
        mapOf("language" to lang, "deviceId" to id, "name" to (d.productName ?: "USB printer"), "vendorId" to d.vendorId, "productId" to d.productId)
    }
    private fun validate(d:UsbDevice,call:MethodCall) = withPrinter(d) { conn,intf,out ->
        val color=call.argument<String>("color")?:"grayscale";val duplex=call.argument<String>("duplex")?:"one-sided";val copies=call.argument<Int>("copies")?:1
        if(intf.interfaceProtocol==4) {val driver=ipp(conn,intf,out);driver.options(driver.capabilities(),color,duplex,copies,call.argument<String>("paper")?:"A4")}
        else checkSettings(language(identity(d,conn,intf)),color,duplex,copies)
        true
    }
    private fun checkSettings(lang: String, color: String, duplex: String, copies: Int) {
        if (lang == "unsupported") throw IOException("This printer needs a model-specific driver. Its USB command set is not supported yet.")
        if (duplex != "one-sided") throw IOException("Automatic USB duplex is not supported for this printer profile.")
        if (lang == "pcl5" && color != "grayscale") throw IOException("This USB PCL profile supports black-and-white only.")
        if (copies !in 1..100) throw IOException("Invalid number of copies.")
    }
    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        if (call.method == "list") {
            result.success(devices().map { mapOf("key" to key(it), "name" to (it.productName ?: "USB printer ${it.vendorId}:${it.productId}"), "permission" to manager.hasPermission(it)) }); return
        }
        if (call.method == "permission") {
            try {
                val d = device(call.argument<String>("key") ?: "")
                if (manager.hasPermission(d)) { result.success(true); return }
                if (pending != null) throw IOException("USB permission request already active.")
                pending = result; permissionDevice = d.deviceName
                val intent = PendingIntent.getBroadcast(context, 22, Intent(permissionAction).setPackage(context.packageName), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
                manager.requestPermission(d, intent)
                main.postDelayed({ if (pending === result) { pending = null; permissionDevice = null; result.error("timeout", "USB permission timed out.", null) } }, 60000)
            } catch (e: Exception) { pending = null; permissionDevice = null; result.error("usb", e.message, null) }; return
        }
        executor.execute {
            try {
                val d = device(call.argument<String>("key") ?: "")
                val value: Any = when (call.method) {
                    "inspect" -> inspect(d)
                    "validate" -> validate(d,call)
                    "print" -> { print(d, call); true }
                    else -> throw IOException("Unknown USB command.")
                }
                main.post { result.success(value) }
            } catch (e: Exception) { main.post { result.error("usb", e.message ?: "USB printing failed.", null) } }
        }
    }
    private fun grayscalePdf(bytes: ByteArray): ByteArray {
        val file = File.createTempFile("paperflow-gray", ".pdf", context.cacheDir)
        try {
            file.writeBytes(bytes)
            val output = ByteArrayOutputStream()
            val document = PdfDocument()
            try {
                PdfRenderer(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)).use { renderer ->
                    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply {
                        colorFilter = ColorMatrixColorFilter(ColorMatrix().apply { setSaturation(0f) })
                    }
                    for (index in 0 until renderer.pageCount) renderer.openPage(index).use { source ->
                        val width = source.width; val height = source.height
                        val density = minOf(300f / 72f, 3508f / maxOf(width, height))
                        val bitmap = Bitmap.createBitmap(maxOf(1, (width*density).toInt()), maxOf(1, (height*density).toInt()), Bitmap.Config.ARGB_8888)
                        try {
                            bitmap.eraseColor(Color.WHITE)
                            source.render(bitmap, null, Matrix().apply { setScale(density, density) }, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                            val page = document.startPage(PdfDocument.PageInfo.Builder(width, height, index + 1).create())
                            page.canvas.drawBitmap(bitmap, null, Rect(0, 0, width, height), paint)
                            document.finishPage(page)
                        } finally { bitmap.recycle() }
                    }
                }
                document.writeTo(output)
            } finally { document.close() }
            return output.toByteArray()
        } finally { file.delete() }
    }
    /** Raster PostScript jobs use explicit page geometry and per-page grayscale or RGB data. */
    private fun postscript(pdf:ByteArray, color:String, copies:Int, paper:String, send:(String)->Unit) {
        val file=File.createTempFile("paperflow-ps", ".pdf",context.cacheDir)
        val hex="0123456789ABCDEF"
        try {
            file.writeBytes(pdf)
            PdfRenderer(ParcelFileDescriptor.open(file,ParcelFileDescriptor.MODE_READ_ONLY)).use { renderer ->
                send("%!PS-Adobe-3.0\n%%Pages: ${renderer.pageCount*copies}\n%%EndComments\n")
                var printed=0
                repeat(copies) {
                    for(index in 0 until renderer.pageCount) renderer.openPage(index).use { source ->
                        val (shortPt,longPt)=when(paper){"A5"->420 to 595;"Letter"->612 to 792;else->595 to 842}
                        val landscape=source.width>source.height;val pageW=if(landscape)longPt else shortPt;val pageH=if(landscape)shortPt else longPt
                        val printW=pageW-36;val printH=pageH-36;val w=printW*200/72;val h=printH*200/72
                        val rgb=color=="color";val rowBytes=w*(if(rgb)3 else 1)
                        val bitmap=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888)
                        try {
                            bitmap.eraseColor(Color.WHITE);val scale=minOf(w.toFloat()/source.width,h.toFloat()/source.height)
                            val matrix=Matrix().apply{setScale(scale,scale);postTranslate((w-source.width*scale)/2,(h-source.height*scale)/2)}
                            source.render(bitmap,null,matrix,PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                            printed++;send("%%Page: $printed $printed\n<< /PageSize [$pageW $pageH] >> setpagedevice\ngsave\n18 18 translate\n$printW $printH scale\n/pfrow $rowBytes string def\n$w $h 8 [$w 0 0 -$h 0 $h]\n{currentfile pfrow readhexstring pop}\n${if(rgb)"false 3 colorimage" else "image"}\n")
                            val pixels=IntArray(w)
                            for(y in 0 until h){
                                bitmap.getPixels(pixels,0,w,0,y,w,1);val row=StringBuilder(rowBytes*2+rowBytes/32+1);var column=0
                                fun put(v:Int){row.append(hex[(v shr 4) and 15]);row.append(hex[v and 15]);column+=2;if(column>=64){row.append('\n');column=0}}
                                for(c in pixels){val r=Color.red(c);val g=Color.green(c);val b=Color.blue(c);if(rgb){put(r);put(g);put(b)}else put((r*299+g*587+b*114)/1000)}
                                row.append('\n');send(row.toString())
                            }
                            send("grestore\nshowpage\n")
                        }finally{bitmap.recycle()}
                    }
                }
                send("%%EOF\n")
            }
        }finally{file.delete()}
    }
    private fun print(d: UsbDevice, call: MethodCall) = withPrinter(d) { conn, intf, out ->
        val color = call.argument<String>("color") ?: "grayscale"; val duplex = call.argument<String>("duplex") ?: "one-sided"; val copies = call.argument<Int>("copies") ?: 1
        val pdf = call.argument<ByteArray>("pdf") ?: throw IOException("PDF missing.")
        if(intf.interfaceProtocol == 4) { val driver=ipp(conn,intf,out);val settings=driver.options(driver.capabilities(),color,duplex,copies,call.argument<String>("paper")?:"A4");val document=if(settings["format"]=="image/pwg-raster")PwgRaster.encode(context,pdf,settings["media"] as String,settings["dpi"] as Int,color=="color")else pdf;driver.print(document,settings);return@withPrinter }
        val deviceId=identity(d,conn,intf);val lang=language(deviceId);checkSettings(lang,color,duplex,copies)
        val status = ByteArray(1); val n = conn.controlTransfer(0xa1, 1, 0, intf.id, status, 1, 3000)
        if (n == 1 && ((status[0].toInt() and 0x20) != 0 || (status[0].toInt() and 0x08) == 0)) throw IOException("Printer reports paper out or a printer error.")
        fun send(bytes: ByteArray) {
            var offset = 0
            while (offset < bytes.size) {
                val count = conn.bulkTransfer(out, bytes, offset, minOf(16384, bytes.size - offset), 15000)
                if (count <= 0) throw IOException("USB transmission interrupted. Check the printer before retrying.")
                offset += count
            }
        }
        fun text(s: String) = send(s.toByteArray(Charsets.US_ASCII))
        val esc = "\u001b"
        if (lang == "pdf") {
            val document = if (color == "grayscale") grayscalePdf(pdf) else pdf
            repeat(copies) { text("${esc}%-12345X@PJL ENTER LANGUAGE=PDF\r\n"); send(document); text("\r\n${esc}%-12345X") }
        } else if(lang == "postscript") {
            val pjl=deviceId.uppercase().contains("PJL");if(pjl)text("${esc}%-12345X@PJL ENTER LANGUAGE=POSTSCRIPT\r\n")
            postscript(pdf,color,copies,call.argument<String>("paper")?:"A4",::text)
            text(if(pjl) "${esc}%-12345X" else "\u0004")
        } else {
            val file = File.createTempFile("paperflow", ".pdf", context.cacheDir)
            try {
                file.writeBytes(pdf)
                PdfRenderer(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)).use { renderer ->
                    val media = call.argument<String>("paper") ?: "A4"
                    val dims = when(media) { "A5" -> Triple(1748, 2480, 25); "Letter" -> Triple(2550, 3300, 2); else -> Triple(2480, 3508, 26) }
                    repeat(copies) {
                        for (index in 0 until renderer.pageCount) renderer.openPage(index).use { page ->
                            val landscape = page.width > page.height; val w = (if (landscape) dims.second else dims.first) - 150; val h = (if (landscape) dims.first else dims.second) - 150
                            val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                            try {
                                bmp.eraseColor(Color.WHITE); val scale = minOf(w.toFloat()/page.width, h.toFloat()/page.height)
                                val matrix = Matrix().apply { setScale(scale, scale); postTranslate((w-page.width*scale)/2, (h-page.height*scale)/2) }
                                page.render(bmp, null, matrix, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                                text("${esc}E${esc}&l${dims.third}A${esc}&l${if(landscape) 1 else 0}O${esc}&l0S${esc}*t300R${esc}*r${w}S${esc}*r${h}T${esc}*b0M${esc}*r1A")
                                val pixels = IntArray(w); val row = ByteArray((w+7)/8)
                                for (y in 0 until h) {
                                    bmp.getPixels(pixels, 0, w, 0, y, w, 1); row.fill(0)
                                    for (x in 0 until w) { val c=pixels[x]; if (Color.red(c)*299+Color.green(c)*587+Color.blue(c)*114 < 150000) row[x/8]=(row[x/8].toInt() or (128 shr (x%8))).toByte() }
                                    text("${esc}*b${row.size}W"); send(row)
                                }
                                text("${esc}*rB\u000c${esc}E")
                            } finally { bmp.recycle() }
                        }
                    }
                }
            } finally { file.delete() }
        }
    }
}
