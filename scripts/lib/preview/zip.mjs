import {Readable} from 'node:stream';

const chunkSize = 256 * 1024;

/**
 * A yauzl reader over a preview source. yauzl asks for the central directory at the end of the
 * archive and then for one part at a time, so a large archive is never held whole in memory.
 * `yauzl` is passed in because each extension bundles its own copy.
 */
export function zipReader(yauzl, source) {
  class SourceReader extends yauzl.RandomAccessReader {
    _readStreamForRange(start, end) {
      let offset = start;
      return new Readable({
        read() {
          try {
            if (offset >= end) return this.push(null);
            const chunk = source.read(offset, Math.min(chunkSize, end - offset));
            if (!chunk.length) throw new Error('The file ended inside an archive part.');
            offset += chunk.length;
            this.push(chunk);
          } catch (error) {
            this.destroy(error);
          }
        },
      });
    }
  }
  return new SourceReader();
}

/**
 * The archive of a preview source, with its parts read on demand. `options` go to yauzl: a
 * caller that reads more parts after it has listed them all passes `autoClose: false` and closes
 * the archive itself.
 */
export function openZip(yauzl, source, options = {}) {
  return yauzl.fromRandomAccessReaderPromise(zipReader(yauzl, source), source.length, {
    strictFileNames: true, validateEntrySizes: true, ...options,
  });
}
