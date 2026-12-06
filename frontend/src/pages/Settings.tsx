import { useEffect, useState } from "react";
import { AlertCircle, Camera, CheckCircle2, Compass, Copy, RefreshCw, Download, Edit2, FolderOpen, Loader2, MinusCircle, Plus, Save, Star, Stethoscope, Trash2, Upload, XCircle } from "lucide-react";
import { api, PERSON_TOKEN_KEY, SECRET_MASK, type DownloadPath, type FolderRole, type FolderTarget, type FolderSuggestion, type FolderTest, type JackettTestResult, type TraktResult, type TraktStatus, type JellyfinTestResult, type ProfileInput, type QualityProfile, type PlexLibrary, type PlexTestResult, type PlexSyncStatus, type RestoreResponse, type Settings as SettingsType } from "../api/client";
import { authStore } from "../auth";
import { PALETTES, useTheme, type Theme } from "../ThemeContext";
import { Avatar, usePeople } from "../people";
import type { AgeGroup, DigestSend, Person, ShareLink } from "../api/client";
import ImportPanel from "../components/ImportPanel";
import { startTour } from "../components/Tour";
import MediaSettings from "../components/MediaSettings";
import PipelineSettings from "../components/PipelineSettings";
import PushSettings from "../components/PushSettings";

const FIELD = [
  "w-full rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-2 text-sm",
  "focus:outline-none focus:ring-2 focus:ring-blue-500",
  "dark:bg-gray-800 dark:text-gray-100",
].join(" ");

// ── Health types & helpers ────────────────────────────────────────────────────

type HealthStatus = {
  status: "ok" | "degraded";
  db_ok: boolean;
  uptime_seconds: number;
  version: string;
} | null;

function fmtUptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts: string[] = [];
  if (d > 0) parts.push(`${d}d`);
  parts.push(`${h}h`);
  parts.push(`${m}m`);
  return parts.join(" ");
}

// ── Reusable field ────────────────────────────────────────────────────────────

function Field({ label, hint, type = "text", value, onChange, placeholder, autoComplete }: {
  label: string; hint?: string; type?: string;
  value: string; onChange: (v: string) => void; placeholder?: string;
  autoComplete?: string;
}) {
  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">{label}</label>
      {hint && <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">{hint}</p>}
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={(e) => { if (value === SECRET_MASK) e.target.select(); }}  // typing replaces a saved secret
        placeholder={placeholder}
        title={value === SECRET_MASK ? "Saved. Type to replace it, or clear the field to remove it." : undefined}
        autoComplete={autoComplete ?? (type === "password" ? "new-password" : undefined)}
        className={FIELD}
      />
    </div>
  );
}

function CheckRow({ label, hint, checked, onChange }: {
  label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600"
      />
      <div>
        <span className="text-sm font-medium text-gray-700 dark:text-gray-300">{label}</span>
        {hint && <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{hint}</p>}
      </div>
    </label>
  );
}

// ── Path modal ────────────────────────────────────────────────────────────────

export type FolderForm = {
  name: string; path: string; local_path: string; is_default: boolean; downloads: boolean; scan: boolean;
  target?: FolderTarget; target_min?: number | null; target_max?: number | null; target_shrink?: boolean;
  protected?: boolean;
  role?: FolderRole | "" | null; music_downloads?: boolean;
};

export const ROLE_LABEL: Record<FolderRole, string> = {
  tv: "TV library", movies: "Movies library", mature_tv: "Mature TV library",
  mature_movies: "Mature Movies library", music: "Music library",
};

/** Same guess as the server: adult-content folders are protected by default. */
const guessProtected = (name: string) => /bellesa|adult|xxx|nsfw|porn/i.test(name);

const TARGET_HEIGHTS: [number, string][] = [[480, "480p"], [720, "720p"], [1080, "1080p"], [1440, "1440p"], [2160, "4K"]];
const TARGET_KINDS: [FolderTarget, string, string][] = [
  ["auto", "Auto", "TV (S01E02 names) 720p–1080p, other files as movies 1080p–4K"],
  ["tv", "TV shows", "H.265, 720p–1080p"],
  ["movies", "Movies", "H.265, 1080p–4K"],
  ["custom", "Custom", "H.265 at the sizes you choose"],
  ["music", "Music", "Albums: listed in Library → Music, never encoded"],
];

const CHECK_ICON = {
  ok:   <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-green-600 dark:text-green-400" aria-label="Passed" />,
  warn: <AlertCircle  className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-label="Warning" />,
  fail: <XCircle      className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" aria-label="Failed" />,
  skip: <MinusCircle  className="h-3.5 w-3.5 shrink-0 text-gray-400" aria-label="Not checked" />,
};

