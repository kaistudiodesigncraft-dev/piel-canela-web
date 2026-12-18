import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { IntervalSettingsAdmin } from "./IntervalSettingsAdmin";
import { saveIntervalSettings } from "@/app/admin/configuracion/interval-actions";
import { intervalChange, intervalForDisplay, intervalLabel } from "@/lib/admin/interval-settings";

vi.mock("@/app/admin/configuracion/interval-actions", () => ({ saveIntervalSettings:vi.fn() }));
const assigned = {id:"40000000-0000-4000-8000-000000000001", name:"Tratamiento de prueba", minutes:15};
const initial = {enabled:true, allowed:[5,15,30], suggested:30, override:null, used:[15], assignments:[assigned], version:"a".repeat(32)};

it("muestra la asignación por UUID, no la sugerencia, sin reemplazar el valor base", () => {
  const row = {id:assigned.id, start_interval_minutes:60};
  expect(intervalForDisplay(initial)(row)).toBe(15);
  expect(intervalForDisplay(initial)({...row,id:"otro"})).toBe(60);
  expect(intervalForDisplay({...initial, enabled:false})(row)).toBe(60);
  expect(intervalForDisplay(undefined)(row)).toBe(60);
  expect(intervalLabel(intervalForDisplay(null)(row))).toBe("Intervalo sin verificar");
  expect(row.start_interval_minutes).toBe(60);
});

it("protege los intervalos usados y permite agregar otro por teclado", async () => {
  const user = userEvent.setup();
  render(<IntervalSettingsAdmin initial={initial}/>);
  expect(screen.getByRole("checkbox",{name:/15 min/})).toBeDisabled();
  await user.click(screen.getByText("Ver tratamientos con intervalos personalizados"));
  expect(screen.getByRole("link",{name:assigned.name})).toHaveAttribute("href", "/admin/catalogo/"+assigned.id);
  expect(screen.getByRole("checkbox",{name:/30 min/})).toBeDisabled();
  await user.selectOptions(screen.getByLabelText(/Agregar otro intervalo/),"25");
  await user.selectOptions(screen.getByLabelText(/Sugerencia para tratamientos/),"25");
  expect(screen.getByText(/09:00, 09:25, 09:50/)).toBeVisible();
  vi.mocked(saveIntervalSettings).mockResolvedValueOnce({error:"La configuración cambió."});
  await user.click(screen.getByRole("button",{name:"Guardar intervalos"}));
  expect(saveIntervalSettings).toHaveBeenCalledWith({enabled:true,allowed:[5,15,25,30],suggested:25,version:initial.version});
  expect(await screen.findByRole("alert")).toHaveTextContent("La configuración cambió.");
});
it("no confirma un guardado si se corta la conexión", async () => {
  const user = userEvent.setup();
  render(<IntervalSettingsAdmin initial={initial}/>);
  await user.click(screen.getByRole("checkbox",{name:"5 min"}));
  vi.mocked(saveIntervalSettings).mockRejectedValueOnce(new Error("offline"));
  await user.click(screen.getByRole("button",{name:"Guardar intervalos"}));
  expect(await screen.findByRole("alert")).toHaveTextContent("Verificá la conexión");
  expect(screen.queryByText("Intervalos guardados.")).not.toBeInTheDocument();
});
it("exige confirmación antes de pausar asignaciones",async()=>{
  render(<IntervalSettingsAdmin initial={initial}/>);
  await userEvent.setup().click(screen.getByRole("checkbox",{name:/Permitir intervalos/}));
  expect(screen.getByRole("checkbox",{name:/se pausarán/})).toBeRequired();
});
it("valida la lista y la sugerencia antes de enviar",()=>{
  const base = {enabled:true,version:initial.version,suggested:30};
  for (const allowed of [[],[7,30],[30,30],[5,10],[0,30],[30,125]]) {
    expect(intervalChange.safeParse({...base,allowed}).success).toBe(false);
  }
  expect(intervalChange.safeParse({...base,allowed:[5,30,120]}).success).toBe(true);
});
