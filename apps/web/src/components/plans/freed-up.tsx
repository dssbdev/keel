"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { actionLeaveFreedUp } from "@/app/plans/actions";
import { IconCoins } from "@/components/icons";
import { Callout } from "@/components/ui";

/** The green "money freed up" banner (Scheduling's "a slot just opened"): Leave it hides it
 *  until the money or the fitting wishes change; Buy from Extras opens the first one's Buy. */
export function FreedUpBanner({ k, title, buyHref, children }: { k: string; title: React.ReactNode; buyHref: string; children?: React.ReactNode }) {
  const [hidden, setHidden] = useState(false);
  const [, start] = useTransition();
  if (hidden) return null;
  return (
    <Callout
      tone="green"
      icon={<IconCoins />}
      title={title}
      actions={
        <>
          <button
            type="button"
            className="ui-btn"
            onClick={() => {
              setHidden(true);
              start(async () => {
                await actionLeaveFreedUp(k);
              });
            }}
          >
            Leave it
          </button>
          <Link href={buyHref} scroll={false} className="ui-btn-primary">
            Buy from Extras
          </Link>
        </>
      }
    >
      {children}
    </Callout>
  );
}
