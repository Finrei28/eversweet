import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("~/server/db", () => ({ db: { offer: { findMany } } }));

import {
  type AppComboCandidate,
  type AppOfferCandidate,
  getAppOffer,
  pickAppOffer,
} from "./appOffer";

const NOW = new Date("2026-11-21T03:00:00.000Z");

const bowl = (name: string, fields: Record<string, unknown> = {}) => ({
  id: name.toLowerCase().replace(/\W+/g, "-"),
  name,
  imagePath: `https://res.cloudinary.com/dlqjgl6ju/image/upload/${name.replace(/\W+/g, "")}.jpg`,
  isAvailableForPurchase: true,
  ...fields,
});

const SAGO_BOWLS = [
  bowl("Coconut Milk Sago"),
  bowl("Durian Sago with Milk Pudding"),
  bowl("Mango Pomelo Sago"),
  bowl("Red Bean Sago"),
];

/**
 * The offer as production holds it (2026-11-21): 50% off the Sago Series for new users,
 * one bowl, leaving out the Durian Sago, no end date. Dates as strings, as they come out
 * of the Next data cache.
 */
const candidate = (
  fields: Partial<AppOfferCandidate> = {},
): AppOfferCandidate => ({
  id: "sago-offer",
  image: null,
  isActive: true,
  startsAt: null,
  endsAt: null,
  archivedAt: null,
  audience: "NEW_USERS",
  itemPriceInCents: null,
  discountAmount: 50,
  limit: 1,
  renewsWeekly: false,
  excludedDessertIds: ["durian-sago-with-milk-pudding"],
  requirementCount: 0,
  category: { name: "Sago Series", desserts: SAGO_BOWLS },
  ...fields,
});

