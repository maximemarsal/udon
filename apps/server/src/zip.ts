import { createReadStream, createWriteStream } from "node:fs";
import { open, writeFile, type FileHandle } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw, crc32, inflateRawSync } from "node:zlib";

/**
 * Reads ZIP archives from a file on disk, entry by entry, without holding the archive in memory:
 * the central directory is read once, and each entry is read from its own place when asked for.
 * Stored and deflated entries, ZIP64 (archives and entries past 4 GB or 65,535 entries). Encrypted
 * entries and archives split over several files are refused.
 */

export type ZipFailure = "not-zip" | "split" | "too-many" | "encrypted" | "method" | "too-large" | "damaged";

export class ZipError extends Error {
  constructor(
    readonly code: ZipFailure,
    /** The entry at fault, when one is. */
    readonly entry?: string,
  ) {
    super(entry ? `${code}: ${entry}` : code);
  }
}

export interface ZipEntry {
  /** Path inside the archive, with `/` between folders, in Unicode normal form C. */
  name: string;
  /** Size once extracted, as the archive declares it: what is read is checked against it. */
  size: number;
  compressedSize: number;
  /** 0 stored, 8 deflated. */
  method: number;
  crc: number;
  encrypted: boolean;
  directory: boolean;
  /** Where its local header starts. */
  offset: number;
}

export interface ZipArchive {
  entries: ZipEntry[];
  /** The content of an entry, refused past `maxBytes`. */
  read(entry: ZipEntry, maxBytes: number): Promise<Buffer>;
  /** Writes an entry to a file, streamed: for entries too big to hold in memory (an archive inside the archive). */
  extract(entry: ZipEntry, file: string, maxBytes: number): Promise<void>;
  close(): Promise<void>;
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const EOCD_SIZE = 22;
const LOCAL_HEADER_SIZE = 30;
const MAX_COMMENT = 0xffff;
export const MAX_ZIP_ENTRIES = 200_000;
/** The central directory is read in one piece; past this, the archive is not one a person exported. */
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;

const notZip = () => new ZipError("not-zip");

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  if (bytesRead !== length) throw notZip();
  return buffer;
}

/** A 64-bit number as a JavaScript number, refused past what one holds exactly. */
function uint64(buffer: Buffer, offset: number): number {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw notZip();
  return Number(value);
}

function decodeName(raw: Buffer): string {
  // Archives made by Windows tools without the UTF-8 flag are read as UTF-8 too: names that are
  // not valid UTF-8 get replacement characters, which is still a name.
  return new TextDecoder("utf-8").decode(raw).replace(/\\/g, "/").normalize("NFC");
}

