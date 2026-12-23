export const getMessageID = (() => {
  let messageID = 0;
  return () => messageID++;
})();

/**
 * Whether this runtime has JSPI, which the JSPI core needs.
 */
export const supportsJSPI = (): boolean =>
  "Suspending" in WebAssembly && "promising" in WebAssembly;

/**
 * Data that can be posted to the worker by moving its whole buffer. A view of
 * part of a buffer, or of shared memory, is copied so the rest stays usable.
 */
export const ownBuffer = (data: Uint8Array): Uint8Array =>
  data.buffer instanceof ArrayBuffer &&
  data.byteLength === data.buffer.byteLength
    ? data
    : new Uint8Array(data);
