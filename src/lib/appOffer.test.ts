import { beforeEach, describe, expect, it, vi } from "vitest";

type AppOfferModule = typeof import("./appOffer");

/**
 * Each test gets a fresh module: the session rule keeps a page-load memory at module scope,
 * for a browser that refuses storage, and one test's visit must not leak into the next.
 */
let mod: AppOfferModule;
beforeEach(async () => {
  vi.resetModules();
  mod = await import("./appOffer");
});

/** A Storage that keeps what it is given, like sessionStorage. */
const memoryStorage = (): Pick<Storage, "getItem" | "setItem"> => {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
  };
};

/** A Storage that throws on every call, as Safari's private mode used to. */
const refusingStorage = (): Pick<Storage, "getItem" | "setItem"> => ({
  getItem: () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  },
  setItem: () => {
    throw new DOMException(
      "The quota has been exceeded.",
      "QuotaExceededError",
    );
  },
});

describe("which pages the app offer may open on", () => {
  it.each(["/", "/menu", "/contact", "/feedback", "/about-us"])(
    "opens on %s",
    (path) => {
      expect(mod.appOfferAllowedOn(path)).toBe(true);
    },
  );

  it.each(["/privacy-policy", "/terms-and-conditions"])(
    "opens on the legal page %s",
    (path) => {
      expect(mod.appOfferAllowedOn(path)).toBe(true);
    },
  );

  // A payment must never be interrupted, and someone deleting their app account is leaving.
  it.each(["/checkout", "/checkout/", "/order", "/order/", "/delete-account"])(
    "never opens on %s",
    (path) => {
      expect(mod.appOfferAllowedOn(path)).toBe(false);
    },
  );

  it("keeps clear of anything under checkout or an order", () => {
    expect(mod.appOfferAllowedOn("/checkout/anything")).toBe(false);
    expect(mod.appOfferAllowedOn("/order/abc")).toBe(false);
  });

  it("does not mistake a page that only starts with the same letters", () => {
    expect(mod.appOfferAllowedOn("/orders-and-more")).toBe(true);
  });

  it("waits while the path is not known yet", () => {
    expect(mod.appOfferAllowedOn(null)).toBe(false);
  });
});

describe("once per browser session", () => {
  it("has not been seen in a new session", () => {
    expect(mod.hasSeenAppOffer(memoryStorage())).toBe(false);
  });

  it("is remembered in the session's storage once shown", () => {
    const storage = memoryStorage();
    mod.rememberAppOfferSeen(storage, "offer-1");

    expect(storage.getItem(mod.APP_OFFER_SEEN_KEY)).toBe("offer-1");
  });

  it("is not shown again in the same session, even after a full page load", async () => {
    const storage = memoryStorage();
    mod.rememberAppOfferSeen(storage, "offer-1");

    // A reload starts every module afresh; the session's storage is what survives it.
    vi.resetModules();
    const reloaded: AppOfferModule = await import("./appOffer");
    expect(reloaded.hasSeenAppOffer(storage)).toBe(true);
  });

  it("shows again in a new session", async () => {
    mod.rememberAppOfferSeen(memoryStorage(), "offer-1");

    vi.resetModules();
    const nextSession: AppOfferModule = await import("./appOffer");
    expect(nextSession.hasSeenAppOffer(memoryStorage())).toBe(false);
  });

  it("works without storage, showing once per page load", () => {
    const storage = refusingStorage();
    expect(mod.hasSeenAppOffer(storage)).toBe(false);

    expect(() => mod.rememberAppOfferSeen(storage, "offer-1")).not.toThrow();
    // Not again on the next page this load reaches, though nothing could be saved.
    expect(mod.hasSeenAppOffer(storage)).toBe(true);
  });

  it("works when the page cannot reach storage at all", () => {
    expect(mod.hasSeenAppOffer(null)).toBe(false);
    mod.rememberAppOfferSeen(null, "offer-1");
    expect(mod.hasSeenAppOffer(null)).toBe(true);
  });

  it("finds no storage rather than throwing when the browser refuses it", () => {
    const blocked = {
      get sessionStorage(): Storage {
        throw new DOMException("Access is denied", "SecurityError");
      },
    };
    expect(mod.sessionStore(blocked)).toBeNull();
    expect(mod.sessionStore(undefined)).toBeNull();
  });
});

