import { useTitle } from "../components/ui.tsx";

const PARTS: [string, string[]][] = [
  ["What this is", ["An independent student project for exam preparation. It is not run, approved or endorsed by Manipal University Jaipur."]],
  ["What is stored about you", ["Your name, your email and a one-way hash of your password.", "What you make here: uploads, notes, chats, bookmarks, study plans, test answers and progress.", "A sign-in cookie. There are no advertising or tracking cookies."]],
  ["Who can see it", ["Your uploads stay private unless you submit them for sharing and a reviewer approves them.", "Whoever runs this site has access to the server and its backups.", "When you press \"AI se samjhao\", your question, the last turns of that chat and short extracts of shared material are sent to Google's Gemini service, which may use them under its own terms. Your private documents are sent only if you allow it in Settings."]],
  ["Deleting", ["You can delete your account under Settings. Your private data is erased; material that was already approved for everyone stays, without your name. Copies in backups disappear within a week."]],
  ["Using the material", ["The material is for your own study. Do not copy it to public places or sell it. Exam statistics describe past papers and do not predict the next one. Check important answers against the sources."]],
  ["Removing material", ["If you own something here or it should not be shared, open it and use the flag button (Ask for removal). An administrator decides on each request."]],
];
export function Legal() {
  useTitle("Privacy and terms");
  return <main className="mx-auto max-w-2xl space-y-6 px-5 py-10"><header className="space-y-1.5"><h1>Privacy and terms</h1><p className="text-sm text-sub"><a href="/" className="text-acc underline underline-offset-3">Back to MUJ Intelligence</a></p></header>
    {PARTS.map(([t, lines]) => <section key={t} className="space-y-2"><h2>{t}</h2>{lines.map((l) => <p key={l} className="text-sub">{l}</p>)}</section>)}</main>;
}
