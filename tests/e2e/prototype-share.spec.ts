import { expect, test } from "@playwright/test";

const frame = { id: "home", type: "frame", x1: 0, y1: 0, x2: 320, y2: 480, width: 320, height: 480, zIndex: 1 };
const button = {
  ...frame, id: "next", type: "rectangle", name: "Continue", parentId: "home",
  x1: 20, y1: 20, x2: 110, y2: 65, width: 90, height: 45, zIndex: 5,
  prototypeInteractions: [{ id: "to-done", trigger: "click", action: "navigate", destinationId: "done" }],
};
const prototype = {
  boardId: "board", title: "Checkout", startShapeId: "home", deviceFrame: "phone",
  document: { nodes: {
    home: frame, next: button,
    background: { ...button, ...frame, type: "rectangle", id: "background", parentId: "home", name: "Background", zIndex: 2,
      prototypeInteractions: [{ id: "cancel", trigger: "click", action: "back" }] },
    label: { ...button, id: "label", type: "text", text: "Next screen", zIndex: 6, prototypeInteractions: [] },
    hidden: { ...button, id: "hidden", hidden: true, name: "Draft hotspot", zIndex: 7 },
    done: { ...frame, id: "done" },
    back: { ...button, id: "back", parentId: "done", name: "Return", prototypeInteractions: [{ id: "return", trigger: "click", action: "back" }] },
  } },
};

test("a shared phone prototype fits its device and preserves the clickable layer order", async ({ page }) => {
  await page.route("**/api/platform", (route) => route.fulfill({ json: { prototype } }));
  await page.goto("/?prototype=local-checkout");
  const next = page.getByRole("button", { name: "Continue" });
  await expect(next).toBeVisible();
  await expect(page.getByRole("button", { name: "Draft hotspot" })).toHaveCount(0);
  const sizes = await next.evaluate((element) => {
    const stage = element.parentElement!;
    return { stage: stage.clientWidth, device: stage.parentElement!.clientWidth };
  });
  expect.soft(sizes.stage).toBeLessThanOrEqual(sizes.device);
  await next.click({ timeout: 3500 });
  await page.getByRole("button", { name: "Return" }).click();
  await expect(next).toBeVisible();
});

test("guests see a rejected prototype password, can retry, and are prompted again on reload", async ({ page }) => {
  await page.route("**/api/platform", (route) => {
    const { password } = route.request().postDataJSON();
    return password === "correct"
      ? route.fulfill({ json: { prototype } })
      : route.fulfill({ status: 403, json: { error: "Prototype password is incorrect." } });
  });
  await page.goto("/?prototype=protected-checkout");
  const password = page.getByLabel("Prototype password");
  await password.fill("wrong");
  await page.getByRole("button", { name: "Open prototype" }).click();
  await expect(page.getByRole("alert")).toHaveText("Prototype password is incorrect.");
  await password.fill("correct");
  await password.press("Enter");
  await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();
  await page.reload();
  await expect(password).toBeVisible();
});
