import { afterEach, expect, it, vi } from "vitest";
import { diagnoseAvailability } from "./diagnose-availability";

const { from, rpc } = vi.hoisted(()=>({from:vi.fn(),rpc:vi.fn()}));
vi.mock("@/lib/admin/require-admin",()=>({requireAdmin: async()=>({supabase:{from,rpc}})}));
afterEach(()=>vi.useRealTimers());

it("solo lee, considera la ocupación y no informa disponibilidad con resultados truncados",async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-16T17:00:00Z"));
  const rows: Record<string,unknown[]> = {
    treatments:[{id:"30000000-0000-4000-8000-000000000001",name:"Nombre vigente",specialty_id:"s",professional_id:"p",duration_minutes:70,buffer_minutes:5,start_interval_minutes:15,selection_mode:"simple"}],
    business_settings:[{timezone:"America/Argentina/Cordoba",minimum_notice_minutes:180,maximum_advance_days:45,pending_expiry_minutes:30}],
    availability_rules:[{start_time:"17:00",end_time:"20:00"}],
    professionals:[{public_name:"Profesional",id:"p",specialty_id:"s"}],
    bookings:[{professional_id:"p",status:"confirmed",starts_at:"2026-12-22T21:00Z",ends_at:"2026-12-22T22:05Z"}],
  };
  let truncated=false;
  from.mockImplementation((table:string)=>{
    const data=rows[table] ?? [];
    const one=()=>({data:data[0]});
    return {data,count:truncated && table==="bookings"?2:data.length,select:vi.fn().mockReturnThis(),
      eq:vi.fn().mockReturnThis(),lt:vi.fn().mockReturnThis(),gt:vi.fn().mockReturnThis(),
      in:vi.fn().mockReturnThis(),order:vi.fn().mockReturnThis(),single:one,maybeSingle:one};
  });
  let interval: {data: unknown; error?: {code: string; message: string}} = {data:15};
  rpc.mockImplementation(async (name: string) => name === "get_admin_start_interval" ? interval : {data:true});
  const input={treatmentId:"30000000-0000-4000-8000-000000000001",date:"2026-12-22"};
  const diagnosis = await diagnoseAvailability({...input, name:"Nombre anterior", slug:"otro-servicio"});
  expect(diagnosis[0]).toBe("Tratamiento: Nombre vigente");
  expect(diagnosis.join(" ")).toContain("Faltan 15 min");
  expect(rpc).toHaveBeenCalledWith("is_treatment_offered_on_date", {
    requested_treatment_id: input.treatmentId, requested_date: input.date,
  });
  truncated=true;
  expect((await diagnoseAvailability(input)).join(" ")).toContain("No pudimos comprobar");
  expect(rpc.mock.calls.map(([name])=>name)).toEqual([
    "is_treatment_offered_on_date","get_admin_start_interval",
    "is_treatment_offered_on_date","get_admin_start_interval",
  ]);
  truncated=false;
  expect(rpc).toHaveBeenCalledWith("get_admin_start_interval", { requested_treatment_id:input.treatmentId });
  rows.treatments![0] = { ...(rows.treatments![0] as object), duration_minutes:50 };
  interval = {data:5};
  expect((await diagnoseAvailability({...input,step:60})).join(" ")).toContain("19:05");
  interval = {data:7};
  expect((await diagnoseAvailability(input)).join(" ")).toContain("No pudimos comprobar");
  interval = {data:null,error:{code:"42501",message:"denied"}};
  expect((await diagnoseAvailability(input)).join(" ")).toContain("No pudimos comprobar");
  interval = {data:null,error:{code:"PGRST202",message:"Missing public.get_admin_start_interval"}};
  const legacy = (await diagnoseAvailability(input)).join(" ");
  expect(legacy).toContain("Inicios posibles: 17:00.");
  expect(legacy).not.toContain("17:05");
  expect((await diagnoseAvailability({...input,treatmentId:"30000000-0000-4000-8000-000000000002"}))[0]).toContain("No pudimos comprobar");
  expect((await diagnoseAvailability({...input,treatmentId:"limpieza-facial-profunda"}))[0]).toContain("Revisá");
});
