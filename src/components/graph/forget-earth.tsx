"use client";

import { useEffect } from "react";
import { forgetEarthAt } from "@/lib/earth/earth-visit";

/**
 * Forgets that someone's city was pressed on their page, if this leaves the screen for anything
 * but the Constellation. It is there wherever that can happen: on their page until the
 * Constellation starts to load, and on the outline shown while it does.
 */
export function ForgetEarth() {
  useEffect(
    () => () => {
      if (window.location.pathname !== "/graph") forgetEarthAt();
    },
    []
  );
  return null;
}
