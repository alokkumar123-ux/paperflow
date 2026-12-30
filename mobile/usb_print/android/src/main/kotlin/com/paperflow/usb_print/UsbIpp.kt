package com.paperflow.usb_print

import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.Locale

/** IPP over USB protocol 4. Consume one entire HTTP response for each request. */
internal class UsbIpp(private val conn: UsbDeviceConnection, private val out: UsbEndpoint, private val input: UsbEndpoint) {
    private var requestId = 0
    private val uri = "ipp://localhost/ipp/print"
    private fun write(bytes: ByteArray) {
        var offset = 0
        while (offset < bytes.size) {
            val count = conn.bulkTransfer(out, bytes, offset, minOf(16384, bytes.size - offset), 15000)
            if(count <= 0) throw IOException("USB IPP transfer interrupted; reconnect the printer and check its queue.")
            offset += count
        }
    }
    private class UsbInput(private val conn: UsbDeviceConnection, private val endpoint: UsbEndpoint) : InputStream() {
        private val buffer = ByteArray(16384)
        private var pos = 0; private var end = 0
        override fun read(): Int {
            if(pos == end) refill()
            return buffer[pos++].toInt() and 255
        }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if(len == 0) return 0
            if(pos == end) refill()
            val count = minOf(len, end - pos); buffer.copyInto(b, off, pos, pos + count); pos += count; return count
        }
        private fun refill() {
            val count = conn.bulkTransfer(endpoint, buffer, buffer.size, 30000)
            if(count <= 0) throw IOException("USB printer response timed out. Check the printer and reconnect before retrying.")
            pos = 0; end = count
        }
    }
    private fun line(stream: InputStream): String {
        val value = ByteArrayOutputStream()
        while(value.size() <= 8192) {
            val byte = stream.read()
            if(byte == -1) throw IOException("Incomplete USB HTTP response.")
            if(byte == 10) return value.toString(Charsets.US_ASCII.name()).trimEnd('\r')
            value.write(byte)
        }
        throw IOException("USB HTTP header too large.")
    }
    private fun readExact(stream: InputStream, count: Int): ByteArray {
        if(count !in 0..(4*1024*1024)) throw IOException("Unexpected USB IPP response length.")
        val data = ByteArray(count); var offset = 0
        while(offset < count) { val n=stream.read(data,offset,count-offset); if(n<=0) throw IOException("Incomplete USB IPP response."); offset+=n }
        return data
    }
    private fun readResponse(): ByteArray {
        val stream = UsbInput(conn,input)
        repeat(5) {
            val status = line(stream).split(' ').getOrNull(1)?.toIntOrNull() ?: throw IOException("Invalid USB HTTP response.")
            val headers = mutableMapOf<String,String>()
            var complete = false
            for(i in 0 until 100) {
                val h = line(stream); if(h.isEmpty()) { complete=true; break }
                val split = h.indexOf(':'); if(split<=0) throw IOException("Invalid USB HTTP header.")
                headers[h.substring(0,split).lowercase(Locale.ROOT)] = h.substring(split+1).trim()
            }
            if(!complete) throw IOException("Too many USB HTTP headers.")
            if(status in 100..199) return@repeat
            val body = if(headers["transfer-encoding"]?.lowercase(Locale.ROOT)?.contains("chunked") == true) {
                val output=ByteArrayOutputStream()
                while(true) {
                    val size=line(stream).substringBefore(';').trim().toIntOrNull(16) ?: throw IOException("Invalid USB HTTP chunk.")
                    if(size==0) { var end=false; for(i in 0 until 100) if(line(stream).isEmpty()) { end=true; break }; if(!end) throw IOException("Too many USB trailers."); break }
                    if(size<0 || output.size().toLong()+size>4*1024*1024) throw IOException("USB IPP response too large.")
                    output.write(readExact(stream,size)); if(line(stream).isNotEmpty()) throw IOException("Invalid USB HTTP chunk ending.")
                }
                output.toByteArray()
            } else readExact(stream,headers["content-length"]?.toIntOrNull() ?: throw IOException("Printer did not provide a framed HTTP response."))
            if(status != 200) throw IOException("USB printer returned HTTP $status.")
            return body
        }
        throw IOException("USB printer did not return a final response.")
    }
    private fun request(operation: Int, pdf: ByteArray? = null, options: Map<String,Any> = emptyMap()): Map<String,List<ByteArray>> {
        val id=++requestId
        val buffer=ByteArrayOutputStream(); val data=DataOutputStream(buffer)
        fun attr(tag:Int,name:String,value:ByteArray) { val key=name.toByteArray(Charsets.UTF_8); data.writeByte(tag);data.writeShort(key.size);data.write(key);data.writeShort(value.size);data.write(value) }
        fun text(tag:Int,name:String,value:String)=attr(tag,name,value.toByteArray(Charsets.UTF_8))
        fun number(tag:Int,name:String,value:Int)=attr(tag,name,java.nio.ByteBuffer.allocate(4).putInt(value).array())
        data.writeByte(1);data.writeByte(1);data.writeShort(operation);data.writeInt(id);data.writeByte(1)
        text(0x47,"attributes-charset","utf-8");text(0x48,"attributes-natural-language","en");text(0x45,"printer-uri",uri);text(0x42,"requesting-user-name","PaperFlow")
        if(pdf != null) { text(0x42,"job-name","PaperFlow print order");text(0x49,"document-format",options["format"] as String);attr(0x22,"ipp-attribute-fidelity",byteArrayOf(1));data.writeByte(2)
            number(0x21,"copies",options["copies"] as Int);text(0x44,"sides",options["sides"] as String);text(0x44,"print-color-mode",options["color"] as String);text(0x44,"media",options["media"] as String);if(options["dpi"]!=null){val dpi=options["dpi"] as Int;attr(0x32,"printer-resolution",java.nio.ByteBuffer.allocate(9).putInt(dpi).putInt(dpi).put(3).array())}
        } else {
            val requested=listOf("document-format-supported","copies-supported","sides-supported","print-color-mode-supported","media-supported","pwg-raster-document-type-supported","pwg-raster-document-resolution-supported")
            requested.forEachIndexed { i,value -> text(0x44,if(i==0)"requested-attributes" else "",value) }
        }
        data.writeByte(3);data.flush()
        val attributes=buffer.toByteArray();val length=attributes.size.toLong()+(pdf?.size?:0)
        write("POST /ipp/print HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/ipp\r\nContent-Length: $length\r\nConnection: keep-alive\r\n\r\n".toByteArray(Charsets.US_ASCII));write(attributes);if(pdf!=null)write(pdf)
        val response=readResponse();if(response.size<8)throw IOException("Invalid IPP response.")
        val reader=java.io.DataInputStream(response.inputStream());reader.readUnsignedShort(); val code=reader.readUnsignedShort();if(reader.readInt()!=id)throw IOException("Unexpected IPP response ID. Reconnect printer.")
        if(code!=0)throw IOException("IPP printer rejected or modified the job (0x${code.toString(16)}). Check the printer queue.")
        val values=mutableMapOf<String,MutableList<ByteArray>>();var name=""
        while(reader.available()>0) {val tag=reader.readUnsignedByte();if(tag==3)break;if(tag<16){name="";continue};val key=ByteArray(reader.readUnsignedShort());reader.readFully(key);if(key.isNotEmpty())name=String(key,Charsets.UTF_8);val value=ByteArray(reader.readUnsignedShort());reader.readFully(value);if(name.isNotEmpty())values.getOrPut(name){mutableListOf()}.add(value)}
        return values
    }
    private fun strings(attrs:Map<String,List<ByteArray>>,key:String)=attrs[key].orEmpty().map{String(it,Charsets.UTF_8)}
    fun capabilities():Map<String,List<ByteArray>> { val result=request(0x000b);if(strings(result,"document-format-supported").none{it=="application/pdf"||it=="image/pwg-raster"})throw IOException("IPP-over-USB detected. The printer requires an unsupported document format.");return result }
    fun options(attrs:Map<String,List<ByteArray>>,color:String,duplex:String,copies:Int,paper:String):Map<String,Any> {
        val sides=if(duplex=="long-edge")"two-sided-long-edge" else "one-sided";val colorMode=if(color=="color")"color" else "monochrome"
        val media=when(paper){"A5"->"iso_a5_148x210mm";"Letter"->"na_letter_8.5x11in";else->"iso_a4_210x297mm"}
        if(sides !in strings(attrs,"sides-supported"))throw IOException("IPP printer does not advertise $sides.")
        if(colorMode !in strings(attrs,"print-color-mode-supported"))throw IOException("IPP printer does not advertise $colorMode.")
        if(media !in strings(attrs,"media-supported"))throw IOException("IPP printer does not advertise the selected paper size.")
        val range=attrs["copies-supported"]?.firstOrNull(); val max=if(range?.size==8)java.nio.ByteBuffer.wrap(range).getInt(4)else 1
        if(copies !in 1..max)throw IOException("IPP printer does not support this number of copies.")
        val settings=mutableMapOf<String,Any>("copies" to copies,"sides" to sides,"color" to colorMode,"media" to media,"format" to "application/pdf")
        if("application/pdf" !in strings(attrs,"document-format-supported")){
            if(duplex!="one-sided")throw IOException("PWG raster USB supports single-sided printing only in this release.")
            val type=if(color=="color")"srgb_8" else "sgray_8";if(type !in strings(attrs,"pwg-raster-document-type-supported"))throw IOException("Printer does not advertise raster type $type.")
            val resolutions=attrs["pwg-raster-document-resolution-supported"].orEmpty().mapNotNull{if(it.size==9 && it[8].toInt()==3){val b=java.nio.ByteBuffer.wrap(it);val x=b.int;val y=b.int;if(x==y && x in 150..300)x else null}else null}
            val dpi=resolutions.minByOrNull{kotlin.math.abs(it-300)}?:throw IOException("Printer does not advertise a mobile-compatible raster resolution.")
            settings["format"]="image/pwg-raster";settings["dpi"]=dpi
        }
        return settings
    }
    fun print(pdf:ByteArray,options:Map<String,Any>) {request(0x0002,pdf,options)}
}
