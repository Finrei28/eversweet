/**
 * The website's first read of `Offer`, against a real Postgres: the query the app-offer
 * pop-up makes, with its explicit select, read back through the same rules the unit suite
 * pins.
 *
 * Skips when TEST_DATABASE_URL is unset; see `src/test/db.ts`.
 */
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// No Next request scope in a test, so no data cache either: read straight through.
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));

import { db } from "~/server/db";
import { describeIfDb, resetDatabase } from "~/test/db";

import { getAppOffer } from "./appOffer";

/** The Sago Series as production has it, in brief: the Durian Sago is the one left out. */
const seedSago = async () => {
  const category = await db.category.create({
    data: { name: "Sago Series", chineseName: "西米露系列" },
  });
  const bowl = (name: string, chineseName: string) =>
    db.dessert.create({
      data: {
        name,
        chineseName,
        priceInCents: 1199,
        imagePath: `https://res.cloudinary.com/dlqjgl6ju/image/upload/${name.replace(/\W+/g, "")}.jpg`,
        imagePublicId: `products/${name}`,
        isAvailableForPurchase: true,
        categoryId: category.id,
      },
    });
  const durian = await bowl("Durian Sago with Milk Pudding", "榴莲河粉西米露");
  const mango = await bowl("Mango Pomelo Sago", "杨枝甘露");
  await bowl("Red Bean Sago", "红豆西米露");
  return { category, durian, mango };
};

describeIfDb("getAppOffer", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("reads the running sago offer, as the app will price it", async () => {
    const { category, durian, mango } = await seedSago();
    const offer = await db.offer.create({
      data: {
        name: "50% off sago bowls for new users",
        audience: "NEW_USERS",
        categoryId: category.id,
        excludedDessertIds: [durian.id],
        discountAmount: 50,
        limit: 1,
      },
    });

    await expect(getAppOffer()).resolves.toEqual({
      kind: "percent",
      id: offer.id,
      discountPercent: 50,
      audience: "NEW_USERS",
      limit: 1,
      renewsWeekly: false,
      endsAt: null,
      imageUrl: mango.imagePath,
    });
  });

  it("finds nothing once the offer is archived or past its last day", async () => {
    const { category } = await seedSago();
    await db.offer.create({
      data: {
        name: "Archived",
        audience: "EVERYONE",
        categoryId: category.id,
        discountAmount: 50,
        archivedAt: new Date(),
      },
    });
    await db.offer.create({
      data: {
        name: "Ended",
        audience: "EVERYONE",
        categoryId: category.id,
        discountAmount: 50,
        endsAt: new Date(Date.now() - 1000),
      },
    });

    await expect(getAppOffer()).resolves.toBeNull();
  });

  it("passes over an offer that must be unlocked first", async () => {
    const { category, mango } = await seedSago();
    await db.offer.create({
      data: {
        name: "Buy two, get one half price",
        audience: "EVERYONE",
        categoryId: category.id,
        discountAmount: 50,
        requirements: { create: { dessertId: mango.id, quantity: 2 } },
      },
    });

    await expect(getAppOffer()).resolves.toBeNull();
  });

  /**
   * Two $11.99 sago bowls for $16 is a saving, but not "the price of one", so the pop-up
   * says it at its own price rather than overstate it.
   */
  it("says a pair dearer than one bowl at its own price", async () => {
    const { category } = await seedSago();
    await db.offer.create({
      data: {
        name: "Two sago bowls for $16",
        audience: "EVERYONE",
        comboPriceInCents: 1600,
        comboSlots: {
          create: [
            { position: 0, categoryId: category.id },
            { position: 1, categoryId: category.id },
          ],
        },
      },
    });

    await expect(getAppOffer()).resolves.toMatchObject({
      kind: "pairs",
      series: [],
      priced: [
        { en: "sago", zh: "西米露", priceInCents: 1600, selected: false },
      ],
    });
  });

  it("reads a buy-one-get-one-free combo, with its series and end", async () => {
    const { category } = await seedSago();
    const endsAt = new Date("2099-12-24T10:59:59.999Z");
    await db.offer.create({
      data: {
        name: "Two sago bowls for the price of one",
        audience: "EVERYONE",
        comboPriceInCents: 1199,
        endsAt,
        comboSlots: {
          create: [
            { position: 0, categoryId: category.id },
            { position: 1, categoryId: category.id },
          ],
        },
      },
    });

    await expect(getAppOffer()).resolves.toMatchObject({
      kind: "pairs",
      series: [{ en: "sago", zh: "西米露", selected: false }],
      audience: "EVERYONE",
      endsAt: endsAt.toISOString(),
    });
  });
});
