import test from 'node:test';
import assert from 'node:assert/strict';
import { authenticate } from '../server/auth.js';
import { handleRequest } from '../server/api.js';
import { createDatabase,transport,operation,change } from './helpers.js';
const env = {ACCESS_TEAM_DOMAIN:'ddl-test.cloudflareaccess.com',ACCESS_AUD:'test-audience',ALLOWED_EMAIL:'me@example.com'};
const now = Date.now();
const keys = await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk = {...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'test-key'};
const encode = v=>Buffer.from(JSON.stringify(v)).toString('base64url');
async function jwt(overrides={},header={}) {
  const claims = {iss:`https://${env.ACCESS_TEAM_DOMAIN}`,aud:[env.ACCESS_AUD],email:env.ALLOWED_EMAIL,exp:now/1000+3600,iat:now/1000-1,type:'app',...overrides};
  const content = `${encode({alg:'RS256',kid:'test-key',...header})}.${encode(claims)}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(content));
  return `${content}.${Buffer.from(signature).toString('base64url')}`;
}
const request = token=>new Request('https://ddl.example.com/api/sync',{headers:token?{'Cf-Access-Jwt-Assertion':token}:{}});
const fetcher = async()=>Response.json({keys:[jwk]});
test('真实RSA签名JWT通过，校验邮箱且禁止依赖伪造邮箱头',async()=>{
  const claims = await authenticate(request(await jwt()),env,fetcher,now); assert.equal(claims.email,env.ALLOWED_EMAIL);
  await assert.rejects(()=>authenticate(new Request('https://ddl.example.com/api/sync',{headers:{'Cf-Access-Authenticated-User-Email':env.ALLOWED_EMAIL}}),env,fetcher,now),{status:401});
});
test('缺失、伪造签名、错误aud/iss、过期、nbf、算法及邮箱被拒绝',async()=>{
  await assert.rejects(()=>authenticate(request(),env,fetcher,now),{status:401});
  for (const claims of [{aud:['wrong']},{iss:'https://evil.com'},{exp:now/1000-1},{nbf:now/1000+1000},{iat:now/1000+1000},{type:'service'}]) {
    const token = await jwt(claims); await assert.rejects(()=>authenticate(request(token),env,fetcher,now),{status:401});
  }
});
test('错误邮箱、none算法、篡改载荷、缺配置及生产禁用本地绕过',async()=>{
  await assert.rejects(()=>authenticate(request(),{},fetcher,now),{status:503});
  const wrongEmail = await jwt({email:'other@example.com'}); await assert.rejects(()=>authenticate(request(wrongEmail),env,fetcher,now),{status:403});
  const none = await jwt({}, {alg:'none'}); await assert.rejects(()=>authenticate(request(none),env,fetcher,now),{status:401});
  const token = await jwt(),parts=token.split('.'); parts[1]=encode({email:env.ALLOWED_EMAIL});
  await assert.rejects(()=>authenticate(request(parts.join('.')),env,fetcher,now),{status:401});
  await assert.rejects(()=>authenticate(request(),{...env,LOCAL_DEV_AUTH_BYPASS:'true'},fetcher,now),{status:401});
  assert.equal((await authenticate(new Request('http://localhost/api/sync'),{LOCAL_DEV_AUTH_BYPASS:'true'})).email,'local-only');
});
test('所有API路由先认证；同源校验、输入校验、方法限制及不缓存',async t=>{
  const db = createDatabase(); t.after(()=>db.close());
  assert.equal((await handleRequest(new Request('https://ddl.example.com/api/sync'),{...env,DB:db})).status,401);
  assert.equal((await handleRequest(new Request('https://ddl.example.com/api/unknown'),{...env,DB:db})).status,401);
  const fetcher = transport(db);
  assert.equal((await fetcher('/api/sync',{method:'POST',headers:{Origin:'https://evil.com','Content-Type':'application/json'},body:JSON.stringify(operation([change()]))})).status,403);
  assert.equal((await fetcher('/api/sync',{method:'POST',headers:{'Content-Type':'text/plain'},body:'{}'})).status,415);
  assert.equal((await fetcher('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:'{'})).status,400);
  assert.equal((await fetcher('/api/sync?cursor=-1')).status,400);
  assert.equal((await fetcher('/api/sync',{method:'DELETE'})).status,405);
  const valid = await fetcher('/api/sync'); assert.equal(valid.status,200); assert.equal(valid.headers.get('Cache-Control'),'no-store');
});
