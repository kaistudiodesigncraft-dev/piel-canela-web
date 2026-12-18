// A fresh PostgreSQL 17 cluster per execution. No credentials, mounts, ports or network.
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8").replace(/^\uFEFF/, "");
const sprint = "docs/frecuencia-inicio/sprint-1/";
const pending = "supabase/migrations/";
const proposal = read(pending + "20261217214725_configurable_start_intervals.sql");
assert.equal(proposal, read(sprint + "propuesta.sql"));
const engine = read(pending + "20261217214730_effective_start_interval_engine.sql");
const engineRollback = read("docs/frecuencia-inicio/sprint-2/rollback.sql");
const admin = read(pending + "20261218035150_start_interval_admin.sql");
const adminRollback = read("docs/frecuencia-inicio/sprint-3/rollback.sql");
// Only this network-isolated cluster receives the approved engine.
const preflight = engine.split("$check$")[1];
const lookup = engine.split("$step$")[1];
assert.ok(lookup.trim().startsWith("select coalesce") && !lookup.includes(";"));
const restored = engineRollback.match(/create or replace function [\s\S]*?(?:\$\$|\$function\$);/gi);
assert.equal(restored.length, 6);
for (const definition of restored) {
  const signature = definition.split("(")[0].toLowerCase();
  const forward = engine.match(/create or replace function [\s\S]*?(?:\$\$|\$function\$);/gi)
    .find(fn=>fn.toLowerCase().startsWith(signature+"("));
  assert.ok(forward?.includes("booking_interval_engine_v1.effective_minutes("));
  const normalize = sql => sql.replace(/\r/g,"").split("\n");
  const old = normalize(definition);
  const changed = normalize(forward);
  assert.equal(changed.length, old.length);
  assert.equal(old.filter((line,i)=>line!==changed[i]).length, 1);
}
const resolverCheck = `
begin;
set local search_path = pg_catalog;
do $check$${preflight}$check$;
insert into booking_intervals_v1.business_policy(business_id,local_installation,enabled)
values ('00000000-0000-4000-a000-000000000001',true,false),
       ('00000000-0000-4000-a000-000000000002',false,true);
insert into booking_intervals_v1.allowed_interval
select business_id, n from booking_intervals_v1.business_policy cross join generate_series(5,120,5) n;
set constraints all immediate;
insert into booking_intervals_v1.treatment_override
select p.business_id, md5(n::text)::uuid, case when local_installation then n else 60 end
from booking_intervals_v1.business_policy p cross join generate_series(5,120,5) n;
prepare test_step(uuid,integer) as ${lookup};
execute test_step(md5('5')::uuid,15);
update booking_intervals_v1.business_policy set enabled=true where local_installation;
execute test_step(md5('missing')::uuid,30);
execute test_step(md5('missing')::uuid,60);
${Array.from({length:24},(_,i)=>"execute test_step(md5('"+(i+1)*5+"')::uuid,15);").join("\n")}
deallocate test_step;
rollback;`;
const revert = read(sprint + "rollback.sql");
const schema = read(sprint + "comprobar-esquema.sql");
const control = read(sprint + "control.sql").replaceAll("now()", "'baseline'::text");
const migrations = readdirSync(fileURLToPath(new URL("supabase/migrations/", root)))
  // Replay the pre-interval baseline; the three release scripts run explicitly below.
  .filter(x => /^\d+_.*\.sql$/.test(x) && x < "20261217214725_").sort();
