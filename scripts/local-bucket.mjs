// Development only: private disk-backed implementation of the R2 methods in use.
import { mkdir, stat, rename, rm } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { MAX_FILE_SIZE } from '../public/lib/material-types.js';
export function localBucket(directory) {
  const path = key => resolve(directory, createHash('sha256').update(key).digest('hex'));
  async function head(key) {
    try { return { size:(await stat(path(key))).size }; }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  return {
    head,
    async put(key, body) {
      await mkdir(directory,{recursive:true});
      const temp = resolve(directory,`${randomUUID()}.part`); let size = 0;
      try {
        await pipeline(Readable.fromWeb(body),new Transform({transform(chunk,_encoding,callback) {
          size+=chunk.length; callback(size>MAX_FILE_SIZE ? new Error('File too large') : null,chunk);
        }}),createWriteStream(temp,{flags:'wx'}));
        await rename(temp,path(key)); return {size};
      } finally { await rm(temp,{force:true}); }
    },
    async get(key, {range} = {}) {
      const object = await head(key); if (!object) return null;
      return {...object, ...(range ? {range} : {}), body:Readable.toWeb(createReadStream(path(key),range ? {start:range.offset,end:range.offset+range.length-1} : {}))};
    },
    async delete(key) { await rm(path(key),{force:true}); }
  };
}
