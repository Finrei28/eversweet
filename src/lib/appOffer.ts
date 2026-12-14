/**
 * The rules of the pop-up that sends website visitors to the customer app for its sago
 * offer: which pages it may open on, once per browser session, a quiet moment first, and
 * what it says. The pop-up itself is `~/app/components/appOfferPopup`; the offer is read on
 * the server by `~/server/appOffer`.
 *
 * The offer is the app's alone. Nothing on this website prices against an `Offer` - carts
 * here are priced with `Promo` (`src/server/pricing.ts`) - so every word below says it is an
 * app offer and none suggests the website will apply it.
 */

import { dayLabel } from "./pickUpLabels";
import { nzDayKey } from "./pickUpTimes";

export type AppOfferAudience = "EVERYONE" | "MEMBERS" | "NEW_USERS";

/** What both kinds of offer tell the browser: who, how often, until when, and a picture. */
type AppOfferTerms = {
  id: string;
  audience: AppOfferAudience;
  /** How many times a customer may have it (`Offer.limit`). */
  limit: number;
  /** `limit` is an allowance per week rather than per run. */
  renewsWeekly: boolean;
  /** The offer's last instant (ISO), inclusive; null runs until switched off. */
  endsAt: string | null;
  imageUrl: string | null;
};

/** A series' name for the pop-up's words: "grass jelly" and 烧仙草. */
export type AppOfferSeries = { en: string; zh: string };

/**
 * A series a two-bowl combo covers. `selected` when its slots leave some of the series'
 * bowls out, so the words say "selected sago bowls" rather than promise any two.
 */
export type AppOfferPair = AppOfferSeries & { selected: boolean };

/**
 * Two bowls of a series at a price of their own ("two sago bowls for $12"): a saving on
 * every pair, but dearer than the cheapest bowl, so not "the price of one".
 */
export type AppOfferPricedPair = AppOfferPair & { priceInCents: number };

/**
 * What the browser is told about the offer: enough to word it and picture it.
 *
 * - **percent**: so much off selected sago bowls (`Offer.discountAmount`).
 * - **pairs**: the running combos of two bowls from one series, said as one offer.
 *   `series` are free ones - priced at no more than the cheapest bowl they let a customer
 *   pick, so "two mochi or grass jelly bowls for the price of one" - and `priced` the rest,
 *   each at its own price ("two sago bowls for $12").
 */
export type AppOffer =
  | (AppOfferTerms & { kind: "percent"; discountPercent: number })
  | (AppOfferTerms & {
      kind: "pairs";
      series: AppOfferPair[];
      priced: AppOfferPricedPair[];
    });

/**
 * Pages the pop-up never opens on, nor anything under them. A payment must never be
 * interrupted, nor the order it ends on; and someone on Delete account is leaving the app.
 */
const KEPT_CLEAR = ["/checkout", "/order", "/delete-account"];

/** Every customer page but the ones kept clear. Null is a path not known yet. */
export const appOfferAllowedOn = (pathname: string | null): boolean =>
  pathname !== null &&
  !KEPT_CLEAR.some(
    (page) => pathname === page || pathname.startsWith(`${page}/`),
  );

/** The session storage key the pop-up leaves once shown, holding the offer's id. */
export const APP_OFFER_SEEN_KEY = "appOfferSeen";

/**
 * Shown on this page load, for a browser that refuses storage: such a visitor still sees
 * it once per full page load, rather than on every page a navigation reaches.
 */
let seenThisLoad = false;

/**
 * The browser's session storage, or null where it is refused. Reading `sessionStorage` at
 * all can throw (a SecurityError, with site data blocked), as can every call on it.
 */
export const sessionStore = (
  scope: { readonly sessionStorage: Storage } | undefined,
): Storage | null => {
  try {
    return scope?.sessionStorage ?? null;
  } catch {
    return null;
  }
};

/** Whether the pop-up has been shown in this browser session already. */
export const hasSeenAppOffer = (
  storage: Pick<Storage, "getItem"> | null,
): boolean => {
  if (seenThisLoad) return true;
  try {
    return storage?.getItem(APP_OFFER_SEEN_KEY) != null;
  } catch {
    return false;
  }
};

