import { describe, expect, it } from "vitest";
import { adminOnlyResponse } from "./api";

describe("acciones de administración del taller", () => {
  it("el administrador puede continuar", () => {
    expect(adminOnlyResponse({ role: "admin" })).toBeNull();
  });
  for (const role of ["technician", "Admin", "ADMIN", "admin ", "", "owner"]) {
    it(`el rol ${JSON.stringify(role)} recibe 403 con una explicación`, async () => {
      const response = adminOnlyResponse({ role });
      expect(response?.status).toBe(403);
      expect((await response!.json()).error).toMatch(/administrador/);
    });
  }
});
