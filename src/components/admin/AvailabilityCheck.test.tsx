import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AvailabilityCheck } from "./AvailabilityCheck";
import { diagnoseAvailability } from "@/app/admin/diagnose-availability";

vi.mock("@/app/admin/diagnose-availability",()=>({ diagnoseAvailability:vi.fn() }));

it("consulta solo al pedirlo, limpia datos anteriores y anuncia errores",async ()=>{
  vi.mocked(diagnoseAvailability).mockResolvedValueOnce(["Faltan 15 min"]).mockRejectedValueOnce(new Error("offline"));
  render(<AvailabilityCheck treatments={[{id:"id",name:"Facial"}]} />);
  const date=screen.getByLabelText("Fecha a consultar");
  fireEvent.change(screen.getByRole("combobox"),{target:{value:"id"}});
  fireEvent.change(date,{target:{value:"2026-12-22"}});
  expect(diagnoseAvailability).not.toHaveBeenCalled();
  const submit=screen.getByRole("button",{name:"Consultar disponibilidad"});
  fireEvent.click(submit);
  expect(await screen.findByText("Faltan 15 min")).toBeInTheDocument();
  fireEvent.change(date,{target:{value:"2026-12-29"}});
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  fireEvent.click(submit);
  expect(await screen.findByText(/Revisá tu conexión/)).toBeInTheDocument();
});