describe("the offer the pop-up advertises", () => {
  it("is the running sago offer, as the app will price it", () => {
    expect(pickAppOffer([candidate()], NOW)).toEqual({
      kind: "percent",
      id: "sago-offer",
      discountPercent: 50,
      audience: "NEW_USERS",
      limit: 1,
      renewsWeekly: false,
      endsAt: null,
      imageUrl: SAGO_BOWLS[2]!.imagePath,
    });
  });

  // The browser holds the offer while it waits for a quiet moment, which can be hours in a
  // tab left open; it needs the end to refuse to open, or to close, once that has passed.
  it("tells the browser when the offer ends", () => {
    expect(
      pickAppOffer([candidate({ endsAt: "2026-11-30T10:59:59.999Z" })], NOW)
        ?.endsAt,
    ).toBe("2026-11-30T10:59:59.999Z");
  });

  it("is nothing when there is no offer", () => {
    expect(pickAppOffer([], NOW)).toBeNull();
  });

  // The whole point of reading the row: an ended or switched-off deal is never advertised.
  it("is nothing once the offer is paused", () => {
    expect(pickAppOffer([candidate({ isActive: false })], NOW)).toBeNull();
  });

  it("is nothing once the offer is archived", () => {
    expect(
      pickAppOffer(
        [candidate({ archivedAt: "2026-11-20T00:00:00.000Z" })],
        NOW,
      ),
    ).toBeNull();
  });

  it("is nothing before the offer starts", () => {
    expect(
      pickAppOffer([candidate({ startsAt: "2026-11-21T03:00:00.001Z" })], NOW),
    ).toBeNull();
    expect(
      pickAppOffer([candidate({ startsAt: "2026-11-21T03:00:00.000Z" })], NOW),
    ).not.toBeNull();
  });

  it("is nothing after the offer's last day, and still something during it", () => {
    expect(
      pickAppOffer([candidate({ endsAt: "2026-11-21T02:59:59.999Z" })], NOW),
    ).toBeNull();
    // Inclusive, like both apps: live at the instant it ends.
    expect(
      pickAppOffer([candidate({ endsAt: "2026-11-21T03:00:00.000Z" })], NOW),
    ).not.toBeNull();
  });

  it("is only ever a sago offer", () => {
    expect(
      pickAppOffer(
        [
          candidate({
            category: { name: "Drink Series", desserts: SAGO_BOWLS },
          }),
        ],
        NOW,
      ),
    ).toBeNull();
    expect(pickAppOffer([candidate({ category: null })], NOW)).toBeNull();
    expect(
      pickAppOffer(
        [candidate({ category: { name: "sago", desserts: SAGO_BOWLS } })],
        NOW,
      ),
    ).not.toBeNull();
  });

  // The words are "X% off": a fixed price or a buy-four-get-one would need others.
  it("is only an offer of a percentage off", () => {
    expect(
      pickAppOffer(
        [candidate({ discountAmount: null, itemPriceInCents: 500 })],
        NOW,
      ),
    ).toBeNull();
  });

  it("is never an offer with requirements to unlock it", () => {
    expect(pickAppOffer([candidate({ requirementCount: 1 })], NOW)).toBeNull();
  });

  it("is nothing when every bowl it covers is left out or off the menu", () => {
    expect(
      pickAppOffer(
        [candidate({ excludedDessertIds: SAGO_BOWLS.map((b) => b.id) })],
        NOW,
      ),
    ).toBeNull();
    expect(
      pickAppOffer(
        [
          candidate({
            excludedDessertIds: [],
            category: {
              name: "Sago Series",
              desserts: SAGO_BOWLS.map((b) => ({
                ...b,
                isAvailableForPurchase: false,
              })),
            },
          }),
        ],
        NOW,
      ),
    ).toBeNull();
  });

  it("takes the biggest discount when more than one is running", () => {
    const picked = pickAppOffer(
      [
        candidate({ id: "thirty", discountAmount: 30 }),
        candidate({ id: "fifty", discountAmount: 50 }),
        candidate({ id: "ended", discountAmount: 70, isActive: false }),
      ],
      NOW,
    );
    expect(picked?.id).toBe("fifty");
  });

  describe("its picture", () => {
    it("is the offer's own image when /admin/offers has one", () => {
      const image =
        "https://res.cloudinary.com/dlqjgl6ju/image/upload/products/offer.jpg";
      expect(pickAppOffer([candidate({ image })], NOW)?.imageUrl).toBe(image);
    });

    it("is otherwise the Mango Pomelo Sago", () => {
      expect(pickAppOffer([candidate()], NOW)?.imageUrl).toBe(
        SAGO_BOWLS[2]!.imagePath,
      );
    });

    it("is never a bowl the offer leaves out", () => {
      const picked = pickAppOffer(
        [
          candidate({
            excludedDessertIds: [
              "mango-pomelo-sago",
              "durian-sago-with-milk-pudding",
            ],
          }),
        ],
        NOW,
      );
      expect(picked?.imageUrl).toBe(SAGO_BOWLS[0]!.imagePath);
    });

    it("is never a bowl off the menu", () => {
      const desserts = SAGO_BOWLS.map((b) =>
        b.name === "Mango Pomelo Sago" || b.name === "Coconut Milk Sago"
          ? { ...b, isAvailableForPurchase: false }
          : b,
      );
      const picked = pickAppOffer(
        [candidate({ category: { name: "Sago Series", desserts } })],
        NOW,
      );
      expect(picked?.imageUrl).toBe(SAGO_BOWLS[3]!.imagePath);
    });
  });
});

const MOCHI_BOWLS = [
  { ...bowl("Black Sesame Bowl"), priceInCents: 999 },
  { ...bowl("Taro Bowl"), priceInCents: 999 },
];
const GRASS_JELLY = [{ ...bowl("Grass Jelly #1"), priceInCents: 1399 }];
const PRICED_SAGO = SAGO_BOWLS.map((b) => ({
  ...b,
  priceInCents: b.name.startsWith("Durian") ? 1899 : 1199,
}));

