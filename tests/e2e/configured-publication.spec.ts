import { expect, test } from "@playwright/test";

const localPreview = process.env.PLAYWRIGHT_BASE_URL === "http://127.0.0.1:3227";
const email = process.env.E2E_PUBLICATION_EMAIL;
const password = process.env.E2E_PUBLICATION_PASSWORD;
const fixtureId = "4e000000-0000-4000-8000-000000000004";

test.use({ bypassCSP: true }); // Next development hydration only; the deployed CSP is unchanged.
test("configured publication: draft preview to selecting a time", async ({ page }, testInfo) => {
  test.skip(!localPreview || !email || !password || testInfo.project.name !== "desktop-chrome",
    "Requires the dedicated local preview and its disposable draft and credentials.");
  if (!email || !password) return;
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("piel-canela-cookie-consent", "essential");
  });
  await page.goto("/admin/login");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/admin(?:\?|$)/, { timeout: 30_000 });

  const edit = `/admin/catalogo/${fixtureId}`;
  const preview = `${edit}/preview`;
  const combo = page.getByRole("radio", { name: /Combo facial QA/ });
  await page.goto(preview);
  await expect(page.getByText("Todavía no visible en el catálogo público")).toBeVisible();
  await combo.check();
  const draftSummary = page.getByRole("complementary", { name: "Resumen de tu elección" });
  await expect(draftSummary).toContainText(/75\.000/);
  await expect(draftSummary).toContainText("35 minutos");
  await expect(draftSummary.getByRole("button", { name: /sin reservar/ })).toBeDisabled();

  await page.goto(edit);
  await page.getByRole("button", { name: "Publicar tratamiento" }).click();
  await expect(page.getByText("El tratamiento está publicado.")).toBeVisible();
  await page.goto(preview);
  await expect(page.getByText("Tratamiento publicado", { exact: true })).toBeVisible();
  await combo.check();
  await page.getByRole("link", { name: "Elegir fecha y horario" }).click();
  await expect(page.getByRole("heading", { name: /Elegí cuándo querés venir/i })).toBeVisible();
  const bookingSummary = page.getByRole("complementary", { name: /Resumen del tratamiento/i });
  await expect(bookingSummary).toContainText(/75\.000/);
  await expect(bookingSummary).toContainText("35 minutos");
  const time = page.locator(".time-choice-grid .time-choice").first();
  await expect(time).toBeVisible({ timeout: 30_000 });
  await time.click();
  await expect(time).toHaveAttribute("aria-checked", "true");
  // Stop before entering any contact details or creating a booking.
});
