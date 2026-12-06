import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Check, Lock, Users } from "lucide-react";
import { api, LEVEL_KEY, PERSON_KEY, PERSON_TOKEN_KEY, currentPersonId, personToken, savedLevel,
  type AgeGroup, type Person } from "./api/client";

/** Who's using this phone or browser. Everyone shares one watchlist; each person
 *  sees the shows they follow ("Mine") and gets alerts for those. */
interface PeopleCtx {
  people: Person[];
  me: Person | null;
  /** adult, teen or kid: teens and kids see Calendar, Watchlist, Browse and Search only. */
  level: AgeGroup;
  restricted: boolean;
  choose: (id: number) => void;
  reload: () => Promise<void>;
}

const Ctx = createContext<PeopleCtx>({ people: [], me: null, level: "adult", restricted: false,
  choose: () => {}, reload: async () => {} });

function remember(id: number, token: string, level: AgeGroup) {
  try {
    localStorage.setItem(PERSON_KEY, String(id));
    localStorage.setItem(PERSON_TOKEN_KEY, token);
    localStorage.setItem(LEVEL_KEY, level);
  } catch { /* private mode */ }
}
export const usePeople = () => useContext(Ctx);

async function linkPushDevice(personId: number) {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) await api.push.setPerson(sub.endpoint, personId);
  } catch { /* push not set up on this device */ }
}

export function PeopleProvider({ children }: { children: ReactNode }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [meId, setMeId] = useState<number | null>(currentPersonId());
  const [level, setLevel] = useState<AgeGroup>(savedLevel());
  const [asking, setAsking] = useState(false);
  const [pinFor, setPinFor] = useState<Person | null>(null);

  const reload = useCallback(async () => {
    try {
      const [list, who] = await Promise.all([api.people.list(), api.people.me()]);
      setPeople(list);
      const was = savedLevel();
      try { localStorage.setItem(LEVEL_KEY, who.level); } catch { /* */ }
      setLevel(who.level);
      if (who.person) {
        setMeId(who.person.id);
        if (!personToken() && !who.restricted) {            // from before tokens: get one quietly
          api.people.select(who.person.id).then((r) => remember(r.person.id, r.token, r.person.age_group)).catch(() => {});
        }
      } else if (list.length === 1 && !who.kids_exist) {    // just one person: it's them
        try {
          const r = await api.people.select(list[0].id);
          remember(r.person.id, r.token, r.person.age_group);
          setMeId(list[0].id);
        } catch { setMeId(list[0].id); }
      } else {
        setMeId(null);
        setAsking(true);                                    // several people and this device hasn't said who
      }
      if (was !== who.level && (was === "adult") !== (who.level === "adult")) window.location.reload();
    } catch { /* offline: keep going without people */ }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const finish = useCallback((p: Person, token: string) => {
    const changed = p.id !== currentPersonId() || !personToken();
    remember(p.id, token, p.age_group);
    setMeId(p.id);
    setAsking(false);
    setPinFor(null);
    void linkPushDevice(p.id);
    if (changed) window.location.assign(p.age_group === "adult" ? window.location.pathname : "/watchlist");
  }, []);

  const choose = useCallback((id: number) => {
    const p = people.find((x) => x.id === id);
    if (!p) return;
    if (p.age_group === "adult" && p.has_pin) { setPinFor(p); return; }
    api.people.select(id).then((r) => finish(r.person, r.token)).catch((e) => window.alert(e instanceof Error ? e.message : String(e)));
  }, [people, finish]);

  const me = people.find((p) => p.id === meId) ?? null;
  return (
    <Ctx.Provider value={{ people, me, level, restricted: level !== "adult", choose, reload }}>
      {children}
      {asking && people.length > 1 && !pinFor && <WhoPicker people={people} onPick={choose} />}
      {pinFor && <PinPrompt person={pinFor} onCancel={() => setPinFor(null)} onDone={finish} />}
    </Ctx.Provider>
  );
}

/** An adult's PIN, asked when switching to them (so a child can't). */
function PinPrompt({ person, onCancel, onDone }: { person: Person; onCancel: () => void; onDone: (p: Person, token: string) => void }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const r = await api.people.select(person.id, pin);
      onDone(r.person, r.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPin("");
    } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal aria-label={`${person.name}'s PIN`}>
      <form onSubmit={submit} className="w-full max-w-xs rounded-2xl bg-white p-6 text-center shadow-xl dark:bg-gray-900">
        <div className="flex justify-center"><Avatar person={person} size={56} /></div>
        <h2 className="mt-3 flex items-center justify-center gap-1.5 text-lg font-semibold text-gray-900 dark:text-gray-100">
          <Lock className="h-4 w-4" /> {person.name}'s PIN
        </h2>
        <input autoFocus type="password" inputMode="numeric" pattern="[0-9]*" maxLength={8} value={pin}
               onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} aria-label="PIN"
               className="mt-4 w-full rounded-lg border border-gray-300 px-3 py-2 text-center text-2xl tracking-[0.5em] dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100" />
        {error && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onCancel} className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 dark:border-gray-600 dark:text-gray-300">Cancel</button>
          <button type="submit" disabled={busy || pin.length < 4} className="flex-1 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">Unlock</button>
        </div>
      </form>
    </div>
  );
}