const series = (
  id: string,
  name: string,
  chineseName: string,
  sortOrder: number,
  desserts: typeof PRICED_SAGO,
) => ({ id, name, chineseName, sortOrder, desserts });
const MOCHI = series("mochi", "Mochi Series", "麻薯系列", 1, MOCHI_BOWLS);
const SAGO = series("sago", "Sago Series", "西米露系列", 2, PRICED_SAGO);
const JELLY = series("jelly", "Grass Jelly", "烧仙草系列", 3, GRASS_JELLY);

/** Two bowls of one series for the price of the cheapest, as the Christmas combos are. */
const pair = (
  category: ReturnType<typeof series>,
  fields: Partial<AppComboCandidate> = {},
): AppComboCandidate => ({
  id: `two-${category.id}`,
  image: null,
  isActive: true,
  startsAt: null,
  endsAt: "2026-12-24T10:59:59.999Z",
  archivedAt: null,
  audience: "EVERYONE",
  comboPriceInCents: Math.min(...category.desserts.map((d) => d.priceInCents)),
  limit: 1,
  renewsWeekly: false,
  requirementCount: 0,
  slots: [0, 1].map(() => ({
    dessertId: null,
    excludedDessertIds: [],
    category,
  })),
  ...fields,
});

const CHRISTMAS = [pair(SAGO), pair(JELLY), pair(MOCHI)];

