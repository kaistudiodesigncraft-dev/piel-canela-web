// Standalone, disposable Supabase services; never read .env, existing databases or browser profiles.
import { createHmac, randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import { createServer, request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";

const local = "127.0.0.1";
const token = () => randomBytes(32).toString("hex");
const id = "pc-grid-" + token().slice(0,12);
const jwt = token();
// Direct PostgREST has no gateway to translate an opaque publishable key.
// Generate a short-lived anon key signed only by this disposable local stack.
const base64 = object => Buffer.from(JSON.stringify(object)).toString("base64url");
const unsigned = base64({alg:"HS256",typ:"JWT"})+"."+base64({role:"anon",exp:Math.floor(Date.now()/1000)+600});
const anonKey = unsigned+"."+createHmac("sha256",jwt).update(unsigned).digest("base64url");
const apiPort = 3247, webPort = 3248;
const api = "http://"+local+":"+apiPort, web = "http://"+local+":"+webPort;
const containers = [];
function docker(args, input) {
  const result = spawnSync("docker",["--context","desktop-linux",...args],{input,encoding:"utf8",maxBuffer:8*1024*1024});
  if (result.status !== 0) throw new Error("Local Docker "+args[0]+": "+result.stderr.slice(-550).replaceAll(jwt,"[local]"));
  return result.stdout.trim();
}
function start(suffix,image,opts,cmd=[]) {
  const cid = docker(["run","--pull=never","-d","--name",id+suffix,...opts,"public.ecr.aws/supabase/"+image,...cmd]);
  assert.match(cid,/^[a-f0-9]{64}$/);
  containers.unshift(cid);
  return cid;
}
async function ready(fn,what,tries=50) {
  for(let i=0;i<tries;i++){
    try { if(await fn()) return; } catch (err) { if (i===tries-1) throw err; }
    await delay(400);
  }
  throw new Error("No inició "+what);
}
const psql = sql => docker(["exec","-i",id,"psql","-XqAt","-h","/tmp","-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1"],sql);
const env = settings=>Object.entries(settings).flatMap(([k,v])=>["-e",k+"="+v]);
const shared = ["--network","container:"+id];
function proxy(req,res) {
  const auth = req.url.startsWith("/auth/v1/");
  if (!auth && !req.url.startsWith("/rest/v1/")) {res.writeHead(404).end();return;}
  const upstream = request({host:local,port:auth?3249:3250,method:req.method,
    path:req.url.replace(/^\/(auth|rest)\/v1/,""),headers:{...req.headers,connection:"close"}}, r=>{
      if ((r.statusCode>=400 && !auth) || (auth && r.statusCode>401))
        console.log("API",r.statusCode,req.url.split("?")[0]);
      res.writeHead(r.statusCode,r.headers);r.pipe(res);
    });
  upstream.on("error",()=>res.writeHead(502).end());
  req.pipe(upstream);
}
export async function runBrowser({setup,migrations,proposal,engine,admin,fixture}) {
  const server = createServer(proxy);
  let next, browser, active;
  const guard = token(), password = token(), email = "recepcion@example.test";
  try {
    await new Promise((resolve,reject)=>server.once("error",reject).listen(apiPort,local,resolve));
    const probe=createServer();
    await new Promise((resolve,reject)=>probe.once("error",reject).listen(webPort,local,resolve));
    probe.close();
    start("","postgres:17.6.1.158",["--user","postgres","--tmpfs","/tmp:rw,size=512m,mode=1777",
      "-p",local+":3249:9999","-p",local+":3250:3000","--entrypoint","/bin/bash"],["-ec",
      `export PATH="/usr/lib/postgresql/17/bin:$PATH"
       initdb -D /tmp/grid -U postgres -A trust --locale=C -E UTF8 >/dev/null
       exec postgres -D /tmp/grid -c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp -c shared_preload_libraries=pg_cron -c cron.launch_active_jobs=off`]);
    await ready(()=>psql("select 1;").endsWith("1"),"PG",12);
    psql(setup+`
      create role authenticator noinherit login;
      grant anon,authenticated to authenticator;
      create role test_auth login;
      alter schema auth owner to test_auth;
      alter function auth.uid() owner to test_auth;
      grant usage on schema extensions to test_auth;
      grant create on database postgres to test_auth;
    `);
    start("-auth","gotrue:v2.195.0",[...shared,...env({
      GOTRUE_API_HOST:"0.0.0.0",GOTRUE_API_PORT:9999,API_EXTERNAL_URL:api+"/auth/v1",
      GOTRUE_SITE_URL:web,GOTRUE_DB_DRIVER:"postgres",GOTRUE_DB_NAMESPACE:"auth",
      GOTRUE_DB_DATABASE_URL:"postgres://test_auth@127.0.0.1:5432/postgres?sslmode=disable&search_path=auth",
      GOTRUE_EXTERNAL_EMAIL_ENABLED:"true",GOTRUE_MAILER_AUTOCONFIRM:"true",
      GOTRUE_JWT_SECRET:jwt,GOTRUE_JWT_AUD:"authenticated",GOTRUE_JWT_DEFAULT_GROUP_NAME:"authenticated",
      GOTRUE_JWT_EXP:3600,GOTRUE_DISABLE_SIGNUP:"false"
    })]);
    await ready(async()=> (await fetch(api+"/auth/v1/health")).ok,"Auth",16);
    const signup = await fetch(api+"/auth/v1/signup",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,password})});
    const person = (await signup.json()).user;
    assert.ok(person?.id && /^[0-9a-f-]{36}$/.test(person.id),"local signup status "+signup.status);
    psql(["set client_min_messages=warning;set search_path=public,extensions;", ...migrations,proposal,engine,admin,
      fixture.replace("repeat('q', 64)","'"+guard+"'"),
      `insert into public.profiles(user_id,full_name,role,is_active) values ('${person.id}','Recepción de prueba','manager',true);
       update public.treatments set display_order=2 where slug='h3-legacy';
       update public.business_settings set minimum_notice_minutes=1440,whatsapp_number='5493510000000';
       commit;`].join("\n"));
    start("-rest","postgrest:v16.1",[...shared,...env({
      PGRST_DB_URI:"postgres://authenticator@127.0.0.1:5432/postgres?sslmode=disable",
      PGRST_DB_SCHEMAS:"public",PGRST_DB_ANON_ROLE:"anon",PGRST_JWT_SECRET:jwt
    })]);
    await ready(async()=> (await fetch(api+"/rest/v1/treatments?select=id")).ok,"PostgREST",15);
    console.log("OK: local Auth + SQL + PostgREST");
    mkdirSync(".tmp",{recursive:true});
    const cwd=mkdtempSync(resolve(".tmp","grid-"));
    for (const entry of ["src","public","next.config.ts","tsconfig.json","package.json","scripts/release-environment.mjs"])
      cpSync(entry,resolve(cwd,entry),{recursive:true,errorOnExist:true,force:false});
    const safeEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(path|systemroot|comspec|temp|tmp|appdata|localappdata|pathext|userprofile|windir)$/i.test(k)));
    next=spawn(process.execPath,[resolve("node_modules/next/dist/bin/next"),"dev","--webpack","-H",local,"-p",String(webPort)],{
      cwd,windowsHide:true,env:{...safeEnv,NEXT_PUBLIC_SUPABASE_URL:api,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:anonKey,
        NEXT_PUBLIC_DATA_SOURCE:"supabase",NEXT_PUBLIC_RELEASE_STAGE:"beta",NEXT_TELEMETRY_DISABLED:"1",
        BOOKING_GUARD_SECRET:guard,NODE_ENV:"development"}
    });
    next.stdout.on("data",b=>{if (/Ready|compil|^ (GET|POST)/i.test(String(b))) console.log(String(b).split("?")[0].slice(0,140));});
    next.stderr.on("data",b=>console.log(String(b).replaceAll(guard,"[test]").replaceAll(password,"[test]").slice(0,280)));
    await ready(async()=> (await fetch(web+"/admin/login")).ok,"Next",25);
    browser=await chromium.launch({channel:"chrome",headless:true});
    async function pageFor(width) {
      const ctx=await browser.newContext({viewport:{width,height:940},baseURL:web,bypassCSP:true,serviceWorkers:"block"});
      await ctx.route("**/*",route=>new URL(route.request().url()).origin===web ? route.continue() : route.abort());
      await ctx.addInitScript(()=>{ if(location.hostname==="127.0.0.1") localStorage.setItem("piel-canela-cookie-consent","essential"); });
      const page = await ctx.newPage();
      page.setDefaultTimeout(25000);
      page.on("pageerror",e=>console.log("Page error",e.message.slice(0,100)));
      active=page;
      return page;
    }
    const page=await pageFor(1440);
    await page.goto("/admin/login");
    await page.getByLabel("Correo").fill(email);
    await page.getByLabel("Contraseña").fill(password);
    await page.getByRole("button",{name:"Ingresar"}).click();
    await page.waitForURL(/\/admin(?:\?|$)/);
    console.log("OK: manager");
    await exercise(page,pageFor,p=>active=p);
  } catch(err) {
    if(active) console.log("Step",new URL(active.url()).pathname,(await active.locator("body").innerText({timeout:2000}).catch(()=>"")).slice(-580));
    for(const cid of containers){
      const log=spawnSync("docker",["--context","desktop-linux","logs","--tail","4",cid],{encoding:"utf8"});
      console.log((log.stdout+log.stderr).split("\n").filter(l=>/fatal|error|panic|listening|denied|command not found/i.test(l)).join(" ").slice(-400).replaceAll(jwt,"[test]").replaceAll(password,"[test]"));
    }
    console.error(err.message.replaceAll(password,"[test]").replaceAll(jwt,"[test]").slice(0,600));
    process.exitCode=1;
  } finally {
    await browser?.close();
    if(next?.pid && next.exitCode===null) {
      if(process.platform==="win32") spawnSync("taskkill",["/T","/F","/PID",String(next.pid)],{windowsHide:true});
      else next.kill("SIGTERM");
    }
    server.close();
    server.closeAllConnections();
    for(const cid of containers) {
      spawnSync("docker",["--context","desktop-linux","stop","-t","2",cid]);
      docker(["rm","-v",cid]);
    }
    console.log("Disposable containers stopped.");
  }
}
const treatment="5a000000-0000-4000-8000-000000000002";
async function exercise(page,pageFor,activate) {
  const edit="/admin/catalogo/"+treatment;
  const button=(p,name)=>p.getByRole("button",{name,exact:true});
  await page.goto("/admin/configuracion");
  await page.getByRole("checkbox",{name:/Permitir intervalos/}).check();
  await page.getByLabel(/Sugerencia para tratamientos/).selectOption("10");
  await button(page,"Guardar intervalos").click();
  await expect(page.getByText("Intervalos guardados.")).toBeVisible({timeout:12000});
  await page.goto(edit);
  const field=page.locator("[name=assignedMinutes]");
  await expect(field).toHaveValue("original");
  await field.selectOption("5");
  await button(page,"Guardar publicado").click();
  await page.waitForURL(/published=1/);
  await page.goto(edit);
  await expect(field).toHaveValue("5");
  console.log("OK: settings, original protected, assignment persisted");
  const visitor=await pageFor(375);
  await visitor.goto("/tratamientos/h3-legacy");
  await visitor.getByRole("link",{name:"Iniciar reserva",exact:true}).first().click();
  const times=visitor.locator(".time-choice-grid .time-choice");
  await times.filter({hasText:"09:05"}).first().click();
  await button(visitor,"Continuar").click();
  await visitor.getByRole("textbox",{name:"Nombre y apellido"}).fill("Visitante Prueba");
  await visitor.getByRole("textbox",{name:"WhatsApp"}).fill("3510000099");
  await button(visitor,"Revisar reserva").click();
  await button(visitor,"Crear pre-reserva").click();
  await expect(visitor.getByText("Pre-reserva creada",{exact:true})).toBeVisible({timeout:15000});
  await expect(visitor.getByRole("link",{name:"Continuar por WhatsApp"})).toHaveAttribute("href",/wa\.me\/.*text=/);
  const snapshot=()=>psql(`select md5(to_jsonb(b)::text) from public.bookings b where treatment_id='${treatment}'
    and (starts_at at time zone 'America/Argentina/Cordoba')::time='09:05' and duration_snapshot_minutes=30
    and applied_price_snapshot_cents=100000;`);
  const frozen=snapshot();
  assert.match(frozen,/^[0-9a-f]{32}$/);
  console.log("OK: 375px visitor, booking 09:05, snapshot, WhatsApp href");
  activate(page);
  await page.goto(edit);
  await field.selectOption("original");
  await page.locator("[name=restoreInterval]").check();
  await page.locator("[name=confirmImpact]").check();
  await button(page,"Guardar publicado").click();
  await page.waitForURL(/published=1/);
  await page.goto(edit);
  await expect(field).toHaveValue("original");
  assert.equal(snapshot(),frozen);
  activate(visitor);
  await visitor.goto("/reservar?treatmentId="+treatment);
  await expect(times.first()).toBeVisible({timeout:20000});
  await expect(times.filter({hasText:"09:05"})).toHaveCount(0);
  await expect(times.filter({hasText:"09:35"})).toHaveCount(0);
  await expect(times.filter({hasText:"10:00"}).first()).toBeVisible();
  console.log("OK: restored via UI, booking unchanged.");
}
