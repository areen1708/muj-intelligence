import "katex/dist/katex.min.css";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { Link } from "react-router-dom";
export interface Cite { marker: number; label: string; resourceId: string; page: number; questionId?: string | null; snippet?: string }
export const citeTo = (c: Omit<Cite, "marker">) => `/read/${c.resourceId}?page=${c.page}${c.questionId ? `&q=${c.questionId}` : ""}`;
/** Raw HTML and images are never rendered: the text may come from a model or from an uploaded document. */
export function Markdown({ text, cites = [] }: { text: string; cites?: Cite[] }) {
  const by = new Map(cites.map((c) => [String(c.marker), c]));
  const src = text.replace(/\[(\d+)\](?!\()/g, (m, n) => (by.has(n) ? `[${n}](#cite-${n})` : m));
  return <div className="md"><ReactMarkdown remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: true }]]} rehypePlugins={[rehypeKatex]} components={{ img: () => null, a: ({ href, children }) => { const c = href?.startsWith("#cite-") ? by.get(href.slice(6)) : null; return c ? <Link to={citeTo(c)} title={c.label} aria-label={`Source ${c.marker}: ${c.label}`} className="mx-0.5 inline-block rounded bg-acc-soft px-1 text-xs font-semibold no-underline!">{c.marker}</Link> : <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>; } }}>{src}</ReactMarkdown></div>;
}