describe("waiting for a quiet moment", () => {
  it("opens after three seconds", () => {
    expect(mod.APP_OFFER_DELAY_MS).toBe(3000);
  });

  it("counts the time the page has had nothing else open", () => {
    let quiet = 0;
    for (let i = 0; i < 4; i++) quiet = mod.quietAfterTick(quiet, 500, false);
    expect(quiet).toBe(2000);
  });

  // The cart, the customise sheet or the closure notice: the offer waits until it closes,
  // then the full three seconds, rather than popping up the instant the customer closes it.
  it("starts again from nothing whenever another dialog is open", () => {
    let quiet = mod.quietAfterTick(2500, 500, false);
    expect(quiet).toBe(3000);
    quiet = mod.quietAfterTick(2500, 500, true);
    expect(quiet).toBe(0);
  });

  it("sees another open dialog or sheet on the page", () => {
    const page = (found: string | null) => ({
      querySelector: (selector: string) =>
        found !== null && selector.includes(found) ? {} : null,
    });

    expect(
      mod.anotherDialogOpen(page('[role="dialog"][data-state="open"]')),
    ).toBe(true);
    expect(
      mod.anotherDialogOpen(page('[role="alertdialog"][data-state="open"]')),
    ).toBe(true);
    expect(mod.anotherDialogOpen(page(null))).toBe(false);
  });
});

/**
 * The browser holds the offer while it waits, and the wait has no limit: a tab in the
 * background, or a dialog left open, holds it back for as long as that lasts. By then the
 * offer may have ended, or been paused or edited on /admin/offers.
 */
describe("never showing an offer that has ended", () => {
  const offer = {
    kind: "percent" as const,
    id: "sago-offer",
    discountPercent: 50,
    audience: "NEW_USERS" as const,
    limit: 1,
    renewsWeekly: false,
    endsAt: "2026-11-30T10:59:59.999Z",
    imageUrl: null,
  };
  const NOW = new Date("2026-11-21T03:00:00.000Z");

  it("has ended once its end has passed, and not at the instant itself", () => {
    expect(mod.appOfferEnded(offer, new Date("2026-11-30T11:00:00.000Z"))).toBe(
      true,
    );
    expect(mod.appOfferEnded(offer, new Date(offer.endsAt))).toBe(false);
    expect(mod.appOfferEnded({ endsAt: null }, NOW)).toBe(false);
  });

  it("knows how long it has left, to close itself when it ends", () => {
    const tenMinutesLeft = { endsAt: "2026-11-21T03:10:00.000Z" };
    expect(mod.msUntilAppOfferEnds(tenMinutesLeft, NOW)).toBe(600_001);
    expect(mod.msUntilAppOfferEnds({ endsAt: null }, NOW)).toBeNull();
    // Further off than a browser timer can wait, which is the same as no end today.
    expect(
      mod.msUntilAppOfferEnds({ endsAt: "2027-06-01T00:00:00.000Z" }, NOW),
    ).toBeNull();
  });

  // Asked again just before it opens: the server's answer is what opens, with its terms.
  it("opens with what the server says now", () => {
    const edited = { ...offer, discountPercent: 30 };
    expect(mod.appOfferToOpen({ data: edited, isError: false }, NOW)).toEqual(
      edited,
    );
  });

  it("does not open once the server says it is over", () => {
    expect(mod.appOfferToOpen({ data: null, isError: false }, NOW)).toBeNull();
  });

  // React Query keeps the last answer when a refetch fails, so the data is still there.
  it("does not open on the old answer when asking again failed", () => {
    expect(mod.appOfferToOpen({ data: offer, isError: true }, NOW)).toBeNull();
  });

  it("does not open past the end, whatever it was told", () => {
    expect(
      mod.appOfferToOpen(
        { data: offer, isError: false },
        new Date("2026-12-01T00:00:00.000Z"),
      ),
    ).toBeNull();
  });

  /**
   * Asking takes a moment, and the countdown has stopped by then: the visitor can open the
   * cart or a dessert, or leave the tab, while the server answers. The page is looked at
   * again when the answer comes.
   */
  describe("when the server answers", () => {
    it("opens when the page is still quiet", () => {
      expect(
        mod.appOfferAfterRecheck({ data: offer, isError: false }, false, NOW),
      ).toEqual({ next: "open", offer });
    });

    it("waits three quiet seconds again if another dialog opened meanwhile", () => {
      expect(
        mod.appOfferAfterRecheck({ data: offer, isError: false }, true, NOW),
      ).toEqual({ next: "wait" });
    });

    it("stops when there is nothing to open, quiet or not", () => {
      for (const blocked of [false, true]) {
        expect(
          mod.appOfferAfterRecheck(
            { data: null, isError: false },
            blocked,
            NOW,
          ),
        ).toEqual({ next: "stop" });
        expect(
          mod.appOfferAfterRecheck(
            { data: offer, isError: true },
            blocked,
            NOW,
          ),
        ).toEqual({ next: "stop" });
      }
    });
  });
});

