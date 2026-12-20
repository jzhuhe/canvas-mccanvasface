import { DatabaseSync } from 'node:sqlite';
import { address } from './demo.mjs';
import { identifier } from '../lib/files.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { busy, immediate, ledger } from './ledger.mjs';

const { values, positionals: [command, amount, extra, ...rest] } = parseArgs({
  options: { data: { type: 'string' } }, allowPositionals: true,
});
values.data ??= process.env.STUDIO_DEMO_DATA;
let db;
try {
  const args={status:0,on:0,off:0,limit:1,reports:0,show:1,remove:extra?2:1,block:1,unblock:1,waiting:0,people:0};
  if (!values.data || !Object.hasOwn(args,command) || rest.length || args[command]!==[amount,extra].filter(Boolean).length)
    throw Error('Use --data <folder> and a command from team/DEMO.md.');
  const file = join(values.data, 'team.sqlite');
  if (!existsSync(file)) throw Error('Start the demo first.');
  db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON');
  const operator = ledger(db);
  const output=immediate(db,()=>{
    db.prepare('INSERT INTO audit VALUES(?,?)').run(command,Date.now());
    if (command==='limit') operator.setLimit(amount);
    if (command==='on'||command==='off') operator.switch(command==='on');
    if (command==='reports') return db.prepare('SELECT id,board,version,at FROM reports ORDER BY id DESC').all();
    if (command==='show') {
      const report=db.prepare('SELECT reports.*,people.original AS email FROM reports LEFT JOIN people ON person=people.id WHERE reports.id=?').get(amount);
      if (!report) throw Error('Report not found.');
      return report;
    }
    if (command==='remove') {
      const board=identifier(amount);
      if (!db.prepare('SELECT 1 FROM usage WHERE board=?').get(board)) throw Error('Board not found.');
      if (extra) {
        const events=readFileSync(join(values.data,'boards',board,'events.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
        const event=events.find(e=>e.op==='version.add'&&e.args.id===extra);
        if (!event) throw Error('Version not found.');
        for (const item of event.args.items) for (const entry of item.include||[item])
          if (entry.file) db.prepare('INSERT OR IGNORE INTO hiddenFiles VALUES(?,?)').run(board,entry.file);
      }
      db.prepare('INSERT OR IGNORE INTO removals VALUES(?,?)').run(board,extra||'');
      return {removed:true};
    }
    if (command==='block'||command==='unblock') {
      const {email}=address(amount);
      const person=db.prepare('UPDATE people SET role=? WHERE email=? RETURNING id').get(command==='block'?'none':'edit',email);
      if (!person) throw Error('Account not found.');
      db.prepare('DELETE FROM session WHERE userId=?').run(person.id);
      db.prepare('DELETE FROM codes WHERE email=?').run(email);
      return {blocked:command==='block'};
    }
    if (command==='waiting') {
      const rows=db.prepare('SELECT original FROM waiting ORDER BY consent').all();
      return ['email',...rows.map(({original})=>'"'+original.replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"')].join('\r\n');
    }
    if (command==='people') return db.prepare(`SELECT count(*) people,
      (SELECT coalesce(sum(coalesce(cost,reserved)),0)/1e9 FROM ledger) dollars,
      (SELECT coalesce(sum(bytes),0) FROM usage) bytes FROM people`).get();
  });
  console.log(typeof output==='string'?output:JSON.stringify(output??operator.status()));
} catch (error) {
  console.error(busy(error) ? "Try again." : error.message);
  process.exitCode = 1;
} finally { db?.close(); }