export function Avatar({ person, size = 28 }: { person: Person; size?: number }) {
  const src = api.people.avatarSrc(person);
  if (src) {
    return <img src={src} alt={person.name} title={person.name} width={size} height={size}
                className="inline-block shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
          style={{ background: person.color, width: size, height: size, fontSize: size * 0.45 }}
          title={person.name} aria-label={person.name}>
      {person.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function WhoPicker({ people, onPick }: { people: Person[]; onPick: (id: number) => void }) {
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal aria-label="Who's using this device?">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 text-center shadow-xl dark:bg-gray-900">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Who's using this device?</h2>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">Your watchlist and alerts follow your choice. You can switch any time from the menu.</p>
        <div className="mt-5 flex flex-wrap justify-center gap-4">
          {people.map((p) => (
            <button key={p.id} onClick={() => onPick(p.id)} className="flex w-20 flex-col items-center gap-2 rounded-xl p-2 hover:bg-gray-100 dark:hover:bg-gray-800">
              <Avatar person={p} size={56} />
              <span className="flex w-full items-center justify-center gap-1 truncate text-sm font-medium text-gray-800 dark:text-gray-200">
                {p.age_group === "adult" && p.has_pin && <Lock className="h-3 w-3 shrink-0 text-gray-400" aria-label="PIN" />}{p.name}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The current person, with a menu to switch. Hidden until there are two people. */
export function PersonSwitcher({ compact = false }: { compact?: boolean }) {
  const { people, me, choose } = usePeople();
  const [open, setOpen] = useState(false);
  if (people.length < 2) return null;
  return (
    <div className="relative" data-tour="person">
      <button onClick={() => setOpen((o) => !o)} aria-label="Switch person" aria-expanded={open}
              className={`flex items-center gap-2 rounded-full ${compact ? "" : "pr-2"} hover:bg-gray-100 dark:hover:bg-gray-800`}>
        {me ? <Avatar person={me} size={compact ? 26 : 28} /> : <Users className="h-5 w-5 text-gray-500" />}
        {!compact && me && <span className="max-w-[8rem] truncate text-sm font-medium text-gray-700 dark:text-gray-300">{me.name}</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute left-0 z-50 mt-1 w-48 rounded-xl border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-900">
            <p className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400">This device is</p>
            {people.map((p) => (
              <button key={p.id} onClick={() => { setOpen(false); choose(p.id); }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-800">
                <Avatar person={p} size={22} />
                <span className="flex-1 truncate text-gray-800 dark:text-gray-200">{p.name}</span>
                {p.age_group === "adult" && p.has_pin && me?.id !== p.id && <Lock className="h-3.5 w-3.5 text-gray-400" aria-label="PIN" />}
                {me?.id === p.id && <Check className="h-4 w-4 text-blue-600" />}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
