// Gates for the statement importers (SPEC §4.3, §4.4). check-core.ts can call checkImports
// with its runner and database (after its own cases: these add a wallet, import lines and one
// voided transaction); `tsx src/check-imports.ts` runs them alone on a temporary database.
// Every fixture is fictional.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import type { Db } from "./index.ts";
import { category, importLine, wallet } from "./schema.ts";
import * as L from "./ledger.ts";
import { parseStatement, inspectStatement } from "./import/parse.ts";
import { decodeBytes, htmlTables, mapRows, maskNumbers, parseAmountWith, parseDateWith, readTable, saveProfile, sniffDelimiter, type Table } from "./import/wizard.ts";
import { previewDuplicates, similarPayee } from "./import/dedupe.ts";
import { importQueue } from "./read-imports.ts";

type Check = (name: string, fn: () => void | Promise<void>) => Promise<void>;

const D = L.OWNER;
const enc = (s: string) => new TextEncoder().encode(s);
const parsed = <T>(r: T | string): T => {
  if (typeof r === "string") throw new Error(r);
  return r;
};
const table = (r: Table | string) => parsed(r);

/** A minimal .xlsx: a zip of the sheet and the shared strings (CRCs left at 0; the reader
 *  doesn't check them). */
function xlsx(files: Record<string, string>): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    const comp = zlib.deflateRawSync(data);
    const nameB = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameB.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameB.length, 28);
    cen.writeUInt32LE(offset, 42);
    parts.push(local, nameB, comp);
    central.push(cen, nameB);
    offset += 30 + nameB.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

async function walletId(db: Db, name: string): Promise<number> {
  const [w] = await db.select({ id: wallet.id }).from(wallet).where(eq(wallet.name, name));
  if (w) return w.id;
  const r = await L.upsertWallet(db, D, { name, kind: "bank" });
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r.id;
}

const REVOLUT = [
  "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance",
  "CARD_PAYMENT,Current,2024-03-02 10:11:12,2024-03-03 09:00:00,Padaria Central,-3.20,0.00,EUR,COMPLETED,996.80",
  "CARD_PAYMENT,Current,2024-03-02 18:01:00,2024-03-03 09:05:00,Padaria Central,-3.20,0.00,EUR,COMPLETED,993.60",
  "ATM,Current,2024-03-04 12:00:00,2024-03-04 12:00:01,Cash at Rua Direita,-40.00,1.50,EUR,COMPLETED,952.10",
  "CARD_PAYMENT,Current,2024-03-05 08:00:00,,Livraria Nova,-12.00,0.00,EUR,PENDING,",
  "EXCHANGE,Current,2024-03-06 08:00:00,2024-03-06 08:00:00,Exchanged to USD,-50.00,0.00,EUR,COMPLETED,902.10",
  "TRANSFER,Savings,2024-03-07 08:00:00,2024-03-07 08:00:00,To EUR Savings,20.00,0.00,EUR,COMPLETED,20.00",
  "TRANSFER,Current,2024-03-07 09:00:00,2024-03-07 09:00:00,To pocket EUR Holidays,-25.00,0.00,EUR,COMPLETED,877.10",
  "CARD_PAYMENT,Current,2024-03-08 09:00:00,2024-03-08 09:00:00,Book shop NYC,-9.99,0.00,USD,COMPLETED,0.00",
  'CARD_PAYMENT,Current,2024-03-09 13:00:00,2024-03-09 13:00:00,"Cafe ""O Largo"", Porto",-2.80,0.00,EUR,COMPLETED,874.30',
  "TOPUP,Current,2024-03-10 09:00:00,2024-03-10 09:00:00,Top-up by *1234,100.00,0.00,EUR,COMPLETED,974.30",
].join("\n");

