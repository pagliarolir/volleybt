#!/usr/bin/env python3
"""Simulazione dei Conti con un modello indipendente.

Applica migliaia di operazioni casuali attraverso le funzioni vere dell'app (come utenti, con i loro permessi):
spese (anche anticipate da chi non gioca, con ospiti), «Ho pagato», «Ricevuti», pagamenti segnati da un Leader,
conferme, rifiuti, doppi tocchi, pagamenti in eccesso, pagamenti fatti seguendo il vecchio calcolo, spese tolte.
Un modello in Python tiene i conti per conto suo (quote, saldi, chi deve a chi) e dopo ogni operazione controlla:

  1. i saldi del database sono quelli del modello;
  2. il piano fa pagare o ricevere a ognuno esattamente il suo saldo;
  3. importi positivi, niente pagamenti a sé stessi, una riga per coppia, mai nei due sensi;
  4. i pezzi fanno l'importo, al massimo una persona in mezzo, mai chi paga o chi riceve;
  5. ogni passaggio di un pezzo è un debito vero tra quelle due persone, e non oltre quanto si devono;
  6. nessun giro (A paga B, B paga C, C paga A), di nessuna lunghezza;
  7. si salta sempre chi sta in mezzo quando si può (nessuno riceve e paga debiti diretti);
  8. stesso risultato a ogni chiamata;
  9. ciò che vede chi apre la pagina (chi paga, chi riceve, chi sta in mezzo, i Leader) e quanto è in attesa;
 10. gli errori e i doppi pagamenti si comportano come dicono le regole.
Alla fine di ogni scenario si paga tutto il piano: non deve restare nessun debito.

Uso: PGHOST=localhost PGUSER=postgres PGPASSWORD=... python3 supabase/tests/fuzz_conti.py [scenari] [seme]
Serve psycopg 3 (pip install "psycopg[binary]"). Crea e usa il database vbt_fuzz.
"""
import json, os, random, subprocess, sys, time
from collections import defaultdict
import psycopg

HERE = os.path.dirname(os.path.abspath(__file__))
SCENARI = int(sys.argv[1]) if len(sys.argv) > 1 else 300
SEED = int(sys.argv[2]) if len(sys.argv) > 2 else 7
DB = os.environ.get("FUZZ_DB", "vbt_fuzz")


