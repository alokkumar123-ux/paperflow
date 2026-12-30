package com.paperflow.usb_print

import kotlin.test.Test
import kotlin.test.assertContentEquals
import java.io.ByteArrayOutputStream

class PwgRasterTest {
    @Test fun repeatedGrayPixels() {
        val out=ByteArrayOutputStream()
        PwgRaster.encodeRow(out, byteArrayOf(10,10,10,10),1)
        assertContentEquals(byteArrayOf(3,10),out.toByteArray())
    }
    @Test fun literalRgbPixelsAndRepeatedTail() {
        val out=ByteArrayOutputStream()
        val input=byteArrayOf(1,2,3,4,5,6,7,8,9,7,8,9)
        PwgRaster.encodeRow(out,input,3)
        assertContentEquals(byteArrayOf(255.toByte(),1,2,3,4,5,6,1,7,8,9),out.toByteArray())
    }
    @Test fun runsAreLimitedTo128Pixels() {
        val out=ByteArrayOutputStream()
        PwgRaster.encodeRow(out,ByteArray(129){42},1)
        assertContentEquals(byteArrayOf(127,42,0,42),out.toByteArray())
    }
}
