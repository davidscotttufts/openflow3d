// A bounded line reader for the stdio servers (openflow3d-mcp, openflow3d-env).
//
// node:readline keeps a whole line in memory before it hands it over, so one
// line of several hundred MB with no newline ends the process with
// "RangeError: Invalid string length" before any size check can run. This
// reader works on bytes instead: it keeps at most `maxBytes` of the current
// line; past that it drops the rest of the line (counting, not storing, its
// bytes) and reports it once with `onTooLong` when the line ends (at its
// newline, or when the input closes), so memory stays bounded and the server
// carries on with the next line.

/**
 * Read newline-separated lines from `input` (a readable stream of bytes).
 *
 * - `maxBytes`: the most bytes a line may have (a number, or a function read
 *   at the start of each line).
 * - `onLine(line, bytes)`: a line within the limit, decoded as UTF-8, with a
 *   trailing "\r" removed; `bytes` is its size in bytes (without the newline).
 * - `onTooLong(bytes)`: a line over the limit, with its full size in bytes; its
 *   content is never kept.
 * - `onClose()`: the input ended (after the last line).
 *
 * Returns `{ close() }`, which stops reading.
 */
export function readLines(input, { maxBytes, onLine, onTooLong, onClose }) {
  const limit = () => (typeof maxBytes === 'function' ? maxBytes() : maxBytes);
  let parts = [];
  let size = 0; // bytes of the current line seen so far
  let cap = limit();
  let over = false;
  let closed = false;

  const endLine = () => {
    if (over) onTooLong(size);
    else {
      const buf = parts.length === 1 ? parts[0] : Buffer.concat(parts, size);
      const n = buf.length && buf[buf.length - 1] === 0x0d ? buf.length - 1 : buf.length;
      onLine(buf.toString('utf8', 0, n), size);
    }
    parts = [];
    size = 0;
    over = false;
    cap = limit();
  };

  const take = (chunk, from, to) => {
    if (to <= from) return;
    size += to - from;
    if (over) return;
    if (size > cap) {
      over = true;
      parts = [];
      return;
    }
    parts.push(chunk.subarray(from, to));
  };

  const onData = (chunk) => {
    if (closed) return;
    if (typeof chunk === 'string') chunk = Buffer.from(chunk, 'utf8');
    let from = 0;
    for (;;) {
      const nl = chunk.indexOf(0x0a, from);
      if (nl < 0) {
        take(chunk, from, chunk.length);
        return;
      }
      take(chunk, from, nl);
      endLine();
      if (closed) return;
      from = nl + 1;
    }
  };

  const onEnd = () => {
    if (closed) return;
    if (size > 0 || over) endLine();
    closed = true;
    onClose?.();
  };

  input.on('data', onData);
  input.on('end', onEnd);
  input.on('close', onEnd);
  return {
    close() {
      closed = true;
      input.off('data', onData);
    },
  };
}