export async function checkImports(check: Check, db: Db): Promise<void> {
  const rev = await walletId(db, "Revolut (check)");
  const bank = await walletId(db, "Bank (check)");

  await check("imports: amounts and dates read in every bank shape", () => {
    assert.equal(parseAmountWith("1.234,56", ","), 123456);
    assert.equal(parseAmountWith("-12,4", ","), -1240);
    assert.equal(parseAmountWith("12,40-", ","), -1240);
    assert.equal(parseAmountWith("(7,05)", ","), -705);
    assert.equal(parseAmountWith("1,234.56", "."), 123456);
    assert.equal(parseAmountWith("12.345", "."), null);
    assert.equal(parseAmountWith("−3.20 EUR", "auto"), -320);
    assert.equal(parseAmountWith("€ 1 234,50", "auto"), 123450);
    assert.equal(parseDateWith("14/10/2026"), "2026-10-14");
    assert.equal(parseDateWith("10/14/2026"), "2026-10-14");
    assert.equal(parseDateWith("03/04/2026", "mdy"), "2026-03-04");
    assert.equal(parseDateWith("2026-10-14 09:12:33"), "2026-10-14");
    assert.equal(parseDateWith("14.10.26"), "2026-10-14");
    assert.equal(parseDateWith("14 Out 2026"), "2026-10-14");
    assert.equal(parseDateWith("46309"), "2026-10-14");
    assert.equal(parseDateWith("31/02/2026"), null);
    assert.equal(sniffDelimiter("a;b;c\n1,5;x;2,5\n3,5;y;4,5"), ";");
    assert.equal(sniffDelimiter("a,b,c\n1.5,x,2.5"), ",");
  });

  await check("imports: Revolut keeps COMPLETED rows on the Completed Date, a fee is its own line", async () => {
    const p = parsed(await parseStatement(db, { walletId: rev, text: REVOLUT, fileName: "revolut.csv" }));
    assert.equal(p.profile, "Revolut");
    assert.deepEqual(
      p.lines.map((l) => [l.date, l.payee, l.amountCents]),
      [
        ["2024-03-03", "Padaria Central", -320],
        ["2024-03-03", "Padaria Central (2)", -320],
        ["2024-03-04", "Cash at Rua Direita", -4000],
        ["2024-03-04", "Revolut fee · Cash at Rua Direita", -150],
        ["2024-03-09", 'Cafe "O Largo", Porto', -280],
        ["2024-03-10", "Top-up by *1234", 10000],
      ],
    );
    const reasons = (p.skipped ?? []).map((s) => s.reason).join(" | ");
    assert.equal(p.skipped?.length, 5, reasons);
    assert.match(reasons, /pending: only completed rows/);
    assert.match(reasons, /currency exchange/);
    assert.match(reasons, /Savings row/);
    assert.match(reasons, /pocket or vault/);
    assert.match(reasons, /in USD/);
    assert.equal(p.lines[3]!.balanceCents, 95210);
    const first = await L.stageImport(db, D, { walletId: rev, lines: p.lines, fileName: p.fileName, source: "app" });
    assert.ok(first.ok && first.added === 6, JSON.stringify(first));
    const again = parsed(await parseStatement(db, { walletId: rev, bytes: enc(REVOLUT), fileName: "revolut.csv" }));
    const second = await L.stageImport(db, D, { walletId: rev, lines: again.lines, fileName: again.fileName, source: "app" });
    assert.ok(second.ok && second.added === 0 && second.skipped === 6, JSON.stringify(second));
  });

  await check("imports: decimal comma, debit and credit columns, a preamble above the header", async () => {
    const csv = ["Conta: Ordem;;;;", "Período: 01/03/2024 a 31/03/2024;;;;", "", "Data Mov.;Data Valor;Descrição;Débito;Crédito;Saldo", "05/03/2024;05/03/2024;COMPRA CONTINENTE PORTO;23,45;;1.976,55", "06/03/2024;06/03/2024;TRF RECEBIDA ACME LDA;;1.234,56;3.211,11", "07/03/2024;07/03/2024;PAGAMENTO SERVICOS AGUA;-31,02;;3.180,09", "Saldo final;;;;;3.180,09"].join("\r\n");
    const p = parsed(await parseStatement(db, { walletId: bank, bytes: enc(csv), fileName: "movimentos.csv" }));
    assert.equal(p.format, "csv");
    assert.deepEqual(
      p.lines.map((l) => [l.date, l.payee, l.amountCents, l.balanceCents]),
      [
        ["2024-03-05", "COMPRA CONTINENTE PORTO", -2345, 197655],
        ["2024-03-06", "TRF RECEBIDA ACME LDA", 123456, 321111],
        ["2024-03-07", "PAGAMENTO SERVICOS AGUA", -3102, 318009],
      ],
    );
    assert.equal(p.skipped?.length, 1);
    assert.equal(p.lines[0]!.raw?.["Data Valor"], "05/03/2024");
    const st = await L.stageImport(db, D, { walletId: bank, lines: p.lines, fileName: p.fileName });
    assert.ok(st.ok && st.added === 3);
  });

  await check("imports: an HTML table saved as .xls is read as a table", async () => {
    const html = `<html><head><meta charset="utf-8"><style>td{color:red}</style></head><body>
      <table><tr><td>Banco Exemplo</td><td>Extrato</td></tr></table>
      <table border=1><tr><th>Data</th><th>Descri&ccedil;&atilde;o</th><th>Montante</th><th>Saldo</th></tr>
      <tr><td>12-03-2024</td><td>PINGO DOCE<br>PORTO</td><td>-8,90</td><td>500,00</td></tr>
      <tr><td>13-03-2024</td><td>FARM&Aacute;CIA S&#227;O LUIS</td><td>-14,20</td><td>485,80</td></tr>
      <tr><td>14-03-2024</td><td>SALARIO &amp; SUBS</td><td>1.500,00</td><td>1.985,80</td></tr></table></body></html>`;
    const t = table(readTable({ bytes: enc(html) }));
    assert.equal(t.format, "html");
    assert.equal(htmlTables(html).length, 2);
    assert.deepEqual(t.rows[0], ["Data", "Descrição", "Montante", "Saldo"]);
    const p = parsed(await parseStatement(db, { walletId: bank, bytes: enc(html), fileName: "extrato.xls" }));
    assert.equal(p.format, "html");
    assert.deepEqual(
      p.lines.map((l) => [l.date, l.payee, l.amountCents]),
      [
        ["2024-03-12", "PINGO DOCE PORTO", -890],
        ["2024-03-13", "FARMÁCIA SãO LUIS", -1420],
        ["2024-03-14", "SALARIO & SUBS", 150000],
      ],
    );
    assert.match(String(await parseStatement(db, { walletId: bank, bytes: Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]) })), /save it as CSV/);
    assert.match(String(readTable({ text: '<?xml version="1.0"?><Workbook><Row><Cell>1</Cell></Row></Workbook>' })), /save it as CSV/);
  });

  await check("imports: Windows-1252 bytes are decoded, UTF-8 stays UTF-8", async () => {
    // "Data;Descrição;Valor\n15/03/2024;Pastelaria Açúcar;-4,50" in Windows-1252
    const head = enc("Data;Descri");
    const latin = Uint8Array.from([...head, 0xe7, 0xe3, ...enc("o;Valor\n15/03/2024;Pastelaria A"), 0xe7, 0xfa, ...enc("car;-4,50\n")]);
    assert.equal(decodeBytes(latin).encoding, "windows-1252");
    assert.equal(decodeBytes(enc("Descrição")).encoding, "utf-8");
    assert.equal(decodeBytes(Uint8Array.from([0xef, 0xbb, 0xbf, ...enc("Olá")])).text, "Olá");
    const p = parsed(await parseStatement(db, { walletId: bank, bytes: latin, fileName: "latin.csv" }));
    assert.equal(p.encoding, "windows-1252");
    assert.equal(p.lines[0]!.payee, "Pastelaria Açúcar");
    assert.equal(p.lines[0]!.amountCents, -450);
  });

  await check("imports: IBAN, account and card columns never reach raw; numbers in text are cut", async () => {
    const csv = ["Date,Description,Amount,IBAN,Nº Conta,Cartão,Category", "2024-03-20,TRF PT50 0002 0123 1234 5678 9015 4 Ana,-50.00,PT50000201231234567890154,0123456789012,4111 1111 1111 1111,Transfers", "2024-03-21,Card 4111111111111111 Loja,-5.00,PT50000201231234567890154,0123456789012,4111 1111 1111 1111,Shopping"].join("\n");
    const p = parsed(await parseStatement(db, { walletId: bank, text: csv }));
    for (const l of p.lines) {
      const keys = Object.keys(l.raw ?? {}).join(",");
      assert.doesNotMatch(keys, /iban|conta|cart/i, keys);
      assert.doesNotMatch(JSON.stringify(l.raw), /PT50|4111/);
      assert.equal(l.raw?.Category != null, true);
    }
    assert.equal(p.lines[0]!.payee, "TRF …0154 Ana");
    assert.equal(p.lines[1]!.payee, "Card …1111 Loja");
    assert.equal(maskNumbers("NIB 0035 0123 0001 2345 6789 0"), "NIB …7890");
    const ins = parsed(await inspectStatement(db, { walletId: bank, text: csv }));
    assert.deepEqual(ins.hidden, [3, 4, 5]);
    assert.ok(ins.rows.every((r) => !r.join(" ").includes("4111 1111")));
  });

  await check("imports: the first sheet of an .xlsx, with Excel date serials", async () => {
    const shared = `<sst><si><t>Date</t></si><si><t>Description</t></si><si><t>Amount</t></si><si><r><t>Mercado </t></r><r><t>Municipal</t></r></si></sst>`;
    const sheet = `<worksheet><cols><col min="1" max="1"/></cols><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row><row r="2"><c r="A2" s="1"><v>46309</v></c><c r="B2" t="s"><v>3</v></c><c r="C2"><v>-12.4</v></c></row><row r="3"><c r="A3" s="1"><v>46310</v></c><c r="B3" t="inlineStr"><is><t>Farm&#225;cia</t></is></c><c r="C3"><v>-7.0999999999999996</v></c></row><row r="4"><c r="A4"/><c r="C4"/></row></sheetData></worksheet>`;
    const bytes = xlsx({ "xl/worksheets/sheet1.xml": sheet, "xl/sharedStrings.xml": shared });
    const t = table(readTable({ bytes }));
    assert.equal(t.format, "xlsx");
    const m = parsed(mapRows(t));
    assert.deepEqual(
      m.lines.map((l) => [l.date, l.payee, l.amountCents]),
      [
        ["2026-10-14", "Mercado Municipal", -1240],
        ["2026-10-15", "Farmácia", -710],
      ],
    );
  });

  await check("imports: a saved profile is used for its wallet; a file without one points to the wizard", async () => {
    const other = await walletId(db, "Credit union (check)");
    const csv = "Quando|Quem|Quanto\n01-04-2024|Mercearia|-3,10\n02-04-2024|Talho|-9,99";
    assert.match(String(await parseStatement(db, { walletId: other, text: csv })), /import wizard/);
    const ins = parsed(await inspectStatement(db, { walletId: other, text: csv, mapping: { skipRows: 0, columns: { date: "Quando", description: "Quem", amount: "Quanto" } } }));
    assert.equal(ins.delimiter, "|");
    assert.ok(!("error" in ins.result), JSON.stringify(ins.result));
    const saved = await saveProfile(db, D, { name: "Credit union", walletId: other, mapping: { ...ins.mapping, format: ins.format, columns: ins.mapping.columns! } });
    assert.ok(saved.ok);
    const p = parsed(await parseStatement(db, { walletId: other, text: csv }));
    assert.equal(p.profileId, saved.ok ? saved.id : -1);
    assert.deepEqual(p.lines.map((l) => l.amountCents), [-310, -999]);
    const resaved = await saveProfile(db, D, { name: "credit UNION", walletId: other, mapping: { ...ins.mapping, format: ins.format, columns: ins.mapping.columns!, decimal: "," } });
    assert.ok(resaved.ok && saved.ok && resaved.id === saved.id, "same name and wallet updates the profile");
    assert.equal((await parseStatement(db, { walletId: other, profile: "Credit union", text: csv }) as { profileId: number }).profileId, saved.ok ? saved.id : -1);
  });

  await check("imports: a line that looks like a hand-added transaction is flagged, not dropped", async () => {
    const cat = (await db.select().from(category)).find((c) => c.name === "Groceries")!;
    const added = await L.addTransactions(db, D, [{ date: "2024-03-15", payee: "Continente", amountCents: 2345, kind: "expense", walletId: bank, categoryId: cat.id }]);
    assert.ok(added.ok);
    assert.ok(similarPayee("COMPRA CONTINENTE PORTO", "Continente"));
    assert.ok(!similarPayee("COMPRA PINGO DOCE", "COMPRA CONTINENTE"));
    const lines = [
      { date: "2024-03-16", payee: "COMPRA CONTINENTE PORTO", amountCents: -2345 },
      { date: "2024-03-16", payee: "COMPRA CONTINENTE PORTO", amountCents: -2345 },
      { date: "2024-03-05", payee: "COMPRA CONTINENTE PORTO", amountCents: -2345 },
    ];
    const pre = await previewDuplicates(db, bank, lines);
    assert.deepEqual(pre.flags, ["likely", "repeat", "imported"]);
    const staged = await L.stageImport(db, D, { walletId: bank, lines: [lines[0]!], fileName: "dup.csv" });
    assert.ok(staged.ok && staged.added === 1);
    const q = await importQueue(db, { show: "duplicates", wallet: bank });
    assert.equal(q.lines.find((v) => v.payee === "COMPRA CONTINENTE PORTO" && v.date === "2024-03-16")?.duplicate?.txnId, added.ok ? added.ids[0] : -1);
    if (added.ok) await L.voidTransaction(db, D, added.ids[0]!, "check fixture");
    const line = (await db.select().from(importLine).where(eq(importLine.payee, "COMPRA CONTINENTE PORTO"))).find((l) => l.date === "2024-03-16")!;
    assert.ok((await L.reviewImports(db, D, [{ lineId: line.id, action: "reject" }])).ok);
  });
}

// Run alone: `pnpm --filter @bt/db exec tsx src/check-imports.ts`
const self = fileURLToPath(import.meta.url);
const argv1 = process.argv[1] ? path.resolve(process.argv[1]) : "";
const same = process.platform === "win32" ? argv1.toLowerCase() === self.toLowerCase() : argv1 === self;
if (same) {
  const { migrateDb } = await import("./migrate.ts");
  const file = path.join(os.tmpdir(), `keel-check-imports-${process.pid}.db`);
  const db = await migrateDb(file);
  let failed = 0;
  await checkImports(async (name, fn) => {
    try {
      await fn();
      console.log(`ok   ${name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name}\n     ${(e instanceof Error ? e.message : String(e)).split("\n").join("\n     ")}`);
    }
  }, db);
  (db as unknown as { $client: { close(): void } }).$client.close();
  for (const f of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {} // Windows may hold the file a moment; it's in the temp folder
  }
  console.log(failed ? `\n${failed} import check(s) failed` : "\nall import checks passing");
  process.exit(failed ? 1 : 0);
}