/**
 * Remembered for the rest of the session the moment it opens, so a reload while it is up
 * does not bring it back. A new session (the tab or browser closed and the site reopened)
 * shows it once more.
 */
export const rememberAppOfferSeen = (
  storage: Pick<Storage, "setItem"> | null,
  offerId: string,
): void => {
  seenThisLoad = true;
  try {
    storage?.setItem(APP_OFFER_SEEN_KEY, offerId);
  } catch {
    // Remembered for this page load only, above.
  }
};

/** How long the page must have had nothing else open before the pop-up opens. */
export const APP_OFFER_DELAY_MS = 3000;

/** How often the page is looked at while waiting. */
export const APP_OFFER_TICK_MS = 250;

/**
 * The quiet time after one more tick. Another dialog open - the cart, the customise sheet,
 * the closure notice, the phone's menu - starts it again from nothing, so the offer opens
 * the full delay after that closes rather than the instant the customer closes it.
 */
export const quietAfterTick = (
  quietMs: number,
  tickMs: number,
  blocked: boolean,
): number => (blocked ? 0 : quietMs + tickMs);

/**
 * Radix marks every open dialog and sheet this way, the site's own and any other; the
 * pop-up waits on all of them.
 */
const OPEN_DIALOG =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

export const anotherDialogOpen = (root: {
  querySelector: (selector: string) => unknown;
}): boolean => root.querySelector(OPEN_DIALOG) != null;

/**
 * Past the offer's last instant. The server decides whether the offer runs, but the browser
 * holds its answer while it waits for a quiet moment, and that wait has no limit (a tab in
 * the background, a dialog left open), so the browser checks the end itself as well.
 */
export const appOfferEnded = (
  offer: Pick<AppOffer, "endsAt">,
  now: Date,
): boolean => offer.endsAt !== null && new Date(offer.endsAt) < now;

/** The longest a browser timer can wait (2^31 - 1 ms, about 24.8 days). */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/**
 * How long until the offer has ended, for closing a pop-up left open across it; null when
 * it has no end, or one further off than a timer can wait.
 */
export const msUntilAppOfferEnds = (
  offer: Pick<AppOffer, "endsAt">,
  now: Date,
): number | null => {
  if (offer.endsAt === null) return null;
  const ms = new Date(offer.endsAt).getTime() + 1 - now.getTime();
  return ms > LONGEST_TIMER_MS ? null : Math.max(0, ms);
};

/**
 * What opens, from the server's answer to asking again once the quiet moment has come: its
 * offer, with its current terms, if it still has one that has not ended. Nothing when the
 * asking failed, even though React Query keeps the previous answer as `data` then, because
 * that is exactly the stale offer the question was asked to rule out.
 */
export const appOfferToOpen = (
  answer: { data?: AppOffer | null; isError: boolean },
  now: Date,
): AppOffer | null =>
  answer.isError || !answer.data || appOfferEnded(answer.data, now)
    ? null
    : answer.data;

/**
 * What to do once the server has answered. The countdown stopped when it asked, and the
 * visitor may have opened the cart or a dessert, or left the tab, while the answer was on its
 * way; `blocked` is the page looked at again. Something to open on a page that is no longer
 * quiet waits three quiet seconds again (and asks again after them), rather than opening over
 * another dialog or unseen.
 */
export const appOfferAfterRecheck = (
  answer: { data?: AppOffer | null; isError: boolean },
  blocked: boolean,
  now: Date,
): { next: "open"; offer: AppOffer } | { next: "wait" } | { next: "stop" } => {
  const offer = appOfferToOpen(answer, now);
  if (!offer) return { next: "stop" };
  return blocked ? { next: "wait" } : { next: "open", offer };
};

export type AppOfferCopy = {
  eyebrow: string;
  title: string;
  terms: string;
  /** "Until Thu 24 Dec.", from the offer's end; null when it has none. */
  ends: string | null;
  notOnWebsite: string;
  dismiss: string;
  close: string;
};

/** "mochi, sago or grass jelly" / "麻薯、西米露或烧仙草". */
const either = (names: string[], language: "en" | "zh"): string => {
  const last = names[names.length - 1] ?? "";
  if (names.length < 2) return last;
  const rest = names.slice(0, -1).join(language === "en" ? ", " : "、");
  return language === "en" ? `${rest} or ${last}` : `${rest}或${last}`;
};