def psql(db, sql=None, file=None, stdin=None):
    cmd = ["psql", "-q", "-X", "-v", "ON_ERROR_STOP=1", "-d", db]
    cmd += ["-c", sql] if sql else ["-f", file] if file else []
    subprocess.run(cmd, input=stdin, text=True, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def fresh_db():
    psql("postgres", f"drop database if exists {DB}")
    psql("postgres", f"create database {DB}")
    subprocess.run(["psql", "-q", "-X", "-d", DB, "-f", os.path.join(HERE, "stubs.sql")], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    mig = os.path.join(HERE, "..", "migrations")
    for f in sorted(os.listdir(mig)):
        src = open(os.path.join(mig, f)).read()
        src = "\n".join("" if l.startswith(("create extension if not exists pg_net", "create extension if not exists pg_cron")) else l
                        for l in src.splitlines())
        psql(DB, stdin=src)
    psql(DB, file=os.path.join(HERE, "helpers.sql"))


class Fail(Exception):
    pass


class Model:
    """I conti tenuti a parte: spese con le quote, pagamenti con il loro stato."""

    def __init__(self):
        self.expenses = {}      # id -> dict(payer, shares{uid: cents}, deleted, created_by)
        self.settle = {}        # id -> dict(f, t, a, status, created)

    def debts(self):
        """D[(a, b)] > 0: a deve a b (quote meno pagamenti confermati, scalati tra i due)."""
        raw = defaultdict(int)
        for e in self.expenses.values():
            if e["deleted"]:
                continue
            for u, c in e["shares"].items():
                if u != e["payer"] and c > 0:
                    raw[(u, e["payer"])] += c
        for s in self.settle.values():
            if s["status"] == "confirmed":
                raw[(s["t"], s["f"])] += s["a"]   # chi riceve un pagamento «deve» a chi ha pagato
        net = {}
        for (a, b), v in raw.items():
            n = v - raw.get((b, a), 0)
            if n > 0:
                net[(a, b)] = n
        return net

    def balances(self):
        """Saldo di ognuno, calcolato direttamente dai movimenti: positivo = deve ricevere."""
        bal = defaultdict(int)
        for e in self.expenses.values():
            if e["deleted"]:
                continue
            for u, c in e["shares"].items():
                bal[e["payer"]] += c
                bal[u] -= c
        for s in self.settle.values():
            if s["status"] == "confirmed":
                bal[s["f"]] += s["a"]
                bal[s["t"]] -= s["a"]
        return {u: v for u, v in bal.items() if v != 0}

    def pending(self, f, t):
        return [k for k, s in sorted(self.settle.items(), key=lambda kv: (kv[1]["created"], kv[0]))
                if s["status"] == "pending" and s["f"] == f and s["t"] == t]


class Sim:
    def __init__(self, seed):
        self.rnd = random.Random(seed)
        self.adm = psycopg.connect(dbname=DB, autocommit=True)
        self.app = psycopg.connect(dbname=DB, autocommit=True)
        self.adm.execute("set jit = off")
        self.app.execute("set jit = off")
        self.adm.execute("select mk_users(1, 12)")
        self.ids = {n: str(i) for n, i in self.adm.execute("select n, id from t_ids")}
        self.app.execute("set role authenticated")
        self.as_user("P1")
        # Ospiti, creati dal Leader
        for g in ("G1", "G2", "G3"):
            gid = str(self.app.execute("select create_guest(%s)", (g,)).fetchone()[0])
            self.ids[g] = gid
        self.name = {v: k for k, v in self.ids.items()}
        self.accounts = [f"P{i}" for i in range(1, 13)]
        self.people = self.accounts + ["G1", "G2", "G3"]
        self.boss = {self.ids["P1"]}
        self.stats = defaultdict(int)
        self.max_ms = 0.0
        self.max_tr = 0
        self.cmp = []
        self.old_tot = self.old_bad = 0

    def as_user(self, n):
        self.app.execute("select as_user(%s)", (n,))

    def call(self, who, sql, args):
        """Chiama una funzione dell'app come `who`; restituisce (riga, errore)."""
        self.as_user(who)
        try:
            return self.app.execute(sql, args).fetchone(), None
        except psycopg.Error as ex:
            return None, ex.diag.message_primary or str(ex)

    # -- operazioni ----------------------------------------------------------------------------------------------
    def reset(self):
        self.adm.execute("delete from pay_settlements where true; delete from pay_shares where true; "
                         "delete from pay_expenses where true; delete from notifications where true")
        self.m = Model()
        self.clock = 0

    def op_expense(self, size_hint):
        r = self.rnd
        actor = r.choice(self.accounts)
        payer = r.choice(self.people)
        k = r.randint(1, min(size_hint, len(self.people)))
        who = r.sample(self.people, k)
        if r.random() < 0.7 and payer not in who:
            who.append(payer)
        elif r.random() < 0.2 and payer in who and len(who) > 1:
            who.remove(payer)                    # chi anticipa senza giocare
        amount = r.choice([r.randint(1, 99), r.randint(100, 6000), r.choice([3000, 4500, 2400, 1000]), r.randint(1, 200000)])
        uid = sorted({self.ids[x] for x in who})
        pid = self.ids[payer]
        n = len(uid)
        row, err = self.call(actor, "select pay_add_expense(%s, %s, %s, %s::uuid[])", ("S", amount, pid, uid))
        expect_err = (n == 1 and uid[0] == pid) or amount > 10000000
        if expect_err:
            if err is None:
                raise Fail(f"spesa da sola per chi paga accettata ({payer})")
            self.stats["err_ok"] += 1
            return
        if err:
            raise Fail(f"spesa rifiutata: {err}")
        c = (amount + n - 1) // n
        shares = {u: (max(amount - (n - 1) * c, 0) if u == pid else c) for u in uid}
        db = dict(self.adm.execute("select user_id::text, amount_cents from pay_shares where expense_id = %s", (row[0],)).fetchall())
        if db != shares:
            raise Fail(f"quote diverse: db {db} modello {shares}")
        self.m.expenses[row[0]] = dict(payer=pid, shares=shares, deleted=False, created_by=self.ids[actor])
        self.stats["spese"] += 1

    def plan(self):
        t0 = time.perf_counter()
        rows = self.adm.execute("select from_id::text, to_id::text, amount_cents, parts from pay_plan()").fetchall()
        self.max_ms = max(self.max_ms, (time.perf_counter() - t0) * 1000)
        return rows

    def old_plan(self):
        """Il vecchio calcolo (saldi accoppiati), per simulare chi ha pagato seguendolo."""
        b = self.m.balances()
        cr = sorted([[u, v] for u, v in b.items() if v > 0], key=lambda x: (-x[1], x[0]))
        db = sorted([[u, -v] for u, v in b.items() if v < 0], key=lambda x: (-x[1], x[0]))
        out, i, j = [], 0, 0
        while i < len(cr) and j < len(db):
            m = min(cr[i][1], db[j][1])
            out.append((db[j][0], cr[i][0], m))
            cr[i][1] -= m; db[j][1] -= m
            if cr[i][1] == 0: i += 1
            if db[j][1] == 0: j += 1
        return out

    def op_pay(self):
        r = self.rnd
        plan = self.plan()
        mode = r.random()
        if plan and mode < 0.55:
            f, t, a, _ = r.choice(plan)
            a = r.choice([a, a, a, max(1, a // 2), a + r.randint(1, 500)])   # il piano, a metà o in eccesso
        elif mode < 0.7 and self.m.balances():
            old = self.old_plan()
            if not old:
                return
            f, t, a = r.choice(old)
        else:
            f, t = r.sample([self.ids[x] for x in self.people], 2)
            a = r.randint(1, 3000)
        # chi lo segna: chi paga («Ho pagato»), chi riceve («Ricevuti»), il Leader o qualcuno che non c'entra
        fn, tn = self.name[f], self.name[t]
        choices = [x for x in (fn, tn) if x in self.accounts] + ["P1"] + [r.choice(self.accounts)]
        actor = r.choice(choices)
        me = self.ids[actor]
        method = r.choice(["paypal", "iban", "satispay", "cash"])
        boss = me in self.boss
        if me == f:
            row, err = self.call(actor, "select pay_mark_paid(%s, %s, %s)", (t, a, method))
        else:
            row, err = self.call(actor, "select pay_mark_paid(%s, %s, %s, %s)", (t, a, method, f))
        # cosa dicono le regole
        if me != f and me != t and not boss:
            if not err or "solo i tuoi" not in err:
                raise Fail(f"{actor} ha segnato un pagamento non suo: {err}")
            self.stats["err_ok"] += 1
            return
        if me == f and self.m.pending(f, t):
            if not err or "già segnato" not in err:
                raise Fail(f"doppio «Ho pagato» di {actor} accettato: {err}")
            self.stats["err_ok"] += 1
            return
        if err:
            raise Fail(f"pagamento rifiutato ({actor} {fn}->{tn} {a}): {err}")
        self.clock += 1
        if (me != f and boss) or t == me:
            pend = self.m.pending(f, t)
            if pend:
                p = self.m.settle[pend[0]]
                if row[0] != pend[0]:
                    raise Fail("non ha confermato il pagamento in attesa")
                p["status"] = "confirmed"
                if a > p["a"]:
                    nid = self.adm.execute("select max(id) from pay_settlements").fetchone()[0]
                    self.m.settle[nid] = dict(f=f, t=t, a=a - p["a"], status="confirmed", created=self.clock)
                self.stats["doppi_evitati"] += 1
            else:
                self.m.settle[row[0]] = dict(f=f, t=t, a=a, status="confirmed", created=self.clock)
        else:
            self.m.settle[row[0]] = dict(f=f, t=t, a=a, status="pending", created=self.clock)
        self.stats["pagamenti"] += 1

    def op_decide(self):
        r = self.rnd
        ids = [k for k, s in self.m.settle.items() if s["status"] == "pending"]
        if not ids or r.random() < 0.1:
            ids = list(self.m.settle) or [0]
        sid = r.choice(ids)
        s = self.m.settle.get(sid)
        ok = r.random() < 0.7
        if s is None:
            return
        cand = [x for x in (self.name[s["t"]], "P1", r.choice(self.accounts)) if x in self.accounts]
        actor = r.choice(cand)
        me = self.ids[actor]
        boss = me in self.boss
        _, err = self.call(actor, "select pay_decide(%s, %s)", (sid, ok))
        if s["status"] == "pending":
            if me != s["t"] and not boss:
                if not err:
                    raise Fail("conferma da chi non riceve accettata")
                self.stats["err_ok"] += 1
                return
            if err:
                raise Fail(f"conferma rifiutata: {err}")
            s["status"] = "confirmed" if ok else "rejected"
            self.stats["conferme" if ok else "rifiuti"] += 1
        else:
            silent = ok and s["status"] == "confirmed" and (me == s["t"] or boss)
            if silent and err:
                raise Fail(f"riconferma di un pagamento confermato dà errore: {err}")
            if not silent and not err:
                raise Fail("decisione su un pagamento già deciso accettata")
            self.stats["riconferme" if silent else "err_ok"] += 1

    def op_delete(self):
        r = self.rnd
        live = [k for k, e in self.m.expenses.items() if not e["deleted"]]
        if not live:
            return
        eid = r.choice(live)
        e = self.m.expenses[eid]
        actor = r.choice([self.name[e["created_by"]], "P1", r.choice(self.accounts)])
        if actor not in self.accounts:
            actor = "P1"
        me = self.ids[actor]
        _, err = self.call(actor, "select pay_delete_expense(%s)", (eid,))
        allowed = me in (e["created_by"], e["payer"]) or me in self.boss
        if allowed != (err is None):
            raise Fail(f"togliere la spesa: permesso {allowed}, errore {err}")
        if allowed:
            e["deleted"] = True
            self.stats["spese_tolte"] += 1
        else:
            self.stats["err_ok"] += 1

    # -- controlli -------------------------------------------------------------------------------------------------
    def check(self):
        bal = self.m.balances()
        dbbal = {u: v for u, v in self.adm.execute("select user_id::text, net_cents from pay_balances()").fetchall()}
        if dbbal != bal:
            raise Fail(f"saldi diversi: db {dbbal} modello {bal}")
        plan = self.plan()
        D = self.m.debts()
        self.max_tr = max(self.max_tr, len(plan))
        old = self.old_plan()
        self.cmp.append((len(plan), len(old)))
        for f, t, a in old:
            self.old_tot += 1
            if D.get((f, t), 0) == 0 and not any(D.get((f, v), 0) and D.get((v, t), 0) for v in self.ids.values()):
                self.old_bad += 1
        net = defaultdict(int)
        pairs = set()
        hop = defaultdict(int)
        out_edges = defaultdict(set)
        direct_in, direct_out = defaultdict(set), defaultdict(set)
        for f, t, a, parts in plan:
            if a <= 0 or f == t:
                raise Fail(f"importo non valido {f}->{t} {a}")
            if (f, t) in pairs:
                raise Fail("coppia doppia")
            pairs.add((f, t))
            net[t] += a
            net[f] -= a
            out_edges[f].add(t)
            if sum(p["amount_cents"] for p in parts) != a:
                raise Fail("i pezzi non fanno l'importo")
            for p in parts:
                via = p["via"]
                if p["amount_cents"] <= 0 or len(via) > 1 or f in via or t in via:
                    raise Fail(f"pezzo non valido {p}")
                chain = [f] + via + [t]
                for x, y in zip(chain, chain[1:]):
                    hop[(x, y)] += p["amount_cents"]
                if not via:
                    direct_out[f].add(t)
                    direct_in[t].add(f)
        for (f, t) in pairs:
            if (t, f) in pairs:
                raise Fail("pagamenti nei due sensi")
        if {u: v for u, v in net.items() if v} != bal:
            raise Fail(f"piano diverso dai saldi")
        for (x, y), used in hop.items():
            if used > D.get((x, y), 0):
                raise Fail(f"passaggio senza debito vero {self.name[x]}>{self.name[y]}: usa {used}, debito {D.get((x, y), 0)}")
        # nessun giro, di nessuna lunghezza
        state = {}
        def dfs(u):
            state[u] = 1
            for v in out_edges[u]:
                if state.get(v) == 1 or (state.get(v) is None and dfs(v)):
                    return True
            state[u] = 2
            return False
        if any(state.get(u) is None and dfs(u) for u in list(out_edges)):
            raise Fail("giro nel piano")
        for v in direct_in:
            if any(i != o for i in direct_in[v] for o in direct_out.get(v, ())):
                raise Fail(f"debito diretto non girato attraverso {self.name[v]}")
        if self.rnd.random() < 0.15 and plan != self.plan():
            raise Fail("risultato non stabile")
        # cosa vede chi apre la pagina
        if self.rnd.random() < 0.25:
            viewer = self.rnd.choice(self.accounts)
            me = self.ids[viewer]
            ov, err = self.call(viewer, "select pay_overview()", ())
            if err:
                raise Fail(f"pay_overview: {err}")
            seen = {(x["from_id"], x["to_id"]): x for x in ov[0]["transfers"]}
            want = {(f, t) for f, t, a, parts in plan
                    if me in self.boss or me in (f, t) or any(me in p["via"] for p in parts)}
            if set(seen) != want:
                raise Fail(f"{viewer} vede i pagamenti sbagliati")
            for (f, t), x in seen.items():
                pend = sum(self.m.settle[k]["a"] for k in self.m.pending(f, t))
                if x["pending_cents"] != pend:
                    raise Fail("importo in attesa sbagliato")
        self.stats["controlli"] += 1

    def settle_all(self):
        """Tutti pagano ciò che dice il piano e chi riceve lo conferma: non deve restare niente."""
        for _ in range(3):
            plan = self.plan()
            if not plan:
                break
            for f, t, a, _ in plan:
                fn, tn = self.name[f], self.name[t]
                receiver = tn if tn in self.accounts else "P1"
                if fn in self.accounts and not self.m.pending(f, t) and (self.rnd.random() < 0.5 or receiver == fn):
                    row, err = self.call(fn, "select pay_mark_paid(%s, %s, 'cash')", (t, a))
                    if err: raise Fail(f"saldo: {err}")
                    self.clock += 1
                    self.m.settle[row[0]] = dict(f=f, t=t, a=a, status="pending", created=self.clock)
                    _, err = self.call(receiver, "select pay_decide(%s, true)", (row[0],))
                    if err: raise Fail(f"conferma del saldo: {err}")
                    self.m.settle[row[0]]["status"] = "confirmed"
                else:
                    actor = receiver
                    row, err = self.call(actor, "select pay_mark_paid(%s, %s, 'cash', %s)", (t, a, f))
                    if err: raise Fail(f"saldo: {err}")
                    self.clock += 1
                    pend = self.m.pending(f, t)
                    if pend:
                        p = self.m.settle[pend[0]]; p["status"] = "confirmed"
                        if a > p["a"]:
                            nid = self.adm.execute("select max(id) from pay_settlements").fetchone()[0]
                            self.m.settle[nid] = dict(f=f, t=t, a=a - p["a"], status="confirmed", created=self.clock)
                    else:
                        self.m.settle[row[0]] = dict(f=f, t=t, a=a, status="confirmed", created=self.clock)
                self.check()
        # chi ha ancora un pagamento in attesa (fuori dal piano) lo vede rifiutato o confermato: i saldi tornano col modello
        if self.plan() and not any(s["status"] == "pending" for s in self.m.settle.values()):
            raise Fail("pagato tutto il piano ma restano pagamenti da fare")
        self.stats["scenari_chiusi"] += 1

    def scenario(self, k):
        r = self.rnd
        self.reset()
        kind = k % 6
        size = r.choice([2, 3, 4, 6, 8, 12, 15])
        steps = r.choice([5, 15, 30, 60]) if kind else 120
        for _ in range(steps):
            x = r.random()
            if kind == 1:     # tante spese, pochi pagamenti
                op = self.op_expense if x < 0.85 else self.op_pay
                op(size) if op == self.op_expense else op()
            elif kind == 2:   # tanti pagamenti, conferme e rifiuti
                if x < 0.3: self.op_expense(size)
                elif x < 0.75: self.op_pay()
                else: self.op_decide()
            else:
                if x < 0.45: self.op_expense(size)
                elif x < 0.75: self.op_pay()
                elif x < 0.92: self.op_decide()
                else: self.op_delete()
            self.check()
        # i pagamenti in attesa si decidono prima di chiudere i conti
        for sid, s in list(self.m.settle.items()):
            if s["status"] == "pending":
                actor = self.name[s["t"]] if self.name[s["t"]] in self.accounts else "P1"
                ok = r.random() < 0.6
                _, err = self.call(actor, "select pay_decide(%s, %s)", (sid, ok))
                if err: raise Fail(f"decisione finale: {err}")
                s["status"] = "confirmed" if ok else "rejected"
        self.check()
        self.settle_all()
        if self.m.balances() or self.plan():
            raise Fail("dopo aver pagato tutto resta qualcosa")


def main():
    t0 = time.time()
    fresh_db()
    sim = Sim(SEED)
    for k in range(SCENARI):
        try:
            sim.scenario(k)
        except Fail as e:
            print(f"SCENARIO {k} FALLITO (seme {SEED}): {e}")
            for f, t, a, parts in sim.plan():
                print("  ", sim.name[f], "->", sim.name[t], a, [(p["amount_cents"], [sim.name[v] for v in p["via"]]) for p in parts])
            sys.exit(1)
    s = sim.stats
    print(f"scenari: {SCENARI}, controlli del piano: {s['controlli']}, spese: {s['spese']}, pagamenti: {s['pagamenti']}, "
          f"conferme: {s['conferme']}, rifiuti: {s['rifiuti']}, doppi evitati: {s['doppi_evitati']}, riconferme: {s['riconferme']}, "
          f"spese tolte: {s['spese_tolte']}, errori attesi: {s['err_ok']}, chiusi pagando il piano: {s['scenari_chiusi']}")
    n = [a for a, b in sim.cmp if a]; o = [b for a, b in sim.cmp if a]
    more = sum(1 for a, b in sim.cmp if a > b)
    print(f"pagamenti da fare in media: {sum(n) / len(n):.1f} (vecchio calcolo {sum(o) / len(o):.1f}); più del vecchio in {more} casi su {len(n)}")
    print(f"vecchio calcolo: {sim.old_bad} pagamenti su {sim.old_tot} ({100 * sim.old_bad / max(1, sim.old_tot):.0f}%) verso chi non era creditore né direttamente né tramite una persona")
    print(f"al massimo {sim.max_tr} pagamenti da fare; piano più lento: {sim.max_ms:.0f} ms; tempo totale {time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
