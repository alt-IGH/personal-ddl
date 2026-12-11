import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
async function walk(directory) {
  const result = [];
  for (const entry of await readdir(directory,{withFileTypes:true})) {
    const filename = `${directory}/${entry.name}`;
    if (entry.isDirectory()) result.push(...await walk(filename));
    else if (/\.(js|mjs)$/.test(filename)) result.push(filename);
  }
  return result;
}
let failed = false;
for (const directory of ['public','server','functions','scripts','tests']) for (const filename of await walk(directory)) {
  const result = spawnSync(process.execPath,['--check',filename],{encoding:'utf8'});
  if (result.status !== 0) { console.error(filename,result.stderr); failed = true; }
}
if (failed) process.exit(1);
console.log('All JavaScript files passed syntax checks.');
