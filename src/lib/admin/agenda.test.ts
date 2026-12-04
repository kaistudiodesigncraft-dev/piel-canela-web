import { describe, expect, it } from "vitest";
import {
  adminAgendaHref,
  adminAgendaPageRange,
  getAdminAgendaRange,
  getManualBookingFocusId,
  manualBookingAgendaHref,
  parseAdminAgendaQuery,
} from "./agenda";

describe("admin agenda query", () => {
  it("preserves bounded global search across pagination", () => {
    const parsed = parseAdminAgendaQuery({ agendaSearch: "  Pérez  " });
    expect(parsed.search).toBe("Pérez");
    expect(adminAgendaHref(parsed, { page: 2 })).toContain("agendaSearch=P%C3%A9rez");
    expect(adminAgendaHref(parsed, { page: 2 })).toContain("module=agenda");
    expect(parseAdminAgendaQuery({ agendaSearch: "a".repeat(120) }).search).toHaveLength(100);
  });
  it("defaults to the current Cordoba day", () => {
    expect(parseAdminAgendaQuery({}, new Date("2026-08-24T01:30:00Z"))).toEqual({
      view: "day",
      date: "2026-08-23",
      status: "all",
      page: 1,
    });
  });

  it("rejects invalid filters and pagination", () => {
    expect(parseAdminAgendaQuery({
      agendaView: "month",
      agendaDate: "2026-02-31",
      agendaStatus: "unknown",
      agendaPage: "-3",
    }, new Date("2026-08-23T12:00:00Z"))).toEqual({
      view: "day",
      date: "2026-08-23",
      status: "all",
      page: 1,
    });
  });

  it("builds an exact Cordoba day range", () => {
    const range = getAdminAgendaRange({ view: "day", date: "2026-08-23", status: "all", page: 1 });
    expect(range.startsAt).toBe("2026-08-23T03:00:00.000Z");
    expect(range.endsAt).toBe("2026-08-24T03:00:00.000Z");
    expect(range.previousDate).toBe("2026-08-22");
    expect(range.nextDate).toBe("2026-08-24");
  });

  it("builds a Monday-to-Sunday weekly range", () => {
    const range = getAdminAgendaRange({ view: "week", date: "2026-08-23", status: "confirmed", page: 2 });
    expect(range.startsAt).toBe("2026-08-17T03:00:00.000Z");
    expect(range.endsAt).toBe("2026-08-24T03:00:00.000Z");
    expect(range.previousDate).toBe("2026-08-16");
    expect(range.nextDate).toBe("2026-08-30");
  });

  it("calculates inclusive database ranges and stable links", () => {
    expect(adminAgendaPageRange(3)).toEqual({ from: 50, to: 74 });
    expect(adminAgendaHref(
      { view: "week", date: "2026-08-23", status: "all", page: 2 },
      { page: 1, status: "pending" },
    )).toBe("/admin?agendaView=week&agendaDate=2026-08-23&agendaStatus=pending&agendaPage=1#reservas");
  });

  it("opens the booked day in Córdoba and explicitly targets the saved row", () => {
    const id = "70000000-0000-4000-8000-000000000001";
    const url = new URL(manualBookingAgendaHref("2026-12-12T01:30:00Z", id), "https://example.test");
    const query = Object.fromEntries(url.searchParams);
    expect(query).toMatchObject({ module: "agenda", agendaDate: "2026-12-11", agendaView: "day" });
    expect(getManualBookingFocusId(query)).toBe(id);
    expect(url.hash).toBe("#reservas");
    expect(getManualBookingFocusId({ manualBookingSaved: "1", manualBookingId: "not-a-booking" })).toBeNull();
    expect(getManualBookingFocusId({ manualBookingId: id })).toBeNull();
    expect(manualBookingAgendaHref("2026-12-12T01:30:00Z")).toBe("/admin?module=agenda&agendaView=day&agendaDate=2026-12-11&manualBookingError=unverified#reservas");
  });
});
