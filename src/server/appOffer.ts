import "server-only";

import { unstable_cache } from "next/cache";

import type {
  AppOffer,
  AppOfferAudience,
  AppOfferSeries,
} from "~/lib/appOffer";
import { isOfferRunning } from "~/lib/offers";
import { db } from "~/server/db";

/**
 * The customer app's offer for the website's pop-up that sends visitors to the app: a
 * buy-one-get-one-free while one runs, otherwise the sago offer.
 *
 * **This is the website's first read of `Offer`.** Offers are authored on /admin/offers
 * and priced only by the order server, for the app; nothing here prices against one, and
 * this read does not change that. It decides only whether the pop-up has anything true to
 * say, and what. So it shows nothing - never a stale deal - unless the offer is:
 *
 * - **running**: switched on, not archived, inside its dates (`isOfferRunning`, the admin
 *   table's own verdict), decided at the time of the request rather than of the cached read;
 * - **on the sago category**, matched by name ("Sago Series" in production), since the
 *   words say sago bowls and an admin never sees a category's id;
 * - **a percentage off**, with no requirements to unlock it, which is what "X% off" says;
 * - **still covering a bowl** that is on the menu once its left-out desserts are taken away.
 *
 * Or, ahead of it, **a buy-one-get-one-free** (`pickPairs`): running combos of two bowls
 * from one series, each priced at no more than the cheapest bowl it lets a customer pick, so
 * two bowls never cost more than one. The Christmas 2026 offer is three of them - two
 * mochi, two sago, two grass jelly - said together as one.
 *
 * Every column is named: the order server's copy of the schema is the same file, and a
 * column it adds that this site's client does not know would fail a read with no `select`.
 *
 * Cached for five minutes with a tag every offer write revalidates
 * (`src/server/api/routers/offers.ts`), so pausing or archiving the offer takes the pop-up
 * down at once; the five minutes cover a dessert's change on /admin/products.
 */
export const APP_OFFER_TAG = "app-offer";

/**
 * Shown when the offer has no image of its own, if the offer covers it: a bowl the shop
 * photographed well. Otherwise the first bowl it covers, by name.
 */
export const PREFERRED_BOWL = "Mango Pomelo Sago";

/**
 * One offer as the cached read keeps it. The dates are ISO strings because the Next data
 * cache does not preserve `Date` (as `getDaysOffCached` in `src/server/pickUpTimes.ts`).
 */
export type AppOfferCandidate = {
  id: string;
  image: string | null;
  isActive: boolean;
  startsAt: string | null;
  endsAt: string | null;
  archivedAt: string | null;
  audience: AppOfferAudience;
  itemPriceInCents: number | null;
  discountAmount: number | null;
  limit: number;
  renewsWeekly: boolean;
  excludedDessertIds: string[];
  requirementCount: number;
  category: {
    name: string;
    desserts: {
      id: string;
      name: string;
      imagePath: string;
      isAvailableForPurchase: boolean;
    }[];
  } | null;
};

/** A bowl as a combo's read keeps it: with its price, for the buy-one-get-one check. */
type PricedBowl = {
  id: string;
  name: string;
  imagePath: string;
  isAvailableForPurchase: boolean;
  priceInCents: number;
};

/** One combo as the cached read keeps it, dates as ISO strings as above. */
export type AppComboCandidate = {
  id: string;
  image: string | null;
  isActive: boolean;
  startsAt: string | null;
  endsAt: string | null;
  archivedAt: string | null;
  audience: AppOfferAudience;
  comboPriceInCents: number;
  limit: number;
  renewsWeekly: boolean;
  requirementCount: number;
  slots: {
    dessertId: string | null;
    excludedDessertIds: string[];
    category: {
      id: string;
      name: string;
      chineseName: string;
      sortOrder: number | null;
      desserts: PricedBowl[];
    } | null;
  }[];
};

const toDate = (iso: string | null) => (iso === null ? null : new Date(iso));

const running = (
  offer: Pick<
    AppOfferCandidate,
    "isActive" | "startsAt" | "endsAt" | "archivedAt"
  >,
  now: Date,
) =>
  isOfferRunning(
    {
      isActive: offer.isActive,
      startsAt: toDate(offer.startsAt),
      endsAt: toDate(offer.endsAt),
      archivedAt: toDate(offer.archivedAt),
    },
    now,
  );

/** "Mochi Series" is "mochi", 西米露系列 is 西米露: what a customer calls the bowls. */
const seriesName = (category: {
  name: string;
  chineseName: string;
}): AppOfferSeries => ({
  en: category.name
    .replace(/\s*series$/i, "")
    .trim()
    .toLowerCase(),
  zh: category.chineseName.replace(/系列$/, "").trim(),
});