describe("a buy-one-get-one-free combo", () => {
  it("is advertised as one offer naming every series, in menu order", () => {
    expect(pickAppOffer([], NOW, CHRISTMAS)).toEqual({
      kind: "pairs",
      id: "two-jelly+two-mochi+two-sago",
      series: [
        { en: "mochi", zh: "麻薯", selected: false },
        { en: "sago", zh: "西米露", selected: false },
        { en: "grass jelly", zh: "烧仙草", selected: false },
      ],
      priced: [],
      audience: "EVERYONE",
      limit: 1,
      renewsWeekly: false,
      endsAt: "2026-12-24T10:59:59.999Z",
      imageUrl: PRICED_SAGO[2]!.imagePath,
    });
  });

  /**
   * The owner's sago pair (2026-12-14): $12 for any two, since pricing it at the cheapest
   * bowl ($8.99) would give two $11.99 bowls away for less than one. That is a saving on
   * every pair but not "the price of one" for the cheaper bowls, so it is its own deal.
   */
  it("advertises a pair dearer than one bowl as its own price", () => {
    const sagoForTwelve = pair(SAGO, { comboPriceInCents: 1200 });
    const offer = pickAppOffer([], NOW, [
      pair(MOCHI),
      sagoForTwelve,
      pair(JELLY),
    ]);
    expect(offer).toMatchObject({
      kind: "pairs",
      series: [
        { en: "mochi", zh: "麻薯", selected: false },
        { en: "grass jelly", zh: "烧仙草", selected: false },
      ],
      priced: [
        { en: "sago", zh: "西米露", priceInCents: 1200, selected: false },
      ],
    });
    expect(offer?.id).toBe("two-jelly+two-mochi+two-sago");
    // Pictured by a free series, not the sago its headline does not cover.
    expect(offer?.imageUrl).toBe(MOCHI_BOWLS[0]!.imagePath);
  });

  it("says a priced pair leaves bowls out", () => {
    const withoutDurian = pair(SAGO, {
      comboPriceInCents: 1200,
      slots: [0, 1].map(() => ({
        dessertId: null,
        excludedDessertIds: ["durian-sago-with-milk-pudding"],
        category: SAGO,
      })),
    });
    const offer = pickAppOffer([], NOW, [withoutDurian]);
    expect(offer?.kind === "pairs" && offer.priced).toEqual([
      { en: "sago", zh: "西米露", priceInCents: 1200, selected: true },
    ]);
  });

  it("replaces the sago offer while it runs", () => {
    expect(pickAppOffer([candidate()], NOW, CHRISTMAS)?.kind).toBe("pairs");
    expect(pickAppOffer([candidate()], NOW, [])?.kind).toBe("percent");
  });

  it("ends when the first of them ends", () => {
    const offer = pickAppOffer([], NOW, [
      pair(MOCHI, { endsAt: "2026-12-31T10:59:59.999Z" }),
      pair(SAGO),
    ]);
    expect(offer?.endsAt).toBe("2026-12-24T10:59:59.999Z");
  });

  it("leaves out a combo that is not running", () => {
    const offer = pickAppOffer([], NOW, [
      pair(MOCHI),
      pair(SAGO, { isActive: false }),
      pair(JELLY, { endsAt: "2026-11-20T10:59:59.999Z" }),
    ]);
    expect(offer?.kind === "pairs" && offer.series).toEqual([
      { en: "mochi", zh: "麻薯", selected: false },
    ]);
  });

  // "Buy one, get one free" is only true if two bowls never cost more than one.
  // "For the price of one" only where two bowls never cost more than one.
  it("is free only where the pair costs no more than the cheapest bowl it lets you pick", () => {
    const sago = (fields: Partial<AppComboCandidate>) =>
      pickAppOffer([], NOW, [pair(SAGO, fields)]);
    expect(sago({ comboPriceInCents: 1300 })).toMatchObject({
      series: [],
      priced: [{ en: "sago", priceInCents: 1300 }],
    });
    // Leaving the cheaper bowls out makes the price true again.
    expect(
      sago({
        comboPriceInCents: 1899,
        slots: [0, 1].map(() => ({
          dessertId: null,
          excludedDessertIds: PRICED_SAGO.filter(
            (b) => !b.name.startsWith("Durian"),
          ).map((b) => b.id),
          category: SAGO,
        })),
      }),
    ).toMatchObject({
      series: [{ en: "sago", selected: true }],
      priced: [],
    });
  });

  // Two bowls for as much as two cost is no deal at all.
  it("is nothing when the pair saves nothing on the cheapest two", () => {
    expect(
      pickAppOffer([], NOW, [pair(MOCHI, { comboPriceInCents: 1998 })]),
    ).toBeNull();
  });

  it("is only two bowls of one series", () => {
    const mixed = pair(MOCHI, {
      slots: [MOCHI, SAGO].map((category) => ({
        dessertId: null,
        excludedDessertIds: [],
        category,
      })),
    });
    const three = pair(MOCHI, {
      slots: [...pair(MOCHI).slots, pair(MOCHI).slots[0]!],
    });
    const oneDessert = pair(MOCHI, {
      slots: [
        { dessertId: "taro-bowl", excludedDessertIds: [], category: null },
        { dessertId: "taro-bowl", excludedDessertIds: [], category: null },
      ],
    });
    expect(pickAppOffer([], NOW, [mixed, three, oneDessert])).toBeNull();
  });

  it("is never one with requirements to unlock it", () => {
    expect(
      pickAppOffer([], NOW, [pair(MOCHI, { requirementCount: 1 })]),
    ).toBeNull();
  });

  it("is nothing when every bowl is off the menu", () => {
    const soldOut = {
      ...MOCHI,
      desserts: MOCHI_BOWLS.map((b) => ({
        ...b,
        isAvailableForPurchase: false,
      })),
    };
    expect(pickAppOffer([], NOW, [pair(soldOut)])).toBeNull();
  });

  // Worded once, so the combos it names must share who they are for and how often.
  it("names only the combos with the same terms as the most of them", () => {
    const offer = pickAppOffer([], NOW, [
      pair(MOCHI),
      pair(SAGO),
      pair(JELLY, { audience: "MEMBERS" }),
    ]);
    expect(offer?.audience).toBe("EVERYONE");
    expect(offer?.kind === "pairs" && offer.series.map((s) => s.en)).toEqual([
      "mochi",
      "sago",
    ]);
  });

  it("is pictured by a combo's own image when it has one", () => {
    const image =
      "https://res.cloudinary.com/dlqjgl6ju/image/upload/products/bogo.jpg";
    expect(
      pickAppOffer([], NOW, [pair(MOCHI), pair(JELLY, { image })])?.imageUrl,
    ).toBe(image);
    expect(pickAppOffer([], NOW, [pair(JELLY)])?.imageUrl).toBe(
      GRASS_JELLY[0]!.imagePath,
    );
  });
});

