// Test fixture only. A new offline cluster, no bind mounts, published ports or connection strings.
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const docker = ["--context","desktop-linux"];
const t = "'5a000000-0000-4000-8000-000000000002'";
const day = "current_date+14";
const slots = "public.get_available_slots_for_selection_v2("+t+",null,"+day+",'{}')";
const dates = "public.get_available_dates_for_selection_v2("+t+",null,current_date+1,current_date+28,'{}')";
const manager = "set role authenticated; set request.jwt.claim.sub='1a000000-0000-4000-8000-000000000001';";
const roles = "set role anon;";
const version = "public.admin_interval_settings(null)->>'version'";
const setup = `
 insert into auth.users(id) values('1a000000-0000-4000-8000-000000000001');
 insert into public.profiles(user_id,full_name,role,is_active)
 values('1a000000-0000-4000-8000-000000000001','Recepción local','manager',true);
 commit;
`;

function run(args,input) {
  const r=spawnSync("docker",[...docker,...args],{input,encoding:"utf8",maxBuffer:8*1024*1024,timeout:45000});
  if(r.status!==0) throw new Error(String(r.stderr||r.error).slice(-550));
  return r.stdout.trim();
}
const worker = (args,sql) => new Promise((resolve,reject)=>{
  const child=spawn("docker",[...docker,...args],{windowsHide:true,timeout:15000});
  let out="", err="";
  child.stdout.on("data",b=>out+=b);
  child.stderr.on("data",b=>err+=b);
  child.on("error",reject);
  child.on("close",code=>resolve({code,out,err}));
  child.stdin.end(sql);
});

export async function stress({cluster,bootstrap,fixture,proposal,engine,admin}) {
  const cid=run(["run","--rm","-d","--network=none","--pull=never","--user","postgres",
    "--tmpfs","/tmp:rw,size=512m,mode=1777","--entrypoint","/bin/bash",
    "public.ecr.aws/supabase/postgres:17.6.1.158","-ec",
    cluster.split("pg_ctl -D")[0]+
    "exec postgres -D /tmp/intervals -c listen_addresses='' -c unix_socket_directories=/tmp -c shared_preload_libraries=pg_cron -c cron.launch_active_jobs=off"]);
  assert.match(cid,/^[0-9a-f]{64}$/);
  const args=["exec","-i",cid,"psql","-XqAt","-h","/tmp","-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1","-v","VERBOSITY=verbose"];
  const query=sql=>run(args,sql);
  try {
    for(let i=0;i<15;i++) {
      await delay(200);
      try { if(query("select 1;")==="1") break; } catch { /* wait for initdb */ }
    }
    query(bootstrap+"\n"+fixture+"\n"+setup);
    const readAll=()=>query([15,30,60].map(n=>`
      begin;
      update public.treatments set start_interval_minutes=${n} where id=${t};
      ${roles}
      select starts_at,ends_at from ${slots} order by starts_at;
      select available_date from ${dates} order by available_date;
      rollback;`).join("\n"));
    const original=readAll();
    assert.ok(original.length>300);
    query([proposal,engine,admin].join("\n"));
    assert.equal(readAll(),original);
    const config=(enabled,n)=>`select public.save_admin_interval_settings(${enabled},array[5,10,15,30],${n},${version});`;
    query(manager+config(true,10));
    assert.equal(readAll(),original);
    const change=n=>`
      select public.save_treatment_with_interval(${t},'{}',array['4a000000-0000-4000-8000-000000000001']::uuid[],
        false,(select updated_at from public.treatments where id=${t}),${n},public.admin_interval_settings(${t})->>'version');`;
    query(manager+change(5)+config(false,10));
    assert.equal(readAll(),original);
    query(manager+config(true,10));
    console.log("OK unchanged 15/30/60: absent, unassigned, paused; slots and 28-day calendar.");
    for (const n of [15,5]) {
      query(manager+change(n));
      for(const [label,source] of [["slots",slots],["dates28",dates]]) {
        const sample="explain (analyze, buffers, format json, timing off) select * from "+source+";";
        const raw=query(roles+`
          set statement_timeout='25s';
          do $warm$ begin perform count(*) from ${source}; end $warm$;
          select count(*) from ${source};
          ${Array(20).fill(sample).join("\n")}`);
        const count=Number(raw.split("\n")[0]);
        assert.equal(count,label==="slots"?(n===5?103:35):4);
        const measurements=[...raw.matchAll(/"Execution Time": ([\d.]+)/g)].map(m=>Number(m[1])).sort((a,b)=>a-b);
        assert.equal(measurements.length,20);
        console.log(label,n,{count,p50ms:measurements[9],p95ms:measurements[18]});
      }
    }
    // Each pair waits at an exclusive advisory-lock gate, then both workers enter shared mode.
    async function compete(name,statements,state) {
      const gate=spawn("docker",[...docker,...args],{windowsHide:true,timeout:15000});
      const done=new Promise(resolve=>gate.on("close",resolve));
      gate.stdin.write("select pg_advisory_lock(731,4);\n");
      const waiting=()=>Number(query("select count(*) from pg_locks where locktype='advisory' and classid=731 and objid=4 and not granted;"));
      try {
        await ready(()=>query("select count(*) from pg_locks where locktype='advisory' and classid=731 and objid=4 and granted;")==="1");
        const both=Promise.all(statements.map(stmt=>worker(args,`
          begin;set local statement_timeout='9s';
          select pg_advisory_xact_lock_shared(731,4);
          ${stmt}
          select pg_sleep(0.3);
          commit;`)));
        await ready(()=>waiting()===2);
        gate.stdin.end();
        await done;
        const results=await both;
        assert.equal(results.filter(r=>r.code===0).length,1,JSON.stringify(results));
        assert.ok(results.some(r=>r.code!==0&&r.err.includes(state)),JSON.stringify(results));
        console.log(name,"one winner, one rejected",state);
      } finally {
        if(!gate.stdin.writableEnded) gate.stdin.end();
        await done;
      }
    }
    const previous=query(manager+"select "+version+";");
    await compete("settings",[15,30].map(n=>manager+config(true,n).replace(version,"'"+previous+"'")),"PT409");
    const book=(time,k)=>roles+`select booking_id from public.create_booking_for_selection_v2(
      ${t},null,null,(${day}+time '${time}') at time zone 'America/Argentina/Cordoba',
      gen_random_uuid(),'Prueba local','351000000${k}',null,null,gen_random_uuid(),repeat('${k}',64),repeat('q',64),'{}');`;
    await compete("same start",[book("09:05",1),book("09:05",2)],"23P01");
    await compete("overlap",[book("11:05",3),book("11:10",4)],"23P01");
    const manual=manager+`select booking_id from public.create_admin_booking_for_selection(
      ${t},null,null,(${day}+time '14:05') at time zone 'America/Argentina/Cordoba','confirmed',gen_random_uuid(),
      'Recepción prueba','3510000006','','','','{}',null);`;
    await compete("public vs manual",[book("14:05",5),manual],"23P01");
    assert.equal(query("select count(*) from public.bookings;select count(*) from public.customers;"),"3\n3");
    assert.equal(query(roles+"select count(*) from "+slots+" where (starts_at at time zone 'America/Argentina/Cordoba')::time in ('09:05','11:05','11:10','14:05');"),"0");
    console.log("OK: no orphan customers or duplicate bookings.");
  } finally {run(["stop","-t","2",cid]);}
}
async function ready(fn) {
  for(let i=0;i<12;i++) {
    if(fn()) return;
    await delay(80);
  }
  throw new Error("Both workers must reach the same barrier.");
}
