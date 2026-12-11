import { createDatabase } from '../scripts/sqlite-adapter.mjs';
import { handleRequest } from '../server/api.js';
export { createDatabase };
export function task(overrides = {}) {
  return { title:'测试任务',notes:'',category:'homework',deadline:Date.UTC(2026,11,13,10,30),estimateMinutes:null,
    completed:false,pinned:false,createdAt:1000,modifiedAt:1000,order:1000,completionHistory:[],repeat:null,seriesId:'task-one',occurrence:0,...overrides };
}
export function change(id = 'task-one', data = task(), baseVersion = 0, deleted = false) { return { kind:'task',id,data,baseVersion,deleted }; }
export function operation(changes) { return { id:crypto.randomUUID(),changes }; }
export function transport(db) {
  return (path, options = {}) => handleRequest(new Request(new URL(path,'http://localhost:8788'), {
    ...options, headers:{ Origin:'http://localhost:8788',...options.headers }
  }),{DB:db,LOCAL_DEV_AUTH_BYPASS:'true'});
}