describe("what the pop-up says", () => {
  // The offer as it stands in production (2026-11-21): new users, one bowl, 50%.
  const sago = {
    kind: "percent" as const,
    discountPercent: 50,
    audience: "NEW_USERS" as const,
    limit: 1,
    renewsWeekly: false,
    endsAt: null,
  };

  it("says the approved English", () => {
    expect(mod.appOfferCopy(sago, "en")).toEqual({
      eyebrow: "App-only offer",
      title: "50% off selected sago bowls",
      terms:
        "New to the app? One bowl at half price on your first order in the Eversweet app.",
      ends: null,
      notOnWebsite: "Not available on this website.",
      dismiss: "Not now",
      close: "Close",
    });
  });

  it("says the approved Chinese", () => {
    expect(mod.appOfferCopy(sago, "zh")).toEqual({
      eyebrow: "应用专属优惠",
      title: "指定西米露半价",
      terms: "Eversweet 应用新用户首单，一份半价。",
      ends: null,
      notOnWebsite: "本网站不适用此优惠。",
      dismiss: "暂不需要",
      close: "关闭",
    });
  });

  it("never suggests the website applies it", () => {
    for (const language of ["en", "zh"] as const) {
      const copy = mod.appOfferCopy(sago, language);
      expect(copy.notOnWebsite).toMatch(
        /not available on this website|本网站不适用/i,
      );
      expect(copy.terms).toMatch(/Eversweet app|Eversweet 应用/);
    }
  });

  // Read from the live offer, so an edit in /admin/offers cannot leave it promising last
  // month's terms.
  it("follows the offer's percentage", () => {
    const thirty = { ...sago, discountPercent: 30 };
    expect(mod.appOfferCopy(thirty, "en").title).toBe(
      "30% off selected sago bowls",
    );
    expect(mod.appOfferCopy(thirty, "en").terms).toBe(
      "New to the app? One bowl at 30% off on your first order in the Eversweet app.",
    );
    // 30% off is 7折 in Chinese, which counts what is paid rather than what comes off.
    expect(mod.appOfferCopy(thirty, "zh").title).toBe("指定西米露7折");
    expect(mod.appOfferCopy(thirty, "zh").terms).toBe(
      "Eversweet 应用新用户首单，一份7折。",
    );
    expect(mod.appOfferCopy({ ...sago, discountPercent: 15 }, "zh").title).toBe(
      "指定西米露8.5折",
    );
  });

  it("says a bowl that costs nothing is free", () => {
    const free = { ...sago, discountPercent: 100 };
    expect(mod.appOfferCopy(free, "en").terms).toBe(
      "New to the app? One bowl free on your first order in the Eversweet app.",
    );
    expect(mod.appOfferCopy(free, "zh").title).toBe("指定西米露免费");
    expect(mod.appOfferCopy(free, "zh").terms).toBe(
      "Eversweet 应用新用户首单，一份免费。",
    );
  });

  it("follows the offer's limit", () => {
    const three = { ...sago, limit: 3 };
    expect(mod.appOfferCopy(three, "en").terms).toBe(
      "New to the app? Up to 3 bowls at half price on your first order in the Eversweet app.",
    );
    expect(mod.appOfferCopy(three, "zh").terms).toBe(
      "Eversweet 应用新用户首单，最多 3 份半价。",
    );
  });

  it("follows the offer's audience", () => {
    const members = { ...sago, audience: "MEMBERS" as const };
    expect(mod.appOfferCopy(members, "en").terms).toBe(
      "For members: one bowl at half price in the Eversweet app.",
    );
    expect(mod.appOfferCopy(members, "zh").terms).toBe(
      "Eversweet 应用会员专享，一份半价。",
    );

    const everyone = { ...sago, audience: "EVERYONE" as const };
    expect(mod.appOfferCopy(everyone, "en").terms).toBe(
      "One bowl at half price in the Eversweet app.",
    );
    expect(mod.appOfferCopy(everyone, "zh").terms).toBe(
      "在 Eversweet 应用下单，一份半价。",
    );
  });

  it("says a weekly allowance is weekly", () => {
    const weekly = {
      ...sago,
      audience: "MEMBERS" as const,
      renewsWeekly: true,
    };
    expect(mod.appOfferCopy(weekly, "en").terms).toBe(
      "For members: one bowl at half price each week in the Eversweet app.",
    );
    expect(mod.appOfferCopy(weekly, "zh").terms).toBe(
      "Eversweet 应用会员专享，每周一份半价。",
    );
    // A new customer's offer ends with their first order, so a week means nothing to it.
    expect(mod.appOfferCopy({ ...sago, renewsWeekly: true }, "en").terms).toBe(
      "New to the app? One bowl at half price on your first order in the Eversweet app.",
    );
  });
});