/**
 * The two-bowl deals, if any combo makes one: two slots on the same series, no
 * requirements, still covering a bowl on the menu, and cheaper than the cheapest two bowls.
 *
 * - **Free** ("for the price of one") when priced at no more than the cheapest bowl either
 *   slot lets a customer pick, so whichever two they choose, they pay for one at most.
 * - **At its own price** otherwise: the owner's $12 sago pair (2026-12-14), since the $8.99
 *   Coconut Milk Sago would have let two $11.99 bowls go for $8.99. A saving on every pair,
 *   but not the price of one for the cheaper bowls, so it is said as "two sago bowls for $12".
 *
 * The pop-up words them once, so it takes the combos sharing the terms most of them have
 * (who, how many, weekly), and the earliest end among those: when that one ends, the next
 * read says what is left.
 */
const pickPairs = (
  combos: AppComboCandidate[],
  now: Date,
): Extract<AppOffer, { kind: "pairs" }> | null => {
  const pairs = combos.flatMap((combo) => {
    const [first, second, ...more] = combo.slots;
    const category = first?.category;
    if (
      !running(combo, now) ||
      combo.requirementCount > 0 ||
      !first ||
      !second ||
      more.length > 0 ||
      !category ||
      first.dessertId !== null ||
      second.dessertId !== null ||
      second.category?.id !== category.id
    )
      return [];

    const keeps = (slot: typeof first) =>
      category.desserts.filter(
        (dessert) =>
          dessert.isAvailableForPurchase &&
          !slot.excludedDessertIds.includes(dessert.id),
      );
    const covered = keeps(first);
    const coveredSecond = keeps(second);
    if (covered.length === 0 || coveredSecond.length === 0) return [];
    const cheapestOf = (bowls: PricedBowl[]) =>
      Math.min(...bowls.map((dessert) => dessert.priceInCents));
    // Two bowls for what the cheapest two cost is no deal at all.
    if (
      combo.comboPriceInCents >=
      cheapestOf(covered) + cheapestOf(coveredSecond)
    )
      return [];
    // Free when, whichever bowl each slot takes, the pair costs no more than the cheapest
    // of them; otherwise a deal at its own price.
    const free =
      combo.comboPriceInCents <= cheapestOf([...covered, ...coveredSecond]);
    const selected =
      first.excludedDessertIds.length + second.excludedDessertIds.length > 0;
    return [{ combo, category, covered, free, selected }];
  });
  if (pairs.length === 0) return null;

  const termsOf = ({ combo }: (typeof pairs)[number]) =>
    `${combo.audience}/${combo.limit}/${combo.renewsWeekly}`;
  const groups = new Map<string, typeof pairs>();
  for (const pair of pairs)
    groups.set(termsOf(pair), [...(groups.get(termsOf(pair)) ?? []), pair]);
  const chosen = [...groups.values()].sort(
    (a, b) =>
      b.length - a.length || termsOf(a[0]!).localeCompare(termsOf(b[0]!)),
  )[0]!;

  // Menu order, one entry per series however many combos name it: a free one if there
  // is one, else the cheapest.
  const bySeries = [...chosen].sort(
    (a, b) =>
      (a.category.sortOrder ?? Infinity) - (b.category.sortOrder ?? Infinity) ||
      a.category.name.localeCompare(b.category.name) ||
      Number(b.free) - Number(a.free) ||
      a.combo.comboPriceInCents - b.combo.comboPriceInCents ||
      a.combo.id.localeCompare(b.combo.id),
  );
  const series = bySeries.filter(
    (pair, index) =>
      bySeries.findIndex((other) => other.category.id === pair.category.id) ===
      index,
  );

  const ends = chosen
    .map(({ combo }) => combo.endsAt)
    .filter((end): end is string => end !== null)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  // Pictured by what the headline says: a free series' bowl under "buy one, get one free",
  // never the $12 sago pair's while another series is free.
  const headline = series.some(({ free }) => free)
    ? series.filter(({ free }) => free)
    : series;
  const picture =
    headline.find(({ combo }) => combo.image)?.combo.image ??
    headline
      .flatMap(({ covered }) => covered)
      .find((bowl) => bowl.name === PREFERRED_BOWL)?.imagePath ??
    headline[0]!.covered[0]!.imagePath;
  const { audience, limit, renewsWeekly } = chosen[0]!.combo;

  return {
    kind: "pairs",
    id: chosen
      .map(({ combo }) => combo.id)
      .sort()
      .join("+"),
    series: series
      .filter(({ free }) => free)
      .map(({ category, selected }) => ({ ...seriesName(category), selected })),
    priced: series
      .filter(({ free }) => !free)
      .map(({ category, combo, selected }) => ({
        ...seriesName(category),
        priceInCents: combo.comboPriceInCents,
        selected,
      })),
    audience,
    limit,
    renewsWeekly,
    endsAt: ends[0] ?? null,
    imageUrl: picture,
  };
};

/**
 * The offer the pop-up advertises now, if any: a buy-one-get-one-free while one runs, it
 * having replaced the sago offer for Christmas 2026; otherwise the biggest sago discount.
 */