describe("getAppOffer", () => {
  const row = (fields: Record<string, unknown> = {}) => ({
    id: "sago-offer",
    image: null,
    isActive: true,
    startsAt: null as Date | null,
    endsAt: null as Date | null,
    archivedAt: null as Date | null,
    audience: "NEW_USERS",
    itemPriceInCents: null,
    discountAmount: 50,
    limit: 1,
    renewsWeekly: false,
    excludedDessertIds: ["durian-sago-with-milk-pudding"],
    _count: { requirements: 0 },
    category: { name: "Sago Series", desserts: SAGO_BOWLS },
    ...fields,
  });

  /** The combos' read answers with these; the single offers' read with `findMany`'s. */
  let combos: unknown[] = [];
  const answer = (singles: unknown[]) =>
    findMany.mockImplementation((query: { where: Record<string, unknown> }) =>
      Promise.resolve("comboPriceInCents" in query.where ? combos : singles),
    );
  beforeEach(() => {
    findMany.mockReset();
    combos = [];
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("reads the live offer", async () => {
    answer([row()]);

    await expect(getAppOffer(NOW)).resolves.toMatchObject({
      id: "sago-offer",
      discountPercent: 50,
    });
  });

  // The dates leave the data cache as strings; an end date must still end the offer.
  it("ends the offer on its end date, through the cache", async () => {
    answer([row({ endsAt: new Date("2026-11-20T10:59:59.999Z") })]);

    await expect(getAppOffer(NOW)).resolves.toBeNull();
  });

  it("decides against the time of the request, not of the cached read", async () => {
    answer([row({ endsAt: new Date("2026-11-21T10:59:59.999Z") })]);

    await expect(getAppOffer(NOW)).resolves.not.toBeNull();
    await expect(
      getAppOffer(new Date("2026-11-21T11:00:00.000Z")),
    ).resolves.toBeNull();
  });

  // This is the website's first read of Offer: name every column, so a column the order
  // server's schema adds later cannot break the read here.
  it("names the columns it reads", async () => {
    answer([]);
    await getAppOffer(NOW);

    expect(findMany).toHaveBeenCalledTimes(2);
    for (const [query] of findMany.mock.calls as [Record<string, unknown>][]) {
      expect(query.select).toBeDefined();
      expect(query).not.toHaveProperty("include");
    }
  });

  it("reads the running combos, through the cache", async () => {
    combos = [
      {
        id: "two-mochi",
        image: null,
        isActive: true,
        startsAt: null,
        endsAt: new Date("2026-12-24T10:59:59.999Z"),
        archivedAt: null,
        audience: "EVERYONE",
        comboPriceInCents: 999,
        limit: 1,
        renewsWeekly: false,
        _count: { requirements: 0 },
        comboSlots: [0, 1].map(() => ({
          dessertId: null,
          excludedDessertIds: [],
          category: MOCHI,
        })),
      },
    ];
    answer([row()]);

    await expect(getAppOffer(NOW)).resolves.toMatchObject({
      kind: "pairs",
      id: "two-mochi",
      endsAt: "2026-12-24T10:59:59.999Z",
    });
    await expect(
      getAppOffer(new Date("2026-12-24T11:00:00.000Z")),
    ).resolves.toMatchObject({ kind: "percent" });
  });

  it("shows nothing when the read fails", async () => {
    findMany.mockRejectedValue(new Error("connection refused"));

    await expect(getAppOffer(NOW)).resolves.toBeNull();
  });
});
