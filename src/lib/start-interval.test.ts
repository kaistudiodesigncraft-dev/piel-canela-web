import { describe, expect, it } from "vitest";
import { availableStarts, isStartInterval } from "./start-interval";

describe("frecuencia de inicio", () => {
  it("admite sólo los 24 pasos enteros de cinco a 120 minutos", () => {
    for (const n of [0,-5,1,7,12.5,125,Infinity,NaN,null,"5",undefined]) {
      expect(isStartInterval(n)).toBe(false);
    }
    for (let step=5;step<=120;step+=5) expect(isStartInterval(step)).toBe(true);
    expect(availableStarts([[600,660]],[[600,660]],15,0)).toEqual([]);
  });

  it("aprovecha 10:05 a 10:35 sin mover la apertura, acortar ni sumar huecos", () => {
    const slots = (step:number, occupied=30) => availableStarts(
      [[600,690]], [[605,635],[660,680]], occupied, step,
    );
    expect(slots(5)).toEqual([605]);
    expect(slots(10)).toEqual([]);
    expect(slots(15)).toEqual([]);
    expect(slots(5,35)).toEqual([]);
  });

  it("respeta ventanas superpuestas y conserva los pasos históricos en todas las franjas", () => {
    const windows: [number,number][] = [[522,755],[600,750],[1005,1200],[1020,1200]];
    const free: [number,number][] = [[540,600],[615,735],[1020,1080],[1145,1200]];
    for(let step=5;step<=120;step+=5) {
      for (const minutes of [5,20,35,50,55,60,65,75,80,125,240]) {
        const expected = new Set<number>();
        for (const [a,b] of windows) {
          for (let start=a;start+minutes<=b;start+=step) {
            if (free.some(([x,y])=>x<=start && start+minutes<=y)) expected.add(start);
          }
        }
        expect(availableStarts(windows,free,minutes,step)).toEqual([...expected].sort((a,b)=>a-b));
      }
    }
  });
});
