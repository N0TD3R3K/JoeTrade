"""Owner-requested beta reset. Local stores only, with required paired backup."""
import argparse, datetime, json, shutil, sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

def create_store(project, target, demo=False):
    con = sqlite3.connect(target)
    con.execute("PRAGMA foreign_keys=ON")
    con.execute("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)")
    for migration in sorted((project / "database/migrations").glob("*.sql")):
        con.executescript(migration.read_text())
        con.execute("INSERT INTO d1_migrations(name) VALUES(?)", (migration.name,))
        con.commit()
    if project.name == "joe-banking":
        con.executescript((project / "database/seed/beta-initial.sql").read_text())
        if demo:
            con.executescript((project / "database/seed/local-demo.sql").read_text())
    else:
        con.executescript((project / "database/seed/0001_reference_data.sql").read_text())
        con.executescript((project / "database/seed/beta-initial.sql").read_text())
        if demo:
            con.executescript((project / "database/seed/local-members.sql").read_text())
    assert con.execute("PRAGMA foreign_key_check").fetchall() == []
    assert con.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    con.commit()
    con.close()

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--reset-local",action="store_true")
    parser.add_argument("--validate-only",action="store_true")
    args=parser.parse_args()
    if not (args.reset_local or args.validate_only):
        parser.error("Choose --validate-only or the explicitly destructive --reset-local; cloud databases are never touched.")
    backup=Path(json.loads((ROOT / ".wrangler/local/beta-backup.json").read_text())["path"])
    sources=json.loads((backup / "sources.json").read_text())
    output=ROOT / ".wrangler/local/beta-fresh-stores"
    output.mkdir(parents=True,exist_ok=True)
    proof={"backup":str(backup),"mode":"reset-local" if args.reset_local else "validation","stores":{}}
    for name,project in [("bank","joe-banking"),("exchange","joe-stock-exchange")]:
        fresh=output/(name+"-"+datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")+".sqlite")
        create_store(ROOT / "Universe" / project,fresh,demo=args.reset_local)
        con=sqlite3.connect(fresh)
        if name=="bank":
            assert con.execute("SELECT rate_ppm,rate_version FROM economy_runtime").fetchone()==(10000,1)
            assert con.execute("SELECT posted_cents FROM bank_accounts WHERE id='economy-reserve'").fetchone()[0]==10000000
            assert con.execute("SELECT COUNT(*) FROM economy_companies").fetchone()[0]==0
            assert con.execute("SELECT COUNT(*) FROM direct_payments").fetchone()[0]==0
            assert con.execute("SELECT COUNT(*) FROM member_wires").fetchone()[0]==0
            assert con.execute("SELECT COUNT(*) FROM bank_rate_operations").fetchone()[0]==0
            assert con.execute("SELECT COUNT(*) FROM (SELECT t.id FROM ledger_transactions t JOIN ledger_lines l ON l.transaction_id=t.id WHERE t.state='posted' GROUP BY t.id HAVING SUM(l.amount_cents)!=0)").fetchone()[0]==0
            proof["stores"][name]={"reservesCents":10000000,"ratePpm":10000,"companies":0,"customerPayments":0,"openingJournals":con.execute("SELECT COUNT(*) FROM ledger_transactions").fetchone()[0],"demoMembers":2 if args.reset_local else 0}
        else:
            assert con.execute("SELECT COUNT(*) FROM assets").fetchone()[0]==12
            for table in ["trades","member_transfers","market_ticks","listing_proposals","news_events"]:
                # All application-created records are absent in a newly initialized store.
                if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(table,)).fetchone():
                    assert con.execute("SELECT COUNT(*) FROM "+table).fetchone()[0]==0,table
            assert con.execute("SELECT COUNT(*) FROM assets WHERE current_price_cents!=open_price_cents OR current_price_cents!=high_price_cents OR current_price_cents!=low_price_cents OR current_price_cents!=previous_close_cents").fetchone()[0]==0
            proof["stores"][name]={"referenceAssets":12,"trades":0,"news":0,"memberCreatedListings":0,"baselinePrices":con.execute("SELECT ticker,current_price_cents FROM assets ORDER BY ticker").fetchall()}
        con.close()
        if args.reset_local:
            source=Path(sources[name]["source"])
            assert str(source).startswith(str(ROOT / "Universe")) and "/.wrangler/state/" in str(source)
            original=backup / "original-files" / name
            original.mkdir(parents=True,exist_ok=False)
            for suffix in ["","-wal","-shm"]:
                candidate=Path(str(source)+suffix)
                if candidate.exists():
                    shutil.move(str(candidate),str(original/candidate.name))
            shutil.move(str(fresh),str(source))
    (ROOT / ".wrangler/local/beta-reset-proof.json").write_text(json.dumps(proof,indent=2)+"\n")
    print(json.dumps(proof,indent=2))

if __name__=="__main__":main()