export const pickAppOffer = (
  candidates: AppOfferCandidate[],
  now: Date,
  combos: AppComboCandidate[] = [],
): AppOffer | null => {
  const pairs = pickPairs(combos, now);
  if (pairs) return pairs;

  const advertisable = candidates.flatMap((offer) => {
    const percent =
      offer.itemPriceInCents === null ? offer.discountAmount : null;
    if (
      !running(offer, now) ||
      percent === null ||
      offer.requirementCount > 0 ||
      !offer.category ||
      !/sago/i.test(offer.category.name)
    )
      return [];

    const covered = offer.category.desserts.filter(
      (dessert) =>
        dessert.isAvailableForPurchase &&
        !offer.excludedDessertIds.includes(dessert.id),
    );
    if (covered.length === 0) return [];

    const picture =
      offer.image ??
      (covered.find((dessert) => dessert.name === PREFERRED_BOWL) ?? covered[0])
        ?.imagePath ??
      null;
    return [
      {
        kind: "percent" as const,
        id: offer.id,
        discountPercent: percent,
        audience: offer.audience,
        limit: offer.limit,
        renewsWeekly: offer.renewsWeekly,
        endsAt: offer.endsAt,
        imageUrl: picture,
      } satisfies AppOffer,
    ];
  });

  return (
    advertisable.sort(
      (a, b) =>
        b.discountPercent - a.discountPercent || a.id.localeCompare(b.id),
    )[0] ?? null
  );
};

const readCandidates = unstable_cache(
  async (): Promise<{
    singles: AppOfferCandidate[];
    combos: AppComboCandidate[];
  }> => {
    const [rows, comboRows] = await Promise.all([readSingles(), readCombos()]);
    const dates = <
      T extends {
        startsAt: Date | null;
        endsAt: Date | null;
        archivedAt: Date | null;
      },
    >(
      offer: T,
    ) => ({
      startsAt: offer.startsAt?.toISOString() ?? null,
      endsAt: offer.endsAt?.toISOString() ?? null,
      archivedAt: offer.archivedAt?.toISOString() ?? null,
    });

    return {
      singles: rows.map(({ _count, ...offer }) => ({
        ...offer,
        ...dates(offer),
        requirementCount: _count.requirements,
      })),
      combos: comboRows.flatMap(({ _count, comboSlots, ...offer }) =>
        // The query asks only for combos; the check is for the type.
        offer.comboPriceInCents === null
          ? []
          : [
              {
                ...offer,
                ...dates(offer),
                comboPriceInCents: offer.comboPriceInCents,
                requirementCount: _count.requirements,
                slots: comboSlots,
              },
            ],
      ),
    };
  },
  [APP_OFFER_TAG],
  { revalidate: 300, tags: [APP_OFFER_TAG] },
);

const readSingles = () =>
  db.offer.findMany({
    // Narrowed in the database to what could run; `pickAppOffer` decides the rest.
    where: { archivedAt: null, isActive: true, categoryId: { not: null } },
    select: {
      id: true,
      image: true,
      isActive: true,
      startsAt: true,
      endsAt: true,
      archivedAt: true,
      audience: true,
      itemPriceInCents: true,
      discountAmount: true,
      limit: true,
      renewsWeekly: true,
      excludedDessertIds: true,
      _count: { select: { requirements: true } },
      category: {
        select: {
          name: true,
          desserts: {
            select: {
              id: true,
              name: true,
              imagePath: true,
              isAvailableForPurchase: true,
            },
            orderBy: { name: "asc" },
          },
        },
      },
    },
    relationLoadStrategy: "join",
  });

/** The combos that could run, with each slot's series and its bowls' prices. */
const readCombos = () =>
  db.offer.findMany({
    where: {
      archivedAt: null,
      isActive: true,
      comboPriceInCents: { not: null },
    },
    select: {
      id: true,
      image: true,
      isActive: true,
      startsAt: true,
      endsAt: true,
      archivedAt: true,
      audience: true,
      comboPriceInCents: true,
      limit: true,
      renewsWeekly: true,
      _count: { select: { requirements: true } },
      comboSlots: {
        orderBy: { position: "asc" },
        select: {
          dessertId: true,
          excludedDessertIds: true,
          category: {
            select: {
              id: true,
              name: true,
              chineseName: true,
              sortOrder: true,
              desserts: {
                select: {
                  id: true,
                  name: true,
                  imagePath: true,
                  isAvailableForPurchase: true,
                  priceInCents: true,
                },
                orderBy: { name: "asc" },
              },
            },
          },
        },
      },
    },
    relationLoadStrategy: "join",
  });

/**
 * Never throws. A failed read shows nothing: the only cost is a pop-up not shown, which can
 * never advertise something untrue.
 */
export const getAppOffer = async (
  now: Date = new Date(),
): Promise<AppOffer | null> => {
  try {
    const { singles, combos } = await readCandidates();
    return pickAppOffer(singles, now, combos);
  } catch (error) {
    console.error("Could not read the app offer:", error);
    return null;
  }
};
