import express from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { SetupService, SetupAuthenticationExpired, setupError } from './setup-service.js';
export async function startSetupServer(service: SetupService, options: { idleMs?: number; port?: number } = {}) {
 const app = express(); const token = randomBytes(32).toString('hex');
 let origin = ''; let closing = false; let active = 0; let timer: ReturnType<typeof setTimeout>;
 const close = async () => { if(closing)return; closing=true;clearTimeout(timer);await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve())); };
 const touch = () => { clearTimeout(timer);timer=setTimeout(()=>{if(active)touch();else void close();},options.idleMs??15*60_000);timer.unref(); };
 app.disable('x-powered-by');
 app.use((req,res,next)=>{
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
  if(closing || req.headers.host !== new URL(origin).host) {res.sendStatus(403);return;}
  next();
 });
 app.get('/',async (_req,res)=>{res.type('html').send(await readFile(new URL('./setup-ui.html',import.meta.url),'utf8'));});
 for(const [route,file,type] of [['/setup.js','setup-ui.js','application/javascript'],['/scope-draft.js','setup-scope-draft.mjs','application/javascript'],['/setup.css','setup-ui.css','text/css']]) app.get(route,async (_req,res)=>{res.type(type).send(await readFile(new URL('./'+file,import.meta.url),'utf8'));});
 app.use('/api',(req,res,next)=>{
  const supplied=req.headers['x-setup-token'];
  if(req.method!=='POST' || req.headers.origin!==origin || typeof supplied!=='string' || !/^[a-f0-9]{64}$/.test(supplied) || !timingSafeEqual(Buffer.from(supplied),Buffer.from(token)) || !req.is('application/json')) {res.sendStatus(403);return;}
  touch();next();
 },express.json({limit:'32kb',strict:true}));
 app.post('/api/:action',async(req,res)=>{
  active++;
  try {if(req.params.action==='close'){res.json({closed:true});setImmediate(()=>void close());return;}
   res.json(await service.run(req.params.action,req.body));
  } catch(e) {res.status(400).json({error:setupError(service.stage,e),...(e instanceof SetupAuthenticationExpired?{recovery:'restart-authentication'}:{})});}
  finally{active--;touch();}
 });
 app.use((_error:any,_req:any,res:any,_next:any)=>res.status(400).json({error:'Invalid request format. Settings were not saved.'}));
 const server:Server=await new Promise((resolve,reject)=>{const s=app.listen(options.port??0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 const address=server.address();if(!address||typeof address==='string')throw new Error('LOCAL_BIND_FAILED');
 origin=`http://127.0.0.1:${address.port}`;touch();
 return {origin,url:`${origin}/#${token}`,close,server};
}