const setup = `
set client_min_messages = warning;
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema extensions;
create schema auth;
create schema storage;
create table auth.users (id uuid primary key, aud text, role text, email text, encrypted_password text,
  email_confirmed_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub',true),'')::uuid,
    (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid)
$$;
grant usage on schema auth,storage,extensions to anon, authenticated, service_role;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key, bucket_id text, name text, owner uuid, owner_id text, metadata jsonb);
create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
set search_path = public, extensions;
`;
const cluster = `
set -eu
export PATH="/usr/lib/postgresql/17/bin:$PATH"
export PGHOST=/tmp PGUSER=postgres PGDATABASE=postgres
initdb -D /tmp/intervals -U postgres -A trust --locale=C -E UTF8 >/dev/null
pg_ctl -D /tmp/intervals -l /tmp/log -o "-c listen_addresses='' -c unix_socket_directories=/tmp -c shared_preload_libraries=pg_cron -c cron.launch_active_jobs=off" -w start >/dev/null || { cat /tmp/log; exit 1; }
psql -X -qAt --set=ON_ERROR_STOP=1
`;
const baseline = `\\! bash -eo pipefail -c 'pg_dump --schema-only --exclude-schema="booking_intervals_v1*" --exclude-schema=booking_interval_engine_v1_retired --exclude-schema=booking_interval_admin_retired | sed -E "/^.{1}(un)?restrict /d" | sha256sum' || echo DUMP_FAILED
\\echo BASELINE
${control}
\\echo END_CONTROL`;
const tx = proposal.replace(/commit;\s*$/i, schema + "\nrollback;");
assert.notEqual(tx, proposal);
// Probe the actual guard in a transaction that can never retire the schema.
const guard = revert.match(/do \$guard\$([\s\S]*?)\$guard\$;/)[1];
function expectRefusal(fixture) {
  return `begin;
    ${fixture}
    do $probe$
    begin
      ${guard}
      raise exception 'Rollback guard did not fire';
    exception when raise_exception then
      if sqlerrm not like 'No corresponde al Sprint 1%' then raise; end if;
    end;
    $probe$;
    rollback;`;
}
const panelBaseline = baseline.replace(' --exclude-schema=booking_interval_engine_v1_retired',
  ' --exclude-schema=booking_interval_admin_retired').replace('--exclude-schema="booking_intervals_v1*" ', '')
  .replace('BASELINE','PANEL_BASELINE');
