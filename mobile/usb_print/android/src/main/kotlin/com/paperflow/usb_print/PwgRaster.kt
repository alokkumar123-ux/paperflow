package com.paperflow.usb_print

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import kotlin.math.roundToInt

/** PWG 5102.4 simplex, 8-bit sRGB or sGray, at a negotiated printer resolution. */
internal object PwgRaster {
    fun encode(context:Context,pdf:ByteArray,media:String,dpi:Int,color:Boolean):ByteArray {
        val (mmW,mmH)=when(media){"iso_a5_148x210mm"->148.0 to 210.0;"na_letter_8.5x11in"->215.9 to 279.4;else->210.0 to 297.0}
        val w=(mmW*dpi/25.4).roundToInt();val h=(mmH*dpi/25.4).roundToInt();val channels=if(color)3 else 1
        if(w.toLong()*h>40000000L)throw IOException("Raster exceeds the phone's print resolution limit.")
        val file=File.createTempFile("paperflow-pwg", ".pdf", context.cacheDir)
        val output=ByteArrayOutputStream();output.write(byteArrayOf(0x52,0x61,0x53,0x32))
        try {
            file.writeBytes(pdf)
            PdfRenderer(ParcelFileDescriptor.open(file,ParcelFileDescriptor.MODE_READ_ONLY)).use { renderer ->
                for(index in 0 until renderer.pageCount) renderer.openPage(index).use { page ->
                    val header=ByteBuffer.allocate(1796)
                    fun string(offset:Int,value:String){val bytes=value.toByteArray(Charsets.US_ASCII);header.position(offset);header.put(bytes,0,minOf(63,bytes.size))}
                    fun field(offset:Int,value:Int){header.putInt(offset,value)}
                    string(0,"PwgRaster");string(1732,media);field(276,dpi);field(280,dpi);field(340,1);field(352,(mmW*72/25.4).roundToInt());field(356,(mmH*72/25.4).roundToInt());field(372,w);field(376,h);field(384,8);field(388,channels*8);field(392,w*channels);field(400,if(color)19 else 18);field(420,channels);field(452,renderer.pageCount);field(456,1);field(460,1)
                    output.write(header.array())
                    val bitmap=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888)
                    try {
                        bitmap.eraseColor(Color.WHITE)
                        val margin=(dpi*0.25).roundToInt();val rotated=page.width>page.height
                        val rw=if(rotated)page.height else page.width;val rh=if(rotated)page.width else page.height
                        val scale=minOf((w-2*margin).toFloat()/rw,(h-2*margin).toFloat()/rh)
                        val matrix=Matrix()
                        if(rotated){matrix.setRotate(90f);matrix.postTranslate(page.height.toFloat(),0f)}
                        matrix.postScale(scale,scale);matrix.postTranslate((w-rw*scale)/2,(h-rh*scale)/2)
                        page.render(bitmap,null,matrix,PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                        val pixels=IntArray(w);val row=ByteArray(w*channels)
                        for(y in 0 until h){
                            bitmap.getPixels(pixels,0,w,0,y,w,1);var offset=0
                            for(pixel in pixels){val r=Color.red(pixel);val g=Color.green(pixel);val b=Color.blue(pixel);if(color){row[offset++]=r.toByte();row[offset++]=g.toByte();row[offset++]=b.toByte()}else row[offset++]=((r*299+g*587+b*114)/1000).toByte()}
                            output.write(0) // one copy of this raster row
                            encodeRow(output,row,channels)
                            if(output.size()>32*1024*1024)throw IOException("Raster job is too large for one mobile submission. Use smaller print files.")
                        }
                    } finally {bitmap.recycle()}
                }
            }
            return output.toByteArray()
        } finally {file.delete()}
    }
    /** PackBits-like pixel runs. Identical pixels are compressed, literal runs max 128. */
    internal fun encodeRow(output:ByteArrayOutputStream,row:ByteArray,channels:Int) {
        val count=row.size/channels;var pos=0
        fun equal(a:Int,b:Int):Boolean {for(c in 0 until channels)if(row[a*channels+c]!=row[b*channels+c])return false;return true}
        while(pos<count){
            var run=1;while(run<128 && pos+run<count && equal(pos,pos+run))run++
            if(run>1 || pos==count-1){output.write(run-1);output.write(row,pos*channels,channels);pos+=run;continue}
            val start=pos;pos++
            while(pos<count && pos-start<128 && (pos+1==count || !equal(pos,pos+1)))pos++
            val length=pos-start
            if(length==1){output.write(0);output.write(row,start*channels,channels)}else{output.write(257-length);output.write(row,start*channels,length*channels)}
        }
    }
}
