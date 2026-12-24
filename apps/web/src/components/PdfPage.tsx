// The legacy build also runs on phones whose browser is a few years old.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import worker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState, type ReactNode } from "react";
pdfjs.GlobalWorkerOptions.workerSrc = worker;
export type Pdf = pdfjs.PDFDocumentProxy;
export function usePdf(url: string | null) {
  const [s, set] = useState<{ pdf: Pdf | null; error: Error | null }>({ pdf: null, error: null });
  useEffect(() => { if (!url) return; set({ pdf: null, error: null }); let live = true; const t = pdfjs.getDocument({ url, withCredentials: true, cMapUrl: "/pdfjs/cmaps/", cMapPacked: true, standardFontDataUrl: "/pdfjs/standard_fonts/", wasmUrl: "/pdfjs/wasm/" }); t.promise.then((pdf) => live && set({ pdf, error: null }), (e) => live && set({ pdf: null, error: new Error(`The document could not be opened: ${e.message}`) })); return () => { live = false; void t.destroy(); }; }, [url]);
  return s;
}
/** One page: canvas, selectable text and, on top, whatever marks the caller passes (positioned in % of the page). */
export function PdfPage({ pdf, n, width, children, text = true, label }: { pdf: Pdf; n: number; width: number; children?: ReactNode; text?: boolean; label?: string }) {
  const cv = useRef<HTMLCanvasElement>(null), tl = useRef<HTMLDivElement>(null), [ratio, setRatio] = useState(.7), [err, setErr] = useState("");
  useEffect(() => { if (width < 40) return; let live = true, task: pdfjs.RenderTask | null = null, layer: pdfjs.TextLayer | null = null; setErr("");
    (async () => { const p = await pdf.getPage(n); if (!live) return; const b = p.getViewport({ scale: 1 }), vp = p.getViewport({ scale: width / b.width }), dpr = Math.min(window.devicePixelRatio || 1, 2.5), c = cv.current!; setRatio(b.height / b.width);
      // Draw off-screen first so turning the page does not flash white.
      const off = document.createElement("canvas"); off.width = Math.floor(vp.width * dpr); off.height = Math.floor(vp.height * dpr); task = p.render({ canvas: off, viewport: vp, transform: [dpr, 0, 0, dpr, 0, 0] }); await task.promise; if (!live) return; c.width = off.width; c.height = off.height; c.getContext("2d")!.drawImage(off, 0, 0);
      const d = tl.current; if (d && text) { d.replaceChildren(); d.style.setProperty("--total-scale-factor", String(vp.scale)); layer = new pdfjs.TextLayer({ textContentSource: p.streamTextContent(), container: d, viewport: vp }); await layer.render(); }
    })().catch((e) => { if (live && e?.name !== "RenderingCancelledException" && e?.name !== "AbortException") setErr(e.message); });
    return () => { live = false; task?.cancel(); layer?.cancel(); }; }, [pdf, n, width, text]);
  return <div className="paper relative bg-white shadow-sm" style={{ width, height: width * ratio }} data-page={n}><canvas ref={cv} role="img" aria-label={label ?? `Page ${n}`} className="absolute inset-0 size-full" />{text && <div ref={tl} className="textLayer" />}{children}{err && <p className="absolute inset-0 grid place-items-center p-4 text-sm text-red-700">This page could not be drawn: {err}</p>}</div>;
}