/** The result of testing one folder: a checklist, then the likeliest fix. */
function FolderTestResult({ result }: { result: FolderTest }) {
  const [copied, setCopied] = useState<number | null>(null);
  const copy = async (text: string, i: number) => {
    try { await navigator.clipboard.writeText(text); setCopied(i); setTimeout(() => setCopied(null), 1500); }
    catch { /* clipboard blocked: the text is visible to copy by hand */ }
  };
  return (
    <div className={`mt-2 rounded-lg border p-3 text-xs ${result.ok
      ? "border-green-200 dark:border-green-900 bg-green-50/60 dark:bg-green-950/20"
      : "border-red-200 dark:border-red-900 bg-red-50/60 dark:bg-red-950/20"}`} role="status">
      <p className={`mb-1.5 font-semibold ${result.ok ? "text-green-700 dark:text-green-300" : "text-red-700 dark:text-red-300"}`}>
        {result.ok ? "MediaMate can use this folder" : "MediaMate can't use this folder yet"}
      </p>
      <ul className="space-y-1">
        {result.checks.map((c) => (
          <li key={c.key} className="flex items-start gap-1.5 text-gray-700 dark:text-gray-300">
            <span className="mt-px">{CHECK_ICON[c.status]}</span>
            <span className="min-w-0"><span className="font-medium">{c.label}:</span> <span className="break-words">{c.detail}</span></span>
          </li>
        ))}
      </ul>
      {result.hint && (
        <div className="mt-2 border-t border-gray-200 dark:border-gray-700 pt-2 text-gray-700 dark:text-gray-300">
          <p><span className="font-medium">How to fix:</span> {result.hint.text}</p>
          {result.hint.steps?.map((st, i) => (
            <div key={i} className="mt-1.5">
              <p className="mb-0.5 text-gray-500 dark:text-gray-400">{st.label}</p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded bg-white dark:bg-gray-900 px-2 py-1 font-mono">{st.copy}</code>
                <button type="button" onClick={() => copy(st.copy, i)}
                        className="flex shrink-0 items-center gap-1 rounded-md border border-gray-300 dark:border-gray-600 px-2 py-1 hover:bg-white dark:hover:bg-gray-800">
                  <Copy className="h-3 w-3" />{copied === i ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PathModal({ initial, onClose, onSave }: {
  initial?: DownloadPath;
  onClose: () => void;
  onSave: (d: FolderForm) => void;
}) {
  const [form, setForm] = useState<FolderForm>({
    name: initial?.name ?? "",
    path: initial?.path ?? "",
    local_path: initial?.local_path ?? "",
    is_default: initial?.is_default ?? false,
    downloads: initial?.downloads ?? true,
    scan: initial?.scan ?? true,
    // New folders: guessed from the name on the server unless you pick one here.
    target: initial?.target,
    target_min: initial?.target_min ?? 720,
    target_max: initial?.target_max ?? 720,
    target_shrink: initial?.target_shrink ?? true,
    protected: initial?.protected,
    role: initial?.role ?? "",
    music_downloads: initial?.music_downloads ?? false,
  });
  const isProtected = form.protected ?? guessProtected(form.name);
  const valid = form.name.trim() && form.path.trim() && (form.downloads || form.scan || !!form.role);
  const save = () => valid && onSave({ ...form, protected: isProtected, role: isProtected ? "" : form.role });
  const set = <K extends keyof FolderForm>(k: K, v: FolderForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="folder-dialog-title"
           className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 p-6 shadow-xl">
        <h2 id="folder-dialog-title" className="mb-4 text-lg font-semibold text-gray-900 dark:text-gray-100">
          {initial ? "Edit folder" : "Add folder"}
        </h2>
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Display name</label>
            <input value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. TV Shows" className={FIELD} />
          </div>
          <div className="space-y-2 rounded-lg border border-gray-200 dark:border-gray-700 p-3">
            <label className="flex cursor-pointer items-start gap-2">
              <input type="checkbox" checked={form.downloads}
                     onChange={(e) => setForm((f) => ({ ...f, downloads: e.target.checked, is_default: e.target.checked && f.is_default }))}
                     className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600" />
              <span className="text-sm text-gray-700 dark:text-gray-300">Downloads go here
                <span className="block text-xs text-gray-500">qBittorrent can save torrents into this folder.</span></span>
            </label>
            <label className="flex cursor-pointer items-start gap-2">
              <input type="checkbox" checked={form.scan} onChange={(e) => set("scan", e.target.checked)}
                     className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600" />
              <span className="text-sm text-gray-700 dark:text-gray-300">Scan &amp; encode
                <span className="block text-xs text-gray-500">The Library and the Auto pipeline work on files here.</span></span>
            </label>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">
              {form.downloads ? "Path as qBittorrent sees it" : "Path"}
            </label>
            <input value={form.path} onChange={(e) => set("path", e.target.value)} placeholder="/downloads/tv" className={`${FIELD} font-mono`} />
          </div>
          {form.downloads && (
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Path here (optional)</label>
              <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">
                Leave blank when MediaMate sees the folder at the same path, or when a path mapping covers it.
                {initial?.local && !initial.local_path && <> Now: <code>{initial.local}</code></>}
              </p>
              <input value={form.local_path} onChange={(e) => set("local_path", e.target.value)}
                     placeholder={initial?.local || "/mnt/nas/tv"} className={`${FIELD} font-mono`} />
            </div>
          )}
          {form.downloads && (
            <div className="space-y-2">
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={form.is_default} onChange={(e) => set("is_default", e.target.checked)} className="h-4 w-4 rounded border-gray-300 text-blue-600" />
                <span className="text-sm text-gray-700 dark:text-gray-300">Default download folder (shows and movies)</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={!!form.music_downloads} onChange={(e) => set("music_downloads", e.target.checked)} className="h-4 w-4 rounded border-gray-300 text-blue-600" />
                <span className="text-sm text-gray-700 dark:text-gray-300">Album downloads go here</span>
              </label>
            </div>
          )}
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300" htmlFor="folder-role">Library for</label>
            <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">
              Rename &amp; organise puts finished files here, named for Plex. One folder per library.
            </p>
            <select id="folder-role" value={form.role ?? ""} disabled={isProtected}
                    onChange={(e) => set("role", (e.target.value || "") as FolderRole | "")} className={FIELD}>
              <option value="">Nothing (not a library)</option>
              {(Object.keys(ROLE_LABEL) as FolderRole[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
            {isProtected && <p className="mt-1 text-xs text-gray-500">Protected folders are never a Plex library.</p>}
          </div>
          {form.scan && (
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Target format</label>
              <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">
                Files already in it show as “in target format” instead of pending.
              </p>
              <select value={form.target ?? ""} onChange={(e) => set("target", (e.target.value || undefined) as FolderTarget | undefined)} className={FIELD}>
                {!initial && <option value="">Guess from the name</option>}
                {TARGET_KINDS.map(([k, label, hint]) => <option key={k} value={k}>{label} — {hint}</option>)}
              </select>
              {form.target === "custom" && (
                <div className="mt-2 space-y-2 rounded-lg border border-gray-200 dark:border-gray-700 p-3">
                  <div className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                    <span>H.265 from</span>
                    <select aria-label="Smallest" value={form.target_min ?? 720} onChange={(e) => set("target_min", Number(e.target.value))} className={`${FIELD} w-auto`}>
                      {TARGET_HEIGHTS.map(([h, l]) => <option key={h} value={h}>{l}</option>)}
                    </select>
                    <span>to</span>
                    <select aria-label="Largest" value={form.target_max ?? 720} onChange={(e) => set("target_max", Number(e.target.value))} className={`${FIELD} w-auto`}>
                      {TARGET_HEIGHTS.map(([h, l]) => <option key={h} value={h}>{l}</option>)}
                    </select>
                  </div>
                  <label className="flex cursor-pointer items-start gap-2">
                    <input type="checkbox" checked={!!form.target_shrink} onChange={(e) => set("target_shrink", e.target.checked)}
                           className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600" />
                    <span className="text-sm text-gray-700 dark:text-gray-300">Shrink bigger files when encoding
                      <span className="block text-xs text-gray-500">A file that isn't H.265 yet is encoded down to the largest size. H.265 files are only shrunk when you ask (Library doctor).</span></span>
                  </label>
                </div>
              )}
            </div>
          )}
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-red-200 dark:border-red-900/60 p-3">
            <input type="checkbox" checked={isProtected} onChange={(e) => set("protected", e.target.checked)}
                   className="mt-0.5 h-4 w-4 rounded border-gray-300 text-red-600" />
            <span className="text-sm text-gray-700 dark:text-gray-300">Protected (adult content)
              <span className="block text-xs text-gray-500">Files here are never renamed or moved into the TV or Movies folders, by anything.</span></span>
          </label>
          {!form.downloads && !form.scan && (
            <p className="text-xs text-amber-700 dark:text-amber-400">Tick at least one: downloads, or scan &amp; encode.</p>
          )}
        </div>
        <div className="mt-5 flex gap-3">
          <button onClick={onClose} className="flex-1 rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800">
            Cancel
          </button>
          <button onClick={save} disabled={!valid} className="flex-1 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

/** A folder chosen in Settings → Folders, shown where it's used (read-only). */
export function FolderSummary({ label, folder, empty }: { label: string; folder?: DownloadPath; empty: string }) {
  return (
    <div>
      <span className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">{label}</span>
      <p className="rounded-lg border border-dashed border-gray-300 px-3 py-2 text-sm dark:border-gray-600">
        {folder
          ? <><b className="text-gray-900 dark:text-gray-100">{folder.name}</b> <code className="text-xs text-gray-500">{folder.local || folder.path}</code></>
          : <span className="text-gray-500 dark:text-gray-400">{empty}</span>}
        {" · "}<a href="#folders" className="text-blue-600 hover:underline dark:text-blue-400">Change in Folders</a>
      </p>
    </div>
  );
}

/** Colour theme and light/dark, saved on this device. */
function SharingSection({ publicUrl, onPublicUrl }: { publicUrl: string; onPublicUrl: (v: string) => void }) {
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const load = () => api.shares.list().then(setLinks).catch(() => setLinks([]));
  useEffect(() => { load(); }, []);
  return (
    <Section title="Sharing">
      <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
        Share a video or album from the Library (Share…). Anyone with a link can watch or listen in their browser, without
        logging in, until it expires. Remove a link here to stop it working straight away.
      </p>
      <Field label="Public address" value={publicUrl} onChange={onPublicUrl} placeholder="https://mediamate.example.com"
             hint="Your Cloudflare (or other outside) address, so links work outside the house. Save settings after changing it." />
      <h3 className="mb-2 mt-4 text-sm font-medium text-gray-700 dark:text-gray-300">Active links</h3>
      {links === null ? <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
        : links.length === 0 ? <p className="text-xs text-gray-400">No links shared right now.</p>
        : (
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-700">
            {links.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium text-gray-800 dark:text-gray-200" title={l.title}>{l.title}</span>
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  {[l.teaser && "teaser", l.shared_by && `by ${l.shared_by}`,
                    l.expires_at ? `until ${new Date(l.expires_at + "Z").toLocaleDateString()}` : "no expiry",
                    `${l.views} view${l.views === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
                </span>
                <button onClick={() => navigator.clipboard.writeText(l.url)} className="text-xs text-blue-600 hover:underline dark:text-blue-400">Copy</button>
                <button onClick={() => api.shares.revoke(l.id).then(load)} className="text-xs text-red-600 hover:underline dark:text-red-400">Remove</button>
              </li>
            ))}
          </ul>
        )}
    </Section>
  );
}

const PERSON_COLORS = ["#2563eb", "#db2777", "#16a34a", "#d97706", "#7c3aed", "#0891b2"];

const AGE_LABEL: Record<AgeGroup, string> = { adult: "Adult", teen: "Teen (16–17)", kid: "Kid (under 16)" };

/** An adult's PIN: set, change or (while there are no kid/teen profiles) remove. */
function PinControl({ person, isMe, kidsExist, run }: {
  person: Person; isMe: boolean; kidsExist: boolean; run: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState("");
  const save = () => run(async () => {
    await api.people.update(person.id, { pin });
    if (isMe) {                                      // a new PIN signs devices out of this profile: sign back in here
      const r = await api.people.select(person.id, pin);
      try { localStorage.setItem(PERSON_TOKEN_KEY, r.token); } catch { /* */ }
    }
    setPin(""); setOpen(false);
  });
  if (!open) {
    return (
      <span className="flex items-center gap-2 text-xs">
        <button onClick={() => setOpen(true)} className="text-blue-600 hover:underline dark:text-blue-400">
          {person.has_pin ? "Change PIN" : "Set PIN"}
        </button>
        {person.has_pin && !kidsExist && (
          <button onClick={() => run(() => api.people.update(person.id, { clear_pin: true }))} className="text-gray-500 hover:underline">Remove PIN</button>
        )}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5">
      <input autoFocus type="password" inputMode="numeric" pattern="[0-9]*" maxLength={8} value={pin} placeholder="4–8 digits"
             aria-label={`New PIN for ${person.name}`} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
             className="w-28 py-1 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500" />
      <button onClick={save} disabled={pin.length < 4} className="rounded-lg bg-blue-600 px-2 py-1 text-xs font-medium text-white disabled:opacity-50">Save</button>
      <button onClick={() => { setOpen(false); setPin(""); }} className="text-xs text-gray-500 hover:underline">Cancel</button>
    </span>
  );
}

function PeopleSection() {
  const { people, me, choose, reload } = usePeople();
  const [name, setName] = useState("");
  const [newAge, setNewAge] = useState<AgeGroup>("adult");
  const [newPin, setNewPin] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const kidsExist = people.some((p) => p.age_group !== "adult");
  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try { await fn(); await reload(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Section title="People">
      <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
        Everyone shares one library and one set of downloads. Each person sees the shows and movies they follow
        (Watchlist and Calendar → Mine) and gets phone alerts for those. Each phone or browser remembers who's using it;
        switch from the menu. System alerts (updates, disk space) go to the owner.
      </p>
      <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
        <strong>Kids and teens</strong> only see Calendar, Watchlist, Browse and Search (shows and movies, no downloads list),
        can add titles, and can't change anything else. Kids under 16 never see Mature titles (the same rule as the
        Mature folders); teens do, but never adult content. Once there's a kid or teen, every adult needs a PIN, and
        switching to an adult asks for it.
      </p>
      <ul className="space-y-2">
        {people.map((p) => (
          <li key={p.id} className="space-y-2 rounded-lg border border-gray-200 p-3 dark:border-gray-700">
            <div className="flex items-center gap-2">
              <label className="relative shrink-0 cursor-pointer" title="Choose a picture">
                <Avatar person={p} size={40} />
                <span className="absolute -bottom-1 -right-1 rounded-full bg-white p-0.5 shadow dark:bg-gray-800">
                  <Camera className="h-3 w-3 text-gray-600 dark:text-gray-300" />
                </span>
                <input type="file" accept="image/*" className="hidden" aria-label={`Picture for ${p.name}`}
                       onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) run(() => api.people.setAvatar(p.id, f)); }} />
              </label>
              <input defaultValue={p.name} aria-label={`Name of ${p.name}`}
                     onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== p.name && run(() => api.people.update(p.id, { name: e.target.value.trim() }))}
                     className={`${FIELD} min-w-0 flex-1`} />
              {p.is_owner && <span className="shrink-0 rounded-full bg-gray-100 dark:bg-gray-800 px-2 py-0.5 text-[11px] text-gray-500">Owner</span>}
              <select value={p.age_group} disabled={p.is_owner} aria-label={`Age group for ${p.name}`}
                      title={p.is_owner ? "The owner is always an adult" : undefined}
                      onChange={(e) => run(() => api.people.update(p.id, { age_group: e.target.value as AgeGroup }))}
                      className="shrink-0 py-1.5 text-xs rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500">
                {(["adult", "teen", "kid"] as const).map((g) => <option key={g} value={g}>{AGE_LABEL[g]}</option>)}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex gap-1.5" role="radiogroup" aria-label={`Colour for ${p.name}`}>
                {PERSON_COLORS.map((c) => (
                  <button key={c} role="radio" aria-checked={p.color === c} aria-label={c} onClick={() => run(() => api.people.update(p.id, { color: c }))}
                          className={`h-5 w-5 rounded-full ${p.color === c ? "ring-2 ring-offset-2 ring-gray-400 dark:ring-offset-gray-900" : ""}`} style={{ background: c }} />
                ))}
              </div>
              {p.avatar_url && (
                <button onClick={() => run(() => api.people.removeAvatar(p.id))} className="text-xs text-gray-500 hover:underline">Remove picture</button>
              )}
              {p.age_group === "adult" && <PinControl person={p} isMe={me?.id === p.id} kidsExist={kidsExist} run={run} />}
              {me?.id === p.id
                ? <span className="text-xs text-green-600 dark:text-green-400">This device</span>
                : <button onClick={() => choose(p.id)} className="text-xs text-blue-600 hover:underline dark:text-blue-400">Use on this device</button>}
              {!p.is_owner && (
                <button onClick={() => confirm(`Remove ${p.name}? Shows only they follow go to the owner.`) && run(() => api.people.remove(p.id))}
                        className="ml-auto text-xs text-red-600 hover:underline dark:text-red-400">Remove</button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) run(async () => {
          await api.people.add(name.trim(), { age_group: newAge, ...(newAge === "adult" && newPin ? { pin: newPin } : {}) });
          setName(""); setNewPin("");
        });
      }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a person, e.g. T" className={`${FIELD} max-w-xs`} />
        <select value={newAge} onChange={(e) => setNewAge(e.target.value as AgeGroup)} aria-label="Age group" className="py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500">
          {(["adult", "teen", "kid"] as const).map((g) => <option key={g} value={g}>{AGE_LABEL[g]}</option>)}
        </select>
        {newAge === "adult" && kidsExist && (
          <input type="password" inputMode="numeric" maxLength={8} value={newPin} placeholder="Their PIN"
                 onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))} aria-label="PIN for the new adult" className="w-28 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500" />
        )}
        <button type="submit" disabled={!name.trim()} className="rounded-lg border border-gray-300 dark:border-gray-600 px-3 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50">Add</button>
      </form>
      {err && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{err}</p>}
    </Section>
  );
}

function AppearanceSection() {
  const { theme, setTheme, palette, setPalette } = useTheme();
  const modes: { id: Theme; label: string }[] = [
    { id: "light", label: "Light" }, { id: "dark", label: "Dark" }, { id: "system", label: "Match my device" },
  ];
  return (
    <Section title="Appearance">
      <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
        Saved on this device. Every colour theme has a light and a dark version.
      </p>
      <div className="mb-4 inline-flex rounded-lg border border-gray-200 dark:border-gray-700 p-0.5" role="radiogroup" aria-label="Light or dark">
        {modes.map((m) => (
          <button key={m.id} role="radio" aria-checked={theme === m.id} onClick={() => setTheme(m.id)}
                  className={`rounded-md px-3 py-1.5 text-sm ${theme === m.id
                    ? "bg-blue-600 text-white"
                    : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"}`}>
            {m.label}
          </button>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Colour theme">
        {PALETTES.map((p) => (
          <button key={p.id} role="radio" aria-checked={palette === p.id} onClick={() => setPalette(p.id)}
                  className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left ${palette === p.id
                    ? "border-blue-600 ring-1 ring-blue-600 bg-blue-50 dark:bg-blue-950/40"
                    : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"}`}>
            <span className="h-6 w-6 shrink-0 rounded-full border border-black/10 dark:border-white/20" style={{ background: p.swatch }} />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-gray-900 dark:text-gray-100">{p.name}</span>
              <span className="block text-xs text-gray-500 dark:text-gray-400">{p.note}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-gray-100 dark:border-gray-800 pt-4">
        <button onClick={startTour}
                className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800">
          <Compass className="h-4 w-4" />Take the tour
        </button>
        <span className="text-xs text-gray-500 dark:text-gray-400">A one-minute look at what each part of MediaMate does.</span>
      </div>
    </Section>
  );
}

function describeTrakt(r: TraktResult): string {
  const parts = [`${r.checked} on your Trakt watchlist`];
  parts.push(r.added.length ? `added ${r.added.length} (${r.added.join(", ")})` : "nothing new to add");
  if (r.existing) parts.push(`${r.existing} already tracked`);
  if (r.unmatched.length) parts.push(`${r.unmatched.length} couldn't be matched on TVMaze (${r.unmatched.join(", ")})`);
  if (r.deferred) parts.push(`${r.deferred} more waiting for the next sync`);
  return parts.join(" · ");
}

// ── Quality profiles ──────────────────────────────────────────────────────────

const PROFILE_QUALITIES = ["4K", "1080p", "720p", "480p", "Any"];
const PROFILE_CODECS = ["x265", "x264", "AV1", "Any"];

const EMPTY_PROFILE: ProfileInput = {
  name: "", quality: "1080p", codec: "x265", max_size_mb: null, preferred_groups: null,
  prefer_season_packs: false, fallback_quality: null, fallback_after_hours: 24,
};

function ProfileModal({ initial, onClose, onSave }: {
  initial?: QualityProfile;
  onClose: () => void;
  onSave: (data: ProfileInput) => Promise<void>;
}) {
  const [form, setForm] = useState<ProfileInput>(
    initial
      ? {
          name: initial.name, quality: initial.quality, codec: initial.codec,
          max_size_mb: initial.max_size_mb, preferred_groups: initial.preferred_groups,
          prefer_season_packs: initial.prefer_season_packs,
          fallback_quality: initial.fallback_quality, fallback_after_hours: initial.fallback_after_hours,
        }
      : EMPTY_PROFILE,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof ProfileInput>(k: K, v: ProfileInput[K]) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave({ ...form, name: form.name.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save profile.");
      setSaving(false);
    }
  };

  const label = "mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 p-6 shadow-xl max-h-[90vh] overflow-y-auto">
        <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-gray-100">
          {initial ? "Edit profile" : "New quality profile"}
        </h2>
        <div className="space-y-3">
          <Field label="Name" value={form.name} onChange={(v) => set("name", v)} placeholder="e.g. Prestige 4K" />
          <div className="flex gap-3">
            <div className="flex-1">
              <label className={label}>Quality</label>
              <select value={form.quality} onChange={(e) => set("quality", e.target.value)} className={FIELD}>
                {PROFILE_QUALITIES.map((q) => <option key={q}>{q}</option>)}
              </select>
            </div>
            <div className="flex-1">
              <label className={label}>Codec</label>
              <select value={form.codec} onChange={(e) => set("codec", e.target.value)} className={FIELD}>
                {PROFILE_CODECS.map((c) => <option key={c}>{c}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className={label}>Max size (MB) <span className="text-xs font-normal text-gray-400">optional</span></label>
            <input type="number" min={1} value={form.max_size_mb ?? ""} placeholder="e.g. 4000"
              onChange={(e) => set("max_size_mb", e.target.value ? Number(e.target.value) : null)} className={FIELD} />
          </div>
          <Field label="Preferred release groups" hint="Comma-separated, in priority order." value={form.preferred_groups ?? ""}
            onChange={(v) => set("preferred_groups", v || null)} placeholder="e.g. FLUX, NTb" />
          <CheckRow label="Prefer season packs"
            hint="Grab a whole season at once when the season has finished airing."
            checked={form.prefer_season_packs} onChange={(v) => set("prefer_season_packs", v)} />
          <div className="rounded-lg border border-gray-100 dark:border-gray-800 p-3">
            <label className={label}>Fall back to</label>
            <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">
              If nothing is found at the quality above, settle for this once the episode has been out a while.
            </p>
            <div className="flex gap-3">
              <select value={form.fallback_quality ?? ""} className={FIELD}
                onChange={(e) => set("fallback_quality", e.target.value || null)}>
                <option value="">No fallback</option>
                {PROFILE_QUALITIES.filter((q) => q !== form.quality).map((q) => <option key={q}>{q}</option>)}
              </select>
              {form.fallback_quality && (
                <div className="flex w-40 shrink-0 items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                  after
                  <input type="number" min={1} value={form.fallback_after_hours} className={FIELD}
                    onChange={(e) => set("fallback_after_hours", Math.max(1, Number(e.target.value) || 1))} />
                  h
                </div>
              )}
            </div>
          </div>
        </div>
        {error && <p className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
        <div className="mt-5 flex gap-3">
          <button onClick={onClose} className="flex-1 rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800">
            Cancel
          </button>
          <button onClick={submit} disabled={!form.name.trim() || saving}
            className="flex-1 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {saving ? "Saving…" : initial ? "Save changes" : "Create profile"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ProfilesSection({ defaultId, onDefaultChange, movieDefaultId, onMovieDefaultChange }: {
  defaultId: string;
  onDefaultChange: (id: string) => void;
  movieDefaultId: string;
  onMovieDefaultChange: (id: string) => void;
}) {
  const [profiles, setProfiles] = useState<QualityProfile[] | null>(null);
  const [modal, setModal] = useState<QualityProfile | true | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => api.profiles.list().then(setProfiles).catch(() => setProfiles([]));
  useEffect(() => { load(); }, []);

  const save = async (data: ProfileInput) => {
    if (modal === true) await api.profiles.create(data);
    else if (modal) await api.profiles.update(modal.id, data);
    setModal(null);
    load();
  };

  const remove = async (p: QualityProfile) => {
    const used = p.watchlist_count
      ? ` ${p.watchlist_count} show${p.watchlist_count === 1 ? "" : "s"} use it and will keep its settings as their own.`
      : "";
    if (!confirm(`Delete profile "${p.name}"?${used}`)) return;
    try {
      await api.profiles.delete(p.id);
      if (String(p.id) === defaultId) onDefaultChange("");
      if (String(p.id) === movieDefaultId) onMovieDefaultChange("");
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete profile.");
    }
  };

  return (
    <>
      <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
        Reusable download preferences — for example "4K, fall back to 1080p after a day" — that you can assign to
        any show or movie. Editing a profile updates everything using it.
      </p>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48 sm:max-w-xs">
          <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Default for new TV shows</label>
          <select value={defaultId} onChange={(e) => onDefaultChange(e.target.value)} className={FIELD}>
            <option value="">None (custom settings)</option>
            {(profiles ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div className="min-w-0 flex-1 basis-48 sm:max-w-xs">
          <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Default for new movies</label>
          <select value={movieDefaultId} onChange={(e) => onMovieDefaultChange(e.target.value)} className={FIELD}>
            <option value="">Same as TV shows</option>
            {(profiles ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <button onClick={() => setModal(true)}
          className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">
          <Plus className="h-4 w-4" /> Add profile
        </button>
      </div>
      {error && <p className="mb-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
      {profiles === null ? (
        <Loader2 className="mx-auto h-5 w-5 animate-spin text-gray-400" />
      ) : profiles.length === 0 ? (
        <div className="rounded-lg border-2 border-dashed border-gray-200 dark:border-gray-700 py-6 text-center text-sm text-gray-400 dark:text-gray-600">
          No profiles yet.
        </div>
      ) : (
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {profiles.map((p) => (
            <li key={p.id} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-gray-900 dark:text-gray-100">{p.name}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {[p.quality, p.codec,
                    p.max_size_mb ? `max ${p.max_size_mb} MB` : null,
                    p.prefer_season_packs ? "season packs" : null,
                    p.fallback_quality ? `→ ${p.fallback_quality} after ${p.fallback_after_hours}h` : null,
                  ].filter(Boolean).join(" · ")}
                  {" · "}used by {p.watchlist_count} show{p.watchlist_count === 1 ? "" : "s"}
                </p>
              </div>
              <button onClick={() => setModal(p)} className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800">
                <Edit2 className="h-3.5 w-3.5" />
              </button>
              <button onClick={() => remove(p)} className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 dark:hover:bg-red-950 hover:text-red-500">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {modal !== null && (
        <ProfileModal initial={modal === true ? undefined : modal} onClose={() => setModal(null)} onSave={save} />
      )}
    </>
  );
}

// ── Section card ──────────────────────────────────────────────────────────────

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-5 shadow-sm">
      <h2 className="mb-4 text-base font-semibold text-gray-900 dark:text-gray-100">{title}</h2>
      {children}
    </section>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function Settings() {
  const [settings,         setSettings]         = useState<SettingsType>({});
  const [paths,            setPaths]            = useState<DownloadPath[]>([]);
  const [loading,          setLoading]          = useState(true);
  // Links like /settings#folders land on that section once the page has loaded.
  useEffect(() => {
    if (loading || !window.location.hash) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [loading]);
  const [saving,           setSaving]           = useState(false);
  const [testing,          setTesting]          = useState(false);
  const [testResult,       setTestResult]       = useState<{ success: boolean; message: string } | null>(null);
  const [pathModal,        setPathModal]        = useState<DownloadPath | true | null>(null);
  const [folderTests,      setFolderTests]      = useState<Record<number, FolderTest | "running" | { error: string }>>({});
  const [toast,            setToast]            = useState<string | null>(null);
  const [plexLibraries,    setPlexLibraries]    = useState<PlexLibrary[]>([]);
  const [plexTestResult,   setPlexTestResult]   = useState<PlexTestResult | null>(null);
  const [testingPlex,      setTestingPlex]      = useState(false);
  const [jellyfinTestResult, setJellyfinTestResult] = useState<JellyfinTestResult | null>(null);
  const [testingJellyfin,  setTestingJellyfin]  = useState(false);
  const [testingDigest,    setTestingDigest]    = useState(false);
  const [digestTestResult, setDigestTestResult] = useState<{ ok: boolean; message?: string; error?: string } | null>(null);
  const [digestPreview, setDigestPreview] = useState<string | null>(null);
  const [previewingDigest, setPreviewingDigest] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [sendingDigest, setSendingDigest] = useState(false);
  const [digestSends, setDigestSends] = useState<DigestSend[]>([]);
  const loadDigestSends = () => api.settings.digestHistory().then(setDigestSends).catch(() => {});
  useEffect(() => { loadDigestSends(); }, []);
  const [health,           setHealth]           = useState<HealthStatus>(null);
  const [exportingBackup,  setExportingBackup]  = useState(false);
  const [exportError,      setExportError]      = useState<string | null>(null);
  const [backupFile,       setBackupFile]       = useState<File | null>(null);
  const [restoringBackup,  setRestoringBackup]  = useState(false);
  const [restoreResult,    setRestoreResult]    = useState<RestoreResponse | null>(null);
  const [backupPass,       setBackupPass]       = useState("");
  const [backupPass2,      setBackupPass2]      = useState("");
  const [restorePass,      setRestorePass]      = useState("");

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(null), 3000); };

  const handleRevokeAllSessions = async () => {
    if (!confirm("This will sign out all active sessions. Continue?")) return;
    try {
      await api.auth.revoke();
      authStore.clearToken();
      showToast("All sessions revoked.");
    } catch (e: unknown) {
      showToast(`Error: ${(e as Error).message}`);
    }
  };

  const load = async () => {
    const [s, p] = await Promise.all([api.settings.get(), api.paths.list()]);
    setSettings(s); setPaths(p); setLoading(false);
  };
  useEffect(() => { load(); }, []);

  // Folders qBittorrent already uses, offered for one-click adding (loaded on its own,
  // so a slow or missing qBittorrent never holds up the page).
  const [qbFolders, setQbFolders] = useState<FolderSuggestion[]>([]);
  const [qbChecking, setQbChecking] = useState(false);
  const loadQbFolders = async () => {
    setQbChecking(true);
    try { setQbFolders((await api.paths.suggestions()).suggestions); }
    catch { setQbFolders([]); }
    finally { setQbChecking(false); }
  };
  useEffect(() => { loadQbFolders(); }, []);

  const fetchHealth = async () => {
    try {
      const res = await fetch("/health");
      if (res.ok) setHealth(await res.json());
      else setHealth(null);
    } catch {
      setHealth(null);
    }
  };
  useEffect(() => {
    fetchHealth();
    const id = setInterval(fetchHealth, 30_000);
    return () => clearInterval(id);
  }, []);

  const set = (k: string, v: string) => setSettings((s) => ({ ...s, [k]: v }));

  const [trakt, setTrakt] = useState<TraktStatus | null>(null);
  const [traktBusy, setTraktBusy] = useState<"test" | "sync" | "forget" | null>(null);
  const [traktMsg, setTraktMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { api.trakt.status().then(setTrakt).catch(() => {}); }, []);

  const saveTraktFields = () => api.settings.update({
    trakt_enabled: settings.trakt_enabled ?? "false",
    trakt_client_id: (settings.trakt_client_id ?? "").trim(),
    trakt_username: (settings.trakt_username ?? "").trim(),
    trakt_start: settings.trakt_start ?? "auto",
  });
  const testTrakt = async () => {
    setTraktBusy("test");
    setTraktMsg(null);
    try {
      const r = await api.trakt.test({
        client_id: (settings.trakt_client_id ?? "").trim(), username: (settings.trakt_username ?? "").trim(),
      });
      setTraktMsg(r.ok
        ? { ok: true, text: `Connected — ${r.shows} show${r.shows === 1 ? "" : "s"} on the watchlist.` }
        : { ok: false, text: r.error ?? "Test failed." });
    } catch (err) {
      setTraktMsg({ ok: false, text: err instanceof Error ? err.message : "Test failed." });
    } finally { setTraktBusy(null); }
  };
  const syncTrakt = async () => {
    setTraktBusy("sync");
    setTraktMsg(null);
    try {
      await saveTraktFields();   // the sync reads saved settings
      const r = await api.trakt.sync();
      setTraktMsg(r.ok ? { ok: true, text: describeTrakt(r) } : { ok: false, text: r.error ?? "Sync failed." });
      setTrakt(await api.trakt.status());
    } catch (err) {
      setTraktMsg({ ok: false, text: err instanceof Error ? err.message : "Sync failed." });
    } finally { setTraktBusy(null); }
  };
  const forgetTrakt = async () => {
    if (!confirm("Forget which Trakt shows were already handled? The next sync will consider every show on your watchlist again, including ones you removed from MediaMate.")) return;
    setTraktBusy("forget");
    try {
      await api.trakt.forgetHistory();
      setTrakt(await api.trakt.status());
      setTraktMsg({ ok: true, text: "Sync history cleared." });
    } finally { setTraktBusy(null); }
  };

  const [tmdbTesting, setTmdbTesting] = useState(false);
  const [tmdbResult, setTmdbResult] = useState<{ ok: boolean; message: string } | null>(null);
  const testTmdb = async () => {
    setTmdbTesting(true);
    setTmdbResult(null);
    try {
      setTmdbResult(await api.settings.testTmdb((settings.tmdb_api_key ?? "").trim()));
    } catch (err) {
      setTmdbResult({ ok: false, message: err instanceof Error ? err.message : "Test failed." });
    } finally { setTmdbTesting(false); }
  };
  const [jackettTesting, setJackettTesting] = useState(false);
  const [jackettResult, setJackettResult] = useState<JackettTestResult | null>(null);
  const testJackett = async () => {
    setJackettTesting(true);
    setJackettResult(null);
    try {
      setJackettResult(await api.settings.testJackett({
        url: settings.jackett_url ?? "", api_key: settings.jackett_api_key ?? "",
      }));
    } catch (err) {
      setJackettResult({ ok: false, error: err instanceof Error ? err.message : "Test failed." });
    } finally {
      setJackettTesting(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try { await api.settings.update(settings); showToast("Settings saved!"); }
    catch (e: unknown) { showToast(`Error: ${(e as Error).message}`); }
    finally { setSaving(false); }
  };

  const handleTestQbit = async () => {
    setTesting(true); setTestResult(null);
    try { setTestResult(await api.settings.testQbit()); }
    finally { setTesting(false); }
  };

  const handleTestPlex = async () => {
    setTestingPlex(true); setPlexTestResult(null);
    try {
      const result = await api.settings.testPlex({
        url: settings.plex_url ?? "",
        token: settings.plex_token ?? "",
        library_key: settings.plex_library_key || undefined,
      });
      setPlexTestResult(result);
      if (result.ok && result.libraries) setPlexLibraries(result.libraries);
    } finally { setTestingPlex(false); }
  };

  const handleTestJellyfin = async () => {
    setTestingJellyfin(true); setJellyfinTestResult(null);
    try {
      const result = await api.settings.testJellyfin({
        url: settings.jellyfin_url ?? "",
        api_key: settings.jellyfin_api_key ?? "",
      });
      setJellyfinTestResult(result);
    } finally { setTestingJellyfin(false); }
  };

  const digestForm = () => ({
    digest_smtp_host:     settings.digest_smtp_host ?? "",
    digest_smtp_port:     settings.digest_smtp_port ?? "587",
    digest_smtp_user:     settings.digest_smtp_user ?? "",
    digest_smtp_password: settings.digest_smtp_password ?? "",
    digest_from_email:    settings.digest_from_email ?? "",
    digest_recipients:    settings.digest_recipients ?? "",
    plex_url:             settings.plex_url ?? "",
    plex_token:           settings.plex_token ?? "",
    digest_excluded_libs: settings.digest_excluded_libs ?? "",
  });

  const handleTestDigest = async (sendTo = "") => {
    setTestingDigest(true); setDigestTestResult(null);
    try {
      setDigestTestResult(await api.settings.testDigest({ ...digestForm(), send_to: sendTo }));
    } finally { setTestingDigest(false); loadDigestSends(); }
  };

  const handleSendDigestNow = async () => {
    const n = (settings.digest_recipients ?? "").split(/[\s,;]+/).filter(Boolean).length;
    if (!window.confirm(`Send this week's digest to ${n} recipient${n === 1 ? "" : "s"} now? Each person gets their own copy.`)) return;
    setSendingDigest(true); setDigestTestResult(null);
    try {
      await api.settings.update(settings);           // send what's on screen
      let r = await api.settings.sendDigestNow();
      if (!r.ok && r.code === "recently_sent" && window.confirm(`${r.error} Send it again anyway?`)) {
        r = await api.settings.sendDigestNow(true);
      }
      setDigestTestResult(r);
    } catch (e) {
      setDigestTestResult({ ok: false, error: e instanceof Error ? e.message : String(e) });
    } finally { setSendingDigest(false); loadDigestSends(); }
  };

  const handlePreviewDigest = async () => {
    setPreviewingDigest(true); setDigestTestResult(null);
    try {
      const r = await api.settings.previewDigest(digestForm());
      if (r.ok && r.html) setDigestPreview(r.html);
      else setDigestTestResult({ ok: false, error: r.error ?? "Couldn't build the preview" });
    } catch (e) {
      setDigestTestResult({ ok: false, error: e instanceof Error ? e.message : String(e) });
    } finally { setPreviewingDigest(false); }
  };

  const handleExportBackup = async () => {
    if (backupPass.length < 8) { setExportError("Choose a passphrase of at least 8 characters."); return; }
    if (backupPass !== backupPass2) { setExportError("The two passphrases don't match."); return; }
    setExportingBackup(true);
    setExportError(null);
    try {
      const res = await api.backup.export(backupPass);
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: "Export failed" }));
        setExportError(err.detail ?? "Export failed");
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") ?? "";
      const match = cd.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? `mediamate-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e: unknown) {
      setExportError((e as Error).message);
    } finally {
      setExportingBackup(false);
    }
  };

  const handleRestoreBackup = async () => {
    if (!backupFile) return;
    if (!confirm("This will replace all current settings and data with the contents of the backup. Are you sure?")) return;
    setRestoringBackup(true);
    setRestoreResult(null);
    try {
      const res = await api.backup.restore(backupFile, restorePass);
      const raw = await res.json().catch(() => ({ ok: false, error: "Unexpected response from server" }));
      const body: RestoreResponse = res.ok ? raw : { ok: false, error: raw.error ?? (typeof raw.detail === "string" ? raw.detail : "Restore failed") };
      setRestoreResult(body);
      if (body.ok) {
        setTimeout(() => window.location.reload(), 2000);
      }
    } catch (e: unknown) {
      setRestoreResult({ ok: false, error: (e as Error).message });
    } finally {
      setRestoringBackup(false);
    }
  };

  const testFolder = async (id: number) => {
    setFolderTests((t) => ({ ...t, [id]: "running" }));
    try {
      const r = await api.paths.test(id);
      setFolderTests((t) => ({ ...t, [id]: r }));
      load();                                  // refresh "Not found here" and free space
    } catch (e) {
      setFolderTests((t) => ({ ...t, [id]: { error: e instanceof Error ? e.message : "Test failed." } }));
    }
  };

  const testAllFolders = async () => {
    for (const p of paths) await testFolder(p.id);
  };

  const handlePathSave = async (data: FolderForm) => {
    let saved: DownloadPath | undefined;
    if (pathModal === true) saved = await api.paths.create(data);
    else if (pathModal && typeof pathModal === "object") saved = await api.paths.update(pathModal.id, data);
    setPathModal(null); load();
    if (saved) testFolder(saved.id);   // show straight away whether MediaMate can use it
  };

  const addQbFolder = async (f: FolderSuggestion) => {
    const saved = await api.paths.create({
      name: f.name,
      path: f.path,
      local_path: f.visible_here && f.local !== f.path ? f.local : null,
      downloads: true,
      scan: f.visible_here,
      is_default: paths.every((p) => !p.downloads),
    });
    setQbFolders((list) => list.filter((x) => x.path !== f.path));
    await load();
    testFolder(saved.id);
  };

  const handlePathDelete = async (id: number) => {
    if (!confirm("Remove this folder?")) return;
    await api.paths.delete(id); load(); loadQbFolders();
  };

  if (loading) return (
    <div className="flex h-full items-center justify-center">
      <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
    </div>
  );

  return (
    <div className="px-4 py-6 sm:px-6 max-w-2xl">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Settings</h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">Configure your qBittorrent connection and preferences.</p>
      </div>

      {/* System status bar */}
      <div className="mb-6 flex items-center gap-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-4 py-3 text-sm shadow-sm">
        <span className={`h-2 w-2 shrink-0 rounded-full ${
          health === null ? "bg-gray-400 dark:bg-gray-600" :
          health.status === "ok" ? "bg-green-500" : "bg-amber-400"
        }`} />
        <span className="font-medium text-gray-700 dark:text-gray-300">
          {health === null ? "Unreachable" : health.status === "ok" ? "System healthy" : "Degraded"}
        </span>
        {health !== null && (
          <>
            <span className="text-gray-300 dark:text-gray-600">·</span>
            <span className="text-gray-400 dark:text-gray-500">Up {fmtUptime(health.uptime_seconds)}</span>
            <span className="text-gray-300 dark:text-gray-600">·</span>
            <span className="text-gray-400 dark:text-gray-500">v{health.version}</span>
          </>
        )}
      </div>

      <div className="space-y-6">
        {/* qBittorrent */}
        <Section title="qBittorrent Connection">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Host" value={settings.qbit_host ?? ""} onChange={(v) => set("qbit_host", v)} placeholder="192.168.1.100" />
            <Field label="Port" value={settings.qbit_port ?? ""} onChange={(v) => set("qbit_port", v)} placeholder="8080" />
            <Field label="Username" value={settings.qbit_username ?? ""} onChange={(v) => set("qbit_username", v)} placeholder="admin" />
            <Field label="Password" type="password" value={settings.qbit_password ?? ""} onChange={(v) => set("qbit_password", v)} placeholder="••••••••" />
            <div className="sm:col-span-2">
              <Field label="Category" hint="Torrents added by MediaMate will use this category in qBittorrent." value={settings.qbit_category ?? ""} onChange={(v) => set("qbit_category", v)} placeholder="mediamate" />
            </div>
            <Field label="Music category" hint="Album downloads use this category, so qBittorrent can keep them apart." value={settings.qbit_music_category ?? ""} onChange={(v) => set("qbit_music_category", v)} placeholder="music" />
            <FolderSummary label="Album downloads go to" folder={paths.find((p) => p.music_downloads)}
                           empty={'A folder named "Music", else the default download folder'} />
          </div>
          <label className="mt-4 flex cursor-pointer items-start gap-3">
            <input type="checkbox" checked={settings.music_remove_after_import !== "false"}
              onChange={(e) => set("music_remove_after_import", e.target.checked ? "true" : "false")}
              className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600" />
            <div>
              <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Remove albums from qBittorrent once they're in the music library</span>
              <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                After every track is safely in the music library, the torrent is removed and its download folder goes to the music trash (kept 30 days), so there's no second copy. Plex is asked to rescan its music either way.
              </p>
            </div>
          </label>
          <div className="mt-4 flex items-center gap-3">
            <button onClick={handleTestQbit} disabled={testing}
              className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50">
              {testing && <Loader2 className="h-4 w-4 animate-spin" />}
              Test connection
            </button>
            {testResult && (
              <span className={`flex items-center gap-1.5 text-sm font-medium ${testResult.success ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
                {testResult.success ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
                {testResult.message}
              </span>
            )}
          </div>
        </Section>

        {/* Folders: where downloads go and where the media engine works */}
        <div id="folders" className="scroll-mt-4">
        <Section title="Folders">
          <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
            One list for both: folders qBittorrent downloads into, and folders the Library scans and encodes.
            When qBittorrent sees a folder under a different path, a path mapping (Auto pipeline) or "Path here" connects the two.
          </p>
          <div className="mb-4 flex justify-end gap-2">
            {paths.length > 0 && (
              <button onClick={testAllFolders} disabled={Object.values(folderTests).includes("running")}
                className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50">
                <Stethoscope className="h-4 w-4" />
                Test all
              </button>
            )}
            <button onClick={() => setPathModal(true)}
              className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">
              <Plus className="h-4 w-4" />
              Add folder
            </button>
          </div>
          {qbFolders.length > 0 && (
            <div className="mb-4 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/60 dark:bg-blue-950/20 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-sm font-medium text-gray-900 dark:text-gray-100">Found in qBittorrent</p>
                <button onClick={loadQbFolders} disabled={qbChecking} aria-label="Look again"
                        className="rounded-lg p-1 text-gray-500 hover:bg-white dark:hover:bg-gray-800 disabled:opacity-50">
                  <RefreshCw className={`h-3.5 w-3.5 ${qbChecking ? "animate-spin" : ""}`} />
                </button>
              </div>
              <p className="mb-2 text-xs text-gray-600 dark:text-gray-400">Folders qBittorrent saves into that aren't in this list yet.</p>
              <ul className="space-y-2">
                {qbFolders.map((f) => (
                  <li key={f.path} className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-xs text-gray-900 dark:text-gray-100" title={f.path}>{f.path}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">{f.why.join(" · ")}</p>
                      {f.visible_here ? (
                        <p className="truncate text-xs text-green-700 dark:text-green-400" title={f.local}>
                          {f.how === "same path" ? "MediaMate sees it too" : `MediaMate sees it at ${f.local}`}
                          {f.how === "found by name" && " (found by its folder name)"}
                        </p>
                      ) : (
                        <p className="text-xs text-amber-700 dark:text-amber-400">MediaMate can't see it yet: it will take downloads, and Test shows how to mount it</p>
                      )}
                    </div>
                    <button onClick={() => addQbFolder(f)}
                            className="flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700">
                      <Plus className="h-3.5 w-3.5" />Add
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {paths.length === 0 ? (
            <div className="rounded-lg border-2 border-dashed border-gray-200 dark:border-gray-700 py-8 text-center text-sm text-gray-400 dark:text-gray-600">
              <FolderOpen className="mx-auto mb-2 h-8 w-8 opacity-40" />
              No folders yet. Add one above.
            </div>
          ) : (
            <ul className="divide-y divide-gray-100 dark:divide-gray-800">
              {paths.map((p) => { const t = folderTests[p.id]; return (
                <li key={p.id} className="py-2.5">
                 <div className="flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-gray-900 dark:text-gray-100">{p.name}</span>
                      {p.protected && (
                        <span title="Never renamed or moved into the TV or Movies folders"
                              className="rounded-full bg-red-100 dark:bg-red-900/40 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 dark:text-red-300">
                          Protected
                        </span>
                      )}
                      {p.is_default && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-yellow-100 dark:bg-yellow-900/40 px-1.5 py-0.5 text-[10px] font-semibold text-yellow-700 dark:text-yellow-400">
                          <Star className="h-2.5 w-2.5" /> Default
                        </span>
                      )}
                      {p.role && <span className="rounded-full bg-violet-50 dark:bg-violet-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700 dark:text-violet-300">{ROLE_LABEL[p.role]}</span>}
                      {p.music_downloads && <span className="rounded-full bg-fuchsia-50 dark:bg-fuchsia-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-fuchsia-700 dark:text-fuchsia-300">Album downloads</span>}
                      {p.downloads && <span className="rounded-full bg-blue-50 dark:bg-blue-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:text-blue-300">Downloads</span>}
                      {p.scan && <span className="rounded-full bg-green-50 dark:bg-green-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-green-700 dark:text-green-300">Scan &amp; encode</span>}
                      {!p.exists_here && (p.scan || p.downloads) && (
                        <span className="rounded-full bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                              title="MediaMate can't see this folder. Mount it, or add a path mapping.">Not found here</span>
                      )}
                    </div>
                    <p className="text-xs text-gray-400 dark:text-gray-500 font-mono truncate" title={p.path}>{p.path}</p>
                    {p.local && p.local !== p.path && (
                      <p className="text-xs text-gray-400 dark:text-gray-500 font-mono truncate" title="Where MediaMate sees it">here: {p.local}</p>
                    )}
                    {(p.notes ?? []).map((n) => (
                      <p key={n} className="text-xs font-medium text-amber-700 dark:text-amber-400">⚠ {n}</p>
                    ))}
                    {p.scan && p.target_summary && (
                      <p className="text-xs text-gray-500 dark:text-gray-400">Target: {p.target_summary}</p>
                    )}
                    {p.free_bytes != null && (
                      <p className={`text-xs ${p.low_space ? "font-medium text-amber-600 dark:text-amber-400" : "text-gray-400 dark:text-gray-500"}`}>
                        {(p.free_bytes / 1e9).toFixed(1)} GB free{p.low_space ? " — low space" : ""}
                      </p>
                    )}
                  </div>
                  <button onClick={() => testFolder(p.id)} disabled={t === "running"} aria-label={`Test ${p.name}`}
                    title="Check that MediaMate (and qBittorrent) can use this folder"
                    className="flex items-center gap-1 rounded-lg border border-gray-300 dark:border-gray-600 px-2 py-1 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50">
                    {t === "running" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Stethoscope className="h-3.5 w-3.5" />}
                    Test
                  </button>
                  <button onClick={() => setPathModal(p)} aria-label={`Edit ${p.name}`} className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800">
                    <Edit2 className="h-3.5 w-3.5" />
                  </button>
                  <button onClick={() => handlePathDelete(p.id)} aria-label={`Remove ${p.name}`} className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 dark:hover:bg-red-950 hover:text-red-500">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                 </div>
                 {t && t !== "running" && ("error" in t
                   ? <p className="mt-2 text-xs text-red-600 dark:text-red-400">{t.error}</p>
                   : <FolderTestResult result={t} />)}
                </li>
              ); })}
            </ul>
          )}
          <div className="mt-4 border-t border-gray-100 dark:border-gray-800 pt-4 sm:max-w-xs">
            <Field
              label="Low disk-space warning (GB)"
              hint="Alert and show a banner when a folder has less free space than this. 0 disables."
              type="number"
              value={settings.low_disk_warn_gb ?? "10"}
              onChange={(v) => set("low_disk_warn_gb", v)}
            />
          </div>
        </Section>
        </div>

        {/* Auto-scanner */}
        <Section title="Auto-scanner">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Scan interval (minutes)</label>
              <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">How often MediaMate checks for new episodes.</p>
              <input type="number" min={5} value={settings.scan_interval_minutes ?? "60"} onChange={(e) => set("scan_interval_minutes", e.target.value)} className={FIELD} />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Minimum seeds</label>
              <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">Only download if a torrent has at least this many seeds.</p>
              <input type="number" min={0} value={settings.min_seeds ?? "3"} onChange={(e) => set("min_seeds", e.target.value)} className={FIELD} />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Remove finished movies after (days)</label>
              <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">A movie leaves the Watchlist this long after its download finishes, unless you keep it. The file stays in the Library. 0 = never.</p>
              <input type="number" min={0} value={settings.watchlist_movie_keep_days ?? "30"} onChange={(e) => set("watchlist_movie_keep_days", e.target.value)} className={FIELD} />
            </div>
          </div>

          <div className="mt-4 border-t border-gray-100 dark:border-gray-800 pt-4">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={settings.remove_on_complete === "true"}
                onChange={(e) => set("remove_on_complete", e.target.checked ? "true" : "false")}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600"
              />
              <div>
                <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  Remove from qBittorrent when download completes
                </span>
                <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                  Once a torrent finishes downloading and starts seeding, MediaMate will remove it from
                  qBittorrent automatically. Your downloaded files are kept — only the torrent entry is removed.
                </p>
              </div>
            </label>
          </div>

          <div className="mt-4 border-t border-gray-100 dark:border-gray-800 pt-4">
            <CheckRow
              label="Automatically retry failed or stalled downloads"
              hint="When a watchlist download errors out or makes no progress, remove it and grab the next-best release for that episode."
              checked={(settings.retry_enabled ?? "true") === "true"}
              onChange={(v) => set("retry_enabled", v ? "true" : "false")}
            />
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field
                label="Stall after (hours)"
                hint="No download progress for this long counts as stalled."
                type="number"
                value={settings.stall_hours ?? "2"}
                onChange={(v) => set("stall_hours", v)}
              />
              <Field
                label="Max attempts per episode"
                hint="Including the first grab. After this MediaMate gives up and alerts you."
                type="number"
                value={settings.retry_max_attempts ?? "3"}
                onChange={(v) => set("retry_max_attempts", v)}
              />
            </div>
          </div>
        </Section>

        {/* Jackett / Prowlarr */}
        <Section title="Jackett / Prowlarr">
          <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
            Optional. Connect to Jackett or Prowlarr to search hundreds of additional indexers.
            Leave blank to use only the built-in NYAA and TPB sources.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="URL" value={settings.jackett_url ?? ""} onChange={(v) => set("jackett_url", v)} placeholder="http://localhost:9117" />
            <Field label="API Key" value={settings.jackett_api_key ?? ""} onChange={(v) => set("jackett_api_key", v)} placeholder="your-api-key" />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              onClick={testJackett}
              disabled={jackettTesting}
              className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
            >
              {jackettTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Test connection
            </button>
            {jackettResult && (
              <span className={`flex items-center gap-1 text-sm ${jackettResult.ok ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
                {jackettResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
                {jackettResult.ok
                  ? `Connected to ${jackettResult.kind}${jackettResult.version ? ` ${jackettResult.version}` : ""} — ${jackettResult.indexers} indexer${jackettResult.indexers === 1 ? "" : "s"} enabled`
                  : jackettResult.error}
              </span>
            )}
          </div>
        </Section>

        {/* Media engine */}
        <Section title="Media engine">
          <MediaSettings />
        </Section>

        {/* Auto pipeline */}
        <Section title="Auto pipeline">
          <PipelineSettings />
        </Section>

        {/* Quality profiles */}
        <Section title="Quality Profiles">
          <ProfilesSection
            defaultId={settings.default_profile_id ?? ""}
            onDefaultChange={(id) => set("default_profile_id", id)}
            movieDefaultId={settings.default_movie_profile_id ?? ""}
            onMovieDefaultChange={(id) => set("default_movie_profile_id", id)}
          />
        </Section>

        {/* Trakt */}
        <Section title="Trakt Watchlist Sync">
          <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
            Shows you add to your Trakt watchlist are added to MediaMate automatically (checked every 6 hours).
            Trakt has no push notifications for this, so MediaMate polls it. You need a free API app:
            create one at <span className="font-mono">trakt.tv/oauth/applications</span> (any name; redirect URI{" "}
            <span className="font-mono">urn:ietf:wg:oauth:2.0:oob</span>) and paste its <em>Client ID</em> below.
            Your watchlist must be public (Trakt → Settings → Privacy).
          </p>
          <CheckRow
            label="Sync my Trakt watchlist automatically"
            checked={(settings.trakt_enabled ?? "false") === "true"}
            onChange={(v) => set("trakt_enabled", v ? "true" : "false")}
          />
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Client ID" value={settings.trakt_client_id ?? ""} onChange={(v) => set("trakt_client_id", v)} placeholder="64-character Trakt client ID" autoComplete="off" />
            <Field label="Trakt username" value={settings.trakt_username ?? ""} onChange={(v) => set("trakt_username", v)} placeholder="your-username" autoComplete="off" />
          </div>
          <div className="mt-3 sm:max-w-xs">
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">New shows start from</label>
            <select value={settings.trakt_start ?? "auto"} onChange={(e) => set("trakt_start", e.target.value)} className={FIELD}>
              <option value="auto">Automatic</option>
              <option value="next">Next new episode</option>
              <option value="beginning">The beginning</option>
            </select>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              Automatic starts at the next episode for shows still airing, and at the beginning for finished ones.
            </p>
          </div>
          <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
            To avoid flooding your downloads, at most {trakt?.max_new_per_run ?? 10} new shows are added per sync; the rest follow on the next one.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button onClick={testTrakt} disabled={traktBusy !== null}
              className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50">
              {traktBusy === "test" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Test connection
            </button>
            <button onClick={syncTrakt} disabled={traktBusy !== null}
              className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50">
              {traktBusy === "sync" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Sync now
            </button>
            {trakt && trakt.seen_count > 0 && (
              <button onClick={forgetTrakt} disabled={traktBusy !== null}
                className="rounded-lg px-3 py-1.5 text-sm text-gray-500 dark:text-gray-400 hover:underline disabled:opacity-50">
                Forget sync history ({trakt.seen_count})
              </button>
            )}
          </div>
          {traktMsg && (
            <p className={`mt-2 flex items-start gap-1 text-sm ${traktMsg.ok ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
              {traktMsg.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>{traktMsg.text}</span>
            </p>
          )}
          {!traktMsg && trakt?.last_result && (
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
              Last sync {new Date(trakt.last_result.at).toLocaleString()}:{" "}
              {trakt.last_result.ok ? describeTrakt(trakt.last_result) : trakt.last_result.error}
            </p>
          )}
        </Section>

        {/* Discovery */}
        <Section title="Discovery">
          <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
            The Browse page lists popular shows airing in this country, using free TVMaze schedules.
          </p>
          <div className="sm:max-w-xs">
            <Field
              label="Country code"
              hint="Two letters, e.g. US, CA, GB, AU."
              value={settings.browse_country ?? "US"}
              onChange={(v) => set("browse_country", v.toUpperCase().slice(0, 2))}
              placeholder="US"
            />
          </div>
          <p className="mb-3 mt-5 text-xs text-gray-500 dark:text-gray-400">
            Posters for movies come from TMDB, which needs your own free API key
            (themoviedb.org → Settings → API). Paste either the "API Key" or the "API Read Access Token".
            Leave blank to show posters for TV shows only.
          </p>
          <div className="sm:max-w-md">
            <Field
              label="TMDB API key"
              value={settings.tmdb_api_key ?? ""}
              onChange={(v) => { set("tmdb_api_key", v); setTmdbResult(null); }}
              placeholder="32-character key or read access token"
              autoComplete="off"
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              onClick={testTmdb}
              disabled={tmdbTesting || !(settings.tmdb_api_key ?? "").trim()}
              className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
            >
              {tmdbTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Test key
            </button>
            {tmdbResult && (
              <span className={`flex items-center gap-1 text-sm ${tmdbResult.ok ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
                {tmdbResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
                {tmdbResult.message}
              </span>
            )}
          </div>
        </Section>

        {/* Plex */}
        <div id="music">
        <Section title="Music">
          <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
            Follow artists on the Watchlist's Music tab. Finished albums are tagged from MusicBrainz and linked into this
            folder as <code>Artist/Album (Year)/01 - Title.flac</code> (the torrent keeps seeding). Point a Plex Music library at it.
          </p>
          <FolderSummary label="Music library" folder={paths.find((p) => p.role === "music")}
                         empty="Not set: give a folder the job “Library for: Music library”" />
        </Section>
        </div>

        <Section title="Plex Media Server">
          <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
            Optional. MediaMate will refresh your Plex library whenever a download completes.
          </p>
          <div className="mb-4 border-b border-gray-100 dark:border-gray-800 pb-4">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={settings.plex_enabled === "true"}
                onChange={(e) => set("plex_enabled", e.target.checked ? "true" : "false")}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600"
              />
              <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Enable Plex library refresh</span>
            </label>
          </div>
          <div className={`space-y-3 ${settings.plex_enabled !== "true" ? "opacity-50 pointer-events-none" : ""}`}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Plex URL" value={settings.plex_url ?? ""} onChange={(v) => set("plex_url", v)} placeholder="http://192.168.1.100:32400" />
              <div>
                <Field label="Plex token" type="password" value={settings.plex_token ?? ""} onChange={(v) => set("plex_token", v)} placeholder="Your X-Plex-Token" />
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  <a href="https://support.plex.tv/articles/204059436" target="_blank" rel="noopener noreferrer" className="text-blue-600 dark:text-blue-400 underline">
                    How to find your Plex token
                  </a>
                </p>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Library to refresh</label>
              <select value={settings.plex_library_key ?? ""} onChange={(e) => set("plex_library_key", e.target.value)} className={FIELD}>
                <option value="">All libraries</option>
                {plexLibraries.map((lib) => (
                  <option key={lib.key} value={lib.key}>{lib.title} ({lib.type})</option>
                ))}
              </select>
              {plexLibraries.length === 0 && (
                <p className="mt-1 text-xs text-gray-400 dark:text-gray-500">Click "Test connection" to load available libraries.</p>
              )}
            </div>
            <div className="flex items-center gap-3">
              <button onClick={handleTestPlex} disabled={testingPlex}
                className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50">
                {testingPlex && <Loader2 className="h-4 w-4 animate-spin" />}
                Test connection
              </button>
              {plexTestResult && (
                <span className={`flex items-center gap-1.5 text-sm font-medium ${plexTestResult.ok ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
                  {plexTestResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
                  {plexTestResult.ok
                    ? `${plexLibraries.length} librar${plexLibraries.length === 1 ? "y" : "ies"} found`
                    : plexTestResult.error}
                </span>
              )}
            </div>
            <div className="border-t border-gray-100 pt-3 dark:border-gray-800">
              <label className="flex cursor-pointer items-start gap-3">
                <input type="checkbox" checked={settings.plex_sync_enabled === "true"}
                       onChange={(e) => set("plex_sync_enabled", e.target.checked ? "true" : "false")}
                       className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600" />
                <span>
                  <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">Sync star ratings &amp; collections with Plex</span>
                  <span className="block text-xs text-gray-500 dark:text-gray-400">
                    Stars and collections set in the Library go to Plex, and ones set in Plex show in the Library
                    (every 30 minutes). If both change, Plex wins. Ratings are the Plex owner's. Protected folders are never sent.
                  </span>
                </span>
              </label>
              {settings.plex_sync_enabled === "true" && <PlexSyncPanel />}
            </div>
          </div>
        </Section>

        {/* Jellyfin */}
        <Section title="Jellyfin">
          <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
            Optional. MediaMate will refresh your Jellyfin library whenever a download completes.
          </p>
          <div className="mb-4 border-b border-gray-100 dark:border-gray-800 pb-4">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={settings.jellyfin_enabled === "true"}
                onChange={(e) => set("jellyfin_enabled", e.target.checked ? "true" : "false")}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600"
              />
              <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Enable Jellyfin library refresh</span>
            </label>
          </div>
          <div className={`space-y-3 ${settings.jellyfin_enabled !== "true" ? "opacity-50 pointer-events-none" : ""}`}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Jellyfin URL" value={settings.jellyfin_url ?? ""} onChange={(v) => set("jellyfin_url", v)} placeholder="http://192.168.1.100:8096" />
              <Field label="API key" type="password" value={settings.jellyfin_api_key ?? ""} onChange={(v) => set("jellyfin_api_key", v)} placeholder="Your API key" />
            </div>
            <Field
              label="Library ID"
              value={settings.jellyfin_library_id ?? ""}
              onChange={(v) => set("jellyfin_library_id", v)}
              placeholder="Leave blank to refresh all libraries"
              hint="The ItemId of a specific library, or leave blank to refresh everything."
            />
            <div className="flex items-center gap-3">
              <button onClick={handleTestJellyfin} disabled={testingJellyfin}
                className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50">
                {testingJellyfin && <Loader2 className="h-4 w-4 animate-spin" />}
                Test connection
              </button>
              {jellyfinTestResult && (
                <span className={`flex items-center gap-1.5 text-sm font-medium ${jellyfinTestResult.ok ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
                  {jellyfinTestResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
                  {jellyfinTestResult.ok
                    ? `${jellyfinTestResult.server_name} v${jellyfinTestResult.version}`
                    : jellyfinTestResult.error}
                </span>
              )}
            </div>
          </div>
        </Section>

        {/* Notifications */}
        <Section title="Notifications">
          <div className="mb-5 border-b border-gray-100 dark:border-gray-800 pb-5">
            <PushSettings />
          </div>
          <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
            Uses{" "}
            <a href="https://github.com/caronc/apprise" target="_blank" rel="noopener noreferrer" className="text-blue-600 dark:text-blue-400 underline">
              Apprise
            </a>{" "}
            — supports Telegram, Discord, Slack, email, Pushover, and 60+ more. Leave blank to disable.
          </p>
          <Field label="Apprise URL" value={settings.apprise_url ?? ""} onChange={(v) => set("apprise_url", v)} placeholder="tgram://bottoken/ChatID" />

          <div className="mt-4 space-y-3 border-t border-gray-100 dark:border-gray-800 pt-4">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">Send an alert when…</p>
            <CheckRow
              label="A watchlist episode is grabbed"
              checked={(settings.notify_on_grab ?? "true") === "true"}
              onChange={(v) => set("notify_on_grab", v ? "true" : "false")}
            />
            <CheckRow
              label="Music albums could be upgraded or have missing tracks (after a library scan, at most daily)"
              checked={(settings.music_upgrade_notify ?? "true") === "true"}
              onChange={(v) => set("music_upgrade_notify", v ? "true" : "false")}
            />
            <CheckRow
              label="A download completes"
              checked={(settings.notify_on_complete ?? "true") === "true"}
              onChange={(v) => set("notify_on_complete", v ? "true" : "false")}
            />
            <CheckRow
              label="A download fails"
              checked={(settings.notify_on_failed ?? "true") === "true"}
              onChange={(v) => set("notify_on_failed", v ? "true" : "false")}
            />
            <CheckRow
              label="A download stalls"
              checked={(settings.notify_on_stalled ?? "true") === "true"}
              onChange={(v) => set("notify_on_stalled", v ? "true" : "false")}
            />
          </div>
        </Section>

        {/* Weekly Digest */}
        <Section title="Weekly Digest Email">
          <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
            Send a weekly email listing new Movies and TV Shows added to Plex, split into regular and mature sections by content rating.
          </p>
          <div className="mb-4 border-b border-gray-100 dark:border-gray-800 pb-4">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={settings.digest_enabled === "true"}
                onChange={(e) => set("digest_enabled", e.target.checked ? "true" : "false")}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600"
              />
              <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Enable weekly digest</span>
            </label>
          </div>

          <div className={`space-y-4 ${settings.digest_enabled !== "true" ? "opacity-50 pointer-events-none" : ""}`}>
            {/* SMTP */}
            <div>
              <h3 className="mb-3 text-sm font-semibold text-gray-700 dark:text-gray-300">SMTP Configuration</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="SMTP Host" value={settings.digest_smtp_host ?? ""} onChange={(v) => set("digest_smtp_host", v)} placeholder="smtp.gmail.com" />
                <Field label="Port" value={settings.digest_smtp_port ?? "587"} onChange={(v) => set("digest_smtp_port", v)} placeholder="587" />
                <Field label="Username" value={settings.digest_smtp_user ?? ""} onChange={(v) => set("digest_smtp_user", v)} placeholder="you@gmail.com" />
                <Field label="Password" type="password" value={settings.digest_smtp_password ?? ""} onChange={(v) => set("digest_smtp_password", v)} placeholder="••••••••" />
                <div className="sm:col-span-2">
                  <Field
                    label="From address"
                    value={settings.digest_from_email ?? ""}
                    onChange={(v) => set("digest_from_email", v)}
                    placeholder="MediaMate <you@gmail.com>"
                    hint="Defaults to the username above if left blank."
                  />
                </div>
              </div>
            </div>

            {/* Recipients */}
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Recipients</label>
              <p className="mb-1 text-xs text-gray-500 dark:text-gray-400">One email address per line, or comma-separated.</p>
              <textarea
                rows={3}
                value={settings.digest_recipients ?? ""}
                onChange={(e) => set("digest_recipients", e.target.value)}
                placeholder={"alice@example.com\nbob@example.com"}
                className={`${FIELD} resize-y`}
              />
            </div>

            {/* Schedule */}
            <div>
              <h3 className="mb-3 text-sm font-semibold text-gray-700 dark:text-gray-300">Schedule (UTC)</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Day of week</label>
                  <select value={settings.digest_day_of_week ?? "mon"} onChange={(e) => set("digest_day_of_week", e.target.value)} className={FIELD}>
                    {([["mon","Monday"],["tue","Tuesday"],["wed","Wednesday"],["thu","Thursday"],["fri","Friday"],["sat","Saturday"],["sun","Sunday"]] as [string,string][]).map(([v,l]) => (
                      <option key={v} value={v}>{l}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">Hour (UTC)</label>
                  <select value={settings.digest_hour ?? "8"} onChange={(e) => set("digest_hour", e.target.value)} className={FIELD}>
                    {Array.from({length: 24}, (_, i) => (
                      <option key={i} value={String(i)}>{String(i).padStart(2,"0")}:00 UTC</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Excluded libraries */}
            <div>
              <Field
                label="Excluded libraries"
                value={settings.digest_excluded_libs ?? ""}
                onChange={(v) => set("digest_excluded_libs", v)}
                placeholder="bellesa, adult-content"
                hint="Comma-separated Plex library names to exclude from the digest (case-insensitive)."
              />
            </div>

            {/* Preview and test */}
            <div className="space-y-3 border-t border-gray-100 dark:border-gray-800 pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <button onClick={handlePreviewDigest} disabled={previewingDigest}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                  {previewingDigest && <Loader2 className="h-4 w-4 animate-spin" />}
                  Preview
                </button>
                <input type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)}
                  placeholder={(settings.digest_recipients ?? "").split(/[\s,]+/).filter(Boolean)[0] || "you@example.com"}
                  aria-label="Send a test to this address"
                  className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 sm:max-w-xs" />
                <button
                  onClick={() => handleTestDigest(testTo.trim() || (settings.digest_recipients ?? "").split(/[\s,]+/).filter(Boolean)[0] || "")}
                  disabled={testingDigest}
                  className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50"
                >
                  {testingDigest && <Loader2 className="h-4 w-4 animate-spin" />}
                  Send me a test
                </button>
                <button onClick={handleSendDigestNow} disabled={sendingDigest}
                  className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50">
                  {sendingDigest && <Loader2 className="h-4 w-4 animate-spin" />}
                  Send to everyone now
                </button>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Preview shows this week's digest as it would look now. A test goes only to the address above (or the first recipient), and doesn't count as this week's digest. Send to everyone now saves these settings and counts as this week's digest. Each recipient gets their own copy, so nobody sees the other addresses.
              </p>
              {digestTestResult && (
                <span className={`flex items-center gap-1.5 text-sm font-medium ${digestTestResult.ok ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
                  {digestTestResult.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
                  {digestTestResult.ok ? digestTestResult.message : digestTestResult.error}
                </span>
              )}
              {digestSends.length > 0 && (
                <div>
                  <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">Recent sends</h4>
                  <ul className="divide-y divide-gray-100 text-xs dark:divide-gray-800">
                    {digestSends.slice(0, 8).map((d) => (
                      <li key={d.at + d.kind} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
                        <span className="tabular-nums text-gray-700 dark:text-gray-300">{new Date(d.at).toLocaleString()}</span>
                        <span className="text-gray-500 dark:text-gray-400">{d.kind === "scheduled" ? "Weekly" : d.kind === "manual" ? "Sent now" : "Test"}</span>
                        {d.error
                          ? <span className="min-w-0 break-words text-red-600 dark:text-red-400">Failed: {d.error}</span>
                          : <span className="text-green-700 dark:text-green-400">{d.sent} recipient{d.sent === 1 ? "" : "s"}</span>}
                        {Object.keys(d.failed ?? {}).length > 0 && (
                          <span className="min-w-0 break-words text-amber-700 dark:text-amber-300">not delivered: {Object.keys(d.failed).join(", ")}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </Section>

        {digestPreview && (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Digest preview"
               onClick={() => setDigestPreview(null)}>
            <div className="flex h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl dark:bg-gray-900 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center gap-2 border-b border-gray-200 px-4 py-3 dark:border-gray-700">
                <h2 className="flex-1 text-sm font-semibold text-gray-900 dark:text-gray-100">Digest preview</h2>
                <button onClick={() => setDigestPreview(null)} className="rounded-lg px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800">Close</button>
              </div>
              <iframe title="Digest preview" srcDoc={digestPreview} sandbox="" className="min-h-0 w-full flex-1 bg-white" />
            </div>
          </div>
        )}

        {/* Data management */}
        <Section title="Data management">
          <div className="mb-6">
            <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">Import from AuTorrent / FileSplitter</h3>
            <p className="mt-0.5 mb-3 text-xs text-gray-500 dark:text-gray-400">
              Merge an old <code>autorrent.db</code> or <code>filesplitter.db</code> into this install. Safe to repeat.
            </p>
            <ImportPanel />
          </div>
          {/* Export */}
          <div className="space-y-3">
            <div>
              <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">Export backup</h3>
              <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                Download a ZIP file containing your database and settings. Use this before upgrading or migrating to a new server.
                Passwords, API keys and tokens inside it are encrypted with a passphrase you choose; everything else stays readable.
              </p>
            </div>
            <div className="grid max-w-md gap-2 sm:grid-cols-2">
              <input type="password" autoComplete="new-password" placeholder="Passphrase (8+ characters)" value={backupPass}
                     onChange={(e) => setBackupPass(e.target.value)} className={FIELD} />
              <input type="password" autoComplete="new-password" placeholder="Passphrase again" value={backupPass2}
                     onChange={(e) => setBackupPass2(e.target.value)} className={FIELD} />
            </div>
            <p className="text-xs text-amber-600 dark:text-amber-400">Keep this passphrase: without it, the passwords and keys in the backup can't be restored.</p>
            <button
              onClick={handleExportBackup}
              disabled={exportingBackup}
              className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-60"
            >
              {exportingBackup ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              Download backup
            </button>
            {exportError && (
              <div className="flex items-center gap-2 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950 px-3 py-2 text-sm text-red-700 dark:text-red-400">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {exportError}
              </div>
            )}
          </div>

          <div className="my-5 border-t border-gray-100 dark:border-gray-800" />

          {/* Restore */}
          <div className="space-y-3">
            <div>
              <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300">Restore from backup</h3>
              <p className="mt-0.5 text-xs text-amber-600 dark:text-amber-400">
                Warning: restoring will replace your current database and settings with the contents of the backup. This cannot be undone.
              </p>
            </div>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-dashed border-gray-300 dark:border-gray-600 px-4 py-3 text-sm transition-colors hover:border-blue-400 dark:hover:border-blue-600">
              <Upload className="h-4 w-4 shrink-0 text-gray-400" />
              <span className={backupFile ? "text-gray-800 dark:text-gray-200" : "text-gray-400 dark:text-gray-500"}>
                {backupFile ? backupFile.name : "Click to select a backup ZIP…"}
              </span>
              <input
                type="file"
                accept=".zip"
                className="hidden"
                onChange={(e) => { setBackupFile(e.target.files?.[0] ?? null); setRestoreResult(null); }}
              />
            </label>
            {backupFile && (
              <input type="password" autoComplete="off" placeholder="Backup passphrase (for encrypted backups)" value={restorePass}
                     onChange={(e) => setRestorePass(e.target.value)} className={`${FIELD} max-w-md`} />
            )}
            {backupFile && (
              <button
                onClick={handleRestoreBackup}
                disabled={restoringBackup}
                className="flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950 px-4 py-2 text-sm font-medium text-amber-700 dark:text-amber-400 hover:bg-amber-100 dark:hover:bg-amber-900 disabled:opacity-60"
              >
                {restoringBackup ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                Restore
              </button>
            )}
            {restoreResult && (
              <div className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                restoreResult.ok
                  ? "border-green-200 dark:border-green-900 bg-green-50 dark:bg-green-950 text-green-700 dark:text-green-400"
                  : "border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-400"
              }`}>
                {restoreResult.ok
                  ? <CheckCircle2 className="h-4 w-4 shrink-0" />
                  : <AlertCircle className="h-4 w-4 shrink-0" />}
                {restoreResult.ok ? restoreResult.message : restoreResult.error}
              </div>
            )}
          </div>
        </Section>

        {/* People */}
        <PeopleSection />

        {/* Sharing */}
        <SharingSection publicUrl={settings.public_url ?? ""} onPublicUrl={(v) => set("public_url", v)} />

        {/* Appearance */}
        <AppearanceSection />

        {/* Security */}
        <Section title="Security">
          <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
            Set a password to require login for anyone outside your home network: through Cloudflare, a reverse proxy passing on an outside address, or a forwarded port. Devices on your home network (192.168.x, 10.x, 172.16–31.x) never need it.
            Local network access is always unrestricted. Leave blank to disable authentication.
          </p>
          <div className="space-y-3">
            <Field
              label="UI Password"
              type="password"
              value={settings.ui_password ?? ""}
              onChange={(v) => set("ui_password", v)}
              placeholder="Leave blank to disable auth"
            />
            <p className="text-xs text-gray-400 dark:text-gray-500">
              Changing the password immediately invalidates all active sessions.
            </p>
            <button
              onClick={handleRevokeAllSessions}
              className="flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-600
                         px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-300
                         hover:bg-red-50 dark:hover:bg-red-950 hover:text-red-600 dark:hover:text-red-400
                         hover:border-red-300 dark:hover:border-red-700 transition-colors"
            >
              Revoke all sessions
            </button>
          </div>
        </Section>

        {/* Save */}
        <div className="flex justify-end">
          <button onClick={handleSave} disabled={saving}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-6 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Save settings
          </button>
        </div>
      </div>

      {pathModal !== null && (
        <PathModal initial={pathModal === true ? undefined : pathModal} onClose={() => setPathModal(null)} onSave={handlePathSave} />
      )}

      {toast && (
        <div className="fixed bottom-20 right-4 z-50 rounded-lg bg-gray-900 dark:bg-gray-700 px-4 py-3 text-sm text-white shadow-lg md:bottom-6 md:right-6">
          {toast}
        </div>
      )}
    </div>
  );
}


/** Last sync, unsent edits and a Sync now button (Settings → Plex). */
function PlexSyncPanel() {
  const [st, setSt] = useState<PlexSyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.media.plexStatus().then(setSt).catch(() => {});
  useEffect(() => { load(); }, []);
  const go = async () => {
    setBusy(true);
    try { await api.media.plexSync(); } catch { /* shown in the status */ }
    await load();
    setBusy(false);
  };
  const last = st?.last;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 pl-7 text-sm">
      <button onClick={go} disabled={busy || !st?.enabled}
              title={st?.enabled ? undefined : "Save settings first"}
              className="flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}Sync now
      </button>
      <span className={`text-xs ${last && !last.ok ? "text-red-600 dark:text-red-400" : "text-gray-500 dark:text-gray-400"}`}>
        {!st?.enabled ? "Save settings to start syncing."
          : !last ? "Not synced yet."
          : `${last.msg} · ${new Date(last.at).toLocaleString()}${last.unmatched ? ` · ${last.unmatched} not in Plex` : ""}`}
        {!!st?.pending && ` · ${st.pending} edit${st.pending === 1 ? "" : "s"} waiting`}
      </span>
    </div>
  );
}