describe("what the pop-up says about a buy-one-get-one-free", () => {
  // The Christmas combos (2026-12): two bowls of one series for the price of one, every app
  // customer once, ending on Thursday 24 December.
  const pairs = {
    kind: "pairs" as const,
    series: [
      { en: "mochi", zh: "麻薯", selected: false },
      { en: "sago", zh: "西米露", selected: false },
      { en: "grass jelly", zh: "烧仙草", selected: false },
    ],
    priced: [] as {
      en: string;
      zh: string;
      priceInCents: number;
      selected: boolean;
    }[],
    audience: "EVERYONE" as const,
    limit: 1,
    renewsWeekly: false,
    endsAt: "2026-12-24T10:59:59.999Z",
  };

  it("says it in English", () => {
    expect(mod.appOfferCopy(pairs, "en")).toEqual({
      eyebrow: "App-only offer",
      title: "Buy one, get one free",
      terms:
        "Two mochi, sago or grass jelly bowls of the same series for the price of one in the Eversweet app. Once per customer.",
      ends: "Until Thu 24 Dec.",
      notOnWebsite: "Not available on this website.",
      dismiss: "Not now",
      close: "Close",
    });
  });

  it("says it in Chinese", () => {
    expect(mod.appOfferCopy(pairs, "zh")).toEqual({
      eyebrow: "应用专属优惠",
      title: "买一送一",
      terms:
        "在 Eversweet 应用下单，麻薯、西米露或烧仙草同系列任选两份，只付一份的价钱。每位顾客限一次。",
      ends: "优惠截至 12月24日（周四）。",
      notOnWebsite: "本网站不适用此优惠。",
      dismiss: "暂不需要",
      close: "关闭",
    });
  });

  // The end date may move: it is read off the offers, on the Auckland calendar.
  it("follows the end date, and says none when there is none", () => {
    const moved = { ...pairs, endsAt: "2026-12-31T10:59:59.999Z" };
    expect(mod.appOfferCopy(moved, "en").ends).toBe("Until Thu 31 Dec.");
    expect(mod.appOfferCopy({ ...pairs, endsAt: null }, "en").ends).toBeNull();
  });

  it("names only the series it has", () => {
    expect(
      mod.appOfferCopy({ ...pairs, series: [pairs.series[0]!] }, "en").terms,
    ).toBe(
      "Two mochi bowls for the price of one in the Eversweet app. Once per customer.",
    );
    expect(
      mod.appOfferCopy({ ...pairs, series: pairs.series.slice(0, 2) }, "zh")
        .terms,
    ).toBe(
      "在 Eversweet 应用下单，麻薯或西米露同系列任选两份，只付一份的价钱。每位顾客限一次。",
    );
  });

  // A pair whose slots leave bowls out must not read as any two of the series.
  it("says selected for a series it leaves bowls out of", () => {
    const series = [
      { en: "mochi", zh: "麻薯", selected: false },
      { en: "sago", zh: "西米露", selected: true },
    ];
    expect(mod.appOfferCopy({ ...pairs, series }, "en").terms).toBe(
      "Two mochi or selected sago bowls of the same series for the price of one in the Eversweet app. Once per customer.",
    );
    expect(mod.appOfferCopy({ ...pairs, series }, "zh").terms).toBe(
      "在 Eversweet 应用下单，麻薯或指定西米露同系列任选两份，只付一份的价钱。每位顾客限一次。",
    );
  });

  it("follows who it is for and how often", () => {
    expect(
      mod.appOfferCopy(
        { ...pairs, audience: "MEMBERS", renewsWeekly: true },
        "en",
      ).terms,
    ).toBe(
      "For members: two mochi, sago or grass jelly bowls of the same series for the price of one in the Eversweet app. Once a week.",
    );
    expect(
      mod.appOfferCopy({ ...pairs, audience: "NEW_USERS", limit: 2 }, "en")
        .terms,
    ).toBe(
      "New to the app? Two mochi, sago or grass jelly bowls of the same series for the price of one on your first order in the Eversweet app.",
    );
    expect(mod.appOfferCopy({ ...pairs, limit: 3 }, "zh").terms).toBe(
      "在 Eversweet 应用下单，麻薯、西米露或烧仙草同系列任选两份，只付一份的价钱。每位顾客最多 3 次。",
    );
  });
});

