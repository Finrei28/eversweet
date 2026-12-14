"use client";

import { BadgePercent } from "lucide-react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { useLanguage } from "~/app/components/language";
import StoreBadges from "~/app/components/storeBadges";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "~/components/ui/dialog";
import {
  anotherDialogOpen,
  APP_OFFER_DELAY_MS,
  APP_OFFER_TICK_MS,
  appOfferAfterRecheck,
  appOfferAllowedOn,
  appOfferCopy,
  appPerksCopy,
  hasSeenAppOffer,
  msUntilAppOfferEnds,
  quietAfterTick,
  rememberAppOfferSeen,
  sessionStore,
} from "~/lib/appOffer";
import { api } from "~/trpc/react";

/**
 * The pop-up that sends website visitors to the customer app for its offer (a
 * buy-one-get-one-free, or the sago offer), on every
 * customer page but checkout, an order and Delete account (`~/lib/appOffer` has the rules).
 *
 * It is the app's offer, read live by `~/server/appOffer`, and nothing on this website
 * applies it, so it says so in as many words. It shows nothing at all unless the offer is
 * running.
 *
 * - **Rendered closed on the server and through hydration.** Session storage and the offer
 *   are read only after mount, and it opens from a timer, so the home page's hero still
 *   paints in the first frame and no hydration sees a dialog the server did not render.
 * - **Once per browser session**, remembered the moment it opens.
 * - **Three quiet seconds first.** The countdown starts again whenever another dialog is
 *   open - the cart, the customise sheet, the closure notice, the phone's menu - or the tab
 *   is in the background, so it never stacks on another dialog or opens unseen.
 * - **Asked again before it opens.** That wait has no limit, so the offer it started with
 *   may since have ended, or been paused or edited; it opens only on the server's answer at
 *   that moment, and nothing if the asking fails. Left open, it closes when the offer ends.
 *   The page is looked at again when the answer comes: another dialog opened, or the tab
 *   left, while it was on its way sends it back to three quiet seconds.
 */
export function AppOfferPopup() {
  const pathname = usePathname();
  const allowed = appOfferAllowedOn(pathname);
  const { language } = useLanguage();

  const [unseen, setUnseen] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setUnseen(!hasSeenAppOffer(sessionStore(window)));
  }, []);

  // Asked only by a visitor who has not seen it this session, on a page it may open on.
  const { data: offer, refetch } = api.store.getAppOffer.useQuery(undefined, {
    enabled: unseen && allowed,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  // Whether Sweet Points may be promised; the home page has usually cached it already.
  const { data: promotion } = api.store.getAppPromotion.useQuery(undefined, {
    enabled: unseen && allowed,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (!offer || !unseen || !allowed) return;

    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const blocked = () =>
      document.visibilityState === "hidden" || anotherDialogOpen(document);

    // Three quiet seconds on the page it opens over, from nothing on every page.
    const countDown = () => {
      let quietMs = 0;
      timer = setInterval(() => {
        quietMs = quietAfterTick(quietMs, APP_OFFER_TICK_MS, blocked());
        if (quietMs < APP_OFFER_DELAY_MS) return;

        clearInterval(timer);
        // An edited offer arrives as new data, which restarts this effect and the count,
        // so the pop-up opens on the next pass with the new terms.
        void refetch().then((answer) => {
          if (cancelled) return;
          // The page is looked at again: the answer takes a moment to come.
          const step = appOfferAfterRecheck(answer, blocked(), new Date());
          if (step.next === "wait") return countDown();
          if (step.next === "stop") return;
          rememberAppOfferSeen(sessionStore(window), step.offer.id);
          setUnseen(false);
          setOpen(true);
        });
      }, APP_OFFER_TICK_MS);
    };

    countDown();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [offer, unseen, allowed, pathname, refetch]);

  // An offer that ends while the pop-up is up takes it down.
  useEffect(() => {
    if (!open || !offer) return;
    const ms = msUntilAppOfferEnds(offer, new Date());
    if (ms === null) return;
    const timer = setTimeout(() => setOpen(false), ms);
    return () => clearTimeout(timer);
  }, [open, offer]);

  // The browser's Back button can reach checkout with it up.
  useEffect(() => {
    if (!allowed) setOpen(false);
  }, [allowed]);

  if (!offer) return null;

  const copy = appOfferCopy(offer, language);
  // Until the promotion is read, only the line that needs no setting.
  const perks = appPerksCopy(
    { pointsEarned: promotion?.pointsEarned ?? false },
    language,
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        closeLabel={copy.close}
        className="max-h-[calc(100dvh-40px)] w-[calc(100%-40px)] max-w-md gap-0 overflow-y-auto rounded-card border-border bg-card p-6 sm:p-8"
      >
        {offer.imageUrl && (
          <span
            aria-hidden
            className="relative h-24 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:h-[104px] sm:w-[104px]"
          >
            <Image
              src={offer.imageUrl}
              alt=""
              fill
              sizes="104px"
              className="object-cover"
            />
          </span>
        )}
        <Badge
          variant="soft"
          className={offer.imageUrl ? "mt-5 w-fit" : "w-fit"}
        >
          {copy.eyebrow}
        </Badge>
        <DialogTitle className="mt-3 break-keep text-[26px] font-extrabold leading-tight tracking-normal">
          {copy.title}
        </DialogTitle>
        <DialogDescription className="mt-2 text-base text-foreground">
          {copy.terms}
        </DialogDescription>
        {copy.ends && (
          <p className="mt-2 text-[15px] font-bold text-foreground">
            {copy.ends}
          </p>
        )}
        <p className="mt-2 text-[15px] text-muted-foreground">
          {copy.notOnWebsite}
        </p>
        <section
          aria-labelledby="app-offer-perks"
          className="mt-5 rounded-sheet bg-muted px-4 py-4"
        >
          <h3
            id="app-offer-perks"
            className="text-xs font-bold uppercase tracking-wide text-foreground"
          >
            {perks.heading}
          </h3>
          <ul className="mt-3 grid gap-3">
            {perks.perks.map((perk) => (
              <li key={perk.icon} className="flex items-start gap-3">
                {perk.icon === "seal" ? (
                  <span
                    aria-hidden
                    className="flex h-9 w-9 shrink-0 -rotate-[4deg] items-center justify-center rounded-[8px] bg-accent"
                  >
                    <span className="font-zh text-[19px] font-black leading-none text-accent-foreground">
                      甜
                    </span>
                  </span>
                ) : (
                  <span
                    aria-hidden
                    className="flex h-9 w-9 shrink-0 items-center justify-center text-primary"
                  >
                    <BadgePercent className="h-6 w-6" strokeWidth={1.75} />
                  </span>
                )}
                <div className="flex flex-col gap-0.5">
                  <span className="text-[15px] font-bold leading-snug">
                    {perk.title}
                  </span>
                  <span className="text-sm leading-[1.45] text-muted-foreground">
                    {perk.body}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
        {/* A badge opens the store in a new tab; the offer has done its job, so it closes
            here, and the visitor comes back to the page they were on. */}
        <div className="mt-6" onClick={() => setOpen(false)}>
          <StoreBadges size="md" className="justify-center" />
        </div>
        <DialogClose asChild>
          <Button variant="ghost" size="pill-sm" className="mt-4 w-full">
            {copy.dismiss}
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}
