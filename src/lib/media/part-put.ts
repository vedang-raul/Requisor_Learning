// One part's PUT to its presigned URL, for the part uploader (plan task 3.1). It goes through
// XMLHttpRequest because fetch can't report upload progress, which the Upload tab and the recorder
// show as bytes sent; streaming a request body would need HTTP/2, which S3 doesn't speak. The app
// already uploads this way (video-edit-studio.tsx:88-106). The PUT sends no header and no
// credentials: the URL signs only Content-Length and host, the bucket's CORS rule allows only
// content-type, and a sliced Blob's type is empty, so no Content-Type goes out.

/** How one PUT ended: S3's status and ETag header, a failure on the way, or an abort. */
export type PutAnswer =
  | { readonly kind: "answered"; readonly status: number; readonly etag: string | null }
  | { readonly kind: "failed" }
  | { readonly kind: "aborted" };

/** Sends one part to its URL, reporting the bytes sent so far, and settles once. */
export type PutPart = (url: string, body: Blob, onSent: (bytes: number) => void, signal: AbortSignal) => Promise<PutAnswer>;

const FAILED: PutAnswer = Object.freeze({ kind: "failed" });
const ABORTED: PutAnswer = Object.freeze({ kind: "aborted" });

/**
 * A PutPart on a fresh XMLHttpRequest from createXhr for each PUT; the browser passes
 * () => new XMLHttpRequest(). The answer settles once, on the first of load, error, timeout and
 * abort. The listener on the caller's signal comes off then, because the signal outlives the PUT.
 * Only a throw from open or send, as for a malformed URL, rejects it.
 */
export function xhrPutPart(createXhr: () => XMLHttpRequest): PutPart {
  return (url, body, onSent, signal) => new Promise<PutAnswer>((resolve) => {
    // Already aborted: no request at all.
    if (signal.aborted) {
      resolve(ABORTED);
      return;
    }
    const xhr = createXhr();
    let settled = false;
    const abort = (): void => xhr.abort();
    const settle = (answer: PutAnswer): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      resolve(answer);
    };
    xhr.upload.onprogress = (event) => onSent(event.loaded);
    xhr.onload = () => settle({ kind: "answered", status: xhr.status, etag: xhr.getResponseHeader("ETag") });
    xhr.onerror = () => settle(FAILED);
    xhr.ontimeout = () => settle(FAILED);
    xhr.onabort = () => settle(ABORTED);
    xhr.open("PUT", url);
    xhr.send(body);
    // Added once open and send have returned, so a throw from either leaves nothing on the signal.
    signal.addEventListener("abort", abort);
  });
}