describe("what the pop-up says about a pair at its own price", () => {
  // The Christmas offer as the owner set it (2026-12-14): mochi and grass jelly two for
  // one, sago any two for $12.
  const christmas = {
    kind: "pairs" as const,
    series: [
      { en: "mochi", zh: "麻薯", selected: false },
      { en: "grass jelly", zh: "烧仙草", selected: false },
    ],
    priced: [{ en: "sago", zh: "西米露", priceInCents: 1200, selected: false }],
    audience: "EVERYONE" as const,
    limit: 1,
    renewsWeekly: false,
    endsAt: "2026-12-24T10:59:59.999Z",
  };

  it("adds it after the free bowl, in English", () => {
    const copy = mod.appOfferCopy(christmas, "en");
    expect(copy.title).toBe("Buy one, get one free");
    expect(copy.terms).toBe(
      "Two mochi or grass jelly bowls of the same series for the price of one in the Eversweet app, and two sago bowls for $12. Once per customer.",
    );
  });

  it("adds it after the free bowl, in Chinese", () => {
    const copy = mod.appOfferCopy(christmas, "zh");
    expect(copy.title).toBe("买一送一");
    expect(copy.terms).toBe(
      "在 Eversweet 应用下单，麻薯或烧仙草同系列任选两份，只付一份的价钱；西米露任选两份只需 $12。每位顾客限一次。",
    );
  });

  it("says selected when the pair leaves bowls out, and cents when it has them", () => {
    const selected = {
      ...christmas,
      priced: [{ ...christmas.priced[0]!, selected: true, priceInCents: 1250 }],
    };
    expect(mod.appOfferCopy(selected, "en").terms).toContain(
      "two selected sago bowls for $12.50.",
    );
    expect(mod.appOfferCopy(selected, "zh").terms).toContain(
      "指定西米露任选两份只需 $12.50。",
    );
  });

  // With no free bowl running, the priced pair is the headline.
  it("leads with the price when nothing is free", () => {
    const sagoOnly = { ...christmas, series: [] };
    expect(mod.appOfferCopy(sagoOnly, "en")).toMatchObject({
      title: "Two sago bowls for $12",
      terms: "Two sago bowls for $12 in the Eversweet app. Once per customer.",
    });
    expect(mod.appOfferCopy(sagoOnly, "zh")).toMatchObject({
      title: "西米露两份 $12",
      terms: "在 Eversweet 应用下单，西米露任选两份只需 $12。每位顾客限一次。",
    });
  });
});

describe("what else the pop-up says the app has", () => {
  const earning = {
    pointsEarned: true,
    memberRateHigher: true,
    leaderboardShown: true,
  };

  it("leads with Sweet Points, then the app's other offers", () => {
    expect(mod.appPerksCopy(earning, "en")).toEqual({
      heading: "Also only in the app",
      perks: [
        {
          icon: "seal",
          title: "Sweet Points",
          body: "Earn points on your app orders and spend them on selected desserts.",
        },
        {
          icon: "offers",
          title: "More app-only offers",
          body: "Member prices and deals you won't find on this website.",
        },
      ],
    });
    expect(mod.appPerksCopy(earning, "zh")).toEqual({
      heading: "应用独享",
      perks: [
        {
          icon: "seal",
          title: "Sweet Points 积分",
          body: "应用订单可赚取积分，用来兑换指定甜品。",
        },
        {
          icon: "offers",
          title: "更多应用专属优惠",
          body: "会员价和网站上没有的优惠。",
        },
      ],
    });
  });

  // Earning can be switched off on /admin/settings; the pop-up must not promise points then.
  it("says nothing about points while none are earned", () => {
    for (const language of ["en", "zh"] as const) {
      const { perks } = mod.appPerksCopy(
        { ...earning, pointsEarned: false },
        language,
      );
      expect(perks.map((perk) => perk.icon)).toEqual(["offers"]);
      expect(JSON.stringify(perks)).not.toMatch(/points|积分/i);
    }
  });
});
