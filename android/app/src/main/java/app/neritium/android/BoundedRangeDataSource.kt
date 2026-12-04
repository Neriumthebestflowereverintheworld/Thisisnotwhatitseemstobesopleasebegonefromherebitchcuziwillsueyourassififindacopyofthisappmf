@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
package app.neritium.android

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener

/**
 * googlevideo refuses open-ended `Range` requests on some client identities'
 * URLs (`boundedRangeOnly`: the renderer's Web Audio path already reads those
 * in bounded chunks). ExoPlayer opens its follow-up requests open-ended
 * whenever it does not know a bounded length, which the WebView-frozen
 * background session cannot recover from.
 *
 * This wrapper caps every unbounded request to [BOUNDED_RANGE_CHUNK_BYTES]:
 * `DefaultHttpDataSource` then sends a bounded `Range` itself, and when the
 * chunk is exhausted ExoPlayer re-opens at the next position, which is bounded
 * again. The flag comes from the current item's load payload, so a bounded-only
 * URL and a plain one can follow each other without touching the factory.
 */
internal class BoundedRangeDataSource(
    private val inner: DataSource,
    private val bounded: () -> Boolean,
) : DataSource {
    override fun addTransferListener(transferListener: TransferListener) {
        inner.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
        val spec =
            if (bounded() && dataSpec.length == C.LENGTH_UNSET.toLong()) {
                dataSpec.buildUpon().setLength(BOUNDED_RANGE_CHUNK_BYTES).build()
            } else {
                dataSpec
            }
        return inner.open(spec)
    }

    override fun close() {
        inner.close()
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
        inner.read(buffer, offset, length)

    override fun getUri(): Uri? = inner.uri

    override fun getResponseHeaders(): Map<String, List<String>> = inner.responseHeaders

    companion object {
        /** 2 MiB: far above audio buffering needs, small enough for quick re-opens. */
        const val BOUNDED_RANGE_CHUNK_BYTES = 2L * 1024 * 1024
    }
}

/**
 * [DataSource.Factory] pairing an HTTP factory with the bounded-range flag of
 * the item the player is about to read. The main and crossfade players get
 * separate instances because their concurrent URLs may come from different
 * clients with different requirements.
 */
internal class BoundedRangeDataSourceFactory(
    private val inner: HttpDataSource.Factory,
    private val bounded: () -> Boolean,
) : DataSource.Factory {
    override fun createDataSource(): DataSource =
        BoundedRangeDataSource(inner.createDataSource(), bounded)
}