export async function openZip(file: string): Promise<ZipArchive> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    if (size < EOCD_SIZE) throw notZip();
    // The end record sits in the last bytes, before a comment of at most 65,535 bytes.
    const tailLength = Math.min(size, EOCD_SIZE + MAX_COMMENT);
    const tail = await readAt(handle, size - tailLength, tailLength);
    let at = -1;
    for (let index = tail.length - EOCD_SIZE; index >= 0; index--) {
      if (tail.readUInt32LE(index) === EOCD && index + EOCD_SIZE + tail.readUInt16LE(index + 20) <= tail.length) {
        at = index;
        break;
      }
    }
    if (at < 0) throw notZip();
    const endPosition = size - tailLength + at;
    if (tail.readUInt16LE(at + 4) !== 0 || tail.readUInt16LE(at + 6) !== 0) throw new ZipError("split");
    let count = tail.readUInt16LE(at + 10);
    let directorySize = tail.readUInt32LE(at + 12);
    let directoryOffset = tail.readUInt32LE(at + 16);

    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      if (endPosition < 20) throw notZip();
      const locator = await readAt(handle, endPosition - 20, 20);
      if (locator.readUInt32LE(0) !== ZIP64_LOCATOR) throw notZip();
      const record = await readAt(handle, uint64(locator, 8), 56);
      if (record.readUInt32LE(0) !== ZIP64_EOCD) throw notZip();
      count = uint64(record, 32);
      directorySize = uint64(record, 40);
      directoryOffset = uint64(record, 48);
    }
    if (count > MAX_ZIP_ENTRIES) throw new ZipError("too-many");
    if (directorySize > MAX_DIRECTORY_BYTES || directoryOffset + directorySize > size) throw notZip();

    const directory = await readAt(handle, directoryOffset, directorySize);
    const entries: ZipEntry[] = [];
    let position = 0;
    for (let index = 0; index < count; index++) {
      if (position + 46 > directory.length || directory.readUInt32LE(position) !== CENTRAL) throw notZip();
      const flags = directory.readUInt16LE(position + 8);
      const method = directory.readUInt16LE(position + 10);
      const crc = directory.readUInt32LE(position + 16);
      let compressedSize = directory.readUInt32LE(position + 20);
      let uncompressedSize = directory.readUInt32LE(position + 24);
      const nameLength = directory.readUInt16LE(position + 28);
      const extraLength = directory.readUInt16LE(position + 30);
      const commentLength = directory.readUInt16LE(position + 32);
      let offset = directory.readUInt32LE(position + 42);
      const nameStart = position + 46;
      const extraStart = nameStart + nameLength;
      const next = extraStart + extraLength + commentLength;
      if (next > directory.length) throw notZip();

      // ZIP64: the fields that did not fit are in an extra field, in this order, only those that overflowed.
      for (let extra = extraStart; extra + 4 <= extraStart + extraLength; ) {
        const id = directory.readUInt16LE(extra);
        const length = directory.readUInt16LE(extra + 2);
        if (id === 0x0001) {
          let field = extra + 4;
          const take = () => {
            if (field + 8 > extra + 4 + length) throw notZip();
            const value = uint64(directory, field);
            field += 8;
            return value;
          };
          if (uncompressedSize === 0xffffffff) uncompressedSize = take();
          if (compressedSize === 0xffffffff) compressedSize = take();
          if (offset === 0xffffffff) offset = take();
        }
        extra += 4 + length;
      }

      const name = decodeName(directory.subarray(nameStart, extraStart));
      entries.push({
        name,
        size: uncompressedSize,
        compressedSize,
        method,
        crc,
        encrypted: (flags & 1) !== 0,
        directory: name.endsWith("/"),
        offset,
      });
      position = next;
    }

    // Each entry's data in a place of its own, before the directory: entries that share their data
    // would let a small archive expand into any number of copies of its largest entry.
    const byOffset = [...entries].sort((a, b) => a.offset - b.offset);
    for (const [index, entry] of byOffset.entries()) {
      const end = entry.offset + LOCAL_HEADER_SIZE + entry.compressedSize;
      if (end > (byOffset[index + 1]?.offset ?? directoryOffset)) throw new ZipError("damaged", entry.name);
    }

    /** Where the data of an entry starts, after its local header, which has its own name and extra lengths. */
    const dataStart = async (entry: ZipEntry): Promise<number> => {
      const header = await readAt(handle, entry.offset, LOCAL_HEADER_SIZE);
      if (header.readUInt32LE(0) !== LOCAL) throw notZip();
      const start = entry.offset + LOCAL_HEADER_SIZE + header.readUInt16LE(26) + header.readUInt16LE(28);
      if (start + entry.compressedSize > size) throw notZip();
      return start;
    };

    const damaged = (entry: ZipEntry) => new ZipError("damaged", entry.name);
    const check = (entry: ZipEntry, maxBytes: number) => {
      if (entry.encrypted) throw new ZipError("encrypted", entry.name);
      if (entry.method !== 0 && entry.method !== 8) throw new ZipError("method", entry.name);
      if (entry.size > maxBytes) throw new ZipError("too-large", entry.name);
      // Compressed data never takes much more room than the data itself: what is read from the
      // archive stays in proportion with what the entry declares.
      if (entry.compressedSize > (entry.method === 0 ? entry.size : entry.size + Math.ceil(entry.size / 8) + 1024)) throw damaged(entry);
    };

    return {
      entries,
      async read(entry, maxBytes) {
        check(entry, maxBytes);
        const raw = await readAt(handle, await dataStart(entry), entry.compressedSize);
        let content: Buffer;
        if (entry.method === 0) content = raw;
        else {
          try {
            // Never more than the declared size: an entry that inflates past it is a lie, or a bomb.
            content = inflateRawSync(raw, { maxOutputLength: Math.max(entry.size, 1) });
          } catch {
            throw damaged(entry);
          }
        }
        if (content.length !== entry.size || crc32(content) !== entry.crc) throw damaged(entry);
        return content;
      },
      async extract(entry, file, maxBytes) {
        check(entry, maxBytes);
        const start = await dataStart(entry);
        let written = 0;
        let crc = 0;
        const counter = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            written += chunk.length;
            if (written > entry.size) return done(damaged(entry));
            crc = crc32(chunk, crc);
            done(null, chunk);
          },
        });
        if (entry.compressedSize === 0) {
          if (entry.size !== 0) throw damaged(entry);
          await writeFile(file, "");
          return;
        }
        const source = createReadStream("", { fd: handle.fd, start, end: start + entry.compressedSize - 1, autoClose: false, emitClose: false });
        try {
          if (entry.method === 8) await pipeline(source, createInflateRaw(), counter, createWriteStream(file));
          else await pipeline(source, counter, createWriteStream(file));
        } catch (error) {
          if (error instanceof ZipError) throw error;
          throw damaged(entry);
        }
        if (written !== entry.size || crc !== entry.crc) throw damaged(entry);
      },
      close: () => handle.close(),
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
