import { describe, expect, it } from "vitest";
import { explainDay, type DaySchedule } from "./availability-diagnosis";

const day: DaySchedule = {
  windows: [[1020,1200]], blocks: [], duration:70, buffer:5, step:15, earliest:0,
  staff:[{name:"Profesional", windows:null, blocks:[], busy:[[1080,1145]]}],
};
const explain = (changes: Partial<DaySchedule> = {}) => explainDay({...day,...changes}).join(" ");

describe("diagnóstico de la agenda",()=>{
  it("explica el martes 22 sin sumar espacios separados",()=>{
    expect(explain()).toContain("17:00–18:00 (60 min), 19:05–20:00 (55 min)");
    expect(explain()).toContain("Faltan 15 min");
    expect(explain({duration:60})).toContain("Faltan 5 min");
    expect(explain({duration:30})).toContain("17:00, 17:15, 19:15");
  });
  it("respeta el borde del turno y las aperturas puntuales",()=>{
    expect(explain({windows:[[1005,1080],[1020,1200],[1155,1230]]})).toContain("16:45, 19:15");
  });
  it("no confunde un bloqueo, la falta de horario o la anticipación con reservas",()=>{
    expect(explain({blocks:[[1020,1200]]})).toContain("Bloqueos de la especialidad");
    expect(explain({staff:[]})).toContain("No hay profesionales");
    expect(explain({windows:[]})).toContain("no tiene horario");
    expect(explain({earliest:1440})).toContain("Ya pasó");
  });
  it("distingue hora de inicio, horario individual y otra profesional libre",()=>{
    expect(explain({duration:50,earliest:1080})).toContain("cada 15 min");
    expect(explain({staff:[...day.staff,{name:"Otra",windows:[[1020,1110]],busy:[],blocks:[[1020,1035]]}]})).toContain("Otra: Inicios posibles: 17:15.");
    expect(explain({staff:[{name:"Otra",windows:[],busy:[],blocks:[]}]})).toContain("no coincide");
  });
});
