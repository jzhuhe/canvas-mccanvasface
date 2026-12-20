import { crc32 } from 'node:zlib';
import { prepared } from '../app/prepare.js';
import { segment } from '../lib/files.mjs';
import { hide,hideObject } from '../lib/keys.mjs';

// Store each upload once, even if hundreds of versions refer to it.
export async function download(res,{lib,person},id) {
  person.guardResponse(res);
  const {board}=prepared(await lib.load(id),{},person);
  const files=new Map(), parts=[], directory=[];
  let offset=0;
  function add(path,data) {
    const name=Buffer.from(path);
    const header=Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(0x800,6);
    header.writeUInt16LE(33,12);
    header.writeUInt32LE(crc32(data),14);
    header.writeUInt32LE(data.length,18);
    header.writeUInt32LE(data.length,22);
    header.writeUInt16LE(name.length,26);
    const record=Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20,4);
    header.copy(record,6,4);
    record.writeUInt32LE(offset,42);
    directory.push(record,name);
    parts.push(header,name,data);
    offset+=header.length+name.length+data.length;
  }
  add('board.json',Buffer.from(JSON.stringify(hideObject(board))));
  for (const version of board.versions) {
    for (const [index,item] of version.items.entries()) {
      if (item.file) for (const entry of item.include || [item]) files.set(entry.file,true);
      else if (item.text || item.url) add(version.label+'/'+(index+1)+'.txt',Buffer.from(hide(item.text || item.url)));
    }
  }
  for (const file of files.keys()) {
    person.verify();
    file.split('/').forEach(segment);
    add(file,hide(await (await lib.openFile(id,file)).read()));
  }
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length/2,8);
  end.writeUInt16LE(directory.length/2,10);
  end.writeUInt32LE(directory.reduce((n,b)=>n+b.length,0),12);
  end.writeUInt32LE(offset,16);
  person.verify();
  res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="board.zip"'});
  for (const bytes of [...parts,...directory]) res.write(bytes);
  res.end(end);
}