/** The last day the offer runs, on the Auckland calendar, wherever the browser is. */
const endsLine = (
  endsAt: string | null,
  language: "en" | "zh",
): string | null => {
  if (endsAt === null) return null;
  const day = dayLabel(nzDayKey(new Date(endsAt)), language);
  return language === "en" ? `Until ${day}.` : `优惠截至 ${day}。`;
};

/**
 * The pop-up's words, from the live offer, so an edit in /admin/offers cannot leave it
 * promising last month's terms - its end date included, which may move. The production
 * offer (new users, one bowl, 50%) reads as the owner approved on 2026-11-21:
 *
 *   App-only offer / 50% off selected sago bowls / New to the app? One bowl at half price
 *   on your first order in the Eversweet app. / Not available on this website.
 *
 * The bowls it covers are "selected" and not named; the app lists them. A buy-one-get-one
 * names its series instead, since that is what a customer chooses between.
 *
 * In Chinese a discount counts what is paid: 30% off is 7折, 50% off is 半价.
 */
export const appOfferCopy = (
  offer:
    | Pick<
        Extract<AppOffer, { kind: "percent" }>,
        | "kind"
        | "discountPercent"
        | "audience"
        | "limit"
        | "renewsWeekly"
        | "endsAt"
      >
    | Pick<
        Extract<AppOffer, { kind: "pairs" }>,
        | "kind"
        | "series"
        | "priced"
        | "audience"
        | "limit"
        | "renewsWeekly"
        | "endsAt"
      >,
  language: "en" | "zh",
): AppOfferCopy => {
  const { audience, limit } = offer;
  // A new customer's offer ends with their first order, so it has no weeks.
  const weekly = offer.renewsWeekly && audience !== "NEW_USERS";
  const common =
    language === "en"
      ? {
          eyebrow: "App-only offer",
          notOnWebsite: "Not available on this website.",
          dismiss: "Not now",
          close: "Close",
        }
      : {
          eyebrow: "应用专属优惠",
          notOnWebsite: "本网站不适用此优惠。",
          dismiss: "暂不需要",
          close: "关闭",
        };
  const ends = endsLine(offer.endsAt, language);

  if (offer.kind === "pairs") {
    const names = offer.series.map(
      (series) =>
        `${series.selected ? (language === "en" ? "selected " : "指定") : ""}${series[language]}`,
    );
    const free = names.length > 0;
    const first = offer.priced[0];
    if (language === "en") {
      const sameSeries = names.length > 1 ? " of the same series" : "";
      const freeDeal = `two ${either(names, "en")} bowls${sameSeries} for the price of one`;
      const pricedDeal = offer.priced
        .map(
          (pair) =>
            `two ${pair.selected ? "selected " : ""}${pair.en} bowls for ${money(pair.priceInCents)}`,
        )
        .join(" and ");
      // "... in the Eversweet app, and two sago bowls for $12."
      const deal = free
        ? `${freeDeal}${firstOrder(audience)} in the Eversweet app${pricedDeal ? `, and ${pricedDeal}` : ""}.`
        : `${pricedDeal}${firstOrder(audience)} in the Eversweet app.`;
      // A first order happens once, so it needs no count.
      const often =
        audience === "NEW_USERS"
          ? ""
          : weekly
            ? limit === 1
              ? " Once a week."
              : ` Up to ${limit} times a week.`
            : limit === 1
              ? " Once per customer."
              : ` Up to ${limit} times per customer.`;
      return {
        ...common,
        title:
          free || !first
            ? "Buy one, get one free"
            : offer.priced.length === 1
              ? `Two ${first.en} bowls for ${money(first.priceInCents)}`
              : "Two-bowl app deals",
        terms:
          audience === "NEW_USERS"
            ? `New to the app? ${sentence(deal)}`
            : audience === "MEMBERS"
              ? `For members: ${deal}${often}`
              : `${sentence(deal)}${often}`,
        ends,
      };
    }
    const freeDeal = free
      ? `${either(names, "zh")}${names.length > 1 ? "同系列" : ""}任选两份，只付一份的价钱`
      : "";
    const pricedDeal = offer.priced
      .map(
        (pair) =>
          `${pair.selected ? "指定" : ""}${pair.zh}任选两份只需 ${money(pair.priceInCents)}`,
      )
      .join("；");
    const deal = `${[freeDeal, pricedDeal].filter(Boolean).join("；")}。`;
    const often =
      audience === "NEW_USERS"
        ? ""
        : `${weekly ? "每周" : "每位顾客"}${limit === 1 ? "限一次" : `最多 ${limit} 次`}。`;
    return {
      ...common,
      title:
        free || !first
          ? "买一送一"
          : offer.priced.length === 1
            ? `${first.zh}两份 ${money(first.priceInCents)}`
            : "两份优惠",
      terms:
        audience === "NEW_USERS"
          ? `Eversweet 应用新用户首单，${deal}`
          : audience === "MEMBERS"
            ? `Eversweet 应用会员专享，${deal}${often}`
            : `在 Eversweet 应用下单，${deal}${often}`,
      ends,
    };
  }

  const percent = offer.discountPercent;
  if (language === "en") {
    const bowls = limit === 1 ? "one bowl" : `up to ${limit} bowls`;
    const deal =
      percent === 100
        ? "free"
        : `at ${percent === 50 ? "half price" : `${percent}% off`}`;
    const each = weekly ? " each week" : "";
    return {
      ...common,
      title: `${percent}% off selected sago bowls`,
      terms:
        audience === "NEW_USERS"
          ? `New to the app? ${sentence(bowls)} ${deal} on your first order in the Eversweet app.`
          : audience === "MEMBERS"
            ? `For members: ${bowls} ${deal}${each} in the Eversweet app.`
            : `${sentence(bowls)} ${deal}${each} in the Eversweet app.`,
      ends,
    };
  }

  const deal =
    percent === 50
      ? "半价"
      : percent === 100
        ? "免费"
        : `${(100 - percent) / 10}折`;
  const bowls = limit === 1 ? "一份" : `最多 ${limit} 份`;
  const each = weekly ? "每周" : "";
  return {
    ...common,
    title: `指定西米露${deal}`,
    terms:
      audience === "NEW_USERS"
        ? `Eversweet 应用新用户首单，${bowls}${deal}。`
        : audience === "MEMBERS"
          ? `Eversweet 应用会员专享，${each}${bowls}${deal}。`
          : `在 Eversweet 应用下单，${each}${bowls}${deal}。`,
    ends,
  };
};

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "$12", or "$12.50" when there are cents. */
const money = (cents: number) =>
  `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;

/** A new customer's deal is on their first order. */
const firstOrder = (audience: AppOfferAudience) =>
  audience === "NEW_USERS" ? " on your first order" : "";

export type AppPerk = {
  /** "seal" is the 甜 seal Sweet Points wears in the app; "offers" a percent badge. */
  icon: "seal" | "offers";
  title: string;
  body: string;
};

/**
 * The pop-up's second half: what else the app has that this website does not, so the
 * sago offer reads as one of several reasons to get it rather than the only one.
 *
 * Worded as generally as the home page's band (`get-the-app.tsx`), for the same reason: the
 * rates and offers are edited from /admin, and a number here would go stale. Sweet Points
 * follow `pointsEarned` (`~/server/appPromotion`), so no line promises points while earning
 * is switched off.
 */
export const appPerksCopy = (
  promotion: { pointsEarned: boolean },
  language: "en" | "zh",
): { heading: string; perks: AppPerk[] } => {
  const en = language === "en";
  const points: AppPerk = {
    icon: "seal",
    title: en ? "Sweet Points" : "Sweet Points 积分",
    body: en
      ? "Earn points on your app orders and spend them on selected desserts."
      : "应用订单可赚取积分，用来兑换指定甜品。",
  };
  const offers: AppPerk = {
    icon: "offers",
    title: en ? "More app-only offers" : "更多应用专属优惠",
    body: en
      ? "Member prices and deals you won't find on this website."
      : "会员价和网站上没有的优惠。",
  };
  return {
    heading: en ? "Also only in the app" : "应用独享",
    perks: promotion.pointsEarned ? [points, offers] : [offers],
  };
};
