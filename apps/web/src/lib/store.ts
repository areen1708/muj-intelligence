import { create } from "zustand";
type Drawer = { kind: "topic" | "question"; id: string } | null;
interface S { subjectId: string; setSubject(id: string): void; dark: boolean; toggleTheme(): void; drawer: Drawer; open(d: Drawer): void; palette: boolean; setPalette(v: boolean): void; toasts: { id: number; text: string; bad: boolean }[] }
const read = (k: string) => { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } }, write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
export const useApp = create<S>((set) => ({
  subjectId: read("subject"), setSubject: (subjectId) => { write("subject", subjectId); set({ subjectId }); },
  dark: typeof document !== "undefined" && document.documentElement.classList.contains("dark"), toggleTheme: () => set((s) => { const dark = !s.dark; document.documentElement.classList.toggle("dark", dark); write("theme", dark ? "dark" : "light"); return { dark }; }),
  drawer: null, open: (drawer) => set({ drawer }), palette: false, setPalette: (palette) => set({ palette }), toasts: [],
}));
let n = 0;
export function toast(text: string, bad = false) { const id = ++n; useApp.setState((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, bad }] })); setTimeout(() => useApp.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), bad ? 7000 : 3500); }