const phases = [
  setup,
  ...migrations.map(x => "\\echo " + x + "\n" + read("supabase/migrations/" + x)),
  "\\echo TESTS", baseline, schema, tx, schema, baseline,
  proposal, schema, baseline,
  "\\echo STEPS", resolverCheck, "\\echo END_STEPS",
  read(sprint + "casos.sql"),
  engine, ...engineCases(),
  read("supabase/tests/universal_booking_rpc_h3.sql").split("create temp table h3_quote")[0],
  read("docs/frecuencia-inicio/sprint-2/turnos.sql"),
  panelBaseline, admin,
  read("supabase/tests/universal_booking_rpc_h3.sql").split("create temp table h3_quote")[0],
  read("docs/frecuencia-inicio/sprint-3/pruebas.sql"),
  adminRollback, panelBaseline,
  engineRollback, baseline,
  expectRefusal("insert into booking_intervals_v1.business_policy (business_id) values(gen_random_uuid());"),
  expectRefusal("create view public.s1_probe as select * from booking_intervals_v1.business_policy;"),
  revert, schema, baseline,
];
function engineCases() {
  const suites = [
    ["universal_booking_rpc_h3","5a000000-0000-4000-8000-000000000001"],
    ["depilation_zone_orders","59000000-0000-4000-8000-000000000001"],
    ["universal_service_packages_acceptance_h10","8d000000-0000-4000-8000-000000000005"],
    ["booking_integrity","50000000-0000-0000-0000-000000000001"],
  ];
  return suites.map(([name,treatment]) => {
    const src = read("supabase/tests/"+name+".sql");
    const cfg = `begin;
      insert into booking_intervals_v1.business_policy(business_id,local_installation,enabled)
      values ('00000000-0000-4000-a000-000000000001',true,true);
      insert into booking_intervals_v1.allowed_interval values
        ('00000000-0000-4000-a000-000000000001',30),('00000000-0000-4000-a000-000000000001',5);
      insert into booking_intervals_v1.treatment_override values
        ('00000000-0000-4000-a000-000000000001','${treatment}',5);`;
    // Exercise :05, which is not on the original grid. All fixture windows start at :00.
    const test = src.replace(/^begin;/m,cfg)
      .replaceAll("order by starts_at limit 1","where extract(minute from starts_at at time zone 'America/Argentina/Cordoba')=5 order by starts_at limit 1")
      .replaceAll("time '12:00'","time '12:05'").replaceAll("time '13:15'","time '13:20'");
    assert.notEqual(test,src);
    return "\\echo RUN "+name+"\n"+test;
  });
}
if (process.argv.includes("--stress")) {
  const { stress } = await import("./start-interval-stress.mjs");
  await stress({
    cluster,bootstrap:[setup,...migrations.map(x=>read("supabase/migrations/"+x))].join("\n"),
    proposal,engine,admin,fixture:read("supabase/tests/universal_booking_rpc_h3.sql").split("create temp table h3_quote")[0],
  });
} else if (process.argv.includes("--browser")) {
  const { runBrowser } = await import("./start-interval-browser.mjs");
  await runBrowser({
    setup: setup.replace(/create table auth.users[\s\S]*?raw_user_meta_data jsonb\);/,""),
    migrations: migrations.map(x=>read("supabase/migrations/"+x)),
    proposal, engine, admin,
    fixture: read("supabase/tests/universal_booking_rpc_h3.sql").split("create temp table h3_quote")[0],
  });
} else {
const run = spawnSync("docker", [
  "--context", "desktop-linux", "run", "--rm", "-i", "--pull=never", "--network=none",
  "--user", "postgres", "--tmpfs", "/tmp:rw,size=512m,mode=1777",
  "--entrypoint", "/bin/bash", "public.ecr.aws/supabase/postgres:17.6.1.158",
  "-c", cluster,
], {input: phases.join("\n"), encoding: "utf8", maxBuffer: 8*1024*1024});
if (run.error) throw run.error;
if (run.status !== 0) {
  console.error(run.stdout.slice(-400), run.stderr.slice(-1300));
  process.exit(1);
}
const raw = run.stdout.split("TESTS\n").at(-1);
const panels = [...raw.matchAll(/^([a-f0-9]{64})  -\nPANEL_BASELINE\n([\s\S]*?)END_CONTROL/gm)];
assert.equal(panels.length,2);
assert.equal(panels[0][1],panels[1][1]);
assert.equal(panels[0][2],panels[1][2]);
console.log("S3 rollback OK",panels[0][1]);
const output = raw.replace(/^[a-f0-9]{64}  -\nPANEL_BASELINE\n[\s\S]*?END_CONTROL/gm,"");
assert.deepEqual(output.split("STEPS\n")[1].split("END_")[0].trim().split("\n").map(Number),
  [15,30,60,...Array.from({length:24},(_,i)=>(i+1)*5)]);
const hashes = output.match(/^[a-f0-9]{64}  -$/gm);
assert.ok(!output.includes("DUMP_FAILED"));
assert.equal(hashes?.length,5,output);
assert.equal(new Set(hashes).size,1);
const controls = [...output.matchAll(/BASELINE\n([\s\S]*?)END_CONTROL/g)].map(m=>m[1]);
assert.equal(controls.length,5);
assert.equal(controls[0].trim().split("\n").length,9);
for (const after of controls.slice(1)) assert.equal(after,controls[0]);
const rows = output.split("\n").filter(l=>l.startsWith("booking_intervals_v1"));
assert.equal(rows.length,9,output);
for (const [i,row] of rows.entries()) {
  assert.equal(row.split("|")[0],i<6?"booking_intervals_v1":"booking_intervals_v1_retired");
  assert.ok(row.endsWith("|t|0|f"),row);
}
console.log(`OK: ${migrations.length} migrations, 9 fingerprints x 5, transaction rollback, schema retirement, RLS and privileges.`);
console.log(output.replace(/BASELINE[\s\S]*?END_CONTROL/g,"").trim());
}
